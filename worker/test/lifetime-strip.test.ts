/*
 * ─── רצועת ההישג, לפי המפרט ───────────────────────────────────────────────
 *
 *   "יש להוסיף ללוח הבקרה רכיב קומפקטי המציג את סך כל הפרסומים שבוצעו
 *    בהצלחה מאז תחילת השימוש במערכת… גובה קומפקטי של 44–48 פיקסלים בלבד…
 *    ללא אפקטים זוהרים, ללא ניאון וללא אנימציות מוגזמות… להציג נתוני אמת
 *    בלבד… אין להגדיר מספר קבוע בקוד."                       18.12.2026
 *
 * WHY A FILE OF ITS OWN WHEN lifetime-count-db.test.ts EXISTS. That one
 * proves the MECHANISM against a real Postgres — that the archive fills as
 * rows are deleted, that the backfill cannot double count, that deleting
 * every post leaves the total where it was. None of that is what this brief
 * asks about. This brief is a list of properties of a rectangle, and every
 * item on it is checkable: a height, a radius, a border, an absence of glow,
 * a thousands separator, and a number that comes from the database rather
 * than from the code.
 *
 * THE HEIGHT IS MEASURED IN A BROWSER AND NOT HERE. dashboard-size.test.ts
 * renders the strip inside the real column at 360/390/430 and holds the whole
 * screen under a ceiling that moved by exactly this element's 60px. What is
 * asserted below is the class that FIXES the height (h-12 with
 * overflow-hidden, so content cannot grow it) — the two together are the
 * claim, and neither alone is.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LifetimeStrip } from '@/components/social/LifetimeStrip';
import type { LifetimeStats } from '@/lib/social/client';

let checks = 0;
const is = (cond: unknown, msg: string) => {
  checks += 1;
  assert.ok(cond, msg);
};
const eq = (a: unknown, b: unknown, msg: string) => {
  checks += 1;
  assert.deepEqual(a, b, msg);
};

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const STRIP = src('src/components/social/LifetimeStrip.tsx');
const PAGE = src('src/app/social/page.tsx');
/* The page WITHOUT its comments. page.tsx explains the card's removal in
   prose, and prose that names a deleted component must not fail the rule
   that the component is not RENDERED — the note is the opposite of a
   regression, it is the record of one being avoided. */
const PAGE_CODE = PAGE.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');

/** The file with every /* … *\/ and // comment removed — so a hex colour or a
    digit QUOTED IN PROSE never fails a rule that is about code. */
const CODE = STRIP.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const stats = (over: Partial<LifetimeStats> = {}): LifetimeStats => ({
  published: 12847,
  failed: 518,
  successRate: 96.1,
  firstAt: '2026-05-02T08:00:00Z',
  recovered: 992,
  ...over,
});

const draw = (s: LifetimeStats | null, today: number) =>
  renderToStaticMarkup(createElement(LifetimeStrip, { stats: s, today }));

/* ═══════════════════════════════ 1. the shape the brief specified ════════ */

is(/\bh-12\b/.test(CODE), 'the height is FIXED (h-12 = 48px), inside the 44–48 the brief allows');
is(/overflow-hidden/.test(CODE), 'and overflow-hidden, so a long label cannot grow it past that');
is(/rounded-\[14px\]/.test(CODE), 'the radius is the 14px the brief names, not the theme default');
is(/border border-ink-700/.test(CODE), 'one hairline border in the blue-grey token');
is(/bg-gradient-to-l from-ink-900 via-ink-800 to-ink-900/.test(CODE), 'a two-stop gradient in the existing dark-blue tones');

/*
 * "ללא אפקטים זוהרים, ללא ניאון וללא אנימציות מוגזמות" — four families of
 * class, none of which may appear. This is the assertion that fails the day
 * somebody adds a glow back because it looked flat in a screenshot.
 */
for (const banned of ['shadow-', 'ring-', 'animate-', 'transition', 'blur-', 'drop-shadow']) {
  is(!CODE.includes(banned), `no "${banned}" anywhere in the strip — the brief rules out glow and animation`);
}

/*
 * EVERY COLOUR IS A TOKEN. A hex in the markup is a colour that cannot
 * re-resolve in light mode, which is what contrast.test.ts would then fail on
 * — later, and about a different file.
 */
is(!/#[0-9a-fA-F]{3,8}\b/.test(CODE), 'no literal hex colour: ink-/mist-/warning-/success-/brand- tokens only');

/* ═══════════════════════ 2. the number comes from the database ═══════════ */

is(/stats\.published\.toLocaleString\('he-IL'\)/.test(CODE), 'the figure is stats.published, formatted with the thousands separator the brief asks for');
is(!/\?\?\s*0|\|\|\s*0/.test(CODE), 'NO fallback to zero anywhere: a 0 that means "not read yet" is the one lie a counter must not tell');

/*
 * "אין להתייחס למספר המופיע ברפרנס העיצובי ואין להגדיר מספר קבוע בקוד."
 * No multi-digit literal may appear in the code at all — not 12847, and not
 * the 12,847 from the reference image. Pixel sizes inside class names are
 * excluded, since those are the brief's OWN numbers.
 */
const withoutClasses = CODE
  /* class attributes, and the FRAME constant they are factored into */
  .replace(/className=\{?[`'"][\s\S]*?[`'"]\}?/g, '')
  .replace(/const FRAME =[\s\S]*?;/, '')
  /* arbitrary values — [14px], [clamp(…)] — which are the brief's own numbers */
  .replace(/\[[\d.,a-z%()\s-]+\]/g, '')
  /* the design tokens' scale steps: ink-700 is a colour name, not a figure */
  .replace(/\b(?:ink|mist|brand|success|warning|error)-\d{3}\b/g, '')
  /* and the SVG path data, which is geometry */
  .replace(/d="[^"]*"/g, '');
const literals = withoutClasses.match(/\b\d{3,}\b/g) ?? [];
eq(literals, [], `no hard-coded figure in the component (found: ${literals.join(', ') || 'none'})`);

/* ═══════════════ 3. the regression that shipped for ten minutes ══════════ */

/*
 * THE NUMBER IS NEVER THE THING THAT GIVES WAY.
 *
 * The first build made the figure's group `flex-1 min-w-0` with `truncate` on
 * the number itself. At 360px the label took the room and the figure was
 * squeezed to ZERO WIDTH: the strip rendered two gold sprigs with nothing
 * between them, which the screenshot caught and no assertion would have.
 * So the rule is pinned: the sentence is the flexible group, the figures are
 * not, and the number carries no truncate.
 */
const figureGroup = CODE.match(/<span className="flex shrink-0 items-center gap-1">[\s\S]*?<\/span>/)?.[0] ?? '';
is(figureGroup.includes('stats.published'), 'the figure sits in a shrink-0 group');
is(!/truncate[^"]*"[^>]*>\s*\{stats\.published/.test(CODE), 'and the number itself never carries truncate');
is(/flex min-w-0 flex-1 flex-col/.test(CODE), 'the LABEL is the flexible group — it is what truncates when the strip is narrow');

/* ═══════════════════════════ 4. what it draws ════════════════════════════ */

{
  const html = draw(stats(), 107);
  is(html.includes('12,847'), 'the total is drawn with its thousands separator');
  is(html.includes('+107'), "today's addition is drawn");
  is(html.includes('text-success-400'), 'and it is green, as the brief asks');
  is(html.includes('text-warning-400'), 'the laurels are the gold token');
  is(!html.includes('518'), 'nothing else from the stats leaks onto the strip — this is one figure, not a report');
}

{
  /* A BIGGER NUMBER IS NOT A DIFFERENT COMPONENT. The separator has to hold
     at the scale this account will actually reach. */
  const html = draw(stats({ published: 1_250_000 }), 0);
  is(html.includes('1,250,000'), 'seven figures separate correctly too');
  is(html.includes('+0'), 'a day with nothing yet still prints its own zero rather than hiding the column');
}

{
  /* NOTHING READ YET. The skeleton is the frame at its true height with NO
     number in it — a zero here would be a fabricated total. */
  const html = draw(null, 0);
  is(!/>\s*0\s*</.test(html), 'before the read resolves the strip prints no total at all');
  is(html.includes('h-12'), 'but it still occupies the same 48px, so the column does not jump when the figure lands');
}

/* ═════════════════════ 5. where the dashboard puts it ════════════════════ */

/*
 * "מתחת לכרטיסי הסטטיסטיקה היומית ומעל הבאנר של הרובוט." Position is the
 * requirement here, not a preference: the tiles above say what happened
 * today, and this says what has happened ever. Read anywhere else, the two
 * figures stop being read against each other.
 */
const stripAt = PAGE.indexOf('<LifetimeStrip');
const stripEndOfTiles = PAGE.indexOf('<StatStrip');
const heroAt = PAGE.indexOf('<LiveQueueHero');
is(stripAt > 0, 'the dashboard renders the strip');
is(stripEndOfTiles > 0 && stripAt > stripEndOfTiles, 'below the daily tiles');
is(heroAt > 0 && stripAt < heroAt, 'and above the robot banner');
is(/<LifetimeStrip stats=\{lifetime\} today=\{data\.today\} \/>/.test(PAGE), 'it is handed the SAME lifetime read the card below uses — one read, so the two can never disagree');

/*
 * AND THE READ REFRESHES ITSELF. "לעדכן את המונה אוטומטית לאחר כל פרסום
 * מוצלח" — the dashboard keys lifetimeStats() on the day's finished count, so
 * the total moves the moment a publication lands. Pinned here because the
 * requirement is about the strip and the mechanism is in the page.
 */
is(/const finishedToday = data \? data\.today \+ data\.failedToday : -1;/.test(PAGE), 'the lifetime read is keyed on the day\'s finished count');
is(/\}, \[finishedToday\]\);/.test(PAGE), 'so every finished publication re-reads the total');

/* The card lower down is untouched — "אין לשנות שום רכיב אחר בלוח הבקרה". */
/* "את זה תמחק" — 18.12.2026. The big card is deleted, and the strip is the
   only place the lifetime figure is drawn. Pinned so a revert that brings
   the card back without a word is caught here rather than on a screenshot. */
is(!/LifetimeCard/.test(PAGE_CODE), 'the dashboard no longer renders the old card — one figure, one place');

console.log(`lifetime strip OK — ${checks} assertions over the brief's own list`);
