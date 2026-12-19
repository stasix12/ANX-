'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { CampaignProgressBar } from '@/components/social/CampaignProgressBar';
import { CampaignCommentSheet, runLabelOf, useLastRunScope } from '@/components/social/CampaignCommentSheet';
import { CommentState } from '@/components/social/CommentState';
import { CampaignReach } from '@/components/social/CampaignReach';
import { ProgressRing } from '@/components/social/ProgressRing';
import { QueueSections } from '@/components/social/QueueSections';
import { SocialShell } from '@/components/social/SocialShell';
import { Timeline } from '@/components/social/Timeline';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Loading,
  Notice,
  SegmentedControl,
  Tile,
  TONE_FILL,
  useConfirm,
  useToast,
  ButtonLink,
  type Tone,
} from '@/components/social/ui';
import {
  campaignQueueWithStats,
  cancelQueueItem,
  confirmQueueItem,
  campaignCounts,
  type CountsRead,
  getBrowserSettings,
  getCampaign,
  getControl,
  getLimits,
  lastPublishedAt,
  listPostsForCampaign,
  listWorkers,
  pauseCampaign,
  retryQueueItem,
  commentProgress,
  queueCampaignComment,
  retryFailedComments,
  screenshotUrl,
  stopCampaign,
  type QueueRow,
} from '@/lib/social/client';
import { COMMENT_TONE, commentNeedsHuman, commentRank, type CommentStatus } from '@/lib/social/comments';
import {
  RUN_STATE_LABEL,
  campaignState,
  canPauseRun,
  canResumeRun,
  cancellableRows,
  runBadge,
  runProgress,
  type CampaignState,
} from '@/lib/social/campaign';
import { checkCampaignInvariants, takeUnreported } from '@/lib/social/invariants';
import { logClientActivity } from '@/lib/social/client';
import { agree, formatDateTimeHe, formatTimeHe, loadOrStall, relativeHe, zonedDateISO } from '@/lib/social/time';
import { projectOne, projectQueue, spacingFrom, type AccountSpacing } from '@/lib/social/projection';
import { readRepeat, readSchedule } from '@/lib/social/campaign-schedule';
import { ltr } from '@/components/social/DateTime';
import type { Campaign, ControlSettings, Post } from '@/lib/social/types';
import { friendlyMessage } from '@/lib/social/errors';
import { CommentShot } from '@/components/social/CommentShot';
import { CalendarIcon, CheckCircleIcon, ClipboardListIcon, PauseIcon, SearchIcon } from '@/components/icons';

/**
 * The campaign control centre — the screen the owner keeps open while a
 * campaign runs. Everything on it is read from the campaign's own queue
 * rows every five seconds: progress, when it started, when the plan ends,
 * what goes out next and where.
 *
 * Pause / Resume / Stop are real operations, not display state:
 *   Pause  — the rules engine parks every row of a paused campaign, so the
 *            queue keeps its slots and nothing is lost.
 *   Resume — flips the campaign back; the same rows continue from where
 *            they stopped.
 *   Stop   — cancels everything that has not started (with a confirmation),
 *            lets a job already running finish, and keeps the history.
 */
/* Pending first: it is the part still moving, and the part worth watching. */

export default function CampaignControlCenter() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [rows, setRows] = useState<QueueRow[] | null>(null);
  const [commentOpen, setCommentOpen] = useState(false);
  /* The run the sheet is about, read when it opens. `id` is this screen's own
     round, so the hook is given it only while the sheet is up. */
  const { scope: commentScope, failed: commentFailed } = useLastRunScope(commentOpen ? id : null);
  const [posts, setPosts] = useState<Post[]>([]);
  const [state, setState] = useState<CampaignState<QueueRow> | null>(null);
  /* The global pause. This screen never read it, so the run badge said "רץ"
     with a live dot directly under its own header's amber "מושהה" toggle. */
  const [control, setControl] = useState<ControlSettings | null>(null);
  /*
   * Whether the PC that publishes to groups is connected.
   *
   * runBadge() takes this and turns "רץ" into "לא רץ — המחשב לא מחובר", and
   * the dashboard and the runs list both hand it over. This screen did not, so
   * one run wore two different badges depending on which screen the owner
   * happened to be looking at — the exact class of contradiction the rest of
   * this module exists to prevent. `null` until the first read, so the badge
   * never claims the PC is off merely because nothing has answered yet.
   */
  const [workerOnline, setWorkerOnline] = useState<boolean | null>(null);
  const [tab, setTab] = useState<'queue' | 'timeline'>('queue');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /* Distinct from `campaign`: a finished fetch that found nothing is not loading. */
  const [loaded, setLoaded] = useState(false);
  /*
   * THE ACCOUNT-WIDE FLOOR, so this screen's times are the same times the
   * dashboard's are.
   *
   * "הפרסום הבא" here printed the raw `scheduled_at`, exactly as the
   * dashboard's queue list used to, while the run card on the dashboard
   * printed the instant the engine will actually use. Three surfaces, two
   * answers. They all read projectOne() now, which needs the account's two gap
   * settings and its last publication.
   *
   * THE TWO SETTINGS ARE READ ONCE AND THE INSTANT EVERY TICK, deliberately.
   * This screen polls every five seconds and is already the most expensive one
   * in the product (83 requests and 12.8 MB in a measured 63-second window);
   * `limits` and `browser` are settings rows that change when the owner opens
   * a panel, so re-reading them 720 times an hour would be 1,440 requests for
   * two numbers. The account's last publication does move while a run is
   * going, so that one rides the existing round trip — one lightweight head
   * row on top of the eighty-three already there.
   */
  const [spacing, setSpacing] = useState<AccountSpacing | null>(null);
  const [accountLastPublished, setAccountLastPublished] = useState<string | null>(null);
  const toast = useToast();
  const confirm = useConfirm();

  const load = useCallback(async () => {
    try {
      const [c, q, p, ctrl, workers, lastPublished, counts] = await loadOrStall(() => Promise.all([
        getCampaign(id),
        campaignQueueWithStats(id),
        listPostsForCampaign(id),
        getControl(),
        listWorkers().catch(() => null),
        /* The ACCOUNT's last publication, not this campaign's — see `spacing`
           above. A failure here must not fail the screen: no instant means no
           account floor, which is the answer this screen gave before it asked
           the question at all. */
        lastPublishedAt().catch(() => null),
        /*
         * THE EXACT COUNTS, the same ones the dashboard reads.
         *
         * This screen built its state as `campaignState(q.rows, c, { truncated })`
         * — rows from a read capped at CAMPAIGN_QUEUE_LIMIT, and with
         * `todayOnly` omitted entirely. So for a repeating round the dashboard
         * showed TODAY'S figures (with the word "היום" in the sentence) and
         * this screen showed the round's whole life, capped, with the same
         * words and no label. One round, two numbers, neither saying which it
         * was — which is the contradiction between screens the owner reported.
         *
         * Null when the database has not run social-latest.sql: the rows are
         * counted as before and `truncated` says the numbers are partial.
         */
        campaignCounts([id]).catch((): CountsRead => ({ kind: 'read-failed' })),
      ]));
      setCampaign(c);
      setRows(q.rows);
      setPosts(p);
      setControl(ctrl);
      setAccountLastPublished(lastPublished);
      if (workers) setWorkerOnline(workers.some((w) => w.online));
      /* A repeating round is counted for TODAY on every screen, not only on
         the dashboard — see the read above. readRepeat() is the one reader of
         those two columns, so the two screens cannot disagree about whether
         this round repeats either. */
      const todayOnly = readRepeat(c).enabled;
      const exact = counts.kind === 'exact' ? counts.map[id] : undefined;
      const next = campaignState(q.rows, c, {
        truncated: exact ? false : q.truncated,
        todayOnly,
        /* q.truncated IS a per-campaign cap here — rows.length >= the ceiling
           on THIS round's own feed — so a cut read really is "too big". */
        countsNote: exact ? null : q.truncated ? 'too-big' : counts.kind === 'exact' ? null : counts.kind,
        counts: exact
          ? { progress: todayOnly ? exact.today : exact.lifetime, everPublished: exact.lifetime.published ?? 0 }
          : undefined,
      });
      setState(next);
      // A count that disagrees with itself is reported in Hebrew through the
      // activity log the owner already reads — never as an error on screen.
      if (!q.truncated) {
        for (const v of takeUnreported(checkCampaignInvariants(next, { campaignId: id, campaignName: c?.name ?? null }), `campaign:${id}`)) {
          void logClientActivity('warn', `invariant_${v.code}`, `אי-התאמה בספירת הפרסומים — ${v.message}`, v.meta);
        }
      }
      setError(null);
    } catch (err) {
      setError(friendlyMessage(err, 'טעינה נכשלה.'));
    } finally {
      setLoaded(true);
    }
  }, [id]);

  /*
   * Five seconds, guarded.
   *
   * This is the screen an owner naturally leaves open to watch a run, and it
   * was the most expensive thing in the product: measured in a PRODUCTION
   * build against a 5 000-row queue, 83 requests and 12.81 MB of JSON in a
   * 63-second window — 0.94 MB every five seconds, re-reading up to
   * CAMPAIGN_QUEUE_LIMIT rows with three joins so that a handful of them
   * could change. An hour of watching is roughly 730 MB on a metered Israeli
   * mobile plan.
   *
   * The in-flight guard stops the reads stacking on a slow connection, and
   * pausing while the tab is hidden stops the whole thing entirely when
   * nobody is looking; returning to the tab reads immediately, so what the
   * owner sees on return is current. Making the read itself narrower is a
   * data-layer change and is flagged rather than attempted here.
   */
  /*
   * THE TWO GAP SETTINGS, ONCE. See `spacing` above for why this is not in the
   * five-second poll. A failure leaves it null, and null means "no account
   * floor" — the campaign's own window and gap still apply, which are the two
   * gates the owner sets per campaign.
   */
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const [limits, browser] = await loadOrStall(() => Promise.all([getLimits(), getBrowserSettings()]));
        if (alive) setSpacing(spacingFrom(limits, browser, null));
      } catch {
        /* Left null on purpose — see above. */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    let running = false;
    const tick = async () => {
      if (!alive || running || document.visibilityState === 'hidden') return;
      running = true;
      try {
        await load();
      } finally {
        running = false;
      }
    };
    tick();
    const t = setInterval(tick, 5000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);

  /**
   * A write, and an honest answer about whether it landed.
   *
   * The three queue writes below — retryQueueItem, cancelQueueItem and
   * confirmQueueItem — are all guarded in client.ts: each filters on the
   * statuses the action is valid from and returns FALSE when it matched no
   * row. This screen polls every five seconds, so a row on it can be that
   * stale, and the guard is what stops a tap on a stale row from stamping a
   * publication that has since gone out or been cancelled.
   *
   * This used to discard that boolean and toast `done` unconditionally, so a
   * write that deliberately changed nothing still reported "אושר לפרסום" —
   * automation presented as having happened. `false` now gets `stale` instead,
   * and the reload right after shows the owner the real state.
   */
  async function act(key: string, fn: () => Promise<unknown>, done: string, stale = 'הפרסום כבר השתנה — רועננו את המסך.') {
    setBusy(key);
    try {
      const result = await fn();
      // Only an explicit `false` is a no-op; every other write returns void.
      toast(result === false ? stale : done, result === false ? 'info' : 'success');
      await load();
    } catch (err) {
      toast(friendlyMessage(err, 'הפעולה נכשלה.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function onStop() {
    const pending = state ? cancellableRows(state.progress) : 0;
    const ok = await confirm.ask({
      title: 'לעצור את הסבב?',
      body: (
        <>
          <p>
            {pending > 0 ? `${pending} פרסומים שטרם התחילו יבוטלו.` : 'אין פרסומים ממתינים לביטול.'} פרסום שרץ ברגע זה יסתיים בבטחה, וכל מה
            שכבר פורסם נשאר בהיסטוריה.
          </p>
          <p className="mt-2 font-bold">אי אפשר לבטל את הפעולה הזו.</p>
        </>
      ),
      confirmLabel: 'עצור סבב',
      danger: true,
    });
    if (ok) await act('stop', () => stopCampaign(id), 'הסבב נעצר.');
  }

  const queueActions = {
    onRetry: (row: QueueRow) => act(`retry-${row.id}`, () => retryQueueItem(row.id), 'הוחזר לתור.'),
    onRunNow: (row: QueueRow) => act(`now-${row.id}`, () => retryQueueItem(row.id), 'יפורסם בריצה הקרובה.'),
    onConfirm: (row: QueueRow) => act(`ok-${row.id}`, () => confirmQueueItem(row.id), 'אושר לפרסום.'),
    onCancel: async (row: QueueRow) => {
      const ok = await confirm.ask({
        title: 'לבטל את הפרסום?',
        body: `הפרסום ל-"${row.target?.name ?? 'היעד'}" לא יישלח.`,
        confirmLabel: 'בטל',
        danger: true,
      });
      if (ok) await act(`cancel-${row.id}`, () => cancelQueueItem(row.id), 'הפרסום בוטל.');
    },
    onScreenshot: (row: QueueRow) =>
      row.screenshot_path && screenshotUrl(row.screenshot_path).then((u) => u && window.open(u, '_blank', 'noreferrer')),
  };

  if (!campaign && !error && !loaded) {
    return (
      <SocialShell title="סבב">
        <Loading />
      </SocialShell>
    );
  }

  if (!campaign) {
    /* A campaign that is simply gone is not an error the owner caused — say so
       plainly and offer the way back, rather than a red banner or a spinner
       that never resolves. */
    return (
      <SocialShell title="סבב">
        {error ? (
          <Notice tone="error">{error}</Notice>
        ) : (
          <EmptyState
            icon={<SearchIcon className="h-5 w-5" />}
            title="הסבב הזה לא קיים"
            description="ייתכן שהוא נמחק, או שהקישור ישן."
            action={
              <ButtonLink href="/social/campaigns" size="lg">לכל סבבי הפרסום</ButtonLink>
            }
          />
        )}
      </SocialShell>
    );
  }

  const closed = state?.state === 'completed' || state?.state === 'stopped';
  /* One opinion about the run, from campaign.ts: the badge's label, colour and
     whether its dot may pulse, and which of the two buttons can actually act.
     Pause is about the ROWS (is anything left to hold back); resume is about
     the RECORD (is it the pause flag that is holding them) — derived from the
     state NAME, resume vanished on a genuinely paused run whose remaining rows
     are all manual, which resolves to 'needs_attention'. */
  const badge = state ? runBadge(state, { globalPaused: control?.paused, workerOnline: workerOnline ?? undefined }) : null;
  const badgeTone: Tone | undefined = badge ? (badge.tone === 'info' ? 'brand' : badge.tone) : undefined;
  const showPause = Boolean(state) && canPauseRun(state!.progress, campaign.status);
  const showResume = Boolean(state) && canResumeRun(state!.progress, campaign.status);
  const view = state ? runProgress(state.progress, state.todayOnly, state.truncated) : null;
  /*
   * ─── THIS SCREEN DELIBERATELY DOES NOT LEAD WITH GROUPS ────────────────
   *
   * It did, for one commit, and that was wrong: an adversarial review of the
   * change found it and the claim was reproduced against the real code.
   *
   * The dashboard and the campaigns card get their group pair from v38's
   * aggregate over EVERY row, scoped to today for a repeating round. This
   * screen builds its state from its OWN feed — one campaign, up to
   * CAMPAIGN_QUEUE_LIMIT rows, over the round's whole life and with no counts
   * passed in. So a repeating round three days old showed "252 / 252 קבוצות"
   * and 99% here while the dashboard showed "204 מתוך 252" and 81% for the
   * same round in the same minute: two screens, two answers, one tap apart —
   * the exact fault the group pair was introduced to end, reintroduced by
   * putting it on a screen whose numbers mean something else.
   *
   * Groups belong here only once this screen reads the same aggregate. Until
   * then the ring is what it has always been — how much of THIS FEED has been
   * handled — which is the honest answer to the question this screen is
   * about: it is the per-publication list, where the 274 skipped and the 3
   * failed are shown one by one and acted on.
   */

  /*
   * ───────── WHEN THIS ROUND'S ROWS WILL ACTUALLY GO OUT ─────────
   *
   * "מקור אמת אחד לזמני הפרסום." This screen named two instants — the
   * "הפרסום הבא" fact and every stop on the ציר זמן tab — and both printed the
   * raw `scheduled_at`, which is not when a row publishes: rules.ts holds it
   * behind the account floor, the campaign's own gap, its chosen days and its
   * daily window. The dashboard's run card has composed all four since 4.0.1,
   * so this screen and that card disagreed about the same row.
   *
   * One module answers it for all of them now. The gate is THIS campaign's —
   * its window, its gap and its own last publication — and the account floor
   * comes from `spacing`; see the comment on that state.
   */
  const gate = {
    schedule: readSchedule(campaign),
    /* THIS campaign's own last publication, which is what its own gap is
       measured from. The account's is a different number and rides on
       `spacing` — handing one where the other belongs makes a round wait out
       an interval that belongs to somebody else's.
       FROM THE STATE, so this screen and the dashboard measure the gap from
       the same instant; see the matching note on the dashboard's own gates. */
    lastPublishedAt: state?.lastPublishedAt ?? null,
  };
  const spacingNow: AccountSpacing | undefined = spacing ? { ...spacing, lastPublishedAt: accountLastPublished } : undefined;
  /*
   * EVERY ROW ON THIS SCREEN, not only the ones on the ציר זמן tab.
   *
   * It was `state?.upcoming`, which feeds the timeline — and the DEFAULT tab
   * is the list beside it, which renders every row through PublicationItem and
   * printed `scheduled_at` raw. So the fix that taught this screen's card and
   * its timeline to agree left the list the owner actually opens still saying
   * 06:25 under a window that opens at 08:00.
   *
   * `rows` is the whole campaign feed and is already ordered by scheduled_at
   * ascending (campaignQueueWithStats), which is the order projectQueue needs
   * — one row's instant is the next one's floor.
   */
  const projected = projectQueue(rows ?? [], { now: new Date(), gates: { [id]: gate }, spacing: spacingNow });
  /*
   * AND THE ONE FACT ABOVE THEM, from the same call. `null` back from
   * projectOne means one thing only — the schedule is on and no day is lit, so
   * the row is held indefinitely and there is no instant to print over it.
   */
  /*
   * WHEN THE ROUND ACTUALLY FINISHES — the LAST row's instant, projected.
   *
   * `state.estimatedCompletionAt` is the last pending row's raw
   * `scheduled_at`, and it is rendered under the words "לפי התזמון שהוגדר" —
   * a claim about the schedule made by a number the schedule was never
   * applied to. On the owner's queue the stored stamps run 06:25 to 10:01
   * under a window that opens at 08:00, so it promised a finish three and a
   * half hours before the round can even start.
   *
   * The projection already walks every row with the gaps cascading, so the
   * last of them IS the finish — the same arithmetic, over the same rows, as
   * the instant printed beside it.
   */
  const finishAtShown = (() => {
    let latest: string | null = null;
    for (const r of rows ?? []) {
      if (r.status !== 'scheduled') continue;
      const at = projected.get(r.id);
      if (at && (!latest || at > latest)) latest = at;
    }
    return latest;
  })();

  const nextAtShown = state?.nextAt
    ? projectOne({
        scheduledAt: state.nextAt,
        channel: state.upcoming.find((r) => r.status === 'scheduled')?.target?.channel ?? null,
        gate,
        spacing: spacingNow,
        now: new Date(),
      })
    : null;

  return (
    <SocialShell
      title={campaign.name}
      headerAction={
        /* ─── 10.12.2026 · והדלת לביצועים ─────────────────────────────────
           The performance screen is new and this screen is where a person
           already is when they ask how the round is doing. One link, beside
           the button that was here; nothing else on this screen moves. */
        <span className="flex items-center gap-2">
          <ButtonLink href={`/social/campaigns/${campaign.id}/stats`} variant="secondary">
            ביצועים
          </ButtonLink>
          <ButtonLink href={`/social/posts/new?campaign=${campaign.id}`}>
            + פוסט
          </ButtonLink>
        </span>
      }
      paused={control?.paused ?? null}
      onControlChanged={load}
    >
      <div className="space-y-5">
        {error && <Notice tone="error">{error}</Notice>}

        {/* Status + progress + the four facts, all from the real queue. */}
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {/* The dot used to be hard-coded green beside a badge the shared
                  tone map paints blue, and it pulsed on the state NAME alone —
                  so a run whose laptop had been asleep since yesterday pulsed
                  as if it were publishing right now. Both now come from
                  runBadge(), which requires a row a worker is actually holding. */}
              {badge?.live && badgeTone && <span aria-hidden className={`pulse-dot h-2 w-2 rounded-full ${TONE_FILL[badgeTone]}`} />}
              <Badge tone={badge?.tone ?? 'neutral'} solid={badge?.done}>
                    {badge?.done && <CheckCircleIcon aria-hidden className="h-3 w-3 shrink-0" />}
                    {badge?.label ?? RUN_STATE_LABEL.not_started}
                  </Badge>
              <span className="text-xs text-mist-500">
                {[campaign.service, campaign.city].filter(Boolean).join(' · ')}
              </span>
            </div>
          </div>

          {/* The headline. The ring carries the percentage; the tile grid
              further down carries the figures behind it. Every number on this
              screen is a count of real queue rows. */}
          {state && view && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-5 sm:justify-start">
              {/*
                The ring is ROUND PROGRESS — handled rows over the total. It
                was publications, so a run where 13 of 28 rows had ended but
                none had published drew an empty ring and printed "0%".
                The publications figure is still on the screen twice, labelled
                as itself: in the bar's legend below and in the "פורסמו" tile.

                role="img" with the label on the WRAPPER, because ProgressRing
                hard-codes aria-label={`${pct}% הושלמו`} — and "הושלמו" is the
                word reserved for publications, so announcing it over the
                handled figure would re-introduce the contradiction in the one
                layer nobody looks at. A role="img" element's descendants are
                presentational, so this is the label that is read out.
                ProgressRing should take it as a prop; see the report.
              */}
              <div role="img" aria-label={view.ariaLabel}>
                <ProgressRing percent={view.percent} label={`${view.percent}%`} sub={`${view.handled} / ${view.total} טופלו`} />
              </div>
              {/*
                The four-figure <dl> that used to sit here is gone.
                
                This screen printed the same breakdown THREE times inside about
                700px: this row, the progress bar's legend below it, and the
                six-tile grid under that — three visual languages for one set
                of numbers, on a phone. Two of them disagreed with each other:
                this row called `skipped` "דילוגים" in grey while the tile
                called it "דולגו" in blue, because Counter took a raw class
                string (`tone: string`) and was the one place in /social that
                bypassed Tone/TONE_TEXT entirely — it even invented a fifth
                value, text-mist-500, which is not in TONE_TEXT at all.
                
                What is left is the ring (the headline percentage), the bar
                (the proportions) and the tile grid (the figures). Each says
                something the others do not.
              */}
            </div>
          )}

          {state?.truncated && (
            <Notice tone="warn">
              בסבב הזה יותר פרסומים ממה שאפשר להציג בבת אחת, והמספרים כאן הם של {state.progress.total} הפרסומים שנקראו — לא של הסבב כולו.
            </Notice>
          )}

          <div className="mt-4">{state && <CampaignProgressBar progress={state.progress} />}</div>

          <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4 [&>*]:min-w-0">
            <Fact label="התחיל" value={state?.startedAt ? when(state.startedAt) : null} fallback="טרם התחיל" />
            {/* The LAST row's projected instant — see finishAtShown. "לפי
                התזמון שהוגדר" is only true of a number the tizmun was
                actually applied to, and it was not. */}
            <Fact
              label="סיום משוער"
              value={finishAtShown ? when(finishAtShown) : null}
              fallback={closed ? 'הסתיים' : '—'}
              hint={finishAtShown ? 'לפי התזמון שהוגדר' : undefined}
            />
            {/* THE INSTANT THE ENGINE WILL USE, not the column — see
                `nextAtShown`. The fallback distinguishes the three reasons
                there is no instant: the owner's pause, a queue with nothing
                waiting, and a schedule with no day chosen, which is held for
                ever by design and must not be reported as "אין". */}
            <Fact
              label="הפרסום הבא"
              value={nextAtShown ? when(nextAtShown.toISOString()) : null}
              fallback={showResume ? 'מושהה' : state?.nextAt ? 'לא נבחר יום פרסום' : 'אין'}
              hint={nextAtShown ? relativeHe(nextAtShown.toISOString()) : undefined}
            />
            <Fact label="הקבוצה הבאה" value={state?.nextTargetName ?? null} fallback="—" />
          </dl>

          <div className="mt-4 flex flex-wrap gap-2">
            {showResume ? (
              <Button busy={busy === 'resume'} onClick={() => act('resume', () => pauseCampaign(id, false), 'הסבב ממשיך מהמקום שבו נעצר.')}>
                המשך סבב
              </Button>
            ) : (
              showPause && (
                /* "השהה סבב" — this pauses THIS round. The header's global
                   toggle, on this very screen, pauses EVERYTHING and carried
                   the identical word. */
                <Button variant="secondary" busy={busy === 'pause'} onClick={() => act('pause', () => pauseCampaign(id, true), 'הסבב הושהה. התור נשמר.')}>
                  השהה סבב
                </Button>
              )
            )}
            {/* No ⏹. This is the destructive control on the run screen and it
                wore a full-colour emoji beside three hairline-glyph buttons. */}
            {!closed && (
              <Button variant="danger" busy={busy === 'stop'} onClick={onStop}>
                <PauseIcon className="h-4 w-4" />
                עצור
              </Button>
            )}
            <Link href="/social/campaigns" className="ms-auto inline-flex min-h-11 items-center text-sm font-bold text-brand-400">
              לכל סבבי הפרסום
            </Link>
          </div>
          {showResume && (
            <p className="mt-2 text-xs text-mist-500">
              השהיה לא מוחקת דבר — כל הפרסומים שומרים על השעה שלהם וימשיכו ברגע שתלחצו "המשך".
            </p>
          )}
        </Card>

        {/* Counters. Six, compact, each one a real count. */}
        {state && (
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 [&>*]:min-w-0">
            <Tile label="פורסמו" value={state.progress.published} tone="good" />
            <Tile label="ממתינים" value={state.progress.scheduled} tone="brand" />
            {/* Blue, not amber. `progress.running` is exactly IN_FLIGHT_STATUSES,
                and STATUS_TONE.publishing is 'brand' with the comment "a
                publication going out on its own is not a warning" — the
                StatusPills for these very rows, lower on this same page,
                render blue. A healthy run was reading as a problem. */}
            <Tile label="רצים" value={state.progress.running} tone="brand" />
            {/* Zero failures is not an action: a 0 here used to render in the
                brand colour because `'default'` resolved to brand. */}
            <Tile label="נכשלו" value={state.progress.failed} tone={state.progress.failed ? 'bad' : 'neutral'} />
            {/* Skipped is neutral, the same as STATUS_TONE says and the same as
                the Counter above renders it. */}
            <Tile label="דולגו" value={state.progress.skipped} tone="neutral" />
            <Tile label="דורשים פעולה" value={state.progress.manual} tone={state.progress.manual ? 'warn' : 'neutral'} />
          </div>
        )}

        {/*
          THE ROUND'S COMMENT, AND IT SITS ABOVE THE QUEUE ON PURPOSE.

          It used to be below it. "תור הפרסום" is unbounded — a round of a
          hundred and twenty-two publications is a hundred and twenty-two rows
          — so on a phone this card started somewhere past two thousand pixels
          of scroll, with nothing above it hinting that it existed. The owner
          could not find the feature and reasonably concluded it did not work.

          This is an ACTION and the queue is REFERENCE, which is the order they
          belong in anyway. The id is here so a link can bring somebody
          straight to it.
        */}
        {rows && (
          <Card
            id="comments"
            title="תגובה על הפרסומים של הסבב"
            subtitle="מוסיפה תגובה מהחשבון שלכם לפרסומים של הריצה האחרונה — מתי שתחליטו, גם אחרי יום."
          >
            {(() => {
              /* No permalink test: a group post never has one, and requiring
                 it is what left this button dead beside a round that had
                 published a hundred and twenty-two times. */
              const published = rows.filter((r) => r.status === 'published');
              /* Everything that has not published, not only what is waiting
                 its turn: a row parked for a person or still going out is just
                 as absent from the marking as one scheduled for tonight. */
              const notOutYet = rows.length - published.length;
              const p = commentProgress(rows);
              const known = p.pending + p.done + p.failed + p.unverified;
              return (
                <>
                  {known > 0 && (
                    <p className="mb-3 text-sm text-mist-300">
                      {p.done > 0 && `${p.done} ${agree(p.done, 'פרסום קיבל', 'פרסומים קיבלו')} תגובה`}
                      {p.pending > 0 && `${p.done > 0 ? ' · ' : ''}${p.pending} ${agree(p.pending, 'ממתין', 'ממתינים')}`}
                      {/* Failures are named, never folded into the total. The
                          post is live and the owner believes the comment is
                          under it. */}
                      {p.failed > 0 && (
                        <span className="text-warning-400">{`${p.done + p.pending > 0 ? ' · ' : ''}${p.failed} לא הצליחו`}</span>
                      )}
                      {p.unverified > 0 && (
                        <span className="text-warning-400">{`${p.done + p.pending + p.failed > 0 ? ' · ' : ''}${p.unverified} צריך לבדוק`}</span>
                      )}
                    </p>
                  )}
                  {/*
                    WHICH GROUPS, not just how many.

                    A progress line is a number; the owner asked to see the
                    list, and they are right — "3 הגיבו" tells you nothing
                    about whether the one group that matters has been reached
                    yet, and a failure is only actionable once it has a name.
                    Worst first, because the rows that need a person are the
                    only reason to open a list of a hundred.
                  */}
                  {known > 0 && (
                    <ul className="mb-3 max-h-64 min-w-0 divide-y divide-ink-700 overflow-y-auto overscroll-contain rounded-xl bg-ink-800/40">
                      {[...rows]
                        .filter((r) => r.comment_status)
                        .sort((a, b) => commentRank(a.comment_status) - commentRank(b.comment_status))
                        .map((r) => (
                          <li key={r.id} className="min-w-0 px-3 py-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${TONE_FILL[COMMENT_TONE[r.comment_status as CommentStatus] ?? 'neutral']}`} />
                              <span dir="auto" data-no-translate className="min-w-0 flex-1 truncate text-[13px] text-mist-100">{r.target?.name ?? '—'}</span>
                              <CommentState status={r.comment_status} permalink={r.permalink} />
                            </div>
                            {/* Why, not just that. A post the admin deleted and
                                a group that closed comments are two different
                                things to do next, and only one is worth a
                                retry — so the retry button below is only
                                honest next to this line. */}
                            {r.comment_note && (
                              <p dir="auto" className={`mt-1 ps-4 text-[11px] leading-relaxed ${commentNeedsHuman(r.comment_status) ? 'text-warning-400' : 'text-mist-300'}`}>{r.comment_note}</p>
                            )}
                            {commentNeedsHuman(r.comment_status) && r.comment_shot && (
                              <div className="ps-4">
                                <CommentShot path={r.comment_shot} />
                              </div>
                            )}
                          </li>
                        ))}
                    </ul>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" disabled={published.length === 0} onClick={() => setCommentOpen(true)}>
                      {known > 0 ? 'הוסף תגובה נוספת' : 'הוסף תגובה לכל הפרסומים'}
                    </Button>
                    {/* Its own button, because "add another" would re-mark the
                        posts that already HAVE a comment and ask for a second
                        one on them without the owner meaning to. */}
                    {p.failed > 0 && (
                      <Button
                        variant="secondary"
                        busy={busy === 'retry-comments'}
                        onClick={() =>
                          act('retry-comments', () => retryFailedComments(id), `${p.failed} ${agree(p.failed, 'פרסום חזר', 'פרסומים חזרו')} לתור.`)
                        }
                      >
                        {`נסה שוב את ${p.failed} שלא הצליחו`}
                      </Button>
                    )}
                  </div>
                  {published.length === 0 && (
                    <p className="mt-2 text-xs text-mist-500">בסבב הזה עוד לא יצא פרסום, ולכן אין על מה להגיב.</p>
                  )}
                  {/*
                    THE ONE THING THE BUTTON CANNOT DO, said where it is
                    pressed. The marking is a snapshot of what has ALREADY
                    published — a post that goes out an hour from now is not
                    in it, and nothing goes back to add it. Without this line
                    the owner presses once on a round that is still running and
                    is left believing every group got a comment.
                  */}
                  {published.length > 0 && notOutYet > 0 && (
                    <p className="mt-2 text-xs text-mist-500">
                      {`${notOutYet} ${agree(notOutYet, 'פרסום בסבב הזה עוד לא יצא', 'פרסומים בסבב הזה עוד לא יצאו')} — התגובה תתווסף רק למה שכבר פורסם. אפשר ללחוץ שוב כשהסבב יסתיים.`}
                    </p>
                  )}
                  {p.unverified > 0 && (
                    <p className="mt-2 text-xs text-mist-500">
                      {`${p.unverified} ${agree(p.unverified, 'תגובה נשלחה', 'תגובות נשלחו')} בלי אישור מפייסבוק. פתחו את הפוסט ובדקו לפני שתוסיפו שוב — ייתכן שהן כבר שם.`}
                    </p>
                  )}
                  {/* Keyed on what it was seeded with: the sheet holds its
                      own copy from first mount, so after a save it would go on
                      showing the values from before it. */}
                  <CampaignCommentSheet
                    key={`${campaign.comment_text ?? ''}|${campaign.comment_gap_seconds ?? 30}`}
                    open={commentOpen}
                    onClose={() => setCommentOpen(false)}
                    /* The round's own stalled comments, at the top of its own
                       sheet. See RoundCommentFailures. */
                    campaignId={campaign.id}
                    /* The last run's publications, not every publication this
                       screen happens to be holding — see useLastRunScope. */
                    publishedCount={commentScope === undefined ? null : (commentScope?.count ?? 0)}
                    atLeast={!!commentScope?.truncated}
                    failed={commentFailed}
                    runLabel={runLabelOf(commentScope)}
                    initialText={campaign.comment_text ?? ''}
                    initialMedia={campaign.comment_media ?? []}
                    initialGapSeconds={campaign.comment_gap_seconds ?? 30}
                    busy={busy === 'comment'}
                    onSubmit={(text, media, gapSeconds) =>
                      act(
                        'comment',
                        async () => {
                          if (!commentScope) return 0;
                          const n = await queueCampaignComment(commentScope, text, media, gapSeconds);
                          setCommentOpen(false);
                          return n;
                        },
                        'נשלח. התגובות יתווספו אחת-אחת בדקות הקרובות.',
                      )
                    }
                  />
                </>
              );
            })()}
          </Card>
        )}

        <Card
          title="תור הפרסום"
          subtitle="מתעדכן לבד כל 5 שניות"
          action={
            <SegmentedControl
              size="sm"
              label="תצוגה"
              value={tab}
              onChange={setTab}
              options={[
                { value: 'queue', label: 'רשימה' },
                { value: 'timeline', label: 'ציר זמן' },
              ]}
            />
          }
        >
          {!rows && <Loading />}
          {rows && rows.length === 0 && (
            <EmptyState
              icon={<CalendarIcon className="h-5 w-5" />}
              title="לסבב הזה אין עדיין פרסומים"
              description="צרו פוסט בסבב, בחרו קבוצות ותזמנו — כל פרסום יופיע כאן עם השעה שלו."
              action={
                <ButtonLink href={`/social/posts/new?campaign=${campaign.id}`}>צור פוסט לסבב</ButtonLink>
              }
            />
          )}
          {rows && rows.length > 0 && tab === 'queue' && <QueueSections rows={rows} actions={queueActions} projected={projected} />}
          {/* The same instants the fact above prints, one per stop — see
              `projected`. Without it this tab and that fact were two answers
              about one row. */}
          {rows && rows.length > 0 && tab === 'timeline' && <Timeline rows={state?.upcoming ?? []} limit={12} projected={projected} />}
        </Card>

        {/* Between the list of what went out and the posts themselves: the
            answer to "and did it do anything", which is the question the round
            was run to settle. */}
        {/* `publishedTotal` is the round's exact publication count — "מכל N
            הפרסומים" is a completeness claim and it was being made about a
            capped read. See CampaignReach's own prop. */}
        {rows && <CampaignReach rows={rows} truncated={Boolean(state?.truncated)} publishedTotal={state?.everPublished} />}

        <Card title={`פוסטים בסבב (${posts.length})`}>
          {posts.length === 0 ? (
            <EmptyState icon={<ClipboardListIcon className="h-5 w-5" />} title="אין פוסטים" description="סבב הוא המסגרת; הפוסטים הם מה שמתפרסם בפועל." />
          ) : (
            <ul className="divide-y divide-ink-700">
              {posts.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => router.push(`/social/posts/${p.id}`)}
                    className="flex w-full items-center justify-between gap-3 py-3 text-start"
                  >
                    <span dir="auto" className="min-w-0 truncate font-bold text-mist-100">
                      {p.title || p.base_text.slice(0, 50) ? (
                        <span data-no-translate>{p.title || p.base_text.slice(0, 50)}</span>
                      ) : (
                        'ללא כותרת'
                      )}
                    </span>
                    <Badge tone={p.status === 'ready' ? 'good' : 'neutral'}>{p.status === 'ready' ? 'מוכן' : 'טיוטה'}</Badge>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      {confirm.dialog}
    </SocialShell>
  );
}

function Fact({ label, value, fallback, hint }: { label: string; value: string | null; fallback: string; hint?: string }) {
  return (
    <div className="min-w-0 rounded-xl border border-ink-700 px-3 py-2">
      <dt className="text-[11px] font-bold text-mist-500">{label}</dt>
      <dd dir="auto" className={`truncate text-sm font-bold tabular-nums ${value ? 'text-mist-100' : 'text-mist-500'}`}>
        {value ?? fallback}
      </dd>
      {hint && <p dir="auto" className="truncate text-[11px] text-mist-500">{hint}</p>}
    </div>
  );
}

function when(iso: string): string {
  // Isolated: both branches are digit runs that the RTL line around them
  // would otherwise reorder.
  return ltr(zonedDateISO(new Date(iso)) === zonedDateISO(new Date()) ? formatTimeHe(iso) : formatDateTimeHe(iso));
}
