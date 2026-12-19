'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { SocialShell } from '@/components/social/SocialShell';
import { coverOf } from '@/components/social/PostCover';
import {
  MonthPicker,
  PerformanceBars,
  PerformanceDaySheet,
  PerformanceHead,
  PerformanceRing,
  PerformanceTotals,
  daySeries,
  shiftMonth,
  thisMonthISO,
  useDaySheet,
  windowFor,
  type PerformanceRange,
} from '@/components/social/CampaignPerformance';
import { Badge, ButtonLink, Card, EmptyState, Loading, Notice, SegmentedControl, Sheet } from '@/components/social/ui';
import { SearchIcon } from '@/components/icons';
import { campaignOrdinals } from '@/components/social/CampaignCard';
import { getCampaign, listCampaigns, listPostsForCampaign, readCampaignPerformance, type CampaignPerformance } from '@/lib/social/client';
import { friendlyMessage } from '@/lib/social/errors';
import { t } from '@/lib/social/i18n';
import { loadOrStall, zonedDateISO, zonedToUtc } from '@/lib/social/time';
import type { Campaign } from '@/lib/social/types';

/**
 * ─── ביצועי הקמפיין ───────────────────────────────────────────────────────
 *
 * "שדרוג עמוד ביצועי הקמפיין – רפרנס עיצובי מחייב."          10.12.2026
 *
 * A SCREEN OF ITS OWN, and not a block added to the campaign's control
 * centre. The reference draws a page with its own title and its own way back,
 * and the control centre is where a round is OPERATED — paused, stopped,
 * commented on, its queue read row by row. Those controls are untouched and
 * still at /social/campaigns/[id]; the chart button on the campaign tile
 * opens this one, and the tile's ⋯ carries "פרטי הקמפיין" to the other.
 *
 * EVERY NUMBER HERE IS A ROW IN social_queue — see readCampaignPerformance()
 * in client.ts, which also says why both bars are keyed on scheduled_at, why
 * a waiting publication is counted as neither a success nor a failure, and
 * why a retry cannot be counted twice. Nothing on this screen writes
 * anything: it reads four times and draws.
 */
export default function CampaignStatsPage() {
  const params = useParams<{ id: string }>();
  const id = String(params?.id ?? '');

  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [ordinal, setOrdinal] = useState(1);
  const [cover, setCover] = useState<string | null>(null);
  const [perf, setPerf] = useState<CampaignPerformance | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [range, setRange] = useState<PerformanceRange>('month');
  const [anchor, setAnchor] = useState(() => thisMonthISO(new Date()));
  const [day, pickDay, closeDay] = useDaySheet();
  const [explain, setExplain] = useState(false);

  /* The window the screen is looking at, as two local calendar dates. The
     query takes instants, so each end is turned into one at 00:00 Jerusalem —
     the same conversion every other day-bounded read in this product uses. */
  const today = zonedDateISO(new Date());
  const { from, to } = windowFor(range, anchor, today);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const [one, posts, numbers, all] = await loadOrStall(() => Promise.all([
        getCampaign(id),
        listPostsForCampaign(id),
        readCampaignPerformance(id, zonedToUtc(from, '00:00').toISOString(), zonedToUtc(to, '00:00').toISOString()),
        /* The ordinal is the number the owner knows a round by, and it is a
           position in the account's own list rather than a column — the same
           helper every other campaign surface uses. */
        listCampaigns(),
      ]));
      setCampaign(one);
      setOrdinal(campaignOrdinals(all)[id] ?? 1);
      const face = posts.find((p) => p.media?.length);
      setCover(coverOf(face?.media)?.url ?? null);
      setPerf(numbers);
      setError(null);
    } catch (err) {
      setError(friendlyMessage(err, 'לא הצלחנו לקרוא את הביצועים.'));
    } finally {
      setLoaded(true);
    }
  }, [id, from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!loaded && !campaign) {
    return (
      <SocialShell title="ביצועי הקמפיין">
        <Loading />
      </SocialShell>
    );
  }

  if (!campaign) {
    return (
      <SocialShell title="ביצועי הקמפיין">
        {error ? (
          <Notice tone="error">{error}</Notice>
        ) : (
          <EmptyState
            icon={<SearchIcon className="h-5 w-5" />}
            title="הסבב הזה לא קיים"
            description="ייתכן שהוא נמחק, או שהקישור ישן."
            action={<ButtonLink href="/social/campaigns" size="lg">לכל סבבי הפרסום</ButtonLink>}
          />
        )}
      </SocialShell>
    );
  }

  const live = campaign.status === 'active';
  const days = perf ? daySeries(perf.days, from, to) : [];

  return (
    /*
     * ─── 11.12.2026 · כותרת אחת, ולא שלוש ─────────────────────────────────
     *
     *   "להסיר את הכותרת הכפולה ואת כותרת המשנה מתחת לתפריט העליון."
     *
     * The shell prints the screen's name in the top bar AND again as the
     * page's own heading, and a lede under it — three lines saying the same
     * thing before the first number. `hideTitle` keeps the bar (which is the
     * navigation) and drops the repeat; the campaign's own card is the
     * heading this screen actually needs.
     */
    <SocialShell title="ביצועי הקמפיין" hideTitle>
      <div className="anxp-page">
        <Card padded={false} className="anxp-card">
          <PerformanceHead
            name={campaign.name}
            ordinal={ordinal}
            cover={cover}
            fromISO={from}
            toISO={to}
            badge={<Badge tone={live ? 'good' : 'neutral'} solid={live}>{live ? t('פעיל') : t('מושהה')}</Badge>}
          />
          {perf && <PerformanceTotals perf={perf} />}
        </Card>

        {/* THE FILTER AND THE MONTH, ON ONE LINE — "סינון לפי היום, 7 ימים
            וחודש" and "אפשרות מעבר בין חודשים". The arrows are disabled
            outside the month view rather than hidden: a control that vanishes
            is a control a person goes looking for. */}
        <div className="anxp-controls">
          <SegmentedControl
            value={range}
            onChange={(v) => setRange(v)}
            label={t('טווח')}
            variant="chips"
            size="sm"
            className="anxp-filters"
            options={[
              { value: 'day' as const, label: t('היום') },
              { value: 'week' as const, label: t('7 ימים') },
              { value: 'month' as const, label: t('חודש') },
            ]}
          />
          <MonthPicker anchorISO={anchor} onShift={(by) => setAnchor((a) => shiftMonth(a, by))} disabled={range !== 'month'} />
        </div>

        {error && <Notice tone="error">{error}</Notice>}

        <div className="anxp-two">
          <Card padded={false} className="anxp-card anxp-chartcard">
            <h2 className="anxp-h2">
              <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                <rect x="3" y="5" width="18" height="16" rx="3" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </svg>
              {t('ביצועים יומיים')}
            </h2>
            {perf ? (
              <PerformanceBars days={days} onPick={pickDay} truncated={perf.truncated} todayISO={today} />
            ) : (
              <Loading />
            )}
          </Card>
          <Card padded={false} className="anxp-card anxp-ringcard">
            <h2 className="anxp-h2">
              <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3a9 9 0 1 0 9 9h-9z" />
                <path d="M14 2.4A9 9 0 0 1 21.6 10H14z" />
              </svg>
              {t('סיכום ביצועים')}
            </h2>
            {perf ? <PerformanceRing perf={perf} onExplain={() => setExplain(true)} /> : <Loading />}
          </Card>
        </div>

        {/*
          ─── 11.12.2026 · ההסבר עבר לחלונית ────────────────────────────────
          "להעביר את טקסט ההסבר הארוך לחלונית מידע הנפתחת בלחיצה על אייקון
           מידע." Four lines of small print under the numbers is the part of
          a screen nobody reads and everybody scrolls past. It is one line
          and a mark now, and the mark is also the one on the third summary
          row — the row the explanation is about.
        */}
        <button type="button" className="anxp-explain" onClick={() => setExplain(true)}>
          <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5.5M12 7.8v.4" />
          </svg>
          {t('מידע על אופן חישוב הנתונים')}
        </button>

        <ButtonLink href={`/social/campaigns/${id}`} variant="secondary" size="lg">
          {t('פרטי הקמפיין')}
        </ButtonLink>
      </div>

      <PerformanceDaySheet day={day} onClose={closeDay} />
      <Sheet open={explain} onClose={() => setExplain(false)} title={t('איך הנתונים נספרים')}>
        <ul className="anxp-explainrows">
          <li>{t('הספירה היא לפי היום שאליו הפרסום תוזמן, בשעון ישראל.')}</li>
          <li>{t('פרסום שיצא נספר כהצלחה, ופרסום שנכשל נספר ככישלון.')}</li>
          <li>{t('פרסום שממתין לאישור, שממתין בתור או שעובד מחזיק אותו עכשיו אינו נספר כהצלחה ואינו נספר ככישלון.')}</li>
          <li>{t('פרסום שדולג — למשל כדי למנוע כפילות — נספר בנפרד.')}</li>
          <li>{t('פרסום שהושק מחדש נספר פעם אחת בלבד, לפי התוצאה האחרונה שלו.')}</li>
          <li>{t('אחוז ההצלחה מחושב מתוך הפרסומים שהתקבלה עבורם תוצאה סופית בלבד.')}</li>
        </ul>
      </Sheet>
    </SocialShell>
  );
}
