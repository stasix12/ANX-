/*
 * ─── קריאה שנתקעת, ולוח בקרה שנשאר בשלד לנצח ──────────────────────────────
 *
 *   "התוכנה לא עולה לי" — 18.12.2026, עם צילום של שלושה מלבנים אפורים.
 *   "עכשיו שרשמתי לך הוא חזר אבל זה קורה המון בזמן האחרון."
 *
 * THE BUG WAS AN ABSENCE, WHICH IS THE HARDEST KIND TO SEE IN A REVIEW. The
 * dashboard opens with twenty-seven reads in one Promise.all, wrapped in a
 * try/catch that sets `error` and draws ErrorState with a retry button. That
 * is the correct handling of a read that FAILS. A read that never answers —
 * supabase-js calls fetch, and fetch has no timeout — reaches none of it: the
 * catch does not run, `data` stays null, and the screen's own
 * `!data && !error` branch draws the skeleton until the app is killed.
 *
 * And Promise.all multiplies it: one stalled socket out of twenty-seven holds
 * every other answer, however quickly it came back.
 *
 * WHAT IS TESTED HERE is the mechanism, against a real clock rather than a
 * regular expression over a .tsx file — which is why withTimeout lives in
 * time.ts and not inside the component. §5 then pins the three decisions the
 * SCREEN makes around it, because those cannot be driven from here.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TIMED_OUT, withTimeout } from '../../src/lib/social/time';

let checks = 0;
const is = (cond: unknown, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};
const eq = (a: unknown, b: unknown, what: string) => {
  checks += 1;
  assert.deepEqual(a, b, what);
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  /* ═════════════ 1. work that finishes in time is untouched ══════════════ */
  {
    const t0 = Date.now();
    const out = await withTimeout(Promise.resolve('בזמן'), 1000);
    eq(out, 'בזמן', 'a resolved promise passes its value straight through');
    is(Date.now() - t0 < 200, 'and it does not wait out the clock to do it');
  }

  {
    /* Slower than instant, still inside the window. */
    const out = await withTimeout(sleep(60).then(() => 42), 1000);
    eq(out, 42, 'work that takes real time but answers in the window resolves normally');
  }

  /* ═════════════════ 2. a stall becomes a rejection ══════════════════════ */
  {
    /* THE CASE FROM THE PHOTOGRAPH: a promise that never settles at all. */
    const forever = new Promise<string>(() => {});
    const t0 = Date.now();
    await assert.rejects(
      () => withTimeout(forever, 120),
      (e: unknown) => e instanceof Error && e.message === TIMED_OUT,
      'a promise that never settles rejects with TIMEOUT instead of hanging for ever',
    );
    checks += 1;
    const waited = Date.now() - t0;
    is(waited >= 110, `and only after the window (${waited}ms)`);
    is(waited < 1000, 'not long after it');
  }

  /* ════════ 3. a real failure is passed through, NOT turned into a stall ══ */
  {
    /*
     * THIS IS THE ONE THAT KEEPS THE RETRY HONEST. The screen retries a stall
     * once, silently, because a second socket almost always answers. It must
     * NOT retry a refused read or a broken token: that would fail identically
     * and only delay the sentence that explains it. So the two must not look
     * alike coming out of here.
     */
    const refused = new Error('row level security');
    await assert.rejects(
      () => withTimeout(Promise.reject(refused), 1000),
      (e: unknown) => e === refused,
      'a real failure comes back unchanged, and is not disguised as a timeout',
    );
    checks += 1;
  }

  /* ═════════════ 4. the timer never outlives the work ════════════════════ */
  {
    /*
     * A pending setTimeout keeps a Node process alive and, in a browser, keeps
     * the whole closure reachable. This screen polls every thirty seconds, so
     * a timer leaked per wave is a leak measured in megabytes by the
     * afternoon. Proven by the clock rather than by reading: if the timer
     * survived, this process would sit here for the full window after the
     * work resolved.
     */
    const t0 = Date.now();
    await withTimeout(sleep(20), 5000);
    const after = Date.now() - t0;
    is(after < 1500, `the call returns with the work, not with the timer (${after}ms)`);
  }

  /* ═════════════ 5. the three decisions the SCREEN makes ═════════════════ */

  /* Comment-stripped: the note explaining this fix quotes the very names it
     asserts on, and a test that cannot tell code from prose counts prose. */
  const page = readFileSync(new URL('../../src/app/social/page.tsx', import.meta.url), 'utf8')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1 ');

  is(/= await inTime\(Promise\.all\(\[/.test(page), 'the opening wave really is the thing under the clock');
  is(/withTimeout\(work, LOAD_TIMEOUT_MS\)/.test(page), 'and it uses the mechanism this file just drove, not a second copy of it');

  const window = page.match(/const LOAD_TIMEOUT_MS = ([\d_]+);/);
  is(window, 'the window is a named constant');
  const ms = Number((window?.[1] ?? '0').replace(/_/g, ''));
  is(ms >= 10_000, `the window is generous (${ms}ms): a timeout that fires early turns a slow morning into a false alarm`);
  is(ms <= 60_000, `and bounded (${ms}ms): past a minute he has already killed the app, which is the behaviour being fixed`);

  /*
   * ONE RETRY, NOT A LOOP. `stalled` is set before the re-entry and cleared on
   * success and on the give-up path, so a database that is genuinely down
   * cannot turn this screen into a request generator.
   */
  is(/if \(err instanceof Error && err\.message === TIMED_OUT && !stalled\.current\)/.test(page), 'only a stall is retried, and only when the wave before it was not already a retry');
  is(/stalled\.current = true;\s*void loadRef\.current\?\.\(\);/.test(page), 'the retry sets the flag BEFORE re-entering — the other order is an infinite loop');
  is((page.match(/stalled\.current = false;/g) ?? []).length >= 2, 'and the flag is cleared on success and on the give-up path, so the next stall gets its own free retry');

  /*
   * AND THE ABANDONED WAVE MAY NOT WRITE. fetch cannot be cancelled here, so
   * the stalled reads are still in flight; without this guard a wave that
   * answers a minute late would overwrite the figures its own replacement
   * just drew.
   */
  is(/const wave = \(waveRef\.current \+= 1\);/.test(page), 'every wave takes a ticket');
  is(/const mine = \(\) => waveRef\.current === wave;/.test(page), 'and can tell whether it is still the current one');
  is((page.match(/if \(!mine\(\)\) return;/g) ?? []).length >= 2, 'checked on BOTH arms — a late success and a late failure are equally stale');

  /* The give-up path reaches the state the screen already draws a button for. */
  is(/setError\(\s*err instanceof Error && err\.message === TIMED_OUT/.test(page), 'a second stall sets `error`, which is what renders ErrorState and its retry button');
  is(/'הטעינה לא הסתיימה\. ייתכן שהחיבור איטי — נסו שוב\.'/.test(page), 'and it says which of the two happened, in words about his connection rather than about ours');

  console.log(`load-timeout OK — ${checks} assertions, the stall driven on a real clock`);
}

/* Not a top-level await: tsx builds this suite as CJS, which has none. */
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
