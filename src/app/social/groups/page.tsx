'use client';

import Link from 'next/link';
import { t, keep } from '@/lib/social/i18n';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GroupCard } from '@/components/social/GroupCard';
import { GroupCatalog } from '@/components/social/GroupCatalog';
import { MyGroupsCard } from '@/components/social/Discovery';
import { JOIN_RUN_CAP, joinProgressUsable, joinRunLine } from '@/lib/social/join-run';

/* How long this screen watches a join run before it stops and says the run
   continues. The same half hour the discovery screen allows: fifteen groups
   at a minute and a half each is a little over twenty minutes. */
const JOIN_WATCH_MS = 30 * 60_000;

/* How long this screen waits for the joined-groups read before it says the
   scan is still going. Ten minutes, the same ceiling גילוי קבוצות allows:
   the worker scrolls Facebook's own groups page up to twelve times with a
   1.2s settle between passes, and then fetches a picture for every group it
   has never seen. */
const JOINED_SCAN_WAIT_MS = 10 * 60_000;
import { SocialShell } from '@/components/social/SocialShell';
import { TargetAvatar } from '@/components/social/TargetAvatar';
import {
  Badge,
  CARD,
  CARD_ELEVATED,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Field,
  Notice,
  OverflowMenu,
  SegmentedControl,
  Sheet,
  SkeletonList,
  Toggle,
  inputClass,
  useConfirm,
  useToast,
  ButtonLink,
  type MenuAction,
} from '@/components/social/ui';
import {
  addGroup,
  adoptDiscovered,
  hideDiscovered,
  listJoined,
  listTargetFacts,
  listTargetPictures,
  startJoinedScan,
  waitForWorkerCommand,
  readJoinRun,
  startJoinGroups,
  adoptCatalogGroups,
  bulkDeleteTargets,
  bulkUpdateTargets,
  deleteTarget,
  pauseTargets,
  getBrowserSettings,
  getLimits,
  lastPublishedAt,
  listCampaigns,
  listQueue,
  listTargets,
  listWorkers,
  requestGroupRefresh,
  updateTarget,
} from '@/lib/social/client';
import { counted, formatDayMonthHe, loadOrStall } from '@/lib/social/time';
import { projectQueue, spacingFrom } from '@/lib/social/projection';
import { readSchedule, type CampaignSchedule } from '@/lib/social/campaign-schedule';
import { KNOWN_CITIES, detectCity, sortCities } from '@/lib/social/cities';
import { cannotPublishTo } from '@/lib/social/status';
import { RUSSIAN_CATEGORY, needsRussianCategory, russianNamed } from '@/lib/social/language';
import { SNAPSHOT, readSnapshot, writeSnapshot } from '@/lib/social/snapshot';
import {
  isPendingShare,
  parseGroupShareUrl,
  parseGroupUrl,
  type SocialTarget,
  type DiscoveredGroupRow,
} from '@/lib/social/types';
import { friendlyMessage } from '@/lib/social/errors';
import { ChartIcon, ChevronIcon, CloseIcon, MapPinIcon, PauseIcon, PencilIcon, PlayIcon, RepeatIcon, SearchIcon, StarIcon, TagIcon, TrashIcon, UsersIcon } from '@/components/icons';

type StatusFilter = 'all' | 'active' | 'paused' | 'favorites' | 'recent' | 'new' | 'blocked';
type View = 'grid' | 'list';

const RECENT_DAYS = 14;
/*
 * How many group cards are put on the page at once. Each card carries an
 * avatar, badges and its own menu — roughly 25 elements — so rendering a
 * thousand of them at once is tens of thousands of nodes and a visibly slow
 * screen. Filtering and bulk selection still work across the whole list; only
 * the drawing is incremental.
 */
const CHUNK = 60;

/**
 * The one sentence every "remove a group" confirmation uses.
 *
 * It was written out three times (single, bulk, and the group profile) and the
 * three copies all made the same false promise. One constant so a correction
 * lands everywhere at once — the same reason status.ts exists.
 */
const DELETE_GROUP_WARNING =
  'הסרה מוחקת גם את כל היסטוריית הפרסומים לקבוצה הזו — כולל מה שכבר פורסם בהצלחה — ולכן המספרים ב"פורסמו היום", בהיסטוריה ובסבבי הפרסום ירדו בהתאם. אי אפשר לבטל. אם רק לא רוצים לפרסם אליה יותר, עדיף "השהה קבוצה".';

/**
 * /social/groups — the Facebook Groups the owner may post in, built for
 * hundreds of them: one search box, three filter rows, and a selection bar
 * that turns "37 groups in Be'er Sheva" into one tap.
 *
 * Each group is published by the local browser worker — there is no Meta API
 * for group posting since April 2024 — and the screen says so rather than
 * implying an official integration.
 */
/** Everything this screen draws, kept whole between visits. */
interface GroupsSnapshot {
  groups: SocialTarget[];
  workerOnline: boolean | null;
  nextByTarget: Record<string, string>;
}

export default function GroupsPage() {
  const router = useRouter();
  /* Seeded from the last visit so this screen opens on its list instead of a
     skeleton — src/lib/social/snapshot.ts. load() below still runs on mount,
     unchanged, and replaces every value here the moment it lands. */
  const seed = useState(() => readSnapshot<GroupsSnapshot>(SNAPSHOT.groups))[0];
  const [groups, setGroups] = useState<SocialTarget[] | null>(seed?.groups ?? null);
  const [workerOnline, setWorkerOnline] = useState<boolean | null>(seed?.workerOnline ?? null);
  /*
   * THE WORKER'S ID, which this page already read and threw away.
   *
   * listWorkers() is in the batch below for one boolean — is anything online —
   * and a command has to be addressed to a machine. Same choice the discovery
   * screen makes: the online one, else the first one, else null (which
   * sendWorkerCommand accepts: the command waits in the queue for whichever
   * machine picks it up).
   */
  const [workerId, setWorkerId] = useState<string | null>(null);
  /** "3 מתוך 15" while a join run is going, null when there is none. */
  const [joinProgress, setJoinProgress] = useState<string | null>(null);
  /*
   * ─── 27.11.2026 · "תוסיף כפתור למעלה במסך של הקבוצות, כפתור גדול ובולט
   *     שיעשה סנכרון בין הקבוצות שהצטרפתי אליהם ויוסיף אותם לרשימות" ────────
   *
   * The card that does this already existed and was reachable from one screen
   * only — גילוי קבוצות, two taps away from here. MyGroupsCard is exported,
   * holds no state and performs no IO: every value and every handler is a
   * prop, which is why it can be drawn here without touching it. These five
   * pieces of state are the props' source, and they are the same reads the
   * discover page makes.
   */
  const [joined, setJoined] = useState<DiscoveredGroupRow[] | null>(null);
  const [inSystem, setInSystem] = useState<Set<string>>(new Set());
  const [refusedIds, setRefusedIds] = useState<Set<string>>(new Set());
  const [targetPics, setTargetPics] = useState<Map<string, string>>(new Map());
  const [scanning, setScanning] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  /*
   * Selection is a mode, not an always-on affordance.
   *
   * Every card used to carry a checkbox whether or not anyone was selecting,
   * which is what put a dark puck on 125 group pictures. Browsing and picking
   * are now two states of one screen: `picking` decides whether the cards are
   * links or toggles, whether the list rows show a checkbox, and whether the
   * floating action bar exists at all. Leaving the mode drops the selection —
   * a selection you cannot see is a selection you will act on by accident.
   */
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [view, setView] = useState<View>('grid');
  const [cityFilter, setCityFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [nextByTarget, setNextByTarget] = useState<Record<string, string>>(seed?.nextByTarget ?? {});
  const [form, setForm] = useState({ url: '', name: '' });
  const [bulk, setBulk] = useState('');
  const [addOpen, setAddOpen] = useState(false);
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [categoryDraft, setCategoryDraft] = useState('');
  /*
   * Which groups the city sheet is about.
   *
   * One sheet, two doorways: a single group's "⋯" and the selection bar. It
   * holds IDS rather than a mode flag, so the sheet never has to ask which of
   * the two opened it — and a single group cannot be mistaken for the
   * selection that happens to be active behind it.
   */
  const [cityFor, setCityFor] = useState<string[] | null>(null);
  const [cityDraft, setCityDraft] = useState('');
  const [shown, setShown] = useState(CHUNK);
  /*
   * WHERE "הצג אותן" LANDS.
   *
   * "שאני לוחץ כאן הצג אותן הוא לא פותח כלום" — and it was not opening
   * anything, in the only sense that matters: the filter WAS applied, and the
   * list it filters sits below a search box and four chip rows, which on a
   * phone is most of a screen away. Nothing under his thumb moved, so the
   * link read as dead. A filter that changes something off-screen has not
   * told anybody anything.
   */
  const resultsRef = useRef<HTMLDivElement | null>(null);
  const showBlocked = useCallback(() => {
    setStatus('blocked');
    setQuery('');
    setCityFilter('');
    setCategoryFilter('');
    /* After the state lands, not before — the list has to exist at its new
       length before there is anything to scroll to. */
    requestAnimationFrame(() => resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  }, []);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();
  const confirm = useConfirm();

  const load = useCallback(async () => {
    const [t, w, queued, campaigns, limits, browser, lastPublished, mineOnFb, facts, pics] = await loadOrStall(() => Promise.all([
      listTargets(),
      listWorkers().catch(() => []),
      /*
       * order: 'asc' — listQueue sorts DESCENDING by default and applies the
       * limit after the sort, so this was reading the 500 FURTHEST-OUT
       * scheduled rows. On a queue deeper than 500 every group card then
       * printed a "הבא" date taken from the far tail: "הבא 12.10" on a group
       * actually due in ten minutes. client.ts documents this trap in these
       * words — "callers that want what happens next pass 'asc'".
       *
       * On a queue of 500 or fewer the result set is identical, because the
       * loop below re-sorts anyway.
       */
      listQueue({ status: ['scheduled'], limit: 500, order: 'asc' }).catch(() => []),
      /*
       * The gates "הבא" has to be projected through — see the chip below.
       * Every one of these fails soft: without them the chip is the stored
       * column, which is what it was.
       */
      listCampaigns().catch(() => []),
      getLimits().catch(() => null),
      getBrowserSettings().catch(() => null),
      lastPublishedAt().catch(() => null),
      /* ─── THE JOINED-GROUPS CARD'S THREE READS ──────────────────────────
         Each catches its own failure. This screen's job is the publishing
         list; a discovery table that has not been migrated yet, or a storage
         bucket that answers slowly, must not take the group list down with
         it — the card simply says it has not read anything yet. */
      listJoined().catch(() => []),
      listTargetFacts().catch(() => ({ inList: new Set<string>(), refused: new Set<string>() })),
      listTargetPictures().catch(() => new Map<string, string>()),
    ]));
    const mine = t.filter((x) => x.channel === 'facebook_group' || x.channel === 'facebook_group_manual');
    const online = w.some((x) => x.online);
    /*
     * "הבא" IS THE INSTANT THE ENGINE WILL USE, not the stored column.
     *
     * This chip prints a DATE, so a roll inside the same day is invisible and
     * a roll across midnight is wrong by a whole day — "הבא 11.10" on a group
     * whose publication the window holds until the 12th. It is also the only
     * forward-looking time on this screen, so there is nothing beside it to
     * contradict and nothing to notice it by.
     *
     * The gates are per campaign, so the rows are projected per campaign with
     * each round's own window and gap. `spacingFrom(limits, browser, …)` is
     * the account-wide floor, read in the same round trip.
     */
    const gates: Record<string, { schedule: CampaignSchedule | null; lastPublishedAt: string | null }> = {};
    for (const c of campaigns) gates[c.id] = { schedule: readSchedule(c), lastPublishedAt: null };
    const ordered = [...queued].sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
    const projected = projectQueue(ordered, {
      now: new Date(),
      gates,
      /* No settings read means no account floor — the campaign's own window
         and gap still apply, and inventing a floor from nothing would push
         every chip out by an hour on an account that has never published. */
      spacing: limits ? spacingFrom(limits, browser, lastPublished) : undefined,
    });
    const next: Record<string, string> = {};
    for (const row of ordered) {
      const at = projected.get(row.id);
      /* A row held with no instant at all (a schedule with no day chosen) gets
         no chip rather than a date it will not keep. */
      if (at === null) continue;
      if (!next[row.target_id]) next[row.target_id] = at ?? row.scheduled_at;
    }
    setGroups(mine);
    /* The joined-groups card's three reads. Every one of them is allowed to
       fail on its own: this screen's job is the publishing list, and a
       discovery table that is not there yet must not blank it. */
    setJoined(mineOnFb);
    setInSystem(facts.inList);
    setRefusedIds(facts.refused);
    setTargetPics(pics);
    setWorkerOnline(online);
    setWorkerId(w.find((x) => x.online)?.id ?? w[0]?.id ?? null);
    setNextByTarget(next);
    writeSnapshot<GroupsSnapshot>(SNAPSHOT.groups, { groups: mine, workerOnline: online, nextByTarget: next });
  }, []);

  /*
   * ─── WHICH OF HIS FACEBOOK GROUPS ARE NOT IN THE PUBLISHING LIST ────────
   *
   * The same four tests the discover screen makes, and they are four and not
   * one on purpose: `hidden` is a group he told us is not his, `target_id` is
   * the back-link written when it was adopted, `inSystem` catches a group
   * added by some other route, and `refused` is one he LEFT — re-offering
   * that one would walk him back into a group he walked out of.
   */
  const joinedMissing = useMemo(
    () =>
      (joined ?? []).filter(
        (r) => !r.hidden && !r.target_id && !inSystem.has(r.external_id) && !refusedIds.has(r.external_id),
      ),
    [joined, inSystem, refusedIds],
  );

  /** Every one of them into the list, one at a time, counting honestly. */
  const adoptJoined = useCallback(
    async (rows: DiscoveredGroupRow[]): Promise<{ added: number; failed: number }> => {
      let added = 0;
      let failed = 0;
      for (const row of rows) {
        try {
          await adoptDiscovered(row);
          added += 1;
          setInSystem((was) => new Set(was).add(row.external_id));
        } catch (err) {
          /* Already there is not a failure — it is the outcome he wanted. */
          if (/כבר קיימת/.test(friendlyMessage(err, ''))) {
            setInSystem((was) => new Set(was).add(row.external_id));
            added += 1;
          } else {
            failed += 1;
          }
        }
      }
      return { added, failed };
    },
    [],
  );

  /*
   * ─── THE ONE PRESS HE ASKED FOR ─────────────────────────────────────────
   *
   *   "כפתור גדול ובולט שיעשה סנכרון בין הקבוצות שהצטרפתי אליהם ויוסיף
   *    אותם לרשימות"
   *
   * On גילוי קבוצות this is two presses — read, then add — because that
   * screen is a workbench and the owner is looking at the names before he
   * takes them. Here it is one: he came to the groups screen to make the
   * list match Facebook, and a button that reads and then waits for a second
   * press has not done what it said.
   *
   * MyGroupsCard is untouched by that difference. It takes a handler; what
   * the handler does is the screen's business, and the discover page's two
   * steps are exactly as they were.
   *
   * NOTHING IS EVER REMOVED HERE. The sync closes the gap in one direction —
   * a group he is in that the list does not have. A group in the list he is
   * not in is a different question with a different answer, and the
   * "לא ניתן לפרסם" filter — with the card above it that offers to pause or
   * delete them in one go — is where it is asked.
   */
  const syncJoined = useCallback(async () => {
    if (scanning) return;
    if (workerOnline === false) {
      toast('התוכנה במחשב לא פועלת, ולכן אי אפשר לקרוא את הקבוצות שלך.', 'error');
      return;
    }
    setScanning(true);
    try {
      const { id } = await startJoinedScan(workerId);
      const done = await waitForWorkerCommand(id, JOINED_SCAN_WAIT_MS);
      const [mineOnFb, facts, pics] = await loadOrStall(() => Promise.all([listJoined(), listTargetFacts(), listTargetPictures()]));
      /* NOT READ BACK UNTIL THE MACHINE HAS WRITTEN. A scan that is still
         running must not repaint the card with what was there before it
         started — the owner would read the old numbers as the new answer. */
      if (!done) {
        toast('הקריאה עדיין רצה במחשב. פתחו את המסך שוב בעוד כמה דקות.', 'info');
        return;
      }
      setJoined(mineOnFb);
      setInSystem(facts.inList);
      setRefusedIds(facts.refused);
      setTargetPics(pics);
      if (done.status === 'failed') {
        toast(done.result || 'הקריאה נכשלה.', 'error');
        return;
      }
      const fresh = mineOnFb.filter(
        (r) => !r.hidden && !r.target_id && !facts.inList.has(r.external_id) && !facts.refused.has(r.external_id),
      );
      if (!fresh.length) {
        toast(`כל ${mineOnFb.length} הקבוצות שאתם חברים בהן כבר ברשימת הפרסום.`, 'success');
        return;
      }
      const { added, failed } = await adoptJoined(fresh);
      toast(
        failed
          ? `${added} קבוצות נוספו, ו-${failed} לא הצליחו. נסו אותן אחת-אחת.`
          : `${added} ${added === 1 ? 'קבוצה נוספה' : 'קבוצות נוספו'} לרשימת הקבוצות שלך.`,
        failed ? 'error' : 'success',
      );
      await load();
    } catch (err) {
      toast(friendlyMessage(err, 'הסנכרון נכשל.'), 'error');
    } finally {
      setScanning(false);
    }
  }, [scanning, workerOnline, workerId, toast, adoptJoined, load]);

  /*
   * The add on its own, for a card that already knows what is missing — the
   * owner synced a minute ago, dismissed one row with the ×, and wants the
   * rest in without reading Facebook again. syncJoined() above is the one
   * press that does both.
   */
  const adoptMissingNow = useCallback(async () => {
    if (!joinedMissing.length || busy === 'joined') return;
    setBusy('joined');
    try {
      const { added, failed } = await adoptJoined(joinedMissing);
      toast(
        failed
          ? `${added} קבוצות נוספו, ו-${failed} לא הצליחו. נסו אותן אחת-אחת.`
          : `${added} ${added === 1 ? 'קבוצה נוספה' : 'קבוצות נוספו'} לרשימת הקבוצות שלך.`,
        failed ? 'error' : 'success',
      );
      await load();
    } finally {
      setBusy(null);
    }
  }, [joinedMissing, busy, adoptJoined, toast, load]);

  /** The × on a row: "this is not my group". A write, not a dismissal. */
  const hideJoinedRow = useCallback(
    async (row: DiscoveredGroupRow) => {
      setBusy(row.id);
      try {
        await hideDiscovered(row.id, true);
        setJoined((was) => (was ?? []).map((r) => (r.id === row.id ? { ...r, hidden: true } : r)));
      } catch (err) {
        toast(friendlyMessage(err, 'הפעולה נכשלה.'), 'error');
      } finally {
        setBusy(null);
      }
    },
    [toast],
  );


  /* One entry point for the first read and for the retry button, so a failed
     load is never a dead end: the banner carries the way out of it. */
  const reload = useCallback(() => {
    setError(null);
    load().catch((err) => setError(friendlyMessage(err, 'טעינה נכשלה.')));
  }, [load]);

  useEffect(() => {
    reload();
  }, [reload]);

  const exitPicking = useCallback(() => {
    setPicking(false);
    setSelected([]);
  }, []);

  /*
   * ───── מאגר ארצי | הקבוצות שלי ─────────────────────────────────────────
   *
   * "המאגר ישולב בתוך מסך הקבוצות הקיים... לשוניות: מאגר ארצי | הקבוצות שלי
   *  | דורשות טיפול."
   *
   * ─── 11.12.2026 · "תמחק את הדורשות טיפול בדף הזה" ─────────────────────
   * The third tab is gone. It was never a third LIST — it was this screen's
   * own "לא ניתן לפרסם" filter wearing a tab — and the two doors that opened
   * that filter are both still here and both nearer the list than the strip
   * was: the chip in the status row, and "הצג אותן" on the card that counts
   * them and offers to pause or delete them in one go. What was removed is a
   * second way in, not the way in.
   *
   * ONE PIECE OF STATE, AND NOW ONE READING OF IT. `tab` says whether the
   * national catalog is on screen; anything else is his own list. Nothing is
   * derived from the status filter any more, which is what guarantees the lit
   * tab always matches what is under it — the failure the derivation existed
   * to prevent is now impossible rather than handled.
   *
   * AND "הקבוצות שלי" STAYS THE SCREEN HE OPENS. The brief's §3 is about
   * what the catalog must do when it is shown — instantly, from the database,
   * with no scan — not about replacing his own list as the landing view. His
   * 125 groups are the daily screen; the catalog is one tap away.
   */
  const [tab, setTab] = useState<'catalog' | 'list'>('list');
  const tabShown = tab === 'catalog' ? 'catalog' : 'mine';
  const pickTab = useCallback(
    (next: 'catalog' | 'mine') => {
      /* A selection belongs to the list it was made in. Carrying twelve
         picked groups into another tab leaves a bar acting on rows that are
         no longer on screen — the same reason leaving selection mode clears
         it. */
      exitPicking();
      setTab(next === 'catalog' ? 'catalog' : 'list');
      /* THE WAY OUT OF A STUCK FILTER. "הצג אותן" and the chip can leave the
         list showing only the groups that cannot publish; pressing his own
         list is the gesture that means "show me everything again", and with
         the third tab gone it is the only one in this strip. */
      if (next === 'mine' && status === 'blocked') setStatus('all');
    },
    [exitPicking, status],
  );

  const cityOf = useCallback((g: SocialTarget) => g.city || detectCity(g.name), []);
  const all = useMemo(() => groups ?? [], [groups]);
  /* Every city already in use, plus the ones detectCity knows — so a group in
     "אחר" can be given a real city without typing it. */
  const cityChoices = useMemo(
    () => sortCities(Array.from(new Set([...KNOWN_CITIES, ...all.map((g) => g.city).filter(Boolean) as string[]]))),
    [all],
  );


  const recentCutoff = useMemo(() => new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString(), []);
  /*
   * "Added in the last day" — about when the GROUP joined the list, not when
   * anything was published to it.
   *
   * The two are easy to confuse on this screen because "פורסם לאחרונה" sits
   * right beside it, and they answer opposite questions: one is "where has my
   * content been going", the other is "what did I just add and have not set up
   * yet". Adding twenty groups in an evening and then trying to find them
   * among a hundred and twenty-three is the case this exists for.
   */
  const addedCutoff = useMemo(() => new Date(Date.now() - 86_400_000).toISOString(), []);

  const matchesStatus = useCallback(
    (g: SocialTarget) => {
      if (status === 'active') return g.enabled;
      if (status === 'paused') return !g.enabled;
      if (status === 'favorites') return Boolean(g.favorite);
      if (status === 'recent') return Boolean(g.last_published_at && g.last_published_at > recentCutoff);
      if (status === 'new') return Boolean(g.created_at && g.created_at > addedCutoff);
      if (status === 'blocked') return cannotPublishTo(g);
      return true;
    },
    [status, recentCutoff, addedCutoff],
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter(
      (g) =>
        matchesStatus(g) &&
        (!cityFilter || cityOf(g) === cityFilter) &&
        (!categoryFilter || (g.category || '') === categoryFilter) &&
        (!q || g.name.toLowerCase().includes(q) || g.url.toLowerCase().includes(q) || (g.category ?? '').toLowerCase().includes(q)),
    );
  }, [all, query, matchesStatus, cityFilter, categoryFilter, cityOf]);

  const cities = useMemo(() => sortCities(all.map(cityOf)), [all, cityOf]);
  const categories = useMemo(() => Array.from(new Set(all.map((g) => g.category).filter(Boolean) as string[])).sort((a, b) => a.localeCompare(b, 'he')), [all]);
  /*
   * HOW MANY GROUPS EACH CHIP STANDS FOR — counted once per list, not once
   * per render.
   *
   * These two numbers were computed inside the JSX, as
   * `cities.map((c) => ({ …, count: all.filter((g) => cityOf(g) === c).length }))`.
   * That is a full pass over every group for every city, and it ran on EVERY
   * render — including every keystroke in the search box, which re-renders
   * this component by design. At the owner's size (155 groups, ~30 cities,
   * and cityOf called on each) that is about five thousand comparisons per
   * letter typed, for two rows of chips whose numbers cannot change while he
   * is typing.
   *
   * One pass each now, and only when the list itself changes. The numbers are
   * identical — same predicate, same source, same order.
   */
  const cityCounts = useMemo(() => {
    const n = new Map<string, number>();
    for (const g of all) n.set(cityOf(g), (n.get(cityOf(g)) ?? 0) + 1);
    return n;
  }, [all, cityOf]);
  const categoryCounts = useMemo(() => {
    const n = new Map<string, number>();
    for (const g of all) n.set(g.category ?? '', (n.get(g.category ?? '') ?? 0) + 1);
    return n;
  }, [all]);
  /* Read off the name every render rather than stored: a group renamed in
     Facebook, or one a search found an hour ago, is counted without anything
     having to be re-scanned. See language.ts for the rule. */
  const russianAll = useMemo(() => russianNamed(all), [all]);
  const russianToFile = useMemo(() => needsRussianCategory(all), [all]);
  /* Only this slice is drawn; `visible` remains the real filtered set. */
  const page = useMemo(() => visible.slice(0, shown), [visible, shown]);

  /* A new filter means a new list, so start from the top again. */
  useEffect(() => {
    setShown(CHUNK);
  }, [query, cityFilter, categoryFilter, status]);

  const sections = useMemo(
    () =>
      cities
        .map((c) => {
          const inCity = visible.filter((g) => cityOf(g) === c);
          // items = what is drawn, ids = every match in this city, so the
          // "select all" here is not limited to what happens to be on screen.
          return { city: c, items: page.filter((g) => cityOf(g) === c), total: inCity.length, ids: inCity.map((g) => g.id) };
        })
        .filter((s) => s.items.length),
    [cities, page, visible, cityOf],
  );

  /* The groups the card and the chip both act on — one list, so the number
     on the chip and the number the button touches cannot disagree. */
  const blocked = useMemo(() => all.filter(cannotPublishTo), [all]);
  const blockedOn = useMemo(() => blocked.filter((g) => g.enabled), [blocked]);

  const statusCounts = useMemo(
    () => ({
      all: all.length,
      active: all.filter((g) => g.enabled).length,
      paused: all.filter((g) => !g.enabled).length,
      favorites: all.filter((g) => g.favorite).length,
      recent: all.filter((g) => g.last_published_at && g.last_published_at > recentCutoff).length,
      added: all.filter((g) => g.created_at && g.created_at > addedCutoff).length,
      /* From the SAME list the card acts on, not a second pass — the number
         on the chip and the number the button touches cannot disagree. */
      blocked: blocked.length,
    }),
    [all, blocked, recentCutoff, addedCutoff],
  );

  async function act(key: string, fn: () => Promise<unknown>, done?: string) {
    setBusy(key);
    setError(null);
    try {
      await fn();
      if (done) toast(done);
      await load();
    } catch (err) {
      toast(friendlyMessage(err, 'הפעולה נכשלה.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  /* A share link is a real answer here, just not a finished one — the worker
     follows it. Treating it as invalid meant rejecting the link Facebook's own
     app puts on the clipboard. */
  const parsed = parseGroupUrl(form.url);
  const pendingShare = parsed ? null : parseGroupShareUrl(form.url);
  const accepted = parsed ?? pendingShare;
  const toggleSelect = (id: string, on: boolean) => setSelected((s) => (on ? [...new Set([...s, id])] : s.filter((x) => x !== id)));

  /*
   * The overflow menu, in ONE visual language.
   *
   * Opened on a phone it was seven rows in three: a hairline ↗, a full-colour
   * 📊, a full-colour 📝, a hairline ☆, a tiny ⏸, a green 🔄 and a red 🗑 —
   * the emoji optically larger and heavier than the glyphs beside them, in
   * Apple's colours rather than the product's tokens. Every one of these had
   * an SVG equivalent sitting unused in icons.tsx.
   */
  const mk = 'h-4.5 w-4.5';

  function menuFor(g: SocialTarget) {
    return [
      { label: 'פתח את הקבוצה בפייסבוק', icon: <UsersIcon className={mk} />, onSelect: () => window.open(g.url, '_blank', 'noreferrer') },
      { label: 'פרופיל והיסטוריה', icon: <ChartIcon className={mk} />, onSelect: () => router.push(`/social/groups/${g.id}`) },
      { label: 'צור פוסט לקבוצה הזו', icon: <PencilIcon className={mk} />, onSelect: () => router.push(`/social/posts/new?targets=${g.id}`) },
      { label: 'שייך לעיר', icon: <MapPinIcon className={mk} />, onSelect: () => setCityFor([g.id]) },
      { label: g.favorite ? 'הסר מהמועדפות' : 'הוסף למועדפות', icon: <StarIcon className={mk} />, onSelect: () => act(`fav-${g.id}`, () => updateTarget(g.id, { favorite: !g.favorite })) },
      { label: g.enabled ? 'השהה קבוצה' : 'הפעל קבוצה', icon: g.enabled ? <PauseIcon className={mk} /> : <PlayIcon className={mk} />, onSelect: () => act(`on-${g.id}`, () => (g.enabled ? pauseTargets([g.id]).then((r) => toast(r.cancelled ? `הקבוצה הושהתה — ${counted(r.cancelled, 'פרסום אחד שהמתין בוטל', 'פרסומים שהמתינו בוטלו', 'שני פרסומים שהמתינו בוטלו')}` : 'הקבוצה הושהתה.')) : updateTarget(g.id, { enabled: true }).then(() => toast('הקבוצה הופעלה.')))) },
      /* The same request as before — it clears last_synced_at and the worker
         re-opens the group — but the visit now also reads whether this account
         can still post there, so the label says both things it does. */
      /* One group, deliberately: this is the call that wants a new cover as
         well, so it clears the stored one and the worker fetches it. */
      { label: 'רענן ובדוק קבוצה', icon: <RepeatIcon className={mk} />, onSelect: () => act(`sync-${g.id}`, () => requestGroupRefresh([g.id], { picture: true }), 'התוכנה במחשב תבדוק את הקבוצה כשתהיה פנויה.') },
      {
        label: 'הסר מהרשימה',
        icon: <TrashIcon className={mk} />,
        danger: true,
        onSelect: async () => {
          /*
           * This dialog used to say the opposite of what happens.
           *
           * "היסטוריית הפרסומים אליה נשמרת" — the publication history is kept.
           * It is not: social_queue.target_id is `on delete cascade`
           * (social-schema.sql:184) and the delete is a plain DELETE, so every
           * queue row for the group is destroyed, PUBLISHED rows included. An
           * owner tidying ten dead groups watched "פורסמו היום", the history
           * and every campaign total silently drop, with no undo and a
           * confirmation that had promised it could not happen.
           *
           * The wording below states the real cost and points at the action
           * that does what the owner usually meant.
           */
          const ok = await confirm.ask({
            title: `להסיר את "${g.name}"?`,
            body: DELETE_GROUP_WARNING,
            confirmLabel: 'הסר ומחק היסטוריה',
            danger: true,
          });
          if (ok) await act(`del-${g.id}`, () => bulkDeleteTargets([g.id]), 'הקבוצה הוסרה.');
        },
      },
    ];
  }

  /* Hebrew has no bare-numeral singular, so `${n} קבוצות` reads "1 קבוצות" —
     and 1 is the commonest value here. */
  const selectionLabel =
    selected.length === 0 ? 'לא נבחרו קבוצות' : selected.length === 1 ? 'נבחרה קבוצה אחת' : `נבחרו ${selected.length} קבוצות`;

  const bulkActions: MenuAction[] = [
    {
      label: `בחר את כל ${visible.length} התואמות`,
      icon: <UsersIcon className={mk} />,
      onSelect: () => setSelected(visible.map((g) => g.id)),
    },
    { label: 'נקה בחירה', icon: <CloseIcon className={mk} />, disabled: selected.length === 0, onSelect: () => setSelected([]) },
    { label: 'הפעל', icon: <PlayIcon className={mk} />, disabled: selected.length === 0, onSelect: () => act('bulk-on', () => bulkUpdateTargets(selected, { enabled: true }), 'הופעלו.') },
    { label: 'השהה', icon: <PauseIcon className={mk} />, disabled: selected.length === 0, onSelect: () => act('bulk-off', () => pauseTargets(selected).then((r) => toast(r.cancelled ? `הושהו — ${counted(r.cancelled, 'פרסום אחד שהמתין בוטל', 'פרסומים שהמתינו בוטלו', 'שני פרסומים שהמתינו בוטלו')}` : 'הושהו.'))) },
    { label: 'סמן כמועדפות', icon: <StarIcon className={mk} />, disabled: selected.length === 0, onSelect: () => act('bulk-fav', () => bulkUpdateTargets(selected, { favorite: true }), 'סומנו כמועדפות.') },
    { label: 'שייך לעיר', icon: <MapPinIcon className={mk} />, disabled: selected.length === 0, onSelect: () => setCityFor(selected) },
    { label: 'שייך לקטגוריה', icon: <TagIcon className={mk} />, disabled: selected.length === 0, onSelect: () => { setCategoryDraft(''); setCategoryOpen(true); } },
    {
      label: 'הסר מהרשימה',
      icon: <TrashIcon className={mk} />,
      danger: true,
      disabled: selected.length === 0,
      onSelect: async () => {
        const ok = await confirm.ask({
          title: selected.length === 1 ? 'להסיר קבוצה אחת?' : `להסיר ${selected.length} קבוצות?`,
          body: DELETE_GROUP_WARNING,
          confirmLabel: 'הסר ומחק היסטוריה',
          danger: true,
        });
        if (ok) await act('bulk-del', () => bulkDeleteTargets(selected).then(() => setSelected([])), 'הוסרו.');
      },
    },
  ];

  return (
    <SocialShell
      /* PULL DOWN TO RELOAD — the same loader this screen's own actions call. */
      onRefresh={load}
      title={t('קבוצות')}
      lede="היעדים שאליהם המערכת מפרסמת"
      headerAction={
        <div className="flex items-center gap-1.5">
          {/*
            "בדוק הכל" — asked for after the owner left a group on Facebook and
            the app went on counting it.

            It is requestGroupRefresh() with no ids, which is the call the
            per-group menu already makes: it clears last_synced_at and the
            worker re-opens each group, reads its name and picture as it always
            has, and now also reads whether this account can still post there.

            SLOW ON PURPOSE, and the pace is not this button's to set. The
            worker takes two groups per tick with four seconds between them,
            and only in a window where no publication is due — so a hundred
            groups are checked over an hour of idle time rather than in a burst
            of a hundred page loads, which is the shape of traffic that gets a
            Facebook account looked at. The toast says so instead of implying
            the list will change while they watch.
          */}
          <Button
            variant="secondary"
            busy={busy === 'recheck'}
            onClick={() =>
              act('recheck', () => requestGroupRefresh(), 'התוכנה במחשב תעבור על הקבוצות ותבדוק בכל אחת אם עדיין אפשר לפרסם. זה נעשה לאט, בין פרסומים.')
            }
          >
            {t('בדוק הכל')}
          </Button>
          <Button onClick={() => setAddOpen(true)}>{t('+ הוסף')}</Button>
        </div>
      }
    >
      {/* No pb-* here: the shell already reserves the tab bar's height plus the
          safe-area inset, and the selection bar has its own conditional
          spacer below. The 80px this used to add on top of both was half a
          card row of nothing on the screen the owner calls cramped. */}
      <div className="space-y-4">
        {error && <ErrorState message={error} onRetry={reload} />}
        {workerOnline === false && (
          <Notice tone="warn">
            {/* This used to end in `npm run social-worker` — a terminal command
                handed to a cleaning-business owner on a phone. The file below
                is the one they were given, and it is what the rest of the
                product already tells them to double-click. */}
            התוכנה שמפרסמת לקבוצות לא רצה כרגע, ולכן שום פרסום לקבוצה לא ייצא. במחשב שבו מותקנת המערכת, לחצו פעמיים על{' '}
            <code dir="ltr">start-worker.cmd</code> והשאירו את החלון פתוח.
          </Notice>
        )}

        {/*
          ─── 27.11.2026 · THE SYNC, AT THE TOP, WHERE HE LOOKS FOR IT ──────
          *
          *   "תוסיף כפתור למעלה במסך של הקבוצות, כפתור גדול ובולט שיעשה
          *    סנכרון בין הקבוצות שהצטרפתי אליהם ויוסיף אותם לרשימות כמו
          *    בתמונה השנייה."
          *
          * The same card, not a copy of it. MyGroupsCard is exported, holds
          * no state and performs no IO — the discover page already draws it
          * and two fixtures already call it as a plain function — so this is
          * a fourth call site and the component itself is untouched. A
          * second button written here would have been a second set of words
          * about one fact, and they drift.
          *
          * ABOVE THE TABS AND NOT IN THE HEADER. The header already carries
          * "בדוק הכל" and "+ הוסף", and a third control there is neither big
          * nor prominent on a 375px phone. Here it is full width, it is the
          * first thing under the title, and it is on every tab — the list he
          * is syncing INTO is the one behind all three.
          *
          * AND NOT NAMED "בדוק". The header's "בדוק הכל" re-opens groups the
          * list ALREADY has to re-read their name and picture; this one asks
          * Facebook which groups he is in. Two different jobs, and the one
          * thing that must not happen is two buttons a tap apart promising
          * the same thing in two words.
        */}
        <MyGroupsCard
          joined={joined}
          missing={joinedMissing}
          scanning={scanning}
          busy={busy === 'joined'}
          onScan={() => void syncJoined()}
          onAdopt={() => void adoptMissingNow()}
          onHide={(row) => void hideJoinedRow(row)}
          busyId={busy}
          pictures={targetPics}
        />

        <SegmentedControl
          variant="tabs"
          label={t('תצוגת קבוצות')}
          value={tabShown}
          onChange={pickTab}
          options={[
            /* No count on this one: the catalog's own header line carries it,
               from the database, and a second copy here would be a second
               number to keep true. */
            { value: 'catalog' as const, label: t('מאגר ארצי') },
            { value: 'mine' as const, label: t('הקבוצות שלי'), count: groups ? statusCounts.all : undefined },
          ]}
        />

        {/*
          THE NATIONAL CATALOG — a reader, and nothing else.
          Opening this tab runs one indexed SELECT. No command is queued, no
          browser wakes up, nothing is scanned. See GroupCatalog.tsx.
        */}
        {tab === 'catalog' && (
          <GroupCatalog
            busy={busy === 'adopt'}
            /*
             * NOT act(), and that is the point: act() swallows the failure
             * into a toast, so it can never tell the catalog whether to keep
             * the owner's selection. This returns the answer.
             */
            onAdd={async (picked) => {
              setBusy('adopt');
              setError(null);
              try {
                const r = await adoptCatalogGroups(picked);
                /* THE SENTENCE IS WHAT HAPPENED, not a cheerful round number:
                   what was added, what he already had, and — kept apart —
                   what was refused. */
                toast(
                  [
                    r.added ? `${r.added} קבוצות נוספו` : '',
                    r.existed ? `${r.existed} כבר היו ברשימה` : '',
                    r.failed ? `${r.failed} נכשלו` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'לא נוספה אף קבוצה.',
                  r.failed && !r.added ? 'error' : 'success',
                );
                await load();
                /* Nothing landed and nothing was already there — so the
                   selection stays on screen to try again with. */
                return r.added + r.existed > 0;
              } catch (err) {
                toast(friendlyMessage(err, 'ההוספה נכשלה.'), 'error');
                return false;
              } finally {
                setBusy(null);
              }
            }}
            joining={busy === 'join-catalog'}
            joinProgress={joinProgress}
            /*
             * ─── 26.11.2026 · "תוסיף שיהיה אופציה להוסיף את הקבוצות האלה
             *     בפייסבוק ושיתחבר לבד בפעם אחת כל מה שאני מסמן" ──────────
             *
             * The engine for this already existed and was wired to one screen
             * only: גילוי קבוצות. Nothing new opens a browser here — this
             * sends the same 'join' command, to the same worker branch, into
             * the same paced loop. What is new is that the national catalog
             * can start it, which is where he is actually standing when he
             * finds groups he is not in.
             *
             * NOT act(), for the same reason onAdd above is not: the catalog
             * needs the boolean to decide whether to keep his selection.
             */
            onJoin={async (picked) => {
              if (!picked.length) return false;
              /*
               * THE ONE PRECONDITION THE SCREEN CAN CHECK. The command would
               * sit in the queue for ever against a machine that is not
               * running, and the owner would be watching a bar that never
               * moves. Said before the dialog, not after it.
               */
              if (workerOnline === false) {
                toast('התוכנה במחשב לא פועלת, ולכן אי אפשר להצטרף לקבוצות.', 'error');
                return false;
              }
              const take = Math.min(picked.length, JOIN_RUN_CAP);
              const ok = await confirm.ask({
                title: `להצטרף ל-${take} קבוצות?`,
                body:
                  `התוכנה תפתח קבוצה אחרי קבוצה ותלחץ "הצטרפות" — לאט, עם הפסקה של דקה עד שתיים בין אחת לשנייה, ` +
                  `כדי שפייסבוק לא יחסום את החשבון. זה ייקח בערך ${Math.max(1, Math.round(take * 1.5))} דקות והכל ירוץ ברקע.\n\n` +
                  `קבוצה שמבקשת לענות על שאלות הצטרפות — נדלג עליה ותענה בעצמך. אם פייסבוק יגביל, נעצור מיד.` +
                  (picked.length > JOIN_RUN_CAP ? `\n\n${JOIN_RUN_CAP} זו המכסה לריצה אחת — הרץ שוב להמשך.` : '') +
                  /* The sentence that stops the next question. Joining and
                     listing are two different acts on this screen and the bar
                     now has a button for each; a group he joins today is not
                     published to until he adds it. */
                  `\n\nההצטרפות לא מוסיפה אותן לרשימת הפרסום — אחרי שתתקבל, סמנו אותן ולחצו "הוסף לקבוצות שלי".`,
                confirmLabel: 'התחל',
              });
              if (!ok) return false;
              setBusy('join-catalog');
              setError(null);
              try {
                const { id } = await startJoinGroups(workerId, picked.map((g) => g.url));
                /*
                 * WATCHED, not fired and forgotten. The run is paced at a
                 * minute to two per group on purpose, so without a line on
                 * screen the owner has no way to tell a careful run from a
                 * dead one — and the first thing he would do is press again.
                 * joinRunLine is the discovery screen's own sentence, so one
                 * run reads identically wherever it was started from.
                 */
                const until = Date.now() + JOIN_WATCH_MS;
                let ended: { status: string; result: string | null } | null = null;
                while (Date.now() < until) {
                  await new Promise((done) => setTimeout(done, 4_000));
                  const row = await readJoinRun(id).catch(() => null);
                  const live = joinProgressUsable(row?.progress ?? null, Date.now()) ? (row?.progress ?? null) : null;
                  setJoinProgress(live ? joinRunLine(live.done, live.total) : null);
                  if (row?.status === 'done' || row?.status === 'failed') {
                    ended = { status: row.status, result: row.result ?? null };
                    break;
                  }
                }
                /* NOT A FAILURE. The command is still in the queue and the
                   machine is still working through it — a screen that stops
                   watching must say exactly that. */
                if (!ended) {
                  toast('ההצטרפות ממשיכה לרוץ במחשב. אפשר לחזור למסך הזה מאוחר יותר.', 'info');
                } else {
                  toast(
                    ended.result || (ended.status === 'failed' ? 'ההצטרפות נכשלה.' : 'ההצטרפות הסתיימה.'),
                    ended.status === 'failed' ? 'error' : 'success',
                  );
                }
                await load();
                return true;
              } catch (err) {
                toast(friendlyMessage(err, 'לא הצלחנו להתחיל את ההצטרפות.'), 'error');
                return false;
              } finally {
                setBusy(null);
                setJoinProgress(null);
              }
            }}
          />
        )}

        {tab !== 'catalog' && (
          <>

        {/*
          גילוי קבוצות — THE WAY IN, and it is here rather than in the header.

          The header already carries "בדוק הכל" and "+ הוסף"; a third button
          beside them does not fit a 375px phone without one of the three
          wrapping under the title. This is one 56px row instead, at the top of
          the screen whose whole subject it is — "הוסף" is for a link he
          already has, this is for the ones he does not.

          Nothing else on this screen changes.
        */}
        <Link
          href="/social/discover"
          className={`${CARD} flex min-h-11 items-center gap-3 px-3 py-2.5 transition-colors hover:bg-ink-800`}
        >
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-400/12">
            <SearchIcon aria-hidden className="h-5 w-5 text-brand-400" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-extrabold text-mist-100">{t('גילוי קבוצות')}</span>
            <span className="block truncate text-xs text-mist-500">{t('חפשו עיר או נושא וראו אילו קבוצות קיימות')}</span>
          </span>
          <ChevronIcon aria-hidden className="h-4 w-4 shrink-0 text-mist-500 rtl:rotate-180" />
        </Link>

        {/*
          THE RUSSIAN-LANGUAGE GROUPS, FILED IN ONE TAP.

          "תוסיף קטגוריה של קבוצות דוברי רוסית ותמיין לי אותם." The category is
          the product's own — the same free-text field the "שייך לקטגוריה"
          sheet writes and the same chip row filters by — so once this is
          pressed nothing here is special any more: they are a category like
          any other, and it can be renamed or undone from the same menu.

          IT ONLY APPEARS WHEN THERE IS SOMETHING TO DO. Groups already filed
          under something are not counted and not touched, so the card goes
          away when the list is sorted and comes back by itself when a search
          adds Russian-named groups later.
        */}
        {groups && russianToFile.length > 0 && (
          <Card padded={false} className="px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-extrabold text-mist-100">
                  {russianToFile.length === 1 ? 'קבוצה אחת ששמה כתוב ברוסית' : `${russianToFile.length} קבוצות ששמן כתוב ברוסית`}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-mist-500">
                  נסווג אותן כ"{RUSSIAN_CATEGORY}" ואז אפשר לסנן אליהן בשורת הקטגוריות.
                  {russianAll.length > russianToFile.length && ` ${russianAll.length - russianToFile.length} כבר מסווגות ולא ייגעו.`}
                </p>
              </div>
              <Button
                variant="secondary"
                busy={busy === 'bulk-ru'}
                className="shrink-0 whitespace-nowrap"
                onClick={() =>
                  act(
                    'bulk-ru',
                    () => bulkUpdateTargets(russianToFile.map((g) => g.id), { category: RUSSIAN_CATEGORY }),
                    `${russianToFile.length} קבוצות סווגו כ"${RUSSIAN_CATEGORY}".`,
                  )
                }
              >
                <TagIcon className="h-4 w-4" />
                סווג אותן
              </Button>
            </div>
          </Card>
        )}

        {/*
          ───── THE GROUPS THERE IS NO POINT PUBLISHING TO ────────────────

          "תוסיף קטגוריה חדשה בקבוצות של הקבוצות שלא ניתן לפרסם בהם ותציע לי
           בתוך הקטגוריה הזאת גם למחוק אותם."

          TWO BUTTONS, AND THE ORDER IS THE POINT. Switching off is the primary
          one because it is the reversible one: the same switch on the card puts
          a group back, and the queue history stays. Deleting is secondary and
          goes through the same warning the bulk bar uses, because it takes the
          group's whole publication history with it — which is also the only
          evidence of WHY it was in here.

          IT NAMES THE ONES IT WILL NOT TOUCH. The count on the buttons is the
          groups still switched ON; any already off are left alone and said out
          loud, so pressing twice cannot read as "it did nothing".

          AND IT LINKS TO THE LIST RATHER THAN HIDING IT. The owner verified
          these by hand once already — the card's job is to get him to the
          filtered list, not to be trusted instead of it.
        */}
        {groups && blocked.length > 0 && (
          <Card padded={false} className="px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-extrabold text-mist-100">
                  {blocked.length === 1 ? 'קבוצה אחת שלא ניתן לפרסם בה' : `${blocked.length} קבוצות שלא ניתן לפרסם בהן`}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-mist-500">
                  אף פרסום לא עלה מהן מעום, והניסיון האחרון נכשל — בדרוך כלל קבוצות מכירת פריטים,
                  שבהן פייסבוק מחליפה את תיבת הכתיבה במסלול של העלאת פריט.{' '}
                  <button type="button" className="font-bold text-brand-400 underline" onClick={showBlocked}>
                    {t('הצג אותן')}
                  </button>
                  {/* AND THIS SENTENCE USED TO SAY "ולא ייגעו", which stopped
                      being true the moment the switch started clearing the
                      queue: an already-paused group may still be holding
                      waiting publications, and this button is the only way to
                      cancel them. */}
                  {blockedOn.length < blocked.length && ` ${blocked.length - blockedOn.length} כבר מושהות — יישארו כאלה, ואם נשארו להן פרסומים בתור הם יבוטלו.`}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <Button
                  variant="secondary"
                  busy={busy === 'blocked-off'}
                  className="shrink-0 whitespace-nowrap"
                  onClick={() =>
                    act(
                      'blocked-off',
                      /* THE WHOLE LIST, not only the ones still on. Calling
                         this on a group that is already off is the repair
                         path for every group switched off before the switch
                         cleared the queue — and the only one he has. */
                      () => pauseTargets(blocked.map((g) => g.id)).then((r) =>
                        toast(
                          r.cancelled
                            ? `${blocked.length} קבוצות הושהו — ${counted(r.cancelled, 'פרסום אחד שהמתין בוטל', 'פרסומים שהמתינו בוטלו', 'שני פרסומים שהמתינו בוטלו')}`
                            : `${blocked.length} קבוצות הושהו — לא נותרו פרסומים ממתינים אליהן.`,
                        ),
                      ),
                    )
                  }
                >
                  <PauseIcon className="h-4 w-4" />
                  {blocked.length > 1 ? `השהה את ${blocked.length}` : 'השהה אותה'}
                </Button>
                <Button
                  variant="danger"
                  busy={busy === 'blocked-del'}
                  className="shrink-0 whitespace-nowrap"
                  onClick={async () => {
                    const ok = await confirm.ask({
                      title: blocked.length === 1 ? 'למחוק קבוצה אחת?' : `למחוק ${blocked.length} קבוצות?`,
                      body: DELETE_GROUP_WARNING,
                      confirmLabel: 'מחק ומחק היסטוריה',
                      danger: true,
                    });
                    if (ok) await act('blocked-del', () => bulkDeleteTargets(blocked.map((g) => g.id)).then(() => setSelected([])), 'נמחקו.');
                  }}
                >
                  <TrashIcon className="h-4 w-4" />
                  {blocked.length > 1 ? `מחק את ${blocked.length}` : 'מחק אותה'}
                </Button>
              </div>
            </div>
          </Card>
        )}

        {/*
          Search + the filter dimensions, at about half the height they cost
          before.

          The input itself is untouched on purpose: min-h-11 is the tap floor
          and its text-base is what stops iOS Safari zooming the whole page
          when it is focused, so "slightly shorter" is bought from the card
          around it (p-3 → px-3 py-2.5) and from the rows below, not from the
          field. The three chip rows used to be `track` SegmentedControls —
          48px each, wrapping to 96 when a city list was long — sharing ONE
          horizontal scroller, so dragging the status chips dragged the city
          chips with them. Each is now its own 44px `chips` row with its own
          scroll.
        */}
        <Card padded={false} className="px-3 py-2.5">
          <input
            className={inputClass}
            placeholder={t('חיפוש קבוצה…')}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t('חיפוש קבוצה')}
          />
          <div className="mt-2 space-y-1.5">
            <SegmentedControl
              variant="chips"
              label={t('סטטוס')}
              value={status}
              onChange={setStatus}
              /* Counts omitted, not zeroed, until the list is known — these
                 chips render above the skeleton, so offline the owner was
                 shown "הכל 0 · פעילות 0 · ⭐ 0" for a database holding 42
                 groups. And the favourites chip was labelled with a bare ⭐,
                 whose entire accessible name was the emoji: VoiceOver read
                 the filter out as "white medium star". */
              options={[
                { value: 'all', label: 'הכל', count: groups ? statusCounts.all : undefined },
                /*
                 * SECOND, NOT LAST — and that is a bug fix, not a preference.
                 *
                 * This row scrolls sideways and does not scroll itself to the
                 * selected chip (SegmentedControl has no scrollIntoView). Put
                 * last, the chip sat past the right edge on a phone: pressing
                 * "הצג אותן" selected a chip the owner could not see, in a
                 * list he could not see either. Beside "הכל" it is the first
                 * thing in reach, which is also where a count of groups that
                 * can never publish belongs.
                 *
                 * STILL ONLY WHEN THERE IS ONE: "לא ניתן לפרסם 0" on a
                 * healthy account is a worry with nothing behind it.
                 */
                ...(groups && statusCounts.blocked > 0
                  ? [{ value: 'blocked' as const, label: 'לא ניתן לפרסם', count: statusCounts.blocked }]
                  : []),
                { value: 'active', label: 'פעילות', count: groups ? statusCounts.active : undefined },
                /* Kept APART from "פורסם לאחרונה" rather than beside it. The
                   two read alike and answer opposite questions — one is where
                   the content went, the other is what was just added and not
                   set up yet — and two chips a tap apart is how you end up
                   looking at the wrong list without noticing. */
                { value: 'new', label: 'נוסף לאחרונה', count: groups ? statusCounts.added : undefined },
                { value: 'favorites', label: 'מועדפות', count: groups ? statusCounts.favorites : undefined },
                { value: 'recent', label: 'פורסם לאחרונה', count: groups ? statusCounts.recent : undefined },
                { value: 'paused', label: 'מושהות', count: groups ? statusCounts.paused : undefined },
              ]}
            />
            <SegmentedControl
              variant="chips"
              label={t('עיר')}
              value={cityFilter}
              onChange={setCityFilter}
              options={[{ value: '', label: 'כל הערים' }, ...cities.map((c) => ({ value: c, label: c, count: cityCounts.get(c) ?? 0 }))]}
            />
            {categories.length > 0 && (
              <SegmentedControl
                variant="chips"
                label={t('קטגוריה')}
                value={categoryFilter}
                onChange={setCategoryFilter}
                options={[{ value: '', label: 'כל הקטגוריות' }, ...categories.map((c) => ({ value: c, label: c, count: categoryCounts.get(c) ?? 0 }))]}
              />
            )}
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            {/* The one door into selection mode, and the one door out of it.
                "בחר את כל …" used to live here and claimed to select what was
                "מוצגות" while selecting every match — it has moved into the
                selection bar's menu, where it is only reachable once picking
                has actually started, and it says what it does. */}
            <button
              type="button"
              aria-pressed={picking}
              onClick={() => (picking ? exitPicking() : setPicking(true))}
              className={`inline-flex min-h-11 shrink-0 items-center rounded-full px-3.5 text-xs font-bold transition-colors ${
                picking ? 'bg-brand-500 text-on-brand' : 'bg-ink-800 text-mist-300'
              }`}
            >
              {picking ? 'סיום בחירה' : 'בחר'}
            </button>
            <SegmentedControl
              variant="chips"
              label={t('תצוגה')}
              value={view}
              onChange={setView}
              options={[
                { value: 'grid', label: 'משבצות' },
                { value: 'list', label: 'רשימה' },
              ]}
            />
          </div>
        </Card>

        {groups === null && !error && (
          <Card>
            <SkeletonList rows={5} />
          </Card>
        )}

        {groups && all.length === 0 && (
          <EmptyState
            icon={<UsersIcon className="h-5 w-5" />}
            title={t('אין עדיין קבוצות')}
            description="הדביקו קישור לקבוצת פייסבוק שאתם חברים בה ומותר לכם לפרסם בה. אפשר גם להדביק עשרות קישורים בבת אחת."
            action={<Button onClick={() => setAddOpen(true)}>{t('הוסף קבוצה ראשונה')}</Button>}
          />
        )}

        {groups && all.length > 0 && visible.length === 0 && (
          <EmptyState
            icon={<SearchIcon className="h-5 w-5" />}
            title={t('אין קבוצות שמתאימות לסינון')}
            description="נסו לנקות את החיפוש או לבחור 'הכל'."
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  setQuery('');
                  setStatus('all');
                  setCityFilter('');
                  setCategoryFilter('');
                }}
              >
                {t('נקה סינון')}
              </Button>
            }
          />
        )}

        <div ref={resultsRef} className="scroll-mt-20" />
        {visible.length > 0 && view === 'grid' && (
          <div className="space-y-5">
            {sections.map((section) => {
              const ids = section.ids;
              const allOn = ids.every((id) => selected.includes(id));
              return (
                <section key={section.city}>
                  <header className="mb-2 flex items-center justify-between gap-2">
                    {/* The bracketed figure used to be every match in this city
                        while the grid under it held only the ones on the
                        current page — the owner counted 8 tiles under "(29)"
                        and had no way to tell which number was lying. It now
                        says both, and only when they differ. */}
                    <h3 className="text-base font-extrabold text-mist-100">
                      {section.city}{' '}
                      <span className="text-sm font-semibold text-mist-500">
                        ({section.items.length < section.total ? `${section.items.length} מתוך ${section.total}` : section.total})
                      </span>
                    </h3>
                    {picking && (
                      <button
                        type="button"
                        className="min-h-11 shrink-0 text-xs font-bold text-brand-400"
                        onClick={() => setSelected((s) => (allOn ? s.filter((id) => !ids.includes(id)) : [...new Set([...s, ...ids])]))}
                      >
                        {allOn ? 'בטל בחירה' : `בחר את כל ${section.total}`}
                      </button>
                    )}
                  </header>
                  {/* Four across a phone, which is what the owner asked for and what the
                      card was resized to fit: ~80px each at 375px. */}
                  <ul className="grid grid-cols-4 gap-2 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 xl:grid-cols-10 [&>*]:min-w-0">
                    {section.items.map((g) => (
                      <GroupCard
                        key={g.id}
                        group={g}
                        selectionMode={picking}
                        selected={selected.includes(g.id)}
                        onSelect={(on) => toggleSelect(g.id, on)}
                        actions={menuFor(g)}
                        nextAt={nextByTarget[g.id]}
                        cityLabel={cityOf(g)}
                      />
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )}

        {visible.length > 0 && view === 'list' && (
          <Card padded={false}>
            <ul className="divide-y divide-ink-700">
              {page.map((g) => (
                <li key={g.id} className="flex items-center gap-2.5 px-3 py-2.5">
                  {/* The bare 20px input was the one control on this screen a
                      thumb genuinely missed; the label around it is the 44px
                      target every other checkbox in the module already has.
                      Like the card's, it exists only while picking. */}
                  {picking && (
                    <label className="grid h-11 w-11 shrink-0 cursor-pointer place-items-center">
                      <input
                        type="checkbox"
                        aria-label={`בחר את ${keep(g.name)}`}
                        checked={selected.includes(g.id)}
                        onChange={(e) => toggleSelect(g.id, e.target.checked)}
                        className="h-5 w-5 accent-brand-300"
                      />
                    </label>
                  )}
                  <Link href={`/social/groups/${g.id}`} className="flex min-w-0 grow items-center gap-2.5">
                    <TargetAvatar name={g.name} imageUrl={g.image_url} channel={g.channel} size={40} />
                    <div className="min-w-0">
                      {/* line-clamp-2, matching the card: switching views used
                          to change how much of a group's name was readable. */}
                      <p dir="auto" className={`line-clamp-2 text-sm font-bold ${g.enabled ? 'text-mist-100' : 'text-mist-500'}`}>
                        {g.favorite && <StarIcon aria-hidden className="me-1 inline h-3.5 w-3.5 align-[-0.15em] text-warning-400" fill="currentColor" />}
                        <span data-no-translate>{g.name}</span>
                      </p>
                      {/* The reason it is off, where the eye already is. A
                          group that switched itself off with no explanation is
                          a group the owner switches back on and watches fail
                          again. */}
                      {g.last_status === 'left' && !g.enabled ? (
                        <p dir="auto" className="truncate text-[11px] font-bold text-warning-400">
                          {t('אי אפשר לפרסם בקבוצה הזו — כנראה יצאתם ממנה')}
                        </p>
                      ) : (
                        <p dir="auto" className="truncate text-[11px] text-mist-500">
                          {cityOf(g)}
                          {g.category ? ` · ${g.category}` : ''} · {g.last_published_at ? `פורסם ${formatDayMonthHe(g.last_published_at)}` : 'טרם פורסם'}
                        </p>
                      )}
                    </div>
                  </Link>
                  {/*
                    THE SWITCH HERE GOES THROUGH pauseTargets TOO, and it did
                    not at first. The card menu and the bulk bar were changed
                    together and this one was missed — so a group switched off
                    from the LIST kept its waiting publications and went on
                    being counted, which is the exact complaint the change was
                    made to answer. One capability, one function, three places
                    that reach it.
                  */}
                  <Toggle
                    checked={g.enabled}
                    onChange={(v) =>
                      act(`on-${g.id}`, () =>
                        v
                          ? updateTarget(g.id, { enabled: true })
                          : pauseTargets([g.id]).then((r) => {
                              if (r.cancelled) toast(`הקבוצה הושהתה — ${counted(r.cancelled, 'פרסום אחד שהמתין בוטל', 'פרסומים שהמתינו בוטלו', 'שני פרסומים שהמתינו בוטלו')}`);
                            }),
                      )
                    }
                    label={`הפעל את ${keep(g.name)}`}
                  />
                  {/*
                    ───── THE QUICK REMOVE, AND WHY IT IS ONLY HERE ────────────

                    "בכרטיסיה של הקבוצות תוסיף אופציה מהירה להסיר קבוצה" — 07.11.2026,
                    asked while looking at the GRID. It cannot go there, and
                    the reason is measured rather than felt: GroupCard.tsx
                    carries "ONE control in the corners, not two — this is
                    arithmetic, not taste". Four cards across a 375px phone is
                    ~80px each; two 44px hit boxes in opposite corners need 88,
                    so they overlapped and whichever sat on top ate the other's
                    taps. That is why the favourite toggle was taken off the
                    card face in the first place. A second corner button would
                    re-create exactly that bug.

                    A list row is full width and has the room, so this is where
                    the one-tap version lives. In the grid the same action is
                    one tap deeper, in the card's menu, where it is last and
                    marked destructive — which is where a delete belongs.

                    IT ASKS FIRST, with the same warning the bulk bar uses: a
                    delete takes the group's whole publication history, and
                    unlike a pause there is nothing to switch back on.
                  */}
                  <button
                    type="button"
                    aria-label={`הסר את ${keep(g.name)}`}
                    title={t('הסר מהרשימה')}
                    disabled={busy === `del-${g.id}`}
                    className="grid h-11 w-11 shrink-0 place-items-center rounded-xl text-mist-500 transition-colors hover:bg-error-400/10 hover:text-error-400 disabled:opacity-50"
                    onClick={async () => {
                      const ok = await confirm.ask({
                        title: `להסיר את "${g.name}"?`,
                        body: DELETE_GROUP_WARNING,
                        confirmLabel: 'הסר ומחק היסטוריה',
                        danger: true,
                      });
                      if (ok) await act(`del-${g.id}`, () => deleteTarget(g.id), 'הקבוצה הוסרה.');
                    }}
                  >
                    <TrashIcon className="h-4.5 w-4.5" />
                  </button>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {/* The rest of the matches are one tap away. The count is of the real
            filtered set, so it says how many are actually left. */}
        {visible.length > page.length && (
          <div className="flex flex-col items-center gap-1.5 pt-1">
            <Button variant="secondary" onClick={() => setShown((n) => n + CHUNK)}>
              הצג עוד {Math.min(CHUNK, visible.length - page.length)}
            </Button>
            <p className="text-[11px] text-mist-500">
              מוצגות {page.length} מתוך {visible.length}. הסינון והבחירה עובדים על כולן.
            </p>
          </div>
        )}
          </>
        )}
      </div>

      {/* The bar is 64px on one row now, so the spacer is one height instead of
          two guesses. It is present exactly while the bar is. */}
      {picking && <div aria-hidden className="h-24" />}

      {/* Selection bar: fixed above the tab bar, so it is reachable with a thumb.
          data-overlay keeps the page's entrance animation off it — that animation
          sets a transform, and a transformed element is the containing block for
          anything positioned fixed inside it.

          It used to carry eight controls in a flex-wrap row that collapsed to
          three lines on a phone and needed a 160px spacer under the list. One
          primary action and one way out stay on the bar; everything else — the
          two select-alls, enable, pause, favourite, category and the
          destructive remove, all of them still here — moved into the "⋯",
          which is the same sheet the cards use and gives every one of them a
          Hebrew name (the favourite action's whole accessible name used to be
          "⭐", read out as "white medium star"). */}
      {picking && (
        <div data-overlay className="fixed inset-x-0 bottom-[calc(4.5rem+var(--safe-b))] z-40 px-3 md:bottom-4">
          <div className={`mx-auto flex max-w-3xl items-center gap-2 p-2.5 ${CARD_ELEVATED}`}>
            <Badge tone="brand">{selectionLabel}</Badge>
            {selected.length > 0 && <ButtonLink href={`/social/posts/new?targets=${selected.join(',')}`}>{t('צור פוסט')}</ButtonLink>}
            <OverflowMenu label={t('פעולות על הבחירה')} actions={bulkActions} />
            <button type="button" className="ms-auto min-h-11 shrink-0 px-3 text-xs font-bold text-mist-500" onClick={exitPicking}>
              {t('בטל')}
            </button>
          </div>
        </div>
      )}

      {/*
        CITY ASSIGNMENT — one tap per group, or one tap for fifty.

        detectCity() reads the group's NAME, and 57 of these groups are named
        things it cannot read, so they all pile into "אחר" and the owner has no
        way to sort them. This is that way: the cities already in use plus the
        ones the detector knows, as buttons — no typing for the common case,
        and a free field for a city nobody has used yet.

        It writes `city`, which is what cityOf() prefers over the guess, so the
        group moves into its section and the card's chip turns brand-coloured
        the moment this closes.
      */}
      <Sheet
        open={cityFor !== null}
        onClose={() => setCityFor(null)}
        title={cityFor?.length === 1 ? 'שיוך לעיר' : `שיוך לעיר של ${cityFor?.length ?? 0} קבוצות`}
      >
        <p className="mb-3 text-sm text-mist-500">
          {cityFor?.length === 1
            ? 'בחרו עיר לקבוצה הזו. הקבוצה תעבור לקטע של אותה עיר, והסינון לפי עיר יכלול אותה.'
            : 'בחרו עיר לכל הקבוצות שסימנתם. הן יעברו לקטע של אותה עיר יחד.'}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {cityChoices.map((c) => (
            <button
              key={c}
              type="button"
              disabled={busy === 'bulk-city'}
              onClick={() => {
                const ids = cityFor ?? [];
                setCityFor(null);
                act('bulk-city', () => bulkUpdateTargets(ids, { city: c }), ids.length === 1 ? `שויכה ל${c}.` : `${ids.length} קבוצות שויכו ל${c}.`);
              }}
              className="min-h-11 rounded-xl bg-ink-800 px-3.5 text-sm font-bold text-mist-100 transition-colors hover:bg-ink-700 disabled:opacity-50"
            >
              <span dir="auto">{c}</span>
            </button>
          ))}
        </div>

        <div className="mt-4 border-t border-ink-700 pt-4">
          <Field label={t('עיר אחרת')} hint={t('נשמרת ותופיע ברשימה למעלה בפעם הבאה.')}>
            <input
              className={inputClass}
              value={cityDraft}
              onChange={(e) => setCityDraft(e.target.value)}
              placeholder={t('שם העיר')}
            />
          </Field>
          <Button
            className="mt-2 w-full"
            size="lg"
            disabled={!cityDraft.trim()}
            busy={busy === 'bulk-city'}
            onClick={() => {
              const ids = cityFor ?? [];
              const c = cityDraft.trim();
              setCityFor(null);
              setCityDraft('');
              act('bulk-city', () => bulkUpdateTargets(ids, { city: c }), ids.length === 1 ? `שויכה ל${c}.` : `${ids.length} קבוצות שויכו ל${c}.`);
            }}
          >
            {t('שמור עיר')}
          </Button>
          {/* Clearing it is not the same as choosing "אחר": it hands the group
              back to the detector, which is the right answer when a city was
              set by mistake on a group whose name does say where it is. */}
          <button
            type="button"
            className="mt-2 min-h-11 w-full text-xs font-bold text-mist-500 underline"
            onClick={() => {
              const ids = cityFor ?? [];
              setCityFor(null);
              act('bulk-city', () => bulkUpdateTargets(ids, { city: '' }), 'השיוך נוקה — העיר תיקבע לפי שם הקבוצה.');
            }}
          >
            {t('נקה שיוך וחזור לזיהוי לפי השם')}
          </button>
        </div>
      </Sheet>

      {/* Category assignment for the whole selection. */}
      <Sheet
        open={categoryOpen}
        onClose={() => setCategoryOpen(false)}
        /* The same ל-/ל split the rest of this file already uses: "קטגוריה
           לקבוצה אחת", never "קטגוריה ל-1 קבוצות". */
        title={selected.length === 1 ? 'קטגוריה לקבוצה אחת' : `קטגוריה ל-${selected.length} קבוצות`}
        footer={
          <Button
            size="lg"
            className="w-full"
            busy={busy === 'bulk-cat'}
            onClick={() => {
              setCategoryOpen(false);
              act('bulk-cat', () => bulkUpdateTargets(selected, { category: categoryDraft.trim() }), categoryDraft.trim() ? `סווגו כ-"${categoryDraft.trim()}".` : 'הקטגוריה נוקתה.');
            }}
          >
            {t('שמור')}
          </Button>
        }
      >
        <Field label={t('שם הקטגוריה')} hint={t('למשל: לוחות מכירה, קהילתי, יד שנייה. השאירו ריק כדי לנקות.')}>
          <input className={inputClass} value={categoryDraft} onChange={(e) => setCategoryDraft(e.target.value)} list="group-categories" />
          <datalist id="group-categories">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>
        {categories.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {categories.map((c) => (
              <button key={c} type="button" onClick={() => setCategoryDraft(c)} className="min-h-11 rounded-full bg-ink-800 px-3 text-xs font-bold text-mist-300">
                {c}
              </button>
            ))}
          </div>
        )}
      </Sheet>

      {/* Adding groups: one link, or a whole list pasted at once. */}

      <Sheet open={addOpen} onClose={() => setAddOpen(false)} title={t('הוספת קבוצות')} size="lg">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!accepted) {
              toast('כתובת לא תקינה — צריך קישור לקבוצה מפייסבוק.', 'error');
              return;
            }
            act('add', () => addGroup(form).then(() => setForm({ url: '', name: '' })), 'הקבוצה נוספה. השם והתמונה יימשכו מפייסבוק אוטומטית.');
          }}
        >
          <Field
            label={t('קישור לקבוצה')}
            hint={
              parsed
                ? `זוהה: ${parsed.externalId}`
                : pendingShare
                  ? 'קישור שיתוף — התוכנה במחשב תפתח אותו ותזהה את הקבוצה'
                  : 'facebook.com/groups/… או קישור שיתוף מהאפליקציה'
            }
          >
            <input className={inputClass} dir="ltr" inputMode="url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://www.facebook.com/groups/…" />
          </Field>
          <Field label={t('שם (רשות)')}>
            <input className={inputClass} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder={t('באר שבע ביחד')} />
          </Field>
          <Button type="submit" size="lg" className="w-full" busy={busy === 'add'} disabled={!accepted}>
            {t('הוסף קבוצה')}
          </Button>
        </form>

        <div className="mt-5 border-t border-ink-700 pt-4">
          <p className="mb-2 text-sm font-extrabold text-mist-100">{t('הוספה של הרבה קבוצות')}</p>
          {/* No text-sm: it beats inputClass's text-base (Tailwind orders
              .text-sm after .text-base, so className order does not decide it)
              and lands the box at 14px, which is what makes iOS Safari zoom the
              whole page the moment this is tapped. font-mono is the part that
              was wanted here; the 16px floor stays. */}
          <textarea
            className={`${inputClass} min-h-32 font-mono`}
            dir="ltr"
            placeholder={'קישור בכל שורה:\nhttps://www.facebook.com/groups/…\nhttps://www.facebook.com/groups/…'}
            value={bulk}
            onChange={(e) => setBulk(e.target.value)}
          />
          <Button
            className="mt-2 w-full"
            size="lg"
            busy={busy === 'bulk'}
            onClick={() =>
              act('bulk', async () => {
                const lines = bulk.split(/\s+/).map((l) => l.trim()).filter(Boolean);
                let added = 0;
                const failed: string[] = [];
                for (const line of lines) {
                  try {
                    await addGroup({ url: line });
                    added += 1;
                  } catch {
                    failed.push(line);
                  }
                }
                // Whatever failed stays in the box so it can be fixed and retried.
                setBulk(failed.join('\n'));
                toast(`נוספו ${added} קבוצות${failed.length ? `; ${failed.length} לא נוספו ונשארו בתיבה` : ''}.`, failed.length ? 'info' : 'success');
              })
            }
          >
            {t('הוסף את כולן')}
          </Button>
          <p className="mt-2 text-xs text-mist-500">
            {t('הוסיפו רק קבוצות שאתם חברים בהן ומותר לכם לפרסם בהן. הפרסום נעשה מהחשבון שלכם דרך הדפדפן שעל המחשב — לא דרך API רשמי של פייסבוק.')}
          </p>
        </div>
      </Sheet>

      {confirm.dialog}
    </SocialShell>
  );
}
