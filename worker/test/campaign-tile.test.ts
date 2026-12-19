/**
 * THE COMPACT CAMPAIGN GRID, MEASURED.
 *
 * "השוואה חזותית לרפרנס ברוחב המסך הרלוונטי · בדיקה שכל הכפתורים עובדים ·
 *  בדיקת ארבעה קמפיינים במקביל · בדיקת תצוגה בטלפון ובמחשב."
 *
 * Rendered in Chromium against the REAL compiled stylesheet, at the three
 * phone widths this product is used on and one desktop width, with four
 * campaigns — the brief's own number, and the reference's.
 *
 * IT SKIPS LOUDLY WITHOUT A BUILD. Tailwind resolves at build time, so a run
 * with no .next/static/chunks/*.css would measure an unstyled page and pass
 * every assertion for the wrong reason — the trap campaign-card.test.ts
 * documents at its own head.
 *
 *   npm run build && npx tsx worker/test/campaign-tile.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';


/** --color-brand-300 of .social-theme, as the browser reports it. */
function socialRing(): string {
  const css = readFileSync('src/app/globals.css', 'utf8');
  const open = css.indexOf('.social-theme {');
  const block = css.slice(open, open + css.slice(open).indexOf('\n}'));
  const m = /--color-brand-300:\s*#([0-9a-f]{6})/i.exec(block);
  if (!m) throw new Error('--color-brand-300 not found in .social-theme');
  const n = parseInt(m[1], 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}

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

/* ══════════ 1. WHAT THE TILE IS NOT ALLOWED TO DO ══════════════════════ */

{
  const tile = src('src/components/social/CampaignTile.tsx').replace(/\/\*[\s\S]*?\*\//g, '');

  /*
   * NO CLOCK, NO SCHEDULE ARITHMETIC, NO QUERY. The tile is handed what the
   * page read and prints it. The screen's other card is held to the same rule
   * by schedule-readout.test.ts, and for the same reason: a component that
   * works out its own publishing instant is a second opinion about when the
   * engine will publish.
   */
  is(!/nextPublishAt\(|nextAllowedAt\(|windowClosesAt\(|new Date\(\)/.test(tile), 'the tile computes no instant of its own');
  is(!/from '@\/lib\/social\/client'/.test(tile), 'and reads nothing — every number is handed in');

  /*
   * ─── THE SPEED IS PRINTED HERE, NOT CHOSEN — SINCE 18.11.2026 ──────────
   *
   *   "יש להעביר את בחירת מהירות הפרסום מלוח הבקרה אל מסך ההגדרות."
   *
   * This tile carried a <select> built from PACE_PROFILES, and it was the
   * THIRD control in the product that wrote one account-wide setting. The
   * picker is now in הגדרות ← מהירות פרסום and this is a readout: the pill
   * keeps its box (the row below is measured at four widths), and what is
   * inside it stopped being a control.
   *
   * "בטוח" is still not invented HERE, and that pin is unchanged — the fourth
   * card exists on the settings screen only, disabled, with no gap of its own.
   * A tile on a list of rounds is not where a mode nothing reads may appear.
   */
  is(!/<select/.test(tile), 'the tile offers no speed dropdown any more — one account setting, one door');
  is(!/onPaceChange/.test(tile), 'and takes no handler for writing a mode');
  is(/paceProfile\(pace/.test(tile), 'it resolves the mode through rules.ts, so the word it prints is the engine\'s own');
  is(/לא נבחר/.test(tile), 'and says "לא נבחר" for the state every account is in until somebody picks one');
  is(!/בטוח/.test(tile), 'the reference’s fourth mode is not invented here');

  /*
   * ─── ימים ושעות ────────────────────────────────────────────────────────
   * The schedule line IS the button — one control, not a label beside a
   * control — and without a handler it falls back to the line it was, so a
   * tile drawn somewhere with no sheet behind it loses nothing.
   */
  is(/onHours\?: \(\) => void;/.test(tile), 'the tile offers a days-and-hours handler');
  is(/\{onHours \? \(/.test(tile), 'and falls back to a plain line when there is no sheet to open');
  is(/aria-label=\{`ימים ושעות לקמפיין/.test(tile), 'the button says what it opens, and for which campaign');

  /*
   * ─── 03.12.2026 · "חזרה לפעילות" הוסר ───────────────────────────────────
   *
   *   "כפתור חזרה לפעילות? למה אם גם ככה הקמפיין עובד - למחוק."
   *
   * It was added when the tile had no visible way to start a held round. It
   * has one now — the switch in the action row, calling the SAME onResume —
   * and two controls for one write is what this file's own notes call out.
   * As a full-width band under every finished round it was most of his list.
   *
   * ASSERTED AS ITS ABSENCE, not left unmentioned: a band that comes back
   * should fail here and be argued for again.
   */
  is(!/חזרה לפעילות/.test(tile), 'the second way back is gone — the switch above it is the one control for that write');
  is(!/anxt-back/.test(tile), 'and its band with it');
  is(
    /disabled=\{busy \|\| \(running \? !onPause : !onResume\)\}/.test(tile),
    'and the switch is still live on a held round, so nothing was lost with it',
  );

  /*
   * ─── 03.12.2026 · A VIDEO COVER HAS TO PAINT SOMETHING ─────────────────
   *
   *   "שיניתי פוסט בפרסומת רוסים למה הריבוע צבוע בלבן ולא בתמונה של /
   *    סרטון שמתפרסם"
   *
   * preload="metadata" fetches the header only. Without a time fragment iOS
   * Safari has no frame to show and paints the box EMPTY — a white square
   * where the advert should be, on the screen he actually opens. PostCover
   * has carried `#t=0.1` since it was written; this tile never did, and it
   * was drawn with media={null} in every fixture, so no measurement here had
   * ever seen a video at all.
   */
  is(/#t=0\.1/.test(tile), 'a video cover asks for a frame — without #t=0.1 iOS paints an empty box');
  is(/anxt-play/.test(tile), 'and carries a play mark, so a video still reads as a video if the frame does not paint');

  /*
   * ─── 04.12.2026 · שלושת השינויים שהוא ביקש בכרטיס ─────────────────────
   *
   *   "פרומט עיצובי מחייב לכפתור ההדלקה, איפה שרשום מהיר לרשום קצב פרסום
   *    שאני ישדעו בכלל מה זה. איפה שרשום 11:00, שיהיה רשום הקמפיין יפורסם
   *    כל יום בשעה 11:00."
   *
   * Three separate complaints with one root: the row was drawn in symbols —
   * a bare track, a value with no name, a calendar and a clock — and a
   * person had to already know what each one meant. All three are words
   * now. Pinned at the source as well as measured below, because the fix is
   * the WORDS and a silent return to glyphs would still measure fine.
   */
  is(/role="switch"/.test(tile), 'the on/off control is still a switch to a screen reader');
  is(/t\('דולק'\)/.test(tile) && /t\('כבוי'\)/.test(tile), 'and says both of its states out loud, in the owner’s own two words');
  is(!/anxt-switch/.test(tile), 'the bare track it replaces is gone');
  is(/anxt-pacelabel/.test(tile) && /t\('קצב פרסום'\)/.test(tile), 'the pace carries its own name over the value — "שאני ישדעו בכלל מה זה"');
  is(!/מהירות פרסום/.test(tile), 'and the name is his, not the one the settings screen uses for the picker');
  is(/t\('הקמפיין יפורסם'\)/.test(tile), 'the schedule line opens as a sentence about the campaign');
  is(/anxt-days/.test(tile) && /anxt-hour/.test(tile), 'with the days and the hour still their own boxes, so a long week can be cut without taking the sentence with it');
  is(!/anxt-sep/.test(tile), 'and the hairline between them is gone — a sentence needs no divider');

  /*
   * ─── 10.12.2026 · המתג מראה את מה שהמתג כותב ──────────────────────────
   *
   *   "בדף קמפיינים שהקמפיין מסיים לפרסם להיום, המתג כבר לא בירוק למרות
   *    שהקמפיין פעיל. תסדר את זה."
   *
   * The switch read `status.tone === 'live'`, which is the ROUND: it goes
   * false the moment today's open rows reach zero, so a campaign publishing
   * daily at 10:05 wore a dead switch from 10:40 until the next morning —
   * and, because the control calls onPause only while it reads ON, could not
   * be paused from this screen at all for those twenty-three hours.
   *
   * The pill keeps the round and the switch keeps the record. Pinned as two
   * names rather than one, because one name is exactly how they were
   * conflated.
   */
  is(
    /const running = campaign\.status === 'active' && !finished;/.test(tile),
    'the switch reads the campaign record — the one thing pauseCampaign() writes — and not the round',
  );
  is(!/const running = status\.tone/.test(tile), 'and no longer goes grey because today’s round finished');
  /*
   * AND IT IS NARROWED BY THE SCREEN'S OWN RULE, not by a sixth opinion.
   * `campaign.status === 'active'` ALONE was the first cut and it lights a
   * round that really is over — completed with the daily repeat off, or a
   * campaign the owner stopped, both of which are still drawn on this screen
   * under "הסתיימו". campaignFinished() is what the page already counts its
   * chips with (page.tsx:382-385).
   */
  is(
    /const finished = campaignFinished\(state\.state, campaign\.status, readRepeat\(campaign\)\.enabled\);/.test(tile),
    'and a round that really is over is still off — the rule is the page’s own campaignFinished()',
  );
  is(!/!globalPaused && campaign\.status/.test(tile), 'the account-wide pause is not in the switch: it is not what this control writes');
  is(/const roundLive = status\.tone === 'live';/.test(tile), 'the pill still reads the round, which is a different question');
  is(/\) : roundLive \? \(/.test(tile), 'and it is the pill’s glyph that uses it');
}

/* ══════════ 2. ONE VIEW, AND EVERY TOOL STILL REACHABLE ═══════════════ */

{
  const page = src('src/app/social/campaigns/page.tsx');
  is(/<CampaignTile/.test(page), 'the grid draws the compact tile');
  /*
   * ─── 10.12.2026 · הכפתורים נמחקו, והכלים לא ─────────────────────────
   *
   *   "במסך קמפיינים תמחק את 2 הקוביות האלה אין בהם שימוש."
   *
   * This line read `is(/<CampaignCard/.test(page), 'nothing was deleted')`
   * until the owner asked for the two view squares to go. They were the
   * only way into the expanded card, and the expanded card was the only
   * place in the product carrying five of its tools — so the deletion is
   * asserted together with the rows that replace them, in one block. A
   * screen that loses the toggle AND the tools is not what was asked for.
   */
  is(!/<CampaignCard/.test(page), 'the expanded card is no longer a second view of this list');
  is(!/setView\(/.test(page) && !/view === 'grid'/.test(page), 'and the toggle between the two views is gone with it');
  is(!/תצוגת רשימה/.test(page) && !/תצוגת כרטיסים/.test(page), 'including the two buttons themselves');
  for (const row of ['פוסטי הפרסום של הסבב', 'הוסף פוסט', 'הגדרות תור מתקדמות', 'שכפל קמפיין', 'מחק קמפיין', 'החזר לפעילות', 'תגובה לפרסומים']) {
    is(page.includes(`label: '${row}'`) || page.includes(`'${row}'`), `"${row}" survived the deletion, as a row of the tile's own ⋯`);
  }
  is(/חזרה יומית'/.test(page), 'and the daily repeat, which was a switch on the card and is a sentence here');
  is(/duplicateCampaign\(c\.id\)/.test(page) && /removeCampaign\(c, state\)/.test(page) && /reopen\(c, ended\)/.test(page),
    'the three writes that lived only on the expanded card are still wired, from the same page');
  is(/busy === `dup-\$\{c\.id\}`/.test(page) && /busy === `open-\$\{c\.id\}`/.test(page) && /busy === `del-\$\{c\.id\}`/.test(page),
    'and their act() keys reach a busy= prop, which unit.test.ts requires of every key a card can start');
  /* ONE CARD TO A ROW, which is the redesign's own instruction — "לצמצם את
     גובה הכרטיס ולשחזר את הפריסה האופקית שבתמונה" — and the reverse of what
     this line pinned while the tile was a portrait two-up. The landscape card
     reads across: picture, words, five controls. Two columns come back at
     `xl`, where one would stretch a card to 1,152px. */
  is(/grid grid-cols-1 gap-2\.5 xl:grid-cols-2/.test(page), 'one card to a row on a phone, two only from xl');
  /* The same handlers, not a second way to pause a campaign. */
  /* ONE PAIR NOW, NOT TWO. This counted two of each while the card drew the
     same two handlers beside the tile; with one view there is one pair, and
     the assertion is still worth making — a second copy appearing here is a
     second way to pause a campaign. */
  is(
    (page.match(/act\(`pause-\$\{c\.id\}`/g) ?? []).length === 1 && (page.match(/act\(`resume-\$\{c\.id\}`/g) ?? []).length === 1,
    'the pause and resume writes are wired exactly once each',
  );
  is(/countPublishedSince\(startOfZonedDay/.test(page), "the summary strip's day count is a real query, not a sum of lifetime totals");
  /* THE STRIP BECAME THE ROW OF TABS. The reference draws four names with a
     hairline between them and a blue underline under the one you are on — no
     figures — and the counts live in the filter row below it. StatStrip is
     still the dashboard's, untouched and still measured by
     stat-strip.test.ts; this screen draws its own row, which is why the two
     could diverge at all. The four destinations are unchanged. */
  is(/<CampaignTabs/.test(page), 'the summary row is the campaigns screen\u2019s own tabs');
  is(!/<StatStrip/.test(page), 'and the shared strip is no longer on this screen, so restyling it here cannot redraw the dashboard');
  is(/activeKey="campaigns"/.test(page), 'with the screen you are on marked');

  /*
   * ─── WHICH PICTURE, AND WHOSE ───────────────────────────────────────────
   *
   * This screen held the ONLY blind `media[0]` in the product: PostCover,
   * CampaignCard, the content grid and the quick-publish sheet all take the
   * first IMAGE and fall back to whatever exists, and the comment above
   * coverOf() has warned since it was written that picking [0] makes the same
   * post look different here than in the library. It also picked the first
   * post of the run with ANY media — the one last EDITED — rather than the
   * one the queue is actually waiting on, which after a post swap is a
   * different post by definition.
   */
  is(/media=\{coverOf\(face\?\.media\)\}/.test(page), 'the grid tile gets the cover through the shared rule, not media[0]');
  is(!/\.media\?\.\[0\]/.test(page), 'and the blind pick is gone from this screen');
  is(
    /const face = dayFace \?\? mine\.find\(\(p\) => live\.includes\(p\.id\) && p\.media\?\.length\)/.test(page),
    'and the face of the run is the post that is PUBLISHING, with the newest one only as the fallback',
  );

/*
 * ─── 12.12.2026 · והשבב של היום קודם לכולם ─────────────────────
 *
 *   "מעולה עכשיו עובד, רק שיסתנכרן גם במסך הזה."
 *
 * "Which post is the queue waiting on" answers with whatever the queue
 * happens to hold, and on a round with a post per weekday that was the
 * previous day's post. The owner's rule is that ש׳ belongs to the post he
 * assigned to ש׳, and the dashboard hero already obeys it — through
 * postOfDay(), which this screen now calls too, so the two cannot drift.
 */
is(/postOfDay\(scheduleOf\(c\), ownerOfToday\)/.test(page), 'הכרטיס שואל את אותה פונקציה שהעמוד הראשי שואל');
is(/listCampaignPostDays\(ids\)/.test(page), 'והשיוכים נקראים לכל הרשימה בקריאה אחת, לא אחת לכרטיס');
is(/const ownerOfToday = daysByCampaign\.get\(c\.id\)/.test(page), 'וכל כרטיס מקבל את השיוך של הקמפיין שלו בלבד');
/* וסבב בלי שיוכים — כל סבב שקדם לתכונה — נופל בדיוק לשתי השורות שהיו כאן קודם. */
is(/const dayFace = dayPostId \? mine\.find\(\(p\) => p\.id === dayPostId && p\.media\?\.length\) \?\? null : null;/.test(page), 'ובלי שיוך הכלל הישן עומד במקומו בדיוק כפי שהיה');
}

/* ══════════ 2b. THE SHEET: ONE HOUR, AND IT SAVES BEFORE IT SAYS SO ════ */

{
  const sheet = src('src/components/social/CampaignHoursSheet.tsx');

  /*
   * NO CLOSING HOUR ANYWHERE. "אין להציג או להגדיר שעת סיום" — and this is
   * the same rule the product already follows, since readSchedule() stopped
   * reading schedule_end. A second time field here would be a setting the
   * engine cannot act on.
   */
  eq((sheet.match(/type="time"/g) ?? []).length, 1, 'exactly one hour field — there is no closing hour to set');
  /*
   * AND IT SETS NO END — which is a different claim from "never says the
   * words". The first version of this banned the PHRASE and failed on the
   * sentence that exists to tell him there isn't one ("אין שעת סיום — היום
   * פתוח עד חצות"). What may not appear is an end-hour VALUE: a second time
   * input above, and nothing writing the column readSchedule() stopped
   * reading.
   */
  const code = sheet.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  is(!/schedule_end|\bend:\s/.test(code), 'and it sets no end hour — the column readSchedule() stopped reading stays unwritten');
  is(/אין שעת סיום/.test(code), 'it says so in as many words, where he will read it');

  /* His four, in his words. */
  for (const [label, at] of [['בוקר', '08:00'], ['צהריים', '12:00'], ['ערב', '16:00'], ['לילה', '20:00']] as const) {
    is(new RegExp(`label: '${label}', at: '${at}'`).test(sheet), `the ${label} preset is ${at}`);
  }

  /*
   * A SAVE BUTTON MAY NOT CONFIRM A WRITE IT DID NOT WAIT FOR. The draft is
   * local, the write is awaited, the sheet closes only after it resolved, and
   * a failure is shown instead of swallowed.
   */
  is(/await onSave\(/.test(sheet), 'the write is awaited');
  is(/await onSave\([\s\S]{0,120}onClose\(\);/.test(sheet), 'and the sheet closes only after it landed');
  /* And it is said in Hebrew he can act on, not in Postgres. layout.test.ts
     caught the first version handing him err.message straight through. */
  is(/catch \(err\)[\s\S]{0,600}setProblem\(friendlyMessage\(err,/.test(sheet), 'a failed save is said out loud, through friendlyMessage, not swallowed and not raw');
  is(/if \(days\.length === 0\)/.test(sheet), 'and a round with no day is refused before it is saved');

  /* Seeded on every open — four campaigns share one sheet. */
  is(/useEffect\(\(\) => \{\s*if \(!open\) return;/.test(sheet), "the draft is re-seeded on every open, so one campaign's edit cannot open on another");

  /*
   * AND THE PAGE SAVES THROUGH THE WRITE IT ALREADY HAD. Not a second copy
   * of the saveCampaign → syncWeeklyHours → rescheduleCampaignQueue order.
   */
  const page = src('src/app/social/campaigns/page.tsx');
  is(/const saveScheduleNow = useCallback\(/.test(page), 'the page has one awaited save for the sheet');
  is(/saveScheduleNow[\s\S]{0,400}changeSchedule\(campaign, next\);/.test(page), 'and it runs the SAME changeSchedule the panel runs');
  is(/saveScheduleNow[\s\S]{0,600}const run = schedulePending\.current\[campaign\.id\];[\s\S]{0,80}await run\(\);/.test(page), 'collapsing its debounce and awaiting the write it parked');
  is(/<CampaignHoursSheet/.test(page), 'and the sheet is rendered for whichever tile was tapped');
}

/* ══════════ 3. THE GRID, IN A BROWSER ═════════════════════════════════ */

async function main(): Promise<void> {
  const { build } = await import('esbuild');
  const { mkdtempSync, readdirSync, statSync, writeFileSync, copyFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = (await import('node:path')).default;
  const { chromium } = await import('playwright-core');

  const CHUNKS = path.resolve('.next/static/chunks');
  let best: { file: string; size: number } | null = null;
  try {
    for (const name of readdirSync(CHUNKS)) {
      if (!name.endsWith('.css')) continue;
      const file = path.join(CHUNKS, name);
      const size = statSync(file).size;
      if (!best || size > best.size) best = { file, size };
    }
  } catch {
    best = null;
  }
  if (!best) {
    console.log(`campaign tile OK — ${checks} assertions (the grid was SKIPPED — run \`npm run build\` first)`);
    return;
  }

  const dir = mkdtempSync(path.join(tmpdir(), 'tile-'));
  copyFileSync(best.file, path.join(dir, 'app.css'));
  await build({
    entryPoints: [path.resolve('worker/test/mount-tile.tsx')],
    outfile: path.join(dir, 'm.js'),
    bundle: true, format: 'iife', jsx: 'automatic', keepNames: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    banner: { js: 'globalThis.process = globalThis.process || { env: { NODE_ENV: "production" } };' },
    alias: { '@': path.resolve('src') },
    logLevel: 'silent',
  });
  writeFileSync(
    path.join(dir, 'index.html'),
    `<!doctype html><html lang="he" dir="rtl"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="app.css"><body class="bg-ink-950"><div id="root"></div><script src="m.js"></script></body></html>`,
  );

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM ?? '/opt/pw-browsers/chromium' });
  const shots: string[] = [];
  try {
    for (const width of [360, 390, 430, 1280]) {
      const w = `${width}px`;
      const page = await browser.newPage({ viewport: { width, height: 1100 }, deviceScaleFactor: 2 });
      const crashes: string[] = [];
      page.on('pageerror', (e) => crashes.push(String(e)));
      await page.goto(`file://${path.join(dir, 'index.html')}`);
      await page.waitForSelector('.anxt-tile');
      /*
       * ─── EVERY VIDEO HAS ITS FRAME BEFORE ANYTHING IS MEASURED ───────────
       *
       * videoWidth is 0 until the element has metadata, so "is it painted?"
       * asked too early answers "no" about a video that is perfectly fine.
       * With one video on the page that never showed: it had decoded by the
       * time the first tile rendered. With five — the swipe strip carries a
       * cover video per run — the CI runner measured four of them mid-decode
       * and the suite failed on a frame that arrived 200ms later.
       *
       * The answer is to WAIT for the thing being asserted, not to soften the
       * assertion: a cover that really never paints is the white square he
       * reported, and that has to stay caught. readyState >= 1 is
       * HAVE_METADATA, which is exactly the point at which videoWidth becomes
       * meaningful. Bounded, so a video that never arrives fails the
       * assertion below rather than hanging the suite.
       */
      await page
        .waitForFunction(
          () => Array.prototype.every.call(document.querySelectorAll('video'), (v) => (v as HTMLVideoElement).readyState >= 1),
          undefined,
          { timeout: 15_000 },
        )
        .catch(() => undefined);

      /*
       * NO NAMED ARROW INSIDE evaluate(). tsx transpiles this file with
       * esbuild's keepNames, which wraps a `const f = () => …` in a `__name`
       * helper — and the helper does not exist in the page the function is
       * serialised into. The first version used a `box` helper and died with
       * "__name is not defined"; everything here is inline for that reason.
       */
      const seen = await page.evaluate(() => {
        const tiles = Array.prototype.slice.call(document.querySelectorAll('.anxt-tile'));
        const controls = Array.prototype.slice.call(document.querySelectorAll('.anxt-tile a, .anxt-tile button, .anxt-tile select'));
        const tops: Record<string, number> = {};
        for (const t of tiles) {
          const key = String(Math.round(t.getBoundingClientRect().top));
          tops[key] = (tops[key] ?? 0) + 1;
        }
        let small = 0;
        for (const e of controls) {
          const b = e.getBoundingClientRect();
          if (b.width > 0 && (b.height < 40 || b.width < 40)) small += 1;
        }
        let clipped = 0;
        for (const e of Array.prototype.slice.call(
          /* THE DAY LIST AND THE HOUR ARE IN THIS SWEEP because they are
             the two the card nearly lost: the chip is the only part of the
             foot that may shrink, and with the five controls on one line it
             shrank to nothing — 111 assertions stayed green over a chip
             rendered as a bare "א". A cut label is a missing label. */
          /* .anxt-powside, .anxt-whensay AND .anxt-pacelabel JOINED ON
             04.12.2026, and the first of them caught a real one the moment
             it did: the two halves of the switch were an even split, and
             the half carrying a word, a glyph and the disc needed 63px of
             the 60 it was given — in Russian, 111 of 100. They spilled over
             the pill's own edge rather than being cut, which is why nothing
             else here saw it. */
          document.querySelectorAll(
            '.anxt-fig span, .anxt-fig b, .anxt-of, .anxt-pctchip, .anxt-pill, .anxt-no, .anxt-days, .anxt-hour, .anxt-powside, .anxt-whensay, .anxt-pacelabel, .anxt-pacename',
          ),
        )) {
          if (e.scrollWidth > e.clientWidth + 1) clipped += 1;
        }
        let escaped = 0;
        let facesOut = 0;
        let slideOut = 0;
        const bars: { pct: number; chip: string }[] = [];
        const pills: string[] = [];
        const heights: number[] = [];
        for (const t of tiles) {
          const tb = t.getBoundingClientRect();
          heights.push(Math.round(tb.height));
          for (const e of Array.prototype.slice.call(t.querySelectorAll('a, button, select'))) {
            /*
             * ─── 19.12.2026 · שקופית מחוץ לשדה אינה דליפה ──────────────────
             *
             * מאז ההחלקה כל כריכה ברצועה היא <button>, והרצועה נגללת לרוחב:
             * השקופית השנייה יושבת, לפי עיצוב, רוחב-שדה שלם מחוץ לשדה הנראה
             * ולכן גם מחוץ לכרטיס. זה המנגנון, לא תקלה — overflow:hidden על
             * .anxt-face חותך אותה, ואצבע מביאה אותה פנימה.
             *
             * אז היא יוצאת מהספירה הזו, ובמקומה נמדדות שתי טענות שכן שומרות
             * על מה שהטענה המקורית שמרה עליו: שהשדה עצמו בתוך הכרטיס, ושמה
             * שנראה בו ממלא אותו בדיוק. בלי זה די היה בשדה שגלש מהכרטיס כדי
             * שהבדיקה תשתוק.
             */
            if (e.closest('.anxt-face')) continue;
            const b = e.getBoundingClientRect();
            if (b.width > 0 && (b.left < tb.left - 1 || b.right > tb.right + 1 || b.top < tb.top - 1 || b.bottom > tb.bottom + 1)) escaped += 1;
          }
          for (const f of Array.prototype.slice.call(t.querySelectorAll('.anxt-face'))) {
            const fb = f.getBoundingClientRect();
            if (fb.left < tb.left - 1 || fb.right > tb.right + 1 || fb.top < tb.top - 1 || fb.bottom > tb.bottom + 1) facesOut += 1;
            const first = f.querySelector('.anxt-slide');
            if (first) {
              const sb = first.getBoundingClientRect();
              if (Math.abs(sb.left - fb.left) > 1 || Math.abs(sb.right - fb.right) > 1) slideOut += 1;
            }
          }
          const track = t.querySelector('.anxt-track');
          const bar = t.querySelector('.anxt-bar');
          const chip = (t.querySelector('.anxt-pctchip') || { textContent: '' }).textContent || '';
          bars.push(
            track && bar
              ? { pct: Math.round((bar.getBoundingClientRect().width / track.getBoundingClientRect().width) * 100), chip }
              : { pct: -1, chip },
          );
          pills.push(((t.querySelector('.anxt-pill') || { textContent: '' }).textContent || '').trim());
        }
        /* THE VIDEO COVER, MEASURED: videoWidth is non-zero only once the
           browser has a frame to show. An empty box reads 0 here — which is
           exactly what the owner saw. */
        const vids = Array.prototype.slice.call(document.querySelectorAll('.anxt-pic video')) as HTMLVideoElement[];
        /* THE WORDS ON THE ROW, read off the rendered page rather than off
           the source: the switch's two labels and which half is filled, the
           pace's name, and the schedule as the sentence a person reads. */
        const pow = Array.prototype.slice.call(document.querySelectorAll('.anxt-pow')).map((b) => {
          const on = b.getAttribute('data-on');
          const live = b.querySelector(on === 'yes' ? '.anxt-powon' : '.anxt-powoff') as HTMLElement;
          const dim = b.querySelector(on === 'yes' ? '.anxt-powoff' : '.anxt-powon') as HTMLElement;
          const knobs = Array.prototype.slice
            .call(b.querySelectorAll('.anxt-powknob'))
            .filter((k) => (k as HTMLElement).getBoundingClientRect().width > 0) as HTMLElement[];
          const bb = (b as HTMLElement).getBoundingClientRect();
          const kb = knobs.length === 1 ? knobs[0].getBoundingClientRect() : null;
          return {
            on,
            words: Array.prototype.slice.call(b.querySelectorAll('.anxt-powside')).map((e) => ((e as HTMLElement).textContent || '').trim()),
            fill: getComputedStyle(live).backgroundColor,
            dimFill: getComputedStyle(dim).backgroundColor,
            knobs: knobs.length,
            knobLive: knobs.length === 1 && live.contains(knobs[0]),
            /* RTL: on parks against the right edge of the control, off
               against the left. Russian mirrors both, and russian-layout
               measures that run. */
            knobEdge: kb ? Math.round(on === 'yes' ? bb.right - kb.right : kb.left - bb.left) : -1,
          };
        });
        const liveTone = document.querySelector('.anxt-pill[data-tone="live"]');
        return {
          pow,
          /* ─── 11.12.2026 · "הצבע מסגרת לקובייה קמפיינים בצבע כחול" ─────
             Read off the rendered tiles, one colour per tile, so a ring that
             goes back to the per-campaign hue shows up as several. */
          rings: tiles.map((t) => getComputedStyle(t as HTMLElement).borderTopColor),
          pillLive: liveTone ? getComputedStyle(liveTone).backgroundColor : '',
          paceLabels: Array.prototype.slice.call(document.querySelectorAll('.anxt-pacelabel')).map((e) => ((e as HTMLElement).textContent || '').trim()),
          /* Part by part, joined with the space the flex gap draws: the DOM
             has no whitespace between the spans, so textContent alone would
             read "הקמפיין יפורסםכל יוםבשעה08:00". */
          whens: Array.prototype.slice.call(document.querySelectorAll('.anxt-when')).map((e) =>
            Array.prototype.slice
              .call(e.children)
              .map((c) => ((c as HTMLElement).textContent || '').trim())
              .filter(Boolean)
              .join(' '),
          ),
          videos: vids.length,
          videoPainted: vids.filter((v) => v.videoWidth > 0).length,
          /* WHAT THIS BROWSER CAN DECODE AT ALL. Three CI cycles were spent
             on "0 here is the white square he reported" before anybody asked
             whether the runner's chromium — the open-source build, which
             carries no H.264 — could read the fixture in the first place. An
             empty string here means the next failure is about the codec and
             not about the tile, and says so on the line itself. */
          canPlay: (() => {
            const probe = document.createElement('video');
            return probe.canPlayType('video/webm; codecs="vp8"');
          })(),
          videoSrcHasFrame: vids.filter((v) => v.getAttribute('src')!.indexOf('#t=') > -1).length,
          plays: document.querySelectorAll('.anxt-play').length,
          /* THE FACE, not the stack. Since 19.12.2026 the sheets behind the
             cover are <img> too, and counting '.anxt-pic img' counted them
             — eight where the claim is about the one picture in front. */
          images: document.querySelectorAll('.anxt-face img').length,
          /* ─── 19.12.2026 · הערימה ─────────────────────────────────
             Two at most behind any one face, never more than the posts
             they stand for, and never on a run with a single post. The
             counts are per tile so a stack drawn on the wrong card is a
             failure and not an average. */
          stacks: Array.from(document.querySelectorAll('.anxt-tile')).map((el) => ({
            sheets: el.querySelectorAll('.anxt-sheet').length,
            dots: el.querySelectorAll('.anxt-dots i').length,
            posts: (el.querySelector('.anxt-postsline b')?.textContent ?? '').trim(),
          })),
          count: tiles.length,
          rows: Object.keys(tops).map((k) => tops[k]),
          over: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          small,
          targets: controls.length,
          clipped,
          escaped,
          facesOut,
          slideOut,
          back: document.querySelectorAll('.anxt-back').length,
          bars,
          pills,
          rtl: getComputedStyle(tiles[0]).direction,
          tallest: Math.max.apply(null, heights),
        };
      });

      /* Six since 26.11.2026: the four the brief asked to see at once, plus
         the two endings the finished-round pill is about — a round that
         completed having lost a little, and one that published nothing.
         Seven since 12.12.2026, with the round whose queue rows and groups
         are different numbers — see the meter assertion below. */
      eq(seen.count, 7, `${w}: every fixture campaign is drawn at once`);

      /*
       * ─── "הצבע מסגרת לקובייה קמפיינים בצבע כחול" ──────────────────────
       *
       * SIX CARDS, SIX DIFFERENT ORDINALS, ONE RING. The fixture's campaigns
       * are numbered across the identity palette on purpose, so a ring taken
       * from campaignIdentity() — which is what this was before 11.12.2026 —
       * comes back here as six colours instead of one. brand-300 in this
       * theme is #2563eb; it is asserted as the rendered rgb so a rule that
       * types a blue of its own fails too.
       */
      /* ── 12.12.2026 · המסגרת היא הטוקן ── the claim is "one blue, the
         theme's own, on every tile", and it was written as the hex that token
         happened to hold. The owner's dark reference moved it; the claim did
         not. Reading the token keeps the test about the rule. */
      eq(
        Array.from(new Set(seen.rings)),
        [socialRing()],
        `${w}: every tile carries the same blue frame — got ${Array.from(new Set(seen.rings)).join(' | ')}`,
      );
      /* One fixture carries a real mp4 and one a real image — see coverFor()
         in mount-tile.tsx. Before 03.12.2026 every fixture passed media={null}
         and this whole branch of the component was unmeasured. */
      /*
       * ─── 19.12.2026 · הערימה נפתחה לרצועה, והמניין הפסיק להיות אחד ────
       *
       * עד ההחלקה, הכריכות שמאחורי הפנים היו דפים ריקים: הווידאו היחיד
       * בעמוד היה זה של media, ולכן ארבע הטענות האלה נכתבו על המספר 1.
       * מרגע שכל כריכה היא שקופית אמיתית, גם כריכת וידאו של פוסט אחר
       * נצבעת — וזה בדיוק מה שצריך לקרות; הרי בקמפיין אמיתי יכולים לשבת
       * כמה סרטונים.
       *
       * אז הטענה לא נשארת "אחד" ולא מקובעת למה שה-fixtures מצהירים היום:
       * כל וידאו בעמוד, כמה שיהיו, חייב לבקש פריים, להיצבע באמת, ולשאת
       * סימן נגינה. זו טענה חזקה מהקודמת, לא ויתור עליה — היא תופסת גם
       * כריכה חמישית שתישבר, במקום לספור את הראשונה בלבד.
       */
      is(
        seen.canPlay !== '',
        `${w}: this browser can decode the fixture's codec at all (canPlayType said "${seen.canPlay}") — until that is true, "no frame" says nothing about the tile`,
      );
      is(seen.videos >= 1, `${w}: the video cover is drawn — got ${seen.videos}`);
      eq(seen.videoSrcHasFrame, seen.videos, `${w}: and EVERY video asks for a frame (#t=), without which iOS paints an empty box`);
      eq(seen.videoPainted, seen.videos, `${w}: and the browser really has a frame for each one — 0 here is the white square he reported`);
      eq(seen.plays, seen.videos, `${w}: with a play mark over each video, and only over videos`);
      is(seen.images >= 1, `${w}: and the image cover is drawn as an image — got ${seen.images}`);
      /*
       * ─── 19.12.2026 · תצוגת הפוסטים ─────────────────────────────────
       *
       *   "ליצור אפקט של ערימת כרטיסים… להציג נקודות ניווט בהתאם לכמות
       *    הפוסטים בפועל… כאשר קיים פוסט אחד בלבד, אין להציג שכבות נוספות."
       *
       * mount-tile.tsx gives tile i exactly i+1 posts and min(i,2) sheets,
       * so the three rules are readable off the fixture rather than
       * asserted in the abstract.
       */
      eq(seen.stacks[0].sheets, 0, `${w}: a run with one post draws NO sheets behind its cover`);
      eq(seen.stacks[0].dots, 0, `${w}: and no dots — there is nothing to navigate`);
      eq(seen.stacks[1].sheets, 1, `${w}: two posts, one sheet behind`);
      eq(seen.stacks[1].dots, 2, `${w}: and a dot per post`);
      eq(seen.stacks[2].dots, 3, `${w}: three posts, three dots`);
      is(
        seen.stacks.every((s) => s.sheets <= 2),
        `${w}: never more than two sheets — a third is invisible at this size and costs a third image on every tile`,
      );
      is(
        seen.stacks.every((s) => s.dots <= 4),
        `${w}: the dots stop at four — past that they stop being countable and become a texture`,
      );
      is(
        seen.stacks.slice(0, 4).every((s, i) => s.posts.startsWith(String(i + 1))),
        `${w}: the card under the cover prints the real count — got ${seen.stacks.slice(0, 4).map((s) => s.posts).join(' | ')}`,
      );
      eq(seen.over, false, `${w}: the grid widened the page`);
      eq(seen.small, 0, `${w}: a control under the 40px floor`);
      is(seen.targets >= 20, `${w}: the measurement found the controls (${seen.targets})`);
      eq(seen.clipped, 0, `${w}: a figure or label is cut off`);
      eq(seen.escaped, 0, `${w}: a control left its own tile`);
      eq(seen.facesOut, 0, `${w}: the swipe strip stays inside its tile`);
      eq(seen.slideOut, 0, `${w}: and the slide in view fills the strip exactly — one picture at a time, not a sliver of the next`);
      eq(seen.rtl, 'rtl', `${w}: the tile is not laid out right-to-left`);
      /* ZERO since 03.12.2026 — the band is gone and the switch is the way
         back. Kept as a measurement rather than deleted: it is what would
         catch the band being reintroduced by a merge. */
      eq(seen.back, 0, `${w}: the removed "חזרה לפעילות" band is really gone`);
      eq(crashes, [], `${w}: the grid threw`);

      if (width < 1280) {
        /* FOUR ROWS OF ONE. The landscape card is about half the height of
           the portrait tile it replaces, so four campaigns still stand in one
           screen — which was the point of the two-up grid — while each one
           reads across instead of being squeezed into half a phone. */
        eq(
          seen.rows,
          [1, 1, 1, 1, 1, 1, 1],
          `${w}: one card to a row — got rows of ${seen.rows.join('/')}`,
        );
        /*
         * DOWN FROM 460, BECAUSE THE HEIGHT IS THE POINT OF THIS PASS: "יש
         * לצמצם את גובה הכרטיס … אין להחזיר את הפריסה הגבוהה והישנה."
         *
         * TWO NUMBERS, FOR THE TWO LAYOUTS THE CARD REALLY HAS, and the line
         * between them is 520 rather than 390. On a phone the day-and-hour
         * chip takes a line of its own, which costs 44 — the alternative was
         * measured and it is worse: with the five controls on one line the
         * chip is left 126px where six separate days need about 170, and what
         * it printed instead of a week was "א׳,ב…". "אין חיתוך טקסט או
         * כפתורים" outranks 44 pixels. Above 520 — around the width the
         * reference image was drawn at — the five share one line and the card
         * measures about 250 with the way-back button on it.
         *
         * Measured on this fixture set: 335 at 390, where the tallest card is
         * the paused one, carrying the chip's second line AND the way-back
         * button. Both ceilings leave room for a longer name and neither
         * leaves room for the portrait tile to creep back; the card it may
         * not become is 915 with its panel.
         */
        const ceiling = width <= 520 ? 345 : 300;
        is(seen.tallest <= ceiling, `${w}: the tallest card is ${seen.tallest}px, over ${ceiling} — the brief asked for the height to come DOWN`);
      }

      /* 170/250 = 68%, 105/250 = 42%, 250/250 = 100%, 65/250 = 26%, and the
         two finished rounds 248/250 = 99% and 0/60 = 0% — the bar must be
         the number beside it in every one of them.
         The first is the one that counts GROUPS: 40 of 57 is 70%. Counted
         off its queue rows it would read 68 of 114, which is 60% — the
         number on his screenshot, and the reason this fixture exists. */
      for (const b of seen.bars) {
        const said = Number((b.chip || '').replace('%', ''));
        is(Number.isFinite(said) && Math.abs(b.pct - said) <= 2, `${w}: a bar is ${b.pct}% while its chip says ${b.chip}`);
      }
      eq(
        seen.bars.map((b) => b.chip),
        ['70%', '68%', '42%', '100%', '26%', '99%', '0%'],
        `${w}: every percentage is its fixture's own`,
      );
      /*
       * ─── 26.11.2026 · THE FINISHED ROUND SAYS SO HERE TOO ──────────────
       *
       *   "החלת השינוי על כל כרטיסי הקמפיינים במערכת"
       *
       * This tile keeps a status map of its own rather than reading
       * runBadge(), which is exactly how it was nearly left behind: three
       * cards changed and this one would have gone on saying "הסתיים". The
       * two endings are pinned side by side because they are the whole rule
       * — a round that reached its end is "הסבב הושלם" whatever it lost, and
       * a round that published nothing may not claim it completed.
       */
      eq(
        seen.pills,
        ['פעיל', 'פעיל', 'פעיל', 'מושהה', 'פעיל', 'הסבב הושלם', 'הסתיים בלי פרסומים'],
        `${w}: three publishing, one held, one finished and one that produced nothing`,
      );

      /*
       * ─── 04.12.2026 · THE ROW SAYS WHAT IT DOES ────────────────────────
       *
       * Seven switches, each carrying BOTH words whatever state it is in, so
       * the card says what the campaign is and what it would be. The green
       * is asserted as the SAME green as the "פעיל" pill rather than as a
       * hex: one statement about one thing, in one colour, and a theme is
       * free to change what that colour is.
       */
      eq(seen.pow.length, 7, `${w}: every campaign carries the switch`);
      /*
       * FIVE ON AND ONE OFF — and the two finished rounds are among the ON.
       *
       * This array read ['yes','yes','no','yes','no','no'] until 10.12.2026,
       * which is the bug itself written down as an expectation: fixtures e
       * and f are finished rounds on ACTIVE campaigns, and the owner's own
       * screen showed them grey while their line underneath said they
       * publish every day. The only OFF is fixture c, whose campaign record
       * really is paused — so this still proves the switch is reading
       * something, and now it proves it is reading the right thing.
       */
      /*
       * FOUR ON AND TWO OFF, and the two finished rounds are one of each.
       *
       * This array read ['yes','yes','no','yes','no','no'] until 10.12.2026,
       * which is the bug itself written down as an expectation: fixture e is
       * a finished round on an ACTIVE campaign with the daily repeat ON — it
       * publishes again tomorrow, and the owner's screen showed it grey over
       * a line that said so. It is ON now.
       *
       * Fixture f is the other half of the rule and the reason the predicate
       * is not `status === 'active'` alone: a round that ended with the
       * repeat OFF is over, and a green switch there would promise a
       * tomorrow that is not coming. Fixture c is the plain case — a
       * campaign record that really is paused.
       */
      eq(
        seen.pow.map((p) => p.on),
        ['yes', 'yes', 'yes', 'no', 'yes', 'yes', 'no'],
        `${w}: the switch stands with the campaign, not with today's round`,
      );
      eq(
        seen.pow.filter((p) => p.on === 'yes').map((p) => p.fill),
        Array(5).fill(seen.pillLive),
        `${w}: and every live switch is the same green, the finished-but-repeating round included`,
      );
      eq(
        seen.pow.map((p) => p.words.join('/')),
        Array(7).fill('דולק/כבוי'),
        `${w}: both states are written on it, in both positions`,
      );
      eq(seen.pow.filter((p) => p.knobs === 1 && p.knobLive).length, 7, `${w}: exactly one disc, and on the half that is the state`);
      is(
        seen.pow.every((p) => p.knobEdge >= 0 && p.knobEdge <= 10),
        `${w}: the disc sits at the end the state is on — got ${seen.pow.map((p) => p.knobEdge).join('/')}`,
      );
      is(
        seen.pow.every((p) => p.fill !== p.dimFill),
        `${w}: the half that is the state is filled and the other is not`,
      );

      /*
       * "איפה שרשום מהיר לרשום קצב פרסום שאני ישדעו בכלל מה זה." The name
       * is on every tile, not only where the value is unusual.
       */
      eq(seen.paceLabels, Array(7).fill('קצב פרסום'), `${w}: the pace says what it is on every card`);

      /*
       * "איפה שרשום 11:00, שיהיה רשום הקמפיין יפורסם כל יום בשעה 11:00."
       *
       * All six read as sentences, and the three shapes are all here: a
       * whole week, a custom one, and a campaign whose publishing window was
       * never switched on — which may not claim an hour it does not have.
       */
      eq(
        seen.whens,
        [
          'הקמפיין יפורסם כל יום בשעה 08:00',
          'הקמפיין יפורסם כל יום בשעה 08:00',
          'הקמפיין יפורסם כל יום בשעה 08:00',
          'הקמפיין יפורסם בכל יום ובכל שעה',
          'הקמפיין יפורסם בימים א׳,ב׳,ג׳,ד׳,ה׳,ש׳ בשעה 08:00',
          'הקמפיין יפורסם כל יום בשעה 08:00',
          'הקמפיין יפורסם כל יום בשעה 08:00',
        ],
        `${w}: the schedule reads as a sentence — got ${seen.whens.join(' | ')}`,
      );

      const shot = path.join(dir, `grid-${width}.png`);
      await page.screenshot({ path: shot, fullPage: true });
      shots.push(shot);
      await page.close();
    }

    /*
     * ─── 10.12.2026 · ה-⋯ נפתח, ובאמת ─────────────────────────────────
     *
     *   "במסך קמפיינים תמחק את 2 הקוביות האלה אין בהם שימוש."
     *
     * The two view squares were the only door to the expanded card, and five
     * of this screen's tools lived behind that door. They are rows of the
     * tile's own ⋯ now — so the trigger has to open, the rows have to be
     * there, and the dangerous one has to look dangerous. The source pins
     * above prove the page BUILDS them; this proves the corner OPENS them.
     *
     * It is also the first time this button has been pressed in a test: it
     * used to be a ⋯ that called one handler while claiming
     * aria-haspopup="menu".
     */
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
      const crashes: string[] = [];
      page.on('pageerror', (e) => crashes.push(String(e)));
      await page.goto(`file://${path.join(dir, 'index.html')}`);
      await page.waitForSelector('.anxt-tile');
      eq(await page.locator('[role="menu"]').count(), 0, 'nothing is open before the corner is pressed');
      await page.locator('.anxt-more').first().click();
      await page.waitForSelector('[role="menu"]');
      const rows = await page.locator('[role="menuitem"]').allInnerTexts();
      eq(
        rows.map((r) => r.trim()),
        ['פוסטי הפרסום של הסבב', 'הגדרות תור מתקדמות', 'שכפל קמפיין', 'מחק קמפיין'],
        `the ⋯ opens the tools the expanded card used to hold — got ${rows.join(' | ')}`,
      );
      /* THE RED ONE IS RED. A delete row that reads like the other four is
         the one row this menu may not draw quietly. */
      const danger = await page.locator('[role="menuitem"]', { hasText: 'מחק קמפיין' }).evaluate((e) => getComputedStyle(e as HTMLElement).color);
      const plain = await page.locator('[role="menuitem"]', { hasText: 'שכפל קמפיין' }).evaluate((e) => getComputedStyle(e as HTMLElement).color);
      is(danger !== plain, `the delete row is not drawn like the rest (${danger} vs ${plain})`);
      /* 44px EVERY ONE OF THEM: this sheet is pressed with a thumb. */
      const short = await page
        .locator('[role="menuitem"]')
        .evaluateAll((els) => els.filter((e) => (e as HTMLElement).getBoundingClientRect().height < 44).length);
      eq(short, 0, 'every row of the menu is a thumb-sized target');
      eq(crashes, [], 'the menu threw');
      await page.close();
    }

    /* ─── THE SHEET, DRIVEN ───────────────────────────────────────────────
     *
     * "פתיחה וסגירה תקינה של החלון · בחירת ימים ושעת הפעלה · שמירה וטעינה
     *  חוזרת."
     *
     * Opened on a campaign publishing Sunday-Tuesday at 08:00. The test adds
     * Thursday, presses "ערב", saves, and reads back exactly what would have
     * gone to the database. Nothing is mocked but the write itself.
     */
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
      const crashes: string[] = [];
      page.on('pageerror', (e) => crashes.push(String(e)));
      await page.goto(`file://${path.join(dir, 'index.html')}?s=sheet`);
      await page.waitForSelector('[role="group"][aria-label^="ימי פרסום"]');

      eq(await page.locator('input[type="time"]').count(), 1, 'the sheet offers exactly one hour field');
      eq(await page.locator('input[type="time"]').inputValue(), '08:00', 'seeded from the campaign, not from a default');
      eq(await page.locator('[role="group"][aria-label^="ימי פרסום"] [aria-pressed="true"]').count(), 3, 'and with the three days it really publishes on');

      /* Add Thursday. */
      await page.locator('button[aria-label="יום חמישי"]').click();
      eq(await page.locator('[role="group"][aria-label^="ימי פרסום"] [aria-pressed="true"]').count(), 4, 'pressing a day adds it');

      /* And move the hour with a preset. */
      await page.getByRole('button', { name: /ערב/ }).click();
      eq(await page.locator('input[type="time"]').inputValue(), '16:00', '"ערב" sets the hour to 16:00');

      /* NOTHING IS SAVED YET — the whole point of a save button. */
      eq(await page.evaluate(() => window.__saved ?? null), null, 'and not one of those presses wrote anything');

      await page.getByRole('button', { name: 'שמור שינויים' }).click();
      await page.waitForFunction(() => Boolean(window.__saved));
      const saved = (await page.evaluate(() => window.__saved)) as { days: number[]; start: string; enabled: boolean };
      eq(saved.days, [0, 1, 2, 4], 'the save carries the four days, in order');
      eq(saved.start, '16:00', 'and the hour the preset set');
      eq(saved.enabled, true, 'with the schedule switched on');
      is(!('end' in saved), 'and no end hour — there is none to send');
      is(await page.evaluate(() => window.__closed === true), 'the sheet closed, and only after the write resolved');
      eq(crashes, [], 'the sheet threw');
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`campaign tile OK — ${checks} assertions, four campaigns measured at 360/390/430/1280, and the sheet driven end to end`);
  console.log(`shots: ${shots.join(' ')}`);
}

void main();
