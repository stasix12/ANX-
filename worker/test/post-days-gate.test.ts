/**
 * ─── 12.12.2026 · של מי היום, ברגע הפרסום עצמו ───────────────────────────
 *
 *   "הפרסום חייב לבחור את הפוסט המשויך להיום ולא לפרסם כלום אם אין כזה."
 *   "הפוסט בקמפיין מתוכנן ליום ב והוא מפרסם לי אותו עכשיו במקום הפוסט של יום ש.
 *    אל תנחש, תאמת ותבדוק ותתקן כמו שצריך."
 *
 * The weekday was enforced NOWHERE at publish time. Neither rules.ts nor
 * plan.ts had ever read social_campaign_post_days: a day was honoured only
 * through whatever happened to be written into social_schedules.weekly by one
 * of its two writers. Three separate faults in those writers each put the
 * wrong map there, and each published for days before it could be seen.
 *
 * So the rule is decided HERE, against the real engine and a fake PostgREST,
 * and the shape of the refusal is asserted as hard as the refusal itself: a
 * `skipped` row is TERMINAL, and this gate sees a round's rows one at a time,
 * so a wrong refusal would write off a whole round at once — 47 rows on the
 * owner's live data. A day is a RATE, like a window and like a quota, and it
 * gets the verdict those get.
 *
 *   npx tsx worker/test/post-days-gate.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { evaluateQueueItem } from '../../src/lib/social/rules';
import { DEFAULT_LIMITS } from '../../src/lib/social/types';
import type { SupabaseClient } from '@supabase/supabase-js';

let checks = 0;
const eq = (a: unknown, b: unknown, msg: string) => { checks += 1; assert.deepEqual(a, b, msg); };
const is = (c: unknown, msg: string) => { checks += 1; assert.ok(c, msg); };

interface Call { table: string; filters: [string, unknown][] }

/** The slice of the PostgREST builder rules.ts uses — lifted from campaign-gap.test.ts. */
function fakeDb(answer: (c: Call) => unknown): { db: SupabaseClient; calls: Call[] } {
  const calls: Call[] = [];
  const builder = (table: string) => {
    const call: Call = { table, filters: [] };
    calls.push(call);
    const chain: Record<string, unknown> = {};
    const add = (k: string, v: unknown) => { call.filters.push([k, v]); return chain; };
    for (const m of ['eq', 'neq', 'gte', 'lte', 'gt', 'lt', 'in', 'is']) chain[m] = (k: string, v: unknown) => add(`${m}:${k}`, v);
    chain.not = (k: string, op: string, v: unknown) => add(`not:${k}:${op}`, v);
    chain.select = (cols: string) => add('select', cols);
    chain.order = (k: string) => add('order', k);
    chain.limit = (n: number) => add('limit', n);
    /* 30.12.2026 — rotationsFor() pages the rotation read; without this the
       chain throws "range is not a function" before the planner ever runs. */
    chain.range = (a: number, b: number) => add('range', [a, b]);
    chain.maybeSingle = () => {
      const a = answer(call) as { error?: unknown } | null;
      if (a && typeof a === 'object' && 'error' in a) return Promise.resolve({ data: null, error: a.error });
      return Promise.resolve({ data: a ?? null, error: null });
    };
    chain.then = (res: (v: unknown) => unknown) => {
      const a = answer(call) as { data?: unknown; count?: number; error?: unknown } | null;
      if (a && typeof a === 'object' && 'error' in a) return Promise.resolve(res({ data: null, count: 0, error: (a as { error: unknown }).error }));
      return Promise.resolve(res({ data: (a as { data?: unknown })?.data ?? a ?? null, count: (a as { count?: number })?.count ?? 0, error: null }));
    };
    return chain;
  };
  return { db: { from: builder } as unknown as SupabaseClient, calls };
}

/* שבת 12.12.2026 ב-11:00 בשעון ירושלים — היום והשעה של המסך שהוא שלח.
   zonedWeekday() מחזיר 6 עבורו, וזה המספר שהטבלה שומרת. */
const SATURDAY = new Date('2026-12-12T11:00:00+02:00');

const TARGET = { id: 'g1', name: 'Беэр Шева по-русски', channel: 'facebook_group', enabled: true } as never;
const POST = { id: 'p-monday', status: 'ready', campaign_id: 'c1', base_text: 'ניקוי ספות', media: [] } as never;
const ITEM = { id: 'q1', campaign_id: 'c1', post_id: 'p-monday', target_id: 'g1', status: 'scheduled', dedupe_hash: null, attempts: 0 } as never;

/**
 * One decision. `days` is what social_campaign_post_days answers; `error`
 * replaces that answer with a failure.
 *
 * The campaign's own window is wide open all week and the gaps are nil, so
 * the ONLY thing in the engine that can refuse this row is the day — which is
 * the point of the file.
 */
async function decide(opts: { days?: { weekday: number; post_id: string }[]; error?: { code?: string; message?: string } }) {
  const { db, calls } = fakeDb((c) => {
    if (c.table === 'social_campaigns') {
      return {
        status: 'active',
        schedule_enabled: false,
        schedule_days: [0, 1, 2, 3, 4],
        schedule_start: '08:00',
        schedule_gap_minutes: 0,
        schedule_gap_seconds: 0,
        repeat_enabled: false,
        repeat_min_hours: 20,
      };
    }
    if (c.table === 'social_campaign_post_days') return opts.error ? { error: opts.error } : { data: opts.days ?? [] };
    return null;
  });
  const decision = await evaluateQueueItem(db, {
    item: ITEM,
    target: TARGET,
    post: POST,
    variant: null,
    limits: { ...DEFAULT_LIMITS, minGapMinutes: 0 },
    now: SATURDAY,
  });
  return { decision, calls };
}

async function main(): Promise<void> {
  /* ── 1. המקרה שלו בדיוק ─────────────────────────────────────────────── */
  {
    const { decision, calls } = await decide({
      days: [
        { weekday: 1, post_id: 'p-monday' },
        { weekday: 6, post_id: 'p-saturday' },
      ],
    });
    eq(decision.action, 'defer', 'פוסט של ב׳ לא מתפרסם בשבת');
    is(decision.action === 'defer' && decision.until > SATURDAY.toISOString(), 'והוא נדחה קדימה, לא אחורה');
    is(decision.action !== 'skip', 'ובשום מקרה לא נמחק — skipped סופי, והשער רואה שורה-שורה');
    is(decision.action === 'defer' && /ב׳/.test(decision.reason), 'והמשפט אומר לו איזה יום כן שלו');
    const read = calls.find((c) => c.table === 'social_campaign_post_days');
    is(read, 'השער באמת קרא את טבלת השיוך — אף אחד לא קרא אותה לפני כן בזמן פרסום');
    is(read && read.filters.some(([k, v]) => k === 'eq:campaign_id' && v === 'c1'), 'ורק של הקמפיין הזה');
  }

  /* ── 2. אותו פוסט ביום שלו ───────────────────────────────────────────── */
  {
    const { decision } = await decide({ days: [{ weekday: 6, post_id: 'p-monday' }] });
    eq(decision.action, 'publish', 'ובשבת, כשהיום שלו, הוא מתפרסם');
  }

  /* ── 3. סבב בלי שיוכים — כל סבב שהיה קיים לפני שבבי הימים ──────────── */
  {
    const { decision } = await decide({ days: [] });
    eq(decision.action, 'publish', 'סבב בלי שיוכים מתנהג בדיוק כפי שהתנהג');
  }

  /* ── 4. מסד שלא הריץ את העדכון — הטבלה כלל לא קיימת ─────────────────
     כל לקוח שלא עדכן. מנוע שמפסיק לפרסם כי טבלה חסרה גרוע ממנוע שמתעלם
     מכלל שאיש לא קבע — אותה פסיקה בדיוק שחלה על חמש עמודות התזמון. */
  {
    for (const error of [{ code: '42P01', message: 'relation "social_campaign_post_days" does not exist' },
                         { code: 'PGRST205', message: "Could not find the table 'public.social_campaign_post_days' in the schema cache" }]) {
      const { decision } = await decide({ error });
      eq(decision.action, 'publish', `טבלה חסרה (${error.code}) לא עוצרת פרסום`);
    }
  }

  /* ── 5. וחיבור שנפל הוא ההפך הגמור ──────────────────────────────────
     לפרסם לפי כלל שלא הצלחנו לקרוא הוא איך שהפוסט הלא נכון מגיע למאתיים
     קבוצות. ממתינים דקה ומבקשים תשומת לב. */
  {
    const { decision } = await decide({ error: { code: '08006', message: 'connection failure' } });
    eq(decision.action, 'wait', 'חיבור שנפל לא נקרא כ"אין כלל"');
    is(decision.action === 'wait' && decision.attention === true, 'והוא מסומן כתקלה של המכונה, לא של הבעלים');
    is(decision.action === 'wait' && !/relation|connection|08006/.test(decision.reason), 'והמשפט לא מטיח בו טקסט של שגיאה');
  }

  /* ── 6. פוסט שאין לו אף יום ──────────────────────────────────────────
     אי אפשר להזיז אותו ליום שלו, כי אין כזה. דחייה כאן הייתה הקפאה בלי
     שאף מסך אומר זאת, ולכן הוא ממתין ומבקש — ולא נמחק בינתיים. */
  {
    const { decision } = await decide({ days: [{ weekday: 1, post_id: 'p-other' }, { weekday: 6, post_id: 'p-other' }] });
    eq(decision.action, 'wait', 'פוסט בלי אף יום ממתין');
    is(decision.action === 'wait' && decision.attention === true, 'ומסומן כמחכה לטיפול');
    is(decision.action === 'wait' && /יום/.test(decision.reason), 'עם משפט שאומר לו מה לעשות');
    is(decision.action !== 'skip', 'ולא נמחק');
    /*
     * ─── 12.12.2026 · והכותרת אומרת מה תקוע ─────────────────
     *
     *   "לא הבנתי למה זה לא מפרסם עכשיו?"
     *
     * השורה הזאת נכתבה 222 פעמים במשך שעה על המסד החי של הבעלים,
     * תחת הכותרת "הפרסום ממתין — נתון לא נקרא". הוא קרא אותן ועדיין
     * היה צריך לשאול למה לא יוצא כלום — כי שום קריאה לא נכשלה כאן.
     * ה-code הוא מה שמפריד בין תקלת מכונה לבין דבר שהבעלים מתקן בעשר שניות.
     */
    eq(decision.action === 'wait' ? decision.code : null, 'post_has_no_day',
       'ונושא code משלו, כדי שהפעמון יגיד מה תקוע ולא "נתון לא נקרא"');
  }

  /* ── 6ב. ה-code מגיע למסך — בשני ה-workers ובשתי השפות ─────────
     שני ה-workers כותבים את אותה שורה; אם רק אחד מהם יעבור ל-code,
     המסך יגיד דבר אחד כשהמחשב עובד ודבר אחר כשהשרת עובד. */
  {
    const WRITE = /logActivity\('warn', decision\.code \?\? 'rule_read_failed', decision\.reason/;
    for (const f of ['../../worker/social-worker.ts', '../../src/lib/social/server/worker.ts']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      is(WRITE.test(src), `${f} כותב את ה-code כשיש אחד`);
    }
    const titles = readFileSync(new URL('../../src/lib/social/activity-text.ts', import.meta.url), 'utf8');
    const m = /post_has_no_day: '([^']+)'/.exec(titles);
    is(m !== null, 'לאירוע יש כותרת משלו');
    is(m !== null && /יום/.test(m[1]) && !/נקרא/.test(m[1]),
       'שמדברת על יום בסבב ולא על קריאה שנכשלה');
    const ru = readFileSync(new URL('../../src/lib/social/i18n.ts', import.meta.url), 'utf8');
    is(m !== null && ru.includes(`'${m[1]}':`), 'והכותרת מתורגמת לרוסית');
    const cat = readFileSync(new URL('../../src/lib/social/activity.ts', import.meta.url), 'utf8');
    is(/post_has_no_day: '[a-z]+'/.test(cat), 'ומשוייך לקטגוריה, כמו כל אירוע אחר');
  }

  /* ── 7. והשער יושב לפני הספירות, לא אחריהן ───────────────────────────
     שורה שנדחתה בגלל היום לא צריכה לשלם שלוש שאילתות ספירה בדרך החוצה. */
  {
    const { calls } = await decide({ days: [{ weekday: 1, post_id: 'p-monday' }] });
    const iDays = calls.findIndex((c) => c.table === 'social_campaign_post_days');
    const iCount = calls.findIndex((c) => c.table === 'social_queue');
    is(iDays >= 0 && (iCount === -1 || iDays < iCount), 'השיוך נקרא לפני התור, והדחייה חוסכת את הספירות');
  }

  /* ── 8. ומה שהשער לא נוגע בו ─────────────────────────────────────────
     ההפרשים, שלוש התקרות היומיות, ההשהיות, הניסיונות החוזרים וחלון הכפילות
     יושבים כולם אחרי הנקודה הזאת בקובץ. */
  {
    const src = readFileSync(new URL('../../src/lib/social/rules.ts', import.meta.url), 'utf8');
    const iGuard = src.indexOf("from('social_campaign_post_days')");
    is(iGuard > 0, 'השער קיים בקובץ');
    for (const later of ['const schedule = readSchedule(campaign)', 'dayStart', 'dedupe_hash']) {
      is(src.indexOf(later) > iGuard, `${later} נשאר אחרי השער ולכן לא השתנה`);
    }
    const iPaused = src.indexOf("=== 'paused'");
    is(iPaused > 0 && iPaused < iGuard, 'וסבב מושהה עדיין עונה "הסבב מושהה" ולא משפט על ימים');
  }

  console.log(`post days gate OK — ${checks} assertions, decided by the real engine against a fake database`);
}

void main();
