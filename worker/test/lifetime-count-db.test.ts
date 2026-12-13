/*
 * ─── המונה המצטבר, מול פוסטגרס אמיתי ─────────────────────────────────────
 *
 *   "יש לוודא שמונה סה״כ הפרסומים מציג את כלל הפרסומים שבוצעו מאז היום
 *    הראשון... המונה המצטבר לא יתאפס בעקבות מחיקת קמפיין, מחיקת פוסט,
 *    ניקוי תור הפרסומים... לוודא שתהליך השחזור ניתן להרצה חוזרת ללא ספירה
 *    כפולה... לשמור על הפרדת נתונים מלאה בין חשבונות משתמשים." — 13.12.2026
 *
 * WHY THIS IS A DATABASE TEST AND COULD NOT BE ANYTHING ELSE.
 *
 * Every claim in that brief is a claim about what survives a DELETE, and a
 * DELETE in this product is not issued by any code this repository controls:
 * social_queue.post_id and .target_id are ON DELETE CASCADE, so the rows
 * vanish inside Postgres, from a statement that never mentions them. A unit
 * test with a fake client cannot observe that, and a source pin would only
 * assert that a trigger is spelled — not that it fires.
 *
 * The one that mattered most before any of this was written: does a CASCADE
 * delete from the PARENT fire a row trigger on the CHILD? If it does not, the
 * whole mechanism is decoration. §3 is that question, asked of a real server.
 *
 *   ANX_TEST_DATABASE_URL=postgresql://…/anxtest npx tsx worker/test/lifetime-count-db.test.ts
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySchema, available, exec, one, resetSchema, skip } from './db/harness';

const NAME = 'lifetime count (real postgres)';

let checks = 0;
const is = (cond: unknown, what: string) => { checks += 1; assert.ok(cond, what); };
const eq = (a: unknown, b: unknown, what: string) => { checks += 1; assert.deepEqual(a, b, what); };

if (!available()) {
  skip(NAME);
  process.exit(0);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
resetSchema();
applySchema(repoRoot);

/* The table v53 adds. If the migration did not run, nothing below means
   anything — so this is asserted before a single count is taken. */
is(one("select to_regclass('public.social_publication_archive') is not null") === 't',
  'v53 produced social_publication_archive');
is(one("select to_regprocedure('public.social_backfill_publication_archive()') is not null") === 't',
  'and the recovery function');
is(one(`select count(*) from pg_trigger where tgname = 'social_queue_archive_before_delete'`) === '1',
  'and the trigger that folds a row as it is deleted');

/*
 * IT IS A *BEFORE DELETE* TRIGGER AND NOTHING ELSE. "אין לבצע... שינויים
 * במנגנון הפרסום הקיים" — publishing is an UPDATE, so a trigger that also
 * fired on UPDATE would be sitting inside the one statement the worker runs
 * on every publication. Read from the catalogue rather than from the .sql
 * text, because what is installed is what runs.
 *
 * Read in words from information_schema rather than by masking pg_trigger.tgtype:
 * the first version of this block masked the BEFORE bit the wrong way round
 * and failed against a correctly installed trigger. A test that needs its own
 * bit arithmetic to be right is a second thing that can be wrong.
 */
const timing = one(`select string_agg(action_timing || ' ' || event_manipulation, ',' order by event_manipulation)
                      from information_schema.triggers
                     where trigger_name = 'social_queue_archive_before_delete'`);
eq(timing, 'BEFORE DELETE',
  `the trigger fires on BEFORE DELETE and on nothing else — it is "${timing}"`);

const T = '11111111-1111-1111-1111-111111111111';
const U = '22222222-2222-2222-2222-222222222222';
const post = '33333333-3333-4333-8333-333333333331';
const camp = '33333333-3333-4333-8333-333333333332';
const tgt = '44444444-4444-4444-8444-444444444441';
/* The other account gets its OWN post and group. Sharing them would mean the
   DELETE in §4 took that account's row with it, and §5 would then be proving
   nothing about isolation — it would be reading a row that had also been
   archived. The first version of this file did exactly that. */
const postU = '33333333-3333-4333-8333-33333333333a';
const campU = '33333333-3333-4333-8333-33333333333b';
const tgtU = '44444444-4444-4444-8444-44444444444a';
const qid = (n: number) => `b0000000-0000-4000-8000-00000000000${n}`;
const lost = (c: string) => `c0000000-0000-4000-8000-00000000000${c}`;

exec(`
  insert into social_tenants (id, name) values ('${T}', 'חשבון א'), ('${U}', 'חשבון ב');
  insert into social_campaigns (id, name, tenant_id) values ('${camp}', 'סבב', '${T}');
  insert into social_posts (id, title, base_text, campaign_id, tenant_id)
    values ('${post}', 'פוסט', 'טקסט', '${camp}', '${T}');
  insert into social_targets (id, channel, external_id, name, tenant_id)
    values ('${tgt}', 'facebook_group', 'g1', 'קבוצה', '${T}');
  insert into social_campaigns (id, name, tenant_id) values ('${campU}', 'סבב ב', '${U}');
  insert into social_posts (id, title, base_text, campaign_id, tenant_id)
    values ('${postU}', 'פוסט ב', 'טקסט', '${campU}', '${U}');
  insert into social_targets (id, channel, external_id, name, tenant_id)
    values ('${tgtU}', 'facebook_group', 'g2', 'קבוצה ב', '${U}');
`);

const row = (id: string, status: string, tenant = T) => exec(`
  insert into social_queue (id, post_id, target_id, campaign_id, scheduled_at, status, dedupe_hash, rendered_text, tenant_id, published_at)
  values ('${id}', '${tenant === T ? post : postU}', '${tenant === T ? tgt : tgtU}', '${tenant === T ? camp : campU}',
          now(), '${status}', '${id}', 'טקסט', '${tenant}',
          ${status === 'published' ? 'now()' : 'null'})
`);

/* Two published, one failed, and two that must never count. */
row(qid(1), 'published');
row(qid(2), 'published');
row(qid(3), 'failed');
row(qid(4), 'scheduled');   // "פרסומים ממתינים... לא ייכללו במונה"
row(qid(5), 'skipped');     // "...או מבוטלים"
row(qid(9), 'published', U);

/*
 * THE LOG, INCLUDING THE SHAPE THE BRIEF SINGLES OUT. `lost('b')` failed
 * twice and then published: "ניסיונות חוזרים לא ייספרו כפרסומים נוספים", so
 * it is ONE publication and not two failures and a success. `lost('c')`
 * failed twice and never published — one failure. A `retry` line is in there
 * because the real log writes thousands of them and none of them is an
 * outcome.
 */
exec(`
  insert into social_activity_log (tenant_id, level, event, message, meta) values
    ('${T}','info','published','פורסם','{"queueId":"${qid(1)}"}'),
    ('${T}','info','published','פורסם','{"queueId":"${lost('a')}"}'),
    ('${T}','info','published','פורסם','{"queueId":"${lost('b')}"}'),
    ('${T}','warn','publish_failed','נכשל','{"queueId":"${lost('b')}"}'),
    ('${T}','warn','publish_failed','נכשל','{"queueId":"${lost('b')}"}'),
    ('${T}','warn','publish_failed','נכשל','{"queueId":"${lost('c')}"}'),
    ('${T}','warn','publish_failed','נכשל','{"queueId":"${lost('c')}"}'),
    ('${T}','info','retry','ניסיון','{"queueId":"${lost('c')}"}'),
    ('${T}','info','published','פורסם','{"queueId":"${lost('d')}"}'),
    ('${T}','info','worker_started','התחיל','{}')
`);

const count = (tenant: string, outcome: 'published' | 'failed') =>
  Number(one(`select
      (select count(*) from social_queue where tenant_id='${tenant}' and status='${outcome}')
    + (select count(*) from social_publication_archive where tenant_id='${tenant}' and outcome='${outcome}')`));

/* ══════════ 1. BEFORE ANY RECOVERY ══════════════════════════════════════ */
eq(count(T, 'published'), 2, 'the live queue alone knows about two publications');
eq(count(T, 'failed'), 1, 'and one failure');

/* ══════════ 2. השחזור, ומה שהוא מסרב לספור ══════════════════════════════ */
const first = Number(one('select public.social_backfill_publication_archive()'));
eq(first, 4, `recovery found the four rows the queue no longer holds (got ${first})`);
eq(count(T, 'published'), 5, 'three recovered publications join the two live ones');
eq(count(T, 'failed'), 2, 'and one recovered failure joins the live one');

/* "ניסיונות חוזרים לא ייספרו כפרסומים נוספים" — asserted on the row that
   failed twice before it published: it is a publication, once. */
eq(one(`select outcome from social_publication_archive where queue_id='${lost('b')}'`), 'published',
  'a row that failed twice and then published counts once, as a publication');
eq(one(`select count(*) from social_publication_archive where queue_id='${lost('c')}'`), '1',
  'and two failure events for one row are one failure');
eq(one(`select count(*) from social_publication_archive where queue_id='${qid(1)}'`), '0',
  'a row the queue still holds is NOT archived — that would be the double count');

/* ══════════ 3. "לוודא שתהליך השחזור ניתן להרצה חוזרת" ═══════════════════ */
for (const n of [2, 3, 4]) {
  eq(Number(one('select public.social_backfill_publication_archive()')), 0,
    `run #${n} of the recovery inserts nothing`);
}
eq(count(T, 'published'), 5, 'and the total has not moved');
eq(one('select count(*) - count(distinct queue_id) from social_publication_archive'), '0',
  'no publication is held twice — the primary key is the rule, not the code');

/* ══════════ 4. מחיקת פוסט — הבדיקה שכל המנגנון קיים בשבילה ═════════════ */
/*
 * This is the CASCADE, issued exactly as the product issues it: one DELETE
 * naming a post, which never mentions social_queue at all.
 */
const before = count(T, 'published');
exec(`delete from social_posts where id = '${post}'`);
eq(one(`select count(*) from social_queue where tenant_id='${T}'`), '0',
  "deleting the post took every one of that account's queue rows with it");
eq(count(T, 'published'), before, 'and the lifetime count did not move — which is the whole requirement');
eq(count(T, 'failed'), 2, 'nor did the failures');
eq(one(`select count(*) from social_publication_archive where source='deleted_row' and outcome='published'`), '2',
  'the two live publications were folded into the archive as they were deleted');
eq(one(`select count(*) from social_publication_archive where queue_id='${qid(4)}' or queue_id='${qid(5)}'`), '0',
  'and the waiting and cancelled rows were not — they were never publications');

/* ══════════ 5. הפרדה בין חשבונות ════════════════════════════════════════ */
eq(count(U, 'published'), 1, "the other account's single publication is untouched by all of it");
eq(count(U, 'failed'), 0, 'and it has no failures of its own');
eq(one(`select count(*) from social_queue where tenant_id='${U}'`), '1',
  "and its row is still LIVE — the other account's deletion did not reach it");
eq(one(`select count(*) from social_publication_archive where tenant_id='${U}'`), '0',
  'so it has nothing in the archive at all');

/* ══════════ 6. ניקוי התור ════════════════════════════════════════════════ */
/* "המונה המצטבר לא יתאפס בעקבות... ניקוי תור הפרסומים" — the bluntest
   version of it, and the one a support script really runs. */
const beforeWipe = count(T, 'published');
const beforeWipeU = count(U, 'published');
exec('delete from social_queue');
eq(count(T, 'published'), beforeWipe, 'emptying the whole queue leaves the lifetime count where it was');
eq(count(U, 'published'), beforeWipeU, "and the other account's count survives it too");

/* ══════════ 7. RLS ═══════════════════════════════════════════════════════ */
is(one(`select relrowsecurity from pg_class where relname='social_publication_archive'`) === 't',
  'row level security is on');
eq(one(`select count(*) from pg_policies where tablename='social_publication_archive' and cmd='SELECT'`), '1',
  'with a select policy scoped to the account');
eq(one(`select count(*) from pg_policies where tablename='social_publication_archive' and cmd in ('INSERT','UPDATE','DELETE')`), '0',
  'and no write policy at all — a customer cannot move their own counter');

console.log(`${NAME} OK — ${checks} assertions against a real Postgres`);
