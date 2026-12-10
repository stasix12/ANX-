'use client';

import { useMemo, useState } from 'react';
import { t, keep } from '@/lib/social/i18n';
import { addDaysISO, formatDateHe, zonedDateISO } from '@/lib/social/time';
import type { CampaignPerformance, PerformanceDay } from '@/lib/social/client';
import { Sheet } from '@/components/social/ui';

/**
 * ─── ביצועי הקמפיין ───────────────────────────────────────────────────────
 *
 * "שדרוג עמוד ביצועי הקמפיין — רפרנס עיצובי מחייב … שימוש בנתוני אמת בלבד
 *  מתוך מסד הנתונים הקיים. אין להכניס נתוני דמה מהתמונה."   10.12.2026
 *
 * EVERY FIGURE ON THIS SCREEN IS A ROW IN social_queue. The reference image
 * carries 1,248 / 1,186 / 62 / 95.0%; none of those numbers exists anywhere in
 * this file or in the page that mounts it. readCampaignPerformance() counts
 * rows by status, in one window, with one clock — see its note in client.ts
 * for why both bars are keyed on scheduled_at and why a retry cannot be
 * counted twice.
 *
 * ITS OWN NAMESPACE (anxp-*), for the reason the campaign tile has one: this
 * screen draws shapes no other screen draws — a stacked column, a ring, a
 * scroller that is the only thing on the page allowed to move sideways — and
 * a utility class edited for one of them must not reach the other.
 */

/* ── the four figures at the top ─────────────────────────────────────────── */

export function PerformanceTotals({ perf }: { perf: CampaignPerformance }) {
  return (
    <div className="anxp-totals">
      <Figure label={t('סה״כ ניסיונות')} value={perf.attempts} tone="plain" />
      <Figure label={t('פורסם בהצלחה')} value={perf.published} tone="good" />
      <Figure label={t('נכשל')} value={perf.failed} tone="bad" />
      <Figure
        label={t('אחוז הצלחה')}
        /* NULL IS NOT ZERO. A window in which nothing has been decided yet has
           no success rate at all, and "0%" over it reads as a catastrophe. */
        value={perf.rate === null ? '—' : `${perf.rate.toFixed(1)}%`}
        tone="brand"
      />
    </div>
  );
}

function Figure({ label, value, tone }: { label: string; value: number | string; tone: 'plain' | 'good' | 'bad' | 'brand' }) {
  return (
    <p className="anxp-fig" data-tone={tone}>
      <b dir="ltr">{typeof value === 'number' ? value.toLocaleString('he-IL') : value}</b>
      <span>{label}</span>
    </p>
  );
}

/* ── the ring ────────────────────────────────────────────────────────────── */

/**
 * THE DONUT, DRAWN AS ONE CIRCLE WITH TWO DASHES.
 *
 * No charting library is installed in this product and none is added for a
 * ring: `stroke-dasharray` over a circle of known circumference is the whole
 * of it, and it costs nothing to a phone. The green arc is the published
 * share of what was DECIDED — published + failed — so the ring and the
 * percentage beside it answer the same question with the same denominator.
 */
export function PerformanceRing({ perf }: { perf: CampaignPerformance }) {
  const R = 54;
  const C = 2 * Math.PI * R;
  const share = perf.attempts > 0 ? perf.published / perf.attempts : 0;
  return (
    <div className="anxp-ring">
      <svg viewBox="0 0 140 140" role="img" aria-label={`${t('אחוז הצלחה')}: ${perf.rate === null ? t('אין נתונים') : `${perf.rate.toFixed(1)}%`}`}>
        {/* The red is the whole ring and the green covers its share of it, so
            the two can never disagree about what is left over. */}
        <circle className="anxp-ringbad" cx="70" cy="70" r={R} fill="none" strokeWidth="16" />
        <circle
          className="anxp-ringgood"
          cx="70"
          cy="70"
          r={R}
          fill="none"
          strokeWidth="16"
          strokeDasharray={`${C * share} ${C}`}
          /* From the top, clockwise — the reference's own start. */
          transform="rotate(-90 70 70)"
        />
      </svg>
      <span className="anxp-ringmid">
        <b dir="ltr">{perf.rate === null ? '—' : `${perf.rate.toFixed(1)}%`}</b>
        <span>{t('הצלחה')}</span>
      </span>
      <ul className="anxp-key">
        <li>
          <i className="anxp-dot" data-tone="good" aria-hidden />
          {t('פורסם בהצלחה')}
          <b dir="ltr">{perf.published.toLocaleString('he-IL')}</b>
        </li>
        <li>
          <i className="anxp-dot" data-tone="bad" aria-hidden />
          {t('נכשל')}
          <b dir="ltr">{perf.failed.toLocaleString('he-IL')}</b>
        </li>
        {perf.skipped > 0 && (
          /* DISPLAYED, BECAUSE GREEN PLUS RED DOES NOT EQUAL EVERYTHING.
             'skipped' is where duplicate prevention lands — a protection that
             worked, not a failure — and leaving it out of the key is how a
             person asks why the numbers do not add up. */
          <li>
            <i className="anxp-dot" data-tone="skip" aria-hidden />
            {t('דולגו')}
            <b dir="ltr">{perf.skipped.toLocaleString('he-IL')}</b>
          </li>
        )}
      </ul>
    </div>
  );
}

/* ── the daily chart ─────────────────────────────────────────────────────── */

const HE_MONTHS = [
  'ינואר',
  'פברואר',
  'מרץ',
  'אפריל',
  'מאי',
  'יוני',
  'יולי',
  'אוגוסט',
  'ספטמבר',
  'אוקטובר',
  'נובמבר',
  'דצמבר',
];

export function monthLabel(dateISO: string): string {
  const [y, m] = dateISO.split('-').map(Number);
  return `${t(HE_MONTHS[m - 1])} ${y}`;
}

/** Every day from `fromISO` up to but not including `toISO`, with its counts. */
export function daySeries(days: PerformanceDay[], fromISO: string, toISO: string): PerformanceDay[] {
  const found = new Map(days.map((d) => [d.date, d]));
  const out: PerformanceDay[] = [];
  for (let date = fromISO; date < toISO; date = addDaysISO(date, 1)) {
    out.push(found.get(date) ?? { date, published: 0, failed: 0, skipped: 0 });
    if (out.length > 400) break;
  }
  return out;
}

/**
 * ─── עמודה ליום, שני צבעים, קנה מידה אחד ────────────────────────────────
 *
 * "לכל יום יוצגו שני פסי נתונים באותו גרף … שני הצבעים יוצגו באותו קנה
 *  מידה. הצגת הערכים המספריים מעל הפסים."
 *
 * ONE SCALE FOR BOTH COLOURS AND FOR EVERY DAY: the tallest column in the
 * window is 100% and everything else is a share of it, so two days can be
 * compared by looking at them. A per-day scale would make a day of 2 and a
 * day of 50 the same height, which is the one thing a bar chart may not do.
 *
 * THE NUMBER IS ABOVE THE COLUMN, which is what he asked for and also the
 * only place it is readable: white on the red is 6.6:1 and fine, but a red
 * segment two publications tall is four pixels and no figure fits inside it.
 * Each segment's own count is in the day's sheet, one tap away, and in the
 * column's title so a desktop reads it on hover.
 *
 * A NON-ZERO SEGMENT IS NEVER INVISIBLE: the floor is 3px, so one failure out
 * of fifty is a red line rather than nothing at all. It is a readability
 * floor, not a number — the figures above and inside the sheet are exact.
 */
export function PerformanceBars({
  days,
  onPick,
  truncated,
}: {
  days: PerformanceDay[];
  onPick: (day: PerformanceDay) => void;
  truncated: boolean;
}) {
  const max = useMemo(() => days.reduce((m, d) => Math.max(m, d.published + d.failed), 0), [days]);
  /* THE SCALE'S TOP IS A ROUND NUMBER, so the axis beside it reads 0/15/30/45/60
     rather than 0/14.25/28.5. It is never below the tallest day, so no column
     can overflow its own track. */
  const top = useMemo(() => (max <= 0 ? 0 : Math.ceil(max / 4) * 4), [max]);
  const empty = max === 0;
  return (
    <div className="anxp-chart">
      <div className="anxp-legend">
        <span>
          <i className="anxp-dot" data-tone="good" aria-hidden />
          {t('פורסם בהצלחה')}
        </span>
        <span>
          <i className="anxp-dot" data-tone="bad" aria-hidden />
          {t('נכשל')}
        </span>
      </div>
      {empty ? (
        <p className="anxp-none">{t('אין עדיין פרסומים בטווח הזה')}</p>
      ) : (
        /* THE ONLY THING ON THIS PAGE THAT MOVES SIDEWAYS. min-w-0 is on the
           scroller itself, which layout.test.ts requires of every horizontal
           scroller in this module — without it the track cannot shrink and the
           PAGE scrolls instead of the chart. */
        <div className="anxp-grid">
          {/* THE SCALE, WRITTEN DOWN — the reference draws it and a column
              chart without one is a shape rather than a measurement. Four
              lines, the top one the tallest day, rounded up to something a
              person reads. */}
          <ul className="anxp-axis" aria-hidden>
            {[1, 0.75, 0.5, 0.25, 0].map((f) => (
              <li key={f}>{Math.round(top * f)}</li>
            ))}
          </ul>
          <div className="anxp-scroll min-w-0" role="group" aria-label={t('ביצועים יומיים')}>
            <div className="anxp-plot">
              {days.map((d) => {
                const total = d.published + d.failed;
                const hi = (n: number) => (n === 0 ? 0 : Math.max(3, Math.round((n / top) * 150)));
                return (
                  <button
                    type="button"
                    key={d.date}
                    className="anxp-col"
                    onClick={() => onPick(d)}
                    title={`${d.date} · ${t('פורסם בהצלחה')} ${d.published} · ${t('נכשל')} ${d.failed}`}
                    aria-label={`${d.date}: ${t('פורסם בהצלחה')} ${d.published}, ${t('נכשל')} ${d.failed}`}
                  >
                    <b className="anxp-sum" dir="ltr">{total > 0 ? total : ''}</b>
                    {/* `data-top` SO THE ROUNDED CORNER IS ON THE COLUMN'S OWN
                        TOP: on a day that only failed, the red segment is the
                        top of the column and a square red block under a rounded
                        green one that is not there reads as a cut-off bar. */}
                    <span className="anxp-stack" data-top={d.published > 0 ? 'good' : 'bad'}>
                      <span className="anxp-bar" data-tone="good" style={{ height: `${hi(d.published)}px` }} />
                      <span className="anxp-bar" data-tone="bad" style={{ height: `${hi(d.failed)}px` }} />
                    </span>
                    <span className="anxp-day" dir="ltr">{d.date.slice(8)}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {truncated && (
        /* A PARTIAL READ SAYS SO. PostgREST caps a read at 1,000 rows and this
           product has twice printed a capped count as a fact. */
        <p className="anxp-warn">{t('הטווח הזה גדול מדי לקריאה אחת, ולכן הגרף מציג חלק מהימים. המספרים למעלה מדויקים.')}</p>
      )}
    </div>
  );
}

/* ── the day's own sheet ─────────────────────────────────────────────────── */

export function PerformanceDaySheet({ day, onClose }: { day: PerformanceDay | null; onClose: () => void }) {
  const attempts = (day?.published ?? 0) + (day?.failed ?? 0);
  const rate = attempts > 0 ? ((day?.published ?? 0) / attempts) * 100 : null;
  return (
    <Sheet open={day !== null} onClose={onClose} title={day ? dayWords(day.date) : ''}>
      {day && (
        <ul className="anxp-rows">
          <li>
            <span>{t('פורסם בהצלחה')}</span>
            <b data-tone="good" dir="ltr">{day.published.toLocaleString('he-IL')}</b>
          </li>
          <li>
            <span>{t('נכשל')}</span>
            <b data-tone="bad" dir="ltr">{day.failed.toLocaleString('he-IL')}</b>
          </li>
          {day.skipped > 0 && (
            <li>
              <span>{t('דולגו')}</span>
              <b data-tone="skip" dir="ltr">{day.skipped.toLocaleString('he-IL')}</b>
            </li>
          )}
          <li>
            <span>{t('אחוז הצלחה')}</span>
            <b data-tone="brand" dir="ltr">{rate === null ? '—' : `${rate.toFixed(1)}%`}</b>
          </li>
        </ul>
      )}
    </Sheet>
  );
}

/**
 * THE DAY, IN THE PRODUCT'S OWN DATE FORMAT.
 *
 * It read `${d} ב${month} ${y}` first, and the "ב" is the problem: a single
 * letter glued to a month name is Hebrew grammar, not a sentence, and there
 * is nothing for the dictionary to answer with — dom-lang.test.ts caught it
 * as a wrapped string with no Russian. formatDateHe is what every other date
 * on this product prints (23.11.2026), it needs no grammar, and it reads the
 * same in both languages.
 */
export function dayWords(dateISO: string): string {
  return formatDateHe(`${dateISO}T12:00:00Z`);
}

/* ── the campaign's own line ─────────────────────────────────────────────── */

export function PerformanceHead({
  name,
  ordinal,
  cover,
  badge,
}: {
  name: string;
  ordinal: number;
  cover: string | null;
  badge: React.ReactNode;
}) {
  return (
    <div className="anxp-head">
      <span className="anxp-pic" aria-hidden>
        {cover ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={cover} alt="" loading="lazy" />
        ) : (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
            <rect x="3" y="4" width="18" height="16" rx="3" />
            <path d="m6 16 3.5-4 3 3L16 11l2 2.5" />
          </svg>
        )}
      </span>
      <span className="anxp-who">
        <b dir="auto" data-no-translate>{keep(name)}</b>
        <span className="anxp-no" dir="ltr">{`#${ordinal}`}</span>
      </span>
      {badge}
    </div>
  );
}

/* ── the window the screen is looking at ─────────────────────────────────── */

export type PerformanceRange = 'day' | 'week' | 'month';

/**
 * THE WINDOW, AS TWO LOCAL DATES — never as a count of milliseconds.
 *
 * Every day in this product is an Asia/Jerusalem calendar day (time.ts), and
 * "the last seven days" that is built by subtracting 7×24 hours lands an hour
 * early twice a year. `anchor` is the month being looked at; for היום and
 * 7 ימים the window ends tomorrow, so today is inside it.
 */
export function windowFor(range: PerformanceRange, anchorISO: string, todayISO: string): { from: string; to: string } {
  if (range === 'day') return { from: todayISO, to: addDaysISO(todayISO, 1) };
  if (range === 'week') return { from: addDaysISO(todayISO, -6), to: addDaysISO(todayISO, 1) };
  const [y, m] = anchorISO.split('-').map(Number);
  const first = `${y}-${String(m).padStart(2, '0')}-01`;
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  return { from: first, to: `${nextY}-${String(nextM).padStart(2, '0')}-01` };
}

/** The month the screen opens on: the one today is in. */
export function thisMonthISO(now: Date): string {
  return `${zonedDateISO(now).slice(0, 7)}-01`;
}

export function shiftMonth(anchorISO: string, by: number): string {
  const [y, m] = anchorISO.split('-').map(Number);
  const total = y * 12 + (m - 1) + by;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-01`;
}

/* ── the month strip, with its two arrows ────────────────────────────────── */

export function MonthPicker({
  anchorISO,
  onShift,
  disabled,
}: {
  anchorISO: string;
  onShift: (by: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="anxp-month">
      {/* NEXT IS THE LEFT ARROW IN HEBREW. The glyphs are mirrored by the
          direction of the page, so the one that points at the start of the
          line is the one that goes back in time. */}
      <button type="button" onClick={() => onShift(-1)} disabled={disabled} aria-label={t('החודש הקודם')}>
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m14 6-6 6 6 6" />
        </svg>
      </button>
      <b>{monthLabel(anchorISO)}</b>
      <button type="button" onClick={() => onShift(1)} disabled={disabled} aria-label={t('החודש הבא')}>
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m10 6 6 6-6 6" />
        </svg>
      </button>
    </div>
  );
}

/** The day sheet's open/closed state, kept here so the page stays short. */
export function useDaySheet(): [PerformanceDay | null, (d: PerformanceDay) => void, () => void] {
  const [day, setDay] = useState<PerformanceDay | null>(null);
  return [day, setDay, () => setDay(null)];
}
