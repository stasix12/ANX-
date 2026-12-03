/*
 * ─── פוסטי הפרסום של הסבב: לבחור, להוסיף ולהחליף ──────────────────────────
 *
 *   "תוסיף לי אופציה מהירה אם לחצן להכנס ולערוך את הקמפיין שיהיה ניתן גם
 *    להוסיף פוסט פרסום אחר ולהחליף."
 *   "שיהיה ניתן גם לבחור פוסט אחר בתוך הקמפיין."
 *
 * מה היה לפני השינוי הזה: העיפרון על כרטיס הקמפיין פתח את `mine[0]` — הפוסט
 * של הסבב שנערך אחרון. בסבב עם פוסט אחד זה בדיוק נכון, ובסבב עם שלושה זה
 * ניחוש: שום דבר על המסך לא אמר באיזה מהשלושה מדובר, ולא הציע את השניים
 * האחרים. קמפיין יכול להחזיק כמה פוסטים (social_posts.campaign_id מצביע על
 * הסבב, ולכן הסבב מחזיק כמה שיש), duplicatePost כבר יוצר שני בלחיצה — ולא
 * הייתה דלת לשם מהמסך שהוא באמת מסתכל עליו.
 *
 * שלוש הבדיקות שהקובץ הזה קיים בשבילן, בסדר החשיבות:
 *
 *   1. ההחלפה לא מוחקת כלום. "אסור למחוק מידע" — ו-social_queue.post_id הוא
 *      ON DELETE CASCADE, כך שמחיקת שורת פוסט אחת מוחקת גם כל היסטוריית
 *      הפרסומים שלו. §5 מוכיח את הקסקייד על Postgres אמיתי, וגם שהמסלול
 *      שנבחר (ארכיון) משאיר כל שורה שכבר פורסמה במקומה.
 *   2. הסדר הוא fail-closed. קודם מורידים את הפוסט היוצא, ורק אחר כך בונים
 *      את התזמון לנכנס. ההפוך — ליצור ואז להיכשל — משאיר שני פוסטים חיים
 *      באותו סבב, וזה מצב שהמוצר מסרב לו במקום אחר (addTargetsToQueue) ושבו
 *      אותה קבוצה יכולה לקבל שני פרסומים, כי rules.ts מדדה לפי
 *      (post_id, target_id).
 *   3. מנוע הפרסום והתזמון לא נגעו. "מאד חשוב לא לגעת כלום חוץ מזה הפרסום של
 *      הפוסטים והתזמון סוף סוף מושלם" — ההחלפה קוראת לשלוש פונקציות קיימות
 *      (archivePost, createSchedule, ועדכון צר של שתי עמודות) ולא כותבת
 *      לתור, לא מחשבת רגע פרסום ולא נוגעת ב-plan.ts או ב-rules.ts.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let checks = 0;
const is = (cond: unknown, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};
const eq = <T>(got: T, want: T, what: string) => {
  checks += 1;
  assert.deepEqual(got, want, `${what} — התקבל ${JSON.stringify(got)}`);
};

const src = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
/* ההערות בקוד הזה מצטטות בכוונה את מה שהן החליפו, ולכן בדיקה שלילית חייבת
   לקרוא קוד בלבד. אותו כלל כמו ב-settings-stick.test.ts. */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

const client = src('src/lib/social/client.ts');
const page = src('src/app/social/campaigns/page.tsx');
const sheet = src('src/components/social/CampaignPostsSheet.tsx');
const tile = src('src/components/social/CampaignTile.tsx');
const card = src('src/components/social/CampaignCard.tsx');

/* ══════════ 1. הכתיבה עצמה: swapCampaignPost ═══════════════════════════ */

{
  const at = client.indexOf('export async function swapCampaignPost');
  is(at > -1, 'swapCampaignPost קיימת');
  const body = code(client.slice(at, client.indexOf('\n}\n', at) + 3));
  is(body.length > 800, 'והפרוסה היא הפונקציה עצמה ולא שורת החתימה');

  /* ─ אסור למחוק מידע ─ */
  is(!/\.delete\(\)/.test(body), 'ההחלפה לא קוראת ל-delete על שום טבלה — social_queue.post_id הוא ON DELETE CASCADE, ומחיקת הפוסט הייתה מוחקת גם את מה שכבר פורסם');
  is(/await archivePost\(fromPostId\)/.test(body), 'הפוסט היוצא מועבר לארכיון דרך הפונקציה הקיימת, לא דרך כתיבה חדשה שתסטה ממנה');

  /* ─ fail-closed: קודם להוריד, אחר כך לבנות ─ */
  const archiveAt = body.indexOf('archivePost(fromPostId)');
  const createAt = body.indexOf('createSchedule(');
  is(archiveAt > -1 && createAt > -1 && archiveAt < createAt, 'הארכיון קודם ליצירת התזמון — כשל באמצע משאיר סבב שלא מפרסם, לא סבב שמפרסם פעמיים');

  /* ─ עדכון צר, לא savePost ─ */
  is(/update\(\{ campaign_id: campaignId, status: 'ready' \}\)/.test(body), 'הפוסט הנכנס מקבל עדכון צר של שתי עמודות');
  is(!/savePost\(/.test(body), 'ולא savePost, שכותב כל שדה מוצהר ויכול להחזיר שורה מיושנת על מה שהוקלד במקום אחר');

  /* ─ לא לסמוך על ID מהפרונט ─ */
  is(/from\('social_posts'\)\s*\.select\('id, campaign_id, status'\)\s*\.eq\('id', toPostId\)/.test(body.replace(/\s+/g, ' ').replace(/ \./g, '\n.').replace(/\n/g, '\n      ')) || /\.select\('id, campaign_id, status'\)/.test(body), 'הפוסט הנכנס נקרא מהשורה — "לעולם לא לסמוך על ID שמגיע מהפרונט"');
  is(/to\.status === 'archived'/.test(body), 'ופוסט בארכיון נדחה במקום להפוך לפוסט של סבב פעיל');
  is(/to\.campaign_id && to\.campaign_id !== campaignId/.test(body), 'ופוסט שמשויך לסבב אחר נדחה — rules.ts פותר שורה ממתינה כ-item.campaign_id ?? post.campaign_id, ולכן העברה בין סבבים מותירה את השורות הממתינות נשפטות מול הסבב הקודם');
  is(/fromPostId === toPostId/.test(body), 'והחלפה של פוסט בעצמו נדחית');

  /* ─ המספר שמדווח הוא המספר שהכתיבה מספקת ─ */
  is(/\.neq\('step', MAYBE_LIVE_STEP\)/.test(body), 'הספירה מחריגה את השלב שבו הפוסט אולי כבר על פייסבוק — אותה החרגה שב-archivePost');
  is(/\.in\('status', CANCELLABLE\)/.test(body), 'ומשתמשת באותה קבוצת סטטוסים, כדי שהמספר שהמסך מדווח יהיה המספר שבוטל בפועל');

  /* ─ תזמון כפול לא נוצר ─ */
  is(/if \(!keptOwnSchedule\)/.test(body), 'תזמון מועתק רק כשלפוסט הנכנס אין תזמון פעיל משלו — העתקה על גבי תזמון קיים הייתה מתכננת את אותן קבוצות פעמיים');

  /* ─ שום חשבון זמנים כאן ─ */
  is(!/scheduled_at/.test(body), 'ההחלפה לא מחשבת ולא כותבת שום רגע פרסום — התכנון נשאר של plan.ts');
  is(!/from\('social_queue'\)\s*[\s\S]{0,80}\.update\(/.test(body), 'והיא לא כותבת לתור בעצמה; ההורדה של השורות הממתינות היא של archivePost');
  is(/logClientActivity\(\s*'info',\s*'campaign_post_swapped'/.test(body), 'וכל החלפה נרשמת ביומן הפעילות עם המספרים האמיתיים');
}

/* ══════════ 2. הקריאה שהבוחר מצייר ממנה ════════════════════════════════ */

{
  const at = client.indexOf('export async function listCampaignPosts');
  const fn = client.slice(at, client.indexOf('\n}\n', at) + 3);
  is(/title/.test(fn) && /status/.test(fn), 'listCampaignPosts מביאה כותרת וסטטוס — בלעדיהם הדבר היחיד שהבדיל בין שני פוסטים של אותו סבב היה התמונה הממוזערת, ושתי טיוטות של אותה מודעה חולקות אותה');
  is(!/base_text/.test(code(fn)), 'ובכל זאת לא את גוף הפוסט — זה מה שעשה את הקריאה הזאת יקרה במסך הזה מלכתחילה');
  is(/\.order\('updated_at', \{ ascending: false \}\)/.test(fn), 'והסדר לא זז: הוא מה שקובע איזה פוסט העיפרון פותח');
}

/* ══════════ 3. המסך: דלת חדשה, ולא מסלול קיים שהוסב ═══════════════════ */

{
  /* העיפרון לא נגע. "אופציה מהירה" לא יכולה להאריך את מסלול העריכה הקיים
     בלחיצה נוספת, ו-progress-contradiction.test.ts מצמיד את הביטוי הזה
     כמחרוזת מילולית בשני מקומות. */
  eq(
    (page.match(/editHref=\{mine\.length \? `\/social\/posts\/\$\{mine\[0\]\.id\}`/g) ?? []).length,
    2,
    'העיפרון בשתי התצוגות עדיין פותח את הפוסט בלחיצה אחת — הדלת החדשה נוספה לידו',
  );
  eq((page.match(/onPosts=\{\(\) => setPostsFor\(c\)\}/g) ?? []).length, 2, 'ושתי התצוגות — הרשת והרשימה — פותחות את אותה חלונית');

  /* הרשת היא מה שנפתח כברירת מחדל, ולכן היא זאת שהוא באמת ילחץ עליה. */
  is(/useState<'grid' \| 'list'>\('grid'\)/.test(page), 'הרשת היא ברירת המחדל של המסך, ולכן הפקד של האריח הוא זה שנלחץ בפועל');

  /* הכתיבה החדשה גם מאפירה את הכרטיס בזמן שהיא רצה. unit.test.ts מצמיד
     שכל מפתח act() שכרטיס יכול להתחיל מופיע ב-busy שלו. */
  const cardBusy = /busy=\{([^}]*\}[^}]*)*\}/.exec(page.slice(page.indexOf('<CampaignCard')))?.[0] ?? '';
  is(cardBusy.includes('swap-${c.id}'), 'ו-busy של הכרטיס מכסה את ההחלפה');
  const tileBusy = /busy=\{([^}]*\}[^}]*)*\}/.exec(page.slice(page.indexOf('<CampaignTile')))?.[0] ?? '';
  is(tileBusy.includes('swap-${c.id}'), 'וכך גם busy של האריח');

  /* חלונית שנשארת חיה בין שני סבבים היא איך שחלונית עולה עם התוכן של הסבב
     הקודם מתחת לשם של הנוכחי. אותו תיקון שנעשה ל-CampaignCommentSheet. */
  is(/\{postsFor && \(\s*<CampaignPostsSheet/.test(page), 'החלונית מורכבת רק כשהיא פתוחה, כמו חלונית הימים והשעות');

  /* מי מפרסם עכשיו — מהשורות הפתוחות שהמסך כבר קרא, בלי בקשה נוספת. */
  is(/stateOf\(c\)\.upcoming\.map\(\(r\) => r\.post_id\)/.test(page), 'הסימון "מפרסם עכשיו" נקרא מהשורות הפתוחות של הסבב, שכבר נקראו — לא מניחוש ולא מבקשה נוספת');
  is(/new Set\(/.test(page.slice(page.indexOf('const livePostsOf'), page.indexOf('const livePostsOf') + 400)), 'ומיוחד, כך ששתי שורות של אותו פוסט לא נספרות כשני פוסטים');

  /* השאלה נושאת את המספר, ואת ההבטחה שלא נמחק דבר. */
  const ask = page.slice(page.indexOf('async function swapPost'), page.indexOf('async function swapPost') + 4200);
  is(/cancellableRows\(state\.progress\)/.test(ask), 'השאלה סופרת באותה פונקציה שדיאלוג המחיקה במסך הזה סופר בה, ולכן המספר בשאלה הוא המספר שהכתיבה מספקת');
  is(/יועבר לארכיון ולא יימחק/.test(ask), 'והיא אומרת במילים שהפוסט הקודם לא נמחק');
  is(/confirm\.ask\(/.test(ask), 'ושום החלפה לא קורית בלי אישור על המסך');

  /* שומר נגד לחיצה כפולה. setBusy הוא state של React ואינו אמת עד
     שרינדור נוחת; שתי לחיצות היו מגיעות שתיהן לכתיבה, והמעבר השני היה
     מוריד לארכיון גם את הפוסט החדש. */
  is(/const swapping = useRef\(false\)/.test(page), 'יש שומר סינכרוני ללחיצה כפולה');
  is(/if \(swapping\.current\) return;\s*swapping\.current = true;/.test(code(ask)), 'והוא נקרא ונכתב בנשימה אחת, בלי await ביניהם');
  const guardAt = code(ask).indexOf('swapping.current = true');
  const firstAwait = code(ask).indexOf('await ');
  is(guardAt > -1 && firstAwait > -1 && guardAt < firstAwait, 'ולפני ה-await הראשון — שומר שנקבע אחרי await אינו שומר');
  is(/finally \{[\s\S]{0,200}swapping\.current = false;/.test(code(ask)), 'והוא משוחרר ב-finally, כך שכשל ברשת לא נועל את הפקד לכל הסשן');

  /* המילים שאסור להן להיות כאן. */
  eq((page.match(/עריכת קמפיין/g) ?? []).length, 0, 'והמסך לא מחזיר את גלריית השמות שהוסרה ממנו');
}

/* ══════════ 4. החלונית והאריח ══════════════════════════════════════════ */

{
  is(!/from '@\/lib\/social\/client'/.test(code(sheet).replace(/import type[\s\S]*?;/g, '')), 'החלונית לא קוראת כלום בעצמה — כל פוסט וכל סימון מועברים אליה');
  is(/const canSwap = Boolean\(onSwap\) && live\.size > 0/.test(sheet), 'והיא לא מציעה החלפה כשאין מה להחליף — כפתור שאינו יכול לפעול הוא בדיוק מה שהמוצר אוסר');
  is(/live\.size > 1 &&/.test(sheet), 'ושני פוסטים חיים באותו סבב נאמרים ולא מוסתרים: addTargetsToQueue מסרב למצב הזה, ו-rules.ts מדדה לפי (post_id, target_id) בלבד');
  is(/href=\{addHref\}/.test(sheet), 'ו"פוסט פרסום חדש לסבב" הולך למסלול ?campaign= שהכרטיס כבר משתמש בו');
  is(/href=\{`\/social\/posts\/\$\{p\.id\}`\}/.test(sheet), 'ו"ערוך" נכנס לפוסט עצמו, שם הטקסט והמדיה');

  /* האריח: התמונה היא הדלת, והשורה התחתונה לא גדלה. */
  is(/className="anxt-pic anxt-picbtn"/.test(tile), 'כריכת הקמפיין היא הפקד, כשיש מי שיפתח');
  is(/\{onPosts \? \(/.test(tile) && /<span className="anxt-pic" aria-hidden>/.test(tile), 'ובלי handler היא התמונה הדקורטיבית שהייתה — אריח שמצויר במקום בלי חלונית לא מאבד דבר');
  is(/postCount > 1 && <b>\{postCount\}<\/b>/.test(tile), 'והמספר על הכריכה מופיע משניים ומעלה, כי בסבב עם פוסט אחד אין מה לספור');
  const foot = tile.slice(tile.indexOf('<div className="anxt-foot">'), tile.indexOf('{!running && onResume &&'));
  eq((foot.match(/className="anxt-icon"/g) ?? []).length, 2, 'ושורת הפעולות נשארה בדיוק בשני כפתורי האייקון שהיא נמדדת איתם ב-360/390/430 — פקד שישי שם היה לוקח את רוחבו מצ׳יפ הימים, שהוא היחיד שמותר לו להתכווץ');
  is(!/anxt-picbtn/.test(foot), 'והדלת החדשה אינה בשורה הזאת בכלל');

  /* הכרטיס: שורה בתפריט, ולא פקד על התמונה שלו — התמונה הזאת היא כבר
     קישור לסבב, ו-campaign-card.test.ts מפיל כל פקד שחופף אותה. */
  is(/onPosts \? \[\{ label: 'פוסטי הפרסום של הסבב'/.test(card), 'בכרטיס זאת שורה בתפריט ה-⋯, ליד "הוסף פוסט"');
  is(/onPosts\?: \(\) => void;/.test(card), 'והיא נשענת על handler, כך שכרטיס בלי אחד אינו מצייר שורה מתה');
}

/* ══════════ 5. ועל Postgres אמיתי: מה שמחיקה הייתה עושה ════════════════ */

import { applySchema, available, exec, one, skip } from './db/harness';

if (!available()) {
  skip('campaign posts');
  console.log(`campaign posts — ${checks} assertions over the source (the database section SKIPPED)`);
} else {
  applySchema(new URL('../../', import.meta.url).pathname);

  const ids = {
    camp: '11111111-1111-4111-8111-111111111111',
    from: '22222222-2222-4222-8222-222222222222',
    to: '33333333-3333-4333-8333-333333333333',
    target: '44444444-4444-4444-8444-444444444444',
  };
  exec(`
    delete from public.social_queue where post_id in ('${ids.from}', '${ids.to}');
    delete from public.social_schedules where post_id in ('${ids.from}', '${ids.to}');
    delete from public.social_posts where id in ('${ids.from}', '${ids.to}');
    delete from public.social_campaigns where id = '${ids.camp}';
    delete from public.social_targets where id = '${ids.target}';

    insert into public.social_campaigns (id, name) values ('${ids.camp}', 'סבב בדיקה להחלפת פוסט');
    insert into public.social_posts (id, campaign_id, title, base_text, status)
      values ('${ids.from}', '${ids.camp}', 'המודעה היוצאת', 'טקסט א', 'ready'),
             ('${ids.to}',   '${ids.camp}', 'המודעה הנכנסת', 'טקסט ב', 'draft');
    insert into public.social_targets (id, name, url, channel) values ('${ids.target}', 'קבוצת בדיקה', 'https://example.com/g/1', 'facebook_group_manual');

    -- אחת שכבר פורסמה (היסטוריה), ואחת שממתינה.
    insert into public.social_queue (post_id, campaign_id, target_id, scheduled_at, status, step)
      values ('${ids.from}', '${ids.camp}', '${ids.target}', now() - interval '1 day', 'published', ''),
             ('${ids.from}', '${ids.camp}', '${ids.target}', now() + interval '1 hour', 'scheduled', 'pending');
  `);

  eq(one(`select count(*) from public.social_queue where post_id = '${ids.from}'`), '2', 'שתי שורות תור לפוסט היוצא: אחת שפורסמה ואחת שממתינה');

  /*
   * ─── המסלול שנבחר: ארכיון ─────────────────────────────────────────────
   * אותן שלוש כתיבות של archivePost, באותו סדר ועם אותם מסננים.
   */
  exec(`
    update public.social_posts set status = 'archived' where id = '${ids.from}';
    update public.social_schedules set active = false where post_id = '${ids.from}';
    update public.social_queue
       set status = 'skipped', step = '', skip_reason = 'הפוסט הועבר לארכיון'
     where post_id = '${ids.from}'
       and step <> 'submitted'
       and status in ('scheduled', 'paused', 'manual_pending', 'needs_attention', 'awaiting_confirmation');
  `);
  eq(one(`select count(*) from public.social_queue where post_id = '${ids.from}' and status = 'published'`), '1', 'הארכיון השאיר את מה שכבר פורסם במקומו — "אסור למחוק מידע"');
  eq(one(`select count(*) from public.social_queue where post_id = '${ids.from}' and status = 'skipped'`), '1', 'וביטל בדיוק את מה שהמתין');
  eq(one(`select count(*) from public.social_queue where post_id = '${ids.from}'`), '2', 'ושתי השורות עדיין קיימות — שום דבר לא נמחק');

  /*
   * ─── ומה שמחיקה הייתה עושה, על אותן שורות ─────────────────────────────
   * זאת הסיבה ש-§1 מצמיד "אין delete": social_queue.post_id הוא ON DELETE
   * CASCADE, ולכן מחיקת שורת הפוסט מוחקת גם את הפרסום שכבר יצא — בלי שדבר
   * יאדים.
   */
  exec(`delete from public.social_posts where id = '${ids.from}'`);
  eq(one(`select count(*) from public.social_queue where post_id = '${ids.from}'`), '0', 'מחיקת הפוסט הייתה מוחקת גם את הפרסום שכבר יצא — הקסקייד אמיתי, ולכן ההחלפה חייבת לא למחוק');

  exec(`
    delete from public.social_queue where post_id in ('${ids.from}', '${ids.to}');
    delete from public.social_schedules where post_id in ('${ids.from}', '${ids.to}');
    delete from public.social_posts where id in ('${ids.from}', '${ids.to}');
    delete from public.social_campaigns where id = '${ids.camp}';
    delete from public.social_targets where id = '${ids.target}';
  `);
  console.log(`campaign posts OK — ${checks} assertions, including the cascade proved on a real Postgres`);
}
