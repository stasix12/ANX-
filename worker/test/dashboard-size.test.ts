/*
 * THE DASHBOARD, MEASURED — the bar the reference draws, and the height brief.
 *
 * "מצורפת תמונת רפרנס המציגה את העיצוב החדש של לוח הבקרה … יש לצמצם את השטח
 *  האנכי של לוח הבקרה בכ־20%–30% ככל שניתן, בלי לפגוע בקריאות או בנוחות
 *  השימוש."
 *
 * Two claims, and neither could be checked before this file existed: nothing
 * in worker/test/ rendered SocialShell's header (it needs a Supabase session
 * and an app router) and nothing measured the dashboard's column at all.
 *
 * WHAT IS MEASURED HERE is worker/test/render-dash.tsx: the real IdentityBar,
 * the real action buttons, the real StatStrip and the real LiveQueueHero, in
 * the order src/app/social/page.tsx renders them, inside the same <main> the
 * shell wraps them in. Fixture DATA, shipped COMPONENTS — a hand-written copy
 * of the markup would stop failing the moment the components changed.
 *
 * THE HEIGHT NUMBER IS A CEILING, NOT A TARGET. It is the one shape of
 * assertion that can survive content changing: the column may hold more rows
 * tomorrow, and a test that demanded an exact height would be rewritten every
 * time instead of catching the padding creeping back. The ceiling below was
 * set from the measurement taken when the compaction landed, with the head
 * room named in the comment beside it.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

let checks = 0;
const is = (ok: boolean, claim: string) => {
  checks += 1;
  assert.ok(ok, claim);
};
const eq = <T>(got: T, want: T, claim: string) => {
  checks += 1;
  assert.deepStrictEqual(got, want, claim);
};

/* ── 1. the fixture may not drift from the screen it stands in for ───────── */
const page = readFileSync('src/app/social/page.tsx', 'utf8');
const shell = readFileSync('src/components/social/SocialShell.tsx', 'utf8');
const fixture = readFileSync('worker/test/render-dash.tsx', 'utf8');

{
  /*
   * The fixture hard-codes three class strings that belong to the page and the
   * shell — the column's stack gap, the action buttons' padding override and
   * <main>'s own padding. Each is pinned to its source here, so a compaction
   * undone in the product cannot keep passing in the harness.
   */
  const column = /const COLUMN = '([^']+)'/.exec(fixture)?.[1];
  const btn = /const BTN = '([^']+)'/.exec(fixture)?.[1];
  const main = /const MAIN = '([^']+)'/.exec(fixture)?.[1];
  is(Boolean(column && btn && main), 'the fixture declares the three classes it borrows');
  is(page.includes(`<div className="${column}">`), `the dashboard column is still "${column}" in page.tsx`);
  is(page.includes(`className="${btn}"`), `the action buttons still carry "${btn}" in page.tsx`);
  is(shell.includes(main!.replace('crm-page mx-auto min-w-0 max-w-6xl overflow-x-clip px-4 ', '').trim()), 'and <main> still carries the dashboard padding the fixture renders');
}

async function main(): Promise<void> {
  /* ── 2. the bar the reference draws, in a browser ────────────────────────── */
  const CH = path.resolve('.next/static/chunks');
  if (!existsSync(CH)) {
    console.log('dashboard size SKIPPED — no .next build to take the stylesheet from (run `npm run build`)');
    return;
  }
  let best: { file: string; size: number } | null = null;
  for (const n of readdirSync(CH)) {
    if (!n.endsWith('.css')) continue;
    const f = path.join(CH, n);
    const size = statSync(f).size;
    if (!best || size > best.size) best = { file: f, size };
  }
  assert.ok(best, 'the build must contain a stylesheet');

  const dir = mkdtempSync(path.join(tmpdir(), 'dash-'));
  copyFileSync(best!.file, path.join(dir, 'app.css'));
  writeFileSync(path.join(dir, 'index.html'), execFileSync('npx', ['tsx', 'worker/test/render-dash.tsx'], { encoding: 'utf8', maxBuffer: 16 << 20 }));

  const TYPES: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css',
    '.webp': 'image/webp',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
  };
  const server = createServer((req, res) => {
    const url = (req.url ?? '/').split('?')[0];
    /* The robot's nine poses are real files in public/ — the banner's height
       depends on them, so they are served rather than 404ed. */
    const file = url.startsWith('/social/') ? path.resolve('public' + url) : path.join(dir, path.basename(url) || 'index.html');
    if (!existsSync(file)) return res.writeHead(404).end('no');
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as { port: number }).port;

  /*
   * THE RUNNER'S OWN BROWSER, NOT THIS SANDBOX'S PATH.
   *
   * This read a bare '/opt/pw-browsers/chromium' and went red on the first CI
   * run after it was written: the GitHub runner installs its Chromium under
   * the repository and exports PLAYWRIGHT_CHROMIUM to say where. Every other
   * measured suite in this folder already reads that variable first — see
   * stat-strip, dashboard-hero, crm-shell — and package.test.ts now refuses a
   * launch written any other way, so this cannot be the next file's bug too.
   */
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM ?? '/opt/pw-browsers/chromium' });

  /*
   * THE CEILING, PER WIDTH.
   *
   * Measured when the compaction landed: 737 / 725 / 749 at 390 / 360 / 430,
   * against 843 / 831 / 855 before it. The allowance is ~4% of head room —
   * enough that a line of Hebrew rewrapping does not fail the suite, tight
   * enough that a padding class put back does.
   *
   * ─── RE-BASED 16.11, AND WHY IT IS NOT A LOOSENING ────────────────────────
   *
   * The old numbers (756 / 768 / 781) were derived from a fixture that drew
   * THREE queue rows. The product draws seven, and on 15.11 render-dash.tsx
   * was corrected to the real shape — which is more CONTENT, not more padding,
   * and legitimately measures 754 / 767 / 779. That left two pixels of head
   * room, and the ~4% allowance this file is built on was gone.
   *
   * Two pixels is not a guard, it is a tripwire on font metrics. The proof:
   * the SAME tree measures 754 here and 769 on GitHub's chromium-1148 — a 15px
   * disagreement about Hebrew text, which is precisely what the allowance
   * exists to absorb. Runs 129 and 130 both died on it (769 > 756) with
   * everything else green, which is a test failing about its own renderer
   * rather than about this product.
   *
   * So the ceilings below are the real shape's measurement plus the same ~4%,
   * and every one of them is above the HIGHEST figure either renderer has
   * produced on a tree that was considered correct. Re-basing the number the
   * fixture changed under; not relaxing the rule.
   *
   * IF THIS HAS TO BE RE-BASED AGAIN, measure first and say which renderer
   * produced which number — a ceiling tuned to pass on one machine is how this
   * file came to be red on another.
   */
  /*
   * ─── RE-BASED 18.12.2026 · +60px, AND EVERY ONE OF THEM WAS ASKED FOR ────
   *
   *   "יש להוסיף ללוח הבקרה רכיב קומפקטי… מתחת לכרטיסי הסטטיסטיקה היומית
   *    ומעל הבאנר של הרובוט… גובה קומפקטי של 44–48 פיקסלים בלבד."
   *
   * LifetimeStrip is 48px by its own class (h-12, fixed, overflow-hidden — it
   * cannot grow with content) and the column's space-y-3 adds the 12px gap
   * above it. 60px, measured in this browser at all three widths before the
   * numbers below were touched: 814 / 828 / 840 against the old 784 / 798 /
   * 810. The ~4% head room this file is built on is unchanged, because the
   * ceiling moved by exactly the element and not by a pixel more.
   *
   * THIS IS THE ONE RE-BASE THAT IS NOT A LOOSENING BY ARGUMENT: the strip is
   * in render-dash.tsx, so the ceiling is still measuring everything on the
   * screen. A re-base that had left the fixture alone would have bought the
   * headroom by hiding the thing that spent it.
   */
  const CEILING: Record<number, number> = { 360: 844, 390: 858, 430: 870 };

  for (const width of [360, 390, 430]) {
    const view = await browser.newPage({ viewport: { width, height: 1800 }, deviceScaleFactor: 1 });
    await view.goto(`http://127.0.0.1:${port}/index.html`);
    await view.waitForSelector('header');
    await view.waitForTimeout(250);

    /*
     * NOT ONE NAMED ARROW IN HERE, and that is not a style choice.
     *
     * esbuild bundles this file with keepNames on, which instruments every
     * named function expression — `const box = (el) => …` becomes
     * `__name(box, 'box')` — and __name does not exist inside the page. The
     * whole evaluate throws "ReferenceError: __name is not defined" before a
     * single assertion runs. Everything below is inline or an anonymous arrow
     * passed straight to .map, which esbuild leaves alone.
     */
    const read = await view.evaluate(() => {
      const header = document.querySelector('header') as HTMLElement;
      const card = header.querySelector(':scope > div') as HTMLElement;
      const main = document.querySelector('[data-main]') as HTMLElement;
      const title = header.querySelector('[data-bar-title]');
      const pill = header.querySelector('[data-state-pill]');
      /* Every control in the bar, so the touch floor is hit-tested rather than
         trusted to a class name. */
      const controls = [...header.querySelectorAll(':scope > div > a, :scope > div > button, :scope > div > div > button')].map((el) => ({
        tag: el.tagName.toLowerCase(),
        h: Math.round(el.getBoundingClientRect().height),
        w: Math.round(el.getBoundingClientRect().width),
      }));
      return {
        header: Math.round(header.getBoundingClientRect().height),
        card: Math.round(card.getBoundingClientRect().height),
        total: Math.round(header.getBoundingClientRect().height) + Math.round(main.getBoundingClientRect().height),
        title: (title?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        pill: (pill?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        pillClass: pill?.className ?? '',
        rules: header.querySelectorAll(':scope > div > span[aria-hidden]').length,
        controls,
        /* The one defect that makes a phone screen unusable, and the brief
           names it: "ודא התאמה מלאה למובייל ו־RTL". */
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        dir: document.documentElement.getAttribute('dir'),
        /* The bar must be white on the page's own ground, not a full-bleed strip. */
        headerBg: getComputedStyle(header).backgroundColor,
        cardBg: getComputedStyle(card).backgroundColor,
        cardRadius: getComputedStyle(card).borderTopRightRadius,
      };
    });

    const at = `at ${width}px`;

    /* ── the reference's own arrangement ─────────────────────────────────── */
    eq(read.title, 'לוח בקרה', `${at}: the bar prints the screen's name where the greeting was`);
    eq(read.pill, 'המערכת פעילה', `${at}: and the system state under it, as the reference draws it`);
    is(read.rules === 3, `${at}: three hairlines separate the four groups — found ${read.rules}`);
    /*
     * ─── 12.12.2026 · Dark Mode — הכרטיס הוא הטוקן, לא לבן ───────────
     *
     * The claim is unchanged — a card is ONE ground, the theme's own, and not
     * whatever a component felt like painting. It used to be spelled
     * "white" because the theme's card WAS white; the owner's dark
     * reference makes it #142833, and a test that names a hex rather than
     * the token is a test that has to be rewritten on every repaint.
     * It reads the token now, so the next one costs nothing.
     */
    const cardToken = (() => {
      const css = readFileSync('src/app/globals.css', 'utf8');
      const block = css.slice(css.indexOf('.social-theme {'));
      const m = /--color-ink-850:\s*(#[0-9a-f]{6})/i.exec(block.slice(0, block.indexOf('\n}')));
      return m ? m[1].toLowerCase() : null;
    })();
    const asRgb = (h: string) => {
      const n = parseInt(h.slice(1), 16);
      return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
    };
    is(cardToken !== null, 'the card ground is read from the theme');
    is(read.cardBg === asRgb(cardToken ?? '#000000'), `${at}: the card carries the theme's card ground (${cardToken}) — got ${read.cardBg}`);
    is(read.headerBg !== read.cardBg, `${at}: and the strip behind it is the page, not a second white bar`);
    is(parseFloat(read.cardRadius) >= 14, `${at}: the card is a rounded card, not a square bar — radius ${read.cardRadius}`);

    /* ── the state pill is the tone map, not a painted-on green ──────────── */
    is(/text-success-400/.test(read.pillClass), `${at}: an active system gets the success tone`);
    is(/bg-success-400\/12/.test(read.pillClass), `${at}: on this module's own tint for it`);

    /* ── usability, which the brief puts ahead of the pixels ─────────────── */
    eq(read.dir, 'rtl', `${at}: the page is RTL`);
    eq(read.overflow, 0, `${at}: nothing pushes the page sideways`);
    for (const c of read.controls) {
      is(c.h >= 40 && c.w >= 40, `${at}: every control in the bar meets the 40px floor — ${c.tag} is ${c.w}×${c.h}`);
    }

    /* ── and the height the brief is about ───────────────────────────────── */
    is(
      read.total <= CEILING[width],
      `${at}: the dashboard's bar + column is ${read.total}px, over the ${CEILING[width]}px ceiling the compaction set`,
    );
    is(read.card <= 56, `${at}: the bar's card is ${read.card}px — the reference's is about 50`);

    /*
     * ─── 12.12.2026 · הגרדיאנט מגיע למסך, לא רק לגיליון ───────────
     *
     *   "גרדיאנט עדיין לא אותו דבר שים לב להבדלים."
     *
     * THE ONE CHECK A STYLESHEET GUARD CANNOT MAKE. Every token-level test in
     * this repo passed while the page's three pools were painted and then
     * covered, twice over: first by the shell's own `bg-ink-950`, and under
     * that by `body { background-color }`, which in the root stacking context
     * paints AFTER a negative-z-index ::before rather than before it. The
     * CSS was right, the computed background-image held all three gradients,
     * and all four corners of the rendered page read one flat #102D40.
     *
     * So this reads PIXELS, off a real screenshot of the real page, and asks
     * the only question that was ever in doubt: are the corners the same
     * colour? If a future layer covers the ground again, this is what says so.
     */
    const corners = await view.screenshot({ clip: { x: 0, y: 0, width, height: 600 } });
    const px = await view.evaluate(async (b64) => {
      const im = new Image();
      im.src = 'data:image/png;base64,' + b64;
      await im.decode();
      const c = document.createElement('canvas');
      c.width = im.naturalWidth;
      c.height = im.naturalHeight;
      const g = c.getContext('2d')!;
      g.drawImage(im, 0, 0);
      /* Inline, for the keepNames reason this file documents above. */
      const a = g.getImageData(2, c.height - 3, 1, 1).data;
      const b = g.getImageData(c.width - 3, c.height - 3, 1, 1).data;
      return { left: [a[0], a[1], a[2]], right: [b[0], b[1], b[2]] };
    }, corners.toString('base64'));
    /* The smoky violet runs down the physical LEFT and the teal pools on the
       physical RIGHT, so the two bottom corners are the pair furthest apart.
       A flat page gives 0 here; the pools give tens. */
    const spread = Math.max(...[0, 1, 2].map((i) => Math.abs(px.left[i] - px.right[i])));
    is(
      spread >= 8,
      `${at}: the page's two bottom corners differ by ${spread}/255 — the gradient is being covered, not drawn (left ${px.left}, right ${px.right})`,
    );

    await view.close();
  }

  await browser.close();
  server.close();

  console.log(`dashboard size OK — ${checks} assertions, measured in a real browser at 360/390/430`);
}

void main();
