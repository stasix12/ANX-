/*
 * THE CAMPAIGN CARD, MEASURED IN A REAL BROWSER AT PHONE WIDTH.
 *
 * The owner sent a screenshot of the campaigns list with one card filling the
 * screen and a row of loose blue words — ערוך, שכפל, תגובה, + פוסט, and a red
 * מחק — floating between two cards, belonging visibly to neither. The brief
 * that followed asked for a card 25–35% shorter with every action inside its
 * own border.
 *
 * "25–35% shorter" is a claim about pixels, and pixels are the one thing a
 * source-drift guard cannot check. So this file renders the real component
 * with the real compiled stylesheet and measures it in Chromium.
 *
 * THE BEFORE FIGURES, measured the same way on the first version of this card
 * (one tall column, a 112px cover, and the actions printed loose underneath):
 *
 *     a finished run, mostly skipped      341 + 44 = 385px
 *     a live run, Cyrillic group name     357 + 44 = 401px
 *     a long name, five-figure counts     341 + 44 = 385px
 *     an empty campaign                   235 + 44 = 279px
 *
 * AND THEN THE DESIGN SPECIFICATION, which turned the card on its side: a
 * portrait picture about a third of its width on the far side, everything
 * about the run stacked beside it, and three controls at its foot. Measured
 * here at 390px, in the theme /social actually paints:
 *
 *     the reference's own card (5 of 20, nothing skipped)   169px
 *     a run with a "12 דולגו · 3 נכשלו" line under the bar  187px
 *     a run that finished clean, with the ✅ line            189px
 *     an empty campaign, with "+ הוסף פוסט ראשון"           206px
 *
 * The ceiling is the measured maximum plus four, as everywhere in this suite.
 *
 * IT ALSO CATCHES WHAT THE EYE DID NOT. Compacting the title to 15px took the
 * primary way into a campaign — its name — from the 44px the old card gave it
 * down to TWENTY, and nothing in the suite would have said so. That is why the
 * name's target is hit-tested below rather than read off its box: it is drawn
 * at 20px and carries its 44 in an ::after.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

/* The compiled stylesheet, which only exists after a build. Skipping loudly
   rather than passing quietly: a measurement test that silently measures
   nothing is worse than no measurement test. */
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

/* Wrapped in a function, not top level: tsx loads this file as CommonJS and a
   top-level await there is ERR_REQUIRE_ASYNC_MODULE. Same shape as
   progress-contradiction.test.ts. */
async function main(): Promise<void> {
  const css = builtCss();
  if (!css) {
    console.log('campaign card measurement SKIPPED — no built CSS (run `npm run build` first)');
    return;
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'campaign-card-'));
  copyFileSync(css, path.join(dir, 'app.css'));
  /* Rendered in a child process: this file is a plain node test and the
     component is a React tree that needs the app's own tsconfig paths. */
  const html = execFileSync('npx', ['tsx', 'worker/test/render-card.tsx'], { encoding: 'utf8', maxBuffer: 8 << 20 });
  writeFileSync(path.join(dir, 'index.html'), html);

  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM ?? '/opt/pw-browsers/chromium' });
  try {
    /* 390 is the iPhone the owner uses; 360 is the narrowest Android still
       worth supporting; 430 is the widest phone. A card that survives all
       three survives the grid on desktop, which only gets wider. */
    /*
     * 360 is the narrowest Android still worth supporting, 390 is the iPhone
     * the owner uses, 430 is the widest phone — and 600 is one column of the
     * desktop grid, which is where the reference image itself was drawn
     * (566px) and the only width at which the panel's `@[440px]` arrangement
     * is the one on screen. Without it, half of this layout was never
     * measured.
     */
    for (const width of [360, 390, 430, 600]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.goto(`file://${path.join(dir, 'index.html')}`);
      await page.waitForTimeout(200);
      const seen = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('.card-probe > div')];
        return {
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
          cards: cards.map((c) => {
            const box = c.getBoundingClientRect();
            const mid = (box.left + box.right) / 2;
            /*
             * THE PICTURE, found by the one thing that identifies it: it is the
             * link whose accessible name opens the campaign. Found by position
             * or by order, this check could never fail.
             */
            const pic = [...c.querySelectorAll('a')].find((a) => (a.getAttribute('aria-label') ?? '').startsWith('פתח את'));
            const pb = pic?.getBoundingClientRect();
            return {
              height: Math.round(box.height),
              width: Math.round(box.width),
              /* A picture at all, how wide a share of the card it takes, and
                 which side of the card it landed on. Source order decides the
                 last one and reads the same either way round, so it is
                 measured: "התמונות של הקבוצה... בצד שמאל של הכרטיס". */
              picture: pb ? Math.round(pb.width) : 0,
              pictureHeight: pb ? Math.round(pb.height) : 0,
              pictureShare: pb ? Math.round((pb.width / box.width) * 1000) / 10 : 0,
              pictureAtEnd: pb ? (pb.left + pb.right) / 2 < mid : false,
              /*
               * Whether a real cover was painted, not merely wired — INSIDE
               * the picture, not anywhere on the card. `c.querySelector('img')`
               * also matches TargetAvatar's own <img> on the "הבא בתור" line,
               * which the page passes a group picture to in production: the
               * day the fixture gains one, that form stops measuring covers
               * and nothing says so.
               */
              drewCover: !!pic?.querySelector('img, video'),
              /*
               * TEXT CUT OFF MID-NUMBER.
               *
               * The check this replaces measured the four status chips —
               * "the one thing on this card that must never be half-read" —
               * and went with them. The sentence that took their place reaches
               * "120 מתוך 248 פורסמו" in a column barely 200px wide, so the
               * rule is worth more now, not less.
               *
               * BY THE ATTRIBUTE, NOT BY `truncate`. A group's own name and
               * the campaign's own name are user text and are MEANT to end in
               * an ellipsis — "Город Арад , глазами жителей" does, at 360px,
               * and that is the layout working. What may never be cut is a
               * sentence this product wrote with a number in it, and
               * data-must-fit is the card saying which those are. Selected by
               * the attribute under test, a card that drops it reads as having
               * no such labels and this assertion stops asserting — which the
               * floor below is for.
               */
              mustFit: c.querySelectorAll('[data-must-fit]').length,
              /* "הקמפיין הסתיים בהצלחה" — the one claim on this card that is
                 about an OUTCOME rather than a count. See the assertion. */
              saysSuccess: (c.textContent || '').includes('הקמפיין הסתיים בהצלחה'),
              /*
               * THE CONTROL THAT TURNS A CAMPAIGN BACK ON, read off the real
               * DOM rather than off the source.
               *
               * "למה במסך קמפיינים אין כפתור להדלקת קמפיינים." It was a row
               * in the ⋯ menu, and an overflow menu renders NOTHING until it
               * is opened — so no measured assertion in this file could ever
               * have seen it, and none did. As a button it is in the markup,
               * it is hit-tested with every other control above, and its
               * absence from a card that needs it is now a failure.
               */
              turnOn: [...c.querySelectorAll('button')]
                .map((e) => (e.textContent || '').replace(/\s+/g, ' ').trim())
                .filter((t) => t === 'המשך קמפיין' || t === 'החזר לפעילות'),
              /*
               * WHERE IT IS, not only that it exists.
               *
               * "רשום לי נעצר, איך אני מחזיר לפעילות?" — asked while looking
               * at the block that names the remedy, with the button three
               * blocks below it, under the daily repeat and the queue tuner,
               * at the bottom of a 900px card. Found only by scrolling.
               *
               * -1 when the card draws no such button; otherwise how far
               * down the card it starts, in pixels.
               */
              turnOnTop: (() => {
                const b = [...c.querySelectorAll('button')].find((e) =>
                  ['המשך קמפיין', 'החזר לפעילות'].includes((e.textContent || '').replace(/\s+/g, ' ').trim()),
                );
                return b ? Math.round(b.getBoundingClientRect().top - box.top) : -1;
              })(),
              /* The whole card, for the pairing below: a count of buttons says
                 how many were drawn and nothing about whether they landed on
                 the right cards. */
              text: (c.textContent || '').replace(/\s+/g, ' ').trim(),
              clipped: [...c.querySelectorAll('[data-must-fit]')]
                .filter((e) => e.scrollWidth > e.clientWidth + 1)
                .map((e) => (e.textContent || '').trim().slice(0, 28)),
              /*
               * ANY CONTROL SITTING ON THE PICTURE.
               *
               * The three controls at the foot of the card measure 218px and
               * cannot wrap, so a picture taking a flat 36% of a narrow phone
               * leaves them less room than they need and the row runs back
               * underneath it — 17px of the ⋯ on top of a picture that is
               * itself a link. Two boxes overlapping is not something a class
               * name can show, and the cost is a tap that opens a campaign
               * when it meant to open a menu.
               */
              onPicture: pb
                ? [...c.querySelectorAll('a,button')]
                    .filter((e) => e !== pic)
                    .map((e) => {
                      const b = e.getBoundingClientRect();
                      const w = Math.min(pb.right, b.right) - Math.max(pb.left, b.left);
                      const h = Math.min(pb.bottom, b.bottom) - Math.max(pb.top, b.top);
                      return w > 0 && h > 0 ? `${Math.round(w)}×${Math.round(h)} על "${(e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 16)}"` : '';
                    })
                    .filter(Boolean)
                : [],
              /*
               * ─── THE DELETE THE OWNER ASKED TO BE ABLE TO SEE ──────────
               *
               * "תוסיף אופציה למחוק קמפיין מהעמוד הזה."
               *
               * MEASURED HERE BECAUSE A SOURCE CHECK CANNOT SEE IT. unit.test
               * .ts pins the markup, and I proved that guard hollow by hand:
               * wrapping the button in `{false && onDelete && (` leaves every
               * string it greps for exactly where it was, and the suite stayed
               * green over a card with no delete on it. Only a browser can
               * tell a rendered control from a quoted one.
               *
               * By its accessible name, which is also the thing being
               * asserted: twenty-six cards whose delete buttons are all called
               * "מחק" tell a screen reader nothing about which campaign it is
               * about to remove.
               */
              del: (() => {
                const b = [...c.querySelectorAll('button')].find((e) => (e.getAttribute('aria-label') || '').startsWith('מחק את הקמפיין'));
                if (!b) return null;
                const r = b.getBoundingClientRect();
                /* THE FOOTER EDITOR, BY ITS WORDS. `a[href*="/social/"]`
                   matched the campaign-NAME link at the top of the card
                   instead, and the row check failed on a layout that was
                   correct — the two are several hundred pixels apart. */
                const edit = [...c.querySelectorAll('a')]
                  .find((e) => /עריכת קמפיין|פתח קמפיין/.test(e.textContent || ''))
                  ?.getBoundingClientRect();
                return {
                  label: b.getAttribute('aria-label') || '',
                  w: Math.round(r.width),
                  h: Math.round(r.height),
                  inside: r.left >= box.left - 1 && r.right <= box.right + 1,
                  /* SAME ROW AS THE EDITOR, which is what makes it free of
                     height. Compared by centre line rather than by top, so a
                     one-pixel difference in border or padding does not read as
                     a second row. */
                  sameRowAsEditor: edit ? Math.abs((r.top + r.bottom) / 2 - (edit.top + edit.bottom) / 2) < 4 : false,
                };
              })(),
              /*
               * ─── THE ⋯ MUST LOOK LIKE A CONTROL ────────────────────────
               *
               * ITS OWN COMMENT CLAIMED IT WAS BORDERED AND IT WAS NOT, for
               * as long as this card has existed. A browser measurement of
               * the shipped card returned borderTopWidth "0px", background
               * rgba(0,0,0,0) and an 18×21px ellipsis glyph at 4.97:1 — a
               * faint grey mark, with no box, as the ONLY affordance for every
               * action this card has: stop, duplicate, add a post, comment,
               * the queue tuner and delete.
               *
               * THAT IS WHAT THE OWNER WAS REPORTING. He asked for a delete
               * "מהעמוד הזה" on a screen that had offered one for months. The
               * same measurement proved the sheet itself was never the
               * problem: it opens, nothing inside it scrolls, and 'מחק קמפיין'
               * sits 101px ABOVE the fold at his tablet width.
               *
               * A comment is not a border. This measures the computed style,
               * because that is the only thing that would have caught it.
               */
              dots: (() => {
                const b = c.querySelector('button[aria-haspopup="menu"]');
                if (!b) return null;
                const r = b.getBoundingClientRect();
                const st = getComputedStyle(b);
                return {
                  w: Math.round(r.width),
                  h: Math.round(r.height),
                  border: Math.round(parseFloat(st.borderTopWidth) * 100) / 100,
                  /* A background counts as a box too — either is an affordance,
                     neither is 'a glyph floating in the card'. */
                  tinted: st.backgroundColor !== 'rgba(0, 0, 0, 0)' && st.backgroundColor !== 'transparent',
                };
              })(),
              /* Every control has to sit inside the card's own box. */
              escaped: [...c.querySelectorAll('a,button')].filter((e) => {
                const b = e.getBoundingClientRect();
                return b.width > 0 && (b.left < box.left - 1 || b.right > box.right + 1);
              }).length,
              /*
               * ─── "תזמון פרסום", the panel this pass added ───────────────
               *
               * Found by its own data attribute rather than by position: the
               * whole point of the assertions below is WHERE it landed, and a
               * probe that located it by position could never fail.
               */
              panel: (() => {
                const p = c.querySelector('[data-schedule]');
                if (!p) return null;
                const pr = p.getBoundingClientRect();
                const chips = [...p.querySelectorAll('[aria-pressed]')].map((e) => e.getBoundingClientRect());
                /*
                 * THE CARD'S TWO FIELDS, WHICHEVER CONTROL EACH ONE IS.
                 *
                 * This read `select` alone, which was right while both were
                 * dropdowns. The start hour is an <input type="time"> now —
                 * "בשעת ההתחלה אני רוצה לבחור בדיוק איזה זמן שבא לי ולא
                 * בקפיצות של 30 דק" — so counting selects would have found
                 * one and failed the "TWO FIELDS, NOT THREE" assertion below
                 * on a change it has no opinion about. That assertion is
                 * about the card's LAYOUT: how many fields the reference
                 * draws, that they sit on one row and share a width. None of
                 * that cares which element renders them, and the widths
                 * measured here are the reason it must not: a time input and
                 * a select that disagree by a pixel is exactly the defect
                 * this block exists to catch.
                 */
                const fields = [...p.querySelectorAll('select, input[type="time"]')].map((e) => e.getBoundingClientRect());
                /*
                 * BOTH BY THEIR OWN ATTRIBUTE NOW, not by position among the
                 * paragraphs. The panel used to be four elements and "the
                 * first <p>" / "the last <p>" happened to be the days label
                 * and the summary; it carries the next-publication block and
                 * the repeat row too, so position identifies nothing. A probe
                 * that finds the wrong element cannot fail for the right
                 * reason.
                 */
                const days = p.querySelector('[role="group"]');
                const summary = p.querySelector('[data-summary]');
                const nextPub = p.querySelector('[data-next-publication]');
                return {
                  /* The block the brief adds: "יש להוסיף לכרטיס אזור ברור
                     ומעוצב המציג את היום, התאריך והשעה של הפרסום הבא". */
                  nextPub: !!nextPub,
                  nextPubText: (nextPub?.textContent || '').replace(/\s+/g, ' ').trim(),
                  nextPubBelowFields: !!nextPub && !!fields.length && nextPub.getBoundingClientRect().top > Math.max(...fields.map((f) => f.top)),
                  width: Math.round(pr.width),
                  /* How far down the card the scheduling block starts — the
                     line the turn-it-on button must sit above. */
                  top: Math.round(pr.top - box.top),
                  height: Math.round(pr.height),
                  /* Inside the card's padding, on both edges. */
                  inside: pr.left >= box.left - 1 && pr.right <= box.right + 1,
                  /* Under "הוסף פוסט"/the progress bar and above the actions —
                     the order the brief writes out. */
                  belowHead: pr.top > (c.querySelector('[data-must-fit]')?.getBoundingClientRect().top ?? pr.top) ,
                  /* The foot action, by its exact words. A loose /ערוך/ did
                     NOT match "עריכת קמפיין", so this read Math.min() of an
                     empty list — Infinity — and could never fail. */
                  aboveActions: pr.bottom <= Math.min(
                    ...[...c.querySelectorAll('a,button')]
                      .filter((e) => /עריכת קמפיין|פתח קמפיין/.test(e.textContent || ''))
                      .map((e) => e.getBoundingClientRect().top + 1),
                  ),
                  chips: chips.length,
                  /* ONE ROW. Seven distinct tops means seven rows. */
                  chipRows: new Set(chips.map((r) => Math.round(r.top))).size,
                  chipWidths: [...new Set(chips.map((r) => Math.round(r.width)))],
                  fields: fields.length,
                  fieldRows: new Set(fields.map((r) => Math.round(r.top))).size,
                  fieldWidths: [...new Set(fields.map((r) => Math.round(r.width)))],
                  /* מצב פרסום חכם, which replaced the second field: three
                     cards that must stay on ONE row at every width this card
                     is drawn at — three modes on three lines stop being
                     comparable, which is the whole reason they are together. */
                  modes: [...p.querySelectorAll('[data-smart-pace] [role="radio"]')].map((e) => e.getBoundingClientRect()).length,
                  modeRows: new Set(
                    [...p.querySelectorAll('[data-smart-pace] [role="radio"]')].map((e) => Math.round(e.getBoundingClientRect().top)),
                  ).size,
                  modeWidths: [
                    ...new Set([...p.querySelectorAll('[data-smart-pace] [role="radio"]')].map((e) => Math.round(e.getBoundingClientRect().width))),
                  ],
                  /* How many of the seven are lit — the fixture's own data. */
                  lit: [...p.querySelectorAll('[aria-pressed="true"]')].length,
                  switches: p.querySelectorAll('[role="switch"]').length,
                  daysLabel: (days?.getAttribute('aria-label') || '').trim(),
                  summary: (summary?.textContent || '').replace(/\s+/g, ' ').trim(),
                  /* Cut off, which is what a 250px column did to this line. */
                  summaryClipped: !!summary && summary.scrollWidth > summary.clientWidth + 1,
                };
              })(),
            };
          }),
        };
      });

      /*
       * THE TARGETS, MEASURED LAST AND IN A TALL WINDOW.
       *
       * elementFromPoint only answers for what is on screen, and the fixture's
       * cards do not fit in 900px: every control on the lower ones read 1×1 —
       * no target at all — which would have passed as a failure for the wrong
       * reason. The WIDTH is the one under test and does not move, and nothing
       * on this card is measured against the viewport's height.
       */
      /* 2800 held seven cards; 9000 held twelve while each was ~460px. The
         rebuilt card is 700-840 and twelve of them come to ~10,000 at 600px,
         so the last one read 1x1 — no target at all, which passes as a failure
         for the wrong reason. The height is not under test and nothing here is
         measured against it. */
      await page.setViewportSize({ width, height: 16000 });
      const hits = await page.evaluate(() =>
        [...document.querySelectorAll('.card-probe > div')].map((c) =>
          [...c.querySelectorAll('a,button')].map((e) => {
            const b = e.getBoundingClientRect();
            const x = (b.left + b.right) / 2;
            const y = (b.top + b.bottom) / 2;
            /* Four directions through an anonymous arrow, and NOT a named
               `const reach = …`: esbuild keeps function names by wrapping them
               in `__name`, which does not exist in the page, and the whole
               evaluate throws. */
            const span = [[-1, 0], [1, 0], [0, -1], [0, 1]].map(([dx, dy]) => {
              let n = 0;
              for (let d = 1; d <= 24; d += 1) {
                const under = document.elementFromPoint(x + dx * d, y + dy * d);
                if (!under || (under !== e && !e.contains(under))) break;
                n = d;
              }
              return n;
            });
            return {
              text: (e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 24),
              w: span[0] + span[1] + 1,
              h: span[2] + span[3] + 1,
            };
          }),
        ),
      );
      await page.close();

      const say = (m: string) => `${width}px: ${m}`;
      assert.equal(seen.overflow, false, say('the page scrolls sideways'));
      assert.ok(seen.cards.length >= 6, say('the fixture lost its cards'));
      const shares = new Set(seen.cards.map((c) => c.pictureShare));
      assert.equal(shares.size, 1, say(`the cards reserve different picture widths — ${[...shares].join(', ')}%. A list whose edge moves row to row reads as broken.`));

      /*
       * EXACTLY ONE CARD IN THE FIXTURE HAS NO SCHEDULING PANEL, and it is
       * there on purpose: it is the card as every other screen renders this
       * component, and the floor that stops the whole panel block below from
       * passing on a card that simply lost it.
       */
      const withPanel = seen.cards.filter((c) => c.panel);
      assert.equal(seen.cards.length - withPanel.length, 1, say(`${seen.cards.length - withPanel.length} cards rendered no scheduling panel — the fixture has exactly one such case`));

      /*
       * ─── AND THE MENU THAT HOLDS THE REST OF THEM LOOKS LIKE A BUTTON ──
       */
      for (const [i, d] of seen.cards.map((c) => c.dots).entries()) {
        const at = `card ${i + 1}`;
        assert.ok(d, say(`${at}: no ⋯ menu trigger at all`));
        assert.ok(d!.w >= 40 && d!.h >= 40, say(`${at}: the ⋯ is ${d!.w}×${d!.h} — under the 40px floor for anything a thumb presses`));
        assert.ok(
          d!.border > 0 || d!.tinted,
          say(`${at}: the ⋯ has no box — border ${d!.border}px and no background. It is the only way in to stop, duplicate, comment, the queue tuner and DELETE, and as a bare glyph the owner reported the delete missing from a screen that had it`),
        );
      }

      /*
       * ─── EVERY CARD OFFERS A DELETE HE CAN SEE ────────────────────────
       *
       * "תוסיף אופציה למחוק קמפיין מהעמוד הזה." It was already in the ⋯ sheet
       * and he reported it missing, which is the same report he made about
       * סבבים ביום while that sat behind "ערוך מועד". A control he is meant to
       * find and cannot is not a control.
       *
       * THESE RUN IN A BROWSER BECAUSE THE SOURCE GUARD IS NOT ENOUGH, and I
       * know that rather than suspecting it: wrapping the button in
       * `{false && onDelete && (` leaves every string unit.test.ts greps for
       * exactly where it was, and that suite stayed green over a card with no
       * delete button on it at all.
       */
      {
        const dels = seen.cards.map((c) => c.del);
        assert.equal(
          dels.filter(Boolean).length,
          seen.cards.length,
          say(`${dels.filter(Boolean).length} of ${seen.cards.length} cards drew a delete button — every fixture here is handed onDelete, so a card without one is a card he cannot clear`),
        );
        for (const [i, d] of dels.entries()) {
          if (!d) continue;
          const at = `card ${i + 1}`;
          assert.ok(d.w >= 40 && d.h >= 40, say(`${at}: the delete button is ${d.w}×${d.h} — a finger needs 40 in both directions`));
          assert.ok(d.inside, say(`${at}: the delete button escapes the card's own box`));
          /* NAMED AFTER ITS CAMPAIGN. A bare "מחק" on twenty-six cards is
             twenty-six identical buttons to anyone not looking at the screen —
             and the version of this that shipped first said 'מחק את הקמפיין ""'
             because `name` resolved to window.name and typechecked. */
          assert.ok(
            /^מחק את הקמפיין "..*"$/.test(d.label),
            say(`${at}: the delete button is labelled ${JSON.stringify(d.label)} — it must carry the campaign's own name, and an empty one means it is reading window.name`),
          );
          /* THE ROW IT SHARES IS WHY IT COSTS NOTHING. The owner asked for a
             full-width row to come OFF this card an hour before asking for
             this; a delete that took a row of its own would undo that. */
          assert.ok(
            d.sameRowAsEditor,
            say(`${at}: the delete button is not on the same line as the editor — it has taken a row of its own, which is the row the owner just asked to be rid of`),
          );
        }
        /*
         * NOT A UNIQUENESS CHECK, AND THAT WAS MY FIRST VERSION OF IT.
         *
         * Two fixtures are both called "סבב פרסום", and so are two of the
         * campaigns on the owner's own screen — nothing stops him naming two
         * rounds the same thing, and nothing should. Demanding distinct labels
         * tested the fixture's names, not the product. What matters is that
         * every label carries a REAL name rather than the empty string that
         * window.name would have produced.
         */
        const labels = dels.filter(Boolean).map((d) => d!.label);
        assert.equal(
          labels.filter((l) => l.length > 'מחק את הקמפיין ""'.length).length,
          labels.length,
          say(`a delete label carries no campaign name: ${labels.filter((l) => l.length <= 'מחק את הקמפיין ""'.length).join(' | ')}`),
        );
      }

      for (const [i, card] of seen.cards.entries()) {
        /*
         * TWO CEILINGS, BECAUSE THERE ARE TWO CARDS — and both moved a long
         * way in this pass, on purpose.
         *
         * The owner sent a second reference image and called it binding:
         * "עליך ליישם את העיצוב בדיוק כמו בתמונה... אין להמציא עיצוב חלופי."
         * It draws the card as ONE COLUMN — the picture and the name, the
         * connection pill, three counters, the scheduling block, the next
         * publication, the daily repeat and one button — which is a taller
         * card than the three-row grid it replaces, and is the card that fills
         * his phone in the image he sent.
         *
         * Measured here, with the panel, across 360/390/430/600:
         *
         *     the quiet card (finished, nothing skipped)      715 – 787px
         *     a live card with a group name and a countdown   735 – 807px
         *     the daily repeat armed, amber paragraph and all 785 – 841px
         *     paused, with "המשך קמפיין" under the block      773 – 845px
         *     stopped, repeat armed, "החזר לפעילות" under it  854 – 901px
         *     no panel at all, with "החזר לפעילות"            322 – 394px
         *
         * THE TALLEST CARD GREW BY A BUTTON, AND IT IS THE POINT OF THE PASS.
         * "למה במסך קמפיינים אין כפתור להדלקת קמפיינים." המשך קמפיין and
         * החזר לפעילות came out of the ⋯ menu and onto the card, on cards
         * that are NOT running — so the reference's own running card is
         * untouched at 841 and the two states that had no visible way back on
         * each carry 46px more than they did.
         *
         * The ceiling is the measured maximum plus a few, as everywhere in
         * this suite: it catches growth nobody decided on. Everything in the
         * list above was decided on.
         *
         * ─── 910 → 915, 07.11.2026, AND WHAT IT BOUGHT ────────────────────
         *
         * מצב פרסום חכם replaced the "הפרש בין פרסומים" dropdown with three
         * tappable cards — "יש ליצור רכיב חדש בשם: מצב פרסום חכם… יש להציג
         * את שלוש האפשרויות בשורה אחת, בדיוק לפי הרפרנס."
         *
         * MEASURED, NOT ESTIMATED, at the four widths below:
         *
         *     360px   901 → 874     (-27)
         *     390px   —   → 867
         *     430px   —   → 860
         *     600px   —   → 911     (+1 over the old ceiling)
         *
         * The block itself is 187px where a dropdown sharing a row with the
         * start hour was free; three other changes gave most of it back (the
         * two-field row became one, "הפרסום הבא" moved under the repeat, and
         * the floor-warning line went with the field it warned about). Three
         * of the four widths came DOWN. The fourth is one pixel over, so the
         * ceiling moves by the suite's own convention — max plus four — and
         * goes on catching anything nobody decided on.
         *
         * It was also tuned down to get here rather than simply allowed to
         * grow: the mode cards' forced 96px floor, a wrapping pill and a
         * three-line summary were all cut after the first measurement put the
         * card at 929.
         *
         * ─── 915 → 665, 18.11.2026, AND WHAT GAVE IT BACK ─────────────────
         *
         * The speed picker moved to הגדרות — "יש להעביר את בחירת מהירות
         * הפרסום מלוח הבקרה אל מסך ההגדרות" — and the 187px block went with
         * it. MEASURED at the same four widths:
         *
         *     360px   874 → 607     (-267)
         *     390px   867 → 615
         *     430px   860 → 624
         *     600px   911 → 659
         *
         * The ceiling comes DOWN by the suite's own convention — max plus a
         * few — rather than being left at a number no card can reach any more.
         * A ceiling with 250px of slack in it stops catching growth, which is
         * its only job.
         */
        const ceiling = card.panel ? 665 : 400;
        assert.ok(
          card.height <= ceiling,
          say(`card ${i} is ${card.height}px, over its ${ceiling} ceiling — ${card.panel ? 'with the scheduling block, the next publication, the daily repeat and a turn-it-back-on button it measured 685 to 911 when this was written' : "a card with no scheduling block measured 322 to 394 here"}`),
        );
        /*
         * THE PICTURE IS THE POINT OF THIS CARD. "התמונה צריכה להיות אלמנט
         * ויזואלי מרכזי בכרטיס... לא Thumbnail קטן." The brief asks for 34%
         * of the card; the reference itself measures 31.6%, and at 360px the
         * three controls underneath leave room for 24. The floor is what the
         * narrowest phone can hold, and the share being EQUAL across the
         * cards is checked above.
         */
        assert.ok(card.picture > 0, say(`card ${i} drew no picture slot at all`));
        assert.ok(
          card.pictureShare >= 24,
          say(`card ${i}'s picture is ${card.pictureShare}% of it — the specification asks for about a third, and a thumbnail is what this pass replaced`),
        );
        /*
         * THE PICTURE IS A PORTRAIT, NOT A STRIPE.
         *
         * This used to read `pictureHeight >= card.height - 24`: the picture
         * ran the card's whole height, because the card was one row. The card
         * is three rows now and the picture occupies the first — which is what
         * the reference draws, with "הבא בתור" and the three actions in a band
         * underneath it rather than beside it.
         *
         * So the rule that replaces it is about SHAPE. A picture 76px wide and
         * 400 tall is what came out of the first version of this layout, when
         * the panel went in beside it and stretched the row it was in; it is
         * unmistakable on screen and no class name shows it. Between 0.35 and
         * 2 is a portrait; the reference's own is 0.54.
         */
        const ratio = card.pictureHeight ? card.picture / card.pictureHeight : 0;
        assert.ok(
          ratio >= 0.35 && ratio <= 2,
          say(`card ${i}'s picture is ${card.picture}×${card.pictureHeight} — a ratio of ${ratio.toFixed(2)}, which is a stripe rather than the reference's portrait`),
        );
        /*
         * 90, NOT 100, AND THE NUMBER IS THE REFERENCE'S OWN. The picture is
         * a square at 30% of the card now — 101px on the 390px phone the owner
         * uses, which is what the image measures — so the narrowest Android
         * worth supporting puts it at 92. A floor above that would be failing
         * the reference for being the reference.
         */
        assert.ok(
          card.pictureHeight >= 90,
          say(`card ${i}'s picture is only ${card.pictureHeight}px tall — "התמונה צריכה להיות אלמנט ויזואלי מרכזי בכרטיס... לא Thumbnail קטן"`),
        );
        assert.ok(card.pictureAtEnd, say(`card ${i}'s picture is not on its left — "תמונת פוסט גדולה בצד שמאל של הכרטיס"`));
        assert.deepEqual(card.onPicture, [], say(`card ${i}: a control sits on the picture — ${card.onPicture.join(', ')}`));
        assert.equal(card.escaped, 0, say(`card ${i} has ${card.escaped} controls outside its own border`));
        const targets = hits[i] ?? [];
        assert.ok(targets.length >= 4, say(`card ${i} offered ${targets.length} controls to hit-test — the floor below would pass on an empty card`));
        /* A card with publications promises one such label; an empty one
           promises none, and its own branch is checked by the height ceiling. */
        /* Six: three counter words, the connection pill, the next
           publication's own sentence, and the campaign's progress line. The
           floor is what stops a card that dropped the attribute from passing
           the clipping check below by having nothing to check. */
        assert.ok(card.mustFit >= 1 && card.mustFit <= 6, say(`card ${i} marked ${card.mustFit} labels as must-fit — the check below would be measuring something else`));
        assert.deepEqual(
          card.clipped,
          [],
          say(`card ${i} cut a label that was meant to fit — ${card.clipped.join(' | ')}`),
        );
        assert.deepEqual(
          targets.filter((t) => t.w < 40 || t.h < 40),
          [],
          say(`card ${i} has a target under 40px to a thumb — ${JSON.stringify(targets.filter((t) => t.w < 40 || t.h < 40))}`),
        );
      }
      /*
       * "הקמפיין הסתיים בהצלחה" ON EXACTLY ONE OF THEM.
       *
       * The first version of this line read `published === total` alone, and
       * three of the fixtures below satisfy that while their badge says
       * otherwise: one from a read that was cut short (so publications are
       * still waiting), one with the whole product on hold from the header,
       * and the clean one. Only the last may say it.
       *
       * Counted rather than located, because the point is the two that must
       * NOT say it: a card is allowed to be anywhere in the list.
       */
      const success = seen.cards.filter((c) => c.saysSuccess).length;
      assert.equal(
        success,
        1,
        say(`${success} cards say "הקמפיין הסתיים בהצלחה" — exactly one fixture finished cleanly; the others are a truncated read and a global pause, and neither ended well`),
      );
      /* ================================================================ *
       *  "למה במסך קמפיינים אין כפתור להדלקת קמפיינים"
       * ================================================================ *
       *
       * Three fixtures are not running: one PAUSED round with its queue
       * intact (id '3'), and two STOPPED ones — the panel-less card (id '5')
       * and the archived round with the daily repeat still armed (id '13').
       * Each must offer, as a button on the card and not as a row in a menu,
       * the one action that undoes its state.
       *
       * COUNTED AND LABELLED, not located: a paused round resumes and a
       * stopped one is re-opened, and those are different writes behind
       * different words. One label on the wrong state is the card offering a
       * button that cannot act.
       */
      /*
       * AND THE RULE ITSELF, READ OFF THE PAGE — because every count above is
       * measured on a HARNESS that mirrors the page by hand. The mirror is
       * what makes the measurement possible and it is also what can drift:
       * the fixtures would go on drawing six buttons long after the screen
       * stopped passing them.
       */
      {
        const page = readFileSync(new URL('../../src/app/social/campaigns/page.tsx', import.meta.url), 'utf8');
        assert.ok(
          /const ended: 'stopped' \| 'completed' \| null =\s*state\.state === 'stopped' \|\| state\.state === 'completed' \? state\.state : null;/.test(page),
          say('the campaigns screen no longer offers "החזר לפעילות" on a round that finished on its own — only on one stopped by hand, which is the fault this was'),
        );
        /*
         * ─── 10.12.2026 · THE SAME RULE, WIRED TO THE OTHER CARD ────────
         *
         *   "במסך קמפיינים תמחק את 2 הקוביות האלה אין בהם שימוש."
         *
         * The expanded card is no longer one of this screen's two views, so
         * the page cannot hand it an `onReopen` prop. The ACTION is what
         * this line is about and it did not go anywhere: it is a row of the
         * tile's ⋯, drawn under the same `ended` gate and calling the same
         * reopen(c, ended). The fixtures above still measure the card's own
         * buttons, because the card is still the component they render.
         */
        assert.ok(
          /\.\.\.\(ended \? \[\{ label: 'החזר לפעילות'[\s\S]{0,200}reopen\(c, ended\)/.test(page),
          say('the screen no longer offers "החזר לפעילות" at all — it is gated by `ended` and calls reopen with it'),
        );
        assert.ok(
          /async function reopen\(campaign: Campaign, was: 'stopped' \| 'completed'\)/.test(page),
          say('reopen no longer knows which kind of ending it is undoing, so it cannot keep its message true'),
        );
        assert.ok(
          /הפרסומים שבוטלו בעצירה לא חוזרים[\s\S]{0,400}הסבב ייפתח שוב ביום הפרסום הבא/.test(page),
          say('both endings must have their own sentence — a round that merely finished had nothing cancelled'),
        );
      }

      const turnOns = seen.cards.flatMap((c) => c.turnOn);
      assert.equal(
        turnOns.filter((t) => t === 'המשך קמפיין').length,
        1,
        say(`${turnOns.filter((t) => t === 'המשך קמפיין').length} cards draw "המשך קמפיין" — exactly one fixture is paused with rows still waiting`),
      );
      /*
       * SIX, NOT TWO — and the four that were added are the whole of "אצל
       * הלקוח שלי אין האופציה להחזיר פעילות, אצלי כן".
       *
       * The page used to pass onReopen for 'stopped' alone, which means
       * `status === 'archived'`: a round the owner ended by hand. A round
       * that simply ran out of rows is 'completed', and both sit under the
       * same "הסתיימו" tab — so two cards that read as finished behaved
       * differently for a reason nothing on the screen showed.
       */
      assert.equal(
        turnOns.filter((t) => t === 'החזר לפעילות').length,
        6,
        say(`${turnOns.filter((t) => t === 'החזר לפעילות').length} cards draw "החזר לפעילות" — every finished or stopped fixture must offer it`),
      );
      /* AND NEVER BOTH ON ONE CARD. canResumeRun is false for an archived
         campaign and onReopen is passed only for a stopped one, so a card
         showing two ways back on would mean one of them is lying. */
      for (const [i, card] of seen.cards.entries()) {
        assert.ok(card.turnOn.length <= 1, say(`card ${i} offers ${card.turnOn.length} ways to turn the campaign on: ${card.turnOn.join(', ')}`));
      }
      /*
       * AND ON THE RIGHT CARDS. The two counts above are satisfied by any
       * three cards in the list; what makes them mean something is that the
       * label matches the state the badge beside it reports. A "המשך קמפיין"
       * on a stopped round is a button whose write (status 'active' with the
       * queue already swept) cannot produce a publication.
       */
      for (const [i, card] of seen.cards.entries()) {
        if (card.turnOn.includes('החזר לפעילות')) {
          /* A round that is OVER, however it ended: stopped by hand ("נעצר"),
             finished cleanly ("הושלם"), finished badly ("הסתיים…"), counted
             from a capped slice ("ספירה חלקית"), or finished with the whole
             account held ("מושהה", which runBadge returns for any state while
             publishing is globally paused). What it may never be is a round
             that is still going: "החזר לפעילות" on one of those is a button
             whose write cannot produce a publication. */
          const over = ['נעצר', 'הושלם', 'הסתיים', 'ספירה חלקית', 'מושהה'].some((w) => card.text.includes(w));
          assert.ok(over, say(`card ${i} offers "החזר לפעילות" but its badge does not say the round is over`));
          assert.ok(!card.text.includes('● רץ'), say(`card ${i} offers "החזר לפעילות" on a running round`));
        }
        if (card.turnOn.includes('המשך קמפיין')) {
          assert.ok(card.text.includes('מושהה'), say(`card ${i} offers "המשך קמפיין" but its badge does not say "מושהה"`));
        }
          if (!card.turnOn.length) {
          assert.ok(!card.text.includes('נעצר'), say(`card ${i} says "נעצר" and offers no visible way to turn it back on`));
        }
        /*
         * AND IT IS ABOVE THE SCHEDULING BLOCK, which is what makes it
         * reachable without scrolling. The panel, the daily repeat and the
         * queue tuner are all irrelevant while a campaign is stopped; the
         * one action that is not may not sit under them.
         */
        if (card.turnOnTop >= 0 && card.panel) {
          assert.ok(
            card.turnOnTop < card.panel.top,
            say(`card ${i} draws its turn-it-on button ${card.turnOnTop}px down, below the scheduling block that starts at ${card.panel.top}px — it was reported as unfindable there`),
          );
        }
      }
      const withCover = seen.cards.filter((c) => c.drewCover).length;
      /* Eleven of the thirteen fixtures carry media. The floor is all eleven,
         not a majority: with a majority, a case that silently stopped
         painting its cover still passed, which is what happened when this
         read `>= 4`. (It said "seven of the nine" for three passes after the
         fixture list had grown past nine — a floor that is lower than the
         truth stops catching the thing it is for.) */
      assert.ok(withCover >= 11, say(`only ${withCover} of the thirteen cards painted a real cover — eleven of them carry media`));
      /* ================================================================ *
       * "תזמון פרסום" — THE PANEL, AGAINST THE REFERENCE IMAGE.
       *
       * The owner called the image a binding specification rather than an
       * inspiration, and listed what to check by name: "✓ תזמון נמצא בתוך
       * הכרטיסייה ✓ מיקום זהה ✓ 7 ימי השבוע בשורה ✓ Multi Select ✓ שעת התחלה
       * ✓ שעת סיום ✓ 1–30 דקות ✓ Toggle ✓ סיכום תזמון ✓ Thumbnail נשאר
       * ✓ הבא בתור נשאר ✓ כפתורי הפעולה נשארו ✓ RTL תקין".
       *
       * Everything on that list that is a FACT ABOUT PIXELS is here; the rest
       * is in worker/test/campaign-schedule.test.ts, which drives the values.
       * ================================================================ */
      for (const card of withPanel) {
        const p = card.panel!;
        const where = `${width}px: card "${p.summary.slice(0, 24)}"`;

        /* "✓ תזמון נמצא בתוך הכרטיסייה" — and no part of it outside the
           card's own border, at any width. */
        assert.ok(p.inside, `${where}: the scheduling panel sticks out of the card`);
        assert.ok(p.width > 180, `${where}: the panel is only ${p.width}px wide`);

        /* "✓ מיקום זהה" — the order the brief writes out: under the head,
           above the actions. Measured as boxes rather than read off the
           source, because source order and visual order are two things in a
           grid and the whole layout below 440px is a grid. */
        assert.ok(p.aboveActions, `${where}: the panel is not above the card's action row`);

        /* "✓ 7 ימי השבוע בשורה" — seven of them, and ONE row. The reference
           draws א׳ ב׳ ג׳ ד׳ ה׳ ו׳ ש׳ on a single line and a week that wraps
           is a week that is read wrong. */
        assert.equal(p.chips, 7, `${where}: ${p.chips} day chips, not seven`);
        assert.equal(p.chipRows, 1, `${where}: the seven days wrapped onto ${p.chipRows} rows`);
        /* And all seven the same width: "יום שנבחר / יום שלא נבחר" differ by
           their fill, never by their size. */
        assert.ok(
          p.chipWidths.length <= 2 && Math.max(...p.chipWidths) - Math.min(...p.chipWidths) <= 1,
          `${where}: the day chips are different widths — ${p.chipWidths.join(', ')}px`,
        );

        /* "✓ Multi Select" — more than one lit at a time, which is the whole
           point and is not visible from a single chip. */
        assert.ok(p.lit >= 2 || p.lit === 0, `${where}: ${p.lit} day lit — a single-choice row would look exactly like this`);

        /*
         * ONE FIELD, NOT TWO — AND NOT THREE.
         *
         * It was two: the start hour and "הפרש בין פרסום לפרסום", after
         * "שעת סיום" was removed. On 07.11.2026 the gap field went too —
         * "יש להסיר לחלוטין מהממשק את השדה הישן: הפרש בין פרסומים. אין
         * להשאיר אותו במקום אחר ואין ליצור הגדרה כפולה" — and מצב פרסום חכם
         * took its place as three tappable cards.
         *
         * Still an equality and not a `<= 1`, for the same reason it always
         * was: a field creeping back in is exactly what this measures.
         */
        assert.equal(p.fields, 1, `${where}: ${p.fields} fields — the reference draws one, the start hour; neither "שעת סיום" nor the gap is one of them`);
        assert.equal(p.fieldRows, 1, `${where}: the field wrapped onto ${p.fieldRows} rows`);
        assert.ok(
          p.fieldWidths.length === 1,
          `${where}: the start-hour field is drawn at more than one width — ${p.fieldWidths.join(', ')}px`,
        );
        /*
         * ─── AND NO MODES AT ALL, SINCE 18.11.2026 ────────────────────────
         *
         *   "יש להעביר את בחירת מהירות הפרסום מלוח הבקרה אל מסך ההגדרות."
         *
         * This asserted three equal cards on one row inside this card's
         * scheduling block — the geometry claim the deleted two-field row used
         * to make. The picker moved to הגדרות ← מהירות פרסום, where it is four
         * cards and is measured at four widths by pace-cards.test.ts, so the
         * claim here inverts: an account setting may not also be chosen from a
         * list of rounds, and the 187px the block cost comes back to a card
         * the owner called too tall.
         *
         * The MODE IS STILL ON THIS CARD as a chip — see the `chips` count
         * above, which is unchanged and still pinned to one row.
         */
        assert.equal(p.modes, 0, `${where}: ${p.modes} publishing modes — the picker belongs to הגדרות now, not to a round`);

        /*
         * "✓ Toggle" — ONE now, and it is חזרה יומית's.
         *
         * RE-POINTED, NOT RELAXED. This counted two: the window's own switch
         * and the daily repeat's. The owner removed the first — "הכפתור של
         * התזמון פרסום מבלבל למה צריך אותו" — because it named a state
         * ("פעיל" / "ללא הגבלה") that no label could make readable, and the
         * seven day chips say the same thing by being lit. The repeat's
         * switch stays: it is a genuine on/off with no other expression.
         *
         * Still an equality and not a `<=`, for the reason the line above it
         * gives: the fault being guarded is a switch CREEPING BACK for a
         * setting the controls already express.
         */
        assert.equal(p.switches, 1, `${where}: ${p.switches} switches in the panel — only חזרה יומית has one; the window is expressed by its own day chips`);

        assert.equal(p.daysLabel.startsWith('ימי פרסום'), true, `${where}: the row of seven is not named "ימי פרסום" for a screen reader — "${p.daysLabel}"`);

        /*
         * ─── "הפרסום הבא" — the block the brief adds, where it asks for it ──
         *
         * "יש למקם את אזור הפרסום הבא מתחת להגדרות התזמון ולפני החזרה היומית."
         * Measured as boxes rather than read off the source: source order and
         * visual order are two different things, and the whole point of the
         * requirement is where the owner's eye lands.
         */
        assert.ok(p.nextPub, `${where}: no "הפרסום הבא" block on a card that has a schedule`);
        assert.ok(p.nextPubBelowFields, `${where}: the next publication is drawn ABOVE the timing fields, not under them`);
        assert.ok(
          p.nextPubText.startsWith('הפרסום הבא'),
          `${where}: the block does not lead with "הפרסום הבא" — "${p.nextPubText.slice(0, 40)}"`,
        );

        /*
         * "✓ סיכום תזמון" — AND ALL OF IT.
         *
         * The first version of this layout put the panel in a 250px column
         * beside the picture and the line came out "סיכום תזמון: א׳, ב׳, ג׳,
         * ד׳, ה׳ · …" — the days, and then nothing. A summary cut before its
         * hours is a summary of nothing, and the brief asks for the whole
         * sentence: days, window and interval.
         */
        assert.ok(!p.summaryClipped, `${where}: the summary line is cut off — "${p.summary}"`);
        /* The second alternative was "התזמון כבוי — …", which opened on the
           position of a switch. That switch is gone, so the sentence now
           opens on the consequence instead: "מפרסם בכל יום, בכל שעה | …". The
           requirement is unchanged — the line is one of exactly two shapes
           and never something improvised. */
        assert.ok(
          /^ימי פרסום:/.test(p.summary) || /^מפרסם בכל יום, בכל שעה/.test(p.summary),
          `${where}: the summary line says something else — "${p.summary}"`,
        );
        assert.ok(
          !/התזמון כבוי|ללא הגבלה/.test(p.summary),
          `${where}: the summary is naming the removed switch again — "${p.summary}"`,
        );
        /*
         * AND NO CLOSING HOUR IN IT. "אין להציג שעת סיום גם בשורת הסיכום."
         * The dash is what a range is written with, and its absence is the
         * cheapest way to state the requirement that cannot be satisfied by
         * accident.
         */
        assert.ok(!/–/.test(p.summary), `${where}: the summary still prints an hour range — "${p.summary}"`);
      }

      /*
       * THE CONTAINER QUERY, both sides of it, measured rather than assumed.
       *
       * Under 440px the panel takes the card's full width; at or above it the
       * panel sits in the content column beside the picture, which is the
       * reference's own arrangement. One number tells the two apart: whether
       * the panel is as wide as the card's content box.
       */
      const widest = Math.max(...withPanel.map((c) => c.panel!.width));
      const cardInner = seen.cards[0].width - 20; // the card's own p-2.5, both sides
      if (width < 440) {
        assert.ok(
          widest >= cardInner - 4,
          say(`the panel is ${widest}px inside a ${cardInner}px card — under 440 it takes the full width, or the seven chips are squeezed under 40px`),
        );
      }

      const tall = Math.max(...seen.cards.map((c) => c.height));
      console.log(
        `  ✓ ${width}px — tallest card ${tall}px, picture ${seen.cards[0].pictureShare}% and on the left,` +
          ` panel ${widest}px wide with 7 chips on one row, no overlap, no small target`,
      );
    }
  } finally {
    await browser.close();
  }
  console.log('campaign card measurement OK');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
