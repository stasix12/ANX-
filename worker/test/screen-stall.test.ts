/*
 * ─── אותה תקיעה, מסך אחר ───────────────────────────────────────────────────
 *
 *   "התוכנה לא עולה לי"                                        — 18.12.2026
 *   "עוד פעם התוכנה נתקעה ולא מגיבה כמו שהיה לנו היום"          — 19.12.2026
 *
 * THE SECOND REPORT IS THE INTERESTING ONE. The first was the dashboard, and
 * the dashboard got a clock: withTimeout, one silent retry, a stale-wave
 * guard. It worked. A day later the app "got stuck again" — and it had,
 * because the fix was fitted to ONE SCREEN out of fifteen.
 *
 * Every other screen opened the same way: one Promise.all of reads, skeletons
 * until it settles, a try/catch that only ever runs if a read FAILS. supabase-js
 * calls fetch; fetch has no timeout; a socket that is answered by nobody — a
 * phone handed from wifi to cellular, a tab resumed after the radio slept —
 * never resolves and never rejects. Nothing catches, nothing renders, and the
 * screen shimmers until the app is killed. He was on the campaigns screen.
 *
 * SO THE PIN HERE IS STRUCTURAL, deliberately. A test that drove one more
 * screen would have left the next one bare; §3 instead reads every page.tsx
 * under src/app/social and refuses a read wave that has no clock on it,
 * including screens nobody has written yet.
 *
 * §1-§2 drive the mechanism itself on a real clock, because "retries once"
 * and "never retries a refusal" are behaviour, not text.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { friendlyMessage } from '../../src/lib/social/errors';
import { LOAD_TIMEOUT_MS, TIMED_OUT, loadOrStall } from '../../src/lib/social/time';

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
const never = () => new Promise<never>(() => {});

async function main() {
  /* ═══════════ 1. the mechanism, on a real clock ═══════════════════════════ */
  {
    const t0 = Date.now();
    const out = await loadOrStall(() => Promise.resolve('בזמן'), 1000);
    eq(out, 'בזמן', 'a read that answers passes its value straight through');
    is(Date.now() - t0 < 200, 'and does not wait out the clock to do it');
  }

  {
    /* THE WHOLE POINT: a stall is retried, silently, and the retry lands. */
    let attempts = 0;
    const out = await loadOrStall(() => {
      attempts += 1;
      return attempts === 1 ? never() : Promise.resolve('בניסיון השני');
    }, 120);
    eq(out, 'בניסיון השני', 'a stalled read is retried and the second answer is returned');
    eq(attempts, 2, 'exactly twice — the retry opens a NEW read, it does not await the dead one again');
  }

  {
    /* A READ HANDED IN AS A PROMISE COULD NOT BE RETRIED AT ALL, which is why
       the parameter is a function. If it ever stops being one, this fails. */
    let attempts = 0;
    await assert.rejects(
      () => loadOrStall(() => { attempts += 1; return never(); }, 80),
      (err: Error) => err.message === TIMED_OUT,
      'two stalls in a row give up with TIMED_OUT rather than hanging for ever',
    );
    checks += 1;
    eq(attempts, 2, 'and it gave up after two attempts, not after one and not in a loop');
  }

  {
    /* A REFUSAL IS NOT A STALL. Doubling every genuine error would double the
       load on a server that is already saying no, and show it twice as late. */
    let attempts = 0;
    await assert.rejects(
      () => loadOrStall(() => { attempts += 1; return Promise.reject(new Error('permission denied for table social_posts')); }, 5000),
      /permission denied/,
      'a real failure surfaces unchanged',
    );
    checks += 1;
    eq(attempts, 1, 'and is NOT retried — only silence is retried');
  }

  {
    const t0 = Date.now();
    await loadOrStall(() => sleep(60).then(() => 'איטי אבל בסדר'), 400);
    is(Date.now() - t0 < 300, 'a slow-but-answering read is not retried either');
  }

  is(LOAD_TIMEOUT_MS >= 10_000 && LOAD_TIMEOUT_MS <= 30_000, 'the default clock is long enough for a slow phone and short enough to notice');

  /* ═══════════ 2. what the owner is told when it gives up ══════════════════ */
  {
    /*
     * Each screen's catch already reads `friendlyMessage(err, 'טעינה נכשלה.')`.
     * That is what makes §3's wraps enough: TIMED_OUT has to come out of it as
     * a sentence about the server, not as the generic fallback and certainly
     * not as the raw word "TIMEOUT".
     */
    const said = friendlyMessage(new Error(TIMED_OUT), 'טעינה נכשלה.');
    is(!/TIMEOUT/.test(said), 'the raw sentinel never reaches the screen');
    is(said !== 'טעינה נכשלה.', 'and it is not left to the generic fallback');
    is(/[֐-׿]/.test(said), 'what he reads is Hebrew');
    is(/לא הגיב|לא ענה|נסו שוב/.test(said), 'and it says the server did not answer in time, with something to do about it');
  }

  /* ═══════════ 3. every screen, including the ones not written yet ═════════ */
  const ROOT = join(__dirname, '..', '..', 'src', 'app', 'social');
  const pages: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name === 'page.tsx') pages.push(full);
    }
  };
  walk(ROOT);
  is(pages.length >= 12, `all ${pages.length} social screens are scanned, not a hand-written list that the next screen escapes`);

  const bare: string[] = [];
  const clocked: string[] = [];
  for (const full of pages) {
    const src = readFileSync(full, 'utf8');
    const rel = full.slice(full.indexOf('src/app/social'));

    /*
     * A READ WAVE is `Promise.all([` with an array literal. `Promise.all(xs.map(
     * ...))` over writes is not one: hideDiscovered() on a list of rows is work
     * the owner started by pressing a button, with its own busy state, and
     * retrying writes would double-apply them.
     */
    for (const m of src.matchAll(/Promise\.all\(\[/g)) {
      const before = src.slice(Math.max(0, m.index - 40), m.index);
      if (/loadOrStall\(\(\) => $/.test(before) || /inTime\($/.test(before)) clocked.push(rel);
      else bare.push(`${rel} @${src.slice(0, m.index).split('\n').length}`);
    }
  }
  eq(bare, [], 'no screen opens a read wave without a clock on it');
  is(clocked.length >= 18, `and ${clocked.length} read waves are wrapped across the app`);

  /* The dashboard keeps its own, richer version — a stale-wave guard the
     others do not need because they do not poll twenty-seven tables. */
  const dash = readFileSync(join(ROOT, 'page.tsx'), 'utf8');
  is(/const inTime = /.test(dash), 'the dashboard still has its own clock');
  is(/waveRef\.current/.test(dash), 'and its stale-wave guard is untouched');

  /* The screens he actually named, by name, so a refactor cannot quietly
     drop the two that produced the two reports. */
  for (const screen of ['campaigns/page.tsx', 'library/page.tsx', 'groups/page.tsx', 'account/page.tsx', 'settings/page.tsx', 'discover/page.tsx', 'targets/page.tsx', 'history/page.tsx', 'campaigns/[id]/page.tsx']) {
    is(readFileSync(join(ROOT, screen), 'utf8').includes('loadOrStall'), `${screen} loads under a clock`);
  }

  console.log(`screen-stall OK — ${checks} assertions, ${pages.length} screens scanned, ${clocked.length} read waves clocked`);
}

/* Not a top-level await: tsx builds this suite as CJS, which has none. */
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
