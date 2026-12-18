/*
 * ─── המונה מתחילת השימוש, על המסך ─────────────────────────────────────────
 *
 *   "שיראה את המספר פוסטים שיצאו מתחילת השימוש בתוכנה אצל כל משתמש
 *    ויספור מרגע ההפעלה."                                  13.12.2026
 *
 * worker/test/lifetime-count-db.test.ts already proves the MECHANISM against a
 * real Postgres: that the archive fills as rows are deleted, that the backfill
 * can be re-run without double counting, and that deleting every post leaves
 * the total where it was. This file is about the other half — the half that
 * was asked for in those words and that a database test cannot see:
 *
 *   "אין להסתפק בחיבור ויזואלי של המונה."
 *
 * Which cuts both ways. A counter nothing renders answers nothing; and a
 * number rendered from the wrong source answers wrongly while looking right.
 * So this asks three questions, in this order:
 *
 *   1  does the READ add both sources, or is it a count of the queue wearing
 *      a lifetime label?
 *   2  does the SCREEN pay for it on every thirty-second poll?
 *   3  does the CARD draw the figures it is handed — and, where there is no
 *      figure, does it say so instead of printing a zero?
 *
 * §3 is gone with the card it was about — see the note where it stood. The
 * passes it two props and both are reachable without a click, so what is
 * measured here is the call site and not a composition around it.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import type { LifetimeStats } from '../../src/lib/social/client';

const NAME = 'lifetime read';
let checks = 0;
const is = (cond: unknown, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};
const eq = (a: unknown, b: unknown, what: string) => {
  checks += 1;
  assert.deepEqual(a, b, what);
};

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
/* Comments stripped, so no negative assertion can be satisfied by prose — the
   fault nav-more.test.ts hit on its own gravestone comment. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* ══════════ 1. THE READ ADDS BOTH SOURCES ════════════════════════════ */

{
  const client = code(src('src/lib/social/client.ts'));
  const from = client.indexOf('export async function lifetimeStats');
  is(from > 0, 'lifetimeStats() exists');
  const fn = client.slice(from, client.indexOf('\n}', from));

  /*
   * THE WHOLE POINT, PINNED. social_queue.post_id and .target_id are both ON
   * DELETE CASCADE, so a count of that table is a count of what has not yet
   * been deleted. On the live database on 13.12.2026 it was 992 publications
   * short. If this ever becomes one read again, the card goes back to being a
   * queue count with a lifetime label on it.
   */
  is(/from\('social_queue'\)/.test(fn), 'it reads the live queue');
  is(/from\('social_publication_archive'\)/.test(fn), 'AND the archive of rows the queue no longer holds');
  is(
    /published\s*=\s*\(livePub\.count \?\? 0\) \+ \(archPub\.count \?\? 0\)/.test(fn),
    'and the total is the SUM of the two, not either one of them',
  );
  is(/failed\s*=\s*\(liveFail\.count \?\? 0\) \+ \(archFail\.count \?\? 0\)/.test(fn), 'the failures likewise');

  /* Four head counts and nothing transferred but the numbers — this runs on a
     phone, against Tokyo. */
  const heads = fn.match(/head\(\)/g) ?? [];
  is(heads.length === 4, `four head counts, not a table scan (found ${heads.length})`);
  is(/count: 'exact' as const, head: true/.test(fn), "and they are exact counts with head: true");

  /* NULL IS NOT ZERO. An account with nothing finished has no success rate. */
  is(/finished > 0 \? \(published \/ finished\) \* 100 : null/.test(fn), 'the rate is null before anything has finished, never 0');

  /*
   * ─── WHOSE NUMBER IT IS, IS POSTGRES'S DECISION ────────────────────────
   *
   *   "הפרדת נתונים מלאה בין חשבונות משתמשים"
   *
   * and deliberately NOT a filter in this function: "Never trust an ID sent
   * from the frontend alone". Both tables carry the identical RLS predicate
   * (asserted in §4), so a tenant filter here would at best duplicate it and
   * at worst disagree with it.
   */
  is(!/tenant_id/.test(fn), 'and it never filters on tenant_id itself — RLS does that, identically on both tables');

  /* No invented numbers anywhere in the read. */
  is(!/\b(24580|23350|96\.2)\b/.test(fn), 'and no figure from any screenshot is hard-coded in it');
}

/* ══════════ 2. THE SCREEN DOES NOT PAY FOR IT EVERY THIRTY SECONDS ════ */

{
  const dash = code(src('src/app/social/page.tsx'));
  /* The card is gone (18.12.2026). What the screen must still do is HAND
     the figure to something — an unread total is the same as no total. */
  is(!/LifetimeCard/.test(dash), 'the deleted card is not referenced by the dashboard any more');
  is(/<LifetimeStrip stats=\{lifetime\} today=\{data\.today\} \/>/.test(dash), 'the strip is what the read is drawn into now');

  /*
   * NOT IN THE WAVE. The dashboard's Promise.all re-runs every thirty
   * seconds; lifetimeStats() is six requests. Inside the wave that is ~720
   * extra count queries a day for a figure that cannot move unless a
   * publication finishes — the exact cost this file has twice been trimmed
   * for. The wave runs from `await Promise.all([` to the `]);` that closes it.
   */
  /*
   * ANCHORED ON Promise.all AND NOT ON THE await BESIDE IT. Since
   * 18.12.2026 the wave is wrapped in inTime(), because a stalled fetch
   * used to leave this screen on its skeleton for ever — see
   * worker/test/load-timeout.test.ts. The claim below is about what is
   * INSIDE the batch, which no wrapper changes, so the slice stops caring
   * what is around it and closes on either spelling.
   */
  const waveFrom = dash.indexOf('Promise.all([');
  is(waveFrom > 0, "the dashboard's read wave is where it was");
  const closes = ['\n      ]));', '\n      ]);']
    .map((end) => dash.indexOf(end, waveFrom))
    .filter((at) => at > 0);
  is(closes.length > 0, 'and it closes where this file can find it');
  const wave = dash.slice(waveFrom, Math.min(...closes));
  is(!/lifetimeStats\(/.test(wave), 'and lifetimeStats() is NOT in it');

  /*
   * IT IS KEYED ON THE ONE THING THAT MOVES IT. `today + failedToday` is the
   * count of publications that reached a final status since midnight — it is
   * already on screen and already paid for. When it goes up, the lifetime
   * total is one larger, which is exactly when the card must re-read.
   */
  is(
    /const finishedToday = data \? data\.today \+ data\.failedToday : -1;/.test(dash),
    'the trigger is the day’s finished publications, read off state the screen already has',
  );
  is(/\}, \[finishedToday\]\);/.test(dash), 'and that is the effect’s only dependency, so a quiet hour costs nothing');
  is(/if \(finishedToday < 0\) return;/.test(dash), 'with -1 ("nothing read yet") held apart from a real count of zero');

  /*
   * A counter that cannot be read must not take the dashboard down with it.
   * It used to be reported by the card's own sentence; the card is gone
   * (18.12.2026) and the strip has no error state to be told about, so what
   * is asserted now is the rejection HANDLER — the half that always
   * mattered. A promise whose rejection nothing catches is an unhandled
   * rejection, and in this screen that is a dashboard that stops polling.
   */
  is(/lifetimeStats\(\)\.then\(/.test(dash), 'the read is taken with a rejection handler, not a bare await');
  is(!/setLifetimeFailed/.test(dash), 'and the flag the deleted card used is gone with it, not left as dead wiring');
  is(!/setLifetime\(null\)/.test(dash), 'and it does NOT discard the last good figure — a stale number beats a blank');
}

/* ══════════ 3. THE CARD THAT USED TO BE HERE ════════════════════════ *
 *
 * "את זה תמחק" — 18.12.2026, pointing at the card.
 *
 * §3 rendered LifetimeCard and asserted what it drew: the headline, the
 * three supporting figures, the recovered-rows line, the sentence shown to
 * an account that has never published, and the one shown when the read
 * failed. The component is deleted, so the section is deleted with it — a
 * test kept alive against a file that no longer exists is how a suite starts
 * lying about what it covers.
 *
 * WHAT TOOK ITS PLACE: worker/test/lifetime-strip.test.ts, which asks the
 * same question of the component that now carries the figure, against the
 * brief that specified it.
 *
 * WHAT DID NOT MOVE: §1, §2 and §4 below. They are about the READ, about
 * what the screen pays for it, and about the predicate that scopes both
 * tables to one account — none of which was ever the card's claim, and all
 * of which are as true today as yesterday. That is also why this file was
 * renamed from lifetime-card to lifetime-read.
 */

/* ══════════ 4. ONE PREDICATE, ON BOTH TABLES ═════════════════════════ */

{
  /*
   * "הפרדת נתונים מלאה בין חשבונות משתמשים" is only true if the ARCHIVE is
   * scoped the same way the queue is. Two different predicates would be two
   * different answers to "whose publication was this", and the sum of them
   * would belong to nobody.
   */
  const v53 = src('supabase/social-schema-v53.sql');
  is(
    /create policy "admin select" on public\.social_publication_archive/.test(v53),
    'the archive has a select policy of its own',
  );
  is(
    /tenant_id in \(select unnest\(social_tenant_ids\(\)\)\)/.test(v53),
    'and it is the same predicate social_queue carries — the account decides, not the query',
  );
  is(
    !/for (insert|update|delete) on public\.social_publication_archive/.test(v53),
    'and nothing may write to it through the API: only the trigger and the backfill, both security definer',
  );
}

console.log(`${NAME} OK — ${checks} assertions`);
