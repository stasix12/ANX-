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
 * §3 renders the real component through renderToStaticMarkup. The dashboard
 * passes it two props and both are reachable without a click, so what is
 * measured here is the call site and not a composition around it.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { LifetimeCard } from '../../src/components/social/LifetimeCard';
import type { LifetimeStats } from '../../src/lib/social/client';

const NAME = 'lifetime card';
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
const html = (stats: LifetimeStats | null, error = false) =>
  renderToStaticMarkup(createElement(LifetimeCard, { stats, error }));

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
  is(/<LifetimeCard stats=\{lifetime\} error=\{lifetimeFailed\} \/>/.test(dash), 'the dashboard renders the card, with both props');

  /*
   * NOT IN THE WAVE. The dashboard's Promise.all re-runs every thirty
   * seconds; lifetimeStats() is six requests. Inside the wave that is ~720
   * extra count queries a day for a figure that cannot move unless a
   * publication finishes — the exact cost this file has twice been trimmed
   * for. The wave runs from `await Promise.all([` to the `]);` that closes it.
   */
  const waveFrom = dash.indexOf('await Promise.all([');
  is(waveFrom > 0, "the dashboard's read wave is where it was");
  const wave = dash.slice(waveFrom, dash.indexOf('\n      ]);', waveFrom));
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

  /* A counter that cannot be read must not take the dashboard down with it. */
  is(/setLifetimeFailed\(true\)/.test(dash), 'a failed read is caught and reported by the card');
  is(!/setLifetime\(null\)/.test(dash), 'and it does NOT discard the last good figure — a stale number beats a blank');
}

/* ══════════ 3. WHAT THE CARD REALLY DRAWS ════════════════════════════ */

/* The owner's own account, 13.12.2026, off the database. */
const OWNER: LifetimeStats = {
  published: 10861,
  failed: 1240,
  successRate: (10861 / (10861 + 1240)) * 100,
  firstAt: '2026-09-18T11:40:00.000Z',
  recovered: 990,
};

{
  const out = html(OWNER);
  is(out.includes('10,861'), 'the headline is the lifetime total, with its thousands separator');
  is(out.includes('1,240'), 'the failures are beside it');
  is(out.includes('89.8%'), 'and the rate to one decimal');
  is(out.includes('18.09.2026'), 'and the first publication on record, as a date in Asia/Jerusalem');
  is(out.includes('מתחילת השימוש'), 'the card says which period it is about');
  is(out.includes('פרסומים לקבוצות'), 'and what the big number counts');

  /*
   * ─── WHERE PART OF THE TOTAL CAME FROM, SAID OUT LOUD ─────────────────
   *
   *   "יש לפרט את מקורות הנתונים ששימשו לשחזור"
   *
   * The figure above is larger than the queue, so a person who counts the
   * history screen's rows will find fewer. Without this line that gap is the
   * card looking wrong.
   */
  is(out.includes('990'), 'the recovered count is disclosed');
  is(/מתוכם[^<]*שוחזרו מיומן הפעילות/.test(out.replace(/<!--[\s\S]*?-->/g, '')), 'in one sentence that says where they came from');

  /* The headline is the largest thing on the card — it is the request. */
  const head = /text-\[clamp\(34px,11vw,46px\)\][^>]*>([^<]*)</.exec(out);
  is(head !== null && head[1].includes('10,861'), 'and it is the figure in the largest type on the card');
}

{
  /* A BRAND-NEW ACCOUNT. The case that must not invent anything. */
  const out = html({ published: 0, failed: 0, successRate: null, firstAt: null, recovered: 0 });
  is(out.includes('>0<'), 'a fresh account shows a real zero for what it has published');
  is(!out.includes('0%') && !out.includes('0.0%'), 'but NOT a 0% success rate, which would read as a catastrophe');
  is((out.match(/—/g) ?? []).length === 2, 'the rate and the first date are both em dashes — the honest answer to "there is none"');
  is(!/\d{2}\.\d{2}\.\d{4}/.test(out), 'and no date is printed at all, invented or otherwise');
  is(out.includes('המונה יתחיל לספור מהפרסום הראשון'), 'with one sentence saying the counter has not started yet');
  is(!/שוחזרו מיומן הפעילות/.test(out), 'and nothing about recovery, because nothing was recovered');
}

{
  /* RECOVERED = 0 ON A BUSY ACCOUNT: the disclosure line is conditional, not
     decorative. A second tenant on the same installation really is in this
     state. */
  const out = html({ published: 8565, failed: 3089, successRate: 73.5, firstAt: '2026-10-01T01:29:00.000Z', recovered: 0 });
  is(out.includes('8,565'), 'the total is drawn');
  is(!/שוחזרו מיומן הפעילות/.test(out), 'and the recovery line is absent when there is nothing to disclose');
}

{
  /* THE READ IN FLIGHT. A skeleton, and not the failure sentence. */
  const out = html(null);
  is(out.includes('skeleton-shimmer'), 'before the read lands the card holds its height with its own skeleton');
  is(!out.includes('לא הצלחנו לקרוא את המונה'), 'and says nothing about a failure that has not happened');
  is(out.includes('מתחילת השימוש'), 'the title is already there, so the card does not appear from nowhere');
}

{
  /*
   * THE READ FAILED. One sentence. A skeleton that will never resolve is the
   * screen claiming to load something it has given up on.
   */
  const out = html(null, true);
  is(out.includes('לא הצלחנו לקרוא את המונה'), 'a failed read says so');
  is(!out.includes('skeleton-shimmer'), 'and stops pretending to load');
}

{
  /* A FAILURE WITH A FIGURE ALREADY IN HAND keeps drawing the figure: the
     dashboard holds the last good value on purpose. */
  const out = html(OWNER, true);
  is(out.includes('10,861'), 'a figure already read survives a later failure');
  is(!out.includes('לא הצלחנו לקרוא את המונה'), 'and the card does not replace a real number with an apology');
}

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
