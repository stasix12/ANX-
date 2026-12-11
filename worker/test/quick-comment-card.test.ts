/*
 * "תגובה מהירה אחרי פוסט" — THE CARD, MEASURED.
 *
 * ─── WHY A SUITE OF ITS OWN (11.12.2026) ─────────────────────────────────
 *
 *   "תצמצם כאן בגובה"
 *
 * NOTHING MEASURED THIS CARD. LiveCampaignHero draws it only when BOTH
 * `quickComment` and `onQuickCommentChange` are handed in, and neither
 * fixture that renders that hero — render-hero.tsx, mount-swiper.tsx —
 * passes them. So dashboard-hero's 40px tap sweep, russian-layout's clipping
 * sweep and every height ceiling on that screen were all silently about a
 * card that was not on the page.
 *
 * THE FIRST MEASUREMENT FOUND TWO REAL FAULTS, which is the argument for the
 * file: the title was cut in Russian at 320, 360 AND 390 — every phone width,
 * 166px of room for 277px of title — and the save button was 36px against
 * this screen's own 40px floor. Both are fixed; both are now pinned.
 *
 * It is the same shape as pace-cards.test.ts, written when the speed picker
 * moved to settings: one card, mounted on its own, measured at the widths
 * people hold.
 *
 *   npm run build && npx tsx worker/test/quick-comment-card.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

/* ══════════ 1. WHAT THE SOURCE MAY NOT GO BACK TO ═════════════════════ */

{
  const card = code(src('src/components/social/QuickCommentCard.tsx'));

  /*
   * THE TITLE MAY WRAP. `truncate` on the card's own heading cut the Russian
   * on every phone — and a heading is the one line a card cannot abbreviate,
   * because it is what tells you which card you are looking at.
   */
  is(!/truncate text-\[15px\]/.test(card), 'the title is not truncated');

  /*
   * THE TAP FLOOR IS THIS SCREEN'S OWN. dashboard-hero.test.ts fails any
   * control under 40px; the save button sat at 36 and escaped only because it
   * renders when the field is dirty, which no server-rendered fixture reaches.
   */
  is(!/!min-h-9\b/.test(card), 'no control on the card is built under the 40px floor');

  /* THE HEIGHT THE OWNER ASKED FOR, in the three places it was found. */
  is(/rows=\{2\}/.test(card), 'the field is two rows');
  is(/mt-1 block w-full rounded-2xl/.test(card), 'and a block, so no baseline gap is reserved under it');
  is(!/mt-2\.5 text-\[11px\] leading-4/.test(card), 'the paragraph is on tighter lines');

  /* AND NOTHING WAS DROPPED TO GET THERE — the four facts and both controls. */
  for (const kept of ['טקסט התגובה', 'עיכוב תגובה', 'COMMENT_TEXT_MAX', 'שמור טקסט', 'Toggle', 'delayWords']) {
    is(card.includes(kept), `the card still carries ${kept}`);
  }
}

/* ══════════ 2. THE CARD, IN A BROWSER ═════════════════════════════════ */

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
    console.log(`quick comment card OK — ${checks} assertions (the browser pass was SKIPPED — run \`npm run build\` first)`);
    return;
  }

  const dir = mkdtempSync(path.join(tmpdir(), 'qcc-'));
  copyFileSync(best.file, path.join(dir, 'app.css'));
  await build({
    entryPoints: [path.resolve('worker/test/mount-quick-comment.tsx')],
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

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM ?? '/opt/pw-browsers/chromium' });
  try {
    for (const width of [320, 360, 390, 430]) {
      const w = `${width}px`;
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const crashes: string[] = [];
      page.on('pageerror', (e) => crashes.push(String(e)));
      await page.goto(`file://${path.join(dir, 'index.html')}`);
      await page.waitForSelector('[data-quick-comment]');

      /* NO NAMED ARROW INSIDE evaluate(): esbuild's keepNames wraps one in a
         __name helper that does not exist inside the page. */
      const seen = await page.evaluate(() => {
        const card = document.querySelector('[data-quick-comment]') as HTMLElement;
        const cut: string[] = [];
        for (const e of Array.prototype.slice.call(card.querySelectorAll('*')) as HTMLElement[]) {
          if (e.scrollWidth > e.clientWidth + 1) cut.push(`${e.tagName}:${e.clientWidth}<${e.scrollWidth}:${(e.textContent || '').trim().slice(0, 16)}`);
        }
        const small: string[] = [];
        for (const e of Array.prototype.slice.call(card.querySelectorAll('button, select, textarea, [role="switch"]')) as HTMLElement[]) {
          const b = e.getBoundingClientRect();
          if (b.width > 0 && b.height < 40) small.push(`${e.tagName} ${Math.round(b.width)}x${Math.round(b.height)}`);
        }
        return {
          height: Math.round(card.getBoundingClientRect().height),
          cut,
          small,
          words: (card.textContent || '').replace(/\s+/g, ' ').trim(),
          rows: Number((card.querySelector('textarea') as HTMLTextAreaElement).rows),
          counter: ((card.querySelector('[dir="ltr"]') as HTMLElement | null)?.textContent || '').trim(),
        };
      });

      eq(crashes, [], `${w}: the card threw`);
      eq(seen.cut, [], `${w}: nothing on the card is cut — ${seen.cut.join(' | ')}`);
      eq(seen.small, [], `${w}: every control clears the 40px floor — ${seen.small.join(' | ')}`);

      /*
       * ─── THE HEIGHT, MEASURED BEFORE AND AFTER ─────────────────────────
       *
       *              320px   360px   390px   430px
       *   before       359     359     359     343
       *   after        272     272     272     258
       *   off        24.2%   24.2%   24.2%   24.8%
       *
       * The ceiling is that reading plus two pixels, so a line growing back
       * fails here — which is the only thing between this card and the height
       * it had. Russian is taller because its paragraph wraps further (360 at
       * 320px, from 423); russian-layout measures that run.
       */
      is(seen.height <= (width >= 430 ? 260 : 274), `${w}: the card stays short — got ${seen.height}px`);

      /* AND NOTHING WAS DROPPED TO GET THERE. */
      eq(seen.rows, 2, `${w}: the field is two rows`);
      for (const fact of ['תגובה מהירה אחרי פוסט', 'קמפיין ערד', 'טקסט התגובה', 'עיכוב תגובה', '8 שעות', 'כל פרסום מקבל תגובה אחת לכל היותר']) {
        is(seen.words.includes(fact), `${w}: and still says "${fact}"`);
      }
      is(/\d+\/500/.test(seen.counter), `${w}: with the ceiling on the words still printed — got "${seen.counter}"`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`quick comment card OK — ${checks} assertions, the card measured at 320/360/390/430`);
}

void main();
