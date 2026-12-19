'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keep, t } from '@/lib/social/i18n';
import { CampaignCard, campaignOrdinals } from '@/components/social/CampaignCard';
import { CampaignTile } from '@/components/social/CampaignTile';
import { CampaignTabs } from '@/components/social/CampaignTabs';
import { CampaignHoursSheet } from '@/components/social/CampaignHoursSheet';
import { QueueTunerSheet } from '@/components/social/QueueTunerSheet';
import { CampaignCommentSheet, runLabelOf, useLastRunScope } from '@/components/social/CampaignCommentSheet';
import { CampaignPostsSheet } from '@/components/social/CampaignPostsSheet';
import { coverOf } from '@/components/social/PostCover';
import { SocialShell } from '@/components/social/SocialShell';
import {
  Button,
  Card,
  ButtonLink,
  EmptyState,
  ErrorState,
  SegmentedControl,
  SkeletonList,
  useConfirm,
  useToast,
} from '@/components/social/ui';
import {
  campaignStates,
  deleteCampaign,
  duplicateCampaign,
  getControl,
  listCampaigns,
  listCampaignPostDays,
  listCampaignPosts,
  setCampaignPostDay,
  countPublishedSince,
  type CampaignPostDay,
  type CampaignPostSummary,
  type LibraryCover,
  listWorkers,
  pauseCampaign,
  queueCampaignComment,
  reopenCampaign,
  getBrowserSettings,
  getLimits,
  lastPublishedAt,
  saveCampaign,
  rescheduleCampaignQueue,
  setCampaignRepeat,
  repeatRefusedText,
  duplicatePost,
  listLibraryCovers,
  setCampaignPostLive,
  syncWeeklyHours,
  stopCampaign,
} from '@/lib/social/client';
import { campaignFinished, campaignState, cancellableRows, type CampaignState } from '@/lib/social/campaign';
import { SNAPSHOT, readSnapshot, writeSnapshot } from '@/lib/social/snapshot';
import { MIN_REPEAT_HOURS, readRepeat, postOfDay, readSchedule, repeatColumns, repeatFloorFrom, scheduleColumns, type CampaignRepeat, type CampaignSchedule, readRounds, roundsColumn, roundsSavedMessage, type CampaignRound,} from '@/lib/social/campaign-schedule';
import { accountGapLabel } from '@/lib/social/rules';
import { counted, loadOrStall, startOfZonedDay } from '@/lib/social/time';
import { scheduleReadout, type AccountSpacing } from '@/lib/social/schedule-readout';
import type { Campaign, ControlSettings, PaceId } from '@/lib/social/types';
import { friendlyMessage } from '@/lib/social/errors';
import {
  ClipboardListIcon,
  CopyIcon,
  MegaphoneIcon,
  MessageIcon,
  PlayIcon,
  PlusIcon,
  RepeatIcon,
  SearchIcon,
  TrashIcon,
} from '@/components/icons';

/*
 * FOUR BUCKETS, AND THE REFERENCE DRAWS THREE.
 *
 * "הכל | פעילים | מושהים" is what the brief asks for, and 'הסתיימו' is what
 * the screen already had. Dropping it to reach three chips would delete a
 * filter the owner uses — he has twenty-five finished campaigns and §9 of the
 * same brief says "אין למחוק פונקציות קיימות". So the three he asked for are
 * there, in his order, and the fourth stays beside them. Listed as a
 * deviation rather than quietly resolved either way.
 */
type Filter = 'live' | 'all' | 'done' | 'paused';

/**
 * The campaign list: one card per campaign showing how far it has got and
 * what happens next, with the editor in a sheet rather than a permanent
 * column — on a phone the form used to take the whole first screen before
 * any campaign was visible.
 *
 * "Live" is the default filter, because a finished campaign is history and
 * belongs one tap away.
 */
/** Everything this screen draws, in one object, so it can be kept whole. */
interface CampaignsSnapshot {
  campaigns: Campaign[];
  posts: CampaignPostSummary[];
  states: Record<string, CampaignState>;
  control: ControlSettings | null;
  workerOnline: boolean | undefined;
}

export default function CampaignsPage() {
  /*
   * SEEDED FROM THE LAST TIME THIS SCREEN WAS OPEN, so coming back to it
   * paints immediately instead of shimmering through five reads it already
   * made a minute ago. See src/lib/social/snapshot.ts: nothing here is read
   * INSTEAD of the database — load() runs below exactly as it did, on mount,
   * and replaces all of this the moment it lands.
   *
   * In the initialiser and nowhere else: the snapshot is module state, and
   * reading it during a later render would let two renders of this component
   * disagree about what is on screen.
   */
  const seed = useState(() => readSnapshot<CampaignsSnapshot>(SNAPSHOT.campaigns))[0];
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(seed?.campaigns ?? null);
  const [posts, setPosts] = useState<CampaignPostSummary[]>(seed?.posts ?? []);
  const [states, setStates] = useState<Record<string, CampaignState>>(seed?.states ?? {});
  /*
   * The two machine facts every run badge on this screen depends on, and this
   * page read neither. Without the control row the cards showed a green
   * pulsing "רץ" while the PublishingToggle in the header of the same viewport
   * was amber "מושהה"; without the heartbeat a run whose laptop had been
   * asleep since yesterday pulsed as if it were publishing right now.
   * runBadge() in campaign.ts decides what they mean — the cards only render it.
   */
  const [control, setControl] = useState<ControlSettings | null>(seed?.control ?? null);
  const [spacing, setSpacing] = useState<AccountSpacing | undefined>(undefined);
  /*
   * ─── THE ACCOUNT'S REPEAT FLOOR, WHICH THIS SCREEN DID NOT KNOW ──────────
   *
   * "שיניתי לפחות מ-12 שעות ועדין לא נותן לפרסם."
   *
   * Every floor-sensitive call here ran on the hard-coded twelve: the cards
   * judged his rounds against twelve, readRepeat() raised a stored two back to
   * twelve before drawing it, and setCampaignRepeat() wrote twelve over it. So
   * the number he set in Settings was honoured by the dashboard and silently
   * undone by the list one tap away — the same value, two screens, two
   * answers. getLimits() was ALREADY in this screen's load(); only its repeat
   * floor was being thrown away.
   *
   * MIN_REPEAT_HOURS until the first load answers, which is the protective
   * direction: a screen that does not yet know the account's number must not
   * act as though the protection were lower than it is.
   */
  const [floorHours, setFloorHours] = useState<number>(MIN_REPEAT_HOURS);
  /*
   * מצב פרסום חכם — which mode the ACCOUNT is on, and the rest it is serving.
   *
   * Both read from the account's settings on the same load() this screen
   * already makes, so the cards here and the dashboard's card cannot show
   * different modes. Undefined until the first load answers, which draws the
   * honest "no mode picked yet" state rather than guessing at one.
   */
  const [pace, setPace] = useState<PaceId | undefined>(undefined);
  const [workerOnline, setWorkerOnline] = useState<boolean | undefined>(seed?.workerOnline);
  /*
   * WHICH ROUND THE COMMENT SHEET IS ABOUT — and null when it is closed, so
   * one sheet serves every card instead of one mounted per row.
   */
  const [commentFor, setCommentFor] = useState<Campaign | null>(null);
  /* The run the sheet is about, read when it opens — the same hook the
     dashboard and the round's own screen use. See useLastRunScope. */
  const { scope: commentScope, failed: commentFailed } = useLastRunScope(commentFor?.id ?? null);
  /*
   * WHICH ROUND THE QUEUE TUNER IS ABOUT — null when it is closed, so one
   * sheet serves every card, exactly as the dashboard does it.
   */
  const [tuner, setTuner] = useState<{ campaignId?: string } | null>(null);
  const [filter, setFilter] = useState<Filter>('live');
  /*
   * ─── 10.12.2026 · תצוגה אחת, כי השנייה לא הייתה בשימוש ─────────────────
   *
   *   "במסך קמפיינים תמחק את 2 הקוביות האלה אין בהם שימוש."
   *
   * The screen carried two views and a toggle between them. The `view` state
   * and the whole expanded-card list went with the toggle; what did NOT go
   * with it is a single tool, which is the only reason this is a deletion
   * and not a loss: שכפול, מחיקה, החזרה לפעילות, מכוון התור and the
   * daily-repeat switch lived on that card alone, and they are rows of the
   * tile's own ⋯ now. CampaignCard itself is untouched — campaignIdentity
   * still comes from it and campaign-card.test.ts still measures it — it is
   * simply no longer a second way to look at this list.
   */
  const [query, setQuery] = useState('');
  /* Published across the whole account since midnight — the one figure in the
     summary strip that no per-campaign state can answer, because those counts
     are lifetime totals and this one is a day. */
  const [publishedToday, setPublishedToday] = useState<number | null>(null);
  /* Which campaign's "ימים ושעות" sheet is open, or null. One sheet for the
     whole grid, keyed by the campaign it was opened for — see the seeding
     note in CampaignHoursSheet. */
  const [hoursFor, setHoursFor] = useState<Campaign | null>(null);
  /*
   * ─── 03.12.2026 · הפוסטים של הסבב, לבחירה ולהחלפה ─────────────
   *
   *   "תוסיף לי אופציה מהירה אם לחצן להכנס ולערוך את הקמפיין
   *    שיהיה ניתן גם להוסיף פוסט פרסום אחר ולהחליף."
   *
   * The whole campaign, not a copy of it, because the sheet draws its name
   * and the swap needs its id and its open rows — the same shape `hoursFor`
   * above uses, and for the same reason.
   */
  const [postsFor, setPostsFor] = useState<Campaign | null>(null);
  /*
   * AND THE SYNCHRONOUS GUARD THE WRITE NEEDS.
   *
   * `busy` is React state and is not true until a render lands, so two taps
   * on "פרסם את זה" both reach the handler — and this particular write
   * archives a post and cancels every publication waiting for it. Twice is
   * not twice as much of the same thing: the second pass finds the first
   * post already archived and would retire the NEW one too, leaving the run
   * publishing nothing. Read-and-set in one breath, released in a `finally`.
   * The same guard, for the same reason, as the launch in PostEditor.
   */
  const swapping = useRef(false);
  /*
   * ─── READS LAND IN THE ORDER THEY WERE ASKED FOR, OR NOT AT ALL ────────
   *
   *   "מתג כיבוי הדלקה לא עובד."
   *
   * This screen re-reads itself every sixty seconds, and act() re-reads it
   * again the moment a write lands. Nothing sequenced the two. A poll that
   * started BEFORE the write and came back AFTER it repainted the pre-write
   * posts over the fresh ones — the switch flipped and then flipped back on
   * its own, which is indistinguishable from a switch that never worked.
   *
   * Every load takes a ticket; only the newest one is allowed to paint. An
   * older answer is dropped rather than shown, which is the honest direction:
   * a stale truth is still stale.
   */
  const loadSeq = useRef(0);
  /*
   * ─── הספרייה, נקראת רק כשצריך אותה ─────────────────────────────────────
   *
   *   "בפוסט פרסום חדש, שיהיה ניתן לבחור רק פוסט מהספרייה הקיימת"
   *
   * NOT IN load(). This screen polls, and the library is not part of a
   * round's state — pulling a dozen posts on every tick to draw a strip
   * nobody has opened is the exact cost listCampaignPosts() was narrowed to
   * avoid. So it is read ONCE, the first time the sheet is opened, and kept.
   *
   * A failed read is an empty library, not a red banner: a shortcut that
   * cannot load is a shortcut missing, and the sheet says in words where the
   * posts are instead. Same rule StartFromLibrary follows.
   */
  const [library, setLibrary] = useState<LibraryCover[] | null>(null);
  const [libraryTruncated, setLibraryTruncated] = useState(false);
  const libraryAsked = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const confirm = useConfirm();

  const load = useCallback(async () => {
    const seq = (loadSeq.current += 1);
    try {
      /* getBusiness() used to be read here too — for the service and city
         lists in the editing sheet, and for nothing else. The sheet is gone,
         so the round trip went with it. */
      /*
       * listCampaignPosts() AND NOT listPosts().
       *
       * listPosts() is every non-archived post in the account with its
       * base_text and its media, unbounded — and this screen uses three
       * fields of it: which campaign a post belongs to, its cover, and its
       * id. An owner with two hundred drafts downloaded all of them, text
       * included, to draw twenty-five thumbnails. The campaign control centre
       * had exactly this bug and listPostsForCampaign() was written for it;
       * this is the list screen's version of the same fix.
       */
      const [c, p, st, ctrl, workers, lim, brw, lastPub, todayCount] = await loadOrStall(() => Promise.all([
        listCampaigns(),
        listCampaignPosts(),
        campaignStates(),
        getControl(),
        listWorkers(),
        /* THE OTHER HALF OF "הבא בתור" — rules.ts holds a row for the later of
           the campaign's own gap and an account-wide one, and this list knew
           only the first. Three cheap reads inside the round trip this screen
           already makes. */
        getLimits(),
        getBrowserSettings(),
        lastPublishedAt(),
        /* THE SUMMARY STRIP'S ONE QUERY. "פרסומים שבוצעו היום" cannot be
           summed from the per-campaign states — those are lifetime counts and
           this is a day — so it rides inside the round trip this screen
           already makes rather than becoming a second one. A failed read is
           null, and the strip then prints a dash rather than a zero. */
        countPublishedSince(startOfZonedDay(new Date()).toISOString()).catch(() => null),
      ]));
      /* Overtaken while this one was in flight — drop it rather than paint
         it. The newer read is already on its way to the same setStates. */
      if (seq !== loadSeq.current) return;
      setFloorHours(repeatFloorFrom(lim));
      setPace(lim.pace);
      setSpacing({
        minGapMinutes: lim.minGapMinutes,
        groupMinGapMinutes: brw.groupMinGapMinutes,
        /* And the seconds, which are the canonical pair once the account has
           them — a 30-second floor is not expressible in the minutes. */
        minGapSeconds: lim.minGapSeconds,
        groupMinGapSeconds: brw.groupMinGapSeconds,
        lastPublishedAt: lastPub,
      });
      setPublishedToday(todayCount);
      const online = workers.some((w) => w.online);
      setCampaigns(c);
      setPosts(p);
      setStates(st);
      setControl(ctrl);
      setWorkerOnline(online);
      setError(null);
      /* Kept only when the whole read succeeded, so a half-failed load can
         never be what the next visit opens on. */
      writeSnapshot<CampaignsSnapshot>(SNAPSHOT.campaigns, { campaigns: c, posts: p, states: st, control: ctrl, workerOnline: online });
    } catch (err) {
      /* A stale FAILURE may not paint either: a poll that died while a newer
         read was already succeeding would put a red banner over fresh data. */
      if (seq !== loadSeq.current) return;
      setError(friendlyMessage(err, 'טעינה נכשלה.'));
    }
  }, []);

  /*
   * ───────── AND IT RE-READS ITSELF, like the two screens either side of it ──
   *
   * "המערכת חייבת להציג נתונים מעודכנים, גם כאשר המשתמש אינו מרענן את הדף."
   *
   * This screen read ONCE, on mount. So after a publication, a failure, a skip
   * or a pause it kept the numbers it was born with, while the dashboard one
   * tap away refreshed every thirty seconds — the same round, two different
   * counts, and the only way to reconcile them was to leave the screen and
   * come back.
   *
   * SIXTY SECONDS, not the dashboard's thirty: this is a list of cards with no
   * countdown on it, and its read (listCampaigns + campaignStates, three
   * queries) is the heaviest thing on a metered Israeli mobile plan that is
   * not the dashboard itself.
   *
   * The three guards are the ones every other poller in this product uses and
   * are not optional: paused while the tab is hidden, re-read immediately on
   * return so what the owner sees when they come back is current, and an
   * in-flight flag so a slow connection cannot stack reads on top of each
   * other.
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
    const id = setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      alive = false;
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);

  const stateOf = useCallback((c: Campaign): CampaignState => states[c.id] ?? campaignState([], c), [states]);

  /*
   * ─── 26.11.2026 · "יש לי 2 קמפיינים שעובדים למה במסך קמפיינים זה לא סופר
   *     אותם ונראה 0" ───────────────────────────────────────────────────────
   *
   * Because a round that finished today is not a campaign that finished, and
   * until now this screen could not tell the two apart.
   *
   * campaignStates() scores a campaign with the daily repeat ON against
   * TODAY only — `todayOnly = readRepeat(campaign).enabled` in client.ts —
   * and resolveState() returns 'completed' the moment today's open rows reach
   * zero. Tomorrow's rows are not in today's counts, so they cannot rescue
   * it. His two rounds finished at 39/41 and 54/56, landed in 'completed',
   * went into "הסתיימו", and "פעילים" — which is not a predicate at all but
   * the leftover, list.length − done − paused — fell to nought. At seven and
   * at eleven tomorrow morning they would have climbed back for a few hours
   * and dropped to nought again.
   *
   * The screen already knew better fifty lines down: readoutFor() is what
   * prints "חזרה יומית פעילה — הסבב הבא ייפתח מחר" on the very same card.
   * Two halves of one screen holding two opinions about one campaign.
   *
   * ONE PREDICATE, SHARED WITH THE FILTER BELOW, because the chip's number
   * and the list it opens were two copies of the same three lines and this is
   * exactly the kind of pair that drifts. An ARCHIVED campaign is still
   * finished — that is 'stopped', and the repeat cannot revive it — and a
   * round that really was the last one, with no repeat, is finished too.
   *
   * Nothing here touches resolveState(), the queue, or the scheduling. It
   * changes which word this screen puts over a campaign, and nothing else.
   */
  const finished = useCallback(
    (c: Campaign) => campaignFinished(stateOf(c).state, c.status, readRepeat(c, floorHours).enabled),
    [stateOf, floorHours],
  );

  const counts = useMemo(() => {
    const list = campaigns ?? [];
    const done = list.filter(finished).length;
    /* HELD, not merely "not running": a campaign the owner paused, or one the
       global pause is holding. A campaign that has never started is neither —
       it is waiting to be launched, and calling it paused would offer a way
       back from somewhere it has not been. */
    const paused = list.filter((c) => stateOf(c).state === 'paused' || (control?.paused && stateOf(c).state === 'running')).length;
    /* The queue waiting across every campaign, and the groups behind them —
       both summed from states this page already read, not re-queried. */
    const queued = list.reduce((n, c) => n + stateOf(c).progress.scheduled, 0);
    return { all: list.length, done, paused, live: list.length - done - paused, queued };
  }, [campaigns, stateOf, finished, control?.paused]);

  /*
   * Sorted, not just filtered.
   *
   * listCampaigns() orders by created_at DESC and this list rendered them in
   * that order, so a run publishing RIGHT NOW could sit below a run that has
   * never started — and "פעילים" mixes רץ / מושהה / טרם התחיל / דורש טיפול
   * into one stack of identically-sized cards whose only live signal is a
   * badge in the corner of each. The run a worker is actually holding goes
   * first, then whatever goes out soonest. No new field: both come out of
   * `states`, which the page already has.
   */
  /* The one answer about time this list may use, for the ORDER as well as for
     the cards — the cards already call it through CampaignCard. */
  /*
   * ─── THE EDIT THE OWNER MADE, HELD OVER THE STORED ROW ───────────────────
   *
   * "שינויים בהגדרות לא מתעדכנים מיידית."
   *
   * This screen patched the edit straight into `campaigns`, and a read lands
   * on top of that list every five seconds. So between the tap and the write
   * settling — 600ms of debounce plus a campaign save, a repeat re-arm, a
   * floor write and a queue respace, which is several seconds on a phone — any
   * refresh put the STORED row back and the card snapped to the old hour, the
   * old days, the old gap. The owner taps a day chip, watches it light up, and
   * watches it go out again.
   *
   * Keyed by campaign id, because this screen shows every round at once: one
   * patch would mean setting A's hours, scrolling to B, tapping a chip, and
   * A's edit silently replaced.
   */
  const [schedulePatch, setSchedulePatch] = useState<Record<string, ReturnType<typeof scheduleColumns>>>({});
  /* What a card draws: the stored row, with the owner's un-acknowledged change
     laid over it. readSchedule() validates every field either way, so a row
     written by an older version still resolves to a usable schedule. */
  /*
   * ─── 11.12.2026 · שיוכי הימים של הסבב הפתוח ───────────────────────────
   * Read only while the posts sheet is open — this screen polls every five
   * seconds and the assignments change when somebody taps a chip, not on a
   * clock. [] both before the first read and on a database without v52.
   */
  const [postDays, setPostDays] = useState<CampaignPostDay[]>([]);
  /** False only when the database has not been updated yet — said on screen. */
  const [postDaysReady, setPostDaysReady] = useState(true);

  /*
   * ─── 12.12.2026 · וגם הכרטיסים במסך הזה ────────────────────
   *
   *   "מעולה עכשיו עובד, רק שיסתנכרן גם במסך הזה."
   *
   * The sheet's own read below answers for ONE campaign, the one that is
   * open. The cards need every campaign on screen, because each wears the
   * picture of whichever of its posts owns today. One read for the list, not
   * one per card — the same shape as the covers read on the dashboard.
   */
  const [cardDays, setCardDays] = useState<CampaignPostDay[]>([]);
  useEffect(() => {
    const ids = (campaigns ?? []).map((c) => c.id);
    if (!ids.length) {
      setCardDays([]);
      return;
    }
    let alive = true;
    void listCampaignPostDays(ids)
      .then((res) => {
        if (alive) setCardDays(res.days);
      })
      /* A database without the chips, or a read that failed, means no
         assignments — and the face falls back to what it was before them. */
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [campaigns]);

  /** campaign id → (weekday → post id), for postOfDay(). */
  const daysByCampaign = useMemo(() => {
    const out = new Map<string, Map<number, string>>();
    for (const d of cardDays) {
      let byDay = out.get(d.campaign_id);
      if (!byDay) out.set(d.campaign_id, (byDay = new Map<number, string>()));
      byDay.set(d.weekday, d.post_id);
    }
    return out;
  }, [cardDays]);

  /* ON OPEN, ONCE. A campaign closed and reopened re-reads, because another
     device may have taken a day in between. */
  useEffect(() => {
    if (!postsFor) {
      setPostDays([]);
      return;
    }
    let alive = true;
    void listCampaignPostDays([postsFor.id])
      .then((res) => {
        if (!alive) return;
        setPostDays(res.days);
        setPostDaysReady(res.installed);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [postsFor]);

  const scheduleOf = useCallback(
    (campaign: Campaign) => readSchedule(schedulePatch[campaign.id] ? { ...campaign, ...schedulePatch[campaign.id] } : campaign),
    [schedulePatch],
  );

  const readoutFor = useCallback(
    (c: Campaign) => scheduleReadout(scheduleOf(c), stateOf(c), new Date(), readRepeat(c, floorHours), spacing),
    [scheduleOf, stateOf, spacing, floorHours],
  );

  /*
   * ─── WHICH CAMPAIGN IS #1 ───────────────────────────────────────────────
   *
   * Computed over `campaigns`, the whole list, and never over `visible`: the
   * tabs above this list hide cards, and a number that counted only what is
   * on screen would make "קמפיין #1" mean a different campaign on every tab.
   * See campaignOrdinals() for why it is creation order and not list order.
   */
  const ordinals = useMemo(() => campaignOrdinals(campaigns ?? []), [campaigns]);

  const visible = useMemo(() => {
    const list = campaigns ?? [];
    /* The same predicate the chips are counted with — see its note above. */
    const held = (c: Campaign) => stateOf(c).state === 'paused' || Boolean(control?.paused && stateOf(c).state === 'running');
    const byFilter =
      filter === 'all'
        ? [...list]
        : filter === 'done'
          ? list.filter(finished)
          : filter === 'paused'
            ? list.filter(held)
            : list.filter((c) => !finished(c) && !held(c));
    /* THE SEARCH IS A FILTER OVER ROWS ALREADY IN HAND, not a query. The whole
       account's campaigns are a few dozen rows this screen has already read,
       and a round trip per keystroke would be a slower answer to a question
       already on the page. */
    const needle = query.trim().toLocaleLowerCase('he');
    const picked = needle ? byFilter.filter((c) => (c.name ?? '').toLocaleLowerCase('he').includes(needle)) : byFilter;
    return picked.sort((a, b) => {
      const sa = stateOf(a);
      const sb = stateOf(b);
      const live = Number(sb.progress.running > 0) - Number(sa.progress.running > 0);
      if (live) return live;
      /*
       * ORDERED BY THE INSTANT EACH CARD PRINTS, not by the stored column.
       *
       * `state.nextAt` is the raw `scheduled_at` of the soonest waiting row;
       * the card beside it prints scheduleReadout → projectOne, with the
       * window, the campaign gap and the account floor applied. So two rounds
       * could be ordered one way by their stamps and read the other way round
       * on screen — a list claiming to be "soonest first" contradicted by the
       * times printed on it.
       */
      const ra = readoutFor(a);
      const rb = readoutFor(b);
      const na = ra?.kind === 'due' ? ra.at : null;
      const nb = rb?.kind === 'due' ? rb.at : null;
      // A run with no instant the engine will use sorts after the ones that
      // have one, rather than ahead of them.
      if (na && nb) return na.localeCompare(nb);
      if (na) return -1;
      if (nb) return 1;
      return 0;
    });
  }, [campaigns, filter, stateOf, finished, control?.paused, readoutFor]);

  /*
   * ─── SAVING A CAMPAIGN'S PUBLISHING WINDOW ─────────────────────────────
   *
   * "ההגדרות חייבות להישמר גם לאחר: Refresh, סגירת התוכנה, Login מחדש,
   *  Restart של השרת/אפליקציה." So every change is written to the campaign
   * row — there is no browser-local copy of any of this, and nothing here is
   * remembered in a way a different device would not see.
   *
   * WHY THE SCREEN UPDATES FIRST AND WRITES AFTER. These are chips and
   * selects: choosing Sunday, Monday and Thursday is three taps in under a
   * second, and a control that waits for a round trip before it lights up is
   * a control the owner taps twice. The state the panel draws is this page's
   * own `campaigns` array, patched immediately; the write follows.
   *
   * AND WHY IT IS DEBOUNCED. Those three taps would otherwise be three
   * updates to one row, racing each other, with the last one to LAND — not
   * the last one sent — deciding what is stored. One write, 600ms after the
   * owner stops, settles that. The ref holds one timer per campaign, so two
   * cards being set up at once do not cancel each other.
   *
   * ON FAILURE THE SCREEN GOES BACK. A row that refused the write (most
   * likely: social-latest.sql has not been run, and errors.ts says exactly
   * that) must not leave the card showing a window the engine has never heard
   * of — that is the screen promising something the machine will not do.
   */
  const scheduleTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [scheduleBusy, setScheduleBusy] = useState<Record<string, boolean>>({});
  /*
   * The dashboard solved this three ways and none of them were ported here:
   * the pending edit lives in its own record (declared above, beside the
   * reader that lays it over the stored row), the pending write is a FUNCTION
   * so an unmount can flush it instead of dropping it, and the patch is
   * dropped only once the stored row agrees.
   */
  /* What each pending timer would write, so the cleanup can run it. */
  const schedulePending = useRef<Record<string, () => Promise<void>>>({});
  /*
   * ON UNMOUNT THE PENDING SAVE IS FLUSHED, NOT DROPPED.
   *
   * This cleared the timer and stopped. The editor is three selects and seven
   * day chips on a phone, so a tap followed by a swipe to another screen
   * inside 600ms lost the change silently — with the card having already shown
   * it as made. A write that was asked for is sent; what cannot survive an
   * unmount is the toast about it, which is the smaller loss.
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

  const changeSchedule = useCallback(
    (campaign: Campaign, next: CampaignSchedule) => {
      const columns = scheduleColumns(next);
      /* Into its own record, not into `campaigns` — the five-second read owns
         that list and would put the stored row straight back. */
      setSchedulePatch((all) => ({ ...all, [campaign.id]: columns }));
      /* THE WRITE, AS A FUNCTION, so the unmount cleanup can run it. */
      const run = async () => {
        delete schedulePending.current[campaign.id];
        delete scheduleTimers.current[campaign.id];
        setScheduleBusy((b) => ({ ...b, [campaign.id]: true }));
        try {
          await saveCampaign({ id: campaign.id, name: campaign.name, ...columns });
          /* And the repeat is re-armed with the new hours — see the note on the
             dashboard's copy of this. A weekly row built from the OLD start
             hour is the card saying one thing while the engine does another. */
          const repeat = readRepeat(campaign, floorHours);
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
            const armedNow = await setCampaignRepeat(campaign, repeat, next, floorHours);
          /*
           * AND IF THE RE-ARM COULD NOT HAPPEN, HE HEARS IT NOW — on the save
           * that he made, not on an evening he spends waiting.
           *
           * "אני רוצה שמתי שאני משנה שם ימים / שעות שזה יתעדכן באותו הרגע."
           * He is right, and this is the half that was silent: changing the
           * days re-arms the weekly row, and a round that has never gone out
           * has no group list to re-arm WITH. That used to pass without a
           * word, leaving a panel that said "שבת · 19:00" over a queue that
           * would never receive a row.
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

          /* AND THE QUEUE MOVES WITH THE HOURS — the same call the dashboard
             makes, for the same reason, because this is the same record and a
             second policy for it is a second truth. The long note is on
             rescheduleCampaignQueue itself. Last, so a failed campaign write
             never re-times a queue to a schedule that was not saved. */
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
          /*
           * THE PATCH IS DROPPED, so the card goes back to what the database
           * holds. A row that refused the write (most likely cause, and what
           * errors.ts will say: supabase/social-latest.sql has not been run)
           * must not leave the card showing a window the engine has never
           * heard of — that is the screen promising something the machine will
           * not do.
           */
          setSchedulePatch((all) => {
            const rest = { ...all };
            delete rest[campaign.id];
            return rest;
          });
          toast(friendlyMessage(err, 'שמירת התזמון נכשלה.'), 'error');
        } finally {
          setScheduleBusy((b) => ({ ...b, [campaign.id]: false }));
        }
      };

      schedulePending.current[campaign.id] = run;
      clearTimeout(scheduleTimers.current[campaign.id]);
      scheduleTimers.current[campaign.id] = setTimeout(run, 600);
    },
    [toast, load, floorHours],
  );

  /*
   * AND THE PATCH IS DROPPED ONLY ONCE THE STORED ROW AGREES WITH IT.
   *
   * Not on the write returning: `load()` is what refills the list, and between
   * the write settling and that read landing the card would flick back to the
   * old value for one frame. Comparing what the row RESOLVES to rather than
   * the raw columns, because a database that has not run the migration returns
   * no columns at all and readSchedule() turning that into the defaults is the
   * honest answer to "what is this campaign set to".
   */
  useEffect(() => {
    const ids = Object.keys(schedulePatch);
    if (!ids.length || !campaigns) return;
    const settled = ids.filter((id) => {
      const row = campaigns.find((c) => c.id === id);
      if (!row) return false;
      const live = scheduleColumns(readSchedule(row));
      const want = schedulePatch[id];
      return (
        live.schedule_enabled === want.schedule_enabled &&
        live.schedule_start === want.schedule_start &&
        /* The SECONDS are what the owner chose; the minutes beside them are
           derived from it, and the derived one is coarser — it would call a
           change from 30 to 40 seconds "no change". */
        live.schedule_gap_seconds === want.schedule_gap_seconds &&
        live.schedule_days.join(',') === want.schedule_days.join(',')
      );
    });
    if (!settled.length) return;
    setSchedulePatch((all) => {
      const rest = { ...all };
      for (const id of settled) delete rest[id];
      return rest;
    });
  }, [campaigns, schedulePatch]);


  /*
   * CHZARA — the same switch the dashboard carries, on the screen where this
   * panel is the whole feature.
   *
   * NO DEBOUNCE, unlike the five controls above it. Those are dragged; this is
   * one press with a consequence outside the campaign — a weekly schedule row
   * that publishes to every group in the round tomorrow morning — and it is
   * written and reloaded immediately so the card shows what it just armed.
   */
  /*
   * סבבים ביום — the hours, then the plan the engine walks.
   *
   * Optimistic like every other write on this screen, because the 60-second
   * poll owns `campaigns` and replaces it wholesale: without writing the new
   * value into the list, the card visibly reverts mid-edit, which is the
   * complaint "שינויים בהגדרות קמפיין לא נשמרים" in its original form.
   */
  /*
   * ─── WHAT WAS HERE: changePace ───────────────────────────────────────────
   *
   * The twin of the dashboard's handler, behind this screen's two mode
   * pickers — the card's panel and the grid tile's dropdown. Both went on
   * 18.11.2026: "יש להעביר את בחירת מהירות הפרסום מלוח הבקרה אל מסך ההגדרות",
   * and one account setting may not have three doors. applyPace() is unchanged
   * and is now called from הגדרות ← מהירות פרסום; see the longer note in
   * src/app/social/page.tsx for what the move costs and why that is what the
   * brief asked for.
   *
   * `pace` is still loaded and still handed to both cards: each PRINTS which
   * mode is on.
   */

  /*
   * ─── THE SHEET'S SAVE, AWAITED ─────────────────────────────────────────
   *
   * "להציג אישור שמירה רק לאחר הצלחה אמיתית · השמירה חייבת להיות אטומית
   *  ככל האפשר."
   *
   * changeSchedule() is built for a panel you are already looking at: it
   * patches the screen at once and debounces the write by 600ms, so it
   * RETURNS before anything has been saved. A sheet with a save button
   * cannot use that as it stands — it would close on a confirmation for a
   * write still sitting in a timer.
   *
   * So this runs the very same write rather than a second copy of it: call
   * changeSchedule, then collapse its debounce and await the function it
   * parked. One code path to Supabase, one place to get the order of
   * saveCampaign → syncWeeklyHours / setCampaignRepeat → rescheduleCampaignQueue
   * right, and a promise that settles only when it really landed.
   */
  const saveScheduleNow = useCallback(
    async (campaign: Campaign, next: CampaignSchedule) => {
      changeSchedule(campaign, next);
      clearTimeout(scheduleTimers.current[campaign.id]);
      delete scheduleTimers.current[campaign.id];
      const run = schedulePending.current[campaign.id];
      if (run) await run();
    },
    [changeSchedule],
  );

  const changeRepeat = useCallback(
    async (campaign: Campaign, next: CampaignRepeat) => {
      setScheduleBusy((b) => ({ ...b, [campaign.id]: true }));
      try {
        const result = await setCampaignRepeat(campaign, next, readSchedule(campaign), floorHours);
        setCampaigns((list) => (list ?? []).map((c) => (c.id === campaign.id ? { ...c, ...repeatColumns(next, floorHours) } : c)));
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
    [toast, floorHours],
  );

  /**
   * "החזר לפעילות" — AND MAKING IT MEAN WHAT IT SAYS.
   *
   * "למה במסך קמפיינים אין כפתור להדלקת קמפיינים." The button is on the card
   * now, and the first thing to check was whether the handler behind it does
   * anything. It did not, quite:
   *
   *   stopCampaign() writes three things (client.ts) — status 'archived',
   *   social_schedules.active = false for every post of the round, and every
   *   cancellable queue row swept to 'skipped'.
   *
   *   reopenCampaign() undoes exactly one of them. Its own docstring says so:
   *   "re-opens a stopped campaign FOR EDITING; it does not resurrect
   *   cancelled rows."
   *
   * And planQueue() reads `social_schedules` WHERE active = true. So the
   * status flip on its own gives back a campaign that is on every list as
   * live, editable, badged as never-started — and invisible to the planner
   * for ever. As a row in a menu nobody found, that was a quiet oddity. As
   * the card's own button it would be the worst kind of control: one that
   * reports success and changes nothing the owner can see.
   *
   * WORSE THAN NOTHING, FOR ONE SHAPE OF ROUND. scheduleReadout() computes
   * `repeats = repeat.enabled && !stopped`, so the moment 'stopped' goes
   * away a round with the daily repeat armed starts printing "חזרה יומית
   * פעילה — הסבב הבא ייפתח ב-24.10 בשעה 08:00" over a schedule row that is
   * switched off. A dated promise about a publication that cannot happen is
   * precisely the fault "למה הוא לא מראה מתי אמור לצאת הפרסום הבא" was fixed
   * to remove.
   *
   * SO THE RE-ARM IS PART OF THE PRESS, in this order and not the other:
   * setCampaignRepeat() is the only thing in the product that sets
   * social_schedules.active = true, and plan.ts retires the schedules of any
   * campaign still marked 'archived' on its next pass — within sixty seconds.
   * Re-arm first and it is undone before the owner looks up.
   *
   * It is the SAME call the schedule panel already makes on every day or hour
   * change (changeSchedule above), including its answer when there is nothing
   * to copy: a round that has never gone out owns no group list, so `armed`
   * comes back 0 and he is told to launch it once rather than left waiting.
   *
   * WHEN THE REPEAT IS OFF, nothing is re-armed and nothing pretends
   * otherwise — a round whose repeat is off ended when it ended, and the
   * toast says what starts a new one.
   */
  async function reopen(campaign: Campaign, was: 'stopped' | 'completed') {
    setBusy(`open-${campaign.id}`);
    /* Which of the two writes landed, so the message after a failure can say
       what is true rather than "הפעולה נכשלה" over a campaign that IS open. */
    let reopened = false;
    try {
      await reopenCampaign(campaign.id);
      reopened = true;
      const repeat = readRepeat(campaign, floorHours);
      const schedule = readSchedule(campaign);
      if (!repeat.enabled) {
        /* Nothing is armed and nothing pretends otherwise. The two routes out
           are both on this card, and the sentence names them rather than
           leaving him pressing a button that reports success and changes
           nothing he can see. */
        toast('הקמפיין חזר לפעילות, אבל החזרה היומית כבויה — הדליקו אותה בכרטיס, או פתחו את הפוסט והשיקו אותו מחדש.', 'info');
      } else {
        const armed = await setCampaignRepeat(campaign, repeat, schedule, floorHours);
        /*
         * A WEEKLY PLAN IS BUILT OUT OF THE CHOSEN DAYS — `for (const day of
         * schedule.days) weekly[day] = [start]` — so with no day chosen it is
         * an empty object, and setCampaignRepeat still counts the row it
         * wrote as armed. It is active, it has no occasion, and it will plan
         * nothing for ever. The switch is on; the answer the owner needs is
         * which other control is holding it.
         */
        const noDay = !schedule.days.length;
        if (armed.armed > 0 && !noDay) {
          /* WHAT COMES BACK AND WHAT DOES NOT — and the two cases differ.
             stopCampaign swept every row that had not begun to 'skipped', and
             nothing in this product un-skips a row, so a STOPPED round
             resumes at its next publishing day rather than carrying on from
             the minute it was stopped; saying "הפרסומים ייכנסו לתור" without
             that is a promise about today. A round that merely FINISHED had
             nothing to sweep, and telling it that publications were cancelled
             would be a sentence about something that never happened. */
          toast(
            was === 'stopped'
              ? 'הקמפיין חזר לפעילות והחזרה היומית הופעלה מחדש. הפרסומים שבוטלו בעצירה לא חוזרים — הסבב ימשיך מיום הפרסום הבא.'
              : 'הקמפיין חזר לפעילות והחזרה היומית הופעלה מחדש — הסבב ייפתח שוב ביום הפרסום הבא.',
          );
        } else if (noDay) {
          toast('הקמפיין חזר לפעילות, אבל לא נבחר אף יום פרסום — בחרו לפחות יום אחד בכרטיס כדי שייכנסו פרסומים לתור.', 'info');
        } else if (armed.needsLaunch > 0) {
          /* The round owns no group list to copy. Same answer the schedule
             panel gives on a day or hour change, in the same words. */
          toast(`הקמפיין חזר לפעילות, אבל "${campaign.name}" עוד לא יצא אף פעם — אין ממה להעתיק את רשימת הקבוצות. פתחו את הפוסט והשיקו אותו פעם אחת.`, 'info');
        } else {
          /* armed 0 AND needsLaunch 0 is the third shape, and it is not the
             same sentence: setCampaignRepeat returns it when the campaign has
             no post at all. */
          toast('הקמפיין חזר לפעילות, אבל אין בו פוסט — הוסיפו פוסט והשיקו אותו.', 'info');
        }
      }
      await load();
    } catch (err) {
      toast(
        reopened
          ? 'הקמפיין חזר לפעילות, אבל החזרה היומית לא הופעלה מחדש. נסו שוב.'
          : friendlyMessage(err, 'הפעולה נכשלה.'),
        'error',
      );
      /* THE SCREEN MUST MATCH THE DATABASE EVEN WHEN THE SECOND WRITE FAILED,
         because the first one landed: without this the card keeps its old
         'נעצר' badge over an open campaign, and the button that would retry
         is drawn from that stale state. Its own failure is swallowed — the
         error above is the one worth reading. */
      await load().catch(() => {});
    } finally {
      setBusy(null);
    }
  }

  /*
   * `done` MAY BE A FUNCTION, SINCE 03.12.2026, and every existing caller
   * still passes the string it always passed.
   *
   * The post swap below is the first write on this screen whose honest
   * confirmation is not knowable before it runs: whether the schedule was
   * copied, how many publications were really retired, and whether the
   * incoming post kept a plan of its own are all answers the write returns.
   * A fixed sentence here would have had to claim one of them — and
   * "להציג אישור שמירה רק לאחר הצלחה אמיתית" means the words as well as
   * the timing. Read AFTER the await, so it reads what the write returned.
   */
  async function act(key: string, fn: () => Promise<unknown>, done: string | (() => string)) {
    setBusy(key);
    try {
      await fn();
      toast(typeof done === 'function' ? done() : done);
      await load();
    } catch (err) {
      toast(friendlyMessage(err, 'הפעולה נכשלה.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  /*
   * ─── מי מהפוסטים של הסבב מפרסם כרגע ─────────────────────
   *
   * Read off the run's OWN open rows, which campaignStates() already
   * fetched for every card on this screen — `post_id` is in its select, so
   * this costs no request and invents nothing.
   *
   * AN EMPTY ANSWER IS A REAL ANSWER. A round between its daily rounds has
   * nothing waiting, and the sheet then marks no post as publishing rather
   * than marking the newest one on a hunch. `mine[0]` is what the pencil
   * guesses; this is what the queue says.
   *
   * MORE THAN ONE IS ALSO REAL, and it is a state the product refuses to act
   * on elsewhere — addTargetsToQueue() stops dead on a queue holding rows
   * from several posts. The sheet says so instead of hiding it.
   */
  useEffect(() => {
    if (!postsFor || libraryAsked.current) return;
    libraryAsked.current = true;
    let alive = true;
    listLibraryCovers()
      .then((r) => {
        if (!alive) return;
        setLibrary(r.posts);
        setLibraryTruncated(r.truncated);
      })
      .catch(() => {
        if (alive) setLibrary([]);
      });
    return () => {
      alive = false;
    };
  }, [postsFor]);

  const livePostsOf = useCallback(
    (c: Campaign): string[] => [...new Set(stateOf(c).upcoming.map((r) => r.post_id).filter(Boolean))],
    [stateOf],
  );

  /**
   * ─── להוסיף לסבב פוסט שכבר קיים בספרייה ──────────────────────────────
   *
   *   "שיהיה ניתן לבחור רק פוסט מהספרייה הקיימת, ושימור את ההגדרות שנתנו
   *    לקמפיין בהתחלה בלבד"
   *
   * ONE WRITE, AND IT TOUCHES NOTHING BUT social_posts. The copy is born
   * attached to this round and as a DRAFT: no schedule is created, no queue
   * row is written, and the campaign's own columns — its days, its hour, its
   * gap, its groups — are not read here and not written. That is the second
   * half of the request, and it is kept by the shape of the write rather than
   * by a promise: there is no code path from this button to social_campaigns.
   *
   * It publishes when he says so, from "פרסם את זה" on its own row, which is
   * the confirmed swap — same groups, same times.
   */
  async function addFromLibrary(c: Campaign, post: LibraryCover) {
    await act(
      `addpost-${c.id}`,
      () => duplicatePost(post.id, { campaignId: c.id }),
      'הפוסט נוסף לסבב כטיוטה. לחצו "פרסם את זה" כדי שהוא יצא במקום הפוסט הנוכחי.',
    );
  }

  /**
   * ─── מדליקים פרסומת אחת, והשאר נכבות ─────────────────────────────────
   *
   *   "שיהיה אופציה להפעיל רק פרסומת אחת ולהסיר את כל האופציות
   *    (לכבות להדליק)"
   *
   * THE QUESTION CARRIES THE NUMBER OF ROWS THIS WRITE REALLY TOUCHES.
   * Turning one post on cancels what is waiting for every OTHER post of the
   * round and rebuilds it under this one — same groups, same instants. So
   * the figure is the other posts' waiting rows, counted off `upcoming`,
   * which carries `post_id` and is already in hand. Turning a post OFF
   * cancels its own, and nothing is rebuilt.
   *
   * AND IT SAYS "לפחות" WHEN THE COUNT IS A FLOOR — `state.truncated` means
   * the read that built these numbers hit its ceiling, and "a capped number
   * presented as a total" is the fault campaign.ts has its own field for.
   *
   * WHAT IS NOT DELETED, said in the dialog rather than assumed: a post that
   * is switched off goes to 'draft' and stays in the round, with its text,
   * its pictures and everything it already published. "אסור למחוק מידע".
   */
  async function setPostLive(c: Campaign, postId: string, live: boolean) {
    if (swapping.current) return;
    swapping.current = true;
    try {
      const state = stateOf(c);
      const atLeast = Boolean(state.truncated);
      /* Rows about to be cancelled: the OTHER posts' when switching one on,
         this post's own when switching it off. */
      const waiting = state.upcoming.filter((r) => (live ? r.post_id !== postId : r.post_id === postId)).length;
      /*
       * ─── 03.12.2026 · שאלה רק כשיש מה לאבד ────────────────────────────
       *
       *   "מתג כיבוי הדלקה לא עובד."
       *
       * A SWITCH THAT OPENS A QUESTION IS NOT A SWITCH. His round had nothing
       * in the queue — 0 בתור on the card — so the dialog asked him to approve
       * cancelling nothing, and a control that answers a tap with a modal
       * instead of moving reads as a control that did not work.
       *
       * The question exists for ONE reason: this write cancels publications
       * that are already queued. With none waiting there is nothing to
       * cancel, nothing to undo and nothing to warn about — the switch flips,
       * and the toast says what happened. With rows waiting it still asks,
       * with the real number, because that is the case it was written for.
       */
      const ok = waiting === 0 ? true : await confirm.ask({
        title: live ? 'להדליק את הפוסט הזה לסבב?' : 'לכבות את הפוסט הזה?',
        body: live ? (
          <>
            {waiting > 0 ? (
              <>
                {atLeast ? 'לפחות ' : ''}
                {`${counted(waiting, 'פרסום אחד שטרם יצא ייצא מחדש עם הפוסט הזה', 'פרסומים שטרם יצאו ייצאו מחדש עם הפוסט הזה', 'שני פרסומים שטרם יצאו ייצאו מחדש עם הפוסט הזה')} — אותן הקבוצות ואותם הזמנים בדיוק. `}
              </>
            ) : (
              'שום פרסום לא ממתין לצאת כרגע. '
            )}
            שאר הפוסטים בסבב ייכבו, כי הסבב מפרסם פוסט אחד. הם נשארים ברשימה ואפשר להדליק אותם בחזרה.
          </>
        ) : (
          <>
            {waiting > 0 ? (
              <>
                {atLeast ? 'לפחות ' : ''}
                {`${counted(waiting, 'פרסום אחד שטרם יצא יבוטל', 'פרסומים שטרם יצאו יבוטלו', 'שני פרסומים שטרם יצאו יבוטלו')}. `}
              </>
            ) : (
              'שום פרסום לא ממתין לצאת כרגע. '
            )}
            הפוסט נשאר בסבב ואפשר להדליק אותו בחזרה. מה שכבר פורסם נשאר בהיסטוריה, ופרסום שכבר באמצע יציאה מסתיים לבד.
          </>
        ),
        confirmLabel: live ? 'הדלק' : 'כבה',
        danger: !live,
      });
      if (!ok) return;
      /*
       * ─── 12.12.2026 · המתג מגיב על הלחיצה, לא על טוקיו ─────────────────
       *
       *   "שאני מפעיל או מכבה את המתג אני רוצה שזה יגיב ישר ולא יחכה ככ
       *    הרבה זמן."
       *
       * נמדד ולא שוער: המסד יושב ב-ap-northeast-1, הלוך-חזור אחד הוא כ-350ms
       * מהטלפון, והכתיבה הזאת עושה מעל חמש-עשרה פניות סדרתיות לפני שהרשימה
       * מתרעננת. חמש שניות שבהן כל הסדין נעול.
       *
       * ה-Toggle עצמו כבר זז מיד — הוא מחזיק ניחוש מקומי — אבל הוא מחזיק רק
       * את עצמו. שאר הפוסטים בסבב, שהכתיבה הזאת מכבה, המשיכו להיראות דלוקים
       * עד שהרענון חזר. זה מה שנראה כמו מתג שלא הגיב.
       *
       * אז הרשימה מקבלת את התשובה הידועה מראש כאן, בפריים הזה: הסבב מפרסם
       * פוסט אחד, ולכן הדלקה מכבה את האחרים וכיבוי משאיר את כולם כבויים.
       * זה בדיוק מה שהכתיבה עומדת לכתוב.
       *
       * שום דבר במנגנון לא זז: אותה קריאה, אותם ארגומנטים, אותו סדר. אם
       * הכתיבה נכשלת, הרענון ב-act מחזיר את האמת מהשרת ודורס את זה.
       */
      setPosts((all) =>
        all.map((p) =>
          p.campaign_id !== c.id
            ? p
            : p.id === postId
              ? { ...p, status: live ? 'ready' : 'draft' }
              : live
                ? { ...p, status: 'draft' }
                : p,
        ),
      );
      let outcome: Awaited<ReturnType<typeof setCampaignPostLive>> | null = null;
      await act(
        `swap-${c.id}`,
        async () => {
          outcome = await setCampaignPostLive({ campaignId: c.id, postId, live });
          /*
           * ─── 12.12.2026 · והמתג מסנכרן גם הוא ────────────────────
           *
           * The day chips re-plan every post of the round after a tap; this
           * handler re-planned nothing, and a switch changes exactly the same
           * thing — which post is armed for which day. Measured on the owner's
           * database on 12.12: three posts of a seven-day round, each assigned
           * one weekday, none with a usable plan.
           *
           * setCampaignPostLive now writes the switched post's own map, so
           * this is the round's other posts: one of them may hold a day this
           * switch has just taken, or a map from before the chips existed.
           * The same call the chips make, with the same arguments — one
           * answer, not a second derivation.
           *
           * It never fails the switch. The post IS on; a plan that did not
           * re-sync is the next tap's problem, not a reason to tell the owner
           * his switch did not work.
           */
          try {
            await syncWeeklyHours(c.id, scheduleOf(c));
          } catch {
            /* ignored on purpose — see above */
          }
        },
        /*
         * WHOLE SENTENCES, PICKED BY WHAT THE WRITE RETURNED — never one
         * glued together from fragments, which is the shape the Russian
         * dictionary cannot answer. The numbers he needs were in the question
         * he just approved; the exact ones are in the activity log.
         */
        () => {
          const r = outcome;
          if (!r) return 'הסבב מפרסם מעכשיו את הפוסט החדש.';
          if (!live) return r.retired ? 'הפוסט כובה, והפרסומים שהמתינו לו בוטלו.' : 'הפוסט כובה. שום פרסום לא המתין לו.';
          if (r.truncated) return 'הפוסט הודלק, אבל חלק מהפרסומים שהמתינו היו מעבר למה שהחלפה אחת מעבירה — בדקו את התור.';
          if (r.moved) return 'הפוסט הודלק, והפרסומים שהמתינו ייצאו איתו — אותן הקבוצות ואותם הזמנים.';
          if (r.turnedOff) return 'הפוסט הודלק והשאר כובו. שום פרסום לא המתין בתור, ולכן אין מה להעביר.';
          return 'הפוסט הודלק. שום פרסום לא המתין בתור, ולכן אין מה להעביר.';
        },
      );
    } finally {
      /* In the `finally`, so a failed write or a cancelled dialog releases it
         too — a ref released only on success locks the control for the rest
         of the session the first time the network says no. */
      swapping.current = false;
    }
  }

  /**
   * Delete a run — and stop it on the way out.
   *
   * Deleting the campaign row sets social_queue.campaign_id to NULL (the FK is
   * `on delete set null`), and rules.ts only honours a pause or a stop when a
   * row HAS a campaign id: `if (campaignId)`. So a deleted run's publications
   * lose the only guard that could hold them and keep going out — with no run
   * card left anywhere to pause them from. The owner deletes a round precisely
   * to stop it, and watches posts land in groups for hours afterwards.
   *
   * The old confirmation mentioned the posts and the history and never the
   * queue, and carried no number at all. This one counts exactly what will be
   * cancelled — cancellableRows(), the same list stopCampaign() acts on, so
   * the number in the question is the number the write delivers — and then
   * cancels it before deleting. A publication already in flight is left to
   * finish, which is why it is not in the count.
   */
  async function removeCampaign(c: Campaign, state: CampaignState) {
    const waiting = cancellableRows(state.progress);
    const ok = await confirm.ask({
      title: 'למחוק את הקמפיין?',
      body: (
        <>
          {waiting > 0
            ? `${waiting === 1 ? 'פרסום אחד שטרם יצא יבוטל' : `${waiting} פרסומים שטרם יצאו יבוטלו`} — מחיקה בלי לבטל הייתה משאירה אותם יוצאים לבד, בלי שום מקום לעצור אותם. `
            : 'שום פרסום לא ממתין לצאת. '}
          הפוסטים עצמם יישארו במערכת ללא שיוך לקמפיין, והיסטוריית הפרסומים לא נמחקת. אי אפשר לבטל את הפעולה.
        </>
      ),
      confirmLabel: waiting > 0 ? 'בטל ומחק' : 'מחק',
      danger: true,
    });
    if (!ok) return;
    await act(
      `del-${c.id}`,
      async () => {
        // Order matters: once the campaign row is gone the queue rows are
        // orphaned and stopCampaign() can no longer find them.
        if (waiting > 0) await stopCampaign(c.id);
        await deleteCampaign(c.id);
      },
      waiting > 0 ? `הקמפיין נמחק ו-${waiting} פרסומים בוטלו.` : 'הקמפיין נמחק.',
    );
  }

  return (
    <SocialShell
      /* PULL DOWN TO RELOAD — the same loader this screen's own actions call. */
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
      title={t('קמפיינים')}
      /*
       * NO SECOND TITLE ON THE PAGE, AND NO LEDE EITHER — `hideTitle` drops
       * the whole block, so a `lede` left behind would be a sentence nobody
       * can read and nobody would notice had gone wrong.
       *
       * The reference's first row under the top bar is the tabs; the screen's
       * name is already in the bar above them, in the same words. `hideTitle`
       * is the prop the dashboard already uses for exactly this, so the h1
       * stays in the heading tree as sr-only rather than disappearing from it.
       */
      hideTitle
      paused={control?.paused ?? null}
      onControlChanged={load}
    >
      {/* ── THE SIDE MARGIN THE REFERENCE DRAWS ──────────────────────────
          The shell gives every screen 16px of padding; the reference leaves
          about 8, and those eight pixels are what the compact card's row of
          five controls needs on a 390px phone. Taken back here rather than in
          SocialShell, which is nine other screens. */}
      <div className="-mx-2 space-y-4">
        {/* A failed read used to leave a red banner above a skeleton that
            shimmered for ever, with no way out but a browser reload — on a
            phone, for an owner who is not technical. */}
        {error && <ErrorState message={error} onRetry={load} />}

        {/* The counts are omitted, not zeroed, until the list is known.
            These chips render above the skeleton, so offline or on a schema
            error the owner saw "פעילים 0 · הסתיימו 0 · הכל 0" sitting under
            the error banner — three numbers that came from a useMemo over an
            empty array, not from the database. House rule 1: a number on
            screen is read from the database or it does not exist. */}
        {/* "Segmented Control אחד רחב עם 3 אפשרויות... Container לבן, border
            עדין, 3 חלקים שווים, Tab פעיל: רקע סגול מלא." That is the `tabs`
            variant in ui.tsx; the counts below are the ones this page already
            computed, and they are still omitted rather than zeroed until the
            list is known. */}
        {/*
          ── THE ROW OF TABS ─────────────────────────────────────────────
          "לשחזר את מבנה הכותרת, הטאבים, המונים, שורת החיפוש…"

          The reference draws two rows here and they are different things:
          four NAMES with a hairline between them and a blue underline under
          the one you are on, and under it the filter with its counts. This
          is the first of them.

          IT REPLACES THE SUMMARY STRIP THAT STOOD HERE, and keeps its four
          destinations: the same hrefs, so nothing on this screen became
          unreachable. What it does not keep is the four printed figures —
          the reference prints none in this row — so each one is said in the
          link's accessible name instead, and the two that matter most are
          printed in full by the filter immediately below (סה״כ and פעילים).
          The strip itself is untouched and still draws the dashboard.

          Every figure is counted, never a placeholder: three are summed from
          the states this screen already read, and the fourth is the day's own
          query. Until the list is in, the name is the word alone — a count
          that is not known yet is left out rather than read aloud as a dash.
        */}
        <CampaignTabs
          label={t('מדדי הקמפיינים')}
          activeKey="campaigns"
          items={[
            { key: 'campaigns', label: t('קמפיינים'), href: '/social/campaigns', value: campaigns ? counts.all : undefined, onSelect: () => setFilter('all') },
            { key: 'live', label: t('פעילים'), href: '/social/campaigns', value: campaigns ? counts.live : undefined, onSelect: () => setFilter('live') },
            { key: 'today', label: t('פורסמו היום'), href: '/social/history', value: publishedToday ?? undefined },
            { key: 'queued', label: t('בתור'), href: '/social/history', value: campaigns ? counts.queued : undefined },
          ]}
        />

        {/* ── the filter, the search and the view ── */}
        <SegmentedControl
          variant="tabs"
          label={t('סינון קמפיינים')}
          value={filter}
          onChange={setFilter}
          options={[
            /* "סה״כ 26" — the reference's own word for the unfiltered list. */
            { value: 'all', label: t('סה״כ'), count: campaigns ? counts.all : undefined },
            { value: 'live', label: 'פעילים', count: campaigns ? counts.live : undefined },
            { value: 'paused', label: 'מושהים', count: campaigns ? counts.paused : undefined },
            { value: 'done', label: 'הסתיימו', count: campaigns ? counts.done : undefined },
          ]}
        />

        {/* ── THE ACTIONS ROW ──────────────────────────────────────────
            Right to left, in the reference's order: the primary action, the
            search, and the two views. The button moved here out of the
            shell's header slot, which the reference leaves to the screen's
            name alone. */}
        <div className="anxt-actions flex items-center gap-1">
          {/*
            "+ קמפיין חדש" GOES TO THE POST EDITOR, and the detour it replaces
            is worth writing down.

            The comment that originally stood here said: no "new run" action,
            because a run is created by publishing a post. A brief asked for
            the button and I wired it to this page's own editing sheet — name,
            service, city, language and notes. That call did create a campaign
            row, so it was not broken; it was the wrong thing entirely. The
            owner pressed it expecting to write a post, attach pictures, pick
            groups and set a time, and got a five-field form that produces an
            empty shell: "למה לא נותן לי לרשום פוסט להוסיף תמונות לתזמן כמו
            שהיה לפני". A campaign with no post in it is not a campaign, it is
            a name.

            So the button goes where that work actually happens.
            /social/posts/new is the editor with the text, the media, the group
            picker and the scheduler in it, and ensureRunForPost() opens the
            campaign by itself the moment the post is scheduled — which is why
            this screen never had a create button to begin with.

            AND THE SHEET IT USED TO OPEN IS GONE — "את זה תמחק לא רלוונטי."
            "ערוך" now opens the post: its text and its pictures, which is what
            actually goes out. One consequence worth writing down: a campaign's
            name was only ever editable there, so it is now fixed at whatever
            the post was called when the run opened (ensureRunForPost names it).

            IT IS THE ROW'S HEIGHT NOW, not the title's. It used to stand beside
            a 26px heading and was given h-14 for it; here it is one of four
            controls on a line and matches the search field at h-11. The card
            radius stays, which is what the reference draws. Same href, same
            destination.
          */}
          {/* THE PLUS IS PART OF THE LABEL, not an icon beside it, and that is
              the measurement rather than a preference: in the reference the
              glyph sits at the button's RIGHT edge (x1289–1324 inside a button
              spanning 1005–1364, with the two Hebrew words to its left), which
              is where bidi puts a neutral '+' written at the head of a
              right-to-left string. Keeping it in the string also keeps the
              dictionary key the product already had — and that matters more
              than it looks: a bare 'קמפיין חדש' key makes the DOM translator
              rewrite a CUSTOMER'S OWN campaign called "קמפיין חדש" into
              "Новая кампания" on the campaign screen, which is exactly the
              class of bug data-no-translate exists to stop. */}
          <ButtonLink href="/social/posts/new" className="h-11 shrink-0 !rounded-2xl !px-3 text-[13.5px]">
            {t('+ קמפיין חדש')}
          </ButtonLink>
          {/* A PILL, NOT A ROUNDED BOX — the reference's field is a capsule
              with semicircular ends, while the button beside it keeps its
              card radius. */}
          <label className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-full border border-ink-700 bg-ink-850 px-3.5">
            {/* THE GLASS FIRST, which in a right-to-left row is the field's
                RIGHT end — measured off the reference, where the magnifier
                sits at x891–930 inside a field that ends at 953. */}
            <SearchIcon className="h-4 w-4 shrink-0 text-mist-500" aria-hidden />
            <input
              aria-label={t('חיפוש קמפיין')}
              dir="auto"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('חיפוש קמפיין')}
              className="min-w-0 flex-1 bg-transparent text-[14px] font-semibold text-mist-100 placeholder:text-mist-500 focus:outline-none"
            />
          </label>
        </div>

        {!campaigns && !error && (
          <Card>
            <SkeletonList rows={3} />
          </Card>
        )}

        {campaigns && visible.length === 0 && (
          <EmptyState
            icon={<MegaphoneIcon className="h-5 w-5" />}
            title={counts.all === 0 ? 'עדיין לא הפעלתם פרסום' : 'אין קמפיינים בסינון הזה'}
            description={
              counts.all === 0
                ? 'קמפיין הוא המסגרת שמאגדת פוסטים לפי שירות ועיר — למשל "ניקוי ספות באר שבע". אחר כך מוסיפים לו פוסט ובוחרים קבוצות.'
                : 'החליפו סינון כדי לראות את השאר.'
            }
            /* The same destination the header button uses. An owner with no
               campaigns at all usually has no posts either, so the library is
               a room with nothing in it; the post editor is where the first
               campaign is actually made. */
            action={counts.all === 0 ? <ButtonLink href="/social/posts/new">{t('כתבו את הפוסט הראשון')}</ButtonLink> : undefined}
          />
        )}

        {/*
          ── THE COMPACT VIEW ─────────────────────────────────────────────
          "יש לצמצם את גובה הכרטיס ולשחזר את הפריסה האופקית שבתמונה."

          ONE CARD TO A ROW, which is what the reference draws and what the
          landscape card needs: its picture, its words and its five controls
          all read across, and halving the width on a phone would put the
          action row on three lines — the thing this brief exists to undo.
          Four campaigns still stand in one screen, because the card is about
          as tall as half the portrait tile it replaces.

          TWO TO A ROW ONLY FROM `xl`, where a single column would stretch a
          card to 1,152px and leave its picture stranded at one end.
        */}
        {campaigns && visible.length > 0 && (
          <div className="grid grid-cols-1 gap-2.5 xl:grid-cols-2 [&>*]:min-w-0">
            {visible.map((c) => {
              const state = stateOf(c);
              /* Which kind of "over" this round is, or null when it is not
                 over at all — the reopen row's message depends on the
                 answer, exactly as it did on the card. */
              const ended: 'stopped' | 'completed' | null =
                state.state === 'stopped' || state.state === 'completed' ? state.state : null;
              const mine = posts.filter((p) => p.campaign_id === c.id);
              /*
               * ─── THE FACE OF THE RUN IS THE POST THAT IS PUBLISHING ────
               *
               *   "למה הריבוע צבוע בלבן ולא בתמונה של / סרטון שמתפרסם"
               *
               * It used to be "the first post of this run that has any media
               * at all", in updated_at order — which is the post last EDITED,
               * not the post going out. On a run holding two posts those are
               * different posts, and after a swap they are different by
               * definition. `livePostsOf` reads which post the queue is
               * actually waiting on, off rows this screen already has, so the
               * square shows what the groups are about to receive.
               *
               * The old rule stays as the fallback, for a round between its
               * rounds with nothing waiting: then there is no publishing post
               * to prefer and the newest one is the honest answer.
               */
              const live = livePostsOf(c);
              /*
               * ─── 12.12.2026 · והפנים היא של השבב של היום ──────────
               *
               * On a round with a post per weekday the question below — which
               * post is the queue waiting on — answers with whatever the queue
               * happens to hold, and the owner's rule is that ש׳ belongs to
               * the post he assigned to ש׳. postOfDay() is the same call the
               * dashboard hero makes, so the two screens cannot drift apart.
               *
               * Only a round that uses the chips is affected: with no
               * assignment postOfDay() answers null and the two rules below
               * stand exactly as they were.
               */
              const ownerOfToday = daysByCampaign.get(c.id);
              const dayPostId = ownerOfToday ? postOfDay(scheduleOf(c), ownerOfToday) : null;
              const dayFace = dayPostId ? mine.find((p) => p.id === dayPostId && p.media?.length) ?? null : null;
              const face = dayFace ?? mine.find((p) => live.includes(p.id) && p.media?.length) ?? mine.find((p) => p.media?.length) ?? null;
              return (
                <CampaignTile
                  key={c.id}
                  campaign={c}
                  ordinal={ordinals[c.id] ?? 1}
                  state={state}
                  /* coverOf, NOT media[0]: the first IMAGE and failing that
                     whatever exists — the rule PostCover, the content grid
                     and the quick-publish sheet all follow. This line was the
                     only place in the product that picked blindly, so a post
                     whose first item is a video drew a <video> here and its
                     picture everywhere else. */
                  media={coverOf(face?.media)}
                  /*
                   * ─── 19.12.2026 · הערימה מאחורי התמונה ─────────────────
                   *
                   * The OTHER posts' own faces, in the same order the sheet
                   * behind the picture lists them, with the one already on
                   * the front taken out so a two-post run does not lean its
                   * own cover behind itself. coverOf for every one of them,
                   * for the reason the line above gives: a post whose first
                   * item is a video must not draw a <video> here.
                   */
                  covers={mine
                    .filter((p) => p.id !== face?.id && p.media?.length)
                    .map((p) => coverOf(p.media))
                    .flatMap((c) => (c ? [{ url: c.url, kind: c.kind }] : []))
                    /* Up to five: the thumb can reach all of them now
                       (19.12.2026), and past five the dots stop being
                       countable and the strip stops being a glance. */
                    .slice(0, 5)}
                  /* The groups this round really writes to — the distinct
                     targets of its own queue, which is the number the card
                     beside it has always printed. */
                  groups={state.targetCount}
                  schedule={scheduleOf(c)}
                  pace={pace}
                  /* THE SAME TWO HANDLERS THE CARD USES. Not a second way to
                     pause a campaign — the identical act() keys, so the tile
                     greys out on the same write and the page reloads once. */
                  onPause={() => act(`pause-${c.id}`, () => pauseCampaign(c.id, true), 'הקמפיין נעצר.')}
                  onResume={() => act(`resume-${c.id}`, () => pauseCampaign(c.id, false), 'הקמפיין ממשיך.')}
                  editHref={mine.length ? `/social/posts/${mine[0].id}` : `/social/posts/new?campaign=${c.id}`}
                  /* ─── 10.12.2026 · כפתור הגרף פותח את הביצועים ─────────
                     "שדרוג עמוד ביצועי הקמפיין." הוא הצביע על מסך הבקרה של
                     הסבב, שהוא המקום שבו מפעילים אותו — השהיה, עצירה, תגובה,
                     התור שורה-שורה. הביצועים הם מסך משלהם מאז, ומסך הבקרה לא
                     נגע: הוא שורה בתפריט ⋯ שלמטה. */
                  statsHref={`/social/campaigns/${c.id}/stats`}
                  /*
                   * ─── כל מה שהיה בכרטיס המורחב, בשורה אחת של תפריט ─────
                   *
                   *   "תמחק את 2 הקוביות האלה אין בהם שימוש."
                   *
                   * The toggle is gone and the expanded card with it, so
                   * every tool that lived only there is a row here. Built
                   * from the handlers this page already had — the same
                   * act() keys, the same confirmations, the same writes —
                   * and gated exactly as the card gated them: a row that
                   * cannot act is worse than a row that is not drawn.
                   */
                  actions={[
                    ...(state.progress.published > 0
                      ? [{ label: 'תגובה לפרסומים', icon: <MessageIcon className="h-4 w-4" />, onSelect: () => setCommentFor(c) }]
                      : []),
                    {
                      /* THE CONTROL CENTRE, which the chart button used to
                         open — pause, stop, the queue row by row. It is the
                         card's own first menu row, kept where the card's
                         rows went. */
                      label: 'פרטי הקמפיין',
                      icon: <ClipboardListIcon className="h-4 w-4" />,
                      onSelect: () => {
                        window.location.href = `/social/campaigns/${c.id}`;
                      },
                    },
                    { label: 'פוסטי הפרסום של הסבב', icon: <ClipboardListIcon className="h-4 w-4" />, onSelect: () => setPostsFor(c) },
                    {
                      label: 'הוסף פוסט',
                      icon: <PlusIcon className="h-4 w-4" />,
                      /* The same navigation the card's row did, and for the
                         same reason: a MenuAction carries a handler and not
                         an href, and a router push inside a closing sheet
                         races its own unmount. */
                      onSelect: () => {
                        window.location.href = `/social/posts/new?campaign=${c.id}`;
                      },
                    },
                    { label: 'הגדרות תור מתקדמות', icon: <RepeatIcon className="h-4 w-4" />, onSelect: () => setTuner({ campaignId: c.id }) },
                    {
                      /* THE SWITCH THE CARD DREW, AS A SENTENCE. A menu row
                         has no state of its own to show, so it says what the
                         tap will DO rather than what is stored — and the
                         tile's own line underneath already prints the
                         schedule this repeat feeds. */
                      label: readRepeat(c, floorHours).enabled ? 'כבה חזרה יומית' : 'הדלק חזרה יומית',
                      icon: <RepeatIcon className="h-4 w-4" />,
                      onSelect: () =>
                        void changeRepeat(c, { ...readRepeat(c, floorHours), enabled: !readRepeat(c, floorHours).enabled }),
                    },
                    { label: 'שכפל קמפיין', icon: <CopyIcon className="h-4 w-4" />, onSelect: () => act(`dup-${c.id}`, () => duplicateCampaign(c.id), 'העתק נוצר.') },
                    ...(ended ? [{ label: 'החזר לפעילות', icon: <PlayIcon className="h-4 w-4" />, onSelect: () => void reopen(c, ended) }] : []),
                    { label: 'מחק קמפיין', icon: <TrashIcon className="h-4 w-4" />, onSelect: () => void removeCampaign(c, state), danger: true },
                  ]}
                  onHours={() => setHoursFor(c)}
                  /*
                   * ─── THE COVER OPENS THE RUN'S POSTS ──────────────────
                   *
                   *   "תוסיף לי אופציה מהירה … שיהיה ניתן גם להוסיף
                   *    פוסט פרסום אחר ולהחליף."
                   *
                   * The pencil beside it is UNCHANGED and still opens
                   * `mine[0]` in one tap: this is a door added next to it,
                   * not the editing path rerouted through a sheet. What it
                   * adds is the three things the pencil cannot do — show
                   * WHICH post is going out, let him pick another, and add
                   * one.
                   */
                  onPosts={() => setPostsFor(c)}
                  postCount={mine.length}
                  /* `scheduleBusy[c.id]` AND NOT A NEW act() KEY: changePace
                     already brackets itself with that per-campaign flag, and
                     inventing a `pace-` key here would be a busy state the
                     page never sets — and unit.test.ts pins that every act()
                     key a card can start appears in a busy= prop. */
                  busy={
                    busy === `pause-${c.id}` ||
                    busy === `resume-${c.id}` ||
                    busy === `swap-${c.id}` ||
                    busy === `addpost-${c.id}` ||
                    /* THE THREE THAT CAME WITH THE MENU. unit.test.ts pins
                       that every act() key a card can start appears in a
                       busy= prop, and these three were in the expanded
                       card's list until the card went. */
                    busy === `dup-${c.id}` ||
                    busy === `open-${c.id}` ||
                    busy === `del-${c.id}` ||
                    Boolean(scheduleBusy[c.id])
                  }
                  globalPaused={control?.paused ?? false}
                />
              );
            })}
          </div>
        )}


      </div>

      {/*
        KEYED BY THE ROUND, and this is not a nicety.

        The sheet keeps its own text, picture and gap in useState, seeded from
        props on FIRST MOUNT. Mounted unconditionally it mounted once, at page
        load, with commentFor still null — so it opened empty for a round that
        already had a comment saved, and worse, opening it for a second round
        showed the FIRST round's text and picture while the title, the count
        and the button all said the second. Sending then wrote round A's
        comment onto every published post of round B.

        The key remounts it per round, which is what makes the props the
        source of the values on screen.
      */}
      <CampaignCommentSheet
        key={commentFor?.id ?? 'none'}
        open={commentFor !== null}
        /* Whose failures to show at the top of the sheet. See
           RoundCommentFailures: this is where they moved to from the
           dashboard, at the owner's second request. */
        campaignId={commentFor?.id ?? null}
        onClose={() => setCommentFor(null)}
        /* The LAST RUN's publications, which is what queueCampaignComment
           now matches. It was `everPublished` — everything the round had put
           out since the day it was created. Same reason as the dashboard's. */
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

      {/* ── ימי פעילות והפעלה, for whichever tile was tapped ── */}
      {/*
        ─── פוסטי הפרסום של הסבב ──────────────────────────

        MOUNTED ONLY WHILE OPEN, like the hours sheet below it and for the
        same reason the comment sheet above it is keyed: it is handed one
        run's posts and one run's live ids, and an instance kept alive across
        two runs is how a sheet comes up showing the previous campaign's
        contents under the current campaign's name.

        EVERY VALUE IS ALREADY IN HAND. `posts` is listCampaignPosts() — the
        read this screen has always done — filtered to this run, and
        livePostsOf() reads the open rows campaignStates() already fetched.
        The sheet opens on a tap with no request of its own.
      */}
      {postsFor && (
        <CampaignPostsSheet
          open
          onClose={() => setPostsFor(null)}
          campaignName={keep(postsFor.name)}
          posts={posts.filter((p) => p.campaign_id === postsFor.id)}
          livePostIds={livePostsOf(postsFor)}
          /* The round's own days, through the reader the card already uses —
             one value, not two opinions about it. */
          schedule={scheduleOf(postsFor)}
          onScheduleChange={(next) => saveScheduleNow(postsFor, next)}
          /*
            ─── 11.12.2026 · שיוכי הימים של הסבב ─────────────────────────
            Read when the sheet opens and re-read after every assignment, so
            a day another device took in the meantime is drawn as taken
            rather than offered. [] on a database without v52 — see
            listCampaignPostDays — and the sheet then draws the strips empty
            and the round behaves exactly as it did before.
          */
          postDays={postDays}
          postDaysReady={postDaysReady}
          onSetPostDay={async (postId, weekday, on) => {
            await setCampaignPostDay({ campaignId: postsFor.id, postId, weekday, on });
            const fresh = await listCampaignPostDays([postsFor.id]);
            setPostDays(fresh.days);
            setPostDaysReady(fresh.installed);
            /* The assignment decides which days this post is planned for, and
               the plan is rebuilt from the round's own schedule — the same
               call the hours sheet makes. */
            await syncWeeklyHours(postsFor.id, scheduleOf(postsFor)).catch(() => undefined);
          }}
          library={library}
          libraryTruncated={libraryTruncated}
          onAdd={(post) => addFromLibrary(postsFor, post)}
          onSetLive={(postId, live) => setPostLive(postsFor, postId, live)}
          busy={busy === `swap-${postsFor.id}`}
        />
      )}

      {hoursFor && (
        <CampaignHoursSheet
          open
          onClose={() => setHoursFor(null)}
          campaignName={keep(hoursFor.name)}
          /* The campaign's own stored schedule, through the same reader the
             card uses — so an edit still settling is the one the sheet opens
             on rather than the row it has not replaced yet. */
          schedule={scheduleOf(hoursFor)}
          onSave={(next) => saveScheduleNow(hoursFor, next)}
        />
      )}

      <QueueTunerSheet
        open={tuner !== null}
        onClose={() => setTuner(null)}
        campaignId={tuner?.campaignId}
        /* Re-reads the rounds after a re-space, so the card's "הבא בתור" is
           the instant the tuner just wrote rather than the one it replaced. */
        onChanged={load}
      />
      {confirm.dialog}
    </SocialShell>
  );
}
