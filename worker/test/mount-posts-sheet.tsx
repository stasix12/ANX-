/*
 * ─── הבוחר של פוסטי הסבב, מורכב באמת ──────────────────────────────────────
 *
 * נקודת הכניסה ש-campaign-posts-view.test.ts אורז. בתוך המאגר, לא בתיקייה
 * זמנית, כדי ש-esbuild יוכל לפתור את React — אותה סיבה שבגללה mount-tile.tsx
 * יושב כאן.
 *
 * ארבעה פוסטים, כי זה המצב שהחלונית נבנתה בשבילו: סבב שמחזיק יותר מאחד,
 * שאחד מהם הוא זה שבתור, ושלשניים אין תמונה. סבב עם פוסט אחד לא היה מראה
 * שום כפתור החלפה, ולכן לא היה מודד את מה שנוסף.
 */
import { createRoot } from 'react-dom/client';
import { setLang } from '@/lib/social/i18n';
import { CampaignPostsSheet } from '@/components/social/CampaignPostsSheet';
import type { CampaignPostDay, CampaignPostSummary } from '@/lib/social/client';

const post = (id: string, title: string, status: 'draft' | 'ready', withMedia: boolean): CampaignPostSummary => ({
  id,
  campaign_id: 'c1',
  title,
  status,
  media: withMedia
    ? ([{ kind: 'image', url: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#1f6feb"/></svg>') }] as CampaignPostSummary['media'])
    : ([] as CampaignPostSummary['media']),
  updated_at: '2026-12-01T08:00:00.000Z',
  /* created_at ממש לא בסדר ה-updated_at, בכוונה: החלונית ממיינת לפיו, ואם
     היא בטעות תמיין לפי updated_at הסדר שייצא כאן יהיה הפוך והבדיקה תיפול. */
  created_at: `2026-11-0${id.replace('p', '')}T08:00:00.000Z`,
});

const POSTS = [
  post('p1', 'ניקוי ספות — מודעה ראשית', 'ready', true),
  post('p2', 'ניקוי ספות — גרסה קצרה', 'draft', false),
  post('p3', '', 'draft', true),
  post('p4', 'מבצע סוף שנה', 'draft', false),
];

const params = new URLSearchParams(location.search);
/*
 * ─── 11.12.2026 · ימי הסבב ושיוכי הפוסטים ──────────────────────────────
 *
 * "?s=days" מצייר את מה שהרפרנס מצייר: חמישה ימי פעילות, שלושה פוסטים
 * ולכל אחד הימים שלו — כולל יום שתפוס בידי פוסט אחר, שהוא המצב היחיד שבו
 * המנעול מופיע. בלי הפרמטר הזה אין שום שיוך, וזה המצב של כל קמפיין קיים
 * ברגע שהקוד עולה: הכרטיס מצויר, הרצועות ריקות, וההתנהגות לא משתנה.
 */
const withDays = params.get('s') === 'days';
const always = params.get('s') === 'always';
const many = params.get('s') === 'many';
const emptyLibrary = params.get('s') === 'empty';
/* כולם כבויים — מצב חוקי שהסבב לא יכול לצאת ממנו בעצמו, ולכן נאמר במילים. */
const allOff = params.get('s') === 'off';
/* רוסית דרך אותו מתג שהמוצר משתמש בו — החלונית עצמה לא יודעת על שפות, היא
   קוראת ל-t() כמו כל מסך אחר. setLang לפני ה-render, כך שהמעבר אינו תלוי
   ב-bootLang ובהידרציה. */
if (params.get('lang') === 'ru') setLang('ru');

declare global {
  // eslint-disable-next-line no-var
  var __swapped: string | undefined;
  // eslint-disable-next-line no-var
  var __addedPost: string | undefined;
  /* ─── 11.12.2026 ─── מה נשמר, ואיזה יום נלחץ. */
  var __daysSaved: string | undefined;
  var __dayPicked: string | undefined;
}

/*
 * ─── הספרייה שהחלונית מציעה להוסיף ממנה ─────────────────────────────────
 *
 *   "בפוסט פרסום חדש, שיהיה ניתן לבחור רק פוסט מהספרייה הקיימת"
 *
 * שלושה פוסטים: אחד עם תמונה, אחד עם סרטון ואחד בלי מדיה בכלל — שלושת
 * המצבים ש-LibraryStrip מצייר, כדי שכל אחד מהם יימדד ברוחב ובשפה.
 * "?s=empty" מצייר ספרייה ריקה, שהיא תשובה אמיתית בחשבון חדש.
 */
const IMAGE_URL =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="#15803d"/></svg>');
const VIDEO_URL = 'data:video/mp4;base64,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';

const LIBRARY = [
  { id: 'L1', title: 'ניקוי ספות — מבצע', media: [{ kind: 'image', url: IMAGE_URL }], updated_at: '2026-12-01T08:00:00.000Z' },
  { id: 'L2', title: 'סרטון לפני ואחרי', media: [{ kind: 'video', url: VIDEO_URL }], updated_at: '2026-12-01T07:00:00.000Z' },
  { id: 'L3', title: '', media: [], updated_at: '2026-12-01T06:00:00.000Z' },
  /* ושבעה נוספים, כי "כל הפוסטים שיש" הוא עכשיו רשת שנשברת לשורות —
     שלושה פריטים לא היו מודדים שורה שנייה בכלל. */
  { id: 'L4', title: 'מזגנים — קיץ', media: [{ kind: 'image', url: IMAGE_URL }], updated_at: '2026-12-01T05:00:00.000Z' },
  { id: 'L5', title: 'שטיחים', media: [], updated_at: '2026-12-01T04:00:00.000Z' },
  { id: 'L6', title: 'ניקוי ספות — גרסה ארוכה עם שם ממש ארוך', media: [{ kind: 'image', url: IMAGE_URL }], updated_at: '2026-12-01T03:00:00.000Z' },
  { id: 'L7', title: 'מבצע חורף', media: [{ kind: 'video', url: VIDEO_URL }], updated_at: '2026-12-01T02:00:00.000Z' },
  { id: 'L8', title: 'ריפודים', media: [{ kind: 'image', url: IMAGE_URL }], updated_at: '2026-12-01T01:00:00.000Z' },
  { id: 'L9', title: '', media: [], updated_at: '2026-12-01T00:00:00.000Z' },
  { id: 'L10', title: 'פינות ישיבה', media: [{ kind: 'image', url: IMAGE_URL }], updated_at: '2026-11-30T23:00:00.000Z' },
] as unknown as import('@/lib/social/client').LibraryCover[];

const root = createRoot(document.getElementById('root') as HTMLElement);
root.render(
  <div className="social-theme">
    <CampaignPostsSheet
      open
      onClose={() => undefined}
      campaignName="קמפיין ערד"
      posts={allOff ? POSTS.map((p) => ({ ...p, status: 'draft' as const })) : POSTS}
      /*
       * חמישה ימי פעילות — א׳ עד ה׳ — בדיוק כמו ברפרנס, ולכן ו׳ ו-ש׳
       * מצוירים אבל לא ניתנים לשיוך.
       *
       * "?s=always" הוא הסבב של הבעלים עצמו: מפרסם בכל יום, ולכן
       * schedule_enabled כבוי והימים השמורים לידו אינרטיים. זה המצב שבו
       * המסך סירב לכל לחיצה — "לא נותן לי לבחור כמה ברצף ולסמן ימים" —
       * ולכן הוא מצויר כאן ונמדד.
       */
      schedule={
        always
          ? { enabled: false, days: [0, 1, 2, 3, 4], start: '08:00', gapSeconds: 600 }
          : { enabled: true, days: [0, 1, 2, 3, 4], start: '08:00', gapSeconds: 600 }
      }
      onScheduleChange={async (next) => {
        globalThis.__daysSaved = next.days.join(',');
      }}
      postDays={
        withDays
          ? ([
              { campaign_id: 'c1', weekday: 0, post_id: 'p1' },
              { campaign_id: 'c1', weekday: 2, post_id: 'p1' },
              { campaign_id: 'c1', weekday: 1, post_id: 'p2' },
              { campaign_id: 'c1', weekday: 3, post_id: 'p2' },
              { campaign_id: 'c1', weekday: 4, post_id: 'p3' },
            ] as CampaignPostDay[])
          : []
      }
      onSetPostDay={async (postId, weekday, on) => {
        globalThis.__dayPicked = `${postId}:${weekday}:${on ? 'on' : 'off'}`;
      }}
      /* אחד בתור — המצב הרגיל; שניים — האזהרה שהמוצר מסרב לה במקום אחר. */
      livePostIds={many ? ['p1', 'p2'] : ['p1']}
      library={emptyLibrary ? [] : LIBRARY}
      onAdd={async (p) => {
        globalThis.__addedPost = p.id;
      }}
      /* מה באמת נלחץ — כדי שהבדיקה תוכל להוכיח שהכפתור מפעיל את ההחלפה
         של הפוסט שהוא יושב עליו, ולא של אחר. */
      onSetLive={async (id, live) => {
        globalThis.__swapped = `${id}:${live ? 'on' : 'off'}`;
      }}
    />
  </div>,
);
