/*
 * ─── להחליק על התמונה ולראות מה יש בסבב ───────────────────────────────────
 *
 *   "שיהיה אופציה לעשות swipe איפה שהתמונה של הפוסט ולראות איזה פוסטים
 *    פעילים יש מבלי להכנס לקמפיין עצמו."              19.12.2026
 *
 * WHY THIS IS NOT DRIVEN WITH A SYNTHETIC FINGER. The first attempt sent real
 * touch sequences through CDP — touchStart, ten touchMoves, touchEnd — and the
 * strip did not move a pixel, while `el.scrollLeft = -clientWidth` moved it
 * perfectly and `document.elementFromPoint` showed the gesture landing on the
 * scroller with `touch-action: pan-x` and nothing above it to block. A
 * compositor gesture in a headless run is simply not delivered. swiper.test.ts
 * reached the same conclusion for CardSwiper and settles it the same way, so
 * this file follows the house method rather than inventing a worse one:
 *
 *   §1  the strip HAS the properties a thumb needs — asserted on computed
 *       style in a real browser, not on a regular expression over the CSS;
 *   §2  it really is scrollable, with the real fixture at the real width;
 *   §3  it SNAPS: put it between two covers and the browser's own engine
 *       brings it to rest on an edge;
 *   §4  and the dots follow the scroll position, which is the half this
 *       feature adds — "לראות איזה פוסטים יש" is the dots saying where you
 *       are, and a strip whose dots do not move answers nothing.
 */
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright-core';

let checks = 0;
const is = (cond: unknown, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};
const eq = (a: unknown, b: unknown, what: string) => {
  checks += 1;
  assert.deepEqual(a, b, what);
};

async function main() {
  /* The newest stylesheet in the build, the rule every measured suite uses. */
  let best: { file: string; size: number } | null = null;
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const f = path.join(d, n);
      const s = statSync(f);
      if (s.isDirectory()) walk(f);
      else if (n.endsWith('.css') && (!best || s.size > best.size)) best = { file: f, size: s.size };
    }
  };
  try {
    walk('.next');
  } catch {
    /* no build */
  }
  if (!best) {
    console.log('tile swipe SKIPPED — no .next build to take the stylesheet from (run `npm run build`)');
    return;
  }

  const dir = mkdtempSync(path.join(tmpdir(), 'tile-swipe-'));
  copyFileSync((best as { file: string }).file, path.join(dir, 'app.css'));
  await build({
    entryPoints: [path.resolve('worker/test/mount-tile.tsx')],
    outfile: path.join(dir, 'm.js'),
    bundle: true,
    format: 'iife',
    jsx: 'automatic',
    keepNames: false,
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

  const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' };
  const srv = http.createServer((req, res) => {
    const f = path.join(dir, (req.url ?? '/').split('?')[0].replace(/^\//, '') || 'index.html');
    let body: Buffer | null = null;
    try {
      body = readFileSync(f);
    } catch {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': types[path.extname(f)] ?? 'text/plain' });
    res.end(body);
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM ?? '/opt/pw-browsers/chromium' });
  try {
    const view = await browser.newPage({ viewport: { width: 390, height: 1400 }, deviceScaleFactor: 2 });
    await view.goto(`http://127.0.0.1:${port}/index.html`);
    await view.waitForSelector('.anxt-tile');
    await view.waitForTimeout(400);

    /* Fixture 3 carries its own cover plus three behind it — see coverFor()
       and coversFor() in mount-tile.tsx. */
    const tile = view.locator('.anxt-tile').nth(3);
    const face = tile.locator('.anxt-face');

    /* ═══════════ 1. WHAT A THUMB NEEDS, off computed style ═════════════ */
    const css = await face.evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        overflowX: s.overflowX,
        snapType: s.scrollSnapType,
        touchAction: s.touchAction,
        overscrollX: s.overscrollBehaviorX,
        slideSnap: getComputedStyle(el.querySelector('.anxt-slide') as Element).scrollSnapAlign,
      };
    });
    eq(css.overflowX, 'auto', 'the picture is a scroller');
    is(/x mandatory/.test(css.snapType), 'with mandatory snapping on the x axis, so it never rests between two covers');
    is(/pan-x/.test(css.touchAction), 'and a touch-action that hands a horizontal drag to it rather than to the page');
    eq(css.overscrollX, 'contain', 'a swipe past the last cover is not handed to the browser as a back gesture');
    is(css.slideSnap !== 'none', 'and each cover is a snap point');

    /* ═══════════════ 2. IT REALLY SCROLLS, AT THE REAL WIDTH ═══════════ */
    const geo = await face.evaluate((el) => ({
      clientW: el.clientWidth,
      scrollW: el.scrollWidth,
      slides: el.querySelectorAll('.anxt-slide').length,
      slideW: Math.round((el.querySelector('.anxt-slide') as Element).getBoundingClientRect().width),
      /* The dots are the promise the strip makes about itself; a strip with
         four pictures and three dots would strand the fourth. */
      dots: (el.parentElement as Element).querySelectorAll('.anxt-dots i').length,
    }));
    eq(geo.slides, 4, 'the run draws a slide per picture — its own cover plus the three behind it');
    eq(geo.dots, geo.slides, 'and exactly one dot per slide, so nothing is unreachable');
    is(geo.scrollW > geo.clientW + 1, `the strip overflows its window (${geo.scrollW} > ${geo.clientW}), so there is something to swipe`);
    is(Math.abs(geo.slideW - geo.clientW) <= 1, 'and each cover is exactly one view wide — a thumb lands on a whole picture, never on two halves');

    /* ═════════════════════ 3. AND IT SNAPS ═════════════════════════════ */
    /*
     * Put it 40% past a cover — a place a finger lifting mid-swipe would
     * leave it — and let the browser's own engine settle it. This is the
     * assertion that would fail if `scroll-snap-type` were dropped, which no
     * static reading of the file can tell.
     */
    const rest = await face.evaluate(async (el) => {
      const w = el.clientWidth;
      el.scrollTo({ left: -Math.round(w * 1.4), behavior: 'smooth' });
      await new Promise((r) => setTimeout(r, 900));
      return { at: Math.abs(el.scrollLeft), w };
    });
    const off = rest.at % rest.w;
    is(off <= 2 || rest.w - off <= 2, `a strip left mid-cover comes to rest on an edge (${rest.at} of ${rest.w}px slides)`);

    /* ═══════════ 4. THE DOTS FOLLOW, WHICH IS THE WHOLE POINT ══════════ */
    /*
     * `scrollLeft` is NEGATIVE here and that is not a bug: in RTL the strip
     * starts at its right edge and runs to the left. The component reads the
     * magnitude — see Math.abs in onStripScroll — because the sign belongs to
     * the writing direction and not to the slide.
     */
    const active = async () => tile.locator('.anxt-dots i').evaluateAll((els) => els.findIndex((e) => e.hasAttribute('data-on')));
    eq(await tile.locator('.anxt-dots i').count(), 4, 'a dot per picture');
    /* Out to the last one and back: a dot that lights on the way out but not
       on the way back is a handler that counts rather than reads. */
    for (const n of [0, 1, 2, 3, 2, 1, 0]) {
      await face.evaluate((el, i) => {
        el.scrollLeft = -i * el.clientWidth;
      }, n);
      await view.waitForTimeout(220);
      eq(await active(), n, `at picture ${n + 1} the ${n + 1} dot of 4 is the lit one`);
    }

    /* ═════════ 5. AND A RUN WITH ONE COVER IS NOT A SWIPER ═════════════ */
    const single = view.locator('.anxt-tile').nth(0);
    eq(await single.locator('.anxt-slide').count(), 1, 'a run with one cover has one slide');
    eq(await single.locator('.anxt-dots i').count(), 0, 'and no dots — there is nothing to navigate, and one dot under one picture reads as a mark on the photograph');
    eq(await single.locator('.anxt-sheet').count(), 0, 'nor paper behind it');

    console.log(`tile swipe OK — ${checks} assertions, the strip measured and snapped in a real browser`);
  } finally {
    await browser.close();
    srv.close();
  }
}

/* Not a top-level await: tsx builds this suite as CJS, which has none. */
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
