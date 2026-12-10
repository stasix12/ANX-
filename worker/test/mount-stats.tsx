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
import { Badge, Card, SegmentedControl } from '@/components/social/ui';
import type { CampaignPerformance, PerformanceDay } from '@/lib/social/client';

/** 31 days of December 2026 — the days the suite reads back one by one. */
const RAW: [number, number, number][] = [
  /* [day, published, failed] — and one skipped on the 4th. */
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
  [18, 40, 2],
  [19, 41, 4],
  [20, 41, 3],
  [21, 48, 2],
  [22, 47, 1],
  [23, 44, 3],
  [24, 44, 2],
  [25, 42, 2],
  [26, 39, 3],
  [27, 43, 1],
  /* The three the chart is really measured on. */
  [28, 50, 1],
  [29, 0, 0],
  [30, 0, 5],
  [31, 57, 2],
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
  const { from, to } = windowFor(range, anchor, '2026-12-21');
  return (
    <div className="anxp-page">
      <Card padded={false} className="anxp-card">
        <PerformanceHead
          name="קמפיין ניקוי ספות"
          ordinal={38}
          cover={null}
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
          <h2 className="anxp-h2">ביצועים יומיים</h2>
          <PerformanceBars days={daySeries(perf.days, from, to)} onPick={setDay} truncated={perf.truncated} />
        </Card>
        <Card padded={false} className="anxp-card anxp-ringcard">
          <h2 className="anxp-h2">יחס ההצלחה</h2>
          <PerformanceRing perf={perf} />
        </Card>
      </div>

      <PerformanceDaySheet day={day} onClose={() => setDay(null)} />
    </div>
  );
}

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="social-theme" style={{ padding: 10 }}>
    <Screen />
  </div>,
);
