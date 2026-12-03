'use client';

import Link from 'next/link';

import { useState } from 'react';
import { t, keep } from '@/lib/social/i18n';
import { Badge, Notice, Sheet, Toggle } from '@/components/social/ui';
import { PencilIcon } from '@/components/icons';
import { PostCover } from '@/components/social/PostCover';
import { LibraryStrip } from '@/components/social/LibraryStrip';
import type { CampaignPostSummary, LibraryCover } from '@/lib/social/client';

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
    <Sheet open={open} onClose={onClose} title={t('פוסטי הפרסום של הסבב')}>
      <div className="flex flex-col gap-3">
        <p dir="auto" className="text-[12.5px] font-semibold text-mist-300">
          {t('הסבב')} <span data-no-translate className="font-bold text-mist-100">{campaignName}</span>
        </p>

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
                    className={`flex min-w-0 items-center gap-2.5 rounded-2xl border px-2.5 py-2.5 ${
                      isOn ? 'border-brand-500/45 bg-brand-500/10' : 'border-ink-700 bg-ink-850'
                    }`}
                  >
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
