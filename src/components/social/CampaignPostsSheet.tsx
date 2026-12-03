'use client';

import { useState } from 'react';
import { t, keep } from '@/lib/social/i18n';
import Link from 'next/link';
import { Badge, Button, ButtonLink, Notice, Sheet } from '@/components/social/ui';
import { PostCover } from '@/components/social/PostCover';
import { LibraryStrip } from '@/components/social/LibraryStrip';
import type { CampaignPostSummary } from '@/lib/social/client';
import type { Post } from '@/lib/social/types';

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
  onAdd,
  onSwap,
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
  library: Post[] | null;
  /** Resolves when the copy really landed. Absent → the library is not offered. */
  onAdd?: (post: Post) => Promise<void>;
  /** Resolves when the swap really landed. Absent → no swap is offered. */
  onSwap?: (toPostId: string) => Promise<void>;
  busy?: boolean;
}) {
  /* Which row's button is spinning. The page's `busy` greys the whole sheet;
     this says which of them was pressed, so two rows cannot both look pressed. */
  const [pressed, setPressed] = useState<string | null>(null);
  /* Which library cover was tapped, so the strip greys as one. */
  const [adding, setAdding] = useState<string | null>(null);

  const live = new Set(livePostIds);
  /* A swap needs a post to swap AWAY from. With nothing waiting in the queue
     there is nothing to replace — he launches the post he wants instead, and
     the sheet offers "ערוך" alone rather than a button that cannot act. */
  const canSwap = Boolean(onSwap) && live.size > 0;

  async function add(post: Post) {
    if (!onAdd) return;
    setAdding(post.id);
    try {
      await onAdd(post);
    } finally {
      setAdding(null);
    }
  }

  async function swap(id: string) {
    if (!onSwap) return;
    setPressed(id);
    try {
      await onSwap(id);
    } finally {
      setPressed(null);
    }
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
            {live.size > 1 && (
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
              {posts.map((p, i) => {
                const isLive = live.has(p.id);
                const name = p.title?.trim() ? p.title.trim() : `${t('פוסט')} ${i + 1}`;
                return (
                  <li
                    key={p.id}
                    className={`flex min-w-0 items-center gap-3 rounded-2xl border px-3 py-2.5 ${
                      isLive ? 'border-brand-500/45 bg-brand-500/10' : 'border-ink-700 bg-ink-850'
                    }`}
                  >
                    {p.media?.length ? (
                      <PostCover media={p.media} className="h-14 w-14" />
                    ) : (
                      <span aria-hidden className="grid h-14 w-14 shrink-0 place-items-center rounded-xl border border-ink-700 bg-ink-800 text-mist-500">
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
                      <span className="flex flex-wrap items-center gap-1.5">
                        {isLive && <Badge tone="brand">{t('מפרסם עכשיו')}</Badge>}
                        <Badge tone={p.status === 'ready' ? 'good' : 'neutral'}>{p.status === 'ready' ? t('מוכן') : t('טיוטה')}</Badge>
                      </span>
                    </div>

                    <span className="flex shrink-0 flex-col gap-1.5">
                      {/* min-h-11 AND NOT min-h-10. The floor the measured
                          suite enforces is `height < 40`, and a box asked for
                          exactly 40 lands on 39.98 under sub-pixel layout often
                          enough to fail at a different width on every run — a
                          flaky guard, which is worse than none. 44 is the size
                          every other thumb target in this product is. */}
                      <ButtonLink href={`/social/posts/${p.id}`} variant="secondary" size="sm" className="!min-h-11 justify-center !px-3">
                        {t('ערוך')}
                      </ButtonLink>
                      {canSwap && !isLive && (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="!min-h-11 justify-center !px-3"
                          disabled={busy}
                          busy={pressed === p.id}
                          onClick={() => void swap(p.id)}
                        >
                          {t('פרסם את זה')}
                        </Button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {onAdd && (
          <div data-library className="flex flex-col gap-2 rounded-2xl border border-ink-700 bg-ink-850 px-3 py-3">
            <span className="flex items-center justify-between gap-2">
              <span dir="auto" className="text-[13px] font-bold text-mist-100">{t('הוסיפו פוסט מהספרייה')}</span>
              {/* min-h-11 and px-2: anything a thumb presses clears 40px in both
                  directions, which campaign-posts-view.test.ts measures at four
                  widths. The same box StartFromLibrary's own link carries. */}
              <Link
                href="/social/library"
                className="-my-1 inline-flex min-h-11 shrink-0 items-center px-2 text-[12px] font-bold text-brand-400"
              >
                {t('כל הספרייה')}
              </Link>
            </span>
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
              <LibraryStrip posts={library} onPick={(p) => void add(p)} disabled={busy || adding !== null} />
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}
