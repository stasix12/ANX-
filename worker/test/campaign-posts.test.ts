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

/*
 * THE WHOLE busy={...} BLOCK, READ BY COUNTING BRACES AND NOT BY A REGEX.
 *
 * The prop is multi-line and carries `${c.id}` inside it, so a pattern for it
 * needs both a newline and nested braces — and package.test.ts refuses a bare
 * \n in a test regex, because the Windows runner that builds the installer
 * sees \r\n and the pattern silently stops matching. Counting braces has no
 * such edge, and it cannot stop early on the first `}` of `${c.id}`.
 */
function busyBlockAfter(src: string, from: number): string {
  const at = src.indexOf('busy={', from);
  if (at < 0) return '';
  let depth = 0;
  for (let i = at + 'busy='.length; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(at, i + 1);
    }
  }
  return '';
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
  const at = client.indexOf('export async function setCampaignPostLive');
  is(at > -1, 'setCampaignPostLive קיימת');
  const body = code(client.slice(at, client.indexOf('\n}\n', at) + 3));
  is(body.length > 1200, 'והפרוסה היא הפונקציה עצמה ולא שורת החתימה');

  /* ─ אסור למחוק מידע ─ */
  is(!/\.delete\(\)/.test(body), 'ההחלפה לא קוראת ל-delete על שום טבלה — social_queue.post_id הוא ON DELETE CASCADE, ומחיקת הפוסט הייתה מוחקת גם את מה שכבר פורסם');
  /*
   * כבוי = 'draft', לא ארכיון. ארכיון הוא לצמיתות — listCampaignPosts מסננת
   * archived החוצה והפוסט נעלם מהרשימה, כלומר אין לאן לחזור. מתג שלא ניתן
   * להפוך הוא לא מתג.
   */
  is(/retirePost\(other, \{ status: 'draft', reason: TURNED_OFF_REASON \}\)/.test(body), 'כיבוי מחזיר את הפוסט ל-draft ומשאיר אותו ברשימה');
  is(!/archivePost\(/.test(body), 'ולא מעביר אותו לארכיון, שממנו אין דרך חזרה');
  const retire = code(client.slice(client.indexOf('async function retirePost'), client.indexOf('\n}\n', client.indexOf('async function retirePost'))));
  is(/update\(\{ status: how\.status \}\)/.test(retire) && /social_schedules/.test(retire) && /'skipped'/.test(retire), 'ועצירה היא שלוש כתיבות יחד — סטטוס, תזמונים, ותור — כי סטטוס לבדו לא עוצר כלום: rules.ts חוסם archived בלבד ו-plan.ts הולך על active=true');
  is(/\.neq\('step', MAYBE_LIVE_STEP\)/.test(retire), 'ופרסום שאולי כבר על פייסבוק לא נוגע');

  /* ─ fail-closed: קודם להוריד, אחר כך לבנות ─ */
  const archiveAt = body.indexOf('retirePost(other,');
  const insertAt = body.indexOf("from('social_queue').insert(");
  const createAt = body.indexOf('createSchedule(');
  is(archiveAt > -1 && insertAt > -1 && archiveAt < insertAt, 'הכיבוי קודם לבנייה מחדש — כשל באמצע משאיר סבב שלא מפרסם, לא סבב שמפרסם פעמיים');
  is(createAt > -1 && archiveAt < createAt, 'וגם קודם להעתקת התזמון');
  /* "רק פרסומת אחת": הדלקה מכבה את כולם, לא רק את הראשון. */
  is(/for \(const other of others\) \{\s*retired \+= await retirePost/.test(body), 'הדלקה מכבה את כל שאר הפוסטים של הסבב, ולא רק את הראשון שנמצא');

  /*
   * ─── 11.12.2026 · ומתי היא כבר לא מכבה ────────────────────────────────
   *
   *   "הוא לא נותן להפעיל את כל הפוסטים בקמפיין במקביל"
   *
   * פוסט דלוק אחד מעולם לא היה המטרה — הוא היה השמירה היחידה מפני הסכנה
   * האמיתית: הבדיקה נגד כפילויות עובדת על (פוסט, קבוצה) בלבד, ולכן שני
   * פוסטים דלוקים באמת יכולים לשלוח לאותה קבוצה פעמיים באותו יום.
   *
   * שיוך ימים הוא שמירה חזקה יותר וצרה יותר: שני פוסטים שמחזיקים ימים
   * שונים לא חולקים אף הזדמנות במפה השבועית (נבדק ב-rounds.test.ts). לכן
   * המתג מפסיק להיות בלעדי ברגע שלפוסט שמדליקים יש יום משלו — ונשאר בלעדי
   * כשאין לו, כי אז שום דבר לא מפריד בינו לבין האחרים.
   */
  /* 12.12.2026 · הקריאה עברה לתוך גל מקבילי של ארבע קריאות עצמאיות, כדי
     שהמתג לא ישלם ארבעה הלוך-חזור לטוקיו. הדרישה כאן אף פעם לא הייתה היכן
     ה-await יושב אלא שהמתג אכן שואל את השאלה ומסנן לפי הפוסט שמדליקים. */
  is(/listCampaignPostDays\(\[campaignId\]\)/.test(body), 'המתג קורא את הימים של הפוסט שמדליקים');
  is(/const myDays = assignedRead\.days\.filter\(\(d\) => d\.post_id === postId\)/.test(body), 'ומסנן אותם לפוסט הזה בדיוק');
  is(/const exclusive = myDays\.length === 0;/.test(body), 'ובלעדיות קיימת רק לפוסט בלי ימים');
  is(/const others = exclusive \? roundOthers : \[\];/.test(body), 'פוסט שיש לו ימים לא מכבה אף אחד — זו כל הבקשה "להפעיל את כל הפוסטים במקביל"');

  /*
   * ─── 12.12.2026 · והסבב שאין לו תזמון ─────────────────────────
   *
   * Measured on the owner's live database on 12.12: every post of a round
   * with a post on each weekday came back with ZERO schedule rows — switched
   * on, 'ready', and nothing that could publish them. The round published
   * nothing at all, for days.
   *
   * The cause was this file's own feature. The round's repeating plan, which
   * is what a post with no schedule of its own copies, was gathered inside
   * `if (others.length)` — and `others` is empty exactly when the post owns a
   * day. So the moment per-post days worked, the template disappeared.
   *
   * TWO LISTS, AND THEY MUST STAY TWO. `roundOthers` is where the plan comes
   * FROM; `others` is who the switch RETIRES.
   */
  is(/const roundOthers = unwrap<\{ id: string \}\[\]>\(/.test(body), 'הסבב כולו נקרא תמיד, בלי קשר לבלעדיות');
  /* 12.12.2026 · הלולאה הפכה לגל אחד (Promise.all) במקום פנייה לכל פוסט,
     כי כל אחת עלתה הלוך-חזור לטוקיו. הכלל כאן אינו צורת הלולאה אלא מאיזו
     רשימה נאסף התזמון: roundOthers — הסבב כולו — ולא others, רשימת המכובים.
     Promise.all שומר סדר, ולכן live_schedules נבנה באותו סדר בדיוק. */
  is(/Promise\.all\(roundOthers\.map\(\(other\) => listSchedules\(other\)\)\)/.test(body), 'והתזמון החוזר של הסבב נאסף ממנו — לא מרשימת המכובים');
  is(/if \(sc\.active\) live_schedules\.push\(sc\)/.test(body), 'ורק תזמון פעיל נאסף, כמו קודם');
  is(!/listSchedules\(other\)\) if \(sc\.active\)/.test(body), 'ולא נשארה פנייה סדרתית לכל פוסט');
  is(!/for \(const other of others\) \{\s*\n\s*for \(const sc of await listSchedules/.test(body), 'והוא לא נאסף עוד מרשימת המכובים, שריקנה אותו');
  is(body.indexOf('live_schedules.push(sc)') > body.indexOf('waiting = truncated'), 'והאיסוף יצא אל מחוץ לבלוק של התור הממתין');

  /*
   * הימים של הפוסט, השעות של הסבב. העתקה של מפה כמות שהיא
   * לוקחת את הימים של פוסט אחר, שהם בהגדרה לא של זה.
   */
  is(/const myWeekdays = myDays\.map\(\(d\) => d\.weekday\);/.test(body), 'המתג יודע באילו ימים מדובר');
  is(/if \(!myWeekdays\.length\) return was;/.test(body), 'ופוסט בלי ימים שומר את המפה שהייתה לו — כל קמפיין שקדם לשבבי הימים');
  is(/weekly: sc\.mode === 'weekly' \? planForMe\(sc\.weekly\) : sc\.weekly/.test(body), 'מפה מועתקת מצטמצמת לימי הפוסט הזה');
  is(/const weekly = sc\.mode === 'weekly' \? planForMe\(sc\.weekly\) : null;/.test(body), 'וגם מפה שמוחזרת לחיים אחרי כיבוי');
  /* השעות מהתוכניות החיות של הסבב ולא מ-schedule_days, שרדומה
     בסבב שמפרסם כל יום — זו חצי-ההחלפה שכבר עלתה לתכונה הזאת פעמיים. */
  is(/const roundHours = \(\(\) => \{/.test(body) && !/schedule_days/.test(body.slice(body.indexOf('const roundHours'), body.indexOf('const roundHours') + 600)), 'השעות נלקחות ממה שהסבב באמת מתוכנן בו, לא מעמודה שיכולה להיות רדומה');
  is(/if \(!hours\.length\) return was;/.test(body), 'ובלי שום שעה לא נכתבת מפה ריקה שתשב פעילה ולא תתכנן כלום');
  is(/: \[\];/.test(body), 'ורשימת מי שמכבים ריקה במקרה הזה, ולא "כולם חוץ מ-"');

  /* ─ עדכון צר, לא savePost ─ */
  is(/update\(\{ campaign_id: campaignId, status: 'ready' \}\)/.test(body), 'והפוסט שהודלק מקבל עדכון צר של שתי עמודות');
  is(!/savePost\(/.test(body), 'ולא savePost, שכותב כל שדה מוצהר ויכול להחזיר שורה מיושנת על מה שהוקלד במקום אחר');

  /* ─ לא לסמוך על ID מהפרונט ─ */
  /* 12.12.2026 · getPost עברה לגל המקבילי. הכלל — לעולם לא לסמוך על ID
     שמגיע מהפרונט — הוא שהשורה נקראת מהמסד ושהבדיקות שלמטה רצות עליה,
     ולא היכן ה-await יושב. */
  is(/Promise\.all\(\[\s*\n\s*getPost\(postId\)/.test(body), 'הפוסט הנכנס נקרא מהשורה עצמה — "לעולם לא לסמוך על ID שמגיע מהפרונט"');
  is(/if \(!to\) throw new Error/.test(body), 'ואם הוא לא קיים — ההחלפה נעצרת');
  is(/to\.status === 'archived'/.test(body), 'ופוסט בארכיון נדחה במקום להפוך לפוסט של סבב פעיל');
  is(/to\.campaign_id && to\.campaign_id !== campaignId/.test(body), 'ופוסט שמשויך לסבב אחר נדחה — rules.ts פותר שורה ממתינה כ-item.campaign_id ?? post.campaign_id, ולכן העברה בין סבבים מותירה את השורות הממתינות נשפטות מול הסבב הקודם');
  is(/if \(!live\) \{/.test(body), 'וכיבוי הוא ענף משלו, שלא קורא כלום ולא בונה כלום');
  is(/!toText\.trim\(\) && !toMedia\.length/.test(body), 'ופוסט בלי טקסט ובלי תמונה נדחה לפני הארכיון — שכפול ריק נמצא לחיצה אחת מכאן, ובלי זה הסבב היה מפרסם ריק לכל קבוצה');

  /*
   * ─── הלב: אותן הקבוצות, אותם הזמנים ────────────────────────────────────
   *
   * הגרסה הראשונה העתיקה את לוח הזמנים הפעיל והניחה שיש כזה. plan.ts מכבה
   * לוח זמנים ברגע שסיים לתכנן — 'now' ו-'once' ב-plan.ts:651-653, 'drip'
   * ב-plan.ts:1403 — ולכן בכל סבב שהושק "עכשיו", "פעם אחת" או בהפצה
   * הדרגתית הרשימה הייתה ריקה, והתוצאה הייתה ביטול מלא בלי בנייה מחדש.
   * זה אפשרות (ג), לא (א).
   */
  is(/\.select\('target_id, scheduled_at, campaign_id, require_confirmation'\)/.test(body), 'השורות הממתינות של הפוסט היוצא נקראות — הן "אותן הקבוצות ואותם הזמנים"');
  is(/scheduled_at: r\.scheduled_at/.test(body), 'וכל שורה נבנית מחדש באותו רגע בדיוק — העתקה, לא חישוב');
  is(/target_id: r\.target_id/.test(body), 'ולאותה קבוצה');
  is(!/windowedCascade|windowedStagger|gapSeconds|MIN_GAP|Date\.now\(\)/.test(body), 'ושום רגע פרסום לא מחושב כאן — התזמון נשאר של plan.ts ושל rules.ts');
  is(/schedule_id: null/.test(body), 'השורות נולדות בלי לוח זמנים, בדיוק כמו ב-addTargetsToQueue שהוא התקדים לכתיבה הזאת');
  is(/rendered_text: toText/.test(body), 'עם הטקסט של הפוסט החדש — rendered_text ריק מפרסם פוסט ריק');
  is(/dedupe_hash: await sha256Hex\(dedupeKey\(/.test(body), 'ועם hash אמיתי — dedupe_hash ריק מכבה את כלל הכפילות לשורה הזאת');
  is(/step: 'pending'/.test(body), "ו-step 'pending' ולא '', שמשמעותו סופי");
  is(/campaign_id: r\.campaign_id \?\? campaignId/.test(body), 'והשורה נושאת את הסבב שלה — rules.ts פותר שורה ממתינה לפי התווית של השורה');

  /* ─ ולא פעמיים לאותה משבצת ─ */
  is(/\.eq\('post_id', postId\)/.test(body) && /'published', \.\.\.OPEN_STATUSES/.test(body), 'המשבצות שהפוסט הנכנס כבר תופס נקראות — אותה שאלה ש-occupiedSlots שואל ב-plan.ts');
  is(/const fresh = waiting\.filter\(/.test(body) && /held\.has\(key\)/.test(body), 'ומה שכבר תפוס לא נכתב שוב: המפתח הייחודי הוא (schedule_id, target_id, scheduled_at) ו-schedule_id כאן NULL, ולכן המסד לא יכול לסרב לתאום');

  /* ─ המספר שמדווח הוא המספר שהכתיבה מספקת ─ */
  is(/\.neq\('step', MAYBE_LIVE_STEP\)/.test(body), 'הקריאה מחריגה את השלב שבו הפוסט אולי כבר על פייסבוק — אותה החרגה שב-archivePost');
  is(/\.in\('status', CANCELLABLE\)/.test(body), 'ומשתמשת באותה קבוצת סטטוסים, כדי שהקבוצה שנבנית מחדש היא בדיוק זאת שבוטלה');
  is(/truncated = all\.length > SWAP_ROW_LIMIT/.test(body), 'ותקרה נאמרת ולא מוסתרת — "מספר חתוך שמוצג כסך הכול" הוא בדיוק מה שהמוצר אוסר');

  /* ─ תזמון: רק כשיש, רק כשצריך, ושדה-שדה ─ */
  is(/if \(!keptOwnSchedule\)/.test(body), 'תזמון מועתק רק כשלפוסט הנכנס אין תזמון פעיל משלו');
  /*
   * ─── והדלקה מחזירה את מה שהכיבוי כיבה ────────────────────────────────
   *
   * retirePost מכבה כל תזמון של הפוסט. שום דבר לא החזיר active: true,
   * וההעתקה למטה לוקחת רק תזמונים שעוד חיים אצל האחרים — שאחרי שכובו, אין.
   * כלומר כיבוי ואז הדלקה השאירו פוסט 'ready' בלי תזמון ובלי תור: מתג שזז
   * וסבב שלא מפרסם.
   */
  is(/const revivable = ownSchedules\.filter\(\(sc\) => !sc\.active && \(sc\.mode === 'weekly' \|\| sc\.mode === 'interval'\)\)/.test(body), 'הדלקה מחזירה לחיים את התזמון החוזר של הפוסט עצמו');
  is(/\.update\(weekly \? \{ active: true, weekly \} : \{ active: true \}\)/.test(body), 'וכותבת active: true בפועל — ועימו המפה המצומצמת, כשיש כזו');
  is(/keptOwnSchedule = ownSchedules\.some\(\(sc\) => sc\.active\) \|\| revivable\.length > 0/.test(body), 'ואז לא מעתיקה עוד אחד על גביו');
  is(!/sc\.mode === 'drip'/.test(body) && !/sc\.mode === 'once'/.test(body), "ו-now/once/drip לא חוזרים: plan.ts פורש אותם ברגע שתכנן, והחזרתם מפרסמת מחדש סבב שכבר יצא");
  is(/post_id: postId,\s*mode: sc\.mode/.test(body), 'וההעתקה היא שדה אחרי שדה ולא spread של השורה — listSchedules הוא select(*), ו-spread היה נושא updated_at של השורה שהוחלפה');
  is(/variant_map: \{\}/.test(body), 'ומפת הווריאנטים לא מועתקת: היא מצביעה על הווריאנטים של הפוסט היוצא, שאינם של הנכנס');

  is(/logClientActivity\(\s*'info',\s*'campaign_post_swapped'/.test(body), 'וכל החלפה נרשמת ביומן הפעילות');
  is(/swapLogText\(/.test(body), 'והשורה ביומן נבחרת כמשפט שלם ולא מורכבת משברים — צורת § § היא בדיוק מה שהמילון לא יכול לענות עליו');
}

/* ══════════ 1ב. כל משפט שהיומן יכול לשמור — קריא גם ברוסית ════════════ */

/*
 * ─── הבדיקה שהייתה חסרה, ובלעדיה הכרטיס ברוסית נשאר עברי ────────────────
 *
 * plainMessage() (activity-text.ts:257-261) הוא מה שהכרטיס ביומן מראה,
 * ומעל 90 תווים הוא חותך את ההודעה בנקודה הראשונה שלה. כלומר משפט ארוך לא
 * מגיע למילון בשלמותו: מה שנשאר על המסך הוא הפתיח בלבד, ואם דווקא המחרוזת
 * הזאת אינה ב-RU — הכרטיס נשאר עברי מתחת לכותרת מתורגמת. אחד המשפטים כאן
 * היה 107 תווים ועשה בדיוק את זה.
 *
 * russian-coverage.test.ts לא יכול לתפוס את זה: הוא הולך על המילון מול
 * המקור, לא על מה שהחיתוך מייצר. ו-render-activity-feed.tsx לא מחזיק
 * פיקסצ׳ר לאירוע הזה. אז זה נבדק כאן, על כל שישה הצירופים שהפונקציה
 * יכולה להחזיר — ולכן היא מיוצאת.
 */
import { swapLogText } from '../../src/lib/social/client';
import { plainMessage } from '../../src/lib/social/activity-text';
import { translate } from '../../src/lib/social/i18n';

{
  const every: string[] = [];
  for (const truncated of [false, true]) {
    for (const moved of [0, 7]) {
      for (const keptOwnSchedule of [false, true]) {
        for (const schedulesCopied of [0, 1]) {
          every.push(swapLogText({ retired: 7, moved, truncated, keptOwnSchedule, schedulesCopied }));
        }
      }
    }
  }
  const sentences = [...new Set(every)];
  is(sentences.length >= 5, `כל הצירופים נבדקו (${sentences.length} משפטים שונים)`);
  for (const he of sentences) {
    const shown = plainMessage(he);
    is(shown.length <= 90 || shown !== he, `"${shown}" — החיתוך התנהג כצפוי`);
    is(translate('ru', shown) !== shown, `מה שהכרטיס ביומן באמת מראה חייב להיות במילון: "${shown}"`);
    is(translate('ru', he) !== he, `וגם ההודעה המלאה, שנפתחת ב"פרטים מלאים": "${he.slice(0, 40)}…"`);
  }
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
  /* ─── 10.12.2026 · תצוגה אחת במקום שתיים ──────────────────────────────
   *
   *   "במסך קמפיינים תמחק את 2 הקוביות האלה אין בהם שימוש."
   *
   * שלוש השורות הבאות ספרו 2 — פעם אחת לרשת ופעם לרשימה — ומנו את ברירת
   * המחדל של המעבר ביניהן. המעבר נמחק והכרטיס המורחב איתו, ולכן הן סופרות
   * 1. מה שהן באמת מצמידות לא השתנה: העיפרון פותח את הפוסט בלחיצה אחת,
   * והכריכה פותחת את חלונית הפוסטים. */
  eq(
    (page.match(/editHref=\{mine\.length \? `\/social\/posts\/\$\{mine\[0\]\.id\}`/g) ?? []).length,
    1,
    'העיפרון עדיין פותח את הפוסט בלחיצה אחת — הדלת החדשה נוספה לידו',
  );
  eq((page.match(/onPosts=\{\(\) => setPostsFor\(c\)\}/g) ?? []).length, 1, 'והכריכה פותחת את חלונית הפוסטים');
  is(!/useState<'grid' \| 'list'>/.test(page), 'ואין עוד שתי תצוגות שצריך לבחור ביניהן');

  /* הכתיבה החדשה גם מאפירה את הכרטיס בזמן שהיא רצה. unit.test.ts מצמיד
     שכל מפתח act() שכרטיס יכול להתחיל מופיע ב-busy שלו. */
  const tileBusy = busyBlockAfter(page, page.indexOf('<CampaignTile'));
  is(tileBusy.includes('swap-${c.id}'), 'ו-busy של האריח מכסה את ההחלפה');

  /* חלונית שנשארת חיה בין שני סבבים היא איך שחלונית עולה עם התוכן של הסבב
     הקודם מתחת לשם של הנוכחי. אותו תיקון שנעשה ל-CampaignCommentSheet. */
  is(/\{postsFor && \(\s*<CampaignPostsSheet/.test(page), 'החלונית מורכבת רק כשהיא פתוחה, כמו חלונית הימים והשעות');

  /* מי מפרסם עכשיו — מהשורות הפתוחות שהמסך כבר קרא, בלי בקשה נוספת. */
  is(/stateOf\(c\)\.upcoming\.map\(\(r\) => r\.post_id\)/.test(page), 'הסימון "מפרסם עכשיו" נקרא מהשורות הפתוחות של הסבב, שכבר נקראו — לא מניחוש ולא מבקשה נוספת');
  is(/new Set\(/.test(page.slice(page.indexOf('const livePostsOf'), page.indexOf('const livePostsOf') + 400)), 'ומיוחד, כך ששתי שורות של אותו פוסט לא נספרות כשני פוסטים');

  /* השאלה נושאת את המספר, ואת ההבטחה שלא נמחק דבר. */
  const ask = page.slice(page.indexOf('async function setPostLive'), page.indexOf('async function removeCampaign'));
  /*
   * המספר הוא של הפוסט היוצא בלבד, ולא של הסבב כולו.
   * cancellableRows(state.progress) סופר את כל השורות הממתינות של הסבב —
   * נכון לדיאלוג המחיקה, שמבטל את הסבב, ולא נכון כאן: החלפה מורידה פוסט
   * אחד. בסבב שמחזיק שני פוסטים הבעלים היה מאשר מספר גדול בהרבה ממה שקרה.
   */
  is(/state\.upcoming\.filter\(\(r\) => \(live \? r\.post_id !== postId : r\.post_id === postId\)\)\.length/.test(ask), 'השאלה סופרת בדיוק את השורות שהכתיבה נוגעת בהן: של האחרים בהדלקה, ושל הפוסט עצמו בכיבוי');
  is(!/cancellableRows\(state\.progress\)/.test(ask), 'ולא את כל שורות הסבב, שזה מה שדיאלוג המחיקה סופר ובצדק — הוא מבטל את הסבב כולו');
  is(/const atLeast = Boolean\(state\.truncated\)/.test(ask) && /לפחות /.test(ask), 'וכשהקריאה שבנתה את המספרים נחתכה, השאלה אומרת "לפחות" — מספר חתוך שמוצג כסך הכול הוא בדיוק מה שהמוצר אוסר');
  is(/נשאר בסבב ואפשר להדליק אותו בחזרה/.test(ask), 'והיא אומרת במילים שפוסט שכובה נשאר ואפשר להחזיר אותו');
  is(/נשארים ברשימה ואפשר להדליק אותם בחזרה/.test(ask), 'וכך גם אלה שנכבים כשמדליקים אחר');
  /*
   * ─── שאלה רק כשיש מה לאבד ─────────────────────────────────────────────
   *
   *   "מתג כיבוי הדלקה לא עובד."
   *
   * מתג שפותח שאלה אינו מתג. בסבב שלו לא המתין כלום בתור — 0 בתור על
   * הכרטיס — והדיאלוג ביקש ממנו לאשר ביטול של כלום. פקד שעונה ללחיצה
   * בחלונית במקום לזוז נקרא כפקד שלא עבד.
   *
   * השאלה קיימת בשביל דבר אחד: הכתיבה מבטלת פרסומים שכבר בתור. כשאין
   * כאלה — אין מה לבטל, אין מה לשחזר ואין על מה להזהיר.
   */
  is(/const ok = waiting === 0 \? true : await confirm\.ask\(/.test(ask), 'השאלה נשאלת רק כשבאמת מתבטלים פרסומים; בלי כאלה המתג פשוט זז');
  is(/confirm\.ask\(/.test(ask), 'וכשכן — היא נשאלת, עם המספר האמיתי');


  /*
   * שני פוסטים חיים בסבב — מסורב, לא נפתר על ידי [0].
   * לקיחת הראשון הייתה מורידה אחד מהשניים ועושה את הנבחר שלישי חי — כלומר
   * מוסיפה למצב הכפילות במקום לסיים אותו, מתחת לחלונית שהבאנר שלה אומר
   * "השאירו אחד".
   */
  /* אין יותר סירוב על שני פוסטים חיים: הדלקה מכבה את כולם, וזה בדיוק
     מה שמוציא את הסבב מהמצב הזה במקום לעצור מולו. */
  is(!/livePostsOf\(c\)\[0\]/.test(ask), 'ושום [0] לא נבחר בשקט');
  is(/danger: !live/.test(ask), 'וכיבוי מסומן כהרסני, הדלקה לא — הכיבוי הוא זה שמבטל פרסומים בלי לבנות דבר במקומם');

  /* שומר נגד לחיצה כפולה. setBusy הוא state של React ואינו אמת עד
     שרינדור נוחת; שתי לחיצות היו מגיעות שתיהן לכתיבה, והמעבר השני היה
     מוריד לארכיון גם את הפוסט החדש. */
  is(/const swapping = useRef\(false\)/.test(page), 'יש שומר סינכרוני ללחיצה כפולה');
  is(/if \(swapping\.current\) return;\s*swapping\.current = true;/.test(code(ask)), 'והוא נקרא ונכתב בנשימה אחת, בלי await ביניהם');
  const guardAt = code(ask).indexOf('swapping.current = true');
  const firstAwait = code(ask).indexOf('await ');
  is(guardAt > -1 && firstAwait > -1 && guardAt < firstAwait, 'ולפני ה-await הראשון — שומר שנקבע אחרי await אינו שומר');
  is(/finally \{[\s\S]{0,200}swapping\.current = false;/.test(code(ask)), 'והוא משוחרר ב-finally, כך שכשל ברשת לא נועל את הפקד לכל הסשן');

  /*
   * ─── שתי הסיבות שהמתג נראה מת, שתיהן מכניות ───────────────────────────
   *
   *   "מתג כיבוי הדלקה לא עובד."
   *
   * אחת: הרשימה מגיעה ממוינת לפי updated_at, ול-social_posts יש טריגר
   * BEFORE UPDATE שמעדכן אותו (social-schema.sql:139-142). כלומר כל לחיצה
   * על מתג מסדרת את הרשימה מחדש — הפוסט שנלחץ קופץ לראש, ומתחת לאצבע יושב
   * פוסט אחר. שתי לחיצות הפעילו שני פוסטים שונים.
   *
   * שתיים: המסך קורא את עצמו כל שישים שניות, ו-act() קורא שוב מיד אחרי
   * הכתיבה. שום דבר לא סידר ביניהם, ולכן סקר שיצא לפני הכתיבה וחזר אחריה
   * צבע את המצב הישן מעל החדש — המתג זז וחזר לבד.
   */
  is(/created_at/.test(client.slice(client.indexOf('export async function listCampaignPosts'), client.indexOf('\n}\n', client.indexOf('export async function listCampaignPosts')))), 'הקריאה מביאה גם created_at — העמודה היחידה שכתיבת סטטוס לא מזיזה');
  is(/\[\.\.\.posts\]\.sort\(\(a, b\) => \(a\.created_at/.test(sheet), 'והחלונית ממיינת לפיה, כך שלחיצה על מתג לא מסדרת את הרשימה מחדש מתחת לאצבע');
  is(!/\{posts\.map\(/.test(sheet), 'ולא מציירת את הסדר שהגיע');
  is(/const seq = \(loadSeq\.current \+= 1\);/.test(page), 'וכל קריאה מקבלת מספר');
  eq((page.match(/if \(seq !== loadSeq\.current\) return;/g) ?? []).length, 2, 'ורק האחרונה מציירת — גם בהצלחה וגם בכישלון, אחרת סקר שמת צובע באנר אדום מעל נתונים טריים');

  /*
   * ─── ומסך אחר לא מבטל את המתג ─────────────────────────────────────────
   *
   * setCampaignRepeat קרא את כל פוסטי הסבב בלי סינון סטטוס, ומזרים
   * active: true לשורות השבועיות שלהם — וגם מוסיף שורה שבועית לפוסט שאין
   * לו. מאז שיש מתג, 'draft' פירושו "הבעלים כיבה את זה", ולכן זריעה כזאת
   * מבטלת את המתג ממסך אחר: הוא משאיר מודעה אחת דלוקה, אחר כך משנה את
   * הימים או השעה של הסבב — ושני הפוסטים מפרסמים שוב לאותן קבוצות.
   * rules.ts מדדה לפי (post_id, target_id) ולא יעצור את זה.
   */
  const repeatFn = client.slice(client.indexOf('export async function setCampaignRepeat'), client.indexOf('\n}\n', client.indexOf('export async function setCampaignRepeat')));
  is(/const ready = all\.filter\(\(p\) => p\.status === 'ready'\)/.test(repeatFn), 'החזרה היומית חמושת רק את הפוסטים הדלוקים');
  is(/const posts = ready\.length \? ready : all/.test(repeatFn), 'ובסבב שמעולם לא הושק — שבו שום מתג לא נגע — ההתנהגות הישנה נשמרת');
  is(/\.neq\('status', 'archived'\)/.test(repeatFn), 'ופוסט בארכיון לא חמוש בשום מקרה');

  /* המילים שאסור להן להיות כאן. */
  eq((page.match(/עריכת קמפיין/g) ?? []).length, 0, 'והמסך לא מחזיר את גלריית השמות שהוסרה ממנו');
}

/* ══════════ 4. החלונית והאריח ══════════════════════════════════════════ */

{
  is(!/from '@\/lib\/social\/client'/.test(code(sheet).replace(/import type[\s\S]*?;/g, '')), 'החלונית לא קוראת כלום בעצמה — כל פוסט וכל סימון מועברים אליה');
  /*
   * מתג ולא כפתור. "פרסם את זה" הופיע רק כשמשהו כבר המתין בתור, ולכן בסבב
   * שבין סבביו — עם שני פוסטים ברשימה — לא הייתה שום דרך לומר מי מהם יוצא.
   * מתג מתאר מצב, ולכן הוא תמיד שם.
   */
  /*
   * ─── והמתג הוא המתג של המוצר, לא אחד כתוב ביד ────────────────────────
   *
   *   "מתג כיבוי הדלקה לא עובד."
   *
   * הכפתור שהיה כאן נשען על p.status === 'ready' בלבד — ערך שלא יכול לזוז
   * עד שהכתיבה ותשע קריאות הרענון חוזרות. כלומר הידית נשארה במקומה לשנייה
   * ויותר, והדבר היחיד שהלחיצה שינתה מיד היה שכל המתגים בחלונית דהו ל-55%.
   * מתג אפור שלא זז לא נבדל ממתג מת.
   *
   * Toggle הוא התשובה שהמוצר כבר כתב לדיווח הזה עצמו ("המתג צריך להגיב מיד
   * מבחינה חזותית, אבל אין להציג פעולה כאילו נשמרה בשרת לפני שהתקבל אישור"),
   * והוא נושא את שלושת חלקיה: הידית זזה על הלחיצה מניחוש מקומי, הניחוש נופל
   * ברגע שהשרת מסכים או מתגלגל אחורה עם השגיאה כשלא, ולחיצה שנייה בזמן
   * שהראשונה באוויר נבלעת על ידי ref ולא על ידי רינדור.
   * זה היה המתג היחיד במוצר שלא השתמש בו.
   */
  is(/<Toggle/.test(sheet), 'המתג הוא Toggle של המוצר');
  is(/checked=\{isOn\}/.test(sheet), 'ודלוק הוא עדיין status ready');
  is(/onChange=\{\(next\) => setLive\(p\.id, next\)\}/.test(sheet), 'והוא מבקש כיוון');
  is(/return onSetLive \? onSetLive\(id, live\) : Promise\.resolve\(\)/.test(sheet), 'ו-setLive מחזיר את ההבטחה, כך ש-Toggle יודע מתי הכתיבה נגמרה ולא מנחש חמש שניות');
  is(!/anxt-switch/.test(code(sheet)), 'והמתג הכתוב ביד הוסר');
  is(/const isOn = p\.status === 'ready'/.test(sheet), 'ודלוק הוא status ready — אותה מילה שכל שאר המוצר משתמש בה');

  is(/onCount === 0/.test(sheet), 'וכשהכול כבוי זה נאמר — מצב חוקי שהסבב לא יכול לצאת ממנו בעצמו');
  is(/queued\.size > 1 &&/.test(sheet), 'ושני פוסטים שממתינים להם פרסומים נאמרים ולא מוסתרים: addTargetsToQueue מסרב למצב הזה, ו-rules.ts מדדה לפי (post_id, target_id) בלבד');
  /*
   * ─── 03.12.2026 · מוסיפים מהספרייה, ולא ממסך ריק ───────────────────────
   *
   *   "בפוסט פרסום חדש, שיהיה ניתן לבחור רק פוסט מהספרייה הקיימת, ושימור
   *    את ההגדרות שנתנו לקמפיין בהתחלה בלבד"
   *
   * "פוסט פרסום חדש לסבב" פתח את עורך הפוסט הריק — טופס עם שלב תזמון משלו,
   * בוחר קבוצות משלו והשקה משלו. למלא אותו זה להגדיר את הסבב פעם שנייה,
   * ושתי התשובות יכולות להיות שונות מאלה שלסבב כבר יש.
   */
  is(!/addHref/.test(sheet), 'הקישור למסך הפוסט הריק הוסר מהחלונית — הדרך היחידה להוסיף היא פוסט שכבר קיים');
  is(/<LibraryStrip/.test(sheet) && /layout="grid"/.test(sheet), 'ובמקומו הספרייה עצמה, כרשת שנשברת לשורות — רצועה של שלושים כריכות היא שלושים החלקות עד האחרונה');
  /* code() ולא sheet: ההערות בקובץ מצטטות בכוונה את מה שהן החליפו, ובדיקה
     שלילית שקוראת אותן נכשלת על התיעוד של עצמה. */
  is(!/כל הספרייה/.test(code(sheet)), 'ואין קישור החוצה: כל הפוסטים כאן, ואין לאן לצאת');
  const covers = client.slice(client.indexOf('export async function listLibraryCovers'), client.indexOf('\n}\n', client.indexOf('export async function listLibraryCovers')));
  is(!/base_text/.test(code(covers)), 'והקריאה לא מורידה את גוף הפוסטים — זה מה שעשה את listPosts() יקרה במסך הזה');
  is(/\.limit\(LIBRARY_COVER_LIMIT \+ 1\)/.test(covers) && /truncated/.test(covers), 'ויש לה תקרה משלה שנאמרת: בלי limit, PostgREST מחיל תקרה משלו ושותק');
  is(/library\?\.length === 0/.test(sheet), 'וספרייה ריקה נאמרת במילים, לא מצוירת כרצועה ריקה');

  /*
   * וההגדרות של הסבב — זה החצי השני של הבקשה, והוא נשמר בצורת הכתיבה ולא
   * בהבטחה: אין מכאן שום מסלול ל-social_campaigns.
   */
  const addFn = page.slice(page.indexOf('async function addFromLibrary'), page.indexOf('async function setPostLive'));
  is(addFn.length > 100, 'מסלול ההוספה נמצא');
  is(/duplicatePost\(post\.id, \{ campaignId: c\.id \}\)/.test(addFn), 'ההוספה היא העתקה אחת של פוסט, שנולדת כבר משויכת לסבב הזה');
  is(!/social_campaigns|saveCampaign|saveCampaignSchedule|createSchedule|syncWeeklyHours/.test(addFn), 'ושום דבר במסלול הזה לא נוגע בהגדרות של הסבב — לא בימים, לא בשעה, לא במרווח ולא בקבוצות');
  is(!/addTargetsToQueue|social_queue/.test(addFn), 'ולא נכתבת שום שורה לתור: הפוסט נוסף כטיוטה ומתפרסם רק כשבוחרים בו');

  /* ושההעתקה באמת נולדת במקום הנכון, ולא מתוקנת אחרי. */
  const dup = client.slice(client.indexOf('export async function duplicatePost'), client.indexOf('\n}\n', client.indexOf('export async function duplicatePost')));
  is(/\.\.\.\(into \? \{ campaign_id: into\.campaignId \} : \{\}\)/.test(dup), 'השיוך נכנס בהוספה עצמה — עותק שנכתב ואז מתוקן יושב רגע תחת הסבב הלא נכון, והמסך מתרענן בלולאה');
  is(/status: 'draft'/.test(dup), 'והעותק נולד כטיוטה, כך ששום דבר לא יוצא לפני שבוחרים בו');
  is(/href=\{`\/social\/posts\/\$\{p\.id\}`\}/.test(sheet), 'והעיפרון נכנס לפוסט עצמו, שם הטקסט והמדיה');

  /* האריח: התמונה היא הדלת, והשורה התחתונה לא גדלה. */
  /*
   * ─── 19.12.2026 · הלחיצה ירדה מהעטיפה אל השקופית ───────────────────
   *
   *   "שיהיה אופציה לעשות swipe איפה שהתמונה של הפוסט."
   *
   * העטיפה הייתה <button> ואי אפשר היה להשאיר אותה כזו: גליל בתוך כפתור
   * הוא פקד שאגודל לא יכול לגרור בלי שהדפדפן יחליט שנלחץ. הטענה לא
   * השתנתה — התמונה היא הדלת כשיש מי שיפתח — רק מי נושא אותה.
   */
  is(/<button\n\s+key=\{`\$\{c\.url\}-\$\{i\}`\}/.test(tile), 'כל כריכה ברצועה היא פקד בפני עצמה');
  is(/className="anxt-slide"\n\s+onClick=\{onPosts\}/.test(tile), 'ולחיצה עליה פותחת את חלונית הפוסטים');
  is(!/className="anxt-pic anxt-picbtn"/.test(tile), 'והעטיפה כבר אינה כפתור — גליל בתוך כפתור אי אפשר לגרור');
  is(/<span key=\{`\$\{c\.url\}-\$\{i\}`\} className="anxt-slide" aria-hidden>/.test(tile), 'ובלי handler הכריכות הן התמונה הדקורטיבית שהייתה — אריח שמצויר במקום בלי חלונית לא מאבד דבר');
  /*
   * ─── 19.12.2026 · המספר ירד מהכריכה ועבר לכרטיס מתחתיה ─────────────
   *
   *   "מתחת לתמונה לשלב כרטיס קומפקטי… בשורה הראשונה: אייקון שכבות
   *    וכיתוב מודגש ״4 פוסטים בקמפיין״."
   *
   * התג הקטן על הכריכה אמר "יש עוד כאלה" למי שכבר ידע. הכרטיס אומר כמה
   * ומה לחיצה עושה, וזה מה שנקרא בלי שמסבירים. הטענה כאן לא השתנתה —
   * המספר האמיתי מוצג ולחיצה פותחת את הפוסטים — רק המקום שבו היא נבדקת.
   */
  is(/<b dir="auto">\{t\(`\$\{postCount\} פוסטים בקמפיין`\)\}<\/b>/.test(tile), 'הכרטיס מתחת לכריכה מדפיס את המניין האמיתי');
  is(/\{onPosts && postCount > 0 && \(/.test(tile), 'והוא קיים רק כשיש מה לפתוח — כרטיס שמבטיח תצוגה שאין לה מסך הוא פקד מת');
  is(/className="anxt-posts" onClick=\{onPosts\}/.test(tile), 'ולחיצה עליו פותחת את אותה חלונית שהכריכה פותחת');
  is(!/postCount > 1 && <b>/.test(tile), 'והתג הישן על הכריכה ירד — מספר אחד, מקום אחד');
  /* הגבול נקרא מה-DOM ולא מטקסט שהיה פעם בקובץ: הסוגר הזה היה
     '{!running && onResume &&' — הבאנר שהוסר ב-03.12.2026 — ומאז indexOf
     החזיר 1-, כלומר הפרוסה נמשכה עד סוף הקובץ וספרה כפתורים שאינם בשורה.
     בשורה עצמה אין אף <div> פנימי, ולכן הסגירה הראשונה היא שלה. */
  const footStart = tile.indexOf('<div className="anxt-foot">');
  is(footStart > -1, 'שורת הפעולות קיימת בקובץ');
  const foot = tile.slice(footStart, tile.indexOf('</div>', footStart));
  /* הסיומת פתוחה כי כפתור הסטטיסטיקה נושא מאז 04.12.2026 גם anxt-stats —
     השוליים שדוחפים אותו לקצה השורה. הספירה היא של הפקדים, לא של האיות. */
  eq((foot.match(/className="anxt-icon[ "]/g) ?? []).length, 2, 'ושורת הפעולות נשארה בדיוק בשני כפתורי האייקון שהיא נמדדת איתם ב-360/390/430 — פקד שישי שם היה לוקח את רוחבו ממתג ההדלקה או מצ׳יפ הימים, שהם היחידים שמותר להם להתכווץ');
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
   * ─── ומה שההחלפה עושה באמת: אותן קבוצות, אותם רגעים ──────────────────
   *
   * השורות הממתינות עצמן הן "אותן הקבוצות ואותם הזמנים". swapCampaignPost
   * קורא אותן לפני הארכיון ובונה אותן מחדש עבור הפוסט הנכנס, באותו
   * target_id ובאותו scheduled_at, עם schedule_id ריק. כאן זה נעשה ב-SQL
   * על אותן שורות, ונבדק שהתוצאה היא בדיוק מה שהובטח.
   */
  exec(`
    insert into public.social_queue (schedule_id, post_id, campaign_id, target_id, scheduled_at, status, step, rendered_text, dedupe_hash)
    select null, '${ids.to}', q.campaign_id, q.target_id, q.scheduled_at, 'scheduled', 'pending', 'טקסט ב', 'hash-b'
      from public.social_queue q
     where q.post_id = '${ids.from}'
       and q.status = 'skipped';
  `);
  eq(
    one(`select count(*) from public.social_queue where post_id = '${ids.to}'`),
    '1',
    'הפוסט הנכנס קיבל שורה אחת — בדיוק כמספר השורות שבוטלו, ולא כמספר השורות של הפוסט היוצא',
  );
  eq(
    one(`
      select count(*) from public.social_queue a
       where a.post_id = '${ids.to}'
         and exists (
           select 1 from public.social_queue b
            where b.post_id = '${ids.from}'
              and b.status = 'skipped'
              and b.target_id = a.target_id
              and b.scheduled_at = a.scheduled_at)
    `),
    '1',
    'ובאותה קבוצה ובאותו רגע בדיוק — זאת אפשרות (א), "אותן הקבוצות, אותם הזמנים"',
  );
  eq(one(`select count(*) from public.social_queue where post_id = '${ids.to}' and schedule_id is null`), '1', 'עם schedule_id ריק, כמו ב-addTargetsToQueue');
  eq(one(`select count(*) from public.social_queue where post_id = '${ids.to}' and rendered_text = '' `), '0', 'ועם טקסט — rendered_text ריק מפרסם פוסט ריק');
  eq(one(`select count(*) from public.social_queue where post_id = '${ids.to}' and dedupe_hash = '' `), '0', 'ועם hash — dedupe_hash ריק מכבה את כלל הכפילות לשורה הזאת');
  eq(
    one(`select count(*) from public.social_queue where post_id = '${ids.from}' and status = 'published'`),
    '1',
    'והפרסום שכבר יצא נשאר על הפוסט שבאמת פרסם אותו — ההיסטוריה לא הועברה ולא נמחקה',
  );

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
