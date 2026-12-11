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

/**
 * ─── 10.12.2026 (ii) · "להוסיף אייקון מתאים לכל מדד" ──────────────────────
 *
 * Four tiles on ONE row at every width, each one an icon over a figure over
 * its name — the reference's own shape, and the reason the icons are here:
 * at 390px a tile is 84px wide and the word under the number is 10px, so the
 * mark above it is what a person reads first. Drawn inline rather than taken
 * from components/icons: these four are 18px glyphs on a tinted disc, a size
 * and a treatment that exist nowhere else in the product.
 */
export function PerformanceTotals({ perf }: { perf: CampaignPerformance }) {
  return (
    <div className="anxp-totals">
      <Figure label={t('סה״כ ניסיונות')} value={perf.attempts} tone="plain" icon={<PeopleMark />} />
      <Figure label={t('פורסם בהצלחה')} value={perf.published} tone="good" icon={<TickMark />} />
      <Figure label={t('נכשל')} value={perf.failed} tone="bad" icon={<CrossMark />} />
      <Figure
        label={t('אחוז הצלחה')}
        /* NULL IS NOT ZERO. A window in which nothing has been decided yet has
           no success rate at all, and "0%" over it reads as a catastrophe. */
        value={perf.rate === null ? '—' : `${perf.rate.toFixed(1)}%`}
        tone="brand"
        icon={<TargetMark />}
      />
    </div>
  );
}

function Figure({
  label,
  value,
  tone,
  icon,
}: {
  label: string;
  value: number | string;
  tone: 'plain' | 'good' | 'bad' | 'brand';
  icon: React.ReactNode;
}) {
  return (
    <p className="anxp-fig" data-tone={tone}>
      <span className="anxp-figmark" aria-hidden>{icon}</span>
      <b dir="ltr">{typeof value === 'number' ? value.toLocaleString('he-IL') : value}</b>
      <span className="anxp-figname">{label}</span>
    </p>
  );
}

function PeopleMark() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
      <path d="M16 6.2a3 3 0 0 1 0 5.6M17.5 19a5.4 5.4 0 0 0-2-4.2" />
    </svg>
  );
}

function TickMark() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.4 2.6 2.6L16 9.6" />
    </svg>
  );
}

function CrossMark() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="m9 9 6 6M15 9l-6 6" />
    </svg>
  );
}

function TargetMark() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="8.4" />
      <circle cx="12" cy="12" r="3.4" />
      <path d="M12 3.6v2.4M12 18v2.4M3.6 12H6M18 12h2.4" />
    </svg>
  );
}

/* ── the summary, beside its ring ────────────────────────────────────────── */

/**
 * ─── 10.12.2026 (ii) · "לשמור על מבנה אופקי וקומפקטי בהתאם לתמונה" ───────
 *
 * The ring and its figures stand SIDE BY SIDE, which is the reference's own
 * arrangement and the one that fits a phone: stacked, the same card was 420px
 * tall and pushed everything under it off the screen.
 *
 * THE DONUT IS ONE CIRCLE WITH TWO DASHES. No charting library is installed
 * in this product and none is added for a ring: `stroke-dasharray` over a
 * circle of known circumference is the whole of it. The green arc is the
 * published share of what was DECIDED — published + failed — so the ring, the
 * percentage in its middle and the figure in the card above all answer the
 * same question with the same denominator.
 */
export function PerformanceRing({ perf, onExplain }: { perf: CampaignPerformance; onExplain?: () => void }) {
  const R = 54;
  const C = 2 * Math.PI * R;
  const share = perf.attempts > 0 ? perf.published / perf.attempts : 0;
  const fail = perf.rate === null ? null : 100 - perf.rate;
  /* ONE ROW FOR THE TWO THAT ARE NEITHER. 'skipped' is where duplicate
     prevention lands and the rest are still waiting for a result — different
     reasons, the same answer to "did it go out", and the reference gives them
     one line with the mark that opens the explanation. */
  const neither = perf.skipped + perf.waiting;
  return (
    <div className="anxp-sum2">
      <ul className="anxp-key">
        <li>
          <i className="anxp-mark" data-tone="good" aria-hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="m6 12.5 4 4 8-8.5" />
            </svg>
          </i>
          <span>{t('פורסם בהצלחה')}</span>
          <b dir="ltr">{perf.published.toLocaleString('he-IL')}</b>
          <em className="anxp-share" data-tone="good" dir="ltr">
            {perf.rate === null ? '—' : `${perf.rate.toFixed(1)}%`}
          </em>
        </li>
        <li>
          <i className="anxp-mark" data-tone="bad" aria-hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="m7 7 10 10M17 7 7 17" />
            </svg>
          </i>
          <span>{t('נכשל')}</span>
          <b dir="ltr">{perf.failed.toLocaleString('he-IL')}</b>
          <em className="anxp-share" data-tone="bad" dir="ltr">{fail === null ? '—' : `${fail.toFixed(1)}%`}</em>
        </li>
        <li>
          <i className="anxp-mark" data-tone="skip" aria-hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="8.6" />
              <path d="M12 7.6V12l3 1.8" />
            </svg>
          </i>
          <span>{t('דולגו / ממתין')}</span>
          <b dir="ltr">{neither.toLocaleString('he-IL')}</b>
          {onExplain && (
            <button type="button" className="anxp-why" onClick={onExplain} aria-label={t('מידע על אופן חישוב הנתונים')}>
              <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5.5M12 7.8v.4" />
              </svg>
            </button>
          )}
        </li>
      </ul>
      <div className="anxp-ring">
        <svg viewBox="0 0 140 140" role="img" aria-label={`${t('אחוז הצלחה')}: ${perf.rate === null ? t('אין נתונים') : `${perf.rate.toFixed(1)}%`}`}>
          {/* The red is the whole ring and the green covers its share of it,
              so the two can never disagree about what is left over. */}
          <circle className="anxp-ringbad" cx="70" cy="70" r={R} fill="none" strokeWidth="15" />
          <circle
            className="anxp-ringgood"
            cx="70"
            cy="70"
            r={R}
            fill="none"
            strokeWidth="15"
            strokeDasharray={`${C * share} ${C}`}
            /* From the top, clockwise — the reference's own start. */
            transform="rotate(-90 70 70)"
          />
        </svg>
        <span className="anxp-ringmid">
          <b dir="ltr">{perf.rate === null ? '—' : `${perf.rate.toFixed(1)}%`}</b>
          <span>{t('הצלחה')}</span>
        </span>
      </div>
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
/** The lines the axis prints and the plot draws behind the columns. */
const STEPS = [1, 5 / 6, 4 / 6, 3 / 6, 2 / 6, 1 / 6, 0];

export function PerformanceBars({
  days,
  onPick,
  truncated,
  todayISO,
}: {
  days: PerformanceDay[];
  onPick: (day: PerformanceDay) => void;
  truncated: boolean;
  /** Everything after this is still to come — see `ahead` below. */
  todayISO: string;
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
              chart without one is a shape rather than a measurement. Seven
              steps, the top one the tallest day rounded up to a round number,
              each with the thin line the reference draws across the plot. */}
          <ul className="anxp-axis" aria-hidden>
            {STEPS.map((f) => (
              <li key={f}>{Math.round(top * f)}</li>
            ))}
          </ul>
          <div className="anxp-scroll min-w-0" role="group" aria-label={t('ביצועים יומיים')}>
            {/* THE LINES ARE BEHIND THE COLUMNS AND SCROLL WITH THEM, so a
                bar is read against the line it actually crosses. Drawn as
                siblings rather than as a background image, because the track
                is 150px of a flex row and a repeating gradient would drift by
                a pixel at every scale. */}
            <ul className="anxp-lines" aria-hidden>
              {STEPS.map((f) => (
                <li key={f} />
              ))}
            </ul>
            <div className="anxp-plot">
              {days.map((d) => {
                const total = d.published + d.failed;
                /* "ימים עתידיים יוצגו ללא נתוני ביצועים" — and they already
                   hold none, because a row that has not gone out is neither
                   published nor failed. The attribute is what greys the day's
                   own number under the empty track, so tomorrow reads as
                   "not yet" rather than as "nothing happened". */
                const ahead = d.date > todayISO;
                const hi = (n: number) => (n === 0 ? 0 : Math.max(3, Math.round((n / top) * 150)));
                /* The column's own measurements, computed once: the two
                   segments, the height they add up to — which is where the
                   day's total has to sit — and whether the red is too thin to
                   hold its own figure. */
                const hGood = hi(d.published);
                const hBad = hi(d.failed);
                const colH = hGood + hBad;
                /* ON A DAY THAT ONLY FAILED the column is red from end to end
                   and the total above it IS the failure count, so a second
                   figure saying the same thing reads as a fault. The red's own
                   figure is drawn only where there is a green to tell it
                   apart from. */
                const bothColours = d.published > 0 && d.failed > 0;
                const outside = bothColours && hBad < 14;
                return (
                  <button
                    type="button"
                    key={d.date}
                    className="anxp-col"
                    data-ahead={ahead ? 'yes' : 'no'}
                    onClick={() => onPick(d)}
                    title={`${d.date} · ${t('פורסם בהצלחה')} ${d.published} · ${t('נכשל')} ${d.failed}`}
                    aria-label={`${d.date}: ${t('פורסם בהצלחה')} ${d.published}, ${t('נכשל')} ${d.failed}`}
                  >
                    {/*
                      ─── 11.12.2026 · הירוק על ציר האפס, האדום מעליו ──────
                      "לוודא שהחלק האדום נמצא מעל ציר האפס ומהווה חלק
                       מהעמודה המצטברת."
                      The red used to be the column's BASE, so on a day with
                      one failure out of fifty it was a 3px sliver sitting on
                      the axis line — indistinguishable from the axis itself,
                      and it pushed the green off the zero line so the green's
                      height no longer read against the gridlines. The green
                      starts at zero now and the red is stacked on top of it:
                      the whole column is the day's attempts, its lower part
                      is what went out, and the red is unmistakably inside the
                      column rather than under it.

                      `data-top` SO THE ROUNDED CORNER IS ON THE COLUMN'S OWN
                      TOP, whichever segment happens to be there.
                    */}
                    <span className="anxp-stack" data-top={d.failed > 0 ? 'bad' : 'good'}>
                      {/*
                        ─── 11.12.2026 · הסכום יושב על העמודה, לא על השורה ──
                        "למקם את סך הפרסומים היומי ישירות מעל כל עמודה בהתאם
                         לגובה שלה."
                        It stood on one baseline over the whole chart, so the
                        number above a day of 2 floated 140px above it and
                        belonged to nothing. Pinned to this column's own top
                        instead: `bottom` is the bar's height, so the figure
                        rides it.
                      */}
                      {total > 0 && (
                        <b className="anxp-sum" dir="ltr" style={{ bottom: `${colH + (outside ? 18 : 3)}px` }}>
                          {total}
                        </b>
                      )}
                      <span className="anxp-bar" data-tone="good" style={{ height: `${hGood}px` }}>
                        {/*
                          ─── 11.12.2026 · המספר בתוך הצבע שלו ───────────────
                          "להציג מספר הצלחות בתוך העמודה הירוקה ומספר כישלונות
                           בתוך החלק האדום. כאשר החלק האדום קטן מדי, להציג את
                           המספר בסמוך אליו."
                          INSIDE ONLY WHILE IT FITS. 20px is two lines of this
                          type plus its air; under that the glyphs are clipped
                          by their own segment and a cut figure is a wrong
                          figure. White on both fills is 3.4 and 3.8 against
                          the 3:1 a graphic object needs.
                        */}
                        {hGood >= 20 && <i dir="ltr">{d.published}</i>}
                      </span>
                      <span className="anxp-bar" data-tone="bad" style={{ height: `${hBad}px` }}>
                        {bothColours && hBad >= 14 && <i dir="ltr">{d.failed}</i>}
                      </span>
                      {/* AND WHEN THE RED IS TOO THIN TO HOLD IT, the figure
                          sits immediately above the segment — which, now that
                          the red is the top of the column, is right beside it.
                          The day's total steps up by a line to make room, so
                          the two never overlap. */}
                      {outside && (
                        <b className="anxp-badout" dir="ltr" style={{ bottom: `${colH + 2}px` }}>
                          {d.failed}
                        </b>
                      )}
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
  fromISO,
  toISO,
}: {
  name: string;
  ordinal: number;
  cover: string | null;
  badge: React.ReactNode;
  /** The window every figure on this screen was counted over. */
  fromISO: string;
  toISO: string;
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
        {/* ─── THE WINDOW, WRITTEN ON THE CARD ───────────────────────────
            The reference prints the dates the figures were counted over, and
            it is the one line that keeps the four numbers honest: 1,248 is
            not "the campaign", it is the campaign between two days. The
            second date is the last day INSIDE the window — the window itself
            ends at the following midnight, and printing that date would
            claim a day that was not counted. */}
        <span className="anxp-when" dir="ltr">
          <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <rect x="3" y="5" width="18" height="16" rx="3" />
            <path d="M3 10h18M8 3v4M16 3v4" />
          </svg>
          {`${formatDateHe(`${fromISO}T12:00:00Z`)} – ${formatDateHe(`${addDaysISO(toISO, -1)}T12:00:00Z`)}`}
        </span>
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
      <b>
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <rect x="3" y="5" width="18" height="16" rx="3" />
          <path d="M3 10h18M8 3v4M16 3v4" />
        </svg>
        {monthLabel(anchorISO)}
      </b>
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
