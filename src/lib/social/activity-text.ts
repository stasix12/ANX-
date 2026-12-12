import type { ActivityEntry } from './types';

/**
 * WHAT A LOG ROW SAYS TO A PERSON, as opposed to what it says to me.
 *
 * The owner, reading their own dashboard:
 *
 *   "אני לא רוצה לראות יותר טקסטים טכניים ארוכים כמו facebook/selectors.ts"
 *
 * They were reading this, on the main screen of a business tool, between two
 * publications:
 *
 *   באר שבע ביחד ❤️ : ניסיון 2 לפרסום נכשל. לא מצאתי את תיבת "כתבו משהו…"
 *   בקבוצה. ייתכן שאין הרשאת פרסום או ש-Facebook שינתה את הממשק
 *   (facebook/selectors.ts). המערכת תנסה שוב ב-27.09.2026, 18:51.
 *
 * Every word of that is true and most of it is addressed to whoever maintains
 * the selectors. The file name is meaningless to the person it is shown to,
 * and it is the part that makes the line look like something has gone
 * seriously wrong when the system is in fact handling it.
 *
 * NOTHING HERE CHANGES WHAT IS STORED. This is a pure function over a row the
 * caller already has — no column, no write, no second source. The original
 * `message`, the raw `event` and the whole of `meta` stay exactly as they are
 * in social_activity_log and are shown in full behind "פרטים מלאים" on the
 * activity screen. A log you cannot read in full is not a log.
 *
 * The same discipline as activityKind() beside it: one decision, one place, so
 * the dashboard card and the activity screen cannot drift into calling the
 * same event two different things.
 */
export type ActivityText = {
  /** A short headline. Always present, always Hebrew, never a file path. */
  title: string;
  /** One plain line under it. '' when the title already says everything. */
  detail: string;
  /** The group or post this is about, when the writer stamped one. */
  subject: string;
};

/**
 * The headline per event.
 *
 * Built from the writers — the same source activityKind()'s map is built from
 * — so an event that is emitted has a name a person can read. An event that is
 * not here falls through to its level, which is why adding a writer does not
 * require editing this file before its rows make sense.
 */
const TITLE: Record<string, string> = {
  // Went out.
  published: 'פורסם פוסט',
  quick_published: 'פורסם פוסט',
  group_share_resolved: 'נמצא קישור לקבוצה',
  run_adopted_queue: 'הסבב אימץ פרסומים קיימים',
  worker_started: 'המחשב התחבר',
  worker_self_update: 'התוכנה עודכנה לגרסה חדשה',
  targets_synced: 'סונכרנו דפי פייסבוק',
  /* One headline for every outcome, because the sentence underneath already
     says which one it was — "הצטרפנו לקבוצה", "ממתינה לאישור מנהל", "פייסבוק
     הגביל". A headline per outcome would be seven labels saying what the line
     below them says better. */
  group_join: 'הצטרפות לקבוצה',

  // Did not.
  publish_failed: 'פרסום נכשל',
  publish_unrecorded: 'פורסם, אבל לא נרשם',
  needs_attention: 'פרסום דורש טיפול',
  worker_error: 'תקלה בתוכנה שבמחשב',
  browser_start_failed: 'הדפדפן לא נפתח',
  picture_upload_failed: 'תמונות קבוצות לא נשמרו',
  plan_failed: 'תכנון הסבב נכשל',
  /* מכוון לבעל המערכת ולא למפתח: "לא נשמר" הוא מה שקרה, והשורה עצמה נושאת
     את שם העדכון ואת שני המספרים. */
  claim_failed: 'לא הצלחנו לקחת פרסום מהתור',
  write_failed: 'עדכון לא נשמר במסד הנתונים',
  write_partial: 'עדכון נשמר חלקית',
  /* הכותרת היא התשובה לשאלה שהוא בא לשאול — "אז מה קרה עם הפוסט הזה?" */
  submitted_verified_live: 'נבדק בקבוצה — הפוסט עלה',
  verify_read_failed: 'בדיקת הפרסומים הממתינים נכשלה',
  rate_limited: 'פייסבוק הגביל את קצב הפרסום',
  rate_limit_cleared: 'ההקפאה הסתיימה — הפרסום חזר',
  /* הכותרת היא התשובה לשאלה שהוא בא לשאול — "למה לא יצא כלום
     עשר דקות?" — ולא לשם המשתנה שהחזיק את התור. השורה עצמה נושאת
     את ההודעה שנוקתה ואת מספר הדקות. */
  attention_expired: 'הפרסום נעצר וחזר לפעול לבד',
  /* שום דבר לא נהרס — וזה חצי הכותרת, כי זו השאלה הראשונה שהוא ישאל. */
  leave_failed: 'היציאה מהקבוצה לא הושלמה — הקבוצה לא שונתה',
  /* הכותרת אומרת מה קרה ולא מה שם המנגנון. השורה עצמה נושאת את שעת החזרה. */
  /* NO NUMBER HERE. This title is a constant, so it cannot follow a ceiling
     that moves — it still read "100" on the day the round became 110, printed
     directly above the worker's own detail line saying 110, in the feed the
     owner reads to check whether the new cap took effect. The engine's real
     figure is in the detail; the title just names the event. */
  cycle_rest: 'הסבב הושלם — המערכת בהפסקה',
  cycle_enabled: 'מנגנון ההפסקה הופעל',
  cycle_disabled: 'מנגנון ההפסקה כובה',
  verify_window_full: 'יותר מדי פרסומים ממתינים לבדיקה',
  plan_retry: 'הסבב יתוכנן שוב',
  plan_targets_gone: 'קבוצות שנמחקו דולגו',
  plan_targets_unverified: 'לא אומתה רשימת הקבוצות',
  plan_revived: 'סבב הוחזר לתכנון',
  account_save_failed: 'שמירת החשבון נכשלה',
  profiles_save_failed: 'רשימת הפרופילים לא נשמרה',
  page_not_allowed: 'הקבוצה לא מאפשרת פרסום בתור דף',
  avatar_upload_blocked: 'תמונת הפרופיל לא נשמרה',
  login_challenge_failed: 'אימות הפייסבוק נכשל',
  /* The post went out and the button under it did not. Named for what the
     owner will actually notice — a published post with no link on it. */
  cta_dropped: 'הפוסט פורסם בלי כפתור הקישור',
  rate_limit: 'פייסבוק הגביל זמנית את הפרסום',
  /* The local disconnect worked and telling Facebook about it did not, which
     means a token this product no longer holds may still be live there. The
     headline says the part that needs doing, not the part that worked. */
  revoke_remote_failed: 'ניתוק החיבור מצד פייסבוק לא הושלם',

  // A round's own life.
  planned: 'נבנה סבב פרסום',
  drip_planned: 'נבנה סבב פרסום',
  /* Written when Facebook's own page says this account cannot post in a
     group — the group is switched off and the owner is told which one. */
  target_left: 'יצאתם מקבוצה — היא כובתה',
  worker_window_storm: 'ריבוי חלונות דפדפן — פעולות הרקע נעצרו',
  nightly_group_check: 'בדיקה יומית של הקבוצות',
  /* Written when the nightly check finds discovery rows still badged "חבר"
     for groups the publishing list has already switched off as left. */
  membership_synced: 'סימון החברות בקבוצות סונכרן',
  /* הסנכרון השבועי של המאגר הארצי — מה שהמחשב הזה כבר מכיר עובר למאגר
     המשותף. לא נפתח שום חלון דפדפן בדרך, ולכן השורה הזו אינה מעידה על שום
     פעילות מול פייסבוק. */
  catalog_sync: 'המאגר הארצי סונכרן',
  /* חיפוש אחד של הכיסוי הארצי. הביטוי עצמו נמצא בשורה שמתחת. */
  coverage_search: 'כיסוי ארצי — חיפוש קבוצות',
  /* פייסבוק החליפה את דף התוצאות באמצע הגלילה. מה שנקרא עד אז נשמר. */
  discover_interrupted: 'החיפוש נקטע — פייסבוק ביקשה אימות',
  /* אותו חשבון פייסבוק פעיל בשני workers. אחד מהם חייב להיכבות. */
  worker_twin: 'אותו חשבון פייסבוק פעיל בשני מחשבים',
  campaign_paused: 'הסבב הושהה',
  /* CHZARA. Two headlines rather than one with a word swapped: this is the
     line in his history that says his account began republishing by itself,
     and it has to read as its own event when he scrolls past it a week later
     wondering where the repeats came from. */
  campaign_repeat_on: 'חזרה יומית הופעלה',
  campaign_repeat_refused: 'חזרה יומית לא הופעלה — הסבב הסתיים',
  campaign_repeat_off: 'חזרה יומית כובתה',
  campaign_repeat_window: 'חלון החזרה הותאם לסבבים',
  campaign_repeat_needs_launch: 'החזרה היומית לא הופעלה — הסבב עוד לא הושק',
  /* A screen that stopped drawing. Two headlines, because the two are found
     in different places and mean different things to whoever is looking:
     one is a screen that went blank under the owner, the other is a fault
     that left the screen standing and the button dead. */
  screen_crashed: 'מסך נתקע',
  client_error: 'תקלה בתוכנה',
  schedule_column_missing: 'עדכון חסר בבסיס הנתונים',
  campaign_resumed: 'הסבב חודש',
  campaign_stopped: 'הסבב נעצר',
  campaign_post_swapped: 'פוסט הפרסום של הסבב הוחלף',
  campaign_deleted: 'הסבב נמחק',
  stopped_campaign_swept: 'נוקו פרסומים מסבב שנעצר',
  worker_run: 'סיכום סבב עבודה',

  // The queue moving.
  deferred: 'ממתין למרווח בין פרסומים',
  comments_waiting: 'תגובות ממתינות לחלון פנוי',
  skipped: 'פרסום דולג',
  retry: 'פרסום הוחזר לתור',
  cancelled: 'פרסום בוטל',
  manual_pending: 'ממתין לפרסום ידני',
  plan_targets_skipped: 'קבוצות לא נכנסו לסבב',
  plan_slots_occupied: 'קבוצות שהשעה שלהן כבר תפוסה',
  plan_all_blocked: 'אף קבוצה לא נכנסה לתור',
  plan_slots_tombstoned: 'השעה תפוסה בפרסום שלא ייצא',
  plan_slots_recycled: 'שעות תפוסות שוחררו וחזרו לתור',
  campaign_column_missing: 'חסר עדכון במסד — פרסום חוזר כבוי',
  /* The feature that wrote this is gone ("לפרסם רק לאן שיש לקוחות"), and the
     entry stays because his history still holds rows that carry it. Deleting
     the label would not delete the rows — it would only make them unreadable. */
  plan_not_customers: 'קבוצות בלי לקוחות — לא נכנסו לסבב',
  queue_respaced: 'המרווח בתור שונה',
  queue_rescheduled: 'שעות הפרסום שונו',
  /* The ACCOUNT-WIDE floor, not one round's — the headline says which,
     because the whole point of the line is that it reaches further than the
     campaign the owner was editing. */
  limits_changed: 'המרווח המינימלי של החשבון שונה',
  queue_target_removed: 'קבוצה הוסרה מהתור',
  queue_targets_added: 'קבוצות נוספו לתור',
  stuck_rows_released: 'פרסומים תקועים שוחררו',
  stuck_rows_requeued: 'פרסומים תקועים חזרו לתור',
  queued_text_refreshed: 'נוסח הפוסט עודכן בתור',
  weekly_hours_synced: 'שעות התזמון עודכנו',
  step_write_lost: 'רישום שלב פרסום נכשל',
  /* The sentence the engine wrote says WHICH read failed and is shown beneath
     this headline; the headline says what it cost: the post is still waiting. */
  rule_read_failed: 'הפרסום ממתין — נתון לא נקרא',
  /* Its own headline, because the read-failure one above sent the owner
     looking for a broken database when the answer was a day chip he had
     not ticked. The sentence under it names the sheet to open. */
  post_has_no_day: 'הפרסום תקוע — לפוסט אין יום בסבב',
  rounds_column_missing: 'חסר עדכון במסד — הסבבים לא מסומנים',

  // The machine and the session.
  worker_stopped: 'המחשב התנתק',
  worker_update_blocked: 'לא ניתן לעדכן את התוכנה',
  browser_needs_auth: 'צריך להתחבר מחדש לפייסבוק',
  login_challenge: 'פייסבוק ביקש אימות',
  group_share_duplicate: 'קישור כפול לקבוצה',
  comment_columns_missing: 'חסר עדכון במסד הנתונים',
  comment_claim_failed: 'תגובה לא ננעלה לעיבוד',
  discover_unread: 'לא זוהתה חברות בקבוצה',
  account_scope_narrowed: 'הגישה צומצמה לחשבון אחד',
  /* The headline is the QUESTION he is asking when he comes looking, so it is
     worded as the answer to it. The message under it carries which gate. */
  worker_holding: 'הפרסום מושהה — הסיבה בפנים',
  settings_defaulted: 'ההגדרות לא נשמרו — התוכנה על ברירות מחדל',
  disconnected: 'החיבור לפייסבוק נותק',
  metrics_columns_missing: 'חסר עדכון במסד הנתונים',
  commands_payload_missing: 'חסר עדכון במסד הנתונים',
  commands_progress_missing: 'חסר עדכון במסד הנתונים',
};

/** When the event has no headline of its own, its severity is the headline. */
const BY_LEVEL: Record<string, string> = {
  error: 'תקלה',
  warn: 'דורש תשומת לב',
  info: 'עדכון מהמערכת',
};

/**
 * The noise, and only the noise.
 *
 * Deliberately a short list of shapes that are unambiguously addressed to a
 * developer. A sentence in Hebrew is never rewritten by guesswork — it is the
 * only specific thing most rows have, and replacing it with a generic phrase
 * would make this screen emptier rather than clearer, which is the opposite of
 * what was asked.
 */
const NOISE: RegExp[] = [
  /\s*\(\s*[\w@./-]+\.(?:ts|tsx|js|cjs|mjs|sql|json|cmd|exe)\s*\)/gi, // (facebook/selectors.ts)
  /\s*\bworker@[\w.-]+/gi, // worker@stas-pc
  /\s*\bat\s+[\w$.<>]+\s*\([^)]*:\d+:\d+\)/g, // a stack frame
  /\s*\b[\w./-]+\.(?:ts|tsx|js|cjs|mjs):\d+(?::\d+)?/g, // file.ts:12:3
];

const HEBREW = /[֐-׿]/;

/**
 * The first sentence, cleaned.
 *
 * Long messages on this log are built the same way: what happened, then why it
 * might have happened, then what the system will do about it. The first clause
 * is the part a person needs on a card that holds five of these; the rest is
 * still one tap away, whole.
 */
export function plainMessage(message: string): string {
  let text = message ?? '';
  for (const pattern of NOISE) text = text.replace(pattern, '');
  text = text.replace(/\s+/g, ' ').trim();
  /* No Hebrew left means it was an exception verbatim — there is nothing here
     to show somebody who did not write it. The headline carries the row and
     the original is intact behind "פרטים מלאים". */
  if (!HEBREW.test(text)) return '';
  if (text.length <= 90) return text;
  /* Split on a full stop that ENDS a sentence, not on the dots inside a date
     ("27.09.2026") or a version ("3.39.0"). */
  const cut = text.search(/(?<!\d)\.(?!\d)\s/);
  const first = cut > 0 ? text.slice(0, cut + 1) : text;
  return first.length > 140 ? `${first.slice(0, 137).trimEnd()}…` : first;
}

/** The group or post a row is about, when the writer stamped one. */
function subjectOf(entry: Pick<ActivityEntry, 'meta'>): string {
  const meta = (entry.meta ?? {}) as Record<string, unknown>;
  for (const key of ['target', 'targetName', 'group', 'post', 'title', 'name']) {
    const value = meta[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export function activityText(entry: Pick<ActivityEntry, 'event' | 'level' | 'message' | 'meta'>): ActivityText {
  const title = TITLE[entry.event] ?? BY_LEVEL[entry.level] ?? BY_LEVEL.info;
  /*
   * THE ONE FACT WORTH PROMOTING OUT OF `meta`.
   *
   * "which version is my PC actually running" has been asked, by me, four
   * times today, and the answer was already being written to this log on every
   * start — inside meta, where nobody looks. The stored row is untouched; this
   * just reads it.
   */
  const version = (entry.meta as { version?: unknown } | null | undefined)?.version;
  if (entry.event === 'worker_started' && typeof version === 'string' && version) {
    return { title, detail: `גרסה ${version}`, subject: subjectOf(entry) };
  }
  const detail = plainMessage(entry.message);
  const subject = subjectOf(entry);
  return {
    title,
    /* Never the headline twice. A short message that already IS the headline
       leaves the second line empty rather than repeating it. */
    detail: detail === title ? '' : detail,
    subject,
  };
}

/** True when the stored row holds more than the friendly view shows. */
export function hasTechnicalDetail(entry: Pick<ActivityEntry, 'message' | 'meta'>): boolean {
  const message = entry.message ?? '';
  if (plainMessage(message) !== message.trim()) return true;
  return Object.keys((entry.meta ?? {}) as Record<string, unknown>).length > 0;
}
