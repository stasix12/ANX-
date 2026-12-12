/**
 * ─── ביצועי הקמפיין, נמדד ─────────────────────────────────────────────────
 *
 * "שדרוג עמוד ביצועי הקמפיין – רפרנס עיצובי מחייב … שימוש בנתוני אמת בלבד
 *  מתוך מסד הנתונים הקיים. אין להכניס נתוני דמה מהתמונה. אין לספור פרסומים
 *  שממתינים לאישור כפרסומים מוצלחים או כושלים. מניעת ספירה כפולה בעקבות
 *  ניסיונות חוזרים. במובייל יש לאפשר גלילה אופקית בתוך הגרף בלבד."
 *                                                            10.12.2026
 *
 * Two halves, like campaign-tile.test.ts: what the SOURCE may not say, and
 * what the SCREEN really draws in Chromium against the compiled stylesheet.
 *
 * IT SKIPS LOUDLY WITHOUT A BUILD — Tailwind resolves at build time, so a run
 * with no .next/static/chunks/*.css would measure an unstyled page and pass
 * for the wrong reason.
 *
 *   npm run build && npx tsx worker/test/campaign-stats.test.ts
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
/** Comments stripped, so a negative assertion cannot be satisfied by prose. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

/* ══════════ 1. THE NUMBERS ARE THE DATABASE'S ═════════════════════════ */

{
  const read = code(src('src/lib/social/client.ts'));
  const perf = read.slice(read.indexOf('export async function readCampaignPerformance'));
  is(perf.length > 400, 'the performance read exists');

  /*
   * SUCCESS AND FAILURE ARE STATUSES, AND NOTHING ELSE.
   *
   * campaign.ts says it in its own words — a published_at stamp is not the
   * test, because a row can carry one and still have ended another way — and
   * every counter in this product filters on the status. A second opinion
   * here is how a tile and a card come to disagree about one round.
   */
  is(/row\.status === 'published'/.test(perf), 'a success is status published');
  is(/row\.status === 'failed'/.test(perf), 'a failure is status failed');
  is(/row\.status === 'skipped'/.test(perf), "and 'skipped' is counted on its own — duplicate prevention is not a failure");
  is(
    !/'awaiting_confirmation'|'manual_pending'|'needs_attention'|'publishing'/.test(perf),
    'nothing waiting is named here at all: it falls through to the waiting count, so a status added tomorrow cannot land in a bucket',
  );

  /*
   * ONE CLOCK FOR BOTH BARS. social_queue has published_at and no failed_at,
   * so a chart keyed on "when it happened" would measure its two colours with
   * two different instants. scheduled_at is the only column both outcomes
   * always carry and the one the product's own counts view already uses.
   */
  is(/\.gte\('scheduled_at', fromISO\)/.test(perf) && /\.lt\('scheduled_at', toISO\)/.test(perf), 'the window is scheduled_at');
  is(!/published_at/.test(perf), 'and no bar is keyed on published_at, which only one of the two outcomes has');

  /* THE CAP IS HANDLED RATHER THAN HOPED AWAY: PostgREST returns at most
     1,000 rows and this product has twice printed a capped count as a fact. */
  is(/\.range\(at, at \+ PERF_PAGE - 1\)/.test(perf), 'the read pages');
  is(/count: 'exact'/.test(perf), 'and asks how many there really are');
  is(/truncated/.test(perf), 'and says so when it saw fewer than that');
  is(/head: true/.test(perf), 'with exact head counts behind the big figures when the series is partial');

  /* IT ONLY READS. */
  is(!/\.update\(|\.insert\(|\.delete\(|\.upsert\(/.test(perf), 'the performance read writes nothing');
}

{
  /*
   * ─── NOT ONE NUMBER FROM THE REFERENCE IMAGE ──────────────────────────
   *
   * "אין להכניס נתוני דמה מהתמונה." The image carries 1,248 attempts, 1,186
   * published, 62 failed and 95.0%. A screen that hard-codes any of them
   * looks finished and is a lie, so the four are asserted ABSENT from both
   * files — and the fixture this suite drives deliberately totals something
   * else, so a page that printed the image's numbers would fail twice.
   */
  for (const file of ['src/components/social/CampaignPerformance.tsx', 'src/app/social/campaigns/[id]/stats/page.tsx']) {
    const text = code(src(file));
    for (const demo of ['1,248', '1248', '1,186', '1186', '95.0', '62']) {
      is(!text.includes(demo), `${file} carries no figure from the reference image (${demo})`);
    }
  }
}

{
  const page = code(src('src/app/social/campaigns/[id]/stats/page.tsx'));
  is(/readCampaignPerformance\(/.test(page), 'the screen reads its numbers from the database');
  is(!/\.update\(|\.insert\(|\.delete\(/.test(page), 'and writes nothing at all — it is a readout');
  is(/windowFor\(range, anchor, today\)/.test(page), 'the window comes from the filter and the month, in one place');
  is(/zonedToUtc\(from, '00:00'\)/.test(page), 'and each end is a local midnight, not a subtraction of milliseconds');

  /*
   * ─── 11.12.2026 · מה שעבר מהמסך לחלונית ───────────────────────────────
   * "להסיר את הכותרת הכפולה ואת כותרת המשנה מתחת לתפריט העליון" and
   * "להעביר את טקסט ההסבר הארוך לחלונית מידע הנפתחת בלחיצה על אייקון מידע."
   * Both are removals, and a removal is exactly what grows back: the title
   * returns the next time someone copies a page shell, and the paragraph the
   * next time someone needs to explain a number.
   */
  is(/hideTitle/.test(page), 'the screen does not print its own title under the one the shell already draws');
  is(!/lede=/.test(page), 'nor the sentence that stood under it');
  is(!/anxp-note/.test(page), 'and the paragraph of small print is gone from the page body');
  is(/className="anxp-explain"/.test(page), 'the explanation is behind a mark');
  is(/<Sheet open=\{explain\}/.test(page), 'which opens a panel');
  is(/anxp-explainrows/.test(page), 'and the panel is where the long text lives now');

  const comp = code(src('src/components/social/CampaignPerformance.tsx'));
  /* "להציג מספר הצלחות בתוך העמודה הירוקה ומספר כישלונות בתוך החלק האדום.
      כאשר החלק האדום קטן מדי, להציג את המספר בסמוך אליו." */
  is(/anxp-badout/.test(comp), 'a red segment too thin to hold its figure prints it alongside');
  /* "את הנכשל האדום לשים למטה בגרף ירוק מעליו" — the DOM reads green then
     red and the column is bottom-aligned, so the red lands underneath. Pinned
     here because a flex-direction is a one-word change, and measured as boxes
     below, which is what actually proves the order. */
  is(/\.anxp-stack \{[\s\S]*?justify-content: flex-end/.test(src('src/app/globals.css')), 'the column is bottom-aligned on the zero line');
  /* "במובייל יש לאפשר גלילה אופקית בתוך הגרף בלבד" — and layout.test.ts
     requires min-w-0 on every horizontal scroller in this module. */
  is(/anxp-scroll min-w-0/.test(comp), 'the chart is the scroller, and it can shrink');
  const css = src('src/app/globals.css');
  is(/\.anxp-scroll \{[^}]*overflow-x: auto/.test(css), 'and it is the only block that scrolls sideways');
  is(!/\.anxp-page \{[^}]*overflow-x/.test(css), 'the page itself does not');

  /* The tile's chart button opens this screen, and the control centre it used
     to open is still one tap away. */
  const grid = code(src('src/app/social/campaigns/page.tsx'));
  is(/statsHref=\{`\/social\/campaigns\/\$\{c\.id\}\/stats`\}/.test(grid), 'the chart button opens the performance screen');
  is(/label: 'פרטי הקמפיין'/.test(grid), 'and the control centre is a row of the tile’s ⋯, so nothing lost its door');
}

/* ══════════ 2. THE SCREEN, IN A BROWSER ═══════════════════════════════ */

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
    console.log(`campaign stats OK — ${checks} assertions (the screen was SKIPPED — run \`npm run build\` first)`);
    return;
  }

  const dir = mkdtempSync(path.join(tmpdir(), 'stats-'));
  copyFileSync(best.file, path.join(dir, 'app.css'));
  await build({
    entryPoints: [path.resolve('worker/test/mount-stats.tsx')],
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
  const shots: string[] = [];
  try {
    for (const width of [360, 390, 430, 1280]) {
      const w = `${width}px`;
      const page = await browser.newPage({ viewport: { width, height: 1100 }, deviceScaleFactor: 2 });
      const crashes: string[] = [];
      page.on('pageerror', (e) => crashes.push(String(e)));
      await page.goto(`file://${path.join(dir, 'index.html')}`);
      await page.waitForSelector('.anxp-col');

      /*
       * THE SAME CHART, READ IN EITHER MODE. The attribute on <html> is the
       * whole mechanism (src/lib/social/mode.ts), so this is exactly what the
       * switch in Settings does — no second fixture, and nothing that could
       * pass while the real switch is broken.
       *
       * AND READ SETTLED: the bars carry a colour transition, so a value read
       * in the same tick as the attribute change is the colour the chart is
       * LEAVING, not the one it is arriving at.
       */
      async function chartIn(mode: 'dark' | 'light') {
        await page.evaluate((m) => {
          document.documentElement.setAttribute('data-social-mode', m);
        }, mode);
        await page.waitForTimeout(260);
        return page.evaluate(() => {
          const good = document.querySelector('.anxp-bar[data-tone="good"]') as HTMLElement;
          const bad = document.querySelector('.anxp-bar[data-tone="bad"]') as HTMLElement;
          const rg = document.querySelector('.anxp-ringgood') as unknown as HTMLElement;
          const rb = document.querySelector('.anxp-ringbad') as unknown as HTMLElement;
          return {
            goodFill: getComputedStyle(good).backgroundColor,
            badFill: getComputedStyle(bad).backgroundColor,
            ringGood: getComputedStyle(rg).stroke,
            ringBad: getComputedStyle(rb).stroke,
          };
        });
      }

      /* NO NAMED ARROW INSIDE evaluate(): tsx transpiles this file with
         esbuild's keepNames, which wraps `const f = () => …` in a __name
         helper that does not exist in the page. Everything here is inline. */
      const seen = await page.evaluate(() => {
        const cols = Array.prototype.slice.call(document.querySelectorAll('.anxp-col')) as HTMLElement[];
        const bars: {
          date: string;
          good: number;
          bad: number;
          sum: string;
          sumBottom: number;
          colTop: number;
          goodBottom: number;
          goodTop: number;
          badBottom: number;
          badTop: number;
          stackBottom: number;
          inGood: string;
          inBad: string;
          outBad: string;
        }[] = [];
        for (const c of cols) {
          const good = c.querySelector('.anxp-bar[data-tone="good"]') as HTMLElement;
          const bad = c.querySelector('.anxp-bar[data-tone="bad"]') as HTMLElement;
          const sumEl = c.querySelector('.anxp-sum') as HTMLElement | null;
          const outEl = c.querySelector('.anxp-badout') as HTMLElement | null;
          const gr = good.getBoundingClientRect();
          const br = bad.getBoundingClientRect();
          const st = (c.querySelector('.anxp-stack') as HTMLElement).getBoundingClientRect();
          bars.push({
            date: (c.querySelector('.anxp-day') as HTMLElement).textContent || '',
            good: Math.round(gr.height),
            bad: Math.round(br.height),
            sum: (sumEl ? sumEl.textContent || '' : '').trim(),
            /* WHERE THE DAY'S TOTAL SITS, against the top of that day's own
               column: the whole of correction 3. */
            sumBottom: sumEl ? Math.round(sumEl.getBoundingClientRect().bottom) : 0,
            colTop: Math.round(Math.min(gr.height > 0 ? gr.top : st.bottom, br.height > 0 ? br.top : st.bottom)),
            /* THE ORDER OF THE TWO SEGMENTS, as boxes: the green has to stand
               on the axis and the red has to stand on the green. */
            goodBottom: Math.round(gr.bottom),
            goodTop: Math.round(gr.top),
            badBottom: Math.round(br.bottom),
            badTop: Math.round(br.top),
            stackBottom: Math.round(st.bottom),
            /* AND THE FIGURES THEMSELVES — inside each colour, or beside the
               red when the red is too thin to hold one. */
            inGood: ((good.querySelector('i') as HTMLElement | null)?.textContent || '').trim(),
            inBad: ((bad.querySelector('i') as HTMLElement | null)?.textContent || '').trim(),
            outBad: (outEl ? outEl.textContent || '' : '').trim(),
          });
        }
        let small = 0;
        const tiny: string[] = [];
        for (const e of Array.prototype.slice.call(document.querySelectorAll('button, a')) as HTMLElement[]) {
          const b = e.getBoundingClientRect();
          if (b.width > 0 && (b.height < 40 || b.width < 40)) {
            small += 1;
            tiny.push(`${e.className} ${Math.round(b.width)}x${Math.round(b.height)}`);
          }
        }
        /* NAMED, NOT COUNTED. Two of the three layout faults on the
           campaign tile were found only once its suite started reporting
           WHICH box was cut rather than how many. */
        const cut: string[] = [];
        for (const e of Array.prototype.slice.call(
          document.querySelectorAll('.anxp-fig b, .anxp-figname, .anxp-sum, .anxp-day, .anxp-key li, .anxp-month b, .anxp-who b, .anxp-when'),
        ) as HTMLElement[]) {
          if (e.scrollWidth > e.clientWidth + 1) cut.push(`${e.className}:${e.clientWidth}<${e.scrollWidth}:${(e.textContent || '').trim().slice(0, 14)}`);
        }
        const clipped = cut.length;
        const scroller = document.querySelector('.anxp-scroll') as HTMLElement;
        const stack = document.querySelector('.anxp-stack') as HTMLElement;
        const ring = document.querySelector('.anxp-ringgood') as SVGCircleElement;
        const dash = (ring.getAttribute('stroke-dasharray') || '0 0').split(' ').map(Number);
        return {
          columns: cols.length,
          bars,
          figures: (Array.prototype.slice.call(document.querySelectorAll('.anxp-fig')) as HTMLElement[]).map((f) =>
            ((f.querySelector('b') as HTMLElement).textContent || '').trim(),
          ),
          /* .anxp-figname AND NOT `span`: each tile carries two spans since
             the icons arrived, and the first one is the mark. */
          labels: (Array.prototype.slice.call(document.querySelectorAll('.anxp-figname')) as HTMLElement[]).map((f) =>
            (f.textContent || '').trim(),
          ),
          marks: document.querySelectorAll('.anxp-figmark svg').length,
          middle: ((document.querySelector('.anxp-ringmid b') as HTMLElement).textContent || '').trim(),
          dashShare: dash[1] > 0 ? dash[0] / dash[1] : -1,
          goodFill: getComputedStyle(document.querySelector('.anxp-bar[data-tone="good"]') as HTMLElement).backgroundColor,
          ringGood: getComputedStyle(document.querySelector('.anxp-ringgood') as unknown as HTMLElement).stroke,
          ringBad: getComputedStyle(document.querySelector('.anxp-ringbad') as unknown as HTMLElement).stroke,
          badFill: getComputedStyle(document.querySelector('.anxp-bar[data-tone="bad"]') as HTMLElement).backgroundColor,
          stackH: Math.round(stack.getBoundingClientRect().height),
          axis: (Array.prototype.slice.call(document.querySelectorAll('.anxp-axis li')) as HTMLElement[]).map((e) => (e.textContent || '').trim()),
          lines: document.querySelectorAll('.anxp-lines li').length,
          plotDir: getComputedStyle(document.querySelector('.anxp-plot') as HTMLElement).direction,
          chartScrolls: scroller.scrollWidth > scroller.clientWidth + 1,
          /* WHERE THE MONTH OPENS. An RTL scroller opens at its right edge —
             the 31st — and the first of the month would be off screen behind
             a backwards drag. */
          scrollAt: Math.round(scroller.scrollLeft),
          firstDay: ((document.querySelector('.anxp-col .anxp-day') as HTMLElement).textContent || '').trim(),
          pageScrolls: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          small,
          tiny: tiny.slice(0, 4),
          clipped,
          cut: cut.slice(0, 5),
          when: ((document.querySelector('.anxp-when') as HTMLElement).textContent || '').replace(/\s+/g, ' ').trim(),
          /* EVERY FILTER FULLY ON SCREEN. At 360 the row was 28px short and
             what it cut was "חודש" — the selected one, scrolled out of its
             own strip, which reads as a screen with two filters. */
          chipsOut: (Array.prototype.slice.call(document.querySelectorAll('.anxp-filters button')) as HTMLElement[]).filter((b) => {
            const r = b.getBoundingClientRect();
            return r.left < -1 || r.right > document.documentElement.clientWidth + 1 || r.width < 36;
          }).length,
          chips: (Array.prototype.slice.call(document.querySelectorAll('.anxp-filters button')) as HTMLElement[]).map((b) =>
            (b.textContent || '').trim(),
          ),
          keys: (Array.prototype.slice.call(document.querySelectorAll('.anxp-key li')) as HTMLElement[]).map((e) =>
            (e.textContent || '').replace(/\s+/g, ' ').trim(),
          ),
          /* The ring is drawn BEFORE the figures in the grid's second track,
             so on a right-to-left page it sits on the left — the reference's
             own arrangement. Compared as boxes rather than as a class. */
          ringOnLeft:
            (document.querySelector('.anxp-ring') as HTMLElement).getBoundingClientRect().left <
            (document.querySelector('.anxp-key') as HTMLElement).getBoundingClientRect().left,
          ahead: (Array.prototype.slice.call(document.querySelectorAll('.anxp-col[data-ahead="yes"]')) as HTMLElement[]).map((c) => ({
            day: ((c.querySelector('.anxp-day') as HTMLElement).textContent || '').trim(),
            good: Math.round((c.querySelector('.anxp-bar[data-tone="good"]') as HTMLElement).getBoundingClientRect().height),
            bad: Math.round((c.querySelector('.anxp-bar[data-tone="bad"]') as HTMLElement).getBoundingClientRect().height),
            sum: ((c.querySelector('.anxp-sum') as HTMLElement | null)?.textContent || '').trim(),
          })),
          fixture: window.__perf,
          rtl: getComputedStyle(document.querySelector('.anxp-page') as HTMLElement).direction,
          /* ─── 11.12.2026 · הכרטיס נמוך ב-20%, וההסבר מקופל ───────────── */
          notes: document.querySelectorAll('.anxp-note').length,
          explain: ((document.querySelector('.anxp-explain') as HTMLElement | null)?.textContent || '').trim(),
          sumCardH: Math.round((document.querySelector('.anxp-ringcard') as HTMLElement).getBoundingClientRect().height),
          ringH: Math.round((document.querySelector('.anxp-ring svg') as unknown as HTMLElement).getBoundingClientRect().height),
          shares: (Array.prototype.slice.call(document.querySelectorAll('.anxp-share')) as HTMLElement[]).map((e) => (e.textContent || '').trim()),
          sumMarks: document.querySelectorAll('.anxp-mark svg').length,
        };
      });

      eq(seen.columns, 31, `${w}: every day of the month is a column`);
      eq(seen.rtl, 'rtl', `${w}: the screen is laid out right to left`);
      /* AND THE PLOT ALONE RUNS THE OTHER WAY: a calendar axis starts at the
         first of the month wherever the page's words start, which is what the
         reference draws. */
      eq(seen.plotDir, 'ltr', `${w}: the days run from the first of the month`);
      eq(crashes, [], `${w}: the screen threw`);
      eq(seen.pageScrolls, false, `${w}: the PAGE must not scroll sideways — only the chart may`);
      eq(seen.small, 0, `${w}: a control under the 40px floor — ${seen.tiny.join(' | ')}`);
      eq(seen.clipped, 0, `${w}: a figure or a label is cut off — ${seen.cut.join(' | ')}`);

      /*
       * THE FOUR FIGURES ARE THE FIXTURE'S OWN, printed to the digit. The
       * fixture totals 1,208 and 65 — numbers the reference image does not
       * carry — so a screen that hard-coded the image would fail here even if
       * it passed the source pin above.
       */
      const f = seen.fixture!;
      eq(
        seen.figures,
        [f.attempts.toLocaleString('he-IL'), f.published.toLocaleString('he-IL'), f.failed.toLocaleString('he-IL'), `${f.rate.toFixed(1)}%`],
        `${w}: the four figures are the data's own`,
      );
      eq(seen.labels, ['סה״כ ניסיונות', 'פורסם בהצלחה', 'נכשל', 'אחוז הצלחה'], `${w}: and each one says what it is`);
      /* "להוסיף אייקון מתאים לכל מדד" — four tiles, four marks. */
      eq(seen.marks, 4, `${w}: every figure carries its own mark`);
      eq(seen.middle, `${f.rate.toFixed(1)}%`, `${w}: the ring's middle is the same rate as the figure above it`);
      is(
        Math.abs(seen.dashShare - f.published / f.attempts) < 0.01,
        `${w}: the ring's green arc is the published share — ${seen.dashShare.toFixed(4)} vs ${(f.published / f.attempts).toFixed(4)}`,
      );

      /* THE BARS, AGAINST THE FIXTURE, DAY BY DAY. */
      eq(
        seen.bars.map((b) => b.sum),
        f.days.map((d) => (d.published + d.failed > 0 ? String(d.published + d.failed) : '')),
        `${w}: the number above each column is that day's own total`,
      );
      const max = Math.max(...f.days.map((d) => d.published + d.failed));
      /* THE SCALE'S TOP IS THE TALLEST DAY ROUNDED UP TO A MULTIPLE OF FOUR,
         so the axis beside the plot reads in round numbers and no column can
         overflow its own 150px track. The suite computes it the same way the
         component does, from the fixture — not by reading it off the screen. */
      const top = Math.ceil(max / 4) * 4;
      /* SEVEN LINES SINCE THE SECOND REFERENCE, which draws 0/10/20…60 with a
         thin rule across the plot at each one. The suite computes them the
         same way the component does — from the fixture, not off the screen. */
      eq(
        seen.axis,
        [1, 5 / 6, 4 / 6, 3 / 6, 2 / 6, 1 / 6, 0].map((f) => String(Math.round(top * f))),
        `${w}: the axis prints the scale it drew — got ${seen.axis.join('/')}`,
      );
      eq(seen.lines, seen.axis.length, `${w}: and a line is drawn across the plot at each one`);
      eq(seen.stackH, 150, `${w}: every column is drawn on the same 150px scale`);
      const off: string[] = [];
      for (let i = 0; i < f.days.length; i += 1) {
        const d = f.days[i];
        const want = (n: number) => (n === 0 ? 0 : Math.max(3, Math.round((n / top) * 150)));
        if (Math.abs(seen.bars[i].good - want(d.published)) > 1) off.push(`${d.date} green ${seen.bars[i].good}≠${want(d.published)}`);
        if (Math.abs(seen.bars[i].bad - want(d.failed)) > 1) off.push(`${d.date} red ${seen.bars[i].bad}≠${want(d.failed)}`);
      }
      eq(off, [], `${w}: both colours are on ONE scale, every day — ${off.slice(0, 3).join(' | ')}`);

      /*
       * ─── THE WINDOW IS WRITTEN ON THE CARD ────────────────────────────
       * The reference prints the dates the figures were counted over, and
       * the second one is the last day INSIDE the window — the window ends
       * at the following midnight, and printing that date would claim a day
       * that was not counted.
       */
      eq(seen.when, '01.12.2026 – 31.12.2026', `${w}: the card says which days the figures are — got "${seen.when}"`);
      eq(seen.chips, ['היום', '7 ימים', 'חודש'], `${w}: the three ranges the brief names are all drawn`);
      eq(seen.chipsOut, 0, `${w}: and every one of them is fully on screen`);

      /*
       * ─── "לוודא התאמה מלאה בין הגרף היומי לסיכום התקופתי" ─────────────
       *
       * The columns and the four figures are two readings of one window, so
       * the chart's own totals have to add up to them. Summed off the SCREEN
       * — the numbers printed above the columns — and not off the fixture,
       * which is what makes this a check of the screen rather than of the
       * arithmetic in the test.
       */
      eq(
        seen.bars.reduce((n, b) => n + (b.sum === '' ? 0 : Number(b.sum)), 0),
        f.attempts,
        `${w}: the day columns add up to the window's own total`,
      );

      /* ─── THE SUMMARY, AS THE REFERENCE ARRANGES IT ────────────────────
       * The ring on the left, the figures beside it, and the failure share
       * among them — "אחוז הכישלונות" is in the brief and in no reference
       * image, so it is asserted here rather than left to a reading. */
      is(seen.ringOnLeft, `${w}: the ring stands beside its figures, on the left`);
      eq(
        seen.keys,
        /* No space between the words and the figures: the DOM has none — the
           mark, the name, the count and the share are four elements with a
           flex gap. THREE ROWS SINCE 11.12.2026, which is the reference's own
           arrangement: what went out, what failed, and the one row for
           everything that is neither (6 skipped + 9 still waiting = 15). */
        [
          `פורסם בהצלחה${f.published.toLocaleString('he-IL')}${f.rate.toFixed(1)}%`,
          `נכשל${f.failed}${(100 - f.rate).toFixed(1)}%`,
          'דולגו / ממתין15',
        ],
        `${w}: the summary carries the counts, their shares and the row for what is neither — got ${seen.keys.join(' | ')}`,
      );
      eq(seen.shares, [`${f.rate.toFixed(1)}%`, `${(100 - f.rate).toFixed(1)}%`], `${w}: and the two shares add up to the whole`);
      eq(seen.sumMarks, 3, `${w}: every summary row carries its own mark`);

      /*
       * ─── "להקטין את גובה כרטיס סיכום הביצועים ב־20%" ──────────────────
       *
       * MEASURED, BEFORE AND AFTER, on this same fixture (11.12.2026):
       *
       *            360px   390px   430px   1280px
       *   before     218     218     218      234     ← 128/150px ring, 4 rows
       *   after      172     159     159      181     ← 102/124px ring, 3 rows
       *   off      21.1%   27.1%   27.1%    22.6%
       *
       * The ceilings below are those readings plus a couple of pixels, so a
       * row that grows back by a line — or a ring that returns to 128 — puts
       * the card over 20% again and fails here. The ring is pinned too,
       * because the ring is what sets the height at every width but 360.
       */
      is(seen.sumCardH <= (width >= 900 ? 187 : 175), `${w}: the summary card is at least a fifth shorter — got ${seen.sumCardH}px`);
      eq(seen.ringH, width >= 900 ? 124 : 102, `${w}: and its ring is drawn at the smaller size — got ${seen.ringH}px`);

      /*
       * ─── "להעביר את טקסט ההסבר הארוך לחלונית מידע" ────────────────────
       * Nothing of the paragraph is left on the screen, and what replaced it
       * is one line that says what it opens.
       */
      eq(seen.notes, 0, `${w}: the paragraph of small print is off the screen`);
      eq(seen.explain, 'מידע על אופן חישוב הנתונים', `${w}: and one line stands in its place — got "${seen.explain}"`);

      /*
       * ─── "למקם את סך הפרסומים היומי ישירות מעל כל עמודה בהתאם לגובה
       *      שלה" ─────────────────────────────────────────────────────────
       *
       * The figures used to stand on ONE baseline above the whole plot, so
       * the number over a day of five floated 140px above it. Each one is
       * measured against the top of ITS OWN column here: a gap of a few
       * pixels, every day, and — the part that catches a return to one
       * baseline — many different heights down the row.
       */
      const far: string[] = [];
      for (const b of seen.bars) {
        if (b.sum === '') continue;
        const gap = b.colTop - b.sumBottom;
        if (gap < 1 || gap > 24) far.push(`${b.date}: ${gap}px`);
      }
      eq(far, [], `${w}: every daily total rides its own column — ${far.slice(0, 3).join(' | ')}`);
      is(
        new Set(seen.bars.filter((b) => b.sum !== '').map((b) => b.sumBottom)).size >= 8,
        `${w}: and they stand at the height of the column under them, not on one line`,
      );

      /*
       * ─── "את הנכשל האדום לשים למטה בגרף ירוק מעליו" ───────────────────
       *
       * The red stands ON the zero line and the green stands ON the red, with
       * no gap between them — one column whose whole height is the day's
       * attempts, which is what "מהווה חלק מהעמודה המצטברת" asked for and
       * what the figures above the columns are summed against. Measured as
       * boxes, so a swap of the two is caught whichever way it goes: a red
       * cap on top fails the first check, and a red drawn as a bar of its own
       * fails the second.
       */
      const stackErr: string[] = [];
      for (const b of seen.bars) {
        if (b.good === 0 && b.bad === 0) continue;
        if (b.bad > 0 && Math.abs(b.badBottom - b.stackBottom) > 1) stackErr.push(`${b.date}: red off the axis by ${b.badBottom - b.stackBottom}`);
        if (b.good > 0 && b.bad > 0 && Math.abs(b.goodBottom - b.badTop) > 1) stackErr.push(`${b.date}: green not on the red (${b.goodBottom} vs ${b.badTop})`);
        if (b.bad === 0 && b.good > 0 && Math.abs(b.goodBottom - b.stackBottom) > 1) stackErr.push(`${b.date}: green off the axis by ${b.goodBottom - b.stackBottom}`);
      }
      eq(stackErr, [], `${w}: the red is on the zero line with the green above it — ${stackErr.slice(0, 3).join(' | ')}`);

      /*
       * ─── "להציג מספר הצלחות בתוך העמודה הירוקה ומספר כישלונות בתוך
       *      החלק האדום. כאשר החלק האדום קטן מדי, להציג את המספר בסמוך
       *      אליו." ──────────────────────────────────────────────────────
       *
       * Inside while it fits — 20px of green, 14px of red — and beside the
       * red when it does not. The fixture's 20th is the case that matters: one
       * failure against fifty, 3px of red, which cannot hold a figure at any
       * type size. Not one failure may go unprinted.
       */
      const figErr: string[] = [];
      for (let i = 0; i < f.days.length; i += 1) {
        const d = f.days[i];
        const b = seen.bars[i];
        const want = (n: number) => (n === 0 ? 0 : Math.max(3, Math.round((n / top) * 150)));
        const wantGood = want(d.published) >= 20 ? String(d.published) : '';
        if (b.inGood !== wantGood) figErr.push(`${d.date}: green says "${b.inGood}" and should say "${wantGood}"`);
        /* A COLUMN OF ONE COLOUR SAYS IT ONCE. On a day that only failed the
           total above the column is already the failure count, so the red
           carries no figure of its own — the 18th, in this fixture. */
        if (d.published === 0 || d.failed === 0) {
          if (b.inBad !== '' || b.outBad !== '') figErr.push(`${d.date}: a column of one colour printed its figure twice`);
        } else if (want(d.failed) >= 14) {
          if (b.inBad !== String(d.failed)) figErr.push(`${d.date}: red says "${b.inBad}" and should say "${d.failed}"`);
          if (b.outBad !== '') figErr.push(`${d.date}: the red holds its own figure and still printed one outside`);
        } else {
          if (b.outBad !== String(d.failed)) figErr.push(`${d.date}: ${d.failed} failures and nothing beside the red — got "${b.outBad}"`);
          if (b.inBad !== '') figErr.push(`${d.date}: a figure inside ${want(d.failed)}px of red`);
        }
      }
      eq(figErr, [], `${w}: each figure is inside its own colour, or beside the red when the red is too thin — ${figErr.slice(0, 3).join(' | ')}`);

      /* ─── "ימים עתידיים יוצגו ללא נתוני ביצועים" ───────────────────────
       * The fixture's today is the 21st, so ten days of the month are still
       * to come. They draw no bar and print no total — and they are still
       * columns, because a month with its last ten days missing reads as a
       * month that ended. */
      eq(seen.ahead.length, 10, `${w}: the days after today are drawn and marked`);
      eq(
        seen.ahead.filter((a) => a.good === 0 && a.bad === 0 && a.sum === '').length,
        seen.ahead.length,
        `${w}: and none of them claims a result`,
      );

      /* THE DAY THAT IS THE WHOLE POINT OF THE FLOOR: the 20th is one
         failure against fifty successes — 2.9px of 150, which rounds to
         nothing without it. */
      const thin = seen.bars[19];
      is(thin.bad >= 3, `${w}: a single failure is still visible — got ${thin.bad}px`);
      /* The 18th published nothing and failed five times: a column that is
         red from end to end, and the one case where the rounded top belongs
         to the red. */
      is(seen.bars[17].good === 0 && seen.bars[17].bad > 0, `${w}: a day that only failed is drawn, and in red`);

      /*
       * THE COLOURS ARE THE BRIEF'S OWN, THROUGH TOKENS — AND THERE ARE TWO
       * BRIEFS NOW, so there are two pairs and both are asserted.
       *
       *   light  "ירוק הצלחה: #16A34A · אדום כישלון: #EF4444"
       *   dark   "ירוק פעיל: #28E98C · אדום כשלים: #F05252"
       *
       * Four values the owner typed himself, so all four are typed here
       * rather than read back out of the stylesheet — a guard that reads its
       * own expectation proves only that somebody typed the same thing
       * twice. Asserted as the RENDERED rgb, so a rule that writes a hex of
       * its own, or drifts to the darker text greens, still fails. The
       * tokens live in the two .social-theme blocks; nothing under .anxp-*
       * writes a colour literal.
       */
      const chart = await chartIn('dark');
      const chartLight = await chartIn('light');
      eq(chart.goodFill, 'rgb(40, 233, 140)', `${w}: dark mode — the green bar is --color-chart-good (#28E98C)`);
      eq(chart.badFill, 'rgb(240, 82, 82)', `${w}: dark mode — the red bar is --color-chart-bad (#F05252)`);
      eq(chartLight.goodFill, 'rgb(22, 163, 74)', `${w}: light mode — the green bar is --color-chart-good (#16A34A)`);
      eq(chartLight.badFill, 'rgb(239, 68, 68)', `${w}: light mode — the red bar is --color-chart-bad (#EF4444)`);
      for (const [mode, c] of [['dark', chart], ['light', chartLight]] as const) {
        eq(c.ringGood, c.goodFill, `${w}: ${mode} mode — the ring is drawn in the same green as the bars`);
        eq(c.ringBad, c.badFill, `${w}: ${mode} mode — and the same red`);
      }
      /* Back to the default before anything else in this width is read: the
         helper leaves the document in whichever mode it looked at last. */
      await chartIn('dark');

      eq(seen.firstDay, '01', `${w}: the first column is the first of the month`);
      eq(seen.scrollAt, 0, `${w}: and the chart opens on it rather than on the 31st`);
      if (width <= 430) {
        eq(seen.chartScrolls, true, `${w}: a month does not fit a phone, so the chart itself scrolls`);
      }

      const shot = path.join(dir, `stats-${width}.png`);
      await page.screenshot({ path: shot, fullPage: true });
      shots.push(shot);
      await page.close();
    }

    /* ─── THE DAY'S OWN SHEET ────────────────────────────────────────────
     *
     * "בלחיצה על יום מסוים תיפתח חלונית המציגה תאריך, הצלחות, כישלונות
     *  ואחוז הצלחה." Driven on the 21st, which is the day the reference
     *  itself opens.
     */
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
      const crashes: string[] = [];
      page.on('pageerror', (e) => crashes.push(String(e)));
      await page.goto(`file://${path.join(dir, 'index.html')}`);
      await page.waitForSelector('.anxp-col');
      eq(await page.locator('.anxp-rows').count(), 0, 'nothing is open before a day is pressed');
      await page.locator('.anxp-col').nth(20).click();
      await page.waitForSelector('.anxp-rows');
      const rows = await page.locator('.anxp-rows li').allInnerTexts();
      eq(
        rows.map((r) => r.replace(/\s+/g, ' ').trim()),
        ['פורסם בהצלחה 48', 'נכשל 2', 'אחוז הצלחה 96.0%'],
        `the day's sheet carries that day's own four facts — got ${rows.join(' | ')}`,
      );
      const title = await page.locator('[role="dialog"] h2, [role="dialog"] h3').first().innerText();
      /* THE PRODUCT'S OWN DATE FORMAT, 21.12.2026 — the same one the campaign
         screen prints. A day written "21 בדצמבר" needs a letter glued to a
         month name, which no dictionary can answer in Russian. */
      is(/21\.12\.2026/.test(title), `and the date is in its title — got "${title}"`);
      eq(crashes, [], 'the sheet threw');
      await page.close();
    }

    /* ─── THE EXPLANATION, BEHIND ITS MARK ───────────────────────────────
     *
     * "להעביר את טקסט ההסבר הארוך לחלונית מידע הנפתחת בלחיצה על אייקון
     *  מידע." Text moved off a screen has to still be reachable, from BOTH
     *  marks that promise it: the line under the cards and the ⓘ on the
     *  summary row the explanation is mostly about.
     */
    for (const opener of ['.anxp-explain', '.anxp-why']) {
      const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
      const crashes: string[] = [];
      page.on('pageerror', (e) => crashes.push(String(e)));
      await page.goto(`file://${path.join(dir, 'index.html')}`);
      await page.waitForSelector('.anxp-col');
      eq(await page.locator('.anxp-explainrows').count(), 0, `${opener}: nothing is open before the mark is pressed`);
      await page.locator(opener).click();
      await page.waitForSelector('.anxp-explainrows li');
      const rows = await page.locator('.anxp-explainrows li').allInnerTexts();
      eq(rows.length, 6, `${opener}: the panel carries the whole explanation — got ${rows.length} lines`);
      is(
        rows.some((r) => r.includes('בשעון ישראל')) && rows.some((r) => r.includes('תוצאה סופית')),
        `${opener}: including the clock it counts by and what the percentage is of`,
      );
      eq(crashes, [], `${opener}: the panel threw`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  console.log(`campaign stats OK — ${checks} assertions, a month measured at 360/390/430/1280 and a day opened`);
  console.log(`shots: ${shots.join(' ')}`);
}

void main();
