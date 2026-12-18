'use client';

import { t } from '@/lib/social/i18n';
import { ChartIcon, LayersIcon } from '@/components/icons';
import { Skeleton } from '@/components/social/ui';
import type { LifetimeStats } from '@/lib/social/client';

/**
 * ─── 18.12.2026 · רצועת ההישג מתחת לאריחי היום ────────────────────────────
 *
 *   "יש להוסיף ללוח הבקרה רכיב קומפקטי המציג את סך כל הפרסומים שבוצעו
 *    בהצלחה מאז תחילת השימוש במערכת… מתחת לכרטיסי הסטטיסטיקה היומית ומעל
 *    הבאנר של הרובוט… גובה קומפקטי של 44–48 פיקסלים בלבד."
 *
 * WHY A SECOND PLACE FOR A NUMBER THAT ALREADY HAS A CARD. LifetimeCard is a
 * report: the total, what failed, the success rate, the date it all started.
 * It sits far down the screen because that is where a report belongs. This is
 * not that. This is the one line a person sees on the way past — the score,
 * at the top, where the day's four tiles have just told them about today and
 * nothing has yet told them about everything.
 *
 * ─── WHERE THE NUMBER COMES FROM, AND WHY IT IS NOT A COUNT ──────────────
 *
 * It is `stats.published` out of lifetimeStats(), and that is deliberately
 * NOT `select count(*) from social_queue`: post_id and target_id are both ON
 * DELETE CASCADE, so deleting one post erases every publication it produced.
 * The total adds the rows that still exist to the rows that do not
 * (social_publication_archive), whose PRIMARY KEY is the publication's own id
 * — so the database itself refuses to hold one publication twice. The long
 * note above lifetimeStats() in client.ts is the whole argument.
 *
 * Which means the four functional requirements are answered by the mechanism
 * rather than by this file: real data only, never reset by a day or a month,
 * no double counting, and no number written into the code. This component is
 * handed a figure and draws it. It has no fallback value and cannot invent
 * one — there is no `?? 0` anywhere below, because a zero that means "not
 * read yet" is the one lie a counter must never tell.
 *
 * THE DELTA REFRESHES ITSELF. The dashboard re-reads lifetimeStats() keyed on
 * `data.today + data.failedToday` (see the effect in page.tsx), so the moment
 * a publication finishes, both the total and the green figure move together.
 *
 * ─── AND WHAT THE BRIEF RULED OUT ────────────────────────────────────────
 *
 *   "ללא אפקטים זוהרים, ללא ניאון וללא אנימציות מוגזמות."
 *
 * So: no ring, no shadow, no pulse, no transition. One hairline border, one
 * two-stop gradient, and three groups separated by hairlines. Every colour is
 * a TOKEN and never a hex — ink-700 is already the blue-grey the brief asks
 * for (#365364 in this theme), warning-400 is the gold (#f0a742), success-400
 * the green (#28e98c) — which is what keeps the strip correct in light mode
 * too, where the same names resolve to different values and contrast.test.ts
 * checks the pairs.
 */

/**
 * The laurels around the figure, drawn rather than imported.
 *
 * `TrophyIcon` exists in the icon set and is deliberately not used: the
 * reference puts the mark on BOTH sides of the number, which a single cup
 * cannot do, and two cups would read as two awards rather than one frame.
 * One branch, mirrored by the caller — half the path data and no chance of
 * the two halves drifting apart.
 */
function LaurelBranch({ flip = false }: { flip?: boolean }) {
  return (
    <svg
      /*
       * THE viewBox IS CROPPED TO THE SPRIG, and the element's width and
       * height are in the same ratio as the crop. A 24×24 box drawn into a
       * 10×21 element stretched the leaves into a sunflower — visible in the
       * measurement, which is the only reason it did not ship.
       */
      viewBox="7.5 1.5 11 21"
      className={`h-[21px] w-[11px] shrink-0 text-warning-400 ${flip ? 'scale-x-[-1]' : ''}`}
      aria-hidden
    >
      {/*
        FILLED LEAVES, NOT STROKED ONES. The first draft drew this sprig as
        outlines at 1.7px and it disappeared: at 18px a leaf is six pixels
        across and an outline of it is two edges with one pixel of gold
        between them, which antialiases into a grey smudge. Filled shapes
        hold their colour at any size, which is why every small ornament in
        this product is a fill and every ICON is a stroke — an icon has to
        read as a line drawing, an ornament only has to read as gold.
      */}
      {/* The stem: one hairline curve, stroked, so it stays a stem and does
          not thicken into a blade the way a filled version did. */}
      <path
        d="M16.2 2.8c-3 3.3-4.2 6.9-3.6 10.7.5 3.4 2.2 6.1 5 8.1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {/* Four leaves, filled and small. Pointed at the far end so the sprig
          reads as laurel rather than as a flame — the first draft's leaves
          were round and wide and did exactly that. */}
      <g fill="currentColor">
        <path d="M15.2 4.4c-2.6-.7-4.5 0-5.7 2.1 2.2 1 4.1.3 5.7-2.1Z" />
        <path d="M13.3 8.8c-2.6-.4-4.3.6-5.1 2.9 2.3.7 4-.2 5.1-2.9Z" />
        <path d="M13.2 13.4c-2.5.3-4 1.6-4.4 3.9 2.4.3 3.9-.9 4.4-3.9Z" />
        <path d="M14.6 17.6c-2.2 1-3.2 2.5-2.9 4.5 2.2-.4 3.1-1.8 2.9-4.5Z" />
      </g>
    </svg>
  );
}

/** A hairline between two groups. Not a border, so it cannot inherit a radius. */
function Rule() {
  return <span aria-hidden className="h-7 w-px shrink-0 bg-ink-700" />;
}

/*
 * The frame, shared by the real strip and its skeleton so the two are the
 * same object at the same height — a placeholder of a different size is a
 * layout jump under a thumb that is already scrolling.
 */
const FRAME =
  'flex h-12 w-full items-center gap-1.5 overflow-hidden rounded-[14px] border border-ink-700 bg-gradient-to-l from-ink-900 via-ink-800 to-ink-900 px-2.5';

export function LifetimeStrip({ stats, today }: { stats: LifetimeStats | null; today: number }) {
  /*
   * NOTHING READ YET — the frame, at its true height, with no number in it.
   * The dashboard keeps the last good value across a failed refresh (see
   * page.tsx), so this state is the first paint and not an error.
   */
  if (!stats) {
    return (
      <div className={FRAME}>
        <LayersIcon aria-hidden className="h-[18px] w-[18px] shrink-0 text-brand-400" />
        <Skeleton className="h-3.5 w-24" />
        <Rule />
        <Skeleton className="mx-auto h-5 w-20" />
        <Rule />
        <Skeleton className="h-3.5 w-14" />
      </div>
    );
  }

  return (
    <div className={FRAME}>
      <LayersIcon aria-hidden className="h-[18px] w-[18px] shrink-0 text-brand-400" />

      {/*
        WHAT THE FIGURE IS — and the ONLY group allowed to give way.

        The first build let this span size itself and made the number
        `flex-1 min-w-0 truncate`, which at 360px squeezed the figure to zero
        width: the strip rendered two gold sprigs with nothing between them.
        A counter whose number is the first thing to go is not a counter. So
        the sentence is the flexible one and truncates, and the three groups
        that carry numbers are all `shrink-0`.
      */}
      <span className="flex min-w-0 flex-1 flex-col justify-center leading-none">
        <b dir="auto" className="truncate text-[10.5px] font-extrabold leading-[1.25] text-mist-100">
          {t('סה״כ פוסטים')}
        </b>
        <span dir="auto" className="truncate text-[9px] font-bold leading-[1.25] text-mist-500">
          {t('מאז תחילת השימוש')}
        </span>
      </span>

      <Rule />

      {/* THE FIGURE. `tabular-nums` so the width does not shift as it climbs,
          and toLocaleString for the thousands separator the brief asks for. */}
      <span className="flex shrink-0 items-center gap-1">
        <LaurelBranch />
        <b dir="ltr" className="text-[clamp(15px,4.4vw,19px)] font-extrabold leading-none tabular-nums text-mist-100">
          {stats.published.toLocaleString('he-IL')}
        </b>
        <LaurelBranch flip />
      </span>

      <Rule />

      {/* TODAY'S ADDITION. Green at every value including zero: this figure
          has no bad state — it is progress or it is not yet. */}
      <span className="flex shrink-0 items-center gap-1">
        <ChartIcon aria-hidden className="h-[14px] w-[14px] shrink-0 text-brand-400" />
        <b dir="auto" className="text-[11px] font-extrabold leading-none tabular-nums text-success-400">
          {t(`+${today.toLocaleString('he-IL')} היום`)}
        </b>
      </span>
    </div>
  );
}
