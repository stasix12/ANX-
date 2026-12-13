'use client';

import { useCallback, useEffect, useMemo, useState, type MutableRefObject } from 'react';
import { t } from '@/lib/social/i18n';
import { InboxIcon } from '@/components/icons';
import { ActivityDetailSheet } from '@/components/social/ActivityDetailSheet';
import { ActivityFeed } from '@/components/social/ActivityFeed';
import { Button, Card, EmptyState, ErrorState, SegmentedControl, SkeletonList } from '@/components/social/ui';
import { ACTIVITY_FILTERS, filterActivity, type ActivityFilter } from '@/lib/social/activity';
import { listActivity } from '@/lib/social/client';
import { friendlyMessage } from '@/lib/social/errors';
import { addDaysISO, startOfZonedDay, zonedDateISO, zonedToUtc } from '@/lib/social/time';
import type { ActivityEntry } from '@/lib/social/types';

/**
 * How many rows come back per read. The log is the busiest table in the
 * product — a single round of 30 groups writes 30 lines plus its own report —
 * so this is a window that grows on demand, never the whole history.
 */
const PAGE = 50;

/**
 * The same day buckets the history screen offers, for the same reason: "today"
 * and "this week" are the two questions anybody actually asks of a log. The
 * cut is made in the database on `at`, which is the only indexed column on
 * this table.
 */
const RANGES: { value: string; label: string; days: number | null }[] = [
  { value: 'all', label: 'הכל', days: null },
  { value: '1', label: 'היום', days: 0 },
  { value: '7', label: '7 ימים', days: 7 },
  { value: '30', label: '30 ימים', days: 30 },
];

/**
 * ─── THE ACTIVITY LOG, AS A VIEW RATHER THAN A SCREEN ─────────────────────
 *
 * This is the whole body of /social/activity, lifted out of it unchanged on
 * 13.12.2026 and for one reason:
 *
 *   "את ההיסטוריה של הפרסומים ואת הפעילות האחרונה אני רוצה להעביר לסרגל
 *    התחתון תחת השם ״היסטוריה״. פעילות אחרונה למחוק מהמסך הראשי"
 *
 * Two things live under one tab now, so the log has to be renderable inside
 * the history screen as well as at its own address. It is a MOVE, not a
 * copy: /social/activity renders this same component, so there is still
 * exactly one activity log in the product, one reader, one page size and one
 * set of range chips. The day one of them changes, both change.
 *
 * It is also a second VIEW, not a second source: the same social_activity_log
 * rows, the same reader, the same classification (activity.ts) the bell uses,
 * and no counter of its own. The bell still shows only what needs a person;
 * this shows everything, successes included, which is the division the two
 * have always had.
 */
export function ActivityLogView({
  /*
   * WHY A REF AND NOT A `reloadKey` NUMBER.
   *
   * The shell's pull-to-refresh is `onRefresh?: () => Promise<unknown>` and
   * it AWAITS what it is given — that promise is what ends the spinner under
   * the owner's finger. A counter prop can start a reload but cannot be
   * awaited, so the gesture would have snapped back while the read was still
   * in flight, which is the one thing a pull-to-refresh must not do.
   *
   * The parent owns the ref, this fills it with its own `load`, and the
   * parent's onRefresh calls it. Nothing about the view's own state leaves.
   */
  reloadRef,
}: {
  reloadRef?: MutableRefObject<(() => Promise<void>) | null>;
}) {
  const [rows, setRows] = useState<ActivityEntry[] | null>(null);
  const [filter, setFilter] = useState<ActivityFilter>('');
  const [range, setRange] = useState('all');
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [done, setDone] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);

  const since = useMemo(() => {
    const days = RANGES.find((r) => r.value === range)?.days;
    if (days === null || days === undefined) return undefined;
    /*
     * CALENDAR DAYS IN THE ZONE, NOT setDate ON A ZONED INSTANT.
     *
     * startOfZonedDay() returns the UTC instant that IS local midnight in
     * Asia/Jerusalem — 21:00 or 22:00 UTC the evening before. getDate() and
     * setDate() then work on the HOST's calendar, which for that instant is a
     * different date, so "7 days" began on the wrong day on any server at or
     * behind UTC (Vercel is UTC). It also steps by 24-hour days, so the two
     * Israeli clock changes a year move the boundary by an hour.
     *
     * zonedDateISO + addDaysISO + zonedToUtc is the same discipline every
     * other date boundary in this product uses, and it is the one time.ts
     * exists to enforce.
     */
    if (days <= 0) return startOfZonedDay(new Date()).toISOString();
    return zonedToUtc(addDaysISO(zonedDateISO(new Date()), -(days - 1)), '00:00').toISOString();
  }, [range]);

  const load = useCallback(async () => {
    try {
      const page = await listActivity(PAGE, since ? { since } : {});
      setRows(page);
      setDone(page.length < PAGE);
      setError(null);
    } catch (err) {
      setError(friendlyMessage(err, 'לא הצלחנו לטעון את הפעילות.'));
    }
  }, [since]);

  useEffect(() => {
    setRows(null);
    setDone(false);
    load();
  }, [load]);

  /* The parent's pull-to-refresh, wired to the reader this view already has.
     Re-run whenever `load` is rebuilt (a range change rebuilds it), so the
     gesture never holds a reader bound to the window before last. */
  useEffect(() => {
    if (!reloadRef) return;
    reloadRef.current = load;
    return () => {
      if (reloadRef.current === load) reloadRef.current = null;
    };
  }, [reloadRef, load]);

  /*
   * The next page is asked for BY CURSOR — the `at` of the last row on screen —
   * not by an offset. A log is written while it is being read: with an offset,
   * a line arriving between two reads pushes everything down one and the owner
   * sees a row twice while another is skipped entirely.
   */
  async function loadMore() {
    if (!rows?.length || more || done) return;
    setMore(true);
    try {
      const next = await listActivity(PAGE, { before: rows[rows.length - 1].at, ...(since ? { since } : {}) });
      setRows((cur) => [...(cur ?? []), ...next]);
      if (next.length < PAGE) setDone(true);
    } catch (err) {
      setError(friendlyMessage(err, 'לא הצלחנו לטעון עוד פעילות.'));
    } finally {
      setMore(false);
    }
  }

  const all = rows ?? [];
  const visible = filterActivity(all, filter);

  return (
    <div className="space-y-4">
      {error && <ErrorState message={error} onRetry={load} />}

      <div className="space-y-2">
        <SegmentedControl
          variant="chips"
          label={t('סוג פעילות')}
          value={filter}
          onChange={setFilter}
          options={ACTIVITY_FILTERS.map((f) => ({
            value: f.value,
            label: f.label,
            /* Counted over the rows that are loaded, by the same function
               that does the filtering — so a chip cannot promise more lines
               than tapping it shows. The window itself is named below. */
            count: filterActivity(all, f.value).length,
          }))}
        />
        <SegmentedControl
          variant="chips"
          label={t('טווח תאריכים')}
          value={range}
          onChange={setRange}
          options={RANGES.map((r) => ({ value: r.value, label: r.label }))}
        />
      </div>

      <Card
        title={t('פעילות')}
        /* A window, said as one. `rows` is what has been READ, never a total:
           the log has no cheap count and printing this array's length as one
           is the defect this module has a test for. */
        subtitle={rows ? `${visible.length} מוצגות מתוך ${all.length} שנטענו` : undefined}
      >
        {!rows && !error && <SkeletonList rows={6} />}
        {rows && all.length === 0 && (
          <EmptyState
            icon={<InboxIcon className="h-5 w-5" />}
            title={t('אין עדיין פעילות')}
            description="כשתתחילו לפרסם, כל הפעולות של המערכת יופיעו כאן."
          />
        )}
        {rows && all.length > 0 && (
          <ActivityFeed
            entries={visible}
            limit={visible.length}
            onChanged={load}
            onOpen={(id) => setDetail(id)}
            emptyText="אין פעילות בסינון הזה."
            /* This is the screen the technical text moved TO. Nothing was
               deleted from the log; it is one tap further from the
               dashboard and all of it is here, per row. */
            technical
          />
        )}
      </Card>

      {rows && !done && all.length > 0 && (
        <div className="flex justify-center">
          <Button variant="secondary" busy={more} onClick={loadMore}>
            {t('הצג עוד')}
          </Button>
        </div>
      )}
      {rows && done && all.length > 0 && <p className="text-center text-[11px] text-mist-500">{t('הגעתם לסוף היומן.')}</p>}

      <ActivityDetailSheet queueId={detail} onClose={() => setDetail(null)} onChanged={load} />
    </div>
  );
}
