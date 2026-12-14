import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

/**
 * ONE PANEL, FOUR COLUMNS — measured, not eyeballed.
 *
 * "אני רוצה פאנל סטטיסטיקות אחד, אופקי, אלגנטי ומחולק לארבע עמודות — בדיוק
 *  כמו ברפרנס. לא ארבע כרטיסיות נפרדות. לא עיגולים. לא עיצוב חדש."
 *
 * The row this replaces was four separate cards, each with its own border,
 * its own shadow and a gap between them. The difference between that and one
 * panel is not a matter of taste that a screenshot settles — it is four
 * measurable facts, and this file asserts all four:
 *
 *   1  ONE box with a border, not four. The columns carry no border and no
 *      background of their own, which is what "not four cards" means in CSS.
 *   2  The columns TOUCH. A gap between them is the old row wearing a frame.
 *   3  Three hairlines between them, inset from the panel's own edges — the
 *      way the drawing has them, and not reachable with a border.
 *   4  Four equal widths, at every width the product is used at.
 *
 * AND THE THINGS A REDESIGN QUIETLY BREAKS, which is most of why this file
 * exists: the figures' colours (a 0 must never be red), the order right to
 * left, every link the four cards carried, the reset that belongs to the
 * queue — a <button> that must never end up inside the <a> around it — and
 * the height, which is the one number he gave a target for.
 *
 *   npx tsx worker/test/stat-strip.test.ts
 */

let checks = 0;
const eq = (a: unknown, b: unknown, msg: string) => {
  checks += 1;
  assert.deepEqual(a, b, msg);
};
const is = (c: unknown, msg: string) => {
  checks += 1;
  assert.ok(c, msg);
};

/** The app's own tokens, as a browser prints them. */
/*
 * ─── 12.12.2026 · הצבעים נקראים מהטוקנים, לא מועתקים לכאן ──────
 *
 * These were four rgb() literals with the token name in a comment beside
 * them — a copy that is correct until the day the theme is repainted, and
 * then silently describes a colour the product no longer uses. The owner's
 * dark reference was that day. The claim the file makes is about WHICH TOKEN
 * each figure wears, never about a particular hex, so it reads the tokens.
 */
function socialToken(name: string): string {
  const css = readFileSync('src/app/globals.css', 'utf8');
  const open = css.indexOf('.social-theme {');
  const block = css.slice(open, open + css.slice(open).indexOf('\n}'));
  const m = new RegExp(`--color-${name}:\\s*#([0-9a-f]{6})`, 'i').exec(block);
  if (!m) throw new Error(`token --color-${name} not found in .social-theme`);
  const n = parseInt(m[1], 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
}
const GREEN = socialToken('success-400');
const BRAND = socialToken('brand-400');
const RED = socialToken('error-400');
const INK = socialToken('mist-100');

function builtCss(): string | null {
  try {
    let best: { file: string; size: number } | null = null;
    for (const name of readdirSync(path.resolve('.next/static/chunks'))) {
      if (!name.endsWith('.css')) continue;
      const file = path.resolve('.next/static/chunks', name);
      const size = statSync(file).size;
      if (!best || size > best.size) best = { file, size };
    }
    return best?.file ?? null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const css = builtCss();
  if (!css) {
    console.log('stat strip SKIPPED — no built CSS (run `npm run build` first)');
    return;
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'strip-'));
  copyFileSync(css, path.join(dir, 'app.css'));
  /* Rendered in a child process: this file is a plain node test and the
     component is a React tree that needs the app's own tsconfig paths. */
  writeFileSync(path.join(dir, 'index.html'), execFileSync('npx', ['tsx', 'worker/test/render-stats.tsx'], { encoding: 'utf8', maxBuffer: 8 << 20 }));

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM ?? '/opt/pw-browsers/chromium' });
  try {
    /* 320 is the narrowest phone still in use, 390 is the iPhone he carries,
       430 the widest phone, and 768/1280 the two desktop widths — four
       columns that survive 320 survive everything above it, but the figures
       grow with the viewport and only a wide read catches that. */
    for (const width of [320, 360, 390, 430, 768, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.goto(`file://${path.join(dir, 'index.html')}`);
      await page.waitForTimeout(180);
      const seen = await page.evaluate(() => {
        /* NO NAMED FUNCTION EXPRESSIONS IN HERE. tsx compiles this file with
           esbuild's keepNames, which wraps `const f = () => {}` in a __name()
           call that does not exist in the page — the evaluate then dies with
           "__name is not defined" and nothing is measured. Everything below is
           inline for that reason, and the anonymous arrows inside .map are
           untouched by it. */
        const out: Record<string, {
          height: number; width: number; border: string; borderColour: string; background: string; radius: string; shadow: string;
          cols: {
            left: number; right: number; width: number; border: string; background: string; radius: string; figure: string;
            colour: string; label: string; labelLines: number; link: number; href: string; cut: boolean;
            rule: { w: string; h: number; bg: string }; buttons: number; buttonsInsideLink: number;
          }[];
        }> = {};
        for (const box of document.querySelectorAll<HTMLElement>('[data-strip-case]')) {
          const panel = box.firstElementChild as HTMLElement;
          const pr = panel.getBoundingClientRect();
          const ps = getComputedStyle(panel);
          const cols = [...panel.querySelectorAll('li')].map((li) => {
            const b = li.getBoundingClientRect();
            const cs = getComputedStyle(li);
            const num = li.querySelector('b') as HTMLElement;
            const lab = num.nextElementSibling as HTMLElement;
            const link = li.querySelector('a') as HTMLAnchorElement;
            const rule = getComputedStyle(li, '::before');
            return {
              left: Math.round(b.left),
              right: Math.round(b.right),
              width: Math.round(b.width),
              /* A column of its own would have these. It must not. */
              border: cs.borderTopWidth + ' ' + cs.borderInlineEndWidth,
              background: cs.backgroundColor,
              radius: cs.borderTopLeftRadius,
              figure: num.textContent ?? '',
              colour: getComputedStyle(num).color,
              label: lab.textContent ?? '',
              /* One line, or the panel grows and the labels read ragged. */
              labelLines: Math.round(lab.getBoundingClientRect().height / parseFloat(getComputedStyle(lab).lineHeight)),
              link: Math.round(link.getBoundingClientRect().height),
              href: link.getAttribute('href') ?? '',
              /* Nothing may be clipped: a figure cut in half is a wrong
                 number, and a label cut in half is a wrong name. */
              cut: [...li.querySelectorAll('b,span,a')].some((el) => el.scrollWidth > el.clientWidth + 1),
              /* The hairline between this column and the one before it. */
              rule: { w: rule.width, h: Math.round(parseFloat(rule.height) || 0), bg: rule.backgroundColor },
              /* The reset is a sibling of the link, never inside it. */
              buttons: li.querySelectorAll('button').length,
              buttonsInsideLink: li.querySelectorAll('a button').length,
            };
          });
          out[box.dataset.stripCase ?? '?'] = {
            height: Math.round(pr.height),
            width: Math.round(pr.width),
            border: ps.borderTopWidth,
            borderColour: ps.borderTopColor,
            background: ps.backgroundColor,
            radius: ps.borderTopLeftRadius,
            shadow: ps.boxShadow,
            cols,
          };
        }
        return { overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, cases: out };
      });

      is(!seen.overflow, `${width}px: the panel must not push the page sideways`);

      for (const [id, c] of Object.entries(seen.cases)) {
        const at = `${width}px/${id}`;
        /* ── 1. ONE PANEL ─────────────────────────────────────────────── */
        is(parseFloat(c.border) > 0 && parseFloat(c.border) <= 1.5, `${at}: the panel carries one thin border (${c.border})`);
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
        eq(c.background, asRgb(cardToken ?? '#000000'), `${at}: on the app's own card ground (${cardToken})`);
        is(parseFloat(c.radius) >= 12, `${at}: with the product's card radius (${c.radius})`);
        for (const col of c.cols) {
          eq(col.border, '0px 0px', `${at}: a column has NO border of its own — that is what "not four cards" means`);
          eq(col.background, 'rgba(0, 0, 0, 0)', `${at}: and no background of its own`);
          eq(col.radius, '0px', `${at}: and no corners of its own`);
        }

        /* ── 2. FOUR EQUAL COLUMNS THAT TOUCH ─────────────────────────── */
        eq(c.cols.length, 4, `${at}: four columns`);
        const w = c.cols.map((x) => x.width);
        is(Math.max(...w) - Math.min(...w) <= 1, `${at}: of equal width (${w.join(' / ')})`);
        for (let i = 1; i < c.cols.length; i += 1) {
          /* RTL: the DOM's first column is the rightmost, so each next one
             ends exactly where the previous one begins. */
          eq(c.cols[i].right, c.cols[i - 1].left, `${at}: column ${i + 1} touches column ${i} — no gap between them`);
        }

        /* ── 3. THREE INSET HAIRLINES ─────────────────────────────────── */
        const rules = c.cols.slice(1).map((x) => x.rule);
        eq(rules.length, 3, `${at}: three dividers`);
        for (const r of rules) {
          eq(r.w, '1px', `${at}: a divider is a hairline`);
          is(r.h > 0 && r.h <= c.height - 8, `${at}: and is inset from the panel's edges (${r.h} in ${c.height})`);
          is(r.bg !== 'rgba(0, 0, 0, 0)', `${at}: and is actually painted (${r.bg})`);
        }

        /* ── 4. THE ORDER, RIGHT TO LEFT ──────────────────────────────── */
        eq(
          c.cols.map((x) => x.label),
          ['פורסמו היום', 'ממתינים היום', 'נכשלו היום', 'תגובות היום'],
          `${at}: published, waiting, failed, comments — right to left, as the reference draws them`,
        );
        is(c.cols[0].left > c.cols[3].left, `${at}: and "פורסמו היום" really is the rightmost column`);

        /* ── 5. NOTHING IS CUT, AND NO LABEL WRAPS ────────────────────── */
        for (const col of c.cols) {
          is(!col.cut, `${at}: "${col.label}" is not clipped`);
          eq(col.labelLines, 1, `${at}: "${col.label}" stays on one line`);
          is(col.link >= 40, `${at}: "${col.label}" is a 40px tap target (${col.link})`);
        }

        /* ── 6. EVERY LINK THE FOUR CARDS CARRIED ─────────────────────── */
        eq(
          c.cols.map((x) => x.href),
          [
            '/social/history?status=published&range=1',
            '/social/history?status=scheduled',
            '/social/history?status=failed&range=1',
            '/social/history?status=published&range=1',
          ],
          `${at}: each column still opens the list it was always about`,
        );
        eq(
          c.cols.reduce((n, x) => n + x.buttonsInsideLink, 0),
          0,
          `${at}: no button inside an anchor — a browser resolves that by doing both, which cancels the queue AND navigates away from the confirmation`,
        );
      }

      /* ── 7. THE COLOURS, AND A ZERO IS NEVER RED ───────────────────── */
      {
        const r = seen.cases.reference.cols.map((x) => x.colour);
        eq(r, [GREEN, BRAND, RED, INK], `${width}px: green published, brand waiting, red failed, ink navy comments`);
        const q = seen.cases.quiet.cols.map((x) => x.colour);
        eq(q, [INK, INK, INK, INK], `${width}px: EVERY figure goes ink navy at 0 — a red zero is noise, not a warning`);
        eq(seen.cases.reference.cols[0].figure, '124', `${width}px: and the figures are the ones they were handed`);
        eq(seen.cases.wide.cols[1].figure, '2655', `${width}px: four digits included`);
      }

      /* ── 8. THE HEIGHT HE ASKED FOR ───────────────────────────────── */
      {
        /*
         * "להקטין את גובה הפאנל בכ־20% ביחס לרפרנס." The four cards this
         * replaces were 93px on a phone and 101px from sm (the skeleton that
         * stood in for them measured exactly that), and the reference drawing
         * scales to ~92px at 390. The ceiling below is the promise: the panel
         * is shorter than what it replaced at every width, and on a day with
         * nothing to act on it is far shorter.
         */
        const ref = seen.cases.reference.height;
        const quiet = seen.cases.quiet.height;
        /*
         * ─── 14.12.2026 · 90 → 91, AND WHY THAT IS NOT THE CEILING SLIPPING ─
         *
         * The published column's second line used to read "812 מתחילת השבוע"
         * and now leads with the cumulative total — "10,861 מתחילת השימוש",
         * the figure he asked for after reporting "אין את המונה". Four more
         * characters, and at 430px alone they wrap where the old line did
         * not: measured 79 / 82 / 86 / 91 / 84 at 320 / 360 / 390 / 430 / 768,
         * i.e. one extra line of 9.89px text on the widest phone and no
         * change at all on any other width.
         *
         * THE PROMISE THIS ASSERTION MAKES IS UNCHANGED: the panel is shorter
         * than the 93px the four cards it replaced took, at every width. 91
         * still is. The number below is the measurement, not a target, and it
         * is raised by exactly the one pixel the measurement moved — a reset
         * to "whatever it is today" would be the ceiling slipping.
         */
        is(ref <= 91, `${width}px: the panel is ${ref}px with a chip and a reset on it — under the 93px the four cards took`);
        is(quiet <= 72, `${width}px: and ${quiet}px on a day with nothing to act on`);
        is(quiet < ref, `${width}px: the secondary row is only there when it carries something`);
      }

      await page.close();
    }

    /* ── 9. AND THE SCREEN FEEDS IT REAL READS ───────────────────────── */
    /*
     * "יש לחבר את ארבעת המדדים למקורות הנתונים הקיימים. אין להכניס מספרים
     *  קבועים לקוד."
     */
    {
      const page = readFileSync('src/app/social/page.tsx', 'utf8');
      const code = page.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      is(/<StatStrip/.test(code), 'the dashboard renders the one panel');
      is(!/<StatCard/.test(code), 'and no longer four separate cards');
      for (const [what, needle] of [
        ['published today', 'value: data.today'],
        ['waiting today', 'value: data.waitingToday'],
        ['failed today', 'value: data.failedToday'],
        ['comments today', 'value: data.commentsToday.done'],
      ] as const) {
        is(code.includes(needle), `${what} comes from the dashboard's own read (${needle})`);
      }
      /*
       * ─── 12.12.2026 · והמספר הזה הוא של היום ───────────────────
       *
       *   "למה למחוק 304 שיש רק 97 בתור?"
       *   "שאפס הכל יהיה רק ליום פרסום הנוכחי."
       *
       * The claim is unchanged — the reset belongs to the number beside it —
       * and it is now met the other way round. It used to carry `pending`,
       * every waiting row for every future day, under a tile that says היום;
       * it carries the tile's own figure instead, and the write is bounded to
       * match. The full clear kept its place on the panic button below.
       */
      is(/action: data\.waitingToday/.test(code), 'and the queue keeps the reset that belongs to its number');
      /* אותו אישור ואותה כתיבה כמו קודם — ממש אותה פונקציה — ועימה
         היקף. שתי דרכים לרוקן תור, כל אחת עם המימוש שלה, הן שתי דרכים
         להיפרד בהן. */
      is(/discardQueue\(false, true\)/.test(code), 'behind the same confirmation and the same write as before, told its scope');
      is(/discardQueue\(true\)/.test(code), 'and the full clear is still there, on the panic button');
    }
  } finally {
    await browser.close();
  }
  console.log(`stat strip OK — ${checks} assertions, measured at 320/360/390/430/768/1280`);
}

void main();
