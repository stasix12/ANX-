/*
 * ─── הבוחר של פוסטי הסבב, נמדד בדפדפן אמיתי ───────────────────────────────
 *
 *   "תוסיף לי אופציה מהירה … שיהיה ניתן גם להוסיף פוסט פרסום אחר ולהחליף."
 *
 * campaign-posts.test.ts קורא את המקור; הקובץ הזה מצייר את החלונית מול גיליון
 * הסגנונות המהודר ושואל את מה שמקור לא יכול לענות עליו: האם אפשר ללחוץ על
 * הכפתורים בטלפון, האם משהו נחתך, והאם הלחיצה מפעילה את ההחלפה של הפוסט
 * שעליו לחצו — ולא של אחר.
 *
 * הוא מדלג בקול בלי build. Tailwind נפתר בזמן build, ולכן ריצה בלי
 * .next/static/chunks/*.css הייתה מודדת עמוד חסר-סגנון ועוברת כל בדיקה
 * מהסיבה הלא נכונה — המלכודת ש-campaign-card.test.ts מתאר בראשו.
 *
 *   npm run build && npx tsx worker/test/campaign-posts-view.test.ts
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, copyFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';

declare global {
  // eslint-disable-next-line no-var
  var __addedPost: string | undefined;
}

let checks = 0;
const is = (cond: unknown, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};
const eq = <T>(got: T, want: T, what: string) => {
  checks += 1;
  assert.deepEqual(got, want, `${what} — התקבל ${JSON.stringify(got)}`);
};


/*
 * ─── למדוד אחרי שהחלונית נחתה, לא בזמן שהיא עולה ────────────────────────
 *
 * Sheet נכנסת בהנפשה של החלקה כלפי מעלה, ו-getBoundingClientRect בזמן
 * transform מחזיר את התיבה המונפשת — כלומר פקד שבאמת 44px נמדד קטן יותר
 * באמצע הדרך. כל עוד החלונית הייתה קצרה זה כמעט אף פעם לא נתפס; עם רצועת
 * הספרייה בתוכה המרחק גדל והבדיקה התחילה ליפול ברוחב אקראי בכל ריצה.
 *
 * אז: ממתינים עד ששתי מסגרות רצופות מחזירות את אותו ראש חלונית, ועד שכל
 * תמונה ברצועה נטענה — שתי עובדות על העמוד, לא השהיה בשניות.
 */
async function settled(page: import('playwright-core').Page): Promise<void> {
  await page.waitForFunction(
    () =>
      new Promise<boolean>((resolve) => {
        const d = document.querySelector('[role="dialog"]') as HTMLElement | null;
        if (!d) return resolve(false);
        const before = d.getBoundingClientRect().top;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            const after = d.getBoundingClientRect().top;
            const imgs = Array.prototype.slice.call(d.querySelectorAll('img')) as HTMLImageElement[];
            resolve(Math.abs(after - before) < 0.5 && imgs.every((i) => i.complete));
          }),
        );
      }),
    undefined,
    { timeout: 10_000 },
  );
}

async function main() {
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
    console.log('campaign posts view SKIPPED — no built CSS (run `npm run build` first)');
    return;
  }

  const dir = mkdtempSync(path.join(tmpdir(), 'postsheet-'));
  copyFileSync(best.file, path.join(dir, 'app.css'));
  await build({
    entryPoints: [path.resolve('worker/test/mount-posts-sheet.tsx')],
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
    /* שלושת הרוחבים שהמוצר באמת בשימוש בהם, ועוד אחד של מחשב — אותה רשימה
       שהאריח והכרטיס נמדדים בה. */
    for (const width of [360, 390, 430, 1280]) {
      for (const lang of ['he', 'ru'] as const) {
        const w = `${width}px/${lang}`;
        const page = await browser.newPage({ viewport: { width, height: 1000 }, deviceScaleFactor: 1 });
        const crashes: string[] = [];
        page.on('pageerror', (e) => crashes.push(String(e)));
        await page.goto(`file://${path.join(dir, 'index.html')}?${lang === 'ru' ? 'lang=ru' : ''}`);
        await page.waitForSelector('[role="dialog"]');
        await settled(page);

        const seen = await page.evaluate(() => {
          const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
          const box = dialog.getBoundingClientRect();
          const controls = Array.prototype.slice.call(dialog.querySelectorAll('a, button')) as HTMLElement[];
          /* NAMED, NOT COUNTED. "got 1" sends whoever reads it hunting; the
             element, its box and its words turn a red line into the answer.
             This one was flaky at a random width every run and a count could
             not say why. */
          const small: string[] = [];
          let escaped = 0;
          for (const e of controls) {
            const b = e.getBoundingClientRect();
            if (b.width === 0) continue;
            if (b.height < 40 || b.width < 40) {
              small.push(`${e.tagName}.${(e.className || '').slice(0, 40)} ${Math.round(b.width)}x${Math.round(b.height)} "${(e.textContent || '').trim().slice(0, 24)}"`);
            }
            if (b.left < box.left - 1 || b.right > box.right + 1) escaped += 1;
          }
          /* NAMED, NOT COUNTED — the same correction the 40px floor got.
             "got 1" sends whoever reads it hunting; the node and its words
             are the answer. */
          const clipped: string[] = [];
          for (const e of Array.prototype.slice.call(dialog.querySelectorAll('a, button, span, p')) as HTMLElement[]) {
            /* רק צמתים עם טקסט משלהם; `truncate` על שם של פוסט הוא מכוון
               ונמדד למטה בנפרד. */
            if (e.classList.contains('truncate')) continue;
            if (e.scrollWidth > e.clientWidth + 1) {
              clipped.push(`${e.tagName}.${(e.className || '').slice(0, 44)} ${e.clientWidth}<${e.scrollWidth} "${(e.textContent || '').trim().slice(0, 24)}"`);
            }
          }
          return {
            rows: dialog.querySelectorAll('[data-posts] li').length,
            controls: controls.length,
            small,
            escaped,
            clipped,
            over: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          };
        });

        eq(seen.rows, 4, `${w}: כל ארבעת פוסטי הסבב מצוירים`);
        eq(seen.small, [], `${w}: פקד מתחת לרצפת ה-40px`);
        eq(seen.escaped, 0, `${w}: פקד יצא מגבולות החלונית`);
        eq(seen.clipped, [], `${w}: כיתוב נחתך`);
        eq(seen.over, false, `${w}: החלונית הרחיבה את העמוד`);
        is(seen.controls >= 9, `${w}: המדידה מצאה את הפקדים (${seen.controls})`);
        eq(crashes, [], `${w}: החלונית זרקה`);

        const shot = path.join(dir, `sheet-${width}-${lang}.png`);
        await page.screenshot({ path: shot, fullPage: true });
        shots.push(shot);
        await page.close();
      }
    }

    /* ── והלחיצה: מפעילה את ההחלפה של הפוסט שעליו לחצו ─────────────────── */
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 1000 } });
      const crashes: string[] = [];
      page.on('pageerror', (e) => crashes.push(String(e)));
      await page.goto(`file://${path.join(dir, 'index.html')}`);
      await page.waitForSelector('[role="dialog"]');
      await settled(page);

      /*
       * ─── מתג לכל פוסט, ורק אחד דלוק ───────────────────────────────────
       *
       *   "שיהיה אופציה להפעיל רק פרסומת אחת ולהסיר את כל האופציות
       *    (לכבות להדליק)"
       *
       * מתג ולא כפתור "פרסם את זה": הכפתור הופיע רק כשמשהו כבר המתין בתור,
       * ולכן בסבב שבין סבביו — עם שני פוסטים ברשימה — לא הייתה שום דרך
       * לומר מי מהם יוצא. מתג מתאר מצב, ולכן הוא תמיד שם.
       */
      const switches = page.locator('[data-posts] [role="switch"]');
      eq(await switches.count(), 4, 'לכל פוסט בסבב יש מתג');
      eq(await page.getByRole('button', { name: 'פרסם את זה' }).count(), 0, 'והכפתור הישן, שהופיע רק כשהיה תור, הוסר');
      eq(await page.locator('[data-posts] a[aria-label^="עריכת הפוסט"]').count(), 4, 'ובכל פוסט אפשר להיכנס ולערוך — עיפרון, כי המילה "Изменить" לקחה 135px משורה של 360');
      eq(
        await switches.evaluateAll((els) => els.filter((e) => e.getAttribute('aria-checked') === 'true').length),
        1,
        'ובדיוק אחד דלוק — זה מה ש"רק פרסומת אחת" אומר',
      );
      eq(await page.evaluate(() => globalThis.__swapped ?? null), null, 'ושום לחיצה עוד לא קרתה');

      /*
       * ─── והסדר לא זז מתחת לאצבע ───────────────────────────────────────
       *
       *   "מתג כיבוי הדלקה לא עובד."
       *
       * הרשימה מגיעה ממוינת לפי updated_at, ולטבלה יש טריגר שמעדכן אותו בכל
       * כתיבת סטטוס — כלומר כל לחיצה על מתג סידרה את הרשימה מחדש והפוסט
       * שנלחץ קפץ לראש. הפיקסצ׳ר נותן created_at בסדר הפוך ל-updated_at
       * בדיוק בשביל זה: אם החלונית תמיין לפי העמודה שזזה, השמות כאן ייצאו
       * בסדר ההפוך והטענה תיפול.
       */
      eq(
        /* keep() עוטף שם של בעלים בתווי בידוד דו-כיווניים (U+2066..U+2069),
           שאינם נראים ואינם חלק מהשם. מנוקים כאן, כי הטענה היא על הסדר. */
        await page
          .locator('[data-posts] li span.truncate')
          .allTextContents()
          .then((x) => x.map((v) => v.replace(/[\u2066-\u2069\u200e\u200f]/g, '').trim())),
        ['ניקוי ספות — מודעה ראשית', 'ניקוי ספות — גרסה קצרה', 'פוסט 3', 'מבצע סוף שנה'],
        'הפוסטים מצוירים בסדר שבו נוספו לסבב, ולא בסדר שכל לחיצה משנה',
      );

      /* הדלקה של אחד שכבוי. */
      await switches.nth(2).click();
      await page.waitForFunction(() => Boolean(globalThis.__swapped));
      eq(await page.evaluate(() => globalThis.__swapped), 'p3:on', 'לחיצה על מתג כבוי מבקשת להדליק בדיוק את הפוסט הזה');

      /* וכיבוי של הדלוק — אותו מתג, הכיוון ההפוך. */
      await page.evaluate(() => {
        globalThis.__swapped = undefined;
      });
      await switches.nth(0).click();
      await page.waitForFunction(() => Boolean(globalThis.__swapped));
      eq(await page.evaluate(() => globalThis.__swapped), 'p1:off', 'ולחיצה על מתג דלוק מבקשת לכבות אותו, ולא להדליק אותו שוב');

      /*
       * ─── והוספה היא בחירה מהספרייה, לא מסך ריק ───────────────────────
       *
       *   "בפוסט פרסום חדש, שיהיה ניתן לבחור רק פוסט מהספרייה הקיימת"
       */
      eq(await page.getByRole('link', { name: 'פוסט פרסום חדש לסבב' }).count(), 0, 'אין יותר דרך מכאן אל עורך הפוסט הריק');
      is((await page.locator('[role="dialog"]').textContent())?.includes('הוסיפו פוסט מהספרייה'), 'ובמקומה הספרייה');
      is(
        (await page.locator('[role="dialog"]').textContent())?.includes('ההגדרות של הסבב נשארות כפי שהן'),
        'והחלונית אומרת במילים שההגדרות של הסבב לא נוגעות',
      );
      eq(await page.evaluate(() => globalThis.__addedPost ?? null), null, 'ושום הוספה עוד לא קרתה');
      /* שלושת כפתורי הספרייה הם האחרונים בחלונית — תמונה, סרטון ופוסט בלי
         מדיה, שלושת המצבים ש-LibraryStrip מצייר. */
      /*
       * ─── כל הפוסטים, ובלי דרך החוצה ──────────────────────────────────
       *
       *   "שכאן יופיעו על כל הפוסטים שיש ומתוכם אני בוחר"
       *   "תמחק את הכפתור כל הספריה"
       */
      const lib = page.locator('[data-library] button');
      eq(await lib.count(), 10, 'כל פוסטי הספרייה מצוירים, ולא שנים-עשר הראשונים');
      eq(await page.getByRole('link', { name: 'כל הספרייה' }).count(), 0, 'והקישור החוצה הוסר — אין לאן לצאת כשהכול כאן');
      await lib.nth(1).click();
      await page.waitForFunction(() => Boolean(globalThis.__addedPost));
      eq(await page.evaluate(() => globalThis.__addedPost), 'L2', 'ולחיצה מוסיפה בדיוק את הפוסט שנלחץ');
      eq(crashes, [], 'הלחיצה זרקה');
      await page.close();
    }

    /* ── וספרייה ריקה נאמרת במילים ─────────────────────────────────────── */
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 1000 } });
      await page.goto(`file://${path.join(dir, 'index.html')}?s=empty`);
      await page.waitForSelector('[role="dialog"]');
      await settled(page);
      const text = (await page.locator('[role="dialog"]').textContent()) ?? '';
      is(text.includes('הספרייה עדיין ריקה'), 'חשבון בלי שום פוסט מקבל משפט, לא רצועה ריקה');
      eq(await page.getByRole('link', { name: 'כל הספרייה' }).count(), 0, 'וגם כאן אין קישור החוצה — המשפט אומר לאן ללכת');
      await page.close();
    }

    /* ── ושני פוסטים חיים באותו סבב נאמרים, לא מוסתרים ────────────────── */
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 1000 } });
      await page.goto(`file://${path.join(dir, 'index.html')}?s=many`);
      await page.waitForSelector('[role="dialog"]');
      await settled(page);
      is(
        (await page.locator('[role="dialog"]').textContent())?.includes('יותר מפוסט אחד'),
        'כששני פוסטים ממתינים בתור, החלונית אומרת שאותה קבוצה עלולה לקבל שניים',
      );
      await page.close();
    }

    /* ── וכשהכול כבוי, זה נאמר ─────────────────────────────────────────── */
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 1000 } });
      await page.goto(`file://${path.join(dir, 'index.html')}?s=off`);
      await page.waitForSelector('[role="dialog"]');
      await settled(page);
      const sw = page.locator('[data-posts] [role="switch"]');
      eq(
        await sw.evaluateAll((els) => els.filter((e) => e.getAttribute('aria-checked') === 'true').length),
        0,
        'שום מתג לא דלוק',
      );
      is(
        ((await page.locator('[role="dialog"]').textContent()) ?? '').includes('כל הפוסטים כבויים'),
        'והחלונית אומרת שהסבב לא מפרסם כלום — מצב חוקי שהוא לא יכול לצאת ממנו בעצמו',
      );
      await page.close();
    }

    /* ── ימי פעילות ושיוך ימים לפוסטים ─────────────────────────────────── */
    {
      /*
       * ─── 11.12.2026 · "הוא לא נותן לי לבחור כמה ברצף ולסמן ימים" ──────
       *
       * THE CAMPAIGN HE REPORTED IT ON PUBLISHES EVERY DAY, which this
       * product stores as `schedule_enabled = false` with the days beside the
       * flag left inert — usually the v24 default of Sunday-to-Thursday. The
       * strip read those stored days raw, so Friday and Saturday were drawn
       * disabled on a round that in fact runs all week, and a campaign whose
       * stored list was empty had every single chip refused.
       *
       * shownSchedule() is the product's own answer and the hours sheet has
       * used it since the same bug was found there. This is that case, drawn
       * and pressed.
       */
      const page = await browser.newPage({ viewport: { width: 390, height: 1100 } });
      await page.goto(`file://${path.join(dir, 'index.html')}?s=always`);
      await page.waitForSelector('[data-posts]');
      await settled(page);

      const card = page.locator('[data-round-days]');
      is(((await card.textContent()) ?? '').includes('7 ימים בשבוע'), 'סבב שמפרסם בכל יום מראה שבעה ימים, לא את הימים האינרטיים שבעמודה');
      is(
        ((await card.textContent()) ?? '').includes('כל יום יכול להיות משויך רק לפוסט אחד בסבב'),
        'והחוק כתוב על הכרטיס — חוק שפוגשים רק כסירוב הוא חוק שהמסך לא לימד',
      );

      await page.locator('[data-advanced-toggle]').click();
      await settled(page);
      const strip = page.locator('[data-posts] [role="group"]').first().locator('button');
      eq(await strip.count(), 7, 'לכל פוסט שבעה ימים');
      eq(
        await strip.evaluateAll((els) => els.filter((e) => !(e as HTMLButtonElement).disabled).length),
        7,
        'וכולם ניתנים ללחיצה כשהסבב פעיל בכל יום',
      );

      /*
       * שלוש לחיצות ברצף, בלי להמתין ביניהן. קודם כל צ'יפ בחלון היה ננעל
       * בזמן כתיבה אחת — כלומר סימון ארבעה ימים היה ארבע המתנות.
       */
      await strip.nth(0).click();
      await strip.nth(1).click();
      await strip.nth(2).click();
      await settled(page);
      eq(await page.evaluate(() => globalThis.__dayPicked ?? ''), 'p1:2:on', 'שלוש לחיצות רצופות — השלישית נרשמה, כלומר אף אחת לא נבלעה');

      await page.close();
    }

    /* ── והימים שהוקצו, כפי שהרפרנס מצייר אותם ──────────────────────────── */
    {
      const page = await browser.newPage({ viewport: { width: 390, height: 1100 } });
      await page.goto(`file://${path.join(dir, 'index.html')}?s=days`);
      await page.waitForSelector('[data-posts]');
      await settled(page);
      const lines = await page.locator('[data-posts] [data-post-days]').allInnerTexts();
      eq(lines.length, 4, 'לכל פוסט שורת ימים משלו');
      eq(lines[0]?.replace(/\s+/g, ' ').trim(), 'א׳ ג׳', 'הפוסט הראשון מראה את שני הימים שלו כצ׳יפים');
      is(lines.some((l) => l.includes('לא הוקצו ימים')), 'ופוסט בלי ימים אומר זאת במילים — שורה ריקה ליד לוח שנה נקראת כטעינה');
      /* "ליד יום חסום יוצג סימון מנעול קטן" */
      await page.locator('[data-advanced-toggle]').click();
      await settled(page);
      is((await page.locator('[data-posts] [data-day-lock]').count()) > 0, 'ויום שפוסט אחר מחזיק מסומן במנעול');
      await page.close();
    }
  } finally {
    await browser.close();
  }

  console.log(`campaign posts view OK — ${checks} assertions, measured at 360/390/430/1280 in Hebrew and Russian, and the swap driven`);
  console.log(`shots: ${shots.join(' ')}`);
}

void main();
