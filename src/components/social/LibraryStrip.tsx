'use client';

import { t } from '@/lib/social/i18n';
import type { Post } from '@/lib/social/types';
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
export function LibraryStrip({
  posts,
  onPick,
  disabled = false,
}: {
  /** null = still loading. */
  posts: Post[] | null;
  onPick: (post: Post) => void;
  /** Greyed while the caller's own write is in flight. */
  disabled?: boolean;
}) {
  if (!posts) {
    return (
      <div className="flex gap-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-24 w-20 rounded-xl" />
        ))}
      </div>
    );
  }
  return (
    <ul className="-mx-1 flex snap-x gap-2 overflow-x-auto px-1 pb-1 [&>*]:min-w-0">
      {posts.map((p) => (
        <li key={p.id} className="shrink-0 snap-start">
          <button
            type="button"
            onClick={() => onPick(p)}
            disabled={disabled}
            className="block w-20 rounded-xl border border-ink-700 bg-ink-850 p-1.5 text-start transition-colors hover:border-brand-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 disabled:opacity-55"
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
