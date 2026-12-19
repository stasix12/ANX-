/*
 * THE COMPACT GRID, MOUNTED FOR REAL — the entry point campaign-tile.test.ts
 * bundles. Inside the repo, not a temp dir, so esbuild can resolve React.
 *
 * FOUR CAMPAIGNS, because that is the brief's own number — "ארבעה קמפיינים
 * מוצגים במקביל" — and because the reference draws four: three publishing and
 * one held, with the held one carrying the way back.
 */
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import { CampaignTile } from '@/components/social/CampaignTile';
import { CampaignHoursSheet } from '@/components/social/CampaignHoursSheet';
import type { CampaignState } from '@/lib/social/campaign';
import type { Campaign } from '@/lib/social/types';

const progress = (published: number, total: number, scheduled: number) => ({
  total,
  published,
  failed: 0,
  skipped: 0,
  scheduled,
  running: 0,
  manual: 0,
  finished: published,
});

/*
 * ─── 12.12.2026 · וכמה קבוצות קיבלו ─────────────────────────────
 *
 * `publishedGroups` is optional and every fixture above leaves it out, which
 * is deliberate: that is a database without v38's columns, where the tile
 * must fall back to the row pair rather than draw an empty bar. The one
 * fixture that passes it is the one that proves the bar counts GROUPS.
 */
const state = (
  s: CampaignState['state'],
  published: number,
  total: number,
  scheduled: number,
  targets: number,
  publishedGroups?: number,
): CampaignState =>
  ({
    progress: progress(published, total, scheduled),
    state: s,
    truncated: false,
    targetCount: targets,
    ...(publishedGroups == null ? {} : { publishedTargetCount: publishedGroups, publishedTargetCountIsWhole: true }),
    upcoming: [],
  }) as unknown as CampaignState;

/*
 * ─── 10.12.2026 · לפיקסצ׳ר יש עכשיו status, כי המתג קורא אותו ────────────
 *
 *   "בדף קמפיינים שהקמפיין מסיים לפרסם להיום, המתג כבר לא בירוק למרות
 *    שהקמפיין פעיל."
 *
 * Every campaign here was `{ id, name }` and nothing else, so `status` was
 * undefined on all six and no measurement could tell an active campaign from
 * a paused one. The switch reads that field now — it is the only field the
 * control writes — and a fixture without it would draw six dead switches and
 * assert them.
 */
const campaign = (
  id: string,
  name: string,
  status: Campaign['status'] = 'active',
  /* repeat_enabled, because the switch asks campaignFinished() whether a
     finished round comes back tomorrow. Undefined here reads as OFF
     (readRepeat: `c?.repeat_enabled === true`), which is a real state and
     fixture f is drawn in it on purpose. */
  repeat = true,
): Campaign => ({ id, name, status, repeat_enabled: repeat }) as unknown as Campaign;

const FIXTURES = [
  /*
   * HIS OWN TWO CAMPAIGNS, AS THE SCREENSHOT SHOWED THEM. 57 groups with two
   * posts is 114 queue rows and 68 of them had published; the tile drew
   * "68 / 114" beside "57 קבוצות" — "למה רשום כאן 0/160 והקמפיין
   * למטה 68/114, בקמפיין הראשון יש 40 קבוצות סה״כ ובשני 57". Those 68
   * rows reached 40 distinct groups, so the pair a customer reads is 40 / 57.
   */
  { c: campaign('g', 'פרסומת רוסים לספות'), ordinal: 36, st: state('running', 68, 114, 0, 57, 40), days: [0, 1, 2, 3, 4, 5, 6] },
  { c: campaign('a', 'ניקוי ספות - באר שבע'), ordinal: 24, st: state('running', 170, 250, 80, 12), days: [0, 1, 2, 3, 4, 5, 6] },
  { c: campaign('b', 'ניקוי מזרנים - דרום'), ordinal: 23, st: state('running', 105, 250, 145, 18), days: [0, 1, 2, 3, 4, 5, 6] },
  /* SCHEDULING NEVER TURNED ON, which is the DEFAULT a campaign is born
     with: readSchedule() returns enabled:false until the owner opens the
     sheet, and the chip then prints "לא נבחרו ימים" with "בכל שעה" beside it
     — the longest pair the control ever shows, and the one the other three
     fixtures never produced. The chip was measured empty at every phone
     width while all four of them said "כל יום". */
  { c: campaign('c', 'ניקוי מזגנים', 'paused'), ordinal: 22, st: state('paused', 250, 250, 0, 15), days: [0, 1, 2, 3, 4, 5, 6], off: true },
  {
    /* A LONG NAME ON PURPOSE. Two tiles to a row on a 360px phone is the
       narrowest box on this screen, and a name is the one thing in it the
       owner writes himself. */
    c: campaign('d', 'ניקוי רכב ומושבים - באר שבע והסביבה'),
    ordinal: 21,
    st: state('running', 65, 250, 185, 9),
    /* SIX DAYS THAT ARE NOT A RUN, which is the reference's own set and the
       longest the chip ever prints: daysText() collapses א׳…ו׳ into the range
       "א׳-ו׳" (5 characters) and leaves א׳,ב׳,ג׳,ד׳,ה׳,ש׳ as the full list
       (17). The fixtures all used ranges or "כל יום", which is why a chip
       with no room to print them measured green. */
    days: [0, 1, 2, 3, 4, 6],
  },
  /*
   * ─── A ROUND THAT ENDED, WHICH THIS FIXTURE NEVER HAD ──────────────────
   *
   * Four campaigns and not one of them 'completed', so the tile's whole
   * finished branch — the words, the fill and the tick — was asserted
   * against a state the file never produced. 26.11.2026 changed all three
   * of them and every assertion here went on passing.
   *
   * 248 of 250 with two groups left out is the owner's own shape: a round
   * that reached its end having lost a little, which is exactly the case the
   * badge was told to stop grading.
   */
  { c: campaign('e', 'פרסומת רוסית לספות'), ordinal: 20, st: state('completed', 248, 250, 0, 14), days: [0, 1, 2, 3, 4, 5, 6] },
  /*
   * AND THE ONE ENDING THAT MAY NOT CLAIM IT COMPLETED. Nothing published at
   * all is not a round that finished badly, and a green tick over it would
   * say the opposite of what happened.
   */
  { c: campaign('f', 'סבב שלא יצא ממנו כלום', 'active', false), ordinal: 19, st: state('completed', 0, 60, 0, 11), days: [0, 1, 2, 3, 4, 5, 6] },
];

/*
 * ?s=sheet DRIVES THE REAL SHEET, with a save that records what it was
 * handed and resolves — so the test can press the days, press a preset,
 * press "שמור שינויים" and read back exactly what would have gone to the
 * database, without a database.
 */
declare global {
  interface Window { __saved?: unknown; __closed?: boolean }
}

function SheetHarness() {
  const [open, setOpen] = useState(true);
  return (
    <CampaignHoursSheet
      open={open}
      onClose={() => {
        window.__closed = true;
        setOpen(false);
      }}
      campaignName="ניקוי ספות - באר שבע"
      schedule={{ enabled: true, days: [0, 1, 2], start: '08:00', gapSeconds: 90 } as never}
      onSave={async (next) => {
        window.__saved = next;
      }}
    />
  );
}

/*
 * ─── כריכות אמיתיות, כי "לבן" הוא בדיוק מה שנשבר ─────────────────────────
 *
 *   "שיניתי פוסט בפרסומת רוסים למה הריבוע צבוע בלבן ולא בתמונה של / סרטון
 *    שמתפרסם"                                               03.12.2026
 *
 * האריח צויר כאן תמיד עם media={null}, כלומר עם ה-placeholder בלבד — ולכן
 * שום מדידה לא ראתה מעולם סרטון על כרטיס קמפיין, וה-<video> בלי #t=0.1 צבע
 * ריבוע לבן אצל הבעלים בלי שאף בדיקה תאדים. עכשיו אחד מהפיקסצ׳רים נושא
 * סרטון אמיתי (mp4 בן ארבעה קילובייט, נוצר ב-ffmpeg) ואחד תמונה אמיתית,
 * ושניהם נמדדים בכל ארבעת הרוחבים.
 */
/*
 * ─── WEBM/VP8, NOT H.264 — SO THE ASSERTION CAN ACTUALLY RUN ──────────────
 *
 * campaign-tile.test.ts asserts that every video cover on the page has a REAL
 * frame (videoWidth > 0), because a cover that decodes to nothing is the white
 * square the owner photographed. That assertion was failing on CI, and not for
 * any reason in the component: the workflow installs playwright@1.49.0's
 * chromium, which is the open-source build and ships NO H.264 decoder, so an
 * mp4 fixture paints zero frames there no matter how long anything waits for
 * it. Measured, not guessed — canPlayType on the two browsers:
 *
 *             h264        vp8/vp9
 *   local     probably    probably
 *   CI        (none)      probably
 *
 * So the whole claim had been silently unenforced on CI since the video
 * fixture landed on 03.12, and `suite` was red on it long before the swipe
 * work came near this file.
 *
 * VP8 in WebM decodes in both builds, and the component branches on
 * `kind: 'video'` rather than on a container or an extension — so the fixture
 * proves exactly the same thing about coverNode(), everywhere. 771 bytes, one
 * second of flat colour at 64x64, generated with ffmpeg; the mp4 it replaces
 * was ten kilobytes of base64 that no runner could read.
 */
const VIDEO_URL = 'data:video/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAALTEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggEeTbuMU6uEHFO7a1OsggK97AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAwV0GNTGF2ZjYwLjE2LjEwMESJiECPQAAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYhEdn91zZq/FpyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAX14QDgibCBQLqBQJqBAhJUw2f8c3OgY8CAZ8iaRaOHRU5DT0RFUkSHjUxhdmY2MC4xNi4xMDBzc9ZjwItjxYhEdn91zZq/FmfIoUWjh0VOQ09ERVJEh5RMYXZjNjAuMzEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDEuMDAwMDAwMDAwAB9DtnVBGOeBAKO7gQAAgBADAJ0BKkAAQAAARwiFhYiFhIgCAgJ08luYZ4Y6QmAKqwD++7ArXFzZEUf/Z3f/9O7//p3f3vijloEAZADRAQABEBAAGAAYWC/0AAiOgACjloEAyADRAQABEBAAGAAYWC/0AAiOgACjloEBLADRAQABEBAAGAAYWC/0AAiOgACjloEBkADRAQABEBAAGAAYWC/0AAiOgACjloEB9ADRAQABEBAAGAAYWC/0AAiOgACjloECWADRAQABEBAAGAAYWC/0AAiOgACjloECvADRAQABEBAUYABhYL/QACI6AACjloEDIADRAQABEBAAGAAYWC/0AAiOgACjloEDhADRAQABEBAAGAAYWC/0AAiOgAAcU7trkbuPs4EAt4r3gQHxggGf8IED';
const IMAGE_URL =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="#15803d"/></svg>');

/** The cover each fixture carries: a video, an image, and nothing. */
function coverFor(i: number): { url: string; kind: 'image' | 'video' } | null {
  if (i === 0) return { url: VIDEO_URL, kind: 'video' };
  /*
   * ─── 19.12.2026 · פנים לכל אריח שיש לו תמונות ──────────────────────────
   *
   * עד כאן הוחזר null מ-i=2 ומעלה, וזה תיאר מצב שהמסך האמיתי לא יכול
   * לייצר: campaigns/page.tsx בוחר את הפנים ב-posts.find(p => p.media?.length),
   * כלומר לפוסט הראשי תמיד יש תמונה כשיש תמונה לאיזשהו פוסט. אריח עם שתי
   * כריכות ובלי פנים היה סופר שתי שקופיות לקמפיין של שלושה פוסטים, והפיל
   * את "נקודת ניווט לכל פוסט" על ה-fixture ולא על הרכיב.
   */
  return { url: IMAGE_URL, kind: 'image' };
}

/*
 * ─── 19.12.2026 · הערימה, בכל מצב שהיא יכולה להיות בו ──────────────────
 *
 * The sheets behind the face, per fixture, so the measured suite sees every
 * shape the brief names and not only the full one:
 *
 *   i=0  two sheets  — the deepest stack the component draws
 *   i=1  one sheet   — a run with exactly two posts
 *   i=2  none        — "כאשר קיים פוסט אחד בלבד, אין להציג שכבות נוספות"
 *   i=3  one sheet with no picture of its own — paper, not a hole
 */
const BLUE =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="#1d4ed8"/></svg>');
const AMBER =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="#b45309"/></svg>');

function coversFor(i: number): { url: string; kind: 'image' | 'video' }[] {
  /* postCount is i+1 in the grid below, so the sheets never outnumber the
     posts they stand for — a fixture that lied about that would have hidden
     the one-post case the brief singles out. */
  if (i === 0) return [];
  if (i === 1) return [{ url: BLUE, kind: 'image' }];
  if (i === 2) return [{ url: BLUE, kind: 'image' }, { url: AMBER, kind: 'image' }];
  /* Three covers from i=3 up — with the face that is four pictures, so the
     swipe has something to swipe through and the dots have a fourth to light;
     the strip is only a strip past two.
     *
     * ─── 19.12.2026 · ONE cover video on the page, not four ───────────────
     *
     * Every tile from i=3 up used to carry the mp4, which put five videos on
     * one page. The CI runner's Chromium would not decode five at once: four
     * of them never reached HAVE_METADATA, videoWidth stayed 0, and the suite
     * failed on "the browser really has a frame for each one" — twice, the
     * second time even after the measurement was made to wait for metadata,
     * because the metadata was never coming.
     *
     * That is a limit on concurrent decoders in a constrained container, not
     * a fault in the tile. So the fixture stops asking for five, and the
     * assertion stays exactly as strict as it was: EVERY video on the page
     * must have a real frame and a play mark over it. The video branch of
     * coverNode() is still measured inside the strip, which is the thing the
     * swipe added — it is measured once instead of four times. */
  if (i === 3) return [{ url: AMBER, kind: 'image' }, { url: VIDEO_URL, kind: 'video' }, { url: BLUE, kind: 'image' }];
  return [{ url: AMBER, kind: 'image' }, { url: BLUE, kind: 'image' }, { url: AMBER, kind: 'image' }];
}

const root = createRoot(document.getElementById('root') as HTMLElement);

if (new URLSearchParams(location.search).get('s') === 'sheet') {
  root.render(
    <div className="social-theme">
      <SheetHarness />
    </div>,
  );
} else {
  root.render(
  <div className="social-theme" style={{ padding: 10 }}>
    {/* ONE CARD TO A ROW, the page's own grid — see the note on the compact
        view in campaigns/page.tsx. */}
    <div className="grid grid-cols-1 gap-2.5 xl:grid-cols-2 [&>*]:min-w-0">
      {FIXTURES.map((f, i) => (
        <CampaignTile
          key={f.c.id}
          campaign={f.c}
          ordinal={f.ordinal}
          state={f.st}
          media={coverFor(i)}
          covers={coversFor(i)}
          groups={f.st.targetCount}
          schedule={{ enabled: !(f as { off?: boolean }).off, days: f.days, start: '08:00', gapSeconds: 90 } as never}
          pace="medium"
          onPause={() => undefined}
          onResume={() => undefined}
          editHref="/social/posts/new"
          statsHref={`/social/campaigns/${f.c.id}`}
          /* THE ⋯ CARRIES THE TOOLS THE EXPANDED CARD USED TO CARRY
             (10.12.2026). Four rows here rather than the page's eight: the
             measurement is of the trigger in the card's corner and of the
             sheet opening, and a row that only calls a stub proves nothing
             extra by being eight. The danger row IS here, because it is the
             one that renders in another colour. */
          actions={[
            { label: 'פוסטי הפרסום של הסבב', onSelect: () => undefined },
            { label: 'הגדרות תור מתקדמות', onSelect: () => undefined },
            { label: 'שכפל קמפיין', onSelect: () => undefined },
            { label: 'מחק קמפיין', onSelect: () => undefined, danger: true },
          ]}
          onHours={() => undefined}
          /*
           * ─── THE COVER IS A CONTROL NOW, SO IT IS MEASURED AS ONE ───────
           *
           * "שיהיה ניתן גם לבחור פוסט אחר בתוך הקמפיין" — the picture opens
           * the run's posts. Passed on every fixture, so the 40px floor, the
           * "no control left its tile" sweep and the four width passes all
           * cover it; without the handler the tile draws the decorative span
           * it drew before and the new control would be measured nowhere.
           *
           * THE COUNT VARIES ACROSS THE SIX on purpose: the corner badge
           * prints a number only from two up, so the fixture set has to hold
           * a run with one post (badge: glyph alone) and runs with several
           * (glyph and a figure) for both shapes to be drawn at all four
           * widths.
           */
          onPosts={() => undefined}
          postCount={i + 1}
        />
      ))}
    </div>
  </div>,
  );
}
