/*
 * ─── מסך ביצועי הקמפיין, מורכב באמת ──────────────────────────────────────
 *
 * The entry point campaign-stats.test.ts bundles. It draws the SAME
 * components the screen draws, inside the same card shells, so what the suite
 * measures is the screen and not a copy of it.
 *
 * THE FIXTURE IS A MONTH THAT COULD HAVE HAPPENED, and every number in it is
 * stated here so the suite can assert the screen prints exactly these and not
 * something it rounded, estimated or carried over from the reference image.
 * It is deliberately NOT the image's 1,248 / 1,186 / 62: a fixture that
 * repeats the reference cannot catch a page that hard-codes it.
 *
 * ITS SHAPE IS THE ONE THAT BREAKS CHARTS: a 31-day month with a tall day
 * (57), an empty day (0), a day that only failed, a day with a single failure
 * against fifty successes — the 3px floor — and a day with no successes at
 * all. A fixture of similar days measures nothing.
 */
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import {
  MonthPicker,
  PerformanceBars,
  PerformanceDaySheet,
  PerformanceHead,
  PerformanceRing,
  PerformanceTotals,
  daySeries,
  shiftMonth,
  windowFor,
  type PerformanceRange,
} from '@/components/social/CampaignPerformance';
import { Badge, Card, SegmentedControl, Sheet } from '@/components/social/ui';
import type { CampaignPerformance, PerformanceDay } from '@/lib/social/client';

/** 31 days of December 2026 — the days the suite reads back one by one. */
const RAW: [number, number, number][] = [
  /* [day, published, failed] — and one skipped on the 4th.
   *
   * TODAY IS THE 21st in this fixture, so the ten days after it carry
   * NOTHING: a publication cannot have succeeded or failed on a day that has
   * not happened, and a fixture that gives tomorrow a result measures a
   * screen the database can never produce. "ימים עתידיים יוצגו ללא נתוני
   * ביצועים" is therefore asserted against the real shape of the data.
   *
   * The three days the chart is really measured on sit in the PAST for the
   * same reason: the 18th failed and published nothing (a red column with a
   * rounded top), the 19th is the tallest day (the scale), and the 20th is
   * one failure against fifty successes — 2.9px of 150, the whole point of
   * the 3px floor. */
  [1, 30, 2],
  [2, 25, 3],
  [3, 34, 1],
  [4, 36, 4],
  [5, 35, 3],
  [6, 34, 2],
  [7, 40, 2],
  [8, 42, 3],
  [9, 40, 1],
  [10, 37, 2],
  [11, 33, 4],
  [12, 41, 3],
  [13, 46, 2],
  [14, 43, 3],
  [15, 42, 1],
  [16, 38, 2],
  [17, 36, 3],
  [18, 0, 5],
  [19, 57, 2],
  [20, 50, 1],
  [21, 48, 2],
  [22, 0, 0],
  [23, 0, 0],
  [24, 0, 0],
  [25, 0, 0],
  [26, 0, 0],
  [27, 0, 0],
  [28, 0, 0],
  [29, 0, 0],
  [30, 0, 0],
  [31, 0, 0],
];

const days: PerformanceDay[] = RAW.map(([d, published, failed]) => ({
  date: `2026-12-${String(d).padStart(2, '0')}`,
  published,
  failed,
  skipped: d === 4 ? 6 : 0,
}));

const published = RAW.reduce((n, [, p]) => n + p, 0);
const failed = RAW.reduce((n, [, , f]) => n + f, 0);
const attempts = published + failed;

const perf: CampaignPerformance = {
  published,
  failed,
  skipped: 6,
  waiting: 9,
  attempts,
  rate: (published / attempts) * 100,
  days,
  truncated: false,
};

declare global {
  interface Window {
    /** What the fixture holds, so the suite asserts the screen against it. */
    __perf?: { published: number; failed: number; attempts: number; rate: number; days: PerformanceDay[] };
  }
}
window.__perf = { published, failed, attempts, rate: perf.rate as number, days };

function Screen() {
  const [range, setRange] = useState<PerformanceRange>('month');
  const [anchor, setAnchor] = useState('2026-12-01');
  const [day, setDay] = useState<PerformanceDay | null>(null);
  const [explain, setExplain] = useState(false);
  const { from, to } = windowFor(range, anchor, '2026-12-21');
  return (
    <div className="anxp-page">
      <Card padded={false} className="anxp-card">
        <PerformanceHead
          name="קמפיין ניקוי ספות"
          ordinal={38}
          cover={null}
          fromISO={from}
          toISO={to}
          badge={<Badge tone="good" solid>פעיל</Badge>}
        />
        <PerformanceTotals perf={perf} />
      </Card>

      <div className="anxp-controls">
        <SegmentedControl
          value={range}
          onChange={(v) => setRange(v)}
          label="טווח"
          variant="chips"
          size="sm"
          className="anxp-filters"
          options={[
            { value: 'day' as const, label: 'היום' },
            { value: 'week' as const, label: '7 ימים' },
            { value: 'month' as const, label: 'חודש' },
          ]}
        />
        <MonthPicker anchorISO={anchor} onShift={(by) => setAnchor((a) => shiftMonth(a, by))} disabled={range !== 'month'} />
      </div>

      <div className="anxp-two">
        <Card padded={false} className="anxp-card anxp-chartcard">
          <h2 className="anxp-h2">
              <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <rect x="3" y="5" width="18" height="16" rx="3" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </svg>
              ביצועים יומיים
            </h2>
          <PerformanceBars days={daySeries(perf.days, from, to)} onPick={setDay} truncated={perf.truncated} todayISO="2026-12-21" />
        </Card>
        <Card padded={false} className="anxp-card anxp-ringcard">
          <h2 className="anxp-h2">
              <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3a9 9 0 1 0 9 9h-9z" />
                <path d="M14 2.4A9 9 0 0 1 21.6 10H14z" />
              </svg>
              סיכום ביצועים
            </h2>
          <PerformanceRing perf={perf} onExplain={() => setExplain(true)} />
        </Card>
      </div>

      {/* The one line that replaced four lines of small print, and the sheet
          behind it — both measured, because the suite has to see that the
          explanation is still reachable after it left the page. */}
      <button type="button" className="anxp-explain" onClick={() => setExplain(true)}>
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5.5M12 7.8v.4" />
        </svg>
        מידע על אופן חישוב הנתונים
      </button>

      <PerformanceDaySheet day={day} onClose={() => setDay(null)} />
      <Sheet open={explain} onClose={() => setExplain(false)} title="איך הנתונים נספרים">
        <ul className="anxp-explainrows">
          <li>הספירה היא לפי היום שאליו הפרסום תוזמן, בשעון ישראל.</li>
          <li>פרסום שיצא נספר כהצלחה, ופרסום שנכשל נספר ככישלון.</li>
          <li>פרסום שממתין לאישור, שממתין בתור או שעובד מחזיק אותו עכשיו אינו נספר כהצלחה ואינו נספר ככישלון.</li>
          <li>פרסום שדולג — למשל כדי למנוע כפילות — נספר בנפרד.</li>
          <li>פרסום שהושק מחדש נספר פעם אחת בלבד, לפי התוצאה האחרונה שלו.</li>
          <li>אחוז ההצלחה מחושב מתוך הפרסומים שהתקבלה עבורם תוצאה סופית בלבד.</li>
        </ul>
      </Sheet>
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="social-theme" style={{ padding: 10 }}>
    <Screen />
  </div>,
);
