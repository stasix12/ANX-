'use client';

import Link from 'next/link';

import { useState } from 'react';
import { t, keep } from '@/lib/social/i18n';
import { Badge, Notice, Sheet, Toggle, useToast } from '@/components/social/ui';
import { PencilIcon } from '@/components/icons';
import { PostCover } from '@/components/social/PostCover';
import { friendlyMessage } from '@/lib/social/errors';
import { LibraryStrip } from '@/components/social/LibraryStrip';
import { DAY_LABELS, DAY_NAMES, fromShown, shownSchedule, type CampaignSchedule } from '@/lib/social/campaign-schedule';
import type { CampaignPostDay, CampaignPostSummary, LibraryCover } from '@/lib/social/client';

/**
 * ─── פוסטי הפרסום של הסבב: לראות, לבחור, להוסיף ולהחליף ───────────────────
 *
 *   "תוסיף לי אופציה מהירה אם לחצן להכנס ולערוך את הקמפיין שיהיה ניתן גם
 *    להוסיף פוסט פרסום אחר ולהחליף."
 *   "שיהיה ניתן גם לבחור פוסט אחר בתוך הקמפיין."
 *
 * WHAT THE SCREEN DID BEFORE THIS SHEET. The pencil on a campaign opened
 * `mine[0]` — the post of that run edited most recently. For a round with one
 * post that is exactly right and is why it was built that way. For a round
 * with three it is a guess, and nothing on the screen said which of the three
 * it was about to open, let alone offered the other two. A campaign holds many
 * posts (social_posts.campaign_id points AT the run, so the run can hold any
 * number), duplicatePost() already makes a second one in a tap, and the owner
 * had no door to it from the list he actually looks at.
 *
 * SO THIS SHEET IS THAT DOOR, and it answers the three things he asked for in
 * one place:
 *
 *   לבחור  — every post of the run, with its own picture and its own name, and
 *            the one whose publications are waiting in the queue RIGHT NOW
 *            marked as such. That marker is the fact the screen never had.
 *   לערוך  — "ערוך" per row, straight into that post's own editor, which is
 *            where the text and the media are. One tap, same as the pencil,
 *            except that now he can see which post he is about to open.
 *   להוסיף — "פוסט חדש לסבב", which is the `?campaign=` route the card's
 *            "+ הוסף פוסט" already uses. Nothing new is invented for it.
 *   להחליף — "החלף לפוסט הזה", offered only on a post that is NOT the one
 *            publishing, and only when there is something to replace.
 *
 * IT READS NOTHING AND WRITES NOTHING. Every post, and which of them is live,
 * is handed in by the page that already read both — `listCampaignPosts()` for
 * the posts and the run's open queue rows for the marker. The swap itself is
 * the page's write, behind its own confirmation with its own count, because
 * the page is where the number of waiting publications is already known.
 * The same rule CampaignTile follows, for the same reason: a component on a
 * list of rounds that queries for itself is a second opinion about the run.
 */
export function CampaignPostsSheet({
  open,
  onClose,
  campaignName,
  posts,
  livePostIds,
  schedule,
  onScheduleChange,
  postDays = [],
  postDaysReady = true,
  onSetPostDay,
  library,
  libraryTruncated = false,
  onAdd,
  onSetLive,
  busy = false,
}: {
  open: boolean;
  onClose: () => void;
  /** Already passed through keep() by the caller — a run's name is his, not ours. */
  campaignName: string;
  /** Every non-archived post of THIS run, newest-edited first. */
  posts: CampaignPostSummary[];
  /**
   * The posts that have publications waiting in the queue at this moment.
   *
   * Read off the run's own open rows, so it is a fact rather than a guess —
   * and EMPTY is a legitimate answer: a round between its rounds has nothing
   * waiting, and the sheet then marks nothing instead of marking the first
   * post on a hunch. More than one id here is the state addTargetsToQueue()
   * refuses outright, and the sheet says so rather than hiding it.
   */
  livePostIds: string[];
  /*
   * ─── 11.12.2026 · ימי הפעילות של הסבב, בתוך החלון הזה ─────────────────
   *
   *   "להוסיף מתחת לשם הסבב ולפני רשימת הפוסטים אזור בשם ימי פעילות בסבב."
   *
   * The round's own days, read by the page through the same reader the card
   * uses — so a chip tapped here and a chip tapped on the card are the same
   * value, not two opinions about it. The sheet draws them and hands a change
   * back; it does not save, for the reason the file's header gives.
   */
  schedule: CampaignSchedule;
  /** Absent → the days are drawn read-only, which is what a campaign the page
      cannot save (no handler) must look like rather than a dead control. */
  onScheduleChange?: (next: CampaignSchedule) => Promise<void> | void;
  /*
   * WHICH POST OWNS WHICH DAY, for this campaign only.
   *
   * EMPTY IS THE ORDINARY ANSWER and it means the round behaves as it always
   * did: its live post publishes on every active day. The sheet says exactly
   * that in words rather than drawing seven empty assignment strips.
   */
  postDays?: CampaignPostDay[];
  /*
   * FALSE ONLY WHEN THE DATABASE HAS NOT BEEN UPDATED YET.
   *
   * The sheet drew seven tappable chips per post and every tap failed, with
   * the reason only in a toast — "לא נותן לסמן ימים". A screen that cannot
   * do the thing it is offering has to say so where the offer is.
   */
  postDaysReady?: boolean;
  /** Resolves when the assignment really landed, or rejects with the sentence
      the owner must read — "יום זה כבר משויך לפוסט אחר בקמפיין". */
  onSetPostDay?: (postId: string, weekday: number, on: boolean) => Promise<void>;
  /*
   * ─── 03.12.2026 · מוסיפים מהספרייה, ולא ממסך ריק ───────────────────────
   *
   *   "בפוסט פרסום חדש, שיהיה ניתן לבחור רק פוסט מהספרייה הקיימת, ושימור
   *    את ההגדרות שנתנו לקמפיין בהתחלה בלבד"
   *
   * "פוסט פרסום חדש לסבב" opened the empty post editor — a form with its own
   * schedule step, its own group picker and its own launch. Filling that in
   * is setting the round up a second time, and the two answers can differ
   * from the ones the round already has.
   *
   * So the only way in from here is a post the owner already owns. Picking
   * one COPIES its content into this round as a draft; the round's own
   * settings — its groups, its days, its hour — are not asked about and not
   * touched, because nothing in this path writes to the campaign at all.
   *
   * null while the page is still reading the library; an empty array is the
   * real answer for an account with nothing in it, and the sheet then says so
   * and points at the library rather than drawing an empty strip.
   */
  library: LibraryCover[] | null;
  /** True when the library is larger than one read returns — said, never hidden. */
  libraryTruncated?: boolean;
  /** Resolves when the copy really landed. Absent → the library is not offered. */
  onAdd?: (post: LibraryCover) => Promise<void>;
  /*
   * ─── 03.12.2026 · מתג לכל פוסט, ורק אחד דלוק ───────────────────────────
   *
   *   "שיהיה אופציה להפעיל רק פרסומת אחת ולהסיר את כל האופציות
   *    (לכבות להדליק)"
   *
   * "פרסם את זה" הופיע רק כשמשהו כבר המתין בתור — כלומר בסבב שבין סבביו,
   * עם שני פוסטים ברשימה, לא הייתה שום דרך לומר מי מהם יוצא. מתג עובד תמיד,
   * כי הוא מתאר מצב ולא פעולה.
   *
   * דלוק = status 'ready'. כבוי = 'draft'. זאת אותה מילה שכל שאר המוצר
   * משתמש בה, והיא גם היחידה שיש: ה-CHECK על social_posts.status מחזיק
   * שלושה ערכים, ו-'archived' הוא לצמיתות — פוסט שהועבר לארכיון נעלם
   * מהרשימה הזאת, ואז אין לאן לחזור.
   *
   * "מפרסם עכשיו" נשאר סימון נפרד, כי הוא עובדה אחרת: יש לו שורות בתור
   * ברגע זה. פוסט יכול להיות דלוק בלי שממתין לו כלום בין סבב לסבב.
   */
  onSetLive?: (postId: string, live: boolean) => Promise<void>;
  busy?: boolean;
}) {
  /* Which library cover was tapped, so the strip greys as one. */
  const [adding, setAdding] = useState<string | null>(null);
  /* ─── 11.12.2026 · האזור הנפתח, והיום שנכתב ברגע זה ───────────────────── */
  const [advanced, setAdvanced] = useState(false);
  /*
   * ─── 11.12.2026 (ii) · "לא נותן לי לבחור כמה ברצף" ────────────────────
   *
   * This was ONE key, and every chip in the sheet was disabled while it was
   * set. A tap writes a row, re-reads the assignments and rebuilds the weekly
   * plan — a second or two — and for all of it the owner could not tap
   * anything else. Marking four days in a row was four waits.
   *
   * A SET, and only the chip being written is held. Two taps on two days are
   * two independent rows, and the one thing they could collide over — the
   * same day — is refused by the database rather than by a disabled button.
   */
  const [dayBusy, setDayBusy] = useState<string[]>([]);
  const [daysBusy, setDaysBusy] = useState(false);
  const toast = useToast();

  /*
   * ─── THE DAYS THE SCREEN SHOWS, NOT THE DAYS THE COLUMN HOLDS ──────────
   *
   *   "הוא לא נותן לי לבחור כמה ברצף ולסמן ימים" — 11.12.2026
   *
   * A campaign that publishes EVERY day stores `schedule_enabled = false`,
   * and the days beside that flag are inert — they can be anything, usually
   * the v24 default of Sunday-to-Thursday. Read raw, this strip disabled
   * Friday and Saturday on a round that in fact runs all week, and on a
   * campaign whose stored list was empty it disabled the entire week: a
   * screen that refused every tap.
   *
   * shownSchedule() is the product's own answer to exactly this, and
   * CampaignHoursSheet has used it since the same bug was found there. The
   * flag comes back through fromShown() when the owner narrows the week, so
   * "every day" is still stored the way this product has always stored it.
   */
  const shown = shownSchedule(schedule);
  const roundDays = [...shown.days].sort((a, b) => a - b);
  /** post id → the weekdays it owns, sorted. */
  const daysOfPost = new Map<string, number[]>();
  /** weekday → the post that owns it. */
  const ownerOfDay = new Map<number, string>();
  for (const a of postDays) {
    const list = daysOfPost.get(a.post_id) ?? [];
    list.push(a.weekday);
    daysOfPost.set(a.post_id, list);
    ownerOfDay.set(a.weekday, a.post_id);
  }
  for (const list of daysOfPost.values()) list.sort((x, y) => x - y);
  const assignedAny = postDays.length > 0;

  const nameOf = (id: string) => {
    const found = posts.find((p) => p.id === id);
    const title = found?.title?.trim();
    return title || t('פוסט');
  };

  /*
   * A DAY IS GIVEN, OR TAKEN BACK — never moved. "אין להעביר יום בין פוסטים
   * באופן אוטומטי": a tap on a day another post holds does not reassign it,
   * it says who holds it. The refusal itself comes from the database, and
   * this is only where it is read out.
   */
  async function pickDay(postId: string, weekday: number, on: boolean) {
    const key = `${postId}:${weekday}`;
    if (!onSetPostDay || dayBusy.includes(key)) return;
    const owner = ownerOfDay.get(weekday);
    if (on && owner && owner !== postId) {
      toast(`${t('יום זה כבר משויך לפוסט אחר בקמפיין')}: "${keep(nameOf(owner))}".`, 'error');
      return;
    }
    setDayBusy((keys) => [...keys, key]);
    try {
      await onSetPostDay(postId, weekday, on);
    } catch (err) {
      /* friendlyMessage AND NOT err.message: our own sentences pass through it
         untouched, and anything the database says in its own words — a key
         violation, a dropped connection — becomes a sentence the owner can
         act on instead of a stack trace in a toast. */
      toast(friendlyMessage(err, t('השמירה נכשלה.')), 'error');
    } finally {
      setDayBusy((keys) => keys.filter((k) => k !== key));
    }
  }

  async function toggleRoundDay(weekday: number) {
    if (!onScheduleChange || daysBusy) return;
    const next = roundDays.includes(weekday) ? roundDays.filter((d) => d !== weekday) : [...roundDays, weekday].sort((a, b) => a - b);
    /* A ROUND WITH NO DAYS PUBLISHES NOTHING, and the card behind this sheet
       refuses that state for the same reason — it reads as "off" while the
       switch says "on". */
    if (!next.length) {
      toast(t('צריך לבחור לפחות יום אחד.'), 'error');
      return;
    }
    setDaysBusy(true);
    try {
      /* fromShown: all seven days at midnight is stored with the flag DOWN,
         which is how this product has always stored "publishes always".
         Hardcoding enabled:true here is the other half of the bug this
         screen's day card was written around. */
      await onScheduleChange(fromShown({ ...shown, days: next }));
    } catch (err) {
      /* friendlyMessage AND NOT err.message: our own sentences pass through it
         untouched, and anything the database says in its own words — a key
         violation, a dropped connection — becomes a sentence the owner can
         act on instead of a stack trace in a toast. */
      toast(friendlyMessage(err, t('השמירה נכשלה.')), 'error');
    } finally {
      setDaysBusy(false);
    }
  }

  /*
   * ─── סדר שלא זז מתחת לאצבע ─────────────────────────────────────────────
   *
   *   "מתג כיבוי הדלקה לא עובד."
   *
   * The list arrives ordered by `updated_at` — right for the screen behind
   * this sheet, which takes [0] as the post last worked on — and every tap
   * of a switch writes `status`, which the table's trigger turns into a new
   * `updated_at`. So the row he just tapped jumped to the top and a DIFFERENT
   * post took its place under his finger. Two taps toggled two posts.
   *
   * `created_at` is the one column a status write cannot move, and the order
   * it gives is the one a person expects anyway: the order they were added
   * to the round, with the newest at the end where they put it.
   */
  const ordered = [...posts].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''));
  const queued = new Set(livePostIds);
  /* How many are switched on right now. Exactly one is the state this sheet
     exists to keep; zero is legitimate (a round the owner turned off), and
     more than one is the state the warning below is about. */
  const onCount = posts.filter((p) => p.status === 'ready').length;

  async function add(post: LibraryCover) {
    if (!onAdd) return;
    setAdding(post.id);
    try {
      await onAdd(post);
    } finally {
      setAdding(null);
    }
  }

  /* Returns the promise so Toggle knows the caller is telling it when the
     write is done — that is what shortens its optimistic window from five
     seconds to a frame, and what lets it roll the knob back if it fails. */
  function setLive(id: string, live: boolean): Promise<void> {
    return onSetLive ? onSetLive(id, live) : Promise.resolve();
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('פוסטי הפרסום של הסבב')}
      /* ─── 11.12.2026 · הרפרנס המחייב 1:1 ─────────────────────────────
         A blue badge before the title, which is what the reference draws and
         what the product's own "פרטי הפרסום" sheet has drawn since 09.11 —
         same disc, same size, same blue. */
      icon={
        <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-2xl bg-brand-500 text-on-brand">
          <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1Z" />
            <path d="M16 8.5a4 4 0 0 1 0 7" />
            <path d="M19 6a7.5 7.5 0 0 1 0 12" />
          </svg>
        </span>
      }
    >
      <div className="flex flex-col gap-3">
        <p dir="auto" className="flex items-center gap-1.5 text-[12.5px] font-semibold text-mist-300">
          <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-mist-500" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 7a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.5.7l1 1.3H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
          </svg>
          <span>
            {t('הסבב')}: <span data-no-translate className="font-bold text-mist-100">{campaignName}</span>
          </span>
        </p>

        {/*
          ─── ימי פעילות בסבב ────────────────────────────────────────────
          "להוסיף מתחת לשם הסבב ולפני רשימת הפוסטים אזור בשם ימי פעילות
           בסבב... להציג שבעה כפתורי ימים בשורה אחת... להציג מונה דינמי של
           מספר ימי הפעילות בשבוע."

          THE SAME CHIPS THE HOURS SHEET DRAWS, deliberately: same grid of
          seven, same blue fill with a white check when on, same pale grey
          when off, same 44px floor. A second visual language for one control
          is how two screens come to disagree about the same value.
        */}
        <div data-round-days className="flex flex-col gap-2 rounded-2xl border border-ink-700 bg-ink-850 px-3 py-3">
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5">
              <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-brand-500" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <rect x="3" y="5" width="18" height="16" rx="3" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </svg>
              <span dir="auto" className="text-[13px] font-bold text-mist-100">{t('ימי פעילות בסבב')}</span>
            </span>
            {/* THE COUNTER IS DERIVED, never stored: a number beside chips that
                could disagree with them is worse than no number. */}
            <span dir="auto" className="flex shrink-0 items-center gap-1.5 text-[11.5px] font-bold text-mist-500">
              {roundDays.length} {t('ימים בשבוע')}
              <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-brand-400" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <rect x="3" y="5" width="18" height="16" rx="3" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </svg>
            </span>
          </div>
          {/* gap-0.5 AND NOT gap-1: at 360px seven chips with 4px between them
              measure 39px each, and this screen's own floor is 40. Two pixels
              of gap are what buys the seventh chip its width. */}
          <div role="group" aria-label={t('ימי פעילות בסבב')} className="grid grid-cols-7 gap-0.5 [&>*]:min-w-0">
            {DAY_LABELS.map((label, day) => {
              const on = roundDays.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={on}
                  aria-label={DAY_NAMES[day]}
                  disabled={daysBusy || !onScheduleChange}
                  onClick={() => void toggleRoundDay(day)}
                  className={`flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-2xl border text-[13px] font-extrabold transition-colors disabled:opacity-60 ${
                    on ? 'border-transparent bg-brand-500 text-on-brand' : 'border-ink-700 bg-ink-800 text-mist-300'
                  }`}
                >
                  {label}
                  {on && (
                    <svg aria-hidden viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
                      <path d="m5 12.5 4.5 4.5L19 7" />
                    </svg>
                  )}
                </button>
              );
            })}
          </div>

          {/*
            ─── הגדרות מתקדמות לימים לכל פוסט ────────────────────────────
            Collapsed by default, because the round's own days are what most
            owners come here for and a strip of seven chips under every post
            is a screen nobody asked for. Opening it is what turns this sheet
            into the assignment screen the brief describes.
          */}
          {onSetPostDay && (
            <button
              type="button"
              data-advanced-toggle
              aria-expanded={advanced}
              onClick={() => setAdvanced((v) => !v)}
              className="mt-0.5 flex min-h-11 items-center justify-between gap-2 rounded-2xl border border-ink-700 bg-ink-800 px-2.5 text-start"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-mist-500" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                  <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
                  <circle cx="16" cy="6" r="2" />
                  <circle cx="10" cy="12" r="2" />
                  <circle cx="18" cy="18" r="2" />
                </svg>
                <span dir="auto" className="truncate text-[12.5px] font-bold text-mist-300">{t('הגדרות מתקדמות לימים לכל פוסט')}</span>
              </span>
              <svg
                aria-hidden
                viewBox="0 0 24 24"
                className={`h-4 w-4 shrink-0 text-mist-500 transition-transform ${advanced ? 'rotate-180' : ''}`}
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          )}
          {/* THE RULE IS ON THE CARD, NOT BEHIND THE DISCLOSURE. It is the one
              sentence that explains every locked chip below, and a rule a
              person only meets as a refusal is a rule the screen never
              taught. */}
          {/* THE ONE THING THE SCREEN CANNOT DO, SAID WHERE IT IS OFFERED. */}
          {onSetPostDay && !postDaysReady && (
            <Notice tone="warn">
              <span dir="auto" className="text-[12px] font-bold">
                {t('שיוך ימים לפוסטים דורש עדכון של המסד. עד שיורץ, הימים לא נשמרים והסבב מפרסם כרגיל.')}
              </span>
            </Notice>
          )}
          {onSetPostDay && postDaysReady && (
            <p dir="auto" className="flex items-center gap-2 rounded-2xl bg-ink-800 px-2.5 py-2 text-[11.5px] font-bold leading-4 text-mist-300">
              <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-brand-400" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <rect x="3" y="5" width="18" height="16" rx="3" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </svg>
              {t('כל יום יכול להיות משויך רק לפוסט אחד בסבב')}
            </p>
          )}
          {advanced && onSetPostDay && !assignedAny && (
            <p dir="auto" className="text-[11.5px] font-semibold leading-4 text-mist-500">
              {t('בחרו לכל פוסט את הימים שלו. כל עוד לא שויך אף יום, הסבב מפרסם כרגיל את הפוסט הדלוק בכל ימי הפעילות.')}
            </p>
          )}
        </div>

        {posts.length === 0 ? (
          <p dir="auto" className="text-[12.5px] font-semibold text-mist-500">
            {t('לסבב הזה אין עוד פוסט פרסום. צרו אחד והוא ישויך אליו מיד.')}
          </p>
        ) : (
          <>
            {queued.size > 1 && (
              /* NOT HIDDEN, because the product refuses to act on it elsewhere:
                 addTargetsToQueue() stops dead on a queue holding rows from
                 more than one post, and rules.ts de-duplicates on
                 (post_id, target_id) — so two live posts really can go out to
                 the same group. He is the only one who can decide which. */
              <Notice tone="warn">
                <span dir="auto" className="text-[12.5px] font-bold">
                  {t('בתור ממתינים כרגע פרסומים של יותר מפוסט אחד, ולכן אותה קבוצה עלולה לקבל שניים. השאירו אחד.')}
                </span>
              </Notice>
            )}
            {/* data-posts: the measured suite counts the round's posts here and
                the library's covers separately — two lists in one sheet. */}
            <ul data-posts className="flex flex-col gap-2">
              {ordered.map((p, i) => {
                const isOn = p.status === 'ready';
                const isQueued = queued.has(p.id);
                const name = p.title?.trim() ? p.title.trim() : `${t('פוסט')} ${i + 1}`;
                return (
                  <li
                    key={p.id}
                    /* px-2.5 and gap-2.5, not px-3/gap-3: at 360 in Russian the
                       "Публикуем сейчас" badge needed 122px in a 120px box —
                       two pixels, and a cut label is a missing label. The words
                       are not ours to shorten: that string is the queue's own
                       header on ten other screens. So the row gives the name
                       its column back instead. */
                    className={`flex min-w-0 flex-col gap-2 rounded-2xl border px-2.5 py-2.5 ${
                      isOn ? 'border-brand-500/45 bg-brand-500/10' : 'border-ink-700 bg-ink-850'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                    {p.media?.length ? (
                      <PostCover media={p.media} className="h-12 w-12" />
                    ) : (
                      <span aria-hidden className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-ink-700 bg-ink-800 text-mist-500">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="h-5 w-5">
                          <rect x="3" y="4" width="18" height="16" rx="3" />
                          <path d="m6 16 3.5-4 3 3L16 11l2 2.5" />
                        </svg>
                      </span>
                    )}

                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span dir="auto" className="truncate text-[13px] font-bold text-mist-100">
                        {p.title?.trim() ? <span data-no-translate>{keep(p.title.trim())}</span> : name}
                      </span>
                      {/*
                        ONE BADGE, NOT TWO — "להסיר את כל האופציות".
                        מוכן/טיוטה said exactly what the switch beside it now
                        says, in a second vocabulary, and the two of them side
                        by side did not fit a 360px row in Russian: the pair
                        needed 122px in an 82px box, which is a cut label.
                        What is left is the fact the switch CANNOT say — that
                        this post has rows waiting in the queue right now. A
                        round between its rounds is on with nothing waiting,
                        so the two are genuinely different facts.
                      */}
                      {isQueued && (
                        <span className="flex items-center">
                          <Badge tone="brand">{t('מפרסם עכשיו')}</Badge>
                        </span>
                      )}
                      {/*
                        ─── ימי הפרסום של הפוסט, בקטן ───────────────────
                        "מתחת לשם של כל פוסט להציג בקטן את ימי הפרסום
                         שהוקצו לו."
                        Only when it HAS days: a post with none in a round
                        where nothing is assigned publishes on every day, and
                        printing "אין ימים" over it would be false.
                      */}
                      {/*
                        CHIPS AND NOT A SENTENCE — the reference draws the
                        post's days as the same little tiles the card above
                        uses, so the eye matches them to the week without
                        reading. A post with none says so in words, because an
                        empty row beside a calendar reads as "loading".
                      */}
                      {onSetPostDay && (
                        <span dir="auto" data-post-days className="flex min-w-0 flex-wrap items-center gap-1">
                          <svg aria-hidden viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0 text-mist-500" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
                            <rect x="3" y="5" width="18" height="16" rx="3" />
                            <path d="M3 10h18M8 3v4M16 3v4" />
                          </svg>
                          {(daysOfPost.get(p.id)?.length ?? 0) > 0 ? (
                            (daysOfPost.get(p.id) ?? []).map((d) => (
                              <span key={d} className="rounded-lg border border-ink-700 bg-ink-850 px-1.5 py-0.5 text-[10.5px] font-extrabold text-mist-300">
                                {DAY_LABELS[d]}
                              </span>
                            ))
                          ) : (
                            <span className="text-[11px] font-bold text-mist-500">{t('לא הוקצו ימים')}</span>
                          )}
                        </span>
                      )}
                    </div>

                    <span className="flex shrink-0 items-center gap-1">
                      {/*
                        A PENCIL, NOT THE WORD. "Изменить" is 135px wide and
                        left the name and its badge 82px at 360 — the row's
                        own text cut to make room for a label the icon says.
                        The campaign tile has drawn exactly this pencil for
                        exactly this destination since it was written.
                      */}
                      <Link
                        href={`/social/posts/${p.id}`}
                        aria-label={`${t('עריכת הפוסט')} "${keep(name)}"`}
                        className="grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-ink-700 bg-ink-800 text-mist-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
                      >
                        <PencilIcon aria-hidden className="h-4 w-4" />
                      </Link>
                      {onSetLive && (
                        /*
                         * ─── 03.12.2026 · THE PRODUCT'S OWN SWITCH ────────
                         *
                         *   "מתג כיבוי הדלקה לא עובד."
                         *
                         * This was a hand-rolled role="switch" whose knob was
                         * driven by `p.status === 'ready'` ALONE — a value
                         * that cannot change until the write AND a nine-query
                         * reload have both come back. So the knob stayed
                         * exactly where it was for a second or more, and the
                         * only thing the tap changed was every switch in the
                         * sheet fading to 55%. A greyed switch that has not
                         * moved is indistinguishable from a dead one.
                         *
                         * Toggle is the answer this product already wrote to
                         * this exact report — "המתג צריך להגיב מיד מבחינה
                         * חזותית, אבל אין להציג פעולה כאילו נשמרה בשרת לפני
                         * שהתקבל אישור" — and it carries all three halves of
                         * it: the knob moves on the tap from a local guess,
                         * the guess is dropped the moment the server agrees
                         * (or rolled back, with the error, when it does not),
                         * and a second tap while the first is in flight is
                         * ignored by a ref rather than by a render.
                         *
                         * It was the only switch in the product not using it.
                         */
                        <Toggle
                          checked={isOn}
                          label={`${t('פרסום הפוסט')} "${keep(name)}"`}
                          disabled={busy}
                          onChange={(next) => setLive(p.id, next)}
                        />
                      )}
                    </span>
                    </div>

                    {/*
                      ─── ימי הפרסום של הפוסט הזה ──────────────────────────
                      "לאפשר למשתמש להגדיר לכל פוסט בנפרד את ימי הפרסום שלו
                       מתוך ימי הפעילות שנבחרו לסבב."

                      THREE STATES, NOT TWO. Blue with a check is this post's
                      own day; pale is a free day of the round; pale WITH A
                      LOCK is a day another post holds — "ליד יום חסום יוצג
                      סימון מנעול קטן". A day the round does not run at all is
                      drawn faintest and cannot be assigned, because the brief
                      assigns "מתוך ימי הפעילות שנבחרו לסבב" and a day outside
                      them would publish nothing however it were marked.

                      THE LOCKED CHIP IS STILL A BUTTON. It has to be: the
                      brief says a tap on a taken day must SAY who holds it,
                      and a disabled button cannot be tapped at all.
                    */}
                    {advanced && onSetPostDay && (
                      <div role="group" aria-label={`${t('ימי פרסום')} — ${keep(name)}`} className="grid grid-cols-7 gap-0.5 [&>*]:min-w-0">
                        {DAY_LABELS.map((label, day) => {
                          const owner = ownerOfDay.get(day);
                          const mine = owner === p.id;
                          const taken = Boolean(owner) && !mine;
                          const inRound = roundDays.includes(day);
                          const waiting = dayBusy.includes(`${p.id}:${day}`);
                          return (
                            <button
                              key={day}
                              type="button"
                              aria-pressed={mine}
                              aria-label={`${DAY_NAMES[day]}${taken ? ` — ${t('משויך לפוסט אחר')}` : ''}`}
                              disabled={!inRound || busy || !postDaysReady}
                              onClick={() => void pickDay(p.id, day, !mine)}
                              className={`flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-xl border text-[11.5px] font-extrabold transition-colors disabled:opacity-45 ${
                                mine
                                  ? 'border-transparent bg-brand-500 text-on-brand'
                                  : taken
                                    ? 'border-ink-700 bg-ink-800 text-mist-500'
                                    : 'border-ink-700 bg-ink-850 text-mist-300'
                              } ${waiting ? 'opacity-60' : ''}`}
                            >
                              {label}
                              {mine && (
                                <svg aria-hidden viewBox="0 0 24 24" className="h-2.5 w-2.5" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
                                  <path d="m5 12.5 4.5 4.5L19 7" />
                                </svg>
                              )}
                              {taken && (
                                <svg aria-hidden data-day-lock viewBox="0 0 24 24" className="h-2.5 w-2.5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                                  <rect x="5" y="11" width="14" height="9" rx="2" />
                                  <path d="M8 11V8a4 4 0 0 1 8 0v3" />
                                </svg>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            {onSetLive && onCount === 0 && (
              /* A legitimate state — he turned them all off — and one the
                 round cannot recover from by itself, so it is said rather
                 than left to be noticed when nothing goes out. */
              <p dir="auto" className="text-[12.5px] font-bold text-mist-300">
                {t('כל הפוסטים כבויים, ולכן הסבב לא מפרסם כלום. הדליקו אחד.')}
              </p>
            )}
          </>
        )}

        {onAdd && (
          <div data-library className="flex flex-col gap-2 rounded-2xl border border-ink-700 bg-ink-850 px-3 py-3">
            {/*
              NO "כל הספרייה" LINK — "תמחק את הכפתור כל הספריה".
              It was the way out to the full library because this strip only
              held twelve. The strip holds all of them now, so the link was an
              exit from a screen he has no reason to leave: picking a post
              here is the whole job.
            */}
            <span dir="auto" className="text-[13px] font-bold text-mist-100">{t('הוסיפו פוסט מהספרייה')}</span>
            {/* THE PROMISE, IN WORDS. This is the half of the request that is
                not a control: nothing here asks for groups, days or an hour
                again, and nothing here writes to the campaign. */}
            <span dir="auto" className="text-[12px] font-semibold text-mist-300">
              {t('ההגדרות של הסבב נשארות כפי שהן — אותן קבוצות, אותם ימים ואותה שעה. הפוסט נוסף כטיוטה ומתפרסם רק כשתבחרו בו.')}
            </span>
            {library?.length === 0 ? (
              <span dir="auto" className="text-[12px] font-semibold text-mist-500">
                {t('הספרייה עדיין ריקה. צרו פוסט בספרייה והוא יופיע כאן.')}
              </span>
            ) : (
              <>
                <LibraryStrip posts={library} onPick={(p) => void add(p)} disabled={busy || adding !== null} layout="grid" />
                {libraryTruncated && (
                  /* A ceiling, said rather than shown as a shorter library. */
                  <span dir="auto" className="text-[12px] font-semibold text-mist-500">
                    {t('מוצגים הפוסטים שנערכו לאחרונה. אם חסר לכם פוסט ישן, פתחו אותו מהספרייה.')}
                  </span>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}
