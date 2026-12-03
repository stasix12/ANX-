'use client';

import { t } from '@/lib/social/i18n';
import type { MediaItem } from '@/lib/social/types';
import { ClipboardListIcon } from '@/components/icons';
import { PostCover } from './PostCover';
import { Skeleton } from './ui';

/**
 * ─── הספרייה כרצועת כריכות ────────────────────────────────────────────────
 *
 * The strip of library covers, drawn once and used in the two places that
 * offer "start from a post you already have": the new-campaign editor
 * (StartFromLibrary) and the campaigns screen's own posts sheet.
 *
 * EXTRACTED 03.12.2026, and the reason is the bug of the day before it: the
 * rule for WHICH item of a post is its face was written out four times and
 * the fifth place had none, so a video cover came up as a white square on the
 * one screen the owner actually opens. Markup copied for a second context is
 * the same mistake one step later. One strip, two callers.
 *
 * A HORIZONTAL STRIP, NOT A GRID. Both callers draw it under something the
 * owner came to do — a form in one, a list of the round's posts in the other
 * — and a grid of twelve covers pushes that off the screen. `snap-x` so a
 * thumb lands on a whole card rather than between two; `-mx-1/px-1` lets the
 * first and last focus ring breathe without the strip inheriting its
 * container's padding as dead space.
 *
 * IT READS NOTHING. `posts` is handed in — null while its caller is still
 * loading, empty when there is nothing to offer — so the two callers keep
 * their own very different answers to "what does an empty library mean here".
 */
/** What the strip needs of a post: a cover, a name, and something to hand back. */
export interface StripPost {
  id: string;
  title: string;
  media?: MediaItem[] | null;
}

export function LibraryStrip<T extends StripPost>({
  posts,
  onPick,
  disabled = false,
  layout = 'strip',
}: {
  /** null = still loading. */
  posts: T[] | null;
  onPick: (post: T) => void;
  /** Greyed while the caller's own write is in flight. */
  disabled?: boolean;
  /*
   * ─── 03.12.2026 · TWO SHAPES, ONE MARKUP ───────────────────────────────
   *
   *   "שכאן יופיעו על כל הפוסטים שיש ומתוכם אני בוחר"
   *
   * 'strip' is what this always was: one scrolling line, for the shortcut
   * that sits ABOVE a form the owner came to fill — a grid of covers there
   * pushes the form off the screen, which is what its own note says.
   *
   * 'grid' is for the posts sheet, where the library is not a shortcut past
   * something else but the only way in. A rail of thirty covers is thirty
   * swipes to reach the last one; wrapped, they are all on screen at once
   * and the sheet scrolls as it already does.
   */
  layout?: 'strip' | 'grid';
}) {
  const list =
    layout === 'grid'
      ? 'grid grid-cols-3 gap-2 [&>*]:min-w-0 sm:grid-cols-4'
      : '-mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1 [&>*]:min-w-0';
  const item = layout === 'grid' ? 'min-w-0' : 'shrink-0 snap-start';
  const card = layout === 'grid' ? 'w-full' : 'w-20';
  if (!posts) {
    return (
      <div className={layout === 'grid' ? 'grid grid-cols-3 gap-2 [&>*]:min-w-0 sm:grid-cols-4' : 'flex gap-2'}>
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className={layout === 'grid' ? 'h-24 w-full rounded-xl' : 'h-24 w-20 rounded-xl'} />
        ))}
      </div>
    );
  }
  return (
    <ul className={list}>
      {posts.map((p) => (
        <li key={p.id} className={item}>
          <button
            type="button"
            onClick={() => onPick(p)}
            disabled={disabled}
            className={`block ${card} rounded-xl border border-ink-700 bg-ink-850 p-1.5 text-start transition-colors hover:border-brand-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 disabled:opacity-55`}
          >
            {p.media?.length ? (
              <PostCover media={p.media} className="h-16 w-full" />
            ) : (
              /* A post with no picture is normal — plenty are text and a
                 WhatsApp button — so it gets a mark rather than a gap that
                 reads as a cover that failed to load. */
              <span className="grid h-16 w-full place-items-center rounded-lg bg-ink-800 text-ink-500">
                <ClipboardListIcon aria-hidden className="h-4 w-4" />
              </span>
            )}
            {/* dir="auto": a post named in Russian or English inside an RTL
                card clips at the wrong end without it. */}
            <span dir="auto" className="mt-1 block truncate text-[11px] font-bold leading-4 text-mist-100">
              {p.title ? <span data-no-translate>{p.title}</span> : t('ללא שם')}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
