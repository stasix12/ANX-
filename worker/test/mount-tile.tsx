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
const VIDEO_URL = 'data:video/mp4;base64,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';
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
