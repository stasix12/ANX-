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

  /*
   * ─── 14.12.2026 · A SUBSET IS COUNTED OVER THE THING IT IS A SUBSET OF ──
   *
   * This returned one `recovered: archPub + archFail`, and the card drew it
   * under the headline as "מתוכם N" — "of them". The headline is
   * livePub + archPub, so the figure was overstated by every recovered
   * FAILURE: 990 on the live account where the true subset was 265, and on a
   * cleared queue it can exceed the total it claims to be part of.
   */
  is(/recoveredPublished: archPub\.count \?\? 0/.test(fn), 'the recovered publications are counted on their own');
  is(/recoveredFailed: archFail\.count \?\? 0/.test(fn), 'and the recovered failures on theirs');
  is(!/recovered: /.test(fn), 'with no single `recovered` for a caller to add the two together by mistake');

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
   * ─── 14.12.2026 · "אין את המונה" ──────────────────────────────────────
   *
   * THE CARD SHIPPED, THE BUNDLE SERVED IT, AND HE COULD NOT SEE IT. It was
   * below the runs — past a queue of 227 rows and a swiper of campaign cards
   * — and on a phone that is not "further down", it is missing. Measured at
   * 360px in a browser, a block of its own above the queue cost 188px, which
   * would have left this screen TALLER than it was before the compaction he
   * asked for and then had the activity feed deleted to get.
   *
   * So the figure itself rides the sub-line the published tile already draws,
   * which costs nothing: the strip measured 82px before and after. These two
   * pins are what stops it drifting back below the fold.
   */
  is(
    /lifetime && lifetime\.published > 0 && data\.weekPublished\s*\n?\s*\? `\$\{data\.weekPublished\} השבוע · \$\{lifetime\.published\.toLocaleString\('he-IL'\)\} סה״כ`/.test(dash),
    'the published tile’s sub-line carries BOTH figures, on the first screen',
  );
  /*
   * ─── 14.12.2026 · והשבועי חזר, בלי לוותר על המונה ───────────────
   *
   *   "מאשר הכל" — to restoring "223 מתחילת השבוע" AND keeping
   *   the counter visible. The counter had REPLACED the weekly line here.
   *
   * Both fit on the one line, measured rather than hoped: 79/82/86/91/84/84px
   * at 320/360/390/430/768/1280, the same six numbers the line measured
   * carrying the counter alone. So this pin is on the figure that was lost.
   */
  is(
    /\$\{data\.weekPublished\} השבוע · /.test(dash),
    'the weekly figure is back on the line it was taken off, ahead of the total',
  );
  /* AND THE SINGLE-FIGURE FORMS STILL EXIST, both of them: a brand-new
     account has no total, and a Sunday morning has no week. */
  is(
    /\? `\$\{lifetime\.published\.toLocaleString\('he-IL'\)\} סה״כ`/.test(dash),
    'a week with nothing in it still shows the total on its own',
  );
  /*
   * ABOVE THE QUEUE, which is the whole point: the first version of this pin
   * only required the strip to come before <LifetimeCard />, and the card is
   * itself below the queue and the campaign swiper — so the pin would have
   * held with the figure exactly where he could not find it. The hero is the
   * first thing under the strip, so this is the real fold.
   */
  const subAt = dash.indexOf('lifetime && lifetime.published > 0');
  is(subAt > 0, 'the sub-line is where this file can find it');
  is(subAt < dash.indexOf('<LiveQueueHero'), 'and it is read BEFORE the queue hero — on the first screen, not under 227 rows');
  is(subAt < dash.indexOf('<CardSwiper'), 'and before the campaign swiper that sat between it and the card');

  /*
   * A ZERO MUST NOT SILENCE THE LINE'S FALLBACK. `lifetime` is an OBJECT, so
   * testing it for truthiness alone would make a read that came back with
   * published === 0 hide a weekly figure that is not zero. The two cannot
   * disagree against a healthy database — the week is a subset of the total —
   * which is exactly why the only way to see that disagreement on screen is
   * a bad read, and a bad read must not win over a good one.
   */
  is(/lifetime && lifetime\.published > 0/.test(dash), 'the lifetime line is drawn only when the counter has something to say');
  is(/: data\.weekPublished\s*\n?\s*\? `\$\{data\.weekPublished\} מתחילת השבוע`/.test(dash), 'with the weekly figure still there until the count arrives');

  /*
   * ─── 14.12.2026 · AND IT BELONGS TO ONE ACCOUNT ────────────────────────
   *
   * "אצל כל משתמש". Every other figure on this screen is re-read every thirty
   * seconds, so a stale one survives at most one poll; this one is re-read
   * only when the day's counters move, and on a quiet account they do not
   * move for hours. Without this, signing in as somebody else would leave the
   * previous account's lifetime total in the strip for the rest of the
   * session — a number that is right about the wrong person.
   */
  is(/onAccountChange\(\(\) => \{\s*\n\s*setLifetime\(null\);\s*\n\s*setLifetimeFailed\(false\);/.test(dash), 'the counter is dropped the moment the signed-in account changes');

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
   * IT IS KEYED ON WHAT MOVES IT. The day's published and failed counts are
   * already on screen and already paid for; when either moves, a publication
   * has just reached a final status and the lifetime total is one different.
   */
  is(
    /const publishedToday = data \? data\.today : -1;/.test(dash) && /const failedToday = data \? data\.failedToday : -1;/.test(dash),
    'the trigger is the day’s finished publications, read off state the screen already has',
  );
  is(/if \(publishedToday < 0\) return;/.test(dash), 'with -1 ("nothing read yet") held apart from a real count of zero');

  /*
   * ─── 14.12.2026 · TWO DEPENDENCIES, NEVER THEIR SUM ────────────────────
   *
   * It was `data.today + data.failedToday`, and a sum is blind to a RETRY:
   * retryQueueItem updates the row in place, so a failed row going back out
   * leaves the sum where it was while the lifetime split really did change.
   * The card then drew a published count one too low and a failed count one
   * too high until some unrelated publication moved the sum.
   */
  is(
    /\}, \[publishedToday, failedToday, lifetimeRetryAt\]\);/.test(dash),
    'and the two are separate dependencies, so a retry that swaps one for the other is seen',
  );
  is(!/data\.today \+ data\.failedToday/.test(dash), 'they are never added together into one number');

  /*
   * ─── 14.12.2026 · AND A FAILED READ MUST BE RETRYABLE ──────────────────
   *
   * With only the day counters in the deps a failure was PERMANENT: on a
   * quiet account they do not move for hours, so one dropped request left
   * the card reading "לא הצלחנו לקרוא את המונה." for the rest of the
   * session. Pull-to-refresh could not clear it either — every refresh on
   * this screen goes through load(), and load() does not move a counter that
   * has not changed. The one thing a person reaches for could not help.
   */
  is(
    /const lifetimeRetryAt = lifetimeFailed && updatedAt \? updatedAt\.getTime\(\) : 0;/.test(dash),
    'while the counter is failed, every successful refresh is also a retry',
  );
  is(
    /lifetimeFailed && updatedAt \?/.test(dash) && /: 0;/.test(dash),
    'and it is a constant 0 while the counter is healthy, so a quiet hour still costs nothing',
  );

  /* A counter that cannot be read must not take the dashboard down with it. */
  is(/setLifetimeFailed\(true\)/.test(dash), 'a failed read is caught and reported by the card');
  /*
   * ─── 14.12.2026 · SCOPED TO THE READ, BECAUSE ONE PLACE MAY BLANK IT ────
   *
   * This read `!/setLifetime(null)/` over the whole file, which was right
   * while nothing was allowed to blank the figure. An account change now is:
   * a number that belongs to the previous user must go, and go at once. So
   * the rule is pinned where it was always about — the read's own failure
   * arm — and the one legal blanking is pinned separately, above.
   */
  const readFrom = dash.indexOf('lifetimeStats().then(');
  is(readFrom > 0, 'the read is where this file can find it');
  const readBody = dash.slice(readFrom, dash.indexOf('[publishedToday, failedToday, lifetimeRetryAt]', readFrom));
  is(!/setLifetime\(null\)/.test(readBody), 'and it does NOT discard the last good figure — a stale number beats a blank');
  is((dash.match(/setLifetime\(null\)/g) ?? []).length === 1, 'and exactly one place in the file blanks it: the account change');
}

/* ══════════ 3. WHAT THE CARD REALLY DRAWS ════════════════════════════ */

/* The owner's own account, 13.12.2026, off the database. */
const OWNER: LifetimeStats = {
  published: 10861,
  failed: 1240,
  successRate: (10861 / (10861 + 1240)) * 100,
  firstAt: '2026-09-18T11:40:00.000Z',
  recoveredPublished: 265,
  recoveredFailed: 725,
};

{
  const out = html(OWNER);
  is(out.includes('10,861'), 'the headline is the lifetime total, with its thousands separator');
  is(out.includes('1,240'), 'the failures are beside it');
  is(out.includes('89.8%'), 'and the rate to one decimal');
  is(out.includes('18.09.2026'), 'and the first publication on record, as a date in Asia/Jerusalem');
  is(out.includes('מתחילת השימוש'), 'the card says which period it is about');
  /* NOT "לקבוצות": social_targets.channel also allows facebook_page and
     instagram, and not one of the six reads filters on channel. */
  is(out.includes('פרסומים שיצאו'), 'and what the big number counts, in words no narrower than the count');
  is(!out.includes('פרסומים לקבוצות'), 'and it does not claim a channel the count was never filtered on');

  /*
   * ─── WHERE PART OF THE TOTAL CAME FROM, SAID OUT LOUD ─────────────────
   *
   *   "יש לפרט את מקורות הנתונים ששימשו לשחזור"
   *
   * The figure above is larger than the queue, so a person who counts the
   * history screen's rows will find fewer. Without this line that gap is the
   * card looking wrong.
   */
  /*
   * THE DISCLOSURE IS ABOUT THE HEADLINE, so the number in it is the subset
   * of the headline and not the whole archive. 990 is what this card really
   * printed on 13.12.2026, and it was wrong by every recovered failure.
   */
  const text = out.replace(/<!--[\s\S]*?-->/g, '');
  is(text.includes('265'), 'the recovered PUBLICATIONS are disclosed');
  is(text.includes('725'), 'and the recovered failures, named as failures');
  is(!text.includes('990'), 'and the two are never added into one figure under the published headline');
  /* "מיומן הפעילות" is the wrong source for everything the v53 BEFORE DELETE
     trigger archived, which after the one-off backfill is every new row. */
  is(!/מיומן הפעילות/.test(text), 'and the line does not name a source most of those rows never came from');
  is(/שוחזרו משורות שכבר נמחקו/.test(text), 'it says the one thing that is true of both of the archive’s writers');

  /*
   * ─── 14.12.2026 · THE CARD IS A ROW NOW, NOT A TOWER ──────────────────
   *
   * The 46px headline is gone with the move: the figure a person reads first
   * is up in the strip, and this card carries the rest of the answer in the
   * four-column shape the strip itself uses. What still has to be true is
   * that the total LEADS its row — it is the one the request was about — and
   * that the card never costs the screen a block the compaction cannot pay
   * for.
   */
  const lead = /text-\[clamp\(17px,5vw,22px\)\][^>]*>([^<]*)</.exec(out);
  is(lead !== null && lead[1].includes('10,861'), 'the total leads the row, in the larger of the two figure sizes');
  is(!/clamp\(34px,11vw,46px\)/.test(out), 'and no 46px headline is drawn on a screen that was shortened on purpose');
  is((out.match(/grid-cols-4/g) ?? []).length === 1, 'the four facts sit in one row of four, not in a tower');
}

{
  /* A BRAND-NEW ACCOUNT. The case that must not invent anything. */
  const out = html({ published: 0, failed: 0, successRate: null, firstAt: null, recoveredPublished: 0, recoveredFailed: 0 });
  is(out.includes('>0<'), 'a fresh account shows a real zero for what it has published');
  is(!out.includes('0%') && !out.includes('0.0%'), 'but NOT a 0% success rate, which would read as a catastrophe');
  is((out.match(/—/g) ?? []).length === 2, 'the rate and the first date are both em dashes — the honest answer to "there is none"');
  is(!/\d{2}\.\d{2}\.\d{4}/.test(out), 'and no date is printed at all, invented or otherwise');
  is(out.includes('המונה יתחיל לספור מהפרסום הראשון'), 'with one sentence saying the counter has not started yet');
  is(!/שוחזרו/.test(out), 'and nothing about recovery, because nothing was recovered');
}

{
  /* RECOVERED = 0 ON A BUSY ACCOUNT: the disclosure line is conditional, not
     decorative. A second tenant on the same installation really is in this
     state. */
  const out = html({ published: 8565, failed: 3089, successRate: 73.5, firstAt: '2026-10-01T01:29:00.000Z', recoveredPublished: 0, recoveredFailed: 0 });
  is(out.includes('8,565'), 'the total is drawn');
  is(!/שוחזרו/.test(out), 'and the recovery line is absent when there is nothing to disclose');
}

{
  /*
   * ─── 14.12.2026 · THE RATE MAY NOT ARGUE WITH THE CELL BESIDE IT ───────
   *
   * `successRate.toFixed(1)` ROUNDS, and rounding crosses both boundaries the
   * card's columns stand on. One failure in 2,001 is enough for the top one.
   */
  const near100 = html({ published: 10861, failed: 5, successRate: (10861 / 10866) * 100, firstAt: OWNER.firstAt, recoveredPublished: 0, recoveredFailed: 0 });
  is(!near100.includes('100.0%'), 'a rate of 99.954% is not printed as 100.0% beside a failure count of 5');
  is(near100.includes('99.95%'), 'it widens a decimal instead — 99.95%, which is the arithmetic');

  const near0 = html({ published: 1, failed: 5000, successRate: (1 / 5001) * 100, firstAt: OWNER.firstAt, recoveredPublished: 0, recoveredFailed: 0 });
  is(!/>0\.0%</.test(near0), 'and 0.0199% is not printed as 0.0% under a headline that says 1');
  is(near0.includes('0.02%'), 'and widens one there too, until the figure stops reading as nothing');

  /* THE TWO EXACT CASES STAY EXACT — they are not roundings at all. */
  const perfect = html({ published: 500, failed: 0, successRate: 100, firstAt: OWNER.firstAt, recoveredPublished: 0, recoveredFailed: 0 });
  is(perfect.includes('100.0%'), 'a real 100% — no failures at all — still reads 100.0%');
  const none = html({ published: 0, failed: 12, successRate: 0, firstAt: null, recoveredPublished: 0, recoveredFailed: 0 });
  is(none.includes('0.0%'), 'and a real 0% — nothing has ever succeeded — still reads 0.0%');
}

{
  /*
   * ONLY FAILURES RECOVERED. The sentence may not open with "מתוכם": none of
   * the headline came from the archive, so there is no "them" to be part of.
   */
  const out = html({ published: 400, failed: 300, successRate: (400 / 700) * 100, firstAt: OWNER.firstAt, recoveredPublished: 0, recoveredFailed: 300 });
  const text = out.replace(/<!--[\s\S]*?-->/g, '');
  is(/300 כשלונות שוחזרו/.test(text), 'the recovered failures are disclosed on their own');
  is(!/מתוכם/.test(text), 'and the line does not call them a subset of a headline they are not in');
}

{
  /* THE CLEARED QUEUE — the case v53 exists for, and the one where the old
     single `recovered` could exceed the headline it claimed to be part of. */
  const out = html({ published: 40, failed: 300, successRate: (40 / 340) * 100, firstAt: OWNER.firstAt, recoveredPublished: 40, recoveredFailed: 300 });
  const text = out.replace(/<!--[\s\S]*?-->/g, '');
  is(!text.includes('340'), 'with everything recovered, no figure on the card is the sum of the two archives');
  is(/40 פרסומים ו-300 כשלונות שוחזרו/.test(text), 'each is named by what it counts');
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
