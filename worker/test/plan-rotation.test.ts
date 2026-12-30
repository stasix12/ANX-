/*
 * ─── אותה רוטציה בדיוק, בקריאה אחת במקום מאות ────────────────────────────
 *
 *   "זה קרה בדיוק אחרי שהפעלתי קמפיין לבאר שבע"               — 30.12.2026
 *
 * The planner asked the database, for EVERY group in the campaign and one at
 * a time, how many rows this schedule had already written for it. Six hundred
 * groups meant six hundred `count: 'exact'` queries against a fifty-thousand
 * row table, in series, per schedule, per pass — and a pass runs the moment a
 * campaign is switched on. The database's own timeout graph carries both of
 * that day's activations: 74-85 an hour from 11:34, then 314 after 19:50.
 *
 * rotationsFor() does it in one paged read. `rotation` decides WHICH VARIANT
 * each group is handed, so "faster" is worthless unless the numbers are
 * identical — a quietly different rotation sends the wrong text to real
 * groups and nothing on any screen would say so.
 *
 * So this file does not test that it is faster. It builds a schedule in a real
 * Postgres, counts every group the OLD way with the exact query that was
 * removed, counts them the NEW way through the real function, and asserts the
 * two maps are equal. §3 then pushes it past the thousand-row page, which is
 * the cap that would silently under-count — a trap this repository has been
 * bitten by before.
 */
import assert from 'node:assert/strict';
import { applySchema, available, exec, resetSchema, rows, skip } from './db/harness';
import { rotationsFor } from '../../src/lib/social/plan';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NAME = 'plan rotation (real postgres)';
if (!available()) {
  skip(NAME);
  process.exit(0);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let checks = 0;
const is = (cond: unknown, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};

/* A Supabase-shaped stub over the real database: only the four calls
   rotationsFor makes, so the function under test is the real one. */
function fakeDb(onPage?: () => void) {
  return {
    from(table: string) {
      const q = { table, col: '', sched: '' };
      const api = {
        select(col: string) { q.col = col; return api; },
        eq(_c: string, v: string) { q.sched = v; return api; },
        async range(from: number, to: number) {
          onPage?.();
          const got = rows(
            `select coalesce(target_id::text,'') from ${q.table} where schedule_id = '${q.sched}' order by id limit ${to - from + 1} offset ${from}`,
          );
          return { data: got.map((r) => ({ target_id: r[0] || null })), error: null };
        },
      };
      return api;
    },
  } as never;
}

/** The exact query rotationsFor replaced, per target. */
function oldWay(scheduleId: string, targetIds: string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const t of targetIds) {
    const n = rows(`select count(*) from social_queue where schedule_id='${scheduleId}' and target_id='${t}'`);
    out.set(t, Number(n[0][0]));
  }
  return out;
}

async function main(): Promise<void> {
  resetSchema();
  applySchema(repoRoot);

  const sched = '11111111-1111-1111-1111-111111111111';
  const other = '22222222-2222-2222-2222-222222222222';
  const big = '44444444-4444-4444-4444-444444444444';
  const post = '55555555-5555-5555-5555-555555555555';
  exec(`insert into social_posts (id, title, base_text) values ('${post}'::uuid, 'p', 'b')`);
  for (const id of [sched, other, big]) {
    exec(`insert into social_schedules (id, post_id, mode) values ('${id}'::uuid, '${post}'::uuid, 'weekly')`);
  }
  exec(`insert into social_targets (id, name, channel, external_id)
        select ('33333333-0000-0000-0000-' || lpad(g::text,12,'0'))::uuid, 'g'||g, 'facebook_group', 'x'||g
        from generate_series(1, 40) g`);

  /* Uneven on purpose: some groups many rows, some one, some none at all —
     a flat fixture would pass with a function that returned a constant. */
  exec(`insert into social_queue (schedule_id, post_id, target_id, status, scheduled_at)
        select '${sched}'::uuid, '${post}'::uuid,
               ('33333333-0000-0000-0000-' || lpad(g::text,12,'0'))::uuid,
               'published', now() + (r || ' minutes')::interval
        from generate_series(1, 40) g, generate_series(1, (g % 7)) r`);
  /* Another schedule's rows must never be counted into this one's. */
  exec(`insert into social_queue (schedule_id, post_id, target_id, status, scheduled_at)
        select '${other}'::uuid, '${post}'::uuid,
               ('33333333-0000-0000-0000-' || lpad(g::text,12,'0'))::uuid,
               'published', now() + (r || ' hours')::interval
        from generate_series(1, 40) g, generate_series(1, 5) r`);

  const targets = rows(`select id::text from social_targets order by id`).map((r) => r[0]);
  is(targets.length === 40, `${targets.length} groups in the fixture`);

  /* ═══════════ 1. THE SAME NUMBERS, GROUP BY GROUP ═══════════════════════ */
  const want = oldWay(sched, targets);
  const got = await rotationsFor(fakeDb(), sched);
  const missing = targets.filter((t) => (want.get(t) ?? 0) !== (got.get(t) ?? 0));
  assert.deepEqual(missing, [], `every group's rotation matches the query that was removed: ${missing.join(', ')}`);
  checks += 1;
  is([...want.values()].some((n) => n > 1) && [...want.values()].some((n) => n === 0), 'and the fixture really is uneven, so a constant would have failed');

  /* ═══════════ 2. THE OTHER SCHEDULE IS NOT COUNTED ══════════════════════ */
  const otherWay = await rotationsFor(fakeDb(), other);
  is([...otherWay.values()].every((n) => n === 5), "a different schedule's rows are its own — five each, not eleven");

  /* ═══════════ 3. PAST THE PAGE, WHICH IS WHERE A CAP WOULD LIE ══════════ */
  exec(`insert into social_queue (schedule_id, post_id, target_id, status, scheduled_at)
        select '${big}'::uuid, '${post}'::uuid,
               ('33333333-0000-0000-0000-' || lpad(((g % 40) + 1)::text,12,'0'))::uuid,
               'published', now() + (g || ' seconds')::interval
        from generate_series(1, 2500) g`);
  let pages = 0;
  const huge = await rotationsFor(fakeDb(() => { pages += 1; }), big);
  const total = [...huge.values()].reduce((a, b) => a + b, 0);
  is(total === 2500, `all 2,500 rows are counted, not the first page — got ${total}`);
  is(pages >= 3, `and it really paged to get them — ${pages} reads`);
  /* PostgREST's default cap is 1000. A single unpaged read would have
     returned exactly that and been wrong by 1,500 without saying so. */
  is(total !== 1000, 'a silent thousand-row cap would have under-counted rotation and handed groups the wrong variant');

  console.log(`plan rotation OK — ${checks} assertions, every group's figure identical to the query it replaced`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
