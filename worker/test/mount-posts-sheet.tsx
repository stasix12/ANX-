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
import type { CampaignPostSummary } from '@/lib/social/client';

const post = (id: string, title: string, status: 'draft' | 'ready', withMedia: boolean): CampaignPostSummary => ({
  id,
  campaign_id: 'c1',
  title,
  status,
  media: withMedia
    ? ([{ kind: 'image', url: 'data:image/svg+xml;utf8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="#1f6feb"/></svg>') }] as CampaignPostSummary['media'])
    : ([] as CampaignPostSummary['media']),
  updated_at: '2026-12-01T08:00:00.000Z',
});

const POSTS = [
  post('p1', 'ניקוי ספות — מודעה ראשית', 'ready', true),
  post('p2', 'ניקוי ספות — גרסה קצרה', 'ready', false),
  post('p3', '', 'draft', true),
  post('p4', 'מבצע סוף שנה', 'draft', false),
];

const params = new URLSearchParams(location.search);
const many = params.get('s') === 'many';
/* רוסית דרך אותו מתג שהמוצר משתמש בו — החלונית עצמה לא יודעת על שפות, היא
   קוראת ל-t() כמו כל מסך אחר. setLang לפני ה-render, כך שהמעבר אינו תלוי
   ב-bootLang ובהידרציה. */
if (params.get('lang') === 'ru') setLang('ru');

declare global {
  // eslint-disable-next-line no-var
  var __swapped: string | undefined;
}

const root = createRoot(document.getElementById('root') as HTMLElement);
root.render(
  <div className="social-theme">
    <CampaignPostsSheet
      open
      onClose={() => undefined}
      campaignName="קמפיין ערד"
      posts={POSTS}
      /* אחד בתור — המצב הרגיל; שניים — האזהרה שהמוצר מסרב לה במקום אחר. */
      livePostIds={many ? ['p1', 'p2'] : ['p1']}
      addHref="/social/posts/new?campaign=c1"
      /* מה באמת נלחץ — כדי שהבדיקה תוכל להוכיח שהכפתור מפעיל את ההחלפה
         של הפוסט שהוא יושב עליו, ולא של אחר. */
      onSwap={async (id) => {
        globalThis.__swapped = id;
      }}
    />
  </div>,
);
