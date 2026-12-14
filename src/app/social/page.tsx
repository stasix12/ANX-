'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CardSwiper } from '@/components/social/CardSwiper';
import { LiveCampaignHero, LiveQueueHero, type SystemState } from '@/components/social/LiveCampaignHero';
import { QueueTunerSheet } from '@/components/social/QueueTunerSheet';
import { SetupChecklist } from '@/components/social/SetupChecklist';
import { QuickCommentsCard } from '@/components/social/QuickCommentsCard';
import { CommentTimeline } from '@/components/social/CommentTimeline';
import { CampaignCommentSheet, runLabelOf, useLastRunScope } from '@/components/social/CampaignCommentSheet';
import { LifetimeCard } from '@/components/social/LifetimeCard';
import { SocialShell } from '@/components/social/SocialShell';
import { AlertBar, Button, ButtonLink, Card, ErrorState, Skeleton, StatStrip, useConfirm, useToast } from '@/components/social/ui';
import {
  callSocialApi,
  campaignStates,
  cancelAllScheduled,
  countFailuresSince,
  countCommentsDoneSince,
  countPublishedSince,
  getControl,
  getLimits,
  commentAutoSince,
  listCampaigns,
  commentTotals,
  commentTotalsSince,
  listCommentsDone,
  listCommentsNeedingHuman,
  listCommentQueue,
  listCommentsArming,
  listCommentsWaiting,
  lifetimeStats,
  listTimelineDone,
  listQueue,
  listTargets,
  countNeedsHumanSince,
  countWaitingWithin,
  listWorkers,
  pauseCampaign,
  queueCampaignComment,
  rescheduleCampaignQueue,
  queueSummary,
  runCovers,
  getBrowserSettings,
  lastPublishedAt,
  saveCampaign,
  clearPendingComments,
  setCampaignAutoComment,
  setCampaignRepeat,
  repeatRefusedText,
  syncWeeklyHours,
  sendWorkerCommand,
  setPaused,
  clearMetaHold,
  stopCampaign,
  waitForWorkerCommand,
  type CommentTotals,
  type LifetimeStats,
  type QueueRow,
  type TimelineRow,
} from '@/lib/social/client';
import { cancellableRows, percentFinished, type CampaignState } from '@/lib/social/campaign';
import { MIN_REPEAT_HOURS, readRepeat, readSchedule, scheduleColumns, type CampaignRepeat, type CampaignSchedule, type ScheduleFields, readRounds, repeatFloorFrom, roundsColumn, roundsSavedMessage, type CampaignRound,} from '@/lib/social/campaign-schedule';
import { accountGapLabel, clampCommentDelay } from '@/lib/social/rules';
import { OVERDUE_AFTER_SECONDS } from '@/lib/social/countdown';
import { AUTOMATIC_WAITING_STATUSES, EMPTY_QUEUE_SUMMARY, IN_FLIGHT_STATUSES, TERMINAL_STATUSES, type QueueSummary } from '@/lib/social/status';
import { SNAPSHOT, onAccountChange, readSnapshot, writeSnapshot } from '@/lib/social/snapshot';
import { addDaysISO, agree, counted, formatTimeHe, ltr, startOfZonedDay, startOfZonedWeek, zonedDateISO, zonedToUtc } from '@/lib/social/time';
import { projectQueue, spacingFrom } from '@/lib/social/projection';
import { scheduleReadout } from '@/lib/social/schedule-readout';
import { stampText } from '@/components/social/DateTime';
import type { FlowRow } from '@/components/social/LiveFlow';
import { QUEUE_STEP_LABEL, type BrowserSettings, type Campaign, type ControlSettings, type LimitsSettings, type MediaItem, type PaceId, type QueueStatus, type QueueStep } from '@/lib/social/types';
import { friendlyMessage } from '@/lib/social/errors';
import { AlertTriangleIcon, MessageIcon, PauseIcon, PlayIcon, PlusIcon, RepeatIcon, SendIcon, TrashIcon, UsersIcon } from '@/components/icons';

/**
 * How many upcoming rows the timeline reads. The card's subtitle prints the
 * EXACT queue count beside it rather than this array's length, so a ceiling is
 * never shown as a total.
 */
const UPCOMING_LIMIT = 40;

/**
 * The ceiling on TODAY's finished publications, and it is a safety bound
 * rather than a window.
 *
 * It was six, then twelve behind a "show earlier" button, and the owner was
 * right that a button is not "לפי סדר רץ": a card headed מה קרה היום should
 * simply be the day.
 *
 * WHAT MADE THAT EXPENSIVE WAS NOT THE ROW COUNT. Every row came back through
 * QUEUE_SELECT — `*` on social_queue plus three joins — and `*` carries
 * rendered_text, the entire published post, per row. Two hundred publications
 * meant two hundred copies of the post body, plus every error, skip_reason,
 * screenshot path, comment note and metrics column, plus the joined post's
 * whole media array, re-fetched every thirty seconds on a metered phone, to
 * draw a name, a time and a coloured dot.
 *
 * listTimelineDone() asks for the five things the rail actually renders, so
 * the whole day costs a fraction of what six rows used to. The number here is
 * only what stops a pathological day (a stopped run can make hundreds of
 * skipped rows in a minute) from becoming an unbounded read — and it is
 * deliberately far above any real one, with the card's "הכל" going to the
 * history screen for anything past it.
 */
const DONE_LIMIT = 500;

interface DashboardData {
  counts: Record<QueueStatus, number>;
  /** The same counts rolled up through the one classification (status.ts). */
  summary: QueueSummary;
  today: number;
  /**
   * Failures and skips SINCE MIDNIGHT, not since the install.
   *
   * The tile used to print summary.failed, which has no date filter at all, so
   * it read 38 on a day nothing had been published — every failure the system
   * had ever recorded, sitting in a row of tiles whose first member says
   * "פורסמו היום". A number that never goes down is not a number anybody acts
   * on; it is a scar.
   */
  failedToday: number;
  skippedToday: number;
  /**
   * The same two figures for the WEEK, which is the line under each of them.
   *
   * The day alone was not enough once the row started resetting at midnight:
   * before the first publication of the morning every tile in it reads zero,
   * and a dashboard that says "nothing" on a week that published two hundred
   * posts is describing the clock rather than the work. Sunday, because that
   * is where the week starts on the owner's own calendar.
   */
  weekPublished: number;
  weekComments: number;
  upcoming: QueueRow[];
  /**
   * THE ROWS A WORKER IS HOLDING RIGHT NOW — so the card can say what it is
   * doing instead of only that it is doing something.
   *
   * "שזה מחפש / טוען / מפרסם זה נראה כאילו זה נתקע." The queue card knew the
   * COUNT of in-flight rows and nothing else, so between "פותח את הקבוצה" and
   * "מאמת" — a minute, sometimes more — not one pixel on this screen changed.
   * The stage and its stamp were already on the row and were never read here:
   * the dashboard's queue read is AUTOMATIC_WAITING_STATUSES, which excludes
   * 'publishing' on purpose.
   *
   * Capped at three because that is the most lanes the worker will ever run
   * (laneCountFor), and ascending because listQueue is newest-first by
   * default — the trap its own header describes.
   */
  inFlightRows: QueueRow[];
  /** Today's finished publications, newest first. Its own read, counted by
      nothing — the queue's numbers describe the queue, not this window. */
  doneToday: TimelineRow[];
  /** Publications with a comment asked for on them, across every round. */
  comments: QueueRow[];
  /* The ones still to be written, read on their own — see listCommentsWaiting. */
  commentsWaiting: QueueRow[];
  commentTotals: CommentTotals;
  /** Comments that FINISHED today — what the card's headline is about. */
  commentsToday: { done: number; failed: number; unverified: number };
  /** The successes, newest first, behind the card's green tile. */
  commentsDone: QueueRow[];
  /* The ones that stopped, newest first. Its own read because every other
     comment list on this screen structurally excludes them — see
     listCommentsNeedingHuman. */
  commentsAttention: QueueRow[];
  /* Published posts whose automatic comment has not been armed yet, and the
     instant each round's switch was turned on — the arm's own two bounds. */
  commentsArming: QueueRow[];
  commentsAutoSince: Record<string, string>;
  limits: LimitsSettings;
  /** For the account-wide spacing rule the cards must respect — see scheduleReadout. */
  browser: BrowserSettings;
  lastPublished: string | null;
  /** Publications today has: gone out + still waiting before the next midnight. */
  plannedToday: number;
  /** Waiting rows scheduled before the next LOCAL midnight — the tile's figure. */
  waitingToday: number;
  /* כמה דורשים טיפול מאותו יום פרסום — לא ספירה של כל הזמנים. */
  needsHumanToday: number;
  control: ControlSettings;
  /**
   * Enabled targets, or null when the read was skipped.
   *
   * SetupChecklist is the only reader and it removes itself for good once
   * anything has been published, so on an established install this number is
   * not fetched at all — null says "not read", which is not the same fact as
   * zero and must not be printed as one.
   */
  activeTargets: number | null;

  manual: QueueRow[];
  campaigns: Campaign[];
  states: Record<string, CampaignState>;
  /**
   * Whether any worker has sent a heartbeat inside its offline window.
   *
   * The dashboard reads this for one reason: no screen in this product may say
   * a publication is "happening now" unless a machine is actually there to
   * make it happen. It is the same read BrowserStatusCard already does, from
   * the same table — not a second source of truth.
   */
  /*
   * ─── 11.12.2026 · WHAT THIS FIELD WAS ────────────────────────────────
   * The resting mechanism's row used to be read here, every poll, for a card
   * drawn under the stage rail. The card is on the settings screen now and
   * reads the row itself, so the field is gone rather than kept warm: a read
   * every thirty seconds for a value no screen renders is the cost this
   * dashboard has twice been trimmed for.
   */
  workerOnline: boolean;
  /**
   * A worker is alive but Facebook has asked for a person in its Chrome
   * profile. Already on the wire from the same listWorkers() read — the
   * dashboard used to throw `status` and `browser_state` away and keep only
   * the heartbeat, so the one state a person can actually fix was invisible
   * here while BrowserStatusCard showed it 1500px further down.
   */
  workerNeedsAuth: boolean;
  /**
   * The Facebook account the PC's browser profile is signed in as.
   *
   * A different fact from `workerOnline`, which only says the machine is
   * there. Every group publication goes out under this name, so on a shared
   * computer it is the one worth showing beside the connection state. Null
   * when no worker has reported one yet — never a placeholder.
   */
  fbAccount: { name: string; avatar: string } | null;
  profiles: { id?: string; name: string; kind?: 'profile' | 'page'; image?: string }[];
  workerId: string | null;
}

/**
 * The control centre. The order is the point: what is running right now,
 * then what is about to happen, and only then the numbers. A row of tiles
 * is a report; a campaign with a progress bar and a next-publication time is
 * something you can act on.
 */
export default function SocialDashboard() {
  /*
   * SEEDED FROM THE LAST TIME THIS SCREEN WAS OPEN — see
   * src/lib/social/snapshot.ts. This is the heaviest read in the product
   * (twenty-one requests), and tapping away to "קבוצות" and back used to pay
   * for all of it again behind a skeleton. It still pays for all of it; it
   * just does not make the owner watch.
   */
  const dashboardSeed = useState(() => readSnapshot<DashboardData>(SNAPSHOT.dashboard))[0];
  /*
   * ─── THE ACCOUNT'S REPEAT FLOOR, READ AT THE MOMENT OF THE TAP ───────────
   *
   * A REF AND NOT `data`, because every writer on this screen lives in a
   * useCallback that is never recreated. changeRepeat's deps are [toast] with
   * the exhaustive-deps lint suppressed; changeSchedule's are [toast, load];
   * `load` is useCallback(…, []) and `toast` is ToastProvider's push, also
   * useCallback(…, []). So neither dep ever changes, both callbacks are built
   * once on the first render, and anything they close over is the FIRST
   * render's value — which for `data` is the cold snapshot, carrying no
   * limits at all.
   *
   * Measured consequence, found in review before it reached him: the run card
   * draws its floor from fresh `data` and offers "הורידו את החזרה ל-2 שעות",
   * and the callback behind that button writes repeatColumns(…, 12) — which
   * clamps his 2 straight back up to 12. The card then re-reads 12, draws the
   * same button again, and the toast talks about something else. A control
   * labelled with an exact number that cannot write it is the decorative
   * button this product is not allowed to have, and it would have been MY
   * button.
   *
   * Kept current in an effect rather than assigned during render, so a render
   * React throws away cannot leave the ref pointing at a floor that was never
   * shown. The card keeps reading `data` directly: it re-renders, so it is
   * never stale, and the two always agree because both come from the same
   * `data.limits`.
   */
  const floorRef = useRef(MIN_REPEAT_HOURS);
  const [data, setData] = useState<DashboardData | null>(dashboardSeed);
  /* Kept beside the state it mirrors. See floorRef's own note: the writers on
     this screen are built once and cannot see a later `data`, so the number
     they hand the database is read from here at the moment of the tap. */
  useEffect(() => {
    floorRef.current = repeatFloorFrom(data?.limits);
  }, [data?.limits]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /*
   * The queue tuner, and WHICH queue it is about.
   *
   * A bare boolean was enough while there was one doorway. With two — the
   * system panel, which is about data.upcoming[0], and the run card, which is
   * about the featured run — a single `campaignId` computed at the render of
   * the SHEET tuned whichever of those the expression happened to name,
   * regardless of which card was tapped. Those are different queues whenever
   * the soonest waiting row belongs to another run, so the scope travels with
   * the tap that opened it.
   */
  const [tuner, setTuner] = useState<{ campaignId?: string } | null>(null);
  /* Which run the quick-comment sheet is writing for. The round itself and
     not its id, because the sheet is seeded from the round's own stored
     wording and spacing — an id would mean looking it up again. */
  const [commentFor, setCommentFor] = useState<Campaign | null>(null);
  /* Which run the comment sheet is about — read when it opens, not derived
     from the dashboard's own counters. See useLastRunScope. */
  const { scope: commentScope, failed: commentFailed } = useLastRunScope(commentFor?.id ?? null);
  /* Every featured run's cover, by campaign id. Read on their own, because the
     queue rows carry their post only while something is still scheduled — a
     finished run would lose its picture exactly when the owner looks to see
     what went out. One request for all of them; see runCovers(). */
  const [covers, setCovers] = useState<Record<string, MediaItem[]>>({});
  /*
   * THE SCHEDULE THE OWNER HAS JUST CHANGED, until the server agrees.
   *
   * This screen re-reads itself on a timer, and a poll in flight when the
   * switch is tapped returns the row as it was a second ago — so without this
   * the toggle would flip, snap back, and flip again when the write landed.
   * The patch is applied over the campaign on every render and dropped by the
   * effect below the moment a read comes back carrying the same values, which
   * is the only evidence that it is no longer needed.
   *
   * ONE CAMPAIGN AT A TIME, because one card draws it: the dashboard features
   * exactly one run. The campaigns screen, which draws many, keys its own by
   * id for the same reason.
   */
  /*
   * KEYED BY CAMPAIGN, because this screen draws up to ten of them.
   *
   * It was a single {id, columns}: one card's un-acknowledged change at a
   * time. With one featured run that was enough. With the swipe strip it is
   * not — the owner sets campaign A's hours, swipes, taps a day chip on
   * campaign B, and A's patch is simply replaced. The card he just left then
   * snaps back to the stored row, which is the screen forgetting an edit he
   * made ten seconds ago.
   */
  const [schedulePatch, setSchedulePatch] = useState<Record<string, Required<ScheduleFields>>>({});
  /* Keyed too: the spinner belongs to the card whose write is in flight, and
     with a strip of them a single boolean span-locked all of them. */
  const [scheduleBusy, setScheduleBusy] = useState<Record<string, boolean>>({});
  /*
   * ONE DEBOUNCE PER CAMPAIGN, for the same reason.
   *
   * A single timer meant the second card's edit CANCELLED the first card's
   * pending save: two campaigns touched inside 600ms, and only the later one
   * was ever written. "בדוק שני קמפיינים פעילים במקביל" is exactly this case.
   * The campaigns list has always keyed its timers by id; the dashboard did
   * not, and it is the screen with the strip.
   */
  const scheduleTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  /* What each pending timer would write, so an unmount can flush it rather
     than drop it — see the cleanup below. */
  const schedulePending = useRef<Record<string, () => Promise<void>>>({});
  /* The instant the last read SUCCEEDED — not the instant a tick fired. It is
     the only honest input to the "עודכן לפני…" line, and it stays where it was
     when a read fails, so a failed refresh cannot make the screen look fresh. */
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  /* The manual refresh's own in-flight flag — the interval has one of its own
     (`running` below) and a tap must not be able to stack reads on top of it. */
  const [refreshing, setRefreshing] = useState(false);
  /*
   * The publications waiting on a person that this device has already shown
   * him. Empty until the effect below reads it: localStorage does not exist on
   * the server, and seeding state from it during render is the one way to make
   * the first paint differ from the markup Next.js sent.
   */
  const [seen, setSeen] = useState<string[]>([]);
  /*
   * ─── 13.12.2026 · המונה מתחילת השימוש, ולמה הוא לא בגל של המסך ───────────
   *
   *   "שיראה את המספר פוסטים שיצאו מתחילת השימוש בתוכנה אצל כל משתמש
   *    ויספור מרגע ההפעלה."
   *
   * IT IS NOT IN THE Promise.all ABOVE, AND THAT IS THE DESIGN.
   *
   * This screen re-reads itself every thirty seconds, for ever, on a metered
   * Israeli mobile plan against a database in Tokyo. lifetimeStats() is six
   * head counts; putting it in the wave would mean 720 extra count queries a
   * day for a figure that cannot change unless a publication finishes — the
   * exact cost this file has already been trimmed for twice ("one whole count
   * query a minute, for a number no screen showed").
   *
   * SO IT IS KEYED ON THE ONE THING THAT MOVES IT. `today + failedToday` is
   * the number of publications that reached a final status since midnight,
   * already on screen and already paid for. When it goes up a publication has
   * just finished, which is precisely when the lifetime total is one larger —
   * so the card updates within the same thirty seconds as the tiles above it,
   * at the cost of one read per publication instead of one read per poll. In
   * a quiet hour it makes no requests at all.
   *
   * At midnight the day counter drops back to 0, which is a change and
   * therefore one more read. That is right rather than wasteful: a day
   * boundary is exactly when a person looks at a cumulative figure.
   *
   * WHOSE NUMBER IT IS, is not decided here. Both of lifetimeStats()'s sources
   * are RLS-scoped on `tenant_id in (select unnest(social_tenant_ids()))`, so
   * the total belongs to the signed-in account by the database's own rule and
   * not by anything this component could get wrong.
   */
  const [lifetime, setLifetime] = useState<LifetimeStats | null>(null);
  const [lifetimeFailed, setLifetimeFailed] = useState(false);
  /*
   * ─── 14.12.2026 · TWO FIGURES, NOT THEIR SUM ─────────────────────────────
   *
   * These were added together into one `finishedToday`, and a sum is blind to
   * the one transition that moves both halves at once: a row RETRIED from
   * failed back into published leaves today+1 and failedToday-1, the sum
   * unchanged, and the effect never fires — while the lifetime split really
   * did change. (retryQueueItem updates the row in place, so it leaves one
   * bucket as it enters the other.) Two dependencies see it; their sum cannot.
   */
  const publishedToday = data ? data.today : -1;
  const failedToday = data ? data.failedToday : -1;
  /*
   * ─── 14.12.2026 · AND A FAILED READ MUST BE RETRYABLE ────────────────────
   *
   * The day counters were the ONLY dependency, and that made a failure
   * permanent: on a quiet account they do not move for hours, so one dropped
   * request left the card reading "לא הצלחנו לקרוא את המונה." for the rest of
   * the session — the thirty-second poll could not clear it, and neither
   * could pull-to-refresh or the card's own refresh control, because all of
   * them go through load() and load() does not move a day counter that has
   * not changed. The one thing a person reaches for could not help.
   *
   * So while the counter is in a failed state, the dashboard's own
   * last-successful-read instant joins the dependencies and every refresh is
   * also a retry. Healthy, this is a constant 0 and contributes nothing: a
   * quiet hour still costs no requests at all. The cost of the arrangement is
   * exactly ONE extra read at the moment of recovery, when the value falls
   * back to 0 — which is a confirmation, not a waste.
   */
  const lifetimeRetryAt = lifetimeFailed && updatedAt ? updatedAt.getTime() : 0;
  /*
   * ─── 14.12.2026 · AND IT IS DROPPED WHEN THE ACCOUNT CHANGES ─────────────
   *
   * Everything else on this screen is re-read every thirty seconds, so the
   * previous account's figures survive at most one poll. This one is re-read
   * only when the day's counters move — and on a quiet account they do not
   * move for hours. Sign out, sign in as somebody else, and without this the
   * strip would carry the previous account's lifetime total for the rest of
   * the session, which is exactly the rule "אצל כל משתמש" forbids. The
   * snapshot cache already knows when the user id changes; this listens to
   * the same event rather than inventing a second auth listener.
   */
  useEffect(
    () =>
      onAccountChange(() => {
        setLifetime(null);
        setLifetimeFailed(false);
      }),
    [],
  );
  useEffect(() => {
    /* -1 is "this screen has not read anything yet", which is not a count. */
    if (publishedToday < 0) return;
    let alive = true;
    lifetimeStats().then(
      (s) => {
        if (!alive) return;
        setLifetime(s);
        setLifetimeFailed(false);
      },
      () => {
        /* A counter that cannot be read must not take the dashboard down with
           it: the card says so itself and everything else on the screen is
           unaffected. The LAST GOOD VALUE IS KEPT — a figure read thirty
           seconds ago is truer than a blank. */
        if (alive) setLifetimeFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [publishedToday, failedToday, lifetimeRetryAt]);
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();

  /* Latched, never unlatched: a queue that has ever held a row cannot go back
     to holding none, so once this is true the setup checklist is gone for the
     rest of the session and the read behind it is not worth making again. */
  const setupDone = useRef(false);

  const load = useCallback(async () => {
    try {
      const now = new Date();
      /*
       * STARTED, NOT AWAITED — and this is one whole round trip off the time
       * between the tap and the screen.
       *
       * campaignStates() needs the live campaign ids, so it has to follow
       * listCampaigns(). The other nineteen reads below do not, and they used
       * to wait behind it anyway: `await listCampaigns()` blocked the batch,
       * so the cost was RTT(campaigns) + RTT(everything else) instead of the
       * longer of the two. On a phone that is a few hundred milliseconds,
       * every time this screen opens AND every thirty seconds after.
       *
       * The chain is unchanged — states still sees exactly the ids this
       * resolves to, and nothing reads `campaigns` before Promise.all hands it
       * back. Only the waiting is gone.
       */
      const campaignsPromise = listCampaigns();
      /* 14.12.2026 · the arming rail's lower bound — see listCommentsArming().
         Declared here so one read serves both the rail and the card. */
      const autoSincePromise = commentAutoSince();
      // Only a live campaign can be the one running right now, so the rollup
      // read stays proportional to what the hero can actually show.
      const statesPromise = campaignsPromise.then((cs) => campaignStates(cs.filter((c) => c.status !== 'archived').map((c) => c.id)));
      /*
       * The targets table is read for ONE boolean: whether the setup checklist
       * still has its first step open. That card removes itself for good once
       * anything has been published, and after that this was a full
       * `select('*')` over every group and page — plus listTargets()'s own
       * city-backfill UPDATEs — every 30 seconds, for a number no screen
       * renders. Skipped from then on; on a fresh install, where the checklist
       * IS on screen, it still reads every tick.
       */
      const needTargets = !setupDone.current;
      const [campaigns, states, queue, today, failures, weekPublished, weekComments, limits, control, targets, manual, upcoming, inFlightRows, doneToday, workers, comments, commentsWaiting, totals, commentsToday, commentsDone, commentsAttention, commentsArming, commentsAutoSince, browser, lastPublished, waitingToday, needsHumanToday] = await Promise.all([
        campaignsPromise,
        statesPromise,
        queueSummary(),
        countPublishedSince(startOfZonedDay(now).toISOString()),
        /* The same midnight the tile beside it uses — one instant, so the two
           numbers are about the same day. Asia/Jerusalem, from the browser's
           own zone, which is what startOfZonedDay reads. */
        countFailuresSince(startOfZonedDay(now).toISOString()),
        countPublishedSince(startOfZonedWeek(now).toISOString()),
        countCommentsDoneSince(startOfZonedWeek(now).toISOString()),
        /* countPublishedBetween(weekStart) used to run here on every 30s poll
           and `data.week` was rendered nowhere. One whole count query a
           minute, on a metered Israeli mobile plan, for a number no screen
           showed. */
        getLimits(),
        getControl(),
        needTargets ? listTargets() : Promise.resolve(null),
        listQueue({ status: ['manual_pending'], limit: 20 }),
        // Ascending, because the limit is applied after the sort: read
        // newest-first, these 40 would be the FURTHEST-OUT rows in the queue
        // and "הפרסומים הקרובים" would be showing the last publications while
        // calling the first of them the next one.
        listQueue({ status: AUTOMATIC_WAITING_STATUSES, limit: UPCOMING_LIMIT, order: 'asc' }),
        /* What is going out at this very second. The lean select already
           carries `step` and `step_at`; see inFlightRows above. */
        listQueue({ status: IN_FLIGHT_STATUSES, limit: 3, order: 'asc' }),
        /*
         * Today's finished rows, newest first — the strip turns them round.
         *
         * `until: now` is load-bearing and its absence was a bug on screen:
         * the read is ordered by scheduled_at DESCENDING (that is what "the
         * most recent" means for rows that are already over), and a row can
         * be terminal while its slot is still in the FUTURE — a duplicate
         * skipped before its turn came, a run stopped mid-flight. Without the
         * bound those future slots sorted to the top and took every place, so
         * the strip showed four 18:15 "דולג" rows above publications waiting
         * at 17:40, and nothing that had actually gone out appeared at all.
         * The same trap listQueue's own comment describes, from the other end.
         */
        listTimelineDone({ since: startOfZonedDay(now).toISOString(), until: now.toISOString(), limit: DONE_LIMIT }),
        listWorkers(),
        listCommentQueue(),
        listCommentsWaiting(),
        commentTotals(),
        /* The same midnight every other "today" on this screen uses. */
        commentTotalsSince(startOfZonedDay(now).toISOString()),
        listCommentsDone(),
        /* The only read that can carry today's failures, and the note the worker
           wrote on each one. */
        listCommentsNeedingHuman(),
        /* ─── 26.11.2026 · "יש תגובה אוטומטית שצריכה לצאת עוד 10 שעות, למה
           הוא לא מראה אותה בתור?" ───────────────────────────────────────────
           The two reads that lane needs. An automatic comment spends its
           whole delay — up to twelve hours — as a published row whose
           comment_status is still '', which every other comment read on this
           screen excludes and `upcoming` (scheduled/paused) cannot hold
           either. See listCommentsArming() in client.ts. */
        /* CHAINED, not raced: the read needs the floors to bound itself, and
           the same promise feeds the card. One settings row, read once. */
        autoSincePromise.then((s) => listCommentsArming(s)),
        autoSincePromise,
        /* THE OTHER HALF OF "הבא בתור". rules.ts holds a row for the later of
           the campaign's own gap and an account-wide one, and the cards knew
           only the first — so they printed a minute the engine would not
           publish at. Two cheap reads, in the same round trip as everything
           else, and scheduleReadout can answer the question the engine
           actually asks. */
        getBrowserSettings(),
        lastPublishedAt(),
        /*
         * WHAT TODAY STILL HOLDS — "ואז יתאפס".
         *
         * Rows waiting whose instant falls before the NEXT local midnight,
         * which with countPublishedSince above makes "how many publications
         * today has": the ones that went out plus the ones still to go.
         *
         * The boundary is built from the calendar date in the zone and not
         * from `now + 24h`: the two Israeli clock changes make one day 23
         * hours and another 25, and "today" is a date either way. It is also
         * why this resets with no job to reset it — tomorrow the boundary is
         * tomorrow's, and this morning's publications are no longer counted
         * by countPublishedSince.
         */
        countWaitingWithin(zonedToUtc(addDaysISO(zonedDateISO(now), 1), '00:00').toISOString()),
        /*
         * ושל מי התקלות שעוד מחכות — מאותו יום פרסום בלבד. אותה תחילת יום
         * קלנדרי שמסך ההיסטוריה פותח ב-range=1, כדי שהמספר כאן והרשימה שהוא
         * פותח יהיו אותה קבוצה.
         */
        countNeedsHumanSince(startOfZonedDay(now).toISOString()),
      ]);
      if (queue.summary.total > 0) setupDone.current = true;
            const next: DashboardData = {
        counts: queue.counts,
        summary: queue.summary,
        today,
        failedToday: failures.failed,
        skippedToday: failures.skipped,
        weekPublished,
        weekComments,
        upcoming,
        inFlightRows,
        doneToday,
        comments,
        commentsWaiting,
        commentTotals: totals,
        commentsToday,
        commentsDone,
        commentsAttention,
        commentsArming,
        commentsAutoSince,
        limits,
        browser,
        lastPublished,
        /* Done plus still to come. Never smaller than what has gone out,
           because what has gone out is one of its two halves. */
        plannedToday: today + waitingToday,
        /*
         * STILL TO COME BEFORE MIDNIGHT, on its own — "ב ממתינים בתור לרשום
         * רק את המספר פוסטים שמתוזמנים עד סוף היום ב 00:00".
         *
         * It was already being computed on this screen every poll
         * (countWaitingWithin at the next LOCAL midnight, built from the
         * calendar date in Asia/Jerusalem rather than now+24h, because two
         * clock changes a year make one day 23 hours and another 25) and was
         * being used for nothing but the sum above. The tile reads it now, so
         * the owner's figure costs no extra query.
         */
        waitingToday,
        needsHumanToday,
        control,
        activeTargets: targets ? targets.filter((t) => t.enabled).length : null,
        manual,
        campaigns,
        states,
        workerOnline: workers.some((w) => w.online),
        workerNeedsAuth: workers.some((w) => w.online && (w.status === 'needs_attention' || w.browser_state === 'needs_auth')),
        /* The live worker's account first; failing that, the most recent one
           that ever reported a name — which is still true about the machine,
           just not confirmed this minute. */
        fbAccount: (() => {
          const w = workers.find((x) => x.online && x.fb_user_name) ?? workers.find((x) => x.fb_user_name);
          return w?.fb_user_name ? { name: w.fb_user_name, avatar: w.fb_avatar_url ?? '' } : null;
        })(),
        /* The identities that machine last read out of Facebook's menu, from
           the row this screen has already fetched. The picker in the chip
           renders these; nothing here goes and asks Facebook. */
        profiles: (workers.find((x) => x.online) ?? workers[0])?.fb_profiles ?? [],
        workerId: (workers.find((x) => x.online) ?? workers[0])?.id ?? null,
      };
      setData(next);
      /* Only on a read that came back whole — a half-failed load must never be
         what the next visit opens on. */
      writeSnapshot<DashboardData>(SNAPSHOT.dashboard, next);
      setUpdatedAt(new Date());
      setError(null);
    } catch (err) {
      setError(friendlyMessage(err, 'טעינה נכשלה.'));
    }
  }, []);

  /*
   * The 30-second refresh, with the two guards every poller in this module
   * needs and none of them had.
   *
   * 1. An in-flight guard. `setInterval` fires whether or not the previous
   *    read came back, and this screen's read is the heaviest in the product
   *    (measured in a production build against a 5 000-row queue: 7.8 MB and
   *    144 requests a minute). On a slow cell the reads stacked, which made
   *    them slower, which stacked more.
   * 2. A visibility guard. A dashboard left open in a background tab kept
   *    pulling megabytes on a metered Israeli mobile plan to redraw a screen
   *    nobody was looking at. Coming back to the tab reads immediately, so
   *    what the owner sees on return is fresh, not stale-then-refreshed.
   */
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
    const id = setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      alive = false;
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);

  /*
   * `busy` is React state, so it is not set until the render after the click —
   * three taps dispatched inside one task all get through. Measured: three
   * same-tick clicks on "השהה סבב" produced three PATCHes to social_campaigns
   * and three identical rows in the activity log. A ref flips synchronously,
   * inside the handler, which is the only thing that can stop the second tap.
   */
  const writing = useRef(false);

  /**
   * ─── END THE META HOLD NOW ───────────────────────────────────────────────
   *
   * "תן לי אופציה לעצור את ההשהיה בתוכנה איפה שהחלון הכתום, התחברתי דרך משתמש
   *  אחר" — 08.11.2026, and the second half of that sentence is the whole
   * reason this button exists.
   *
   * The hold is a fact about ONE Facebook account: the worker read Facebook's
   * own rate-limit notice twice on the page and froze publishing for three
   * hours. Sign in as a different user and the hold is about somebody else —
   * but it goes on stopping the queue, and until now the only way out was a
   * link on the settings screen, which is not where the owner is looking when
   * the orange card is in front of him.
   *
   * IT ASKS FIRST, AND THE QUESTION CARRIES THE EVIDENCE. On 08.11.2026 at
   * 05:06 this account's three-hour hold expired on its own, the queue tried
   * ONE publication at 05:08, and Facebook refused it and restarted the hold —
   * with zero successful publications in between. So "the hold has passed" and
   * "Facebook will accept a post" are not the same thing, and clearing the
   * hold by hand on the same account is how an owner walks straight back into
   * it. The dialog says that, with the number, and then lets him decide: it is
   * his account.
   */
  async function endMetaHold() {
    const ok = await confirm.ask({
      title: 'לבטל את ההמתנה של Meta?',
      body:
        'ההמתנה הזו נרשמה אחרי שפייסבוק סירבה לפרסום פעמיים ברציפות. אם התחברתם בינתיים למשתמש אחר — היא כבר לא רלוונטית, ואפשר לבטל.\n\n' +
        'אם זה אותו משתמש: ב-08.11 ההמתנה נגמרה מעצמה ב-05:06, הפרסום ניסה פעם אחת ב-05:08, פייסבוק סירבה מיד וההמתנה התחילה מחדש — בלי פרסום מוצלח אחד. ביטול ידני עלול להחזיר אתכם בדיוק לשם.',
      confirmLabel: 'בטל והמשך',
    });
    if (!ok) return;
    await act('meta-hold', clearMetaHold, 'ההמתנה בוטלה. הפרסום ימשיך בתור הרגיל.');
  }

  /**
   * ─── EMPTY THE COMMENT QUEUE — "תוסיף לי כפתור איפוס" ────────────────────
   *
   *   18.11.2026, after the automatic arm reached back over a round's whole
   *   history and put 166 publications in line for a comment.
   *
   * THE DIALOG NAMES THE NUMBER and says exactly what survives, because the
   * word "איפוס" over a comment queue could reasonably be read as deleting
   * publications or erasing what already happened. It does neither: a row
   * that leaves the queue goes back to "nobody asked for a comment here",
   * every finished outcome keeps its state and its note, and a row a worker
   * is holding this second is left to it.
   *
   * It also says the other half out loud — that rounds with the switch on
   * start counting from now — because an owner who empties a queue and sees
   * it refill in a minute has been lied to by a button.
   */
  async function clearComments() {
    const waiting = data?.commentTotals.pending ?? 0;
    if (!waiting) return;
    const ok = await confirm.ask({
      title: `לאפס את תור התגובות? (${waiting})`,
      body:
        `${waiting} ${agree(waiting, 'פרסום ממתין', 'פרסומים ממתינים')} לתגובה. איפוס מוציא אותם מהתור — הם לא יקבלו תגובה.\n\n` +
        'מה שלא נמחק: הפרסומים עצמם, כל תגובה שכבר יצאה, וכל מה שנכשל או צריך בדיקה — אלה נשארים בדיוק כמו שהם. גם פרסום שהמחשב כותב עליו תגובה ברגע זה לא נוגע.\n\n' +
        'וסבב שהתגובה האוטומטית שלו דולקת יתחיל לספור מעכשיו, כדי שהתור לא יתמלא מחדש מפרסומים ישנים.',
      confirmLabel: 'אפס את התור',
    });
    if (!ok) return;
    setBusy('clear-comments');
    try {
      const cleared = await clearPendingComments();
      await load();
      toast(cleared ? `${cleared} ${agree(cleared, 'פרסום הוצא', 'פרסומים הוצאו')} מתור התגובות.` : 'לא נמצאו פרסומים בתור.');
    } catch (err) {
      toast(friendlyMessage(err, 'איפוס תור התגובות נכשל.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function act(key: string, fn: () => Promise<unknown>, done: string) {
    if (writing.current) return;
    writing.current = true;
    setBusy(key);
    try {
      await fn();
      toast(done);
      await load();
    } catch (err) {
      toast(friendlyMessage(err, 'הפעולה נכשלה.'), 'error');
    } finally {
      writing.current = false;
      setBusy(null);
    }
  }

  /**
   * Exactly what "delete everything waiting" will cancel, across every
   * campaign — the same list cancelAllScheduled() matches on (status.ts), so
   * the number in the question is the number the write delivers. It used to be
   * a third list that was neither a subset nor a superset of either.
   */
  const summary = data?.summary ?? EMPTY_QUEUE_SUMMARY;
  const pending = summary.cancellable;

  /*
   * ─── THE DISMISSIBLE ORANGE BAR IS GONE, AND SO IS ITS WATERMARK ───────
   *
   * "תמחק את ההתראות הכתומות האלה זה סתם מלחיץ."
   *
   * "N פרסומים ממתינים לכם" was a bar about rows that move only when a person
   * moves them — and that stop nothing while they wait, as its own body said.
   * It was given a dismissal (lib/social/seen.ts) precisely because it was
   * permanent and un-answerable; with the bar itself gone there is nothing
   * left to dismiss, so the watermark, the localStorage read and the per-poll
   * count that fed them went with it.
   *
   * THE ROWS DID NOT GO ANYWHERE. `summary.needsHuman` still prints
   * "N דורשים אתכם" under the "ממתינים היום" tile below, and the history
   * screen's 'ידניים' filter still opens exactly those three statuses. What
   * was removed is a warning, not a fact.
   */

  /**
   * Clears the queue. One implementation behind two entry points: beside
   * "resume" once publishing is paused, and as the panic button at the foot of
   * the screen, which pauses on the way so nothing restarts behind it.
   *
   * The count in the question is the real one, because "delete everything
   * waiting" means nothing without knowing how much that is.
   */
  async function discardQueue(alsoPause: boolean, onlyToday = false) {
    /* המספר בשאלה הוא המספר שהכתיבה תספק — גם כשההיקף השתנה. */
    const count = onlyToday ? (data?.waitingToday ?? 0) : pending;
    const ok = await confirm.ask({
      title: count ? `למחוק ${counted(count, 'פרסום אחד', 'פרסומים')} מהתור?` : 'למחוק את התור?',
      /*
       * ─── 12.12.2026 · מה שהחלון לא אמר, ועלה לבעלים ביום עבודה ───
       *
       *   "אז שאני לוחץ אפס סבב זה מוחק את כל התור ומבחינתו הסבב גמור?"
       *   "למה הוא לא ממשיך מאיפה שעצר אחרי שהחזרתי?"
       *
       * He pressed it, the round came back reading "הסבב הושלם" at 16 of 57,
       * and the 41 groups that had been cancelled never resumed. Every word of
       * that is what the button does, and the dialog said none of it: it spoke
       * about "הפרסומים" and left the SHAPE of what is left behind unsaid.
       *
       * The two sentences added here are the two he had to learn from a
       * database: a cancelled publication is finished rather than paused, so
       * its round reads completed and its groups wait for the NEXT round; and
       * "השהיה" is the other button, the one that keeps the queue.
       *
       * A warning that lists what it will destroy and not what that means is a
       * warning he can agree to and still be surprised by.
       */
      /* ONE SENTENCE PER LINE, joined — not one template with the rest glued
         to its tail. The dictionary answers whole sentences, and a
         concatenation that opens with an interpolation reads to the Russian
         scanner as a single §-sentence the length of the whole dialog. */
      body: [
        onlyToday
          ? 'הפרסומים שממתינים להיום — בכל סבבי הפרסום — יבוטלו ולא יצאו. מה שמתוזמן לימים הבאים לא ייגע.'
          : 'הפרסומים שממתינים — בכל סבבי הפרסום, וגם לימים הבאים — יבוטלו ולא יצאו.',
        /*
         * ─── 12.12.2026 · שני מספרים על אותו מסך ──────────────────
         *
         *   "למה למחוק 304 שיש רק 97 בתור?"
         *
         * Both numbers are right and they count different things: the tile is
         * `waitingToday`, and the title is `summary.cancellable` — every
         * waiting row with no date bound, which is exactly what the write
         * delivers. The chip's `title` attribute says so, and a phone has no
         * hover, so on the one device he uses it has never been read.
         *
         * No numbers in this line. The two he needs are already on screen —
         * 304 in the title above and 97 in the tile behind the sheet — and a
         * third derived figure in a dialog is one more thing to disagree with
         * them later.
         */
        ...(onlyToday ? [] : ['המספר כולל גם פרסומים שמתוזמנים לימים הבאים, ולכן הוא גדול ממספר הממתינים להיום.']),
        ...(alsoPause ? ['המערכת גם תושהה.'] : []),
        'זה ביטול ולא השהיה: סבב שהתור שלו בוטל יירשם "הסבב הושלם", והקבוצות שבוטלו לא ימשיכו מאיפה שעצרו — הן יקבלו פרסום רק כשייפתח הסבב הבא.',
        'לעצירה זמנית בלי לאבד את התור יש "השהה פרסום" — הכל ממשיך מאותו מקום כשמפעילים אותה מחדש.',
        'מה שכבר פורסם נשאר בהיסטוריה. אי אפשר לבטל את הפעולה.',
      ].join('\n\n'),
      confirmLabel: 'מחק',
      danger: true,
    });
    if (!ok) return;
    if (writing.current) return;
    writing.current = true;
    setBusy(alsoPause ? 'stop' : 'discard');
    try {
      if (alsoPause) await setPaused(true);
      const n = await cancelAllScheduled({ onlyToday });
      toast(n ? counted(n, 'פרסום אחד בוטל.', 'פרסומים בוטלו.') : 'לא היו פרסומים בתור.', 'info');
      await load();
    } catch (err) {
      toast(friendlyMessage(err, 'המחיקה נכשלה.'), 'error');
    } finally {
      writing.current = false;
      setBusy(null);
    }
  }

  /**
   * Ends the featured run and clears its counter.
   *
   * The card's "84 / 84" is every publication this run ever had, and a run is
   * reused by every launch of its post - so stopping one and launching again
   * kept adding to a number the owner could not explain. Closing the run is
   * the honest reset: what already published stays in the history, and the
   * next launch of that post opens a new run whose count starts at zero
   * (library.ts quickPublish).
   */
  async function resetRun(id: string, name: string, state: CampaignState, repeats = false) {
    // Exactly what stopCampaign() will cancel — a publication already in
    // flight is left to finish, so it is not part of the promise.
    const waiting = cancellableRows(state.progress);
    const ok = await confirm.ask({
      title: 'לסיים את הסבב?',
      body:
        (waiting > 0
          ? `${waiting === 1 ? 'פרסום אחד שטרם יצא יבוטל' : `${waiting} פרסומים שטרם יצאו יבוטלו`}. מה שכבר פורסם נשאר בהיסטוריה, והמונה יתחיל מאפס בפעם הבאה שתפרסמו את הפוסט הזה.`
          : 'שום דבר לא ממתין לצאת. מה שכבר פורסם נשאר בהיסטוריה, והמונה יתחיל מאפס בפעם הבאה שתפרסמו את הפוסט הזה.') +
        /*
         * AND IT SWITCHES OFF THE DAILY REPEAT, which this dialog did not say.
         *
         * stopCampaign() deactivates every schedule row of the round's posts
         * (client.ts), and CHZARA's recurrence IS one of those rows — rightly,
         * because a round that reopened itself tomorrow would mean "stop" did
         * not stop. But the button is labelled "סיים את הסבב ואפס את המונה",
         * so an owner reaching for a tidier counter would have switched off the
         * feature he had just turned on, and found out the next morning when
         * nothing published.
         *
         * The behaviour is right and the words were missing. Only said when it
         * is true: a round that does not repeat has nothing to lose here, and a
         * warning about a feature he is not using is noise.
         */
        (repeats ? ' שימו לב: גם החזרה היומית תכבה — הסבב לא ייפתח מחר מעצמו.' : ''),
      confirmLabel: 'סיים ואפס',
      danger: true,
    });
    if (ok) await act('reset-run', () => stopCampaign(id), `הסבב "${name}" הסתיים. המונה יתחיל מאפס.`);
  }

  /**
   * One tap that posts to Facebook, so it asks first — and the question says
   * what the tap really does.
   *
   * Every other consequential action in this module is confirmed with a real
   * number; this one, arguably the most consequential, went straight to
   * /api/social/run. It was also mislabelled: it does not publish everything
   * now, it runs one worker tick over rows whose time has ALREADY come, and
   * only Pages can go out that way (server/worker.ts restricts the server
   * runtime to facebook_page and facebook_group_manual). Groups still wait for
   * the worker on the owner's PC. Nothing is brought forward.
   */
  /**
   * MOVE THE PUBLISHING ONTO ANOTHER IDENTITY, from the chip at the top.
   *
   * Confirmed, and the confirmation names the two things that actually change
   * — who every future post is signed by, and which groups are reachable at
   * all, since an identity is a member of its own groups and not of another's.
   * For a Page there is a third: most groups do not accept Pages, and those
   * are skipped rather than published under a name nobody chose.
   *
   * The NAME travels, because Facebook's menu rows carry no id. It is checked
   * against the machine's own reading of that menu before anything is pressed
   * — see the switch command in social-worker.ts. A name from a screen is a
   * request, never a permission.
   */
  async function switchProfile(name: string) {
    const kind = data?.profiles.find((p) => p.name === name)?.kind;
    const ok = await confirm.ask({
      title: `לעבור ל"${name}"?`,
      body: (
        <>
מהרגע הזה כל פרסום וכל תגובה ייצאו מהזהות הזאת.
          {' '}אפשר לפרסם רק לקבוצות שהיא חברה בהן, ולכן ייתכן שרשימת הקבוצות שנפרסם אליהן תשתנה.
          {kind === 'page' && (
            <>
              {' '}בנוסף: פייסבוק מאפשרת לדף לפרסם רק בקבוצות שמנהל הקבוצה אישר בהן פרסום מדפים.
              {' '}קבוצה שלא מאפשרת תדולג ותופיע ברשימה עם הסיבה — היא תישאר פעילה ותמשיך לעבוד מהפרופיל האישי.
            </>
          )}
        </>
      ),
      confirmLabel: 'עבור',
    });
    if (!ok) return;
    try {
      const { id } = await sendWorkerCommand(data?.workerId ?? null, 'switch', { name });
      toast('הבקשה נשלחה למחשב. המעבר לוקח כמה שניות.');
      await load();
      /*
       * AND THEN SAY HOW IT WENT.
       *
       * This used to end at the toast above: the command went off and the screen
       * never mentioned it again, so a switch Facebook refused looked exactly
       * like one that worked — the name simply stayed as it was, and the reason
       * sat in the activity log. The card's own picker is the same tap as the
       * bar's, so it gets the same answer, from the same wait.
       */
      const cmd = await waitForWorkerCommand(id);
      await load();
      if (cmd?.status === 'failed') setError(cmd.result || `המעבר ל"${name}" לא הושלם.`);
      else if (cmd?.status === 'done') toast(cmd.result || `עברנו ל"${name}".`);
      else toast('הבקשה ממתינה במחשב. ברגע שהמעבר יקרה, השם יתעדכן כאן.');
    } catch (err) {
      setError(friendlyMessage(err, 'הפקודה נכשלה.'));
    }
  }

  async function runNow() {
    const ok = await confirm.ask({
      title: 'להריץ את הפרסום עכשיו?',
      body: (
        <>
          המערכת תעבור על הפרסומים שכבר הגיע זמנם ותוציא את אלה שמיועדים לדפי פייסבוק, דרך ה-API הרשמי.
          {' '}פרסומים לקבוצות ימשיכו לחכות ל-worker שרץ במחשב שלכם.
          {' '}פרסומים שעדיין לא הגיע זמנם לא יוקדמו.
        </>
      ),
      confirmLabel: 'הרץ',
    });
    if (!ok) return;
    if (writing.current) return;
    writing.current = true;
    setBusy('run');
    try {
      const r = await callSocialApi<{ ran: boolean; planned: number; reason?: string; published: number; manual: number; skipped: number; failed: number; deferred: number }>('/api/social/run');
      // Planning happens even when publishing is held, so a run that published
      // nothing may still have filled the queue — say so rather than "לא רץ".
      const queued = r.planned ? `${counted(r.planned, 'פרסום אחד נכנס', 'פרסומים נכנסו', 'שני פרסומים נכנסו')} לתור. ` : '';
      toast(
        r.ran
          ? `${queued}הריצה הסתיימה: ${r.published} ${agree(r.published, 'פורסם', 'פורסמו')}, ${r.skipped} ${agree(r.skipped, 'דולג', 'דולגו')}, ${r.failed} ${agree(r.failed, 'נכשל', 'נכשלו')}.`
          : `${queued}הפרסום מושהה: ${r.reason}`,
        r.ran ? 'success' : 'info',
      );
      await load();
    } catch (err) {
      toast(friendlyMessage(err, 'הריצה נכשלה.'), 'error');
    } finally {
      writing.current = false;
      setBusy(null);
    }
  }

  /*
   * ───────── THE RUNS ON THIS SCREEN, in the order they deserve ───────────
   *
   * "עכשיו אם אני מריץ עוד קמפיין אני רוצה שיהיה ניתן לראות אותה גם בעמוד
   *  הזה בסגנון SWIPE גלילה שמאלה ימינה."
   *
   * This used to pick ONE — `[0]` of exactly this sort — and a second live
   * campaign simply was not on the dashboard at all. The sort is unchanged, so
   * the card that was here yesterday is still the first one a thumb lands on;
   * what changed is that the rest are now a swipe away instead of nowhere.
   *
   * THE SORT, UNTOUCHED: running first, then the one needing a person, then
   * paused, then not started, then everything finished — and inside a rank,
   * the least finished first, because a round at 10% is the one still worth
   * watching.
   *
   * AND IT IS CAPPED. Each card draws a cover, a schedule block and a strip;
   * twenty of them is a 9,000px scroll container built on every poll, on a
   * screen whose speed is the thing the owner has complained about by name.
   *
   * TEN, BECAUSE TEN IS THE NUMBER HE NAMED — "לעבוד עם 3, 5 ו-10 קמפיינים".
   * It was eight, which is a cap that silently drops two of ten, and dropping
   * campaigns off this screen is the whole of the fault below. Ten dots and a
   * counter measure 280px at the narrowest phone this product is tested at, so
   * the strip furniture still fits. Past ten the line under the strip says how
   * many are not drawn and links to the screen that lists them all — a cap the
   * owner can see is a cap; a silent one is this bug again.
   *
   * ───────── AND A CAMPAIGN WITH AN EMPTY QUEUE BELONGS HERE TOO ─────────
   *
   * "הקמפיינים נעלמים מהמסך הראשי. יש לי שלושה ורואה אחד, ואין מה להחליק."
   *
   * THE FILTER WAS `Boolean(x.state?.progress.total)` AND THAT WAS THE BUG.
   * `progress.total` counts QUEUE ROWS, so every campaign that has not been
   * launched yet — and every campaign whose rows were all cancelled — was
   * dropped here, before the sort and before the cap. With one launched round
   * and two waiting to be launched the strip received exactly ONE child, and
   * CardSwiper draws no dots and no counter for a single card (correctly: there
   * is nothing to swipe to). So the two other rounds were not merely hard to
   * reach, they were not on the dashboard at all, and the screen offered no
   * sign that anything was missing.
   *
   * It was not even what the cards expected: LiveCampaignHero has carried a
   * `neverLaunched` path into CampaignScheduleBoard for several versions —
   * "הסבב עוד לא הושק — בחרו קבוצות ושלחו" — and from this screen it was
   * unreachable. runProgress() answers 'אין פרסומים מתוכננים' at total 0 and
   * ratio() answers 0%, so an empty round draws as an empty round rather than
   * as a finished one.
   *
   * SO THE TEST IS ONLY THAT THERE IS A STATE TO DRAW. campaignStates() is
   * asked about live campaigns only (statesPromise filters `archived`), which
   * is what keeps a stopped-and-archived round out of the strip — the same set
   * as before, minus nothing, plus the rounds that have not started.
   */
  const FEATURED_LIMIT = 10;
  const featurable = data
    ? data.campaigns
        .map((c) => ({ campaign: c, state: data.states[c.id] }))
        .filter((x): x is { campaign: Campaign; state: CampaignState } => Boolean(x.state))
        .sort((a, b) => {
          const rank = (s: CampaignState) => (s.state === 'running' ? 0 : s.state === 'needs_attention' ? 1 : s.state === 'paused' ? 2 : s.state === 'not_started' ? 3 : 4);
          const d = rank(a.state) - rank(b.state);
          if (d) return d;
          return percentFinished(a.state.progress) - percentFinished(b.state.progress);
        })
    : [];
  const runs = featurable.slice(0, FEATURED_LIMIT);
  /* What the cap left out — named under the strip rather than dropped, because
     a campaign that is not on this screen and not counted anywhere is the
     fault this whole block was rewritten for. */
  const runsHidden = featurable.length - runs.length;

  /*
   * EVERY CARD'S COVER, IN ONE READ.
   *
   * The id list is joined into a string so the effect compares by VALUE: the
   * array is rebuilt on every render and a dependency on the array itself
   * would re-read the covers several times a second.
   */
  const runIds = runs.map((r) => r.campaign.id).join(',');
  useEffect(() => {
    const ids = runIds ? runIds.split(',') : [];
    if (!ids.length) {
      setCovers({});
      return;
    }
    let alive = true;
    runCovers(ids)
      .then((m) => {
        if (alive) setCovers(m);
      })
      // A missing cover is not worth an error on screen: the card falls back
      // to the queue row's post, and failing that shows no tile at all.
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [runIds]);

  /*
   * How many DISTINCT groups the featured run publishes to.
   *
   * IT IS A FIELD ON THE STATE NOW, and the comment that used to be here said
   * why it had to become one: "it belongs on CampaignState as a targetCount
   * field — see the report; campaign.ts is not this task's to edit."
   *
   * It was `new Set([...state.upcoming, ...state.done].map(r => r.target_id))
   * .size`, and those two arrays are what the 1,000-row account-wide read
   * happened to return for this campaign. So the card said "מפרסם ל-28
   * קבוצות" about a round reaching 269 of them — the same slice, and the same
   * fault, as the 28/28 beside it. campaign.ts takes the number from the v27
   * view's own distinct-count aggregate, which is the only place it can be
   * counted without double-counting a group that has both a published row and
   * a waiting one.
   */
  const targetCountOf = (state: CampaignState): number => state.targetCount;

  /*
   * ───────── writing the featured run's schedule ──────────────────────────
   *
   * DEBOUNCED, OPTIMISTIC, AND PUT BACK IF IT FAILS — the same three rules the
   * campaigns screen writes this record by, because it is the same record and
   * a second policy for it is a second truth.
   *
   * DEBOUNCED: the editor under the card is seven day chips and three selects,
   * and a schedule is set by a burst of taps. One PATCH per tap would be ten
   * writes to one row in four seconds, each one racing the last.
   *
   * OPTIMISTIC: the control answers the thumb, not the network.
   *
   * AND PUT BACK: a row that refused the write (most likely cause, and what
   * errors.ts will say: supabase/social-latest.sql has not been run) must not
   * leave the card showing a window the engine has never heard of. That is the
   * screen promising something the machine will not do, which is the one class
   * of bug this module keeps being rewritten to prevent.
   */
  /*
   * ON UNMOUNT THE PENDING SAVE IS FLUSHED, NOT DROPPED.
   *
   * This cleared the timer and stopped. The schedule editor is three selects
   * and seven day chips on a phone, and the panel's own on/off switch reaches
   * the same debounce — so a tap followed by a swipe to another screen inside
   * 600ms lost the change silently, with the card having already shown it as
   * made. A write that was asked for is sent; what cannot survive an unmount
   * is the toast about it, which is a smaller loss than the setting.
   */
  useEffect(
    () => () => {
      for (const [id, timer] of Object.entries(scheduleTimers.current)) {
        clearTimeout(timer);
        void schedulePending.current[id]?.();
      }
    },
    [],
  );

  /* The patch has done its job once a read comes back carrying the same
     values. Comparing what the row RESOLVES to rather than the raw columns:
     a database that has not run the migration returns no columns at all, and
     readSchedule() turning that into the defaults is the honest answer to
     "what is this campaign set to". */
  useEffect(() => {
    if (!data) return;
    const ids = Object.keys(schedulePatch);
    if (!ids.length) return;
    const settled = ids.filter((id) => {
      const row = data.campaigns.find((c) => c.id === id);
      if (!row) return false;
      const live = scheduleColumns(readSchedule(row));
      const want = schedulePatch[id];
      return (
        live.schedule_enabled === want.schedule_enabled &&
        live.schedule_start === want.schedule_start &&
        /* The SECONDS are the value the owner chose; the minutes beside them
           are derived from it, so comparing both is comparing one thing twice
           — and the derived one is coarser, so it would call a change from 30
           to 40 seconds "no change". */
        live.schedule_gap_seconds === want.schedule_gap_seconds &&
        live.schedule_days.join(',') === want.schedule_days.join(',')
      );
    });
    if (!settled.length) return;
    setSchedulePatch((all) => {
      const next = { ...all };
      for (const id of settled) delete next[id];
      return next;
    });
  }, [data, schedulePatch]);

  const changeSchedule = useCallback(
    (campaign: Campaign, next: CampaignSchedule) => {
      const columns = scheduleColumns(next);
      setSchedulePatch((all) => ({ ...all, [campaign.id]: columns }));

      /*
       * THE WRITE, AS A FUNCTION, so the unmount cleanup can run it instead of
       * dropping it. See the cleanup effect above.
       */
      const run = async () => {
        delete schedulePending.current[campaign.id];
        delete scheduleTimers.current[campaign.id];
        setScheduleBusy((b) => ({ ...b, [campaign.id]: true }));
        /*
         * ONCE THE CAMPAIGN ITSELF IS SAVED, IT IS SAVED.
         *
         * Everything after it — re-arming the repeat, lowering the account
         * floor, re-timing the queue — acts on a row that is already
         * committed. A single try/catch around all four put the card back to
         * the old hours and said "שמירת התזמון נכשלה" when any of the three
         * later steps threw, over a database that held exactly what he asked
         * for. The patch is only reverted for the write that actually failed.
         */
        try {
          await saveCampaign({ id: campaign.id, name: campaign.name, ...columns });
        } catch (err) {
          setSchedulePatch((all) => {
            const copy = { ...all };
            delete copy[campaign.id];
            return copy;
          });
          toast(friendlyMessage(err, 'שמירת התזמון נכשלה.'), 'error');
          setScheduleBusy((b) => ({ ...b, [campaign.id]: false }));
          return;
        }

        try {
          /*
           * AND THE REPEAT IS RE-ARMED WITH THE NEW HOURS.
           *
           * CHZARA builds its weekly schedule row out of the campaign's days
           * and its START HOUR at the moment the switch is flipped. Changing
           * the window afterwards wrote the campaign's five columns and left
           * that row alone — so the card read "08:00 – 22:00" while the round
           * it opens by itself still fired at 13:30.
           *
           * Only when the repeat is on: a campaign that does not repeat has no
           * weekly row to re-arm, and writing one here would turn a change of
           * hours into a recurrence he never asked for.
           */
          const repeat = readRepeat(campaign, floorRef.current);
          if (!repeat.enabled) {
            /*
             * ─── AN ACTIVE WEEKLY ROW WITH THE SWITCH OFF STILL PUBLISHES ──
             *
             * "הוא לא מחליף לי את השעה לתזמון שקבעתי — הוא משאיר את אותו השעה
             *  שהיה רשום בקמפיין."
             *
             * The guard above is right that a campaign which does not repeat
             * has no weekly row to ARM. What it assumed is that there is then
             * no weekly row at all — and a launch from the editor creates an
             * active one without touching the repeat columns. In that state
             * the campaign's hour was a second, ignored record and the planner
             * kept using the hour it replaced.
             *
             * This re-arms the HOURS of rows that are already active and
             * already weekly, and nothing else: it cannot create a recurrence
             * the owner did not ask for, which is what the guard protects.
             */
            const synced = await syncWeeklyHours(campaign.id, next);
            if (synced.skippedNoDay) {
              toast('השעה נשמרה, אבל לא נבחר אף יום פרסום — עד שתבחרו יום, לא ייכנסו פרסומים לתור.', 'info');
            } else if (synced.rearmed) {
              toast(`השעה עודכנה גם בתזמון שהסבב באמת עובד לפיו (${synced.rearmed}) — הפרסומים הבאים ייצאו בשעה החדשה.`, 'success');
            }
          }
          if (repeat.enabled) {
            const armedNow = await setCampaignRepeat(campaign, repeat, next, floorRef.current);
            /*
             * AND IF THE RE-ARM COULD NOT HAPPEN, HE HEARS IT NOW — on the
             * save that he made, not on an evening he spends waiting. A round
             * that has never gone out has no group list to re-arm WITH.
             */
            if (!armedNow.armed) {
              toast(
                repeatRefusedText(campaign.name, armedNow.refused) ??
                  `התזמון נשמר, אבל "${campaign.name}" עוד לא יצא אף פעם — אין ממה להעתיק את רשימת הקבוצות, ולכן לא ייכנסו פרסומים לתור. השיקו אותו פעם אחת וזה יתפוס מיד.`,
                'error',
              );
            }
          }

          /*
           * ─── וְהַקּוֹמָה שֶׁשּׁוּם מָסָךְ לֹא כּוֹתֵב ────────────────────────────
           *
           * כאן עמדה קריאה ל-matchAccountGapTo עם next.gapSeconds: היא לקחה את
           * המרווח של
           * הסבב והוריד אליו את קצב החשבון — חד-כיווני, לכל החשבון, לתמיד.
           *
           * זה היה נכון כל עוד היה בפאנל שדה מרווח שאדם הקליד בו. השדה הוסר
           * לגמרי ב-07.11 ("יש להסיר לחלוטין מהממשק את השדה הישן... ואין
           * ליצור הגדרה כפולה"), ומאז next.gapSeconds הוא העמודה השמורה —
           * מספר שאף אחד לא בחר. account-gap.test.ts כבר כתב את זה במילים
           * שלו באותו יום: "THE CONDITION CANNOT ARISE ANY MORE... There is
           * no per-campaign gap field left to disagree with the floor." אותו
           * שינוי הסיר את ההודעה והשאיר את הכתיבה. זה מסיים אותה.
           *
           * וזה נזק חי, בצורת התלונה של הבעל עם הסימן הפוך: חמישה עסקים
           * יושבים על 3900 שניות (65 דקות) שנשלחו בברירת המחדל, והרגע שאחד
           * מהם מדליק חלון שעות על סבב עם 600 היה לוקח את כל החשבון שלו
           * מ-65 דקות לעשר — האצה של פי 6.5 שאף אחד לא בחר, וזה בדיוק מה
           * שמביא להגבלה בפייסבוק.
           *
           * לקצב החשבון יש מהיום שני כותבים בלבד: applyGapFloor, כשנבחר מצב
           * פרסום, והטיונר — המקום היחיד שאדם מקליד בו מספר, ושם ההוראה
           * המקורית ("תשנה גם את המרווח המינימלי הגלובלי ברגע שמשנים את
           * הזמנים בקמפיין") מקוימת כפי שהייתה. matchAccountGapTo עצמו לא
           * נמחק ולא נחלש.
           */

          /*
           * ───────── AND THE QUEUE MOVES WITH THE HOURS ─────────
           *
           * "שיניתי את תחילת הפרסום ל-10:00, אבל התור ממשיך להציג שעות ישנות."
           *
           * This block wrote the campaign's columns, re-armed the repeat and
           * lowered the floor — and left every row already in the queue on the
           * hours he had just replaced. rules.ts would have corrected them one
           * at a time as each was claimed and deferred, silently, over hours;
           * until then the history list, the group cards and the activity
           * sheet all showed 08:00 under a panel reading 10:00.
           */
          const queue = await rescheduleCampaignQueue(campaign.id, next);
          if (queue.moved) {
            toast(
              /* THE DAY, NOT ONLY THE HOUR — "היום (שבת) בשעה 18:45". A round that
                 has just changed DAY is the one thing this line never said, and
                 the owner spent a Saturday finding that out from an empty queue. */
              `${counted(queue.moved, 'פרסום אחד הוזז', 'פרסומים הוזזו', 'שני פרסומים הוזזו')} ל${queue.movedTo ?? 'שעות החדשות'}${
                queue.capped ? ` (רק ${queue.waiting} הקרובים בתור)` : ''
              }`,
              'success',
            );
          } else {
            /*
             * ─── A STORED HOUR THAT GOVERNS NOTHING MUST SAY SO ────────────
             *
             * rescheduleCampaignQueue returns immediately when the window
             * switch is off — deliberately: with no window there is nothing to
             * roll rows into, and re-spacing a queue because the owner turned a
             * switch OFF would be a change he did not ask for. But it also
             * swallowed the opposite case, which is the one he reported: he
             * SET an hour, and nothing moved, and nothing said why.
             *
             * Only when the switch itself did not change — turning it off is a
             * deliberate act and does not need this sentence — and only when
             * the window content actually did.
             */
            const was = readSchedule(campaign);
            const windowChanged =
              next.start !== was.start || next.gapSeconds !== was.gapSeconds || next.days.join(',') !== was.days.join(',');
            if (!next.enabled && next.enabled === was.enabled && windowChanged) {
              toast(
                'השעה נשמרה, אבל מתג התזמון של הסבב כבוי — עד שתדליקו אותו היא לא שולטת על הפרסומים, והם ימשיכו לפי מה שכבר בתור.',
                'info',
              );
            }
          }
          await load();
        } catch (err) {
          /* The campaign IS saved; one of the follow-ups is not. Say which,
             and leave the panel showing what the database holds. */
          toast(friendlyMessage(err, 'התזמון נשמר, אבל עדכון התור לא הושלם.'), 'error');
        } finally {
          setScheduleBusy((b) => ({ ...b, [campaign.id]: false }));
        }
      };

      schedulePending.current[campaign.id] = run;
      clearTimeout(scheduleTimers.current[campaign.id]);
      scheduleTimers.current[campaign.id] = setTimeout(run, 600);
    },
    [toast, load],
  );

  /* What a card draws: the stored row, with the owner's un-acknowledged change
     laid over it. readSchedule() validates every field either way, so a row
     written by an older version still resolves to a usable schedule. */
  const scheduleOf = (campaign: Campaign): CampaignSchedule =>
    readSchedule(schedulePatch[campaign.id] ? { ...campaign, ...schedulePatch[campaign.id] } : campaign);

  /*
   * ─── 27.11.2026 · WHEN THE NEXT ROUND OPENS, FOR THE BANNER ─────────────
   *
   *   "למה רושם שאין פרסום מתוזמן? יש פרסום מתוזמן למחר ולשאר הימים"
   *
   * The banner's `empty` face is `summary.queued === 0 && upcoming.length
   * === 0`, and neither read has a date bound — at half past seven in the
   * evening the queue really is empty. It is empty because the planner may
   * not write past tonight's local midnight (endOfPlanningDay in plan.ts),
   * so tomorrow's 07:00 row is written a minute after midnight and not
   * before. The banner was printing that horizon as if it were his schedule.
   *
   * THE ANSWER IS ALREADY ON THIS SCREEN. scheduleReadout() is what the
   * campaign cards below use to print "חזרה יומית פעילה — הסבב הבא ייפתח
   * מחר … בשעה 07:00", and this is the same call with the same arguments.
   * One function, one answer — the alternative was a second derivation up
   * here, and two of those disagree within a week.
   *
   * THE EARLIEST ONE WINS, because the banner speaks for the whole account
   * and the first round to open is the one that makes "the system is idle"
   * false.
   */
  const nextRound = (() => {
    if (!data) return { at: null as string | null, openNow: false };
    const floor = repeatFloorFrom(data.limits);
    let at: string | null = null;
    let openNow = false;
    for (const { campaign, state } of featurable) {
      const readout = scheduleReadout(scheduleOf(campaign), state, undefined, readRepeat(campaign, floor), undefined);
      if (readout.kind !== 'ended' || !readout.repeats) continue;
      if (readout.openNow) openNow = true;
      if (readout.opens && (!at || readout.opens < at)) at = readout.opens;
    }
    return { at, openNow };
  })();

  /*
   * CHZARA — written straight through, with NO debounce, and that difference
   * is deliberate.
   *
   * The schedule above is five controls the owner drags around, so it is
   * coalesced into one write 600ms after he stops. This is one switch with one
   * consequence outside the campaign — a weekly schedule row that will publish
   * to two hundred groups tomorrow morning — and a change like that is
   * confirmed the moment it is made, not six hundred milliseconds later when
   * he may already be on another screen. The reload afterwards is what makes
   * the card show the next round it just armed.
   */
  /*
   * סבבים ביום — the hours, then the plan the engine walks. Same two writes
   * as the campaigns screen, in the same order: the column is the owner's
   * intent and social_schedules.weekly is what the planner reads, so a screen
   * that wrote only the first would show two rounds and publish one.
   */
  /*
   * ─── WHAT WAS HERE: changeAccountGap ────────────────────────────────────
   *
   * The handler behind the deleted "הפרש בין פרסומים" field: applyGapFloor()
   * for the account's own gap, then changeSchedule() for the campaign column
   * and the re-stamp. Deleted 07.11.2026 with its control — "אין להשאיר אותו
   * במקום אחר ואין ליצור הגדרה כפולה" — and changePace() below is the same
   * two calls behind the mode picker that replaced it. An unreachable writer
   * for a number this product has already had three disagreeing copies of is
   * exactly the thing to delete rather than leave lying about.
   */
  /*
   * ─── WHAT WAS HERE: changePace ───────────────────────────────────────────
   *
   *   "יש להעביר את בחירת מהירות הפרסום מלוח הבקרה אל מסך ההגדרות."
   *   — 18.11.2026
   *
   * The handler behind the three mode tiles on the round card: applyPace() for
   * the account's gap pair and every round's gap column, then changeSchedule()
   * on the round whose card was pressed, which re-stamped THAT round's queue.
   *
   * The picker now lives on one screen — הגדרות ← מהירות פרסום — and calls the
   * same applyPace(). What did NOT travel with it is the second call: a
   * settings screen has no pressed round, and the account-wide re-space is the
   * one applyPace itself refuses to do, because it re-anchors from now() and
   * would drag another round's overdue rows onto today (client.ts spells that
   * out where it declines to call it). So a mode change writes the gate the
   * engine obeys and leaves written rows where they are — "משפיע על תזמון
   * עתידי בלי לשכפל משימות או לשבש פרסומים שכבר נמצאים בביצוע" — and the
   * settings card says so in one line instead of promising otherwise.
   *
   * `data.limits.pace` is still read below: the round card PRINTS which mode
   * is on, through CampaignScheduleBoard's "מצב פרסום" box. A readout with no
   * handler is the whole of what changed on this screen.
   */
  /*
   * ─── THE AUTOMATIC COMMENT, SAVED FROM THE ROUND CARD ───────────────────
   *
   *   "הפעלה/כיבוי של תגובה אוטומטית · הקלדה ושמירה של טקסט התגובה · בחירת
   *    עיכוב תגובה." — 18.11.2026
   *
   * ONE WRITE AND A RELOAD, and it RE-THROWS. The switch on that card is
   * <Toggle>, which shows the new state at once and rolls itself back when the
   * write rejects — so swallowing the error here would leave a switch that
   * looks on over a round that is off. The card says what went wrong for the
   * text and the delay; the switch says it for itself.
   *
   * It marks no publication. The columns written here are the round's
   * INTENT; which rows are ready for a comment is decided on the owner's PC,
   * by the comment chore, which is the only place that can see what has
   * actually gone out — see setCampaignAutoComment.
   */
  const saveAutoComment = useCallback(
    async (campaign: Pick<Campaign, 'id'>, next: { auto: boolean; text: string; delaySeconds: number }) => {
      setScheduleBusy((b) => ({ ...b, [campaign.id]: true }));
      try {
        /* The answer carries which columns the database could not take, and
           the card says them — a partial save that reports success is its own
           lie. See updateTolerant. */
        const answer = await setCampaignAutoComment(campaign.id, next);
        await load();
        return answer;
      } finally {
        setScheduleBusy((b) => ({ ...b, [campaign.id]: false }));
      }
    },
    [load],
  );

  const changeRepeat = useCallback(
    async (campaign: Pick<Campaign, 'id' | 'name'>, next: CampaignRepeat) => {
      setScheduleBusy((b) => ({ ...b, [campaign.id]: true }));
      try {
        const result = await setCampaignRepeat(campaign, next, scheduleOf(campaign as Campaign), floorRef.current);
        await load();
        /*
         * THE TOAST SAYS WHAT HAPPENED, not what was asked for.
         *
         * It used to promise a daily repeat whenever the switch went on. A
         * round that has never been launched cannot be armed — there is no
         * group list to repeat, because the list lives on the schedule row
         * that launched it and a campaign has no groups of its own. So that
         * promise was false for exactly the campaigns the owner was most
         * likely to be looking at: the new ones.
         */
        toast(
          !next.enabled
            ? `החזרה היומית של "${campaign.name}" כובתה — הסבב הנוכחי ימשיך כרגיל`
            : result.armed
              ? `"${campaign.name}" יחזור על עצמו בכל יום פרסום`
              : /* THREE FACTS, NOT ONE. See repeatRefusedText(). */
                (repeatRefusedText(campaign.name, result.refused) ??
                `"${campaign.name}" עוד לא יצא אף פעם, ולכן אין ממה להעתיק את רשימת הקבוצות. השיקו אותו פעם אחת — בחרו קבוצות ושלחו — ומשם זה יחזור כל יום לבד.`),
          !next.enabled ? 'success' : result.armed ? 'info' : 'error',
        );
      } catch (err) {
        toast(friendlyMessage(err, 'שמירת החזרה נכשלה.'), 'error');
      } finally {
        setScheduleBusy((b) => ({ ...b, [campaign.id]: false }));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [toast],
  );

  /* Which card is busy, rather than all of them. `act()` keys are now
     "camp-pause:<id>", so a pause on one run cannot grey out the two beside
     it in the strip. */
  const campBusy = (id: string): boolean => Boolean(busy?.startsWith('camp') && busy.endsWith(`:${id}`));

  /**
   * The publication that should already have gone out, when nothing is there
   * to send it.
   *
   * `data.upcoming` is the real queue, ascending, so its first row is the next
   * instant due. If that instant has passed and no worker has sent a heartbeat,
   * nothing is going to move it — and this is the product's most common
   * real-world state, because the machine that publishes to groups is a laptop
   * that goes to sleep.
   *
   * Deliberately NO count. The upcoming read is capped at UPCOMING_LIMIT, so
   * any total taken from it would be a ceiling presented as a fact — the thing
   * this screen exists not to do. The instant is a fact, and it is enough.
   *
   * The threshold is OVERDUE_AFTER_SECONDS (countdown.ts) — the same one the
   * hero card 200px below this bar uses to decide the word "באיחור". It was a
   * local 90_000 here, and two thresholds for one idea is how the screens
   * started contradicting each other in the first place: between 90 and 120
   * seconds past due this bar said "הפרסום עומד — המחשב לא מחובר" while the
   * card under it still read "אמור לצאת עכשיו".
   */
  const stalledSince =
    data &&
    !data.workerOnline &&
    !data.control.paused &&
    data.upcoming[0] &&
    new Date(data.upcoming[0].scheduled_at).getTime() < Date.now() - OVERDUE_AFTER_SECONDS * 1000
      ? data.upcoming[0].scheduled_at
      : null;

  /**
   * THE SYSTEM STATE — one derivation, one place, read by the dot, the
   * headline and the aria-label alike.
   *
   * Top-down, first match wins:
   *   1. paused              the owner did this deliberately, and it explains
   *                          every other symptom on the screen.
   *   2. needs intervention  nothing will move until a person acts:
   *                          (a) the PC is asleep and a publication is really
   *                              past due; (b) rows that only a person can
   *                              move; (c) a live worker whose Chrome is
   *                              asking for a Facebook login; (d) rows in a
   *                              status NO worker can ever claim
   *                              (CLAIMABLE_STATUSES is ['scheduled'] alone),
   *                              which invariants.ts already logs.
   *   3. empty               nothing queued and nothing upcoming.
   *   4. active              nothing is blocking. NOT "publishing right now" —
   *                          that word is earned from a machine fact, inside
   *                          the card.
   *
   * `summary.failed` is deliberately NOT in this ladder. It is an ALL-TIME
   * count with no date filter, so one failure last March would pin the system
   * to "needs intervention" for ever. A failed row is terminal: it does not
   * stop anything. It is reported by its own red tile and its "טפל עכשיו" chip.
   */
  const systemState: SystemState = !data
    ? 'empty'
    : data.control.paused
      ? 'paused'
      : /*
         * THE PC BEING OFF IS NOW AN INTERVENTION IN ITSELF, not only once a
         * publication is already late.
         *
         * `stalledSince` waits for a row to go past due, and that was right
         * while Facebook Pages existed: the server published those through the
         * Graph API with no PC involved, so a sleeping machine slowed the
         * queue rather than stopping it. Pages are gone. EVERY publication this
         * product makes now goes out through the browser on that machine, so
         * with it off nothing will move — and the screen was still reading
         * "המערכת פעילה" over a queue that could not advance, right up until
         * the first row was two minutes late.
         */
        /*
         * ─── AND ONLY WHEN NOTHING WILL MOVE UNTIL HE ACTS ───────────────
         *
         * "תמחק את ההתראות הכתומות האלה זה סתם מלחיץ."
         *
         * This ladder had five causes and the comment above it says plainly
         * that two of them stop nothing: rows parked for a person and rows in
         * a status no worker claims. The banner for the first even SAID so in
         * its own body — "הם לא עוצרים את התזמון — שאר הפרסומים ממשיכים לצאת
         * בזמן" — under an amber headline reading "נדרשת התערבות", on a screen
         * whose system dot had gone amber for the same reason. An alarm that
         * explains it is not an alarm is one a person learns to ignore, and
         * then the three below it are ignored with it.
         *
         * WHAT IS LEFT IS EXACTLY THE THREE THAT COST HIM A DAY: the PC is
         * off with work queued, a publication is already past due with nobody
         * to take it, or Chrome is sitting on a Facebook login. Nothing
         * publishes until he does something about any of them.
         *
         * NOTHING IS HIDDEN BY THIS. The parked rows keep their own tile on
         * this screen ("ממתינים היום", with its count and its link), the
         * history screen keeps its 'ידניים' filter, and a row that needs a
         * person still says so on the row. What goes is the colour, the dot
         * and the bar — not a single fact.
         */
        (!data.workerOnline && summary.queued > 0) ||
        stalledSince ||
        data.workerNeedsAuth
        ? 'needs_intervention'
        : summary.queued === 0 && data.upcoming.length === 0
          ? 'empty'
          : 'active';

  /*
   * ─── AND WHETHER IT STOPS THE ENGINE, WHICH IS A DIFFERENT QUESTION ─────
   *
   * `needs_intervention` is five causes and only three of them stop
   * publishing. The other two — rows parked for a person, rows paused — stop
   * those rows and nothing else; the queue keeps going.
   *
   * The robot on the system card reads this. Without it, it read the STATE,
   * and on 06/11 at 18:01 that drew the orange "stopped, a person is needed"
   * robot over an engine publishing once a minute — the intervention being
   * 173 old rows waiting for his eyes. The headline is right to name them.
   * The picture of the machine is about the machine.
   */
  const publishingBlocked = Boolean(
    data && ((!data.workerOnline && summary.queued > 0) || stalledSince || data.workerNeedsAuth),
  );

  /*
   * ─── THE QUEUE THE SYSTEM CARD DRAWS, AND THE FOUR FIGURES UNDER IT ─────
   *
   * "המידע חייב להגיע ממערכת הפרסום האמיתית. אין להציג נתוני דוגמה במערכת
   *  הפעילה."
   *
   * Three rows, in the reference's own order: the last publication that
   * FINISHED, the one a worker is holding, and the one after it. Every one of
   * them is a row this screen already read — doneToday, inFlightRows,
   * upcoming — so the card shows the same three facts the rest of the page
   * does, rather than a fourth opinion about them.
   */
  /*
   * ─── THE CLOCK ON A WAITING ROW IS A FORECAST, NOT ITS STAMP ───────────
   *
   * "רק לעדכן את השעות יציאת פרסום בהתאם לשעה שאני מחזיר, איפה שרשום 14.29"
   *  — 12.11.2026, looking at a queue at 17:15 whose next five rows all said
   *  14:29, 14:30, 14:31.
   *
   * THEY WERE NOT WRONG STAMPS. The hundred-publication pause held the queue
   * from 14:46, so every row behind it sat on the instant it was PLANNED for
   * and the engine simply had not reached it yet. The screen printed that
   * column and so told him five publications were three hours overdue, when
   * what was true is that they were minutes away.
   *
   * AND THE PROJECTION FOR THIS ALREADY EXISTED. It was written for the
   * "הפרסומים הקרובים" card, that card was deleted on 09.11 as a duplicate of
   * this queue, and the clock moved here as the raw column — the note that
   * moved with it says so in as many words ("`scheduled_at` and not a
   * projection: the projection existed for the deleted card's 24-hour window
   * and went with it"). The reasoning was that a held row goes out LATER than
   * its stamp and never earlier, which is true and is exactly why the stamp
   * is the wrong thing to print: "later, by an amount this screen will not
   * tell you" is not an answer to "when".
   *
   * NOTHING IS WRITTEN. projectQueue reads; `scheduled_at` is untouched, the
   * engine claims rows on exactly the column it always did, and the order of
   * the queue does not move. This is the screen catching up with the machine,
   * not the machine being re-timed.
   *
   * AND IT COSTS NO QUERY. The rows, the campaigns, the two gap floors and
   * the account's last publication are all already on this page — the same
   * four reads queueGates() would make, which is why it is not called here.
   */
  const queueForecast = data
    ? projectQueue(
        /* The in-flight row first: it is happening, so it is the floor the
           rows behind it wait on. projectQueue gives it no entry of its own
           and moves its clocks, which is what a row already going out means. */
        [...data.inFlightRows, ...data.upcoming],
        {
          now: new Date(),
          spacing: spacingFrom(data.limits, data.browser, data.lastPublished),
          /* `lastPublishedAt: null` per campaign, for the reason queueGates()
             gives: this page does not read a campaign's OWN last publication,
             and borrowing the account's would make one round wait out an
             interval that belongs to another. */
          gates: Object.fromEntries(data.campaigns.map((c) => [c.id, { schedule: scheduleOf(c), lastPublishedAt: null }])),
        },
      )
    : new Map<string, string | null>();

  /* DD.MM in front, and only when the forecast is not today's. A queue held
     long enough rolls into tomorrow, and "09:14" with no day on it would be
     the same sentence the stamp was telling: a time that reads as soon. */
  const forecastText = (iso: string) => {
    const day = zonedDateISO(new Date(iso));
    if (day === zonedDateISO(new Date())) return ltr(formatTimeHe(iso));
    /* DD.MM off the ZONED day, not the browser's. getDate() would read the
       viewer's own timezone, and this product decides every date in Israel
       time — the same reason zonedDateISO exists. */
    const [, m, d] = day.split('-');
    return ltr(`${formatTimeHe(iso)} ${d}.${m}`);
  };

  /*
   * ─── HOW FAR BACK AND HOW FAR FORWARD THE QUEUE BOX REACHES ─────────────
   *
   * "תוסיף כאן אופציה של גלילה למעלה למטה בתוך החלון תורים לראות מה כבר
   *  פורסם ומה עומד להתפרסם."
   *
   * NEITHER NUMBER COSTS A QUERY. `doneToday` is already read with limit 500
   * and `upcoming` with UPCOMING_LIMIT, on every poll, for the cards above —
   * these two caps only decide how much of what is already in hand gets
   * drawn, and they exist because a row is a DOM subtree and this list
   * re-renders every thirty seconds. Measured on his account on 13.11.2026:
   * 195 published today and 100 waiting, so both ends really are windows.
   *
   * What is beyond each end is SAID, in `olderNote` / `newerNote` below,
   * counted off exact head counts rather than off these arrays — a capped
   * array's length printed as a total is the mistake this product keeps
   * making, and the one the queue summary's own docstring warns about.
   */
  const HISTORY_SHOWN = 30;
  const UPCOMING_SHOWN = 40;

  const flowRows: FlowRow[] = data
    ? [
        /* OLDEST FIRST, ending just above the live row: the list reads down
           the day in the order it happened. `doneToday` arrives newest-first
           (the strip above wants it that way), so the slice is taken from its
           head — the most recent — and then turned round. */
        ...data.doneToday
          .slice(0, HISTORY_SHOWN)
          /*
           * SORTED BY THE INSTANT THE ROW PRINTS, not by the one it was read
           * by. listTimelineDone orders on `updated_at` — the only column
           * every terminal row is guaranteed to have — while the row draws
           * `published_at ?? updated_at ?? scheduled_at`. For a publication
           * that was retried, or one whose comment was written afterwards,
           * those are different instants, and a list of times that does not
           * run forwards is a list nobody can read down. Ascending, so the
           * day arrives at the live row from the morning.
           */
          .map((r) => ({ row: r, at: r.published_at ?? r.updated_at ?? r.scheduled_at }))
          .sort((a, b) => a.at.localeCompare(b.at))
          .map(({ row: r, at }) => ({
            id: r.id,
            name: r.target?.name ?? 'קבוצה',
            /* The group's own picture — already on every row this screen reads
               (target:social_targets(...,image_url)), so it costs no query. */
            image: r.target?.image_url ?? null,
            /*
             * THREE OUTCOMES, NOT TWO. This read `r.status === 'published' ?
             * 'done' : 'failed'`, so every cancelled row wore a red cross and
             * the word נכשל. With one finished row on the card that was
             * nearly invisible; with a window of today's it is a wall of red
             * over publications that were stopped on purpose — "סיים ואפס"
             * skips every remaining row of a round in one press.
             */
            state: (r.status === 'published' ? 'done' : r.status === 'skipped' ? 'skipped' : 'failed') as FlowRow['state'],
            /* The reason is already on the row (TIMELINE_SELECT reads
               skip_reason) and used to be dropped, so "דולג" said nothing
               about why. */
            note: r.status === 'skipped' ? r.skip_reason ?? null : null,
            at: ltr(formatTimeHe(at)),
            /*
             * ─── 13.12.2026 · AND IT OPENS THE POST ───────────────────────
             *
             *   "ובתור פרסומים של הקבוצה שכבר התפרסם שאני לוחץ שיביא אותי
             *    לפוסט שפירסם בפייסבוק"
             *
             * ONLY on a published row, and that is a guard rather than a
             * tidiness: `permalink` is also written on rows this map sends
             * through as 'failed' — a publication that posted and then could
             * not be verified keeps the address it got — and a red row that
             * opens a live Facebook post is the one mistake this product has
             * already been paid for from the other direction ("רשום דולג,
             * אבל בפועל נכנסתי וראיתי שזה פרסם, זה חמור מאד"). A failed or
             * skipped row leads to the history, where its reason is.
             *
             * Null for a published row that has no permalink stored, and
             * LiveFlow falls back to the history for exactly that case.
             */
            link: r.status === 'published' ? r.permalink ?? null : null,
          })),
        ...data.inFlightRows.slice(0, 1).map((r) => ({
          id: r.id,
          name: r.target?.name ?? 'קבוצה',
          image: r.target?.image_url ?? null,
          state: 'live' as const,
          note: QUEUE_STEP_LABEL[(r.step ?? '') as QueueStep] || 'מפרסם עכשיו',
        })),
        /*
         * ─── THE NEXT FIVE, NOT THE NEXT ONE ────────────────────────────
         *
         * "בברים בתור להראות את ה-5 הבאים במקום 1" — 09.11.2026.
         *
         * One upcoming row answered "what is next" and nothing else: a card
         * headed "תור פרסומים" that drew a queue of one is a list in name
         * only, and the owner had to open the history screen to see whether
         * anything stood behind it.
         *
         * FIVE COSTS NO QUERY. `upcoming` is already a capped read of
         * UPCOMING_LIMIT (40) rows, soonest first, made for the timeline — so
         * this takes five of rows this screen has in hand.
         *
         * And the row's own wording already knew: "בתור הבא" is worn only by
         * the first waiting row (see firstNext in LiveFlow), the ones behind
         * it say "בתור". That rule was written when only one could ever show.
         */
        ...data.upcoming.slice(0, UPCOMING_SHOWN).map((r) => ({
          id: r.id,
          name: r.target?.name ?? 'קבוצה',
          image: r.target?.image_url ?? null,
          state: 'next' as const,
          /*
           * THE CLOCK CAME WITH THEM — 09.11.2026.
           *
           * "הפרסומים הקרובים" was deleted as a duplicate of this card, and it
           * was the only place on the dashboard that said WHEN the next
           * publications go out: a queued row here wore "בתור הבא" / "בתור"
           * and no time at all. Deleting the duplicate would then have cost
           * the answer rather than the repetition.
           *
           * ─── 12.11.2026 · AND IT IS THE FORECAST, NOT THE STAMP ───────
           *
           * This printed `scheduled_at`, on the reasoning that a held row
           * goes out later than its stamp and never earlier. True — and it
           * made this row say 14:29 at 17:15 while the publication it names
           * was four minutes away. See the note above queueForecast.
           *
           * The stamp is still the fallback, for a row the projection
           * declines to forecast at all (one waiting for a person, one whose
           * campaign window cannot be read): printing the column it was
           * stamped with is better than printing nothing.
           */
          at: forecastText(queueForecast.get(r.id) ?? r.scheduled_at),
        })),
      ]
    : [];

  /*
   * What the intervention is, and the one place to go and fix it. Stalled
   * wins: a dead worker blocks the rows waiting on a person too, so telling
   * the owner to go and confirm something would send them to a screen where
   * nothing can happen.
   *
   * Every string here is one the screen already said, in an alert bar that
   * used to stack above the fold — the bar is gone and its sentence moved
   * into the state it describes.
   */
  const intervention =
    systemState !== 'needs_intervention' || !data
      ? null
      : stalledSince
        ? {
            title: 'הפרסום עומד — המחשב לא מחובר',
            body: `הפרסום הבא היה אמור לצאת ב-${stampText(stalledSince)} ואף אחד לא לקח אותו. פרסום לקבוצות יוצא רק כשהתוכנה פועלת על המחשב שלכם.`,
            actionLabel: 'מה לעשות',
            href: '/social#pc',
          }
        : !data.workerOnline && summary.queued > 0
          ? {
              title: 'התוכנה במחשב לא פועלת',
              /*
               * TODAY'S COUNT, by the same iron rule — this sentence used
               * `summary.queued` and so announced a whole week's queue as
               * though it were tonight's problem.
               *
               * AND IT STILL FIRES WHEN TODAY IS EMPTY. The alert is about a
               * PC that is off while work is queued; at 23:00 with nothing
               * left today and five hundred rows for tomorrow, a number would
               * read "0 ממתינים" and look like a bug. The gate stays on the
               * whole queue; only the SENTENCE is scoped, and when today has
               * nothing it says what is true instead of printing a zero.
               */
              body: `${
                data.waitingToday > 0
                  ? counted(data.waitingToday, 'פרסום אחד ממתין בתור להיום', 'פרסומים ממתינים בתור להיום', 'שני פרסומים ממתינים בתור להיום')
                  : 'הפרסומים הקרובים ממתינים בתור'
              } ואף אחד מהם לא יֵצא: הפרסום לקבוצות נעשה מהדפדפן שעל המחשב שלכם. פתחו את התיקייה ולחצו פעמיים על start-worker.cmd, והשאירו את החלון פתוח.`,
              actionLabel: 'מה לעשות',
              href: '/social#pc',
            }
          : data.workerNeedsAuth
          ? {
              title: 'פייסבוק מבקשת אימות במחשב',
              body: 'התוכנה במחשב פועלת, אבל חלון הדפדפן שלה מחכה שתתחברו לפייסבוק. עד אז פרסום לקבוצות לא יצא.',
              actionLabel: 'מה לעשות',
              href: '/social#pc',
            }
          : /*
             * AND THERE IS NO FOURTH BRANCH ANY MORE.
             *
             * Two used to live here — "N פרסומים ממתינים לכם" and "N פרסומים
             * תקועים" — and neither stops the queue. They raised an amber
             * system state, an amber dot on every screen's identity bar and a
             * bar across the dashboard, for work that was waiting patiently.
             * See the ladder above for what replaced them and for what did
             * NOT move: both sets of rows keep their tile, their count and
             * their link.
             *
             * `null` rather than a quieter sentence: the three above are the
             * ones where the screen has something urgent to say, and a fourth
             * written in grey would only teach the eye to skip the bar.
             */
            null;


  return (
    <SocialShell
      title="לוח בקרה"
      /* PULL DOWN TO RELOAD. The same loader the timer and every action on
         this screen already call, so a pulled refresh and an automatic one
         cannot disagree about what "current" means. */
      onRefresh={load}
      /*
       * THE BLUE CIRCLE WHILE SOMETHING IS BEING WRITTEN.
       *
       * "במסך קופא (ממתין) … אני רוצה שיהיה עיגול כחול של טעינה שאנשים יבינו
       *  שזה לא באג אלא טעינה." Every action on this screen sets one of these
       * two: `busy` is the one-at-a-time actions (pause, reset, run now, the
       * queue), `scheduleBusy` is a campaign's own row being re-timed, which
       * is the slow one — it re-times every waiting publication of the round.
       */
      working={Boolean(busy) || Object.values(scheduleBusy).some(Boolean)}
      /*
       * No lede, no headerAction, no title block on THIS screen.
       *
       * Measured at 375x812: the header plus "לוח בקרה / סקירת הפעילות שלך
       * היום" plus a "+ פוסט חדש" put the first content pixel at y=154 of a
       * 751px usable viewport, and the answers to "is it running / when is the
       * next one / to which group" began at y=644 — below the fold. The
       * heading survives as sr-only and the button moved into the system card,
       * where it is the one filled blue control on the screen.
       */
      hideTitle
      /* One reading of the pause flag, shared by the header button and the
         system card's dot, instead of two polls 10 seconds out of step. */
      paused={data?.control.paused ?? null}
      /* The bar greets the owner by name; this screen has already read the
         worker row for its system card, so it hands the same object over
         rather than making the bar fetch it again. */
      account={data?.fbAccount ?? null}
      /* The state is decided here, once, and rendered by whoever shows it —
         the bar at the top of every screen, now, instead of a card 300px
         below the bar saying the same words. */
      systemState={data ? systemState : undefined}
      onControlChanged={load}
    >
      {/* A failed read leaves the screen with nothing on it, so it has to
          carry its own way out. friendlyMessage() has already turned the
          exception into one Hebrew sentence (house rule 3); this adds the
          thing the owner can actually do about it. */}
      {error && <ErrorState message={error} onRetry={() => { setError(null); load(); }} />}
      {!data && !error && (
        /* The silhouette of what is about to land, not a spinner over a
           different shape: the first block is a full-width card now, and a
           skeleton of four tiles alone made the page jump when the data came. */
        <div className="space-y-3">
          <Skeleton className="h-[248px] rounded-card" />
          {/* ONE panel, 86px — the shape that is about to land. Four skeleton
              boxes here made the page jump when the data came and the strip
              replaced them. Measured by stat-strip.test.ts at 390px. */}
          <Skeleton className="h-[86px] rounded-card" />
          <Skeleton className="h-[168px] rounded-card" />
        </div>
      )}
      {data && (
        /* One wrapper, deliberately. globals.css gives each DIRECT child of
           <main> a 340ms crm-child-in with staggered delays; promoting these
           blocks to direct children would opt every one of them into an
           entrance outside this product's 150-250ms band. */
        <div className="space-y-3">
          {/*
            The only alert bar left.
            `paused`, `stalled` and `needsHuman` all moved into the system
            card, because they ARE the system state — said twice, 300px apart,
            in two vocabularies. One needsHuman bar measured 104px and could
            stack with the other three. This one stays a bar because it is not
            the owner's system state: it is a Meta-side, time-boxed fact that
            clears itself.
          */}
          {data.control.rateLimitedUntil && new Date(data.control.rateLimitedUntil) > new Date() && (
            <AlertBar
              tone="warn"
              title="Meta ביקשה להאט"
              body={`הפרסום יתחדש אוטומטית ב-${stampText(data.control.rateLimitedUntil)}.`}
              /* The way out, where the owner is actually looking. It was only
                 ever on the settings screen — see endMetaHold(). */
              actionLabel="בטל את ההמתנה"
              onAction={() => void endMetaHold()}
              busy={busy === 'meta-hold'}
            />
          )}

          {/* 0 — only on a brand-new install, and only until the first
              publication exists: the three prerequisites, in order. It reads
              its own done/not-done from the same data the tiles below use. */}
          <SetupChecklist
            hasTargets={(data.activeTargets ?? 0) > 0}
            workerOnline={data.workerOnline}
            hasPublications={summary.total > 0}
          />

          {/*
            THE TWO THINGS THE OWNER OPENS THIS SCREEN TO DO.

            Writing a post was a small button inside the system panel, and
            pausing everything was a 13px control in the header — the two
            highest-intent actions on the product, both of them incidental.
            They are one row of two now, at the top, where a thumb lands.

            The pause here and the one in the header are the SAME switch and
            render the same value: this screen hands its `control.paused` to
            SocialShell (see `paused=` below), so the two cannot disagree the
            way two independent polls would.
          */}
          <div className="grid grid-cols-2 gap-2.5 [&>*]:min-w-0">
            <ButtonLink href="/social/posts/new" size="lg" variant={data.control.paused ? 'secondary' : 'primary'} className="flex-col !items-start gap-0 !py-2">
              <span className="flex items-center gap-1.5 text-[15px] font-extrabold leading-5">
                <PlusIcon aria-hidden className="h-4 w-4" />
                פוסט חדש
              </span>
              <span className="text-[11px] font-semibold leading-[15px] opacity-80">צור ותזמן פוסט לקבוצות</span>
            </ButtonLink>
            <Button
              size="lg"
              variant={data.control.paused ? 'primary' : 'secondary'}
              busy={busy === 'pause-all' || busy === 'resume'}
              className="flex-col !items-start gap-0 !py-2"
              onClick={() =>
                data.control.paused
                  ? act('resume', () => setPaused(false), 'הפרסום חודש.')
                  : act('pause-all', () => setPaused(true), 'הפרסום הושהה. התור נשמר.')
              }
            >
              <span className="flex items-center gap-1.5 text-[15px] font-extrabold leading-5">
                {data.control.paused ? <PlayIcon aria-hidden className="h-4 w-4" /> : <PauseIcon aria-hidden className="h-4 w-4" />}
                {data.control.paused ? 'הפעל פרסום' : 'השהה פרסום'}
              </span>
              <span className="text-[11px] font-semibold leading-[15px] opacity-80">
                {data.control.paused ? 'המשך את התור מהמקום שנעצר' : 'עצור זמנית את המערכת'}
              </span>
            </Button>
          </div>

          {/*
            1 — HOW MANY, AND IT COMES FIRST NOW.

            It used to sit under the system card, on the reasoning that
            "is it working" outranks "how much". That was right while the card
            was the only place a number lived. It stopped being right once the
            row started resetting at midnight: the owner opens this screen to
            see the day, and the day was one scroll down, under a card that on
            a quiet morning says nothing but "אין פרסום מתוזמן". Asked for
            directly — "את הריבועים של הפרסום תעלה אותם למעלה".

            Colour marks the status, not the tile. A tile whose value is 0 goes
            neutral — a red zero is noise, not a warning. */}
          <section>
            {/*
              ONE PANEL, FOUR COLUMNS — "לא ארבע כרטיסיות נפרדות".

              These were four separate cards with their own borders, shadows
              and a gap between them. The reference he drew is a single white
              panel with three hairlines in it, and at 390px that is the
              difference between four small boxes competing and one line of
              figures being read.

              NOTHING ABOUT THE NUMBERS CHANGED: same reads, same tones, same
              links, same confirmation behind "אפס הכל". What changed is the
              box they sit in, the icon moving to the top of each column, and
              the filler sub-lines going away — "מאז חצות" and "על הפוסטים
              שפורסמו" said nothing and cost a row of height each. The lines
              that carry a real figure stayed.
            */}
            <StatStrip
              items={[
                {
                  key: 'published',
                  icon: <SendIcon aria-hidden className="h-3.5 w-3.5" />,
                  /* Colour marks the status, not the column: a tile whose
                     value is 0 goes neutral — a red zero is noise. */
                  tone: data.today ? 'good' : 'neutral',
                  label: 'פורסמו היום',
                  value: data.today,
                  /* A SECOND FIGURE UNDER THE DAY, asked for by name. On a
                     morning before the first publication the figure above is 0
                     and the column reads as no progress at all; this is the
                     line that says otherwise. Which figure it carries is the
                     note below. The daily ceiling it used to name is a whole
                     sentence under the panel below, so it is not lost. */
                  /*
                   * ─── 14.12.2026 · "אין את המונה" ──────────────────────
                   *
                   * THE CUMULATIVE TOTAL LIVES HERE, on the line this tile
                   * already had, because it is the only place on the first
                   * screen that costs nothing to put it. A card of its own
                   * measured 188px at 360px — see the note at the card —
                   * and this screen is one he has already had shortened.
                   *
                   * It REPLACES the weekly line rather than joining it: the
                   * slot is two short lines at 360px and two figures in it
                   * would wrap past the tile. AND THE WEEKLY FIGURE IS THEN
                   * OFF THE SCREEN — an earlier draft of this note claimed it
                   * was "a filter away in היסטוריה", which is not true and
                   * was worth checking: weekPublished counts published_at
                   * from Sunday 00:00 Asia/Jerusalem, while the history
                   * screen's chips are rolling windows applied to
                   * scheduled_at, so nothing there reproduces it. It is the
                   * cost of this change, stated rather than dressed up, and
                   * it is reversible in one line if he wants the week back.
                   *
                   * The query behind it stays in the wave because it is still
                   * what this line draws until the first count lands and
                   * whenever one fails.
                   *
                   * The weekly line stays until the count has been read, so
                   * a slow read leaves the tile with a figure rather than a
                   * blank — and a failed one leaves it exactly as it was.
                   */
                  /*
                   * ─── 14.12.2026 · שתי הספירות בשורה אחת ───────────────────────
                   *
                   *   "מאשר הכל" — to restoring the weekly figure AND keeping the
                   *   lifetime counter where it can be seen.
                   *
                   * The counter replaced the weekly line here because a block
                   * of its own measured 188px at 360px against 22px of
                   * ceiling — so the owner lost "223 מתחילת השבוע" to get
                   * a counter he could see. He wanted both.
                   *
                   * Both fit, and that is measured rather than hoped: with
                   * this line the strip is 79/82/86/91/84/84px at
                   * 320/360/390/430/768/1280 — the SAME six numbers it
                   * measured carrying the counter alone, and the same 91px
                   * ceiling stat-strip.test.ts holds it to. The sub-line
                   * wraps inside the column it already had, so a second
                   * figure costs words, not pixels.
                   *
                   * SHORTER WORDS, because two figures share one 8px line at
                   * 320px: "השבוע" and "סה״כ" where one figure could afford
                   * "מתחילת השבוע". The single-figure forms keep the long
                   * wording: nothing is competing with them for the line.
                   *
                   * The weekly figure stays until the count has been read, so
                   * a slow read leaves the tile with a figure rather than a
                   * blank — and a failed one leaves it exactly as it was.
                   */
                  sub:
                    lifetime && lifetime.published > 0 && data.weekPublished
                      ? `${data.weekPublished} השבוע · ${lifetime.published.toLocaleString('he-IL')} סה״כ`
                      : lifetime && lifetime.published > 0
                        ? `${lifetime.published.toLocaleString('he-IL')} סה״כ`
                        : data.weekPublished
                          ? `${data.weekPublished} מתחילת השבוע`
                          : undefined,
                  /* &range=1, because this column alone is a TODAY count
                     (countPublishedSince(startOfZonedDay)); without it a tap
                     on "7" opened every publication ever made. */
                  href: '/social/history?status=published&range=1',
                },
                {
                  key: 'waiting',
                  icon: <UsersIcon aria-hidden className="h-3.5 w-3.5" />,
                  /* The colour follows the number it decorates: at 23:00 with
                     nothing left today and five hundred rows for tomorrow,
                     `summary.queued` lit this brand-coloured over a 0. */
                  tone: data.waitingToday ? 'brand' : 'neutral',
                  /*
                    TODAY, BY NAME — "ובכותרת לרשום ממינים בתור להיום".

                    data.waitingToday is countWaitingWithin() at the next LOCAL
                    midnight — already computed every poll for plannedToday, so
                    it costs no query — and the boundary is the calendar date in
                    Asia/Jerusalem rather than now+24h, which matters twice a
                    year when a day is 23 or 25 hours long.

                    The reference writes this column "ממתינים בתור". The word
                    he asked for stays: the number is today's and the list
                    behind it is not, so a label that dropped "להיום" would be
                    the tile-and-list disagreement he reported in the first
                    place.
                  */
                  label: 'ממתינים היום',
                  value: data.waitingToday,
                  /* What the number does not hold, named — unless the reset is
                     on screen, which takes this row (StatStrip). */
                  /*
                   * THE SUB-LINE NAMES WHICHEVER OF THE THREE IS TRUE, and
                   * the two that a person has to move come first. "תקועים"
                   * joined it with the orange bar's removal: they are the
                   * rows in a status no worker ever claims, and the bar was
                   * the only place they were ever named.
                   */
                  sub: data.needsHumanToday
                    ? `${data.needsHumanToday} דורשים אתכם`
                    : data.counts.paused
                      ? `${data.counts.paused} ${agree(data.counts.paused, 'תקוע', 'תקועים')}`
                      : summary.automaticWaiting > data.waitingToday
                        ? `ועוד ${summary.automaticWaiting - data.waitingToday} אחרי חצות`
                        : undefined,
                  /*
                   * THE TAP LANDS WHERE THE WORDS POINT, and it has to: the
                   * orange bar that used to be the only way into these rows
                   * is gone ("תמחק את ההתראות הכתומות האלה"), and a filter
                   * nothing links to is a filter nobody reaches — the
                   * 'ידניים' bucket is hidden from the history screen's own
                   * bar by design. So when this column's sub-line says "N
                   * דורשים אתכם", the column opens exactly those rows.
                   *
                   * Only then. With nothing waiting on a person the line is
                   * about tomorrow's queue and the column opens the queue,
                   * which is what it has always done.
                   */
                  href: data.needsHumanToday
                    ? '/social/history?status=needs_attention&range=1'
                    : data.counts.paused
                      ? '/social/history?status=paused'
                      : '/social/history?status=scheduled',
                  /*
                   * ─── 12.12.2026 · השבב הוא של היום, כמו המספר שלידו ──
                   *
                   *   "למה למחוק 304 שיש רק 97 בתור?"
                   *   "שאפס הכל יהיה רק ליום פרסום הנוכחי."
                   *
                   * It used to be the whole queue, for every future day, under
                   * a chip that sits on a tile saying היום — and the only place
                   * that said so was a `title` attribute, which a phone never
                   * shows. The scope now matches the number beside it, and the
                   * full clear stayed on the panic button at the foot of the
                   * screen, where its own dialog spells out that it reaches
                   * the days ahead.
                   */
                  action: data.waitingToday
                    ? {
                        label: 'אפס את היום',
                        title: `אפס את הפרסומים שממתינים להיום (${data.waitingToday})`,
                        busy: busy === 'discard',
                        onClick: () => void discardQueue(false, true),
                      }
                    : undefined,
                },
                {
                  key: 'failed',
                  icon: <AlertTriangleIcon aria-hidden className="h-3.5 w-3.5" />,
                  tone: data.failedToday ? 'bad' : 'neutral',
                  /* TODAY, like the column at the other end. summary.failed is
                     an ALL-TIME count, and printing it here put "38 נכשלו"
                     beside "0 פורסמו היום" — one number about this morning,
                     one about every day since the product existed, same row,
                     same size. The old failures are not hidden: the column
                     links into the history, which holds every one of them. */
                  label: 'נכשלו היום',
                  value: data.failedToday,
                  /* The reference's own chip, in his words. */
                  chipLabel: data.failedToday ? 'טיפול נדרש' : undefined,
                  sub: data.skippedToday ? `ועוד ${data.skippedToday} ${agree(data.skippedToday, 'דולג', 'דולגו')}` : undefined,
                  href: '/social/history?status=failed&range=1',
                },
                {
                  key: 'comments',
                  icon: <MessageIcon aria-hidden className="h-3.5 w-3.5" />,
                  /* "תגובות היום — כחול כהה": the ink navy, at every value.
                     This is the one metric the reference does not colour by
                     status, and it is right — a comment that went out is not
                     an achievement to light up, it is the other half of the
                     work this product does. */
                  tone: 'neutral',
                  label: 'תגובות היום',
                  value: data.commentsToday.done,
                  sub: data.commentTotals.pending ? `${data.commentTotals.pending} ממתינות` : data.weekComments ? `${data.weekComments} מתחילת השבוע` : undefined,
                  href: '/social/history?status=published&range=1',
                },
              ]}
            />
          </section>

          {/* 2 — IS IT WORKING, when is the next one and to which group.
              Unconditional: it used to be the else-branch of a ternary, so on
              a morning with an empty queue the screen carried no system state
              at all. */}
          <LiveQueueHero
            systemState={systemState}
            publishedToday={data.today}
            dailyTarget={data.limits.maxPerDay}
            plannedToday={data.plannedToday}
            pendingCancellable={pending}
            nextAt={data.upcoming[0]?.scheduled_at ?? null}
            nextRoundAt={nextRound.at}
            nextRoundOpenNow={nextRound.openNow}
            nextTargetName={data.upcoming[0]?.target?.name ?? null}
            nextTarget={data.upcoming[0]?.target ?? null}
            inFlight={summary.inFlight}
            inFlightRows={data.inFlightRows}
            flowRows={flowRows}
            /*
             * ─── WHAT EACH END OF THE WINDOW IS SHOWING ──────────────────
             *
             * NEITHER LINE IS A REMAINDER, and that is deliberate. The three
             * "today" figures on this screen are keyed on two different
             * columns — countPublishedSince filters on `published_at`, while
             * countFailuresSince and listTimelineDone both filter on
             * `updated_at` — so "how many more finished today than this list
             * holds" is a subtraction across sets that do not line up, and the
             * answer would be a number nobody could reproduce. (A row
             * published last night whose comment was retried this morning is
             * in `doneToday` and not in `today`.)
             *
             * So each line says what is DRAWN, from the length of the array it
             * is drawn from, and only when that array really was cut. "הצג
             * הכול" in the heading opens the rest — and the exact counts live
             * on the tiles below, each beside words that match its own scope.
             */
            flowWindow={(() => {
              const cutBack = data.doneToday.length > HISTORY_SHOWN;
              const cutOn = data.upcoming.length > UPCOMING_SHOWN;
              if (!cutBack && !cutOn) return null;
              if (cutBack && cutOn) return `מוצגים ${HISTORY_SHOWN} האחרונים שהסתיימו היום ו-${UPCOMING_SHOWN} הקרובים בתור`;
              return cutBack
                ? `מוצגים ${HISTORY_SHOWN} הפרסומים האחרונים שהסתיימו היום`
                : `מוצגים ${UPCOMING_SHOWN} הפרסומים הקרובים בתור`;
            })()}
            workerOnline={data.workerOnline}
            publishingBlocked={publishingBlocked}
            fbAccount={data.fbAccount}
            profiles={data.profiles}
            onSwitchProfile={switchProfile}
            intervention={intervention}
            onRunNow={runNow}
            /* The same destination the big "+ פוסט חדש" above the banner
               goes to. The banner's copy is a shortcut on the one face that
               has nothing else to offer, not a second way in. */
            onNewPost={() => router.push('/social/posts/new')}
            onTune={() => setTuner({ campaignId: data.upcoming[0]?.campaign_id ?? undefined })}
            updatedAt={updatedAt}
            refreshing={refreshing}
            onRefresh={async () => {
              if (refreshing) return;
              setRefreshing(true);
              setError(null);
              try {
                await load();
              } finally {
                setRefreshing(false);
              }
            }}
            onResume={() => act('resume', () => setPaused(false), 'הפרסום חודש.')}
            busy={busy === 'run'}
            resumeBusy={busy === 'resume'}
          />


          {/* 3 — what the current rounds are doing, one per swipe. No countdown
              on these cards: their next instant comes from a different row than
              the system card's, and two clocks 200px apart showing two times is
              the contradiction this module exists to prevent. */}
          {runs.length > 0 && (
            <CardSwiper
              label="הסבבים שלכם"
              itemLabel={(position, total) => `סבב ${position} מתוך ${total}`}
              /* The campaign ids, so a card keeps its identity when a poll
                 re-sorts the strip — see CardSwiper's own `keys`. Without
                 them the card under the thumb could quietly become a
                 different round between two reads. */
              keys={runs.map((r) => r.campaign.id)}
            >
              {runs.map((run) => (
                <LiveCampaignHero
                  key={run.campaign.id}
                  campaign={run.campaign}
                  state={run.state}
                  /* The freeze, straight off the setting the worker writes.
                     The card draws it as a live countdown under the next
                     instant — the line it would otherwise contradict. */
                  frozenUntil={data.control.rateLimitedUntil}
                  /* Keyed by id, so pausing one run does not grey out the two
                     beside it in the strip. */
                  busy={campBusy(run.campaign.id)}
                  onPause={() => act(`camp-pause:${run.campaign.id}`, () => pauseCampaign(run.campaign.id, true), 'הסבב הושהה.')}
                  onResume={() => act(`camp-resume:${run.campaign.id}`, () => pauseCampaign(run.campaign.id, false), 'הסבב ממשיך.')}
                  onReset={() => resetRun(run.campaign.id, run.campaign.name, run.state, readRepeat(run.campaign).enabled)}
                  onTune={() => setTuner({ campaignId: run.campaign.id })}
                  /* "Now" on that card is a claim about a machine, so it is made
                     from a machine fact rather than from the clock. */
                  workerOnline={data.workerOnline}
                  /* ...and it must also know when EVERYTHING is held. Without this
                     the card read "רץ" with a live dot directly under a header
                     saying "המשך הכול". */
                  globalPaused={data.control.paused}
                  targetCount={targetCountOf(run.state)}
                  startedAt={run.state.startedAt}
                  /* The post this run publishes. One read filled every card's
                     cover; the queue row's post is the fallback, and it costs
                     nothing because listQueue already selected it. */
                  media={covers[run.campaign.id] ?? data.upcoming.find((r) => r.campaign_id === run.campaign.id)?.post?.media ?? null}
                  /* "תזמון פרסום" and "הפרסום הבא יתחיל ב:", inside this card —
                     the owner's reference image for THIS screen. The values are
                     the campaign's own row; the write is the block above. */
                  schedule={scheduleOf(run.campaign)}
                  onScheduleChange={(next) => changeSchedule(run.campaign, next)}
                  /* WHICH MODE IS ON — printed by the card, chosen in
                     הגדרות ← מהירות פרסום. The mode is the ACCOUNT's, so it
                     never travelled through onScheduleChange either. */
                  pace={data.limits.pace}
                  /*
                    "תגובה מהירה אחרי פוסט" — the card that replaced the three
                    mode tiles here. Straight off the round's own columns.

                    The delay falls back to the column's own default (one hour
                    since v45), through the same clamp the write and the arm
                    use — so a round written before v45 draws a legal value
                    rather than a blank picker.
                  */
                  quickComment={{
                    auto: run.campaign.comment_auto === true,
                    text: run.campaign.comment_text ?? '',
                    delaySeconds: clampCommentDelay(run.campaign.comment_delay_seconds),
                  }}
                  onQuickCommentChange={(next) => saveAutoComment(run.campaign, next)}
                  spacing={{
                    minGapMinutes: data.limits.minGapMinutes,
                    groupMinGapMinutes: data.browser.groupMinGapMinutes,
                    /* The seconds beside the minutes, so a floor the panel
                       above just lowered to 30s is the floor this card counts
                       down to. Without them the card rounds up to a minute and
                       promises later than the engine publishes. */
                    minGapSeconds: data.limits.minGapSeconds,
                    groupMinGapSeconds: data.browser.groupMinGapSeconds,
                    lastPublishedAt: data.lastPublished,
                  }}
                  repeat={readRepeat(run.campaign, repeatFloorFrom(data.limits))}
                  onRepeatChange={(next) => void changeRepeat(run.campaign, next)}
                  /* The account's repeat floor, so the rounds card judges
                     against the number in Settings — "תוסיף אופציה בהגדרות
                     לשחק עם זה" — rather than the old hard-coded twelve. */
                  floorHours={repeatFloorFrom(data.limits)}
                  scheduleBusy={Boolean(scheduleBusy[run.campaign.id])}
                />
              ))}
            </CardSwiper>
          )}

          {/*
            AND WHAT THE CAP LEFT OUT, IN WORDS AND WITH A WAY TO REACH IT.
            A strip that quietly draws ten of fourteen is the same fault as the
            filter that quietly drew one of three — just at a number nobody
            would have tested. The line only exists when there is something to
            say.
          */}
          {runsHidden > 0 && (
            <p className="text-center text-xs text-mist-500">
              ועוד {counted(runsHidden, 'סבב אחד', 'סבבים', 'שני סבבים')} —{' '}
              <Link href="/social/campaigns" className="font-bold text-brand-400 underline">
                לכל הסבבים
              </Link>
            </p>
          )}

          {/*
            ─── 14.12.2026 · הפירוט של המונה ───────────────────────────────

            THE FIGURE ITSELF IS UP IN THE STRIP, under "פורסמו היום", because
            that is where he looked for it and did not find it. What is left
            here is the rest of the answer — how many failed, what share
            succeeded, when the first one went out, and how much of the total
            was recovered from rows that no longer exist. That belongs below
            the runs: it is the one block on this screen that reads the same
            whether the worker is online or dead.

            IT IS NOT A SECOND COPY OF THE NUMBER'S PLACE. Measured at 360px,
            a block of its own above the queue cost 188px — the dashboard
            would have ended up TALLER than it was before the compaction, on
            the same screen he had the activity feed deleted from to shorten.
          */}
          <LifetimeCard stats={lifetime} error={lifetimeFailed} />

          {/*
            ─── 13.12.2026 · "פעילות אחרונה למחוק מהמסך הראשי" ─────────────

            THE CARD THAT WAS HERE IS GONE, AND THE LOG IT DREW IS NOT.

              "את ההיסטוריה של הפרסומים ואת הפעילות האחרונה אני רוצה להעביר
               לסרגל התחתון תחת השם ״היסטוריה״. פעילות אחרונה למחוק מהמסך
               הראשי"

            One sentence with two halves, and they only make sense together:
            the five-row feed is deleted from this screen BECAUSE the whole
            log now has a tab of its own at the bottom of every screen —
            /social/history, second view. The bell still opens it too. So
            nothing became unreachable; one tap replaced a card that could
            only ever show five of thousands of lines.

            AND THE READ WENT WITH IT. `listActivity(30)` ran inside this
            screen's Promise.all every thirty seconds, on a metered Israeli
            mobile plan, against a database in Tokyo — thirty of the busiest
            table in the product, to render five rows. Deleting the card and
            leaving the read is the fault this file has a dozen notes about
            ("one whole count query a minute, for a number no screen showed"),
            so `log` is off DashboardData, out of the wave, and the activity
            detail sheet that only this feed could open went with it.
          */}

          {/*
            THE THREE SHORTCUT TILES USED TO SIT HERE, AND THEY WERE THE SAME
            THREE DESTINATIONS AS THE BAR AT THE BOTTOM OF THE SCREEN.

            קבוצות and ספרייה are two of the four tabs a thumb already rests on;
            הגדרות is one tap further, under "עוד". So the row cost a scroll and
            a block of vertical space to offer nothing that was not already
            within reach — "יש את זה כבר למטה, למה צריך את זה פעמיים", which is
            the whole argument.

            Deleted rather than moved: a second door to the same room is not a
            feature of a small screen. */}

          {/*
            ─── "הפרסומים הקרובים" WAS DELETED, NOT HIDDEN — 09.11.2026 ─────

              "תמחק את המלבן של הפרסומים הקרובים, יש לי כבר למעלה מלבן עם
               שורות של תור פרסומים"

            A card listing the next publications under a card listing the next
            publications is the same answer twice, and the one further down the
            scroll is the one nobody reaches. "תור פרסומים" above — one finished
            row, the one a worker is holding, and the next five — is now the
            only place this screen answers "what is going out next", and the
            clock those rows used to need came with them: see the `at` on the
            upcoming rows in flowRows and anxf-row-at in LiveFlow.

            Everything the card carried alone went with it rather than being
            left for the next reader to wonder about: the Timeline import, the
            projection (projectQueue / spacingFrom / projectedAll / soon /
            projectedSoon), the 24-hour window (UPCOMING_WINDOW_HOURS /
            soonCutoff) and the extra countWaitingWithin() head count that fed
            its subtitle — one query fewer on every poll.

            WHAT ALSO WENT, said out loud because it is a real loss: this card's
            second mode, "מה קרה היום", drew the whole day's finished rows when
            the queue was empty. The day is still on the screen — "פעילות
            אחרונה" above it, and /social/history for the rest — but it is no
            longer a list on this card.
          */}

          {data.manual.length > 0 && (
            <Card
              /* counts.manual_pending, not data.manual.length: that array is
                 read with limit 20, so 34 waiting rows titled the card "(20)".
                 The exact count was already in hand. */
              title={`ממתינים לפרסום ידני (${data.counts.manual_pending})`}
              subtitle="יעדים שאין להם פרסום אוטומטי — הכול מוכן, נשאר להדביק"
              action={
                <Link href={`/social/manual/${data.manual[0].id}`} className="inline-flex min-h-11 min-w-11 items-center justify-center px-3 text-sm font-bold text-warning-400">
                  התחל ←
                </Link>
              }
            >
              <ul className="divide-y divide-ink-700">
                {data.manual.slice(0, 4).map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <p dir="auto" data-no-translate className="truncate font-bold text-mist-100">{item.target?.name}</p>
                      <p dir="auto" className="truncate text-xs text-mist-500">
                        {item.post?.title ? <span data-no-translate>{item.post.title}</span> : 'פוסט'}
                      </p>
                    </div>
                    <Link href={`/social/manual/${item.id}`} className="inline-flex min-h-11 shrink-0 items-center rounded-xl bg-warning-400 px-3.5 text-sm font-bold text-ink-950">
                      פתח
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {/*
            LiveBoard is gone from this screen.

            Measured at 390px it was 1648px — 34% of a 4830px page — and 40 of
            the screen's 71 controls: a row-by-row console with per-row
            overflow menus, its own 4-second poller, and the same next-up rows
            the timeline directly above already listed. It is /social/history
            rendered inside the dashboard. The dashboard's job is to say THAT
            six publications are queued and WHEN the next one is; deciding
            row by row is the reports screen's. The component still exists and
            is still used by the post editor.
          */}

          {/*
            "תגובות לפרסומים" was here and the owner asked for it gone: its
            three rollups and two drawers said the same things the comment rail
            below now says in order, with the bar across the top carrying the
            counts. Two cards about one subject, one under the other.

            WHAT WENT WITH IT, said plainly rather than discovered later: the
            per-row "נסה שוב" and the worker's screenshot of a failed comment.
            Retrying a whole round's failures is still on the campaign screen
            (retryFailedComments), which is where a decision about a round
            belongs; a single row's retry has no home now.
          */}

          {/*
            THE LAST FEW RUNS, with the comment control attached to each.
            Adding a comment is the owner's commonest follow-up and it lived
            two screens away; the card draws from `campaigns` and `states`,
            which this screen had already loaded, and opens the app's existing
            comment sheet rather than a second way of doing the same thing.
          */}
          <QuickCommentsCard campaigns={data.campaigns} states={data.states} onComment={setCommentFor} />

          {/*
            THE SAME COMMENTS, TOLD AS A SEQUENCE. The card above counts them
            and folds the exceptions away, which is right for triage and wrong
            for "when did this happen and what is coming next". Both are drawn
            from reads this screen already makes — no new query — and `totals`
            is passed so the footer counts the database rather than the window.
          */}
          <CommentTimeline
            /* "תוסיף לי כפתור איפוס" — beside the count it zeroes. The card
               counts and draws; the write and the confirmation are here. */
            onClearQueue={() => void clearComments()}
            clearing={busy === 'clear-comments'}
            rows={data.comments}
            waiting={data.commentsWaiting}
            done={data.commentsDone}
            attention={data.commentsAttention}
            totals={data.commentTotals}
            today={data.commentsToday}
            upcoming={data.upcoming}
            arming={data.commentsArming}
            autoSince={data.commentsAutoSince}
            campaigns={data.campaigns}
          />

          {/* The panic button — it pauses everything and cancels the whole
              queue. It is now rendered only when there is something to cancel:
              on a fresh install it sat at the foot of a 2620px scroll offering
              to delete publications that did not exist. */}
          {pending > 0 && (
            <div className="flex justify-center pb-2">
              <Button variant="ghost" busy={busy === 'stop'} onClick={() => discardQueue(true)} className="text-error-400">
                עצור ומחק את כל הפרסומים
              </Button>
            </div>
          )}
        </div>
      )}
      {/* Scope comes from the doorway, never re-derived here: the panel that
          was tapped is the queue the owner meant. */}

      {/*
        THE SAME SHEET THE CAMPAIGNS SCREEN OPENS — not a copy of it. Keyed by
        round so the fields are re-seeded when a different card is tapped;
        without the key React keeps the first round's wording in the inputs and
        the owner comments on run B with run A's text.
      */}
      <CampaignCommentSheet
        key={commentFor?.id ?? 'none'}
        open={commentFor !== null}
        onClose={() => setCommentFor(null)}
        /* The same failures, in the same place, whichever screen opened the
           sheet — this one is behind a tap, which is the whole difference
           from printing them on the dashboard. See RoundCommentFailures. */
        campaignId={commentFor?.id ?? null}
        /*
         * THE NUMBER THE WRITE WILL ACTUALLY TOUCH, read off the run itself.
         *
         * It was `everPublished` — the round's LIFETIME publications — and
         * that was honest about a write that really did touch all of them:
         * "לא נותן להוסיף תגובה לא רק לפוסט שבחרתי אלא ל-224 פרסומים". Both
         * halves are now the last run alone, out of one read, so the number
         * and the write cannot drift apart again. See useLastRunScope.
         */
        publishedCount={commentScope === undefined ? null : (commentScope?.count ?? 0)}
        atLeast={!!commentScope?.truncated}
        failed={commentFailed}
        runLabel={runLabelOf(commentScope)}
        initialText={commentFor?.comment_text ?? ''}
        initialMedia={commentFor?.comment_media ?? []}
        initialGapSeconds={commentFor?.comment_gap_seconds ?? 30}
        busy={busy === 'comment'}
        onSubmit={(text, media, gapSeconds) => {
          const round = commentFor;
          if (!round) return;
          void act(
            'comment',
            async () => {
              if (!commentScope) return;
              await queueCampaignComment(commentScope, text, media, gapSeconds);
              setCommentFor(null);
            },
            'נשלח. התגובות יתווספו אחת-אחת, במרווח שבחרתם.',
          );
        }}
      />

      <QueueTunerSheet
        open={tuner !== null}
        onClose={() => setTuner(null)}
        campaignId={tuner?.campaignId}
        onChanged={load}
      />
      {confirm.dialog}
    </SocialShell>
  );
}
