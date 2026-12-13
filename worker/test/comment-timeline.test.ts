/*
 * THE COMMENT RAIL, MEASURED IN A REAL BROWSER.
 *
 * "אני רוצה לראות טיימלין של תזמון התגובות ומה שכבר בוצע / נכשל אם קישור מהיר
 * לתגובה בעמוד".
 *
 * Three of the things this pins have been real defects on this screen before,
 * in the publications rail or the comments card:
 *
 *   - A CAPPED READ PRINTED AS A TOTAL. The dashboard once said "6 shown,
 *     ועוד 34 אחריהם" when the real remainder was 55, because the footer
 *     subtracted from an array that was itself a window. This card is fed two
 *     reads capped at 60 and 40 against an owner holding 271 comments, so the
 *     footer has to count the database.
 *   - THE SAME ROW DRAWN TWICE. Its two reads overlap by design; undeduped,
 *     the rail claims two comments under one post.
 *   - A TAP TARGET UNDER 40px. The one that caught a 20px campaign name.
 *
 * And one that is specific to this card: the queue numbering has to start at 1
 * for the next comment out. Numbered off the whole list instead of off the
 * waiting block, the first one queued would be "#6" behind five finished ones.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const CHUNKS = path.resolve('.next/static/chunks');
function builtCss(): string | null {
  let best: { file: string; size: number } | null = null;
  try {
    for (const name of readdirSync(CHUNKS)) {
      if (!name.endsWith('.css')) continue;
      const file = path.join(CHUNKS, name);
      const size = statSync(file).size;
      if (!best || size > best.size) best = { file, size };
    }
  } catch {
    return null;
  }
  return best?.file ?? null;
}

async function main(): Promise<void> {
  const css = builtCss();
  if (!css) {
    console.log('comment-timeline measurement SKIPPED — no built CSS (run `npm run build` first)');
    return;
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'comment-timeline-'));
  copyFileSync(css, path.join(dir, 'app.css'));
  const html = execFileSync('npx', ['tsx', 'worker/test/render-comment-timeline.tsx'], { encoding: 'utf8', maxBuffer: 8 << 20 });
  writeFileSync(path.join(dir, 'index.html'), html);

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM ?? '/opt/pw-browsers/chromium' });
  try {
    for (const width of [360, 390, 430, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.goto(`file://${path.join(dir, 'index.html')}`);
      await page.waitForTimeout(200);

      const seen = await page.evaluate(() => {
        const card = document.querySelector('.probe > section') as HTMLElement | null;
        /* `li[data-row]` and not every li: the list now carries the
           publications' own row chrome, and its date lines ride in the same
           <ul> as chrome-less separators. */
        const items = [...(card?.querySelectorAll('ul.anxf-queue > li[data-row]') ?? [])] as HTMLElement[];
        
        return {
          found: Boolean(card),
          rows: items.length,
          pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          /* The rail lives in a box that scrolls; the card itself must not
             grow to the height of the queue. */
          box: (() => {
            /* The list IS the scroll box now — `.anxf-queue` brings the
               21rem and the overflow with it, which is the whole point of
               drawing the same list as the publications. */
            const el = card?.querySelector('ul.anxf-queue') as HTMLElement | null;
            return el
              ? {
                  scrolls: el.scrollHeight > el.clientHeight + 1,
                  h: Math.round(el.getBoundingClientRect().height),
                  /* The same box "מה קרה היום" uses: reachable by keyboard and
                     announced as a scrollable list, not a silent overflow. */
                  focusable: el.tabIndex === 0,
                  labelled: Boolean(el.getAttribute('aria-label')),
                  maxH: getComputedStyle(el).maxHeight,
                }
              : null;
          })(),
          /* No fold: the owner asked for the scroll back — "את העיצוב והגלילה
             תשאיר ככה" — so a "הצג עוד" button reappearing is a regression. */
          folds: [...(card?.querySelectorAll('button') ?? [])].map((b) => (b.textContent ?? '').trim()).filter((t) => t.startsWith('הצג')),
          /* Rows for a publication that has not gone out yet. The rail has no
             section headings, so they are counted by the only thing that
             marks them. */
          /*
           * RE-POINTED 18.11.2026. The line used to read "תגובה אחרי הפרסום"
           * over the PUBLICATION's own clock — two different facts on one row,
           * and the owner read them as one: "למה בלוח של התור זה מראה לי שזה
           * יוצא באותו שעה של פרסום הפוסט". The words now follow the clock
           * beside them: "לא לפני" over the comment's earliest instant when
           * the round's switch is on, and "מפרסם, ואז תגובה" over the post's
           * own instant when it is off. Either one is still an 'ahead' row,
           * which is what this count is about.
           */
          aheadRows: [...(card?.querySelectorAll('ul.anxf-queue > li span') ?? [])].filter((p) => {
            const text = (p.textContent ?? '').trim();
            return text === 'לא לפני — תגובה אחרי הפוסט' || text === 'מפרסם, ואז תגובה';
          }).length,
          cardHeight: card ? Math.round(card.getBoundingClientRect().height) : 0,
          /*
           * WHERE EACH ROW POINTS. It was an <a> per row; the row is now the
           * publications' row, which carries one chevron and opens the
           * comment's own window — "להוסיף חלון קטן לראות את התגובה" — and
           * the address lives in there. The row still names it, so the
           * guarantee below is the one it always was.
           */
          links: items.map((li) => li.querySelector('button')?.getAttribute('data-post') ?? '').filter(Boolean),
          /* The queue positions, in the order they are drawn. */
          places: items
            .map((li) => (li.querySelector('span[dir="ltr"]')?.textContent ?? '').trim())
            .filter((t) => t.startsWith('#')),
          /* Text overflowing its box, excluding what is allowed to clamp. */
          clipped: [...(card?.querySelectorAll('p') ?? [])]
            .filter((e) => !/truncate|line-clamp/.test(String((e as HTMLElement).className)))
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => (e.textContent ?? '').slice(0, 30)),
          /*
           * THE TAP TARGET, WHICH IS NOT THE SAME THING AS THE PAINTED BOX.
           *
           * A control may be drawn smaller than it is tapped, and the good ones
           * are: the "לתגובה" link is 36px of chrome so it does not shout next
           * to a 13px group name, with a ::before layer extending its hit area
           * past the 40px floor. Measuring only the border box would have
           * failed that — and, worse, would have passed a control that shrank
           * its hit area to match, which is the failure this check exists for.
           *
           * So the negative insets on ::before are read and added back. A
           * control with no such layer measures exactly as before.
           */
          smallTargets: [...(card?.querySelectorAll('a,button') ?? [])]
            .map((e) => {
              const box = e.getBoundingClientRect().height;
              const pseudo = getComputedStyle(e, '::before');
              /* NO NAMED HELPER IN HERE: tsx's esbuild rewrites `const f = () =>`
                 into `__name(…)`, and a function handed to page.evaluate ships
                 as source — so the call travels into the page and the helper
                 does not. This codebase has paid for that more than once. */
              const layer = pseudo.content !== 'none';
              const top = Number.parseFloat(pseudo.getPropertyValue('top'));
              const bottom = Number.parseFloat(pseudo.getPropertyValue('bottom'));
              /* Only a real layer counts, and only where it reaches OUT. */
              const up = layer && Number.isFinite(top) && top < 0 ? -top : 0;
              const down = layer && Number.isFinite(bottom) && bottom < 0 ? -bottom : 0;
              return { h: Math.round(box), hit: Math.round(box + up + down), t: (e.textContent ?? '').slice(0, 14) };
            })
            .filter((t) => t.h > 0 && t.hit < 40),
          bar: Boolean(card?.querySelector('[role="img"]')),
          /* Every group name drawn, so the 24-hour filter can be checked by
             what it left OUT rather than only by a count. */
          names: [...(card?.querySelectorAll('ul.anxf-queue > li [dir="auto"]') ?? [])].map((p) => (p.textContent ?? '').trim()),
          text: card?.textContent ?? '',
        };
      });
      /*
       * ─── THE LITTLE WINDOW, MEASURED ─────────────────────────────────
       *
       * "להוסיף חלון קטן לראות את התגובה." It is the body of a <Sheet>, which
       * cannot be server-rendered at all, so the fixture draws the exported
       * body on its own — the real one, not a transcription of it. What it has
       * to survive is a Russian group name with nowhere to break, a price list
       * long enough to wrap, a picture and a failure sentence, all at once.
       */
      const preview = await page.evaluate(() => {
        const box = document.querySelector('.probe-preview') as HTMLElement | null;
        return {
          found: Boolean(box),
          /* The comment's own words have to be there — a window that shows
             everything about a comment except the comment is the bug. */
          text: box?.textContent ?? '',
          hasPicture: Boolean(box?.querySelector('img')),
          /* Nothing may spill sideways out of the window. */
          wide: [...(box?.querySelectorAll('*') ?? [])]
            .filter((e) => e.getBoundingClientRect().width > (box?.getBoundingClientRect().width ?? 0) + 1)
            .map((e) => (e.textContent ?? '').slice(0, 24)),
          /* Every control in it still has to be a thumb's worth. */
          small: [...(box?.querySelectorAll('a,button') ?? [])]
            .map((e) => ({ h: Math.round(e.getBoundingClientRect().height), t: (e.textContent ?? '').slice(0, 12) }))
            .filter((c) => c.h > 0 && c.h < 40),
          /* The address is the POST's, and it is the one the row named. */
          href: (box?.querySelector('a') as HTMLAnchorElement | null)?.getAttribute('href') ?? '',
        };
      });

      const stalled = await page.evaluate(() => {
        const card = document.querySelector('.probe-stalled > section') as HTMLElement | null;
        return { found: Boolean(card), text: card?.innerText ?? '' };
      });
      await page.close();

      assert.ok(seen.found, `${width}px: the fixture rendered no card`);
      assert.equal(seen.pageOverflow, false, `${width}px: the page scrolls sideways`);
      /*
       * EIGHT ROWS FROM NINE INPUTS. The fixture hands the card two rows in
       * `done` and seven in `rows`, and publication 'a' appears in both — as
       * it does on any busy day, since the two reads overlap by design. Drawn
       * twice it would be the rail claiming two comments under one post.
       */
      /*
       * THE QUEUE COMES FROM ITS OWN READ — and the fixture is the owner's
       * account in miniature: `rows` carries not one pending comment, because
       * listCommentQueue asks for every comment state oldest-publication-first
       * capped at sixty, and with 482 such rows the sixty oldest were all long
       * finished. The queue fell outside the window every time, so the rail
       * showed nothing waiting while the bar above it counted 75 in the queue.
       *
       * "לא מראה", and it was right. If the component goes back to deriving
       * the queue from `rows`, these four vanish and this fails.
       */
      assert.ok(seen.text.includes('הבא בתור'), `${width}px: the head of the queue must be named without scrolling for it`);
      assert.equal(
        seen.places.length,
        7,
        `${width}px: all seven waiting comments must be on the rail — got ${JSON.stringify(seen.places)}. They come from their own read; derived from \`rows\` there are none.`,
      );
      /*
       * EVERY ROW THAT WAS READ IS DRAWN — the rail scrolls rather than
       * folding. Seven finished inside the 24-hour window, seven queued, two
       * publications still due whose round is owed a comment, and — since
       * 26.11.2026 — the one already-published post whose automatic comment
       * is still counting down its delay.
       */
      assert.equal(
        seen.rows,
        17,
        `${width}px: the rail drew ${seen.rows} rows — 7 finished today + 7 queued + 2 scheduled ahead + 1 published and arming`,
      );
      /*
       * ─── 13.12.2026 · מה שנכשל יושב בסוף ─────────────────────────────
       *
       *   "ציר הזמן של התגובות לשים בסוף הרשימה את האדום שלא הצליח."
       *
       * על המסך שלו עשרת הכשלונות של היום קרו ב-01:04 עד 01:54 — לפני כל
       * השאר — ולכן מיון כרונולוגי שם אותם בראש: הדבר הראשון בכרטיס היה קיר
       * אדום, ביום שבו 82 תגובות יצאו בסדר גמור.
       *
       * נבדק על הסדר האמיתי ב-DOM, לא על הקוד. 'הצלחה מאוחרת' היא הצלחה
       * שקרתה אחרי שני הכשלונות; במיון הישן היא הייתה מתחתיהם. הפיקסצ'ר לא
       * יכול היה להבחין בלעדיה, כי ה-done היחיד שהיה בו היה ממילא הישן ביותר.
       */
      {
        const late = seen.names.indexOf('הצלחה מאוחרת');
        const failed = seen.names.indexOf('ניקוי ספות — מבצעים באר שבע');
        const unverified = seen.names.indexOf('Арад - обо всём');
        assert.ok(late >= 0 && failed >= 0 && unverified >= 0, `${width}px: the three rows the order is about are not all drawn`);
        assert.ok(late < failed, `${width}px: a success that happened AFTER a failure still reads first — the red sits at the end`);
        assert.ok(late < unverified, `${width}px: and before the one that needs checking too`);
        /* והכרונולוגיה בתוך הקבוצה נשמרה: הכישלון מ-12 דקות לפני זה שמ-10. */
        assert.ok(failed < unverified, `${width}px: within the red group the rail still reads down the day`);
      }
      /*
       * TWENTY-FOUR HOURS ONLY. The fixture carries a comment from forty hours
       * ago; it must not be drawn. Checked by NAME rather than by a count, so
       * the assertion fails for the right reason when the filter goes.
       */
      /*
       * ASSERTED ON THE COUNT, not on the absence of the old row's name.
       *
       * The name check alone is worthless here and I nearly shipped it: the
       * forty-hour-old comment sorts LAST among the finished ones, so with the
       * filter deleted it still falls outside the three that are drawn and the
       * assertion passes over the bug. The subtitle states the size of the
       * filtered set — eight finished are loaded, seven are inside the window
       * — so it moves the moment the filter does.
       */
      /*
       * RE-POINTED, NOT DELETED. This used to say "the one comment the
       * 24-hour window excluded". The window is now the local DAY — "ציר זמן
       * לעשות נתונים רק מה שקשור לאותו היום" — so there are two: the one from
       * the day before, and the twenty-hour-old one that was inside the
       * rolling window and is outside today. The PLURAL is the assertion: the
       * singular wording would still pass against a card that had quietly
       * gone back to 24 hours.
       */
      assert.ok(
        seen.text.includes('2 תגובות קודמות לא מוצגות'),
        `${width}px: both comments outside today must be accounted for, not silently dropped — ${seen.text.slice(0, 200)}`,
      );
      assert.ok(
        !seen.names.includes('קבוצה מלפני יומיים'),
        `${width}px: a comment older than a day is on the list — ${JSON.stringify(seen.names)}`,
      );
      assert.ok(
        !seen.names.includes('АРАД НАШ И РЕШАЕМ МЫ'),
        `${width}px: a comment from 22:30 last night is on today's rail — it is inside a rolling 24 hours and outside today, which is the whole of this change`,
      );
      /* Re-pointed with the window itself: the card used to state "24
         השעות האחרונות". It must still state its scope — a filter nobody is
         told about reads as data going missing. */
      assert.ok(seen.text.includes('מציגים את היום'), `${width}px: the window must be stated, not silently applied`);
      assert.ok(
        seen.text.includes('התור כפי שהוא עכשיו'),
        `${width}px: and the one number that is NOT scoped to today — the queue — must say so, or the line is a claim the card does not keep`,
      );

      /*
       * SCHEDULED AHEAD — "וגם את התגובות המתוזמנות קדימה". A comment is
       * queued onto a publication, so until that publication goes out there is
       * no comment row at all; these were invisible here.
       *
       * The fixture offers three due publications and only two belong to a
       * round carrying comment_text. The third must not appear however
       * imminent it is — checked by name, because a count alone would pass on
       * a filter that dropped the wrong one.
       *
       * THREE SINCE 26.11.2026, not two: the forward rail now also carries the
       * already-published post whose automatic comment is counting down its
       * delay. The two kinds are told apart by their wording — a scheduled
       * publication in a round with the switch OFF says "מפרסם, ואז תגובה",
       * and anything with a real floor says "לא לפני". The count of the
       * second is pinned at exactly one further down.
       */
      assert.equal(
        seen.aheadRows,
        3,
        `${width}px: the forward rail is the two due publications whose round carries comment_text plus the one published post still waiting out its comment delay — the third due round has no comment_text and must not appear`,
      );
      assert.ok(
        seen.names.includes('ניקוי מזגנים — באר שבע'),
        `${width}px: a scheduled-ahead row must name its group — ${JSON.stringify(seen.names)}`,
      );
      assert.ok(
        !seen.names.includes('קבוצה של מחר'),
        `${width}px: a comment following a post due TOMORROW is on today's rail — ${JSON.stringify(seen.names)}`,
      );
      assert.deepEqual(seen.clipped, [], `${width}px: text is cut off — ${JSON.stringify(seen.clipped)}`);
      assert.deepEqual(seen.smallTargets, [], `${width}px: tap target under 40px — ${JSON.stringify(seen.smallTargets)}`);

      /*
       * THE QUEUE NUMBERS START AT 1. Four rows are still waiting and they are
       * the last four on the rail; numbered off the whole list they would read
       * #4 #5 #6 #7 behind the three that already happened.
       */
      assert.deepEqual(
        seen.places,
        ['#1', '#2', '#3', '#4', '#5', '#6', '#7'],
        `${width}px: the queue numbers are ${JSON.stringify(seen.places)}`,
      );

      /* Eight folded — four finished and four waiting — and the button says
         so exactly, the way "הצג עוד 36" does in the card above. */
      /*
       * THE SCROLL, NOT A FOLD. "את העיצוב והגלילה תשאיר ככה" — I had replaced
       * the scrolling rail with tiles ending in "הצג עוד N", having read a
       * screenshot captioned "כמו כאן" as a request to match the section above.
       * It was not, and a fold button reappearing here is that regression.
       */
      assert.deepEqual(seen.folds, [], `${width}px: the rail must scroll, not fold — found ${JSON.stringify(seen.folds)}`);
      assert.ok(seen.box?.scrolls, `${width}px: the rail must scroll inside its box rather than grow to the height of the queue`);
      /*
       * THE SAME BOX AS "מה קרה היום" — asked for directly. 21rem is that
       * card's max-height; a keyboard must be able to reach this list and a
       * screen reader must be told it scrolls, which is what the publications
       * rail already does and what this one was missing.
       */
      assert.equal(seen.box?.maxH, '336px', `${width}px: the scroll box must be 21rem, the same depth as "מה קרה היום" — got ${seen.box?.maxH}`);
      assert.ok(seen.box?.focusable, `${width}px: the scroll box must be reachable by keyboard`);
      assert.ok(seen.box?.labelled, `${width}px: the scroll box must announce itself as a scrollable list`);

      /*
       * WHAT IS NEXT, AND IN HOW LONG — "אני רוצה לראות גם את התגובות שאמורות
       * לצאת הבאות בתור ובעוד כמה זמן".
       *
       * The queued rows were always on the rail, but the owner's screen had
       * forty-eight finished comments above them, so "what is about to happen"
       * was six swipes down a box that refreshes every thirty seconds. The
       * line at the top is the answer without the scrolling.
       */

      /*
       * THE PACE IS MEASURED, AND SAYS SO ONLY WHEN IT IS.
       *
       * The fixture's finished comments are two minutes apart — the owner's
       * real spacing — which gives the three usable intervals the median
       * needs. So the card must report the measured pace, not the 30-second
       * default the round is configured with: an estimate built on the setting
       * told them forty minutes for a queue that is really closer to three
       * hours.
       *
       * This also pins a bug of my own: the seconds were computed from the
       * usable INTERVALS while "measured" was decided by the row COUNT, so a
       * day with a publishing run in it fell back to the configured gap while
       * telling the owner it was reading today's pace.
       */
      assert.ok(seen.text.includes('לפי הקצב היום'), `${width}px: with four comments two minutes apart the pace must be measured, not assumed`);
      assert.ok(seen.text.includes('בערך ~2 דק׳ לכל תגובה'), `${width}px: the measured pace must be the median interval (2 minutes), not the configured 30s gap`);

      /* And the estimate compounds down the queue at that pace: #2 is one
         pace out, #3 two, #4 three — "בעוד ~2/4/6 דק׳". */
      for (const label of ['בעוד ~2 דק׳', 'בעוד ~4 דק׳']) {
        assert.ok(seen.text.includes(label), `${width}px: a queued comment must say how long until it goes — "${label}" is missing`);
      }
      /*
       * THE REAL INVARIANT IS THAT HEIGHT IS BOUNDED BY THE FOLD, NOT BY THE
       * QUEUE. Fourteen rows are loaded and the database holds 271; unfolded
       * and unclamped this card would be tens of thousands of pixels. Folded
       * it is six rows, two headers and a button, whatever the owner's backlog
       * — which is the property worth pinning.
       *
       * 650px, down from the 1000 the folded tile version needed. The rail
       * puts sixteen rows in a 22rem scroll box; the tiles put six on the page
       * and still measured 966. That difference is the argument for the shape
       * the owner asked to keep, and pinning the smaller number is what stops
       * it drifting back.
       */
      assert.ok(
        seen.cardHeight <= 650,
        `${width}px: the card is ${seen.cardHeight}px — folded it must stay a card, not become the page`,
      );

      /*
       * THE LINK IS THE POST'S. permalink when there is one, the group address
       * when there is not, and NO link at all when there is neither — an href
       * of "" is a control that looks alive and goes nowhere.
       */
      assert.ok(!seen.links.includes(''), `${width}px: a row claiming an address it has not got`);
      /* d's permalink, not a's: the finished list folds at two and a is third,
         so asserting a's address was asserting something not on screen. */
      assert.ok(
        seen.links.includes('https://facebook.com/groups/4/posts/7'),
        `${width}px: a comment with a permalink must link to the POST, not to the group — got ${JSON.stringify(seen.links)}`,
      );
      assert.ok(
        seen.links.includes('https://facebook.com/groups/3'),
        `${width}px: a comment with no permalink must fall back to the group address`,
      );

      /*
       * ─── THE POST IS OUT AND ITS COMMENT IS STILL COMING ────────────────
       *
       *   "יש תגובה אוטומטית שצריכה לצאת עוד 10 שעות, למה הוא לא מראה אותה
       *    בתור?" — 26.11.2026
       *
       * An automatic comment spends its whole delay — up to twelve hours — as
       * a published row whose comment_status is still ''. Every comment read
       * on this card excludes the empty string, and `upcoming` holds only
       * scheduled and paused publications, so the row was in no list at all
       * and the card printed its empty state over a comment that was really
       * on its way.
       *
       * The fixture hands the lane FOUR rows in that state and exactly one of
       * them may be drawn. The other three are the arm's own three refusals,
       * and they are in the fixture so each refusal is asserted against a row
       * that exists rather than against a row the file never offered.
       */
      assert.ok(
        seen.text.includes('לוח ברוסית — באר שבע'),
        `${width}px: a published post whose automatic comment is still counting down its delay is on no rail — that is the bug this lane fixes`,
      );
      assert.ok(
        seen.text.includes('לא לפני — תגובה אחרי הפוסט'),
        `${width}px: the arming row must say the number is a floor, not an appointment — the arm still waits for an idle window`,
      );
      /* Published 17:30 local in a round set to ten hours. 03:30 is PAST
         tonight's midnight on purpose: `ahead` caps its look-ahead there, and
         if this lane ever inherits that cap the row disappears again. */
      assert.ok(
        seen.text.includes('03:30'),
        `${width}px: the arming row must be placed at published_at + the round's delay, even when that lands after midnight`,
      );
      /* FROM BEFORE THE SWITCH (m2), SWITCH OFF (m3), NO ROUND (m4). The arm
         will never touch any of the three, so the rail must not promise a
         comment on them. They share one target name, so one absence covers
         all three; 'לא לפני' appearing once covers it from the other side. */
      assert.equal(
        (seen.text.match(/לא לפני/g) ?? []).length,
        1,
        `${width}px: exactly one arming row may be drawn — a post from before the switch was turned on, a round with the switch off and a publication with no round at all are never armed`,
      );

      /*
       * THE BAR COUNTS THE DATABASE, NOT THIS CARD. Asked for: "סרגל התקדמות
       * של התגובות כמה מתוך כמה הגיב וכמה בתור". The list below is one day
       * deep and folded at three, so a bar built from the drawn rows would
       * report "3 מתוך 6" to an owner holding 271 comments.
       */
      /* ── the little window ─────────────────────────────────────────── */
      assert.ok(preview.found, `${width}px: the comment window did not render`);
      assert.ok(
        preview.text.includes('לתיאום: 050-0000000'),
        `${width}px: the window does not show the comment's own words — that is the one thing it exists for`,
      );
      assert.ok(preview.hasPicture, `${width}px: the comment's attached picture is not drawn`);
      assert.ok(
        preview.text.includes('לא מצאנו את הפוסט בקבוצה'),
        `${width}px: the worker's own sentence about a failure is missing from the window`,
      );
      assert.deepEqual(preview.wide, [], `${width}px: something spills out of the comment window — ${JSON.stringify(preview.wide)}`);
      assert.deepEqual(preview.small, [], `${width}px: a control in the comment window is under 40px — ${JSON.stringify(preview.small)}`);
      assert.equal(
        preview.href,
        'https://facebook.com/groups/4/posts/7',
        `${width}px: the window must open the POST, not the group — got "${preview.href}"`,
      );

      assert.ok(seen.bar, `${width}px: the progress bar is missing`);
      /*
       * RE-POINTED, NOT DELETED. It used to read "18 מתוך 271 הגיבו · 126
       * בתור · 127 דורשות טיפול" — lifetime counts on a card whose every other
       * number is about one day, and 127 in particular is every comment that
       * ever needed a person, back to the first week. "ציר זמן לעשות נתונים
       * רק מה שקשור לאותו היום."
       *
       * The fixture's `today` is nothing like its `totals` on purpose: if the
       * card ever fell back to the lifetime figures these three numbers would
       * read 18 and 127 instead of 9 and 3, so the assertion moves the moment
       * the scope does.
       *
       * THE QUEUE IS STILL THE WHOLE QUEUE, and that is the one deliberate
       * exception: a comment owed on last night's post is still owed this
       * morning, and scoping it to today would shrink the number at midnight
       * while the work behind it had not moved at all.
       */
      assert.ok(seen.text.includes('9 הגיבו היום'), `${width}px: the bar's line must count TODAY's comments, not every comment ever written`);
      assert.ok(!seen.text.includes('18 מתוך'), `${width}px: the lifetime total is back on the line`);
      assert.ok(seen.text.includes('126 בתור'), `${width}px: it must say how many are still queued — the queue has no day`);
      assert.ok(seen.text.includes('3 דורשות טיפול היום'), `${width}px: failed and unverified are counted together as needing a person, for today`);

      /* "צריך לבדוק", never "לא הצליח": an unverified comment may already be
         under the post, and wording it as a failure is what put it in the bulk
         retry and posted a second one. */
      assert.ok(seen.text.includes('צריך לבדוק'), `${width}px: the unverified state lost its own wording`);

      /*
       * THE FOLD, NOT A SCROLL BOX. This card first put its rows in a box that
       * scrolled; the owner sent a screenshot of "תגובות שהועלו" — which ends
       * in "הצג עוד 36" — and wrote "כמו כאן". Six of the eight rows are drawn
       * (six finished capped, four waiting capped at six, so nothing is folded
       * here) and the button appears only when something actually is.
       */


      /* ════════════════ THE SECOND CARD: HIS EVENING ════════════════
       *
       * "0 הגיבו היום · 879 בתור", nothing finished, twelve stopped, and a
       * publication due inside the minute.
       *
       * The card used to answer this by printing "בעוד כדקה" beside rows #3-#5
       * and "~2 דק׳" beside #6 — projected from the round's CONFIGURED gap,
       * and that fallback branch is selected BY the absence of evidence. So
       * the less the feature worked, the more confident the number it showed,
       * and the sentence beside it promised the estimate would fix itself
       * "אחרי כמה תגובות" — conditioned on the exact progress that was not
       * happening. It could never climb out of that.
       */
      assert.ok(stalled.found, `${width}px: the stalled card did not render`);

      /* NO PROJECTION WITHOUT A RATE. These two strings are the fault itself. */
      assert.ok(!stalled.text.includes('בעוד'), `${width}px: with nothing finished today the card still projected a countdown`);
      assert.ok(
        !stalled.text.includes('ההערכות יתעדכנו אחרי כמה תגובות'),
        `${width}px: it still promised a self-correction conditioned on progress that is not happening`,
      );
      assert.ok(stalled.text.includes('עוד לא יצאה תגובה היום'), `${width}px: it does not say that nothing has gone out`);
      assert.ok(stalled.text.includes('ממתין'), `${width}px: the queued rows must say they are waiting rather than naming a minute`);
      /* The browser is publishing — which is the reason, and the lever. */
      assert.ok(stalled.text.includes('חלון פנוי'), `${width}px: it does not say WHY the queue is not moving`);

      /*
       * AND THE TWELVE, WHERE THE TWELVE ARE COUNTED. This is the regression
       * guard for the correction that `measured` can go true off a column of
       * failures: `past` holds everything that HAPPENED, so three failures
       * three minutes apart used to be enough to announce "לפי הקצב היום".
       */
      assert.ok(!stalled.text.includes('לפי הקצב היום'), `${width}px: a column of failures was read as a working pace`);
      assert.ok(stalled.text.includes('תגובות נעצרו היום'), `${width}px: the stopped comments are counted but not shown`);
      /*
       * ─── 26.11.2026 · THE REASON MOVED; IT DID NOT GO AWAY ─────────────
       *
       * "למחוק את ההתראות האדומות האלה שלא יופיעו ככה פעם הבאה, שיהיה בכל
       *  לשונית שזה נכשל שיהיה אפשר להכנס ולראות."
       *
       * This assertion used to require the worker's own sentence — "לא מצאנו
       * את הפוסט הזה בקבוצה" — on THIS card, and it was right to: the count
       * above it was an assertion with nothing behind it. But three of those
       * sentences in full, in a warn tint, at the top of the first screen he
       * opens is the thing he asked to be rid of, for the second time
       * (CommentQueueCard was parked for the same reason — unit.test.ts).
       *
       * So the requirement is inverted rather than deleted, which is the only
       * honest way to move evidence: the card must NOT carry the reason, and
       * must say where it is. The reason itself is asserted where it now
       * lives — RoundCommentFailures in CampaignCommentSheet, with the
       * screenshot and the retry — and unit.test.ts holds that end.
       */
      assert.ok(
        !stalled.text.includes('לא מצאנו את הפוסט הזה בקבוצה'),
        `${width}px: the dashboard is printing the failures in full again — they belong to the round`,
      );
      assert.ok(
        stalled.text.includes('הפירוט אצל הקמפיין שזה קרה בו'),
        `${width}px: the count is on screen with nothing behind it and nowhere to look`,
      );
      assert.ok(
        !stalled.text.includes('ועוד 9'),
        `${width}px: "and nine more" belonged to a list that is no longer here`,
      );

      console.log(`  ✓ ${width}px — ${seen.rows} rows, card ${seen.cardHeight}px, no overflow, no clipped text`);
    }
  } finally {
    await browser.close();
  }
  console.log('comment-timeline layout tests OK');
}

void main();
