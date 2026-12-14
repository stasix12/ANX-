/*
 * ─── "מתחילת השימוש", MEASURED — src/components/social/LifetimeCard.tsx ────
 *
 *   "שיראה את המספר פוסטים שיצאו מתחילת השימוש בתוכנה אצל כל משתמש
 *    ויספור מרגע ההפעלה."                                  13.12.2026
 *
 * The real component with the real compiled Tailwind, through
 * renderToStaticMarkup. Nothing here is a hand-written copy of its markup: a
 * copy stops failing on the day the card changes, which is the one day it
 * needed to fail.
 *
 * HOW THE PROPS ARE BUILT — src/app/social/page.tsx:
 *
 *   <LifetimeCard stats={lifetime} error={lifetimeFailed} />
 *
 * Two props, both reachable on a server pass, so every case below IS the call
 * site rather than a composition around it. `stats` is whatever
 * lifetimeStats() resolved to; `lifetimeFailed` is whether that promise
 * rejected.
 *
 * ─── THE FIGURES ARE REAL, AND THAT IS A RULE HERE ───────────────────────
 *
 *   "אין להציג נתוני דמה, הערכות או מספרים פיקטיביים."
 *
 * Case 1 carries the owner's own account as the database held it on
 * 13.12.2026 — 10,861 published, 1,240 failed, 89.8%, first publication
 * 18.09.2026, of which 265 publications and 725 failures came from rows the
 * queue no longer holds. Those are the widths the card really has to hold,
 * and inventing rounder ones would be measuring a card nobody owns.
 *
 * The two recovery counts are kept APART here on purpose: adding them was a
 * real defect on 13.12.2026 — the card said "מתוכם 990" under a headline
 * whose recovered part is 265.
 *
 * ─── WHAT EACH CASE IS FOR ───────────────────────────────────────────────
 *
 *   1  the owner's own account — four digits in the headline, a thousands
 *      separator in it, a percentage with a decimal, a dd.mm.yyyy date in a
 *      third of a 320px card, AND the disclosure line about the 990.
 *   2  a brand-new account — every figure 0, successRate null and firstAt
 *      null. This is the case that must NOT print "0%" or a made-up date:
 *      the rate column goes to an em dash and a sentence takes the footer.
 *   3  the read in flight — the card's own skeleton. It has a height, and a
 *      card that has no height until its read lands moves the whole scroll
 *      under a thumb that is already travelling.
 *   4  the read failed — one sentence, and the card keeps its place.
 *   5  THE WIDEST THE CARD CAN GET: six figures in the headline, five in the
 *      failure column, and a six-figure recovery count in the footer
 *      sentence. 100.0% is also the longest the rate column ever is.
 */
import { renderSnapshot } from './render-html';
import { LifetimeCard } from '@/components/social/LifetimeCard';
import type { LifetimeStats } from '@/lib/social/client';

const block = (label: string, node: React.ReactNode) => `
  <p style="color:#9aa;font:12px sans-serif;margin:14px 0 4px">${label}</p>
  <div class="lifetime-probe">${renderSnapshot(node)}</div>`;

/* The owner's account, 13.12.2026. Read off the database, not invented. */
const OWNER: LifetimeStats = {
  published: 10861,
  failed: 1240,
  successRate: (10861 / (10861 + 1240)) * 100,
  firstAt: '2026-09-18T11:40:00.000Z',
  recoveredPublished: 265,
  recoveredFailed: 725,
};

const FRESH: LifetimeStats = {
  published: 0,
  failed: 0,
  successRate: null,
  firstAt: null,
  recoveredPublished: 0,
  recoveredFailed: 0,
};

const WIDEST: LifetimeStats = {
  published: 428953,
  failed: 10000,
  successRate: 100,
  firstAt: '2026-09-18T11:40:00.000Z',
  recoveredPublished: 118420,
  recoveredFailed: 9000,
};

const body = [
  block('the owner’s own account — and the line about the 990 it recovered', <LifetimeCard stats={OWNER} />),
  block('a brand-new account — no rate, no first date, and a sentence instead', <LifetimeCard stats={FRESH} />),
  block('the read in flight — the card’s own skeleton', <LifetimeCard stats={null} />),
  block('the read failed — one sentence, and the card keeps its place', <LifetimeCard stats={null} error />),
  block('the widest it can get — six figures, five, and 100.0%', <LifetimeCard stats={WIDEST} />),
  /*
   * 6 — THE ROUNDING BOUNDARY. 10,861 / 5 is 99.954%, which toFixed(1) prints
   * as "100.0%" directly beside a נכשלו column reading 5. The card must not
   * claim a perfect record next to the failures that disprove it.
   */
  block(
    'a rate that rounds to 100% with failures beside it — it may not say 100.0%',
    <LifetimeCard stats={{ published: 10861, failed: 5, successRate: (10861 / 10866) * 100, firstAt: OWNER.firstAt, recoveredPublished: 0, recoveredFailed: 0 }} />,
  ),
  /* 7 — and the other boundary: 1 in 5,001 is 0.0199%, which rounds to 0.0%
     under a headline that says 1. */
  block(
    'a rate that rounds to 0% over a headline of 1',
    <LifetimeCard stats={{ published: 1, failed: 5000, successRate: (1 / 5001) * 100, firstAt: OWNER.firstAt, recoveredPublished: 0, recoveredFailed: 0 }} />,
  ),
  /* 8 — only failures were recovered. The sentence must not start with
     "מתוכם", because none of the headline came from the archive. */
  block(
    'only failures recovered — the sentence may not say "of them"',
    <LifetimeCard stats={{ published: 400, failed: 300, successRate: (400 / 700) * 100, firstAt: OWNER.firstAt, recoveredPublished: 0, recoveredFailed: 300 }} />,
  ),
].join('');

process.stdout.write(
  `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="app.css">
<body class="bg-ink-950">
<div class="social-theme">
  <main class="mx-auto min-w-0 max-w-6xl overflow-x-clip px-4 py-5">${body}</main>
</div>
</body></html>`,
);
