import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Page } from 'playwright-core';
import { JOINED_QUERY, mergeDiscovered, normalizeQuery, type DiscoveredGroup, type StoredGroup } from '@/lib/social/discovery';
import { renderPostText } from '@/lib/social/compose';
import { planQueue } from '@/lib/social/plan';
import { catalogLanguage } from '@/lib/social/language';
import { GENERAL_CATEGORY, clampCoveragePerDay, coverageGapMs, coverageLastRun, detectTopic, nextCoverageStep } from '@/lib/social/coverage';
import { OTHER_CITY, detectCity, regionOf } from '@/lib/social/cities';
import { PREP_LEAD_MS, accountGapLabel, accountGapSeconds, clampCommentDelay, commentArmCutoff, evaluateQueueItem } from '@/lib/social/rules';
import { Admission, laneCountFor } from './admission';
import { CHORE_NEEDS_MS, choreFits, roomBeforeNextPublish } from './chore-window';
import { OPEN_STATUSES } from '@/lib/social/status';
import { upsertScoped } from '@/lib/social/tenant';
import { nightlyDue } from './nightly';
import { PULSE_EVERY_MS, createPulse, type Pulse } from './pulse';
import { STRANDED_AFTER_MS, pickStranded, type StrandedRow, type WorkerSeen } from './stranded';
import {
  DEFAULT_BROWSER,
  DEFAULT_LIMITS,
  PENDING_SHARE_PREFIX,
  RATE_LIMIT_FREEZE_HOURS,
  RATE_LIMIT_FREEZE_MS,
  parseGroupUrl,
  type BrowserSettings,
  type ControlSettings,
  type JoinStage,
  type LimitsSettings,
  type MediaItem,
  type Post,
  type QueueItem,
  type SocialTarget,
  type Variant,
  type WorkerCommand,
} from '@/lib/social/types';
import { WORKER_VERSION } from '@/lib/social/worker-version';
import { FacebookGroupBrowserAdapter } from './adapters/facebookGroupBrowser';
import { updateAvailable } from './self-update';
import { logActivity, safeError, unwrap, workerDb } from './db';
import { env } from './env';
import { PublishError } from './facebook/composer';
import { PREP_HOLD_CAP_MS, commentOnPost, type CommentOutcome } from './facebook/composer';
import { matchPosts, ourPostsInGroup, readOurPostsInGroup } from './facebook/postIndex';
import { decideSubmitted, ripeForVerify, verdictTally } from './verify-submitted';
import { downloadMedia, type LocalMedia } from './media';
import { readGroupProfile } from './facebook/profile';
import type { AccountProfile } from './facebook/account';
import type { FacebookProfile } from './facebook/profiles';
import { importProfileFromCloud } from './profile-import';
import { BrowserSession, SessionError, recentPageOpens } from './facebook/session';
import { JOIN_RUN_CAP, type JoinResult } from './facebook/join';
import { NO_ACCOUNT, queueScope } from '@/lib/social/account-scope';
import { captureScreenshot } from './screenshots';
import { cycleTick, cycleResting, type PublishCycle } from '@/lib/social/publish-cycle';

/**
 * Local browser worker — `npm run social-worker`.
 *
 *   Supabase queue  ──▶  this process  ──▶  Playwright (your Chrome profile)  ──▶  Facebook groups
 *
 * Loop (every SOCIAL_WORKER_POLL_MS):
 *   1. heartbeat into social_workers (status, browser state, current job);
 *   2. run dashboard commands: login / check / logout / resume;
 *   3. turn due schedules into queue rows (every PLAN_EVERY_MS);
 *   4. if not paused and the browser is logged in, claim due group jobs
 *      (atomic status flip, worker_id stamped), apply the shared anti-spam
 *      rules, run the FacebookGroupBrowserAdapter, record the outcome.
 *
 * Any Facebook security screen stops the worker: the job becomes
 * needs_attention, the worker announces it on the dashboard, and nothing
 * else runs until the owner handles it and presses "בדוק שוב".
 */

const VERSION = WORKER_VERSION;
const CONFIRM_TIMEOUT_MS = 15 * 60_000;
const PLAN_EVERY_MS = 60_000;
/*
 * How recently another worker of this name must have been seen for it to count
 * as still running. A live worker heartbeats once a tick (5s), so anything
 * inside this window is a sibling, not a corpse — and start-worker.cmd waits
 * longer than this before restarting a crashed one, so a real restart is never
 * mistaken for a double launch.
 */
/* 50s, not 20: it must stay several beats behind PULSE_EVERY_MS (15s) or a
   live worker reads as dead and a second copy opens on the same Chrome
   profile. See the chain in worker/pulse.ts. */
const LIVE_WORKER_MS = 50_000;
/** Exit code that tells start-worker.cmd not to restart: nothing is wrong. */
const EXIT_ALREADY_RUNNING = 3;
/**
 * "A newer version is waiting — restart me."
 *
 * start-worker.cmd catches this one and goes back to its update step, which
 * pulls, installs and starts again. The worker itself never runs git for
 * anything but the comparison: the launcher already knew how to update, it
 * just never got the chance while the worker was alive.
 */
const EXIT_UPDATE = 4;
/** How often to ask. Ten minutes is far below how often anything is pushed. */
const UPDATE_CHECK_MS = 10 * 60_000;

/**
 * THE FAULTS THAT ARE OURS, NOT THE GROUP'S.
 *
 * A publication that fails is now final on the first attempt — the owner's
 * instruction, and right for everything the composer can tell us about a
 * group. These are the handful of messages that say nothing about the group
 * at all: the Chromium window was closed (the owner watches a real window
 * while a round runs, so this is an ordinary thing for him to do), or the
 * machine lost its line. The row never reached Facebook, so it is handed
 * back unspent rather than burned — otherwise one dropped Wi-Fi would mark
 * every due row of the day "נכשל", and there is no bulk way back from that.
 *
 * Matched on the RAW message: these strings come from Chromium and from
 * node's fetch, in English, before safeError() renders a Hebrew sentence.
 */
const LOCAL_FAULT_RE =
  /Target (?:page, context or browser|closed)|browser has been closed|Browser closed|browserContext\.\w+: Target|net::ERR_(?:INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED|CONNECTION_(?:RESET|CLOSED|REFUSED|FAILED)|ADDRESS_UNREACHABLE|PROXY_CONNECTION_FAILED)|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch failed|step write refused/i;

/**
 * ─── A LOST STEP WRITE MAY NOT BECOME A SECOND POST ──────────────────────────
 *
 * The step write in onStep had its error DISCARDED — supabase-js resolves with
 * `{ data, error }` rather than throwing, so a failed UPDATE was a no-op nobody
 * noticed. `lastStep` still moved in memory, so this process's own "did the
 * click happen?" answer stayed right; the ROW kept the step before it.
 *
 * That was survivable until the stranded-row sweep shipped. The sweep reads the
 * ROW's step, and re-queues anything whose step is not one of the maybe-live
 * three. So: the write of 'publishing' fails, the click lands, the post is on
 * Facebook, the write of 'verifying' fails too (one blip, two writes), the row
 * is later stranded — and fifteen minutes later the sweep sees a pre-click step
 * and publishes the same post to the same group a second time. The sweep made a
 * dormant fault reachable every fifteen minutes instead of once per restart,
 * which makes closing it part of that change rather than a separate task.
 *
 * THE CLICK IS THE LINE. composer.ts calls onStep('publishing') at :367,
 * clicks at :369, and calls onStep('verifying') at :372 — and it AWAITS each
 * one, so throwing from a pre-click step stops the click from happening at all.
 * Then nothing was published, the row goes back to the queue in a minute with
 * its attempt unspent (LOCAL_FAULT_RE, above — this is the machine's fault, not
 * the group's), and no stale step is ever left for the sweep to misread.
 *
 * AFTER the click there is nothing safe to throw about: the post may be live,
 * and a row put back would be the very double-post this prevents. A failed
 * 'verifying' write leaves the row on 'publishing', which both sweeps already
 * treat as maybe-live and hand to the owner. So it is reported and carried.
 */
const STEP_WRITE_REFUSED = 'step write refused';

interface WorkerState {
  id: string;
  browserState: 'connected' | 'needs_auth' | 'disconnected' | 'unknown';
  /**
   * WHY THIS WORKER CANNOT WORK — and nothing else.
   *
   * The top of tick() reads this and returns: set, the worker publishes
   * NOTHING, in every campaign, for every group, until a person clears it.
   * That is the right answer for an expired Facebook session or a window
   * storm, and it is the wrong answer for anything a human merely ought to
   * know. See `notice` directly below, and the comment on it.
   */
  attention: string;
  /**
   * The attention message above was written by the rate-limit freeze.
   *
   * It exists so the freeze can take its own banner down when it expires and
   * cannot take down somebody else's — a Facebook login prompt raised while
   * the account was frozen must survive the thaw.
   */
  freezeHold: boolean;
  /**
   * ─── THE CLOCK ON A NOTICE ───────────────────────────────────────────────
   *
   * `attentionSeen` is the text as it was when it was last stamped, and
   * `attentionAt` is when that happened. Together they say how long THIS
   * notice — not a different one that replaced it — has been holding the
   * queue, which is the one thing nothing in this file could answer before.
   *
   * They are maintained in one place (see the stamp above the gate in tick())
   * rather than at the six sites that write `attention`, so a seventh site
   * added tomorrow is covered without knowing this exists.
   */
  attentionSeen: string;
  attentionAt: number;
  /*
   * ─── THE 100-PUBLICATION CYCLE, AS THIS PROCESS LAST SAW IT ───────────
   *
   * The truth is a row in social_publish_cycle; this is the last answer the
   * database gave, kept so the gate can hold on a tick whose read failed.
   *
   * THAT IS THE WHOLE REASON IT IS CACHED. A dropped connection must not read
   * as "nothing is holding" — that would turn one bad read into a hundred
   * publications past a ceiling that exists to stop his account being limited.
   * A failed read keeps the last known hold; only a successful read can lift
   * one. `cycleReadAt` is how old the answer is, for the log line alone.
   */
  cycle: PublishCycle | null;
  cycleReadAt: number;
  cycleNoticeFor: string;
  /**
   * SOMETHING HE SHOULD KNOW — which is NOT the same as a reason to stop.
   *
   * learnAccountScope() used to write its sentence into `attention`: "N
   * Facebook accounts in the system, M groups belong to another one — they
   * will not publish from this computer." Every word of that is true and
   * none of it is a reason to stop publishing the groups that DO belong
   * here. It closed the gate at the top of tick() all the same, so a warning
   * about SOME groups silenced ALL of them.
   *
   * And it could not be cleared. "המשך סבב" blanks `attention` and sets the
   * browser state back to 'unknown', so the next tick runs the login check —
   * which calls recordAccount → learnAccountScope → sets it again. One tick
   * later the worker was dead for the same reason, for ever. Three hours of
   * "עדיין לא מפרסם כלום" with a queue of sixty-eight rows and a green
   * Facebook session.
   *
   * So the two meanings are two fields now. This one is carried to the
   * dashboard on the heartbeat and written to the activity log; it never
   * reaches the gate.
   */
  notice: string;
  /**
   * THE ROWS THIS PROCESS IS HOLDING — a SET, because there can now be more
   * than one lane.
   *
   * A single slot meant the second claim overwrote the first, and then the
   * first lane's exit cleared it while the second was still publishing.
   * restartIfUpdated() reads this to decide whether it may end the process
   * mid-upload, and the cost of being wrong is a post that exists on Facebook
   * with no record of it here.
   */
  currentJobs: Set<string>;
  /** In-flight lane promises. NOT awaited by the tick — see the publish loop. */
  lanes: { id: string; done: boolean; p: Promise<void> }[];
  /** The admission section. One per process; see worker/admission.ts. */
  admission: Admission;
  /** The headless mode the live lanes were started under — frozen while they run. */
  laneHeadless?: boolean;
  /**
   * A publication ran on this tick.
   *
   * The loop sleeps `pollMs` after every tick, idle or not, so a row that
   * finished publishing waited up to another five seconds before the next one
   * was even looked at. On a queue the owner has set to one a minute that is
   * most of a tenth of the interval, spent doing nothing. When a job ran,
   * the loop goes straight round; when nothing did, it sleeps as before.
   */
  worked?: boolean;
  /** When the "waiting for the gap" line was last written. See spacingGate(). */
  spacingNoticeAt: number;
  lastCheckAt: number;
  lastPlanAt: number;
  /** When the stranded-row sweep last looked. See sweepStranded(). */
  lastStrandedAt: number;
  idleNoticeShown: boolean;
  /** When the repository was last compared against this checkout. */
  lastUpdateCheckAt?: number;
  /** Same, for the round-comment columns. */
  commentNoticeShown?: boolean;
  /** Latched so a refused claim says itself once, not every poll. See the
      claim in runJobInner(). */
  claimNoticeShown?: boolean;
  /** When the "comments are waiting for a free window" line was last written. */
  commentStarvedNoticeAt?: number;
  /** The last reason the update check could not run — said once, not per tick. */
  updateProblem?: string;
  /*
   * IS A PAGE PUBLISHING RIGHT NOW?
   *
   * Kept because one branch elsewhere turns a group OFF FOR GOOD when Facebook
   * says it cannot be posted in, and that inference — "you must have left" —
   * is only sound for a person. A Page is refused by any group whose admin did
   * not allow Pages in, which is most of them, and the same group publishes
   * perfectly the moment the personal profile is back. Without this flag one
   * run as a Page would quietly retire a working group list.
   *
   * Derived by name from the profiles the worker itself read out of Facebook's
   * menu, so it re-derives rather than drifts: switching in the browser by
   * hand corrects it at the next login check.
   */
  asPage?: boolean;
  /*
   * The menu rows last read — the question above, plus each identity's own
   * stored logo, which is what lets a switch report itself without stopping to
   * photograph a face it already has.
   */
  profiles?: { name: string; kind: 'profile' | 'page'; image?: string }[];
  /**
   * Groups whose addresses have already been looked up this run.
   *
   * Without it the same group is opened every few seconds forever: the rows
   * keep no record of the attempt, so a group whose page yields nothing is
   * asked again and again and no other group is ever reached.
   */
  addressTried?: Set<string>;
  /**
   * Groups whose parked "submitted" rows have already been verified this run.
   *
   * The same latch as addressTried and for the same reason: a group whose
   * author page cannot be read yields no writes, so without this the sweep
   * re-opens that one group every tick and no other group is ever reached.
   *
   * A MAP AND NOT A SET, because addressTried's own shape has a defect this
   * one cannot afford: it is never cleared, so a group whose page was blocked
   * once is never looked at again for the life of the process — and rows
   * parked in that same group an hour later are invisible with it. The
   * instant is kept so the group comes back round in VERIFY_GROUP_AGAIN_MS.
   */
  submittedTried?: Map<string, number>;
  /**
   * When the verification sweep last opened a window.
   *
   * WITHOUT THIS THE FEATURE TAKES THE WHOLE MACHINE DOWN. The sweep opens one
   * browser window per tick, the tick is five seconds, and the backlog it was
   * written for is 139 rows spread over 139 groups. That is the 41st window
   * inside three and a half minutes — past IDLE_WINDOW_LIMIT — so the storm
   * breaker at the top of the chore block fires, parks the worker on
   * `attention`, and stops every background chore INCLUDING the comments the
   * owner is actively waiting on. A backlog that has sat for eight hours does
   * not need a window every five seconds.
   */
  submittedSweptAt?: number;
  /**
   * Rows a chore just failed on, and the instant each may be tried again.
   *
   * THE SAME DEFECT addressTried was added for, in the chores that never got
   * the fix. A chore selects "the rows that still need X", opens a window per
   * row, and on the paths where X cannot be worked out writes NOTHING — so the
   * very same rows come back on the next tick, five seconds later, forever. A
   * share link Facebook will not resolve, or a post whose page cannot be read,
   * is a permanent condition: retried at the poll interval it is an endless
   * row of browser windows over one bad row.
   *
   * In memory rather than a column, on purpose: it must not need a migration
   * the owner has to run before their machine calms down, and it deletes
   * nothing. A restart clears it, which is right — a restart is also how
   * somebody says "try again".
   */
  retryAfter?: Map<string, number>;
  /**
   * A chore asks for the Facebook session to be re-verified — ONCE.
   *
   * This replaces `state.lastCheckAt = 0`, which was a worse idea than it
   * looked: zeroing the clock does not mean "check once more", it means "the
   * last check was in 1970", and that stays true until something checks. With
   * the login check finally reading it, the result was a loop of my own
   * making — verify (a window), chore fails and zeroes the clock, verify
   * again (another window), five seconds later, for ever. Twice the windows
   * the owner filmed the first time.
   *
   * A flag that the check CONSUMES can only ever cost one extra look.
   */
  recheckSession?: boolean;
  /**
   * THE STATUS THE PULSE RE-SENDS, and the reason it is held here.
   *
   * worker/pulse.ts writes last_seen_at on its own timer so that a six-minute
   * login challenge or a 2-6 minute group discovery can no longer make the
   * dashboard say the computer is off. But a pulse that sent a fixed 'online'
   * would quietly promote a worker that is ASKING FOR HELP back to healthy
   * between transitions, which is a worse lie than the one being fixed. So
   * heartbeat() records what it last reported, and the pulse repeats exactly
   * that until the next transition changes it.
   */
  pulseStatus?: 'online' | 'needs_attention' | 'offline';
  pulseDebug?: boolean;
  /**
   * The c_user id of the account the browser is signed in as.
   *
   * Kept here because finding one of our own posts in a group comes down to
   * it: `/groups/<id>/user/<this>/` is the group filtered to what WE posted,
   * which is three or four things instead of an afternoon of everybody else's.
   */
  accountId?: string;
  /** The display name of that account, kept so markIdentity can ask about it. */
  accountName?: string;
  /**
   * The row in social_accounts this worker publishes as, and how many accounts
   * the whole system has. Together they decide whether the queue needs
   * filtering at all — see queueScope().
   */
  accountRow?: string;
  accountsTotal?: number;
  /** When THIS worker's row was first registered — the tiebreak for a twin. */
  registeredAt?: string;
  /** Why a twin on the same Facebook account is holding us. See twinWorkerHold. */
  twinHold?: string;
}

const session = new BrowserSession();
const adapter = new FacebookGroupBrowserAdapter(session);
/** The heartbeat timer. Module scope so the self-update path can stop it too. */
let pulse: Pulse | null = null;
let stopping = false;

async function main(): Promise<void> {
  console.log(`[worker] הפתרון המבריק — social worker v${VERSION} (${env.workerName})`);
  const db = await workerDb();

  /*
   * A profile uploaded through the dashboard (cloud deployments with no SSH)
   * is picked up before anything opens a browser. Failure is reported and
   * swallowed: the fresh-login path from the dashboard still exists.
   */
  try {
    await importProfileFromCloud(db);
  } catch (err) {
    console.error('[worker] ייבוא הפרופיל מהענן נכשל:', err instanceof Error ? err.message : err);
  }

  /*
   * One worker per name, and the reason is not tidiness.
   *
   * Two windows left open share everything: the same social_workers row (the
   * upsert is by name, so both get the SAME id), the same heartbeat, and the
   * same Chrome profile directory. The second one to start then does two
   * destructive things on the first one's behalf — releaseProfile() kills the
   * Chrome that is mid-publish, reading its live lock as a stale one, and the
   * crash-recovery sweep below moves whatever that Chrome was publishing to
   * needs_attention. The owner sees a post abandoned halfway with no idea why.
   *
   * So a second instance stands down instead, and says which window to close.
   */
  const { data: existing } = await db
    .from('social_workers')
    .select('status, last_seen_at, host')
    .eq('name', env.workerName)
    .maybeSingle();
  const seenAt = existing?.last_seen_at ? new Date(existing.last_seen_at).getTime() : 0;
  const seenAgo = Date.now() - seenAt;
  if (existing && existing.status !== 'offline' && seenAt > 0 && seenAgo < LIVE_WORKER_MS) {
    console.error(`\n[worker] כבר רץ worker בשם "${env.workerName}" (נראה לפני ${Math.max(1, Math.round(seenAgo / 1000))} שניות).`);
    console.error('[worker] שני חלונות יפריעו זה לזה ויעצרו פרסום באמצע — סגרו את החלון השני והשאירו רק אחד.');
    console.error('[worker] אם החלון השני כבר סגור, המתינו 20 שניות ונסו שוב.\n');
    process.exit(EXIT_ALREADY_RUNNING);
  }

  // 'tenant_id,name' once supabase/social-latest.sql has made a PC name
  // unique within a business rather than across the whole database, 'name'
  // before then — two customers whose PC is called DESKTOP-4F2A are two
  // workers, not one. src/lib/social/tenant.ts says why the target is
  // discovered rather than assumed.
  const registration = await upsertScoped(
    (onConflict) =>
      db
        .from('social_workers')
        .upsert({ name: env.workerName, status: 'online', version: VERSION, host: hostname(), last_seen_at: new Date().toISOString() }, { onConflict })
        .select('id, fb_user_id, created_at')
        .single(),
    'tenant_id,name',
    'name',
  );
  const worker = registration.data;
  /*
   * The reason, not a guess at the reason. This line used to name v2 and
   * nothing else, which was a fair guess while the only way to fail was a
   * missing table. It is no longer: once every row belongs to a business, a
   * user who belongs to none — or to two — cannot be stamped, and the insert
   * dies on a NOT NULL that has nothing to do with v2. Registration failing
   * stops every publication, so the actual message from the database goes on
   * the screen beside the guess.
   */
  if (!worker) {
    const why = registration.error?.message ?? '';
    throw new Error(
      why
        ? `רישום ה-worker נכשל — ${why}\n(אם זה נראה כמו טבלה חסרה: האם הרצתם את supabase/social-schema-v2.sql?)`
        : 'רישום ה-worker נכשל — האם הרצתם את supabase/social-schema-v2.sql?',
    );
  }
  /*
   * REMEMBERED FROM LAST TIME, because everything that finds a post now needs
   * it and a login check that throws would otherwise take it away.
   *
   * `/groups/<id>/user/<this>/` is how a post is located at all. It is learned
   * from the c_user cookie on a successful login check — and when that check
   * fails to run, the id would be empty and every lookup would silently fall
   * back to hunting the whole group, which is exactly the behaviour this was
   * written to replace. The database already has it from the last time it
   * worked, so the failure costs nothing.
   */
  const state: WorkerState = {
    id: worker.id,
    browserState: session.hasProfile() ? 'unknown' : 'disconnected',
    attention: '',
    freezeHold: false,
    attentionSeen: '',
    attentionAt: 0,
    cycle: null,
    cycleReadAt: 0,
    cycleNoticeFor: '',
    notice: '',
    currentJobs: new Set<string>(),
    lanes: [],
    admission: new Admission(),
    lastCheckAt: 0,
    lastPlanAt: 0,
    lastStrandedAt: 0,
    spacingNoticeAt: 0,
    idleNoticeShown: false,
    accountId: ((worker as { fb_user_id?: string }).fb_user_id ?? '') || undefined,
    /* The tiebreak when two workers share one Facebook account: the older
       registration keeps it. See twinWorkerHold. */
    registeredAt: (worker as { created_at?: string }).created_at ?? undefined,
  };

  /*
   * ─── JOBS THIS WORKER WAS RUNNING WHEN IT DIED, SPLIT BY HOW FAR THEY GOT ─
   *
   * This swept EVERY in-flight row to needs_attention + step 'submitted',
   * regardless of the step actually on the row. 'submitted' means "the Post
   * button may already have been clicked", and it is what keeps the bulk
   * "המשך סבב" off a row for good — so a row that died at 'opening', before
   * a composer was even on screen, was parked for ever. And because
   * social_queue_one_open_per_target_idx makes every open row a lock on its
   * group, that group then sat out every future round until a human found it
   * and pressed something. A PC restart during a 219-group round could park
   * a lane's worth of groups permanently, with nothing saying so.
   *
   * The step on the row is the evidence and it is already there. Only
   * 'publishing', 'verifying' and 'submitted' are at or past the final click;
   * 'opening', 'composer_opened', 'uploading_media' and 'ready_to_publish'
   * are all before it, and nothing was sent.
   *
   * The conservative half is UNCHANGED: anything that might be live still
   * parks, with the same word and the same sentence.
   */
  const MAYBE_LIVE_STEPS = ['publishing', 'verifying', 'submitted'];
  /*
   * BOTH WRITES BELOW ARE CHECKED, and they were not.
   *
   * This runs on the first requests the process makes, before the pulse has
   * started — exactly when a token refresh or a policy problem is most likely
   * and least visible. A refused write here leaves rows on 'publishing' with
   * a maybe-live step: absent from "דורשים אתכם", and holding their group out
   * of every round the planner builds, because one open row per target is
   * what the planner reads. The only backstop is sweepStranded(), which the
   * note above says this sweep exists to pre-empt, and which waits fifteen
   * minutes from claimed_at before it looks.
   */
  const { error: parkErr } = await db
    .from('social_queue')
    .update({ status: 'needs_attention', step: 'submitted', error: 'ה-worker הופסק באמצע העבודה. בדקו בקבוצה אם הפוסט עלה. אם לא — "נסה שוב" מהתפריט של השורה.' })
    .eq('worker_id', state.id)
    .in('status', ['publishing', 'awaiting_confirmation'])
    .in('step', MAYBE_LIVE_STEPS);
  if (parkErr) {
    console.error('[worker] ✗ שחזור אחרי הפעלה מחדש נכשל:', parkErr.message);
    await logActivity('error', 'write_failed', `שחזור אחרי הפעלה מחדש נכשל — פרסומים שאולי עלו לא הועברו ל"דורשים אתכם": ${parkErr.message}`, {
      what: 'startup_park',
      detail: parkErr.message,
    });
  }
  /*
   * And everything that never reached the click goes straight back into the
   * queue. Nothing was posted, so there is nothing for a person to check:
   * parking it would be asking the owner to confirm an event that did not
   * happen, and the group stays locked while he does.
   */
  const { data: requeued, error: requeueErr } = await db
    .from('social_queue')
    .update({ status: 'scheduled', step: 'pending', scheduled_at: new Date().toISOString(), error: '' })
    .eq('worker_id', state.id)
    .in('status', ['publishing', 'awaiting_confirmation'])
    .not('step', 'in', `(${MAYBE_LIVE_STEPS.join(',')})`)
    .select('id');
  if (requeueErr) {
    console.error('[worker] ✗ החזרת פרסומים לתור אחרי הפעלה מחדש נכשלה:', requeueErr.message);
    await logActivity('error', 'write_failed', `שחזור אחרי הפעלה מחדש נכשל — פרסומים שלא הגיעו ללחיצה לא הוחזרו לתור: ${requeueErr.message}`, {
      what: 'startup_requeue',
      detail: requeueErr.message,
    });
  } else if (requeued?.length) {
    console.log(`[worker] ↻ ${requeued.length} פרסומים שלא הגיעו ללחיצה הוחזרו לתור אחרי ההפעלה מחדש.`);
  }

  /*
   * Comments this worker was in the middle of leaving. Same rule as the jobs
   * above and for the same reason: the comment may be under the post already,
   * and the one thing that must never happen is a second one. 'unverified' is
   * not in the pending set, so nothing picks it up again, and the bulk
   * "נסה שוב" leaves it alone — the owner looks, then decides.
   */
  await sweepStuckComments(db);

  /*
   * WHICH ACCOUNT WE ARE, BEFORE THE LOOP CAN CLAIM ANYTHING.
   *
   * It is learned in recordAccount, which runs off the login check — at
   * startup, then once every ten minutes. Left only there, a restart (and the
   * self-update restarts this process) would run UNFILTERED until that check
   * came back: with a second account present that means publishing another
   * account's groups from this browser, under the wrong name, into groups
   * this account may not even be in. The id is already on the worker's own
   * row from the last time a check succeeded, so this costs one read.
   */
  if (state.accountId) await learnAccountScope(state, db, state.accountId).catch(() => undefined);

  /*
   * AND WHICH IDENTITY THAT IS — read from the row, not waited for.
   *
   * The profiles are read from Facebook only when somebody asks, so after a
   * restart (and the self-update restarts this process) the worker would run
   * with `asPage` false until the next explicit read — which might be never.
   * In that window a Page being refused by a group would be read as "you left
   * this group" and the group switched off for good. The answer is already on
   * the worker's own row from the last read, so this costs one column.
   */
  {
    const { data: mine } = await db.from('social_workers').select('fb_profiles, fb_user_name').eq('id', state.id).maybeSingle();
    const rows =
      (mine as { fb_profiles?: { name: string; kind?: 'profile' | 'page'; image?: string }[]; fb_user_name?: string } | null) ?? null;
    if (rows?.fb_profiles?.length) {
      state.profiles = rows.fb_profiles.map((p) => ({ name: p.name, kind: p.kind === 'page' ? 'page' : 'profile', image: p.image }));
    }
    if (rows?.fb_user_name) state.accountName = rows.fb_user_name;
    markIdentity(state);
  }

  /*
   * THE PULSE STARTS HERE, before the first job and before the Facebook login
   * check — which is itself one of the long awaits that used to starve it.
   *
   * It is deliberately NOT inside tick(): a timer that only exists while the
   * loop is running is the same step in disguise. This one runs from the
   * moment the worker row is real until the process is on its way out.
   */
  let pulseProblem = '';
  pulse = createPulse({
    everyMs: PULSE_EVERY_MS,
    write: () => heartbeat(state, state.pulseStatus ?? 'online', state.pulseDebug ?? false),
    onError: (err) => {
      /* Said once per distinct reason, not every five seconds — the whole
         point of this timer is that it keeps firing, and a loud one would
         bury the log it shares with everything else. */
      const message = safeError(err, 'אות החיים למסד הנתונים נכשל. התוכנה ממשיכה לנסות.').split('\n')[0];
      if (message === pulseProblem) return;
      pulseProblem = message;
      console.error(`[worker] ⏲ ${message}`);
    },
  });
  pulse.start();

  await logActivity('info', 'worker_started', `ה-worker "${env.workerName}" עלה (${hostname()})`, { version: VERSION });
  console.log('[worker] מחובר ל-Supabase. ממתין לעבודות… (Ctrl+C לעצירה)');

  // Check the Facebook login right away so the dashboard shows 🟢/🟡 at once.
  if (session.hasProfile()) {
    try {
      const browser = await browserSettings();
      const check = await session.checkLogin(!browser.debugMode, { onChallenge: (shot) => askOnScreen(state, shot) });
      state.browserState = check.state;
      state.lastCheckAt = Date.now();
      await recordAccount(state, check.account);
      if (check.state !== 'connected') state.attention = check.detail;
      await heartbeat(state, state.attention ? 'needs_attention' : 'online', browser.debugMode);
      console.log(`[worker] בדיקת חיבור לפייסבוק: ${check.detail}`);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      console.error('[worker] בדיקת החיבור נכשלה:', raw);
      /*
       * Playwright and Chrome fail in English. Both places this text goes are
       * read by the owner — state.attention on the dashboard card, the log
       * line in the notification bell — so both get the Hebrew sentence, and
       * the original stays on meta.detail for whoever debugs it.
       */
      const message = safeError(err, 'בדיקת החיבור לפייסבוק נכשלה. פתחו את חלון הדפדפן של התוכנה והתחברו מחדש.').split('\n')[0];
      // Surface it on the dashboard too, so the card explains itself instead
      // of sitting on "not checked yet" while the terminal holds the reason.
      state.attention = message;
      state.browserState = 'needs_auth';
      await heartbeat(state, 'needs_attention', false);
      await logActivity('error', 'browser_start_failed', message, { detail: raw });
    }
  }

  process.on('SIGINT', () => {
    stopping = true;
    console.log('\n[worker] עוצר אחרי העבודה הנוכחית…');
  });
  process.on('SIGTERM', () => {
    stopping = true;
  });

  while (!stopping) {
    state.worked = false;
    try {
      await tick(state);
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      console.error('[worker] שגיאה בלולאה:', raw);
      // Anything at all can land here — a Supabase error, a DNS failure — and
      // the bell prints this message as written. Hebrew on screen, original
      // on meta.detail.
      await logActivity('error', 'worker_error', safeError(err, 'אירעה תקלה בתוכנת הפרסום. היא ממשיכה לנסות בעצמה.'), { detail: raw });
    }
    /* Straight round again when a row was just handled — see `worked`. The
       pace is the queue's to set, and it already sets it: the next row is
       claimed only if its own instant has come and the spacing rule lets it
       through. This sleep was only ever meant for an idle worker. */
    /* And the call itself is guarded too, because "the wait cannot fail" is
       exactly what was believed the last time this ended the process. */
    if (!state.worked) await idleWait(state.id).catch(() => undefined);
  }
  /* Stopped BEFORE the last word, so no tick can re-assert 'online' after it. */
  pulse?.stop();
  await heartbeat(state, 'offline');
  await session.close();
  await logActivity('info', 'worker_stopped', `ה-worker "${env.workerName}" נעצר`);
  process.exit(0);
}


/**
 * THE IDLE WAIT, INTERRUPTED BY A BUTTON.
 *
 * The loop used to sleep `pollMs` — five seconds — before looking at anything
 * again, and a command from the phone sat in the queue for however much of that
 * was left. On a profile switch the owner is watching a ring spin while nothing
 * at all is happening, and up to five of those seconds were this sleep.
 *
 * Now the same wait is spent in one-second slices, each one asking the one cheap
 * question that somebody might be waiting on: is there an instruction for this
 * worker? The moment there is, the wait ends and the ordinary tick runs it. The
 * publication pace is untouched — this only shortens how long a TAP waits, and
 * it is the same total wait when nobody taps.
 *
 * A failed read is not an answer and simply costs one slice: the tick that
 * follows asks again in the normal way.
 */
/*
 * The command this wait has already cut short once.
 *
 * Without it a row that stays 'pending' — one another worker is about to claim,
 * or one that failed to claim here — would end every wait the instant it started
 * and turn the idle loop into a continuous tick. Waking for the same instruction
 * twice buys nothing: the tick that followed the first wake has already looked
 * at it.
 */
let wokeForCommand = '';

async function idleWait(workerId: string): Promise<void> {
  const until = Date.now() + env.pollMs;
  while (Date.now() < until && !stopping) {
    await sleep(Math.max(200, Math.min(env.commandPollMs, until - Date.now())));
    if (stopping) return;
    /*
     * NOTHING IN HERE MAY THROW, AND THE FIRST VERSION COULD.
     *
     * This runs OUTSIDE the loop's try/catch — it is the sleep, and a sleep
     * could never fail. Then it grew a database read: workerDb() throws when a
     * Supabase sign-in or token refresh fails, which is a thing that happens to
     * a machine left running all night on a home connection. The exception
     * escaped the `while`, the process ended, and the owner's screen said
     * "כבוי" over a switch that never happened and a queue that had stopped.
     *
     * The publishing loop survives every error it meets, by design. The wait in
     * front of it has to as well: a failed read here is not news, it is one
     * slice of waiting that asked nothing, and the ordinary tick asks again.
     */
    try {
      const db = await workerDb();
      const { data } = await db
        .from('social_worker_commands')
        .select('id')
        .eq('status', 'pending')
        .or(`worker_id.eq.${workerId},worker_id.is.null`)
        .limit(1);
      const id = (data?.[0] as { id?: string } | undefined)?.id ?? '';
      if (id && id !== wokeForCommand) {
        wokeForCommand = id;
        return;
      }
    } catch {
      /* Deliberately silent: one unanswered slice. The tick that follows this
         wait reports anything that is genuinely wrong, in the owner's words. */
    }
  }
}

/**
 * When the next publication is allowed out, asked once per tick.
 *
 * The same question rules.ts asks per row, and the same answer for all of
 * them: the rule reads ONE global instant — the most recent publication —
 * so asking it thirty times to hear it thirty times was thirty claims, thirty
 * rule bursts and thirty log lines for one fact.
 *
 * rules.ts keeps its own copy and remains the authority: this is a gate on
 * claiming, not a replacement for the rule. Every other reason a row can be
 * held back is per row and is still decided there.
 */
async function spacingGate(
  db: SupabaseClient,
  limits: LimitsSettings,
  browser: BrowserSettings,
): Promise<{ open: boolean; waitMs: number; gapMs: number; gapSeconds: number; nextAt: string | null }> {
  /*
   * THE SAME FUNCTION rules.ts USES, and that is the point of importing it
   * rather than repeating the arithmetic. These two gates have drifted
   * before; now the floor is computed once, understands the optional
   * `*Seconds` fields, and this gate and the per-row one can only ever agree.
   */
  const gapSeconds = accountGapSeconds(limits, browser, true);
  const gapMs = gapSeconds * 1000;
  /*
   * ─── THERE IS NO SECOND HALF TO THIS GATE ANY MORE ──────────────────────
   *
   * A pacing pattern used to add a rest after a run of publications, and this
   * gate had to know about it so it would not claim a row every tick for the
   * length of the rest. The rest was removed on 08.11.2026 at the owner's
   * instruction, and the live numbers behind that are in rules.ts beside
   * PACE_PROFILES. What is left is the gap, which is what this gate was
   * before patterns existed: one number, one row, one comparison.
   */
  if (!gapMs) return { open: true, waitMs: 0, gapMs: 0, gapSeconds, nextAt: null };
  /*
   * DELIBERATELY NOT SCOPED BY ACCOUNT, and that is a reversal.
   *
   * It was scoped, on the reasoning that with two accounts one owner's
   * publication should not delay the other's. True — and this is not the
   * place that decides it. rules.ts is the authority (see the note above),
   * and it reads the same global instant per row. Scoping only here opens the
   * gate for the second account, lets every row be claimed, and then has
   * rules.ts defer each one anyway — thirteen round trips and a "נדחה" line
   * per row, which is precisely the burst this gate exists to prevent.
   *
   * It also meant joining social_targets into a read that needs one column of
   * one table. An inner join can only ever REMOVE rows from the answer, and
   * this answer decides when the next post goes out. The checked-in schema
   * says target_id is `not null references ... on delete cascade`, so today
   * it removes nothing — but that is one hand-edit away from being false on a
   * live database nobody can inspect from here, and the failure would be
   * silent and early.
   *
   * It goes back with the change that scopes rules.ts:209, where it belongs.
   */
  const { data: rows, error: lastError } = await db
    .from('social_queue')
    .select('published_at')
    .eq('status', 'published')
    .not('published_at', 'is', null)
    .order('published_at', { ascending: false })
    /* One row, which is all a gap ever needed. */
    .limit(1);
  /*
   * A SPACING READ THAT FAILED MEANS WAIT, NOT GO.
   *
   * The error was discarded, so any failure left `last` null and the next
   * line read that as "nothing has ever been published" — the gate opened
   * wide and every due row went out back to back with no gap at all. That is
   * how an account gets flagged, arrived at through a network blip.
   */
  if (lastError) return { open: false, waitMs: gapMs, gapMs, gapSeconds, nextAt: null };
  const stamps = ((rows ?? []) as { published_at?: string | null }[])
    .map((r) => Date.parse(String(r.published_at ?? '')))
    .filter((t) => Number.isFinite(t));
  if (!stamps.length) return { open: true, waitMs: 0, gapMs, gapSeconds, nextAt: null };
  const nowMs = Date.now();
  /* The gap counts from the last publication — the one composition this gate
     makes, and the same one rules.ts makes per row. */
  const nextMs = stamps[0] + gapMs;
  const waitMs = nextMs - nowMs;
  return { open: waitMs <= 0, waitMs, gapMs, gapSeconds, nextAt: new Date(nextMs).toISOString() };
}

/**
 * The queue read behind roomBeforeNextPublish(), and nothing else.
 *
 * The arithmetic lives in worker/chore-window.ts, which imports nothing and is
 * tested case by case in plain Node — this file cannot be loaded without a
 * database and a Facebook session, and the arithmetic is the part that was
 * wrong. See that file for what the bug was.
 */
async function roomForChores(
  db: SupabaseClient,
  state: WorkerState,
  gate: { open: boolean; nextAt: string | null },
): Promise<number> {
  const scope = queueScope(state);
  /* Deliberately NOT filtered by scheduled_at — the point is to see the row
     that is coming, not the one that has arrived. Same table, same status,
     same scope as the claim, so it cannot disagree about which row is next. */
  let q = db
    .from('social_queue')
    .select('scheduled_at, target:social_targets!inner(channel, account_id)')
    .eq('status', 'scheduled')
    .eq('target.channel', 'facebook_group');
  if (scope) q = q.or(`account_id.eq.${scope},account_id.is.null`, { referencedTable: 'target' });
  const { data, error } = await q.order('scheduled_at').limit(1);
  return roomBeforeNextPublish({
    nextScheduledAt: (data?.[0] as { scheduled_at?: string } | undefined)?.scheduled_at ?? null,
    gate,
    unknown: Boolean(error),
    now: Date.now(),
  });
}

/**
 * Said when the comments cannot run because the publishing queue is too dense.
 *
 * Without this the honest fix is indistinguishable from the bug. An owner with
 * 214 posts a minute apart and 54 comments waiting would see the comments stop
 * moving and have no way to know it was deliberate, that nothing is broken, or
 * that the lever is theirs — so it says so, with the number and with what to
 * do about it, and at most once an hour.
 */
const COMMENT_STARVED_NOTICE_MS = 60 * 60_000;

async function noticeCommentsStarved(db: SupabaseClient, state: WorkerState, roomMs: number): Promise<void> {
  if (Date.now() - (state.commentStarvedNoticeAt ?? 0) < COMMENT_STARVED_NOTICE_MS) return;
  const { count, error } = await db
    .from('social_queue')
    .select('id', { count: 'exact', head: true })
    .eq('comment_status', 'pending');
  if (error || !count) return;
  state.commentStarvedNoticeAt = Date.now();
  await logActivity(
    'info',
    'comments_waiting',
    `${count} תגובות ממתינות ולא נוספות כרגע: תור הפרסומים צפוף ואין ביניהם חלון פנוי. הן יתחדשו מעצמן כשהתור יתפנה, או אם תגדילו את המרווח בין הפרסומים.`,
    { pending: count, roomSeconds: Math.max(0, Math.round(roomMs / 1000)) },
  );
}

/* --------------------------------------------------------------- tick */

/**
 * How many browser windows an IDLE worker may open in five minutes before it
 * decides something is wrong with itself. See the breaker in tick().
 */
const IDLE_WINDOW_LIMIT = 40;

/*
 * HOW LONG ONE NOTICE MAY HOLD THE QUEUE. Ten minutes: long enough that a
 * real problem is not retried so often it becomes the problem, short enough
 * that nobody watches a stopped queue for an hour. The retry costs ONE
 * publication attempt, because whatever is wrong re-raises the notice.
 */
const ATTENTION_MAX_MS = 10 * 60_000;

/** How long a login answer is trusted before it is asked again. */
const LOGIN_RECHECK_MS = 10 * 60_000;

/**
 * The floor under a chore's request to re-verify the session.
 *
 * A consumed flag stops ONE chore from forcing a check for ever, but not many
 * chores from each forcing one: a sweep over blank groups asks on every tick,
 * and a check is itself a browser window, so the request would become the
 * storm it was meant to report. However many ask, the answer is re-taken at
 * most once a minute.
 */
const RECHECK_FLOOR_MS = 60_000;

/**
 * IS THE FACEBOOK SESSION STILL GOOD? — asked on BOTH paths now.
 *
 * THE BUG THIS CLOSES, reported as "ככה הוא פותח לי חלון אחרי חלון בלי סיבה
 * ובלי עבודה שהרצתי בתוכנה".
 *
 * Three of the idle chores end a failed attempt with `state.lastCheckAt = 0`
 * and a bare `return`, meaning "the session looks dead — re-verify it before
 * trusting me again". Nothing ever read that hint. The only login check lived
 * behind `if (!due?.length …) { …chores…; return; }` — that is, in the branch
 * that runs when a publication IS due, which is exactly the branch an idle
 * worker never reaches. So with an empty queue and an expired Facebook login:
 *
 *   tick → nothing due → chore opens a window → Facebook shows the login wall
 *   → readGroupProfile returns null → `return` with nothing written
 *   → sleep 5s → the same row is selected again → a new window
 *
 * forever, every five seconds, with `browserState` still reading 'connected'
 * so the top-of-tick guard never fired, nothing written to the row, and not
 * one line in the activity feed. From the desk it is a machine opening Chrome
 * windows for no reason, which is precisely what it was.
 *
 * Asking here turns that loop into the sentence the owner already has a
 * button for. It costs one page load per ten minutes on an idle worker.
 */
async function sessionReady(state: WorkerState, headless: boolean): Promise<boolean> {
  /* Consumed whatever the answer turns out to be: an unread request is how a
     single "look again" became a look on every tick. */
  const asked = state.recheckSession === true;
  state.recheckSession = false;
  const fresh = Date.now() - state.lastCheckAt;
  if (state.browserState === 'connected' && fresh <= (asked ? RECHECK_FLOOR_MS : LOGIN_RECHECK_MS)) return true;
  /*
   * THE CHALLENGE GOES TO THE SCREEN, NOT TO THE MACHINE.
   *
   * This check runs before every batch of jobs, so it is where a security
   * check raised by ANY operation surfaces within one cycle. On the owner's
   * own PC the old answer — "open the browser and handle it" — worked. On
   * worker/Dockerfile, which is the same engine in a container with no
   * screen, it is an instruction nobody can follow, and the worker would sit
   * in needs_auth until somebody walked to a machine that does not exist.
   *
   * askOnScreen is the piece that already solved this for the login command.
   * Nothing in the publishing path changes.
   */
  const check = await session.checkLogin(headless, { onChallenge: (shot) => askOnScreen(state, shot) });
  state.lastCheckAt = Date.now();
  state.browserState = check.state;
  await recordAccount(state, check.account);
  if (check.state === 'connected') return true;
  /* attention is what stops the NEXT tick at the top, so the windows stop on
     the first bad answer rather than on every one of them. */
  state.attention = check.detail;
  await logActivity('warn', 'browser_needs_auth', check.detail);
  return false;
}

async function tick(state: WorkerState): Promise<void> {
  /* A new tick asks the database again — see the note on settingsThisTick. */
  settingsThisTick = new Map();
  const db = await workerDb();
  const browser = await browserSettings();
  const control = await getSetting<ControlSettings>('control', { paused: false, rateLimitedUntil: null });
  const limits = await getSetting<LimitsSettings>('limits', DEFAULT_LIMITS);
  const headless = !browser.debugMode;

  await runCommands(state, headless, browser, control);
  await heartbeat(state, state.attention ? 'needs_attention' : 'online', browser.debugMode);
  await plan(state);

  /*
   * ─── FREE WHAT NOBODY IS HOLDING, BEFORE ANYTHING IS CLAIMED ───────────
   *
   * Not in the idle branch, and not behind the pause: a row wedged in
   * 'publishing' is the thing that BLOCKS the queue, so waiting for a quiet
   * tick to free it is waiting for the symptom to clear the cause. One open
   * row per group means that group is absent from every round the planner
   * builds — so rows can keep being due for other groups for ever while the
   * wedged one is never looked at.
   *
   * Two small reads, paced, and guarded: a transient database error may not
   * take the publishing loop down with it.
   */
  try {
    await sweepStranded(state);
  } catch (err) {
    console.error('[worker] שחרור שורות תקועות נכשל:', safeError(err));
  }

  /*
   * ─── THE CATALOG'S OWN WORK, BEFORE EVERY PUBLISHING GATE ──────────────
   *
   * "מספר קבוצות לא השתנה, אותו דבר."
   *
   * These two were below — after `control.paused`, after the rate-limit
   * freeze, after `state.attention`, after the disconnected check. All four
   * of those are gates on PUBLISHING, and they are right to be: a machine
   * that is paused, frozen or waiting for a human must not post anything.
   *
   * But these two passes post nothing. They open no browser window, they
   * touch no Facebook page: one carries rows this computer already has from
   * one of its own tables into another, and the other reads a city out of a
   * name it already stored. Behind those gates, an owner who paused his
   * queue for the evening — or whose account had one notice waiting on it —
   * got a national catalog frozen at yesterday's number, with nothing on
   * screen connecting the two. That is the report above, and this is it.
   *
   * Guarded like the sweep above, and for the same reason: a database error
   * in the catalog may not take the publishing loop down with it.
   */
  try {
    await catalogSync();
    await catalogCityPass();
  } catch (err) {
    console.error('[worker] סנכרון המאגר הארצי נכשל:', safeError(err));
  }

  /*
   * ─── FACEBOOK SAID "TOO FAST", AND THE CLOCK IS STILL RUNNING ──────────
   *
   * "ומקפיא את הפרסום למשך 3 שעות — אחרי שנגמר 3 שעות חוזר לפרסם רגיל."
   *
   * THE INSTANT IS IN THE DATABASE, and that is the whole difference from
   * what this replaced. The old answer to a rate limit was `state.attention`
   * — a string on the running process — so it stopped the queue until a
   * person pressed "המשך", and closing and reopening the program wiped it
   * silently: the queue went straight back to the pace that earned the limit,
   * with nobody deciding. Measured on his account on 06/11: four hours of a
   * working day with 104 publications already overdue, waiting on a button.
   *
   * A row in social_settings survives the restart and expires on its own. The
   * owner has nothing to press.
   *
   * IT IS ASKED BEFORE THE MANUAL HOLD below, because while a freeze is
   * standing it is the true answer to "למה לא מפרסם" — and the only one with
   * an hour attached to it.
   */
  if (control.paused) return idle(state, 'התורים מושהים בלוח הבקרה.', 'info');
  if (control.rateLimitedUntil) {
    const until = new Date(control.rateLimitedUntil);
    const left = until.getTime() - Date.now();
    if (Number.isFinite(until.getTime()) && left > 0) {
      /* One expression, then one `return idle(state, …)` — the shape every
         gate in this function has, and the one hold-reason.test.ts counts. */
      const held = `פייסבוק הגבילה את קצב הפרסום — הפרסום מוקפא ל-${RATE_LIMIT_FREEZE_HOURS} שעות ויחזור אוטומטית ב-${hhmmOf(until)} (עוד ${Math.ceil(left / 60_000)} דק׳).`;
      return idle(state, held);
    }
    /*
     * ─── AND THE THAW, WHICH IS THE HALF THAT IS EASY TO FORGET ──────────
     *
     * Cleared HERE, on the first tick past the instant, rather than by
     * whoever wrote it: the process that set the freeze may have been closed
     * hours ago. Clearing it before the work below means this very tick
     * publishes — the owner does not wait another cycle for a three-hour
     * timer that has already finished.
     *
     * THE "once per episode" LATCH IS NOT TOUCHED HERE, and that is on
     * purpose: this tick falls through to real work, which is the one place
     * that clears it (see idle(), and worker/test/hold-reason.test.ts, which
     * refuses a second). The thaw announces itself with an event of its own
     * instead, which no latch can swallow.
     */
    await saveWorkerSetting('control', { ...control, rateLimitedUntil: null });
    control.rateLimitedUntil = null;
    if (state.freezeHold) {
      state.attention = '';
      state.freezeHold = false;
    }
    await logActivity('info', 'rate_limit_cleared', `ההקפאה של ${RATE_LIMIT_FREEZE_HOURS} שעות הסתיימה — הפרסום חוזר לפעול כרגיל.`);
    console.log('[worker] ההקפאה הסתיימה — ממשיכים לפרסם.');
  }

  /*
   * ─── THE BANNER COMES DOWN HOWEVER THE FREEZE ENDED ──────────────────────
   *
   * MEASURED ON HIS OWN ACCOUNT, 09.11.2026 17:21 — the worker alive and
   * heartbeating five seconds ago, Facebook connected, no job running, FIVE
   * rows past their minute, and nothing going out:
   *
   *   social_settings.control     rateLimitedUntil = null   (cleared 17:14)
   *   social_workers              status = needs_attention
   *   attention_message           "…מוקפא ל-3 שעות ויחזור אוטומטית ב-17:34"
   *
   * The database said free and the worker was holding a notice it could no
   * longer take down. The block above is the ONLY place that clears
   * `state.attention`, and it lives inside `if (control.rateLimitedUntil)` —
   * so the moment the row is nulled from anywhere else (clearMetaHold(), the
   * "נקה" button in the dashboard) that branch becomes unreachable, the
   * notice is immortal, and the gate four lines down returns "ממתין לטיפול
   * ידני" on every tick until the PROCESS is restarted. `state.attention`
   * lives in memory, so closing the app was the only cure — for a freeze that
   * had already expired.
   *
   * The sign that makes it safe to clear is `freezeHold` and not the text:
   * it is set only where the freeze is written (see the rate-limit branch
   * below), so a notice about a login Facebook challenged, or about the
   * browser-window burst, is untouched. One flag, one owner, one release.
   */
  /*
   * ─── AND IT ASKS AGAIN BEFORE IT BELIEVES THE ANSWER ─────────────────
   *
   * CAUGHT ON HIS LIVE LOG, 09.11.2026, BY THIS FIX'S OWN EVENT:
   *
   *   17:11:26  rate_limited        פייסבוק הגביל … (Бээр-Шева и юг Израиля)
   *   17:11:27  rate_limit_cleared  ההגבלה כבר לא בתוקף   ← ONE SECOND LATER, AND FALSE
   *   17:11:36  worker_holding      …מוקפא … (עוד 180 דק׳)   ← so it very much WAS in force
   *   17:13:15  rate_limited        פייסבוק הגביל … (Бээр-Шева на ладони)
   *
   * `control` is read ONCE at the top of the tick. A lane that is still
   * publishing can write the freeze AFTER that read and set `freezeHold` in
   * the same breath — so this branch compares a `rateLimitedUntil` from
   * before the freeze existed with a `freezeHold` from after it, and both are
   * telling the truth about different instants. It then announced the freeze
   * over, took the notice down, and let the tick fall through to the gate
   * below — which the notice was the only thing closing. That is the 17:13
   * line: a fresh publication pushed into an account Facebook was in the
   * middle of limiting, which is the one thing the freeze exists to stop.
   *
   * THE RE-READ IS SOUND AND NOT A RETRY. The rate-limit branch awaits
   * `saveWorkerSetting` BEFORE it sets `freezeHold`, so wherever this flag is
   * true the write has already landed — a read taken now cannot miss it. A
   * genuine clear from the dashboard is minutes old and survives this
   * unchanged; only the one-second race does not.
   */
  if (!control.rateLimitedUntil && state.freezeHold) {
    const fresh = await getSettingFresh<ControlSettings>('control', { paused: false, rateLimitedUntil: null });
    const landed = fresh.rateLimitedUntil ? new Date(fresh.rateLimitedUntil) : null;
    if (landed && Number.isFinite(landed.getTime()) && landed.getTime() > Date.now()) {
      /* The freeze landed between the two reads, so this tick holds — here
         and not on the next one, because the gate that would have caught it
         is already behind us and `state.attention` is the only thing left
         closing the queue. It carries the lane's own sentence, with the hour
         in it, so there is nothing to compose. */
      return idle(state, state.attention || 'פייסבוק הגבילה את קצב הפרסום — הפרסום מוקפא זמנית.');
    } else {
      state.attention = '';
      state.freezeHold = false;
      await logActivity('info', 'rate_limit_cleared', 'ההגבלה כבר לא בתוקף — הפרסום חוזר לפעול כרגיל.');
      console.log('[worker] ההגבלה נוקתה מבחוץ — ממשיכים לפרסם.');
    }
  }

  /* Each of these three is a sentence that answers "למה לא מפרסם" — see
     idle(). They are the only three ways the gate closes, and every one of
     them now reaches the owner's screen instead of his terminal. */
  /*
   * ─────────────────────────────────────────────────────────────────────────
   * NOTHING HOLDS THE QUEUE FOR EVER — "אני לא רוצה כל פעם לכבות את התוכנה
   * ולהדליק, תעשה את זה לגמרי אוטומטי." 09.11.2026
   *
   * `attention` is a single string that stops everything, written from six
   * places, and cleared from a different set of them. The freeze's own case
   * was fixed above, by its own flag — but that is one notice out of six, and
   * the owner's complaint is not about that one. It is that a string in the
   * memory of a process can outlive the thing it describes, and then the ONLY
   * cure is closing the program. Measured once already: a notice set at 12:34
   * was still holding the queue at 18:14, five and a half hours after the
   * freeze it spoke about had ended.
   *
   * So the notice gets a clock. It may hold the queue for ten minutes; past
   * that it is cleared and the tick is allowed to try. NOTHING IS SWEPT UNDER
   * THE CARPET BY THIS: the three real gates — paused, rate-limited,
   * disconnected — are separate and still stand, and whatever set the notice
   * sets it again on the very next failure, at a cost of one attempt. A cause
   * that is still there costs one try every ten minutes; a cause that is gone
   * costs nothing at all, and the owner does not have to notice.
   *
   * THE STAMP IS KEPT HERE AND NOT AT THE WRITERS, so a notice raised by code
   * written next month is on this clock without its author knowing. It is
   * stamped when the TEXT changes, so a notice that is re-raised with the same
   * words keeps its original age — a loop re-writing the same sentence every
   * tick must not be able to refresh its own lease for ever.
   */
  if (state.attention !== state.attentionSeen) {
    state.attentionSeen = state.attention;
    state.attentionAt = Date.now();
  }
  if (state.attention && state.attentionAt > 0 && Date.now() - state.attentionAt > ATTENTION_MAX_MS) {
    const held = state.attention;
    const mins = Math.round((Date.now() - state.attentionAt) / 60_000);
    state.attention = '';
    state.attentionSeen = '';
    state.freezeHold = false;
    state.attentionAt = 0;
    await logActivity(
      'warn',
      'attention_expired',
      `ההודעה "${held.slice(0, 90)}" עצרה את הפרסום ${mins} דקות — ניקינו אותה ואנחנו מנסים שוב. אם הסיבה עדיין קיימת היא תחזור מיד, בלי שתצטרכו לעשות דבר.`,
    );
    console.log(`[worker] הודעה שעצרה את התור ${mins} דק׳ נוקתה אוטומטית — מנסים שוב.`);
  }
  /*
   * ONE FACEBOOK ACCOUNT, ONE WORKER. Checked here because `attention` is
   * the mechanism that already stops everything, so this adds no gate of its
   * own — see twinWorkerHold for why this is the hazard that breaks every
   * migration to the cloud, weeks after the migration.
   */
  const twin = await twinWorkerHold(state).catch(() => '');
  if (twin && state.attention !== twin) {
    state.attention = twin;
    state.attentionAt = Date.now();
    await logActivity('warn', 'worker_twin', twin);
  }
  if (state.attention) return idle(state, `ממתין לטיפול ידני: ${state.attention}`);
  if (state.browserState === 'disconnected') return idle(state, 'אין חיבור לפייסבוק — לחצו "התחבר לפייסבוק" בלוח הבקרה.');

  // Anything due for a group?
  const scope = queueScope(state);
  let dueQuery = db
    .from('social_queue')
    .select('*, target:social_targets!inner(channel, account_id)')
    .eq('status', 'scheduled')
    .eq('target.channel', 'facebook_group')
    .lte('scheduled_at', new Date().toISOString());
  if (scope) dueQuery = dueQuery.or(`account_id.eq.${scope},account_id.is.null`, { referencedTable: 'target' });
  const { data: due, error } = await dueQuery.order('scheduled_at').limit(Math.max(1, Math.min(3, browser.concurrentJobs || 1)));
  if (error) throw new Error(error.message);

  /*
   * THE SPACING GATE, ASKED ONCE — BEFORE ANYTHING IS CLAIMED.
   *
   * It used to be asked per row, inside the job, after the claim. So every
   * due row behind one closed gap paid a full claim UPDATE, a heartbeat,
   * three entity reads, seven rule queries, a write-back and an activity
   * INSERT — about thirteen round trips — purely to be told "not yet", and
   * wrote a "נדחה" line for the owner to read. With a queue denser than the
   * gap that is a burst of hundreds of round trips at every gap boundary and
   * a log nobody can use. The answer is the same for all of them, because the
   * rule reads one global instant: the last publication's.
   *
   * So it is asked once, here, and when the gap is not open this tick claims
   * nothing at all. Every OTHER reason a row can be deferred — the daily
   * caps, a paused run, the duplicate rules — is per row and stays in
   * rules.ts, which still runs for real.
   */
  /* Queues the nightly membership sweep when the day is over. One settings
     read and, at most once a night, one update — the looking is a chore and
     is paced by the chore window like everything else. */
  await nightlyGroupCheck();
  /*
   * THE NATIONAL COVERAGE STAYS HERE, BEHIND THE GATES — and the two
   * database-only passes do not; they moved to the top of the tick. See the
   * note there. This one is different in kind: it QUEUES a Facebook search,
   * so a machine that is paused, rate-limited or waiting for a human must
   * not start new work with the owner's account.
   *
   * BUT THIS POSITION IS ONLY HALF OF THAT, AND THE COMMENT USED TO CLAIM IT
   * WAS ALL OF IT. coveragePass queues a row; the row is EXECUTED by
   * runCommands, which is the first statement of this tick — above every gate
   * below. So a command queued on an earlier tick opened Facebook whatever
   * the machine's state had become since, and a row queued a second before
   * the app closed ran on the first tick after the next launch, days later,
   * with the queue still paused. The gate that actually holds it is
   * autoCommandHold, inside runCommands, keyed on the payload's `auto` mark.
   */
  await coveragePass();

  const gate = await spacingGate(db, limits, browser);
  /*
   * DUE, BUT THE GAP IS NOT OPEN AND WILL NOT BE SOON.
   *
   * This used to `return` here, and that return is why the second condition
   * below — written for exactly this case — had been unreachable since the day
   * it was added. So the minutes between two publications on a long gap were
   * spent doing nothing at all, while the round's comments sat waiting for a
   * window that was right there. The notice still goes out once per gap; the
   * tick now falls through to the chores, which decide for themselves whether
   * they fit in the wait.
   */
  /*
   * ─── THE 100-PUBLICATION CYCLE, ASKED ONCE A TICK ───────────────────
   *
   * "כל 100 פרסומים מוצלחים בקבוצות פייסבוק תתחיל הפסקה של 8 שעות."
   *
   * A READ, never a count: `cycleTick(db, false)` asks the row what it says
   * and advances nothing. The counting happens in exactly one place — beside
   * the write that records a publication — so the number can only ever be
   * moved by a publication that really landed.
   *
   * A FAILED READ KEEPS THE LAST ANSWER. `state.cycle` is only replaced when
   * the database answers; a dropped connection on a home line must not read
   * as "nothing is holding", because that turns one bad second into a hundred
   * publications past the ceiling. Null until the first successful read, which
   * is also the state on an installation where v41 has not been run — and
   * there the engine behaves exactly as it did before this feature existed.
   */
  const cycleNow = await cycleTick(db, false);
  if (cycleNow) {
    state.cycle = cycleNow;
    state.cycleReadAt = Date.now();
  }
  const holdingForCycle = cycleResting(state.cycle);
  /*
   * ONE LINE PER PAUSE, NOT ONE PER TICK. Latched on the instant itself, so a
   * second pause five hours later says so again and the same pause never
   * repeats. This is the lesson the removed rest left behind in the comment
   * below: "eighty identical rows in the log the owner reads to find out
   * whether anything is broken".
   */
  if (holdingForCycle && state.cycleNoticeFor !== state.cycle?.restUntil) {
    state.cycleNoticeFor = state.cycle?.restUntil ?? '';
    await logActivity(
      'info',
      'cycle_rest',
      `הושלמו ${state.cycle?.limit ?? 100} פרסומים — המערכת בהפסקה ותחזור לפרסם אוטומטית. התור נשמר במלואו.`,
      { until: state.cycle?.restUntil ?? null, roundsInWindow: state.cycle?.roundsInWindow ?? 0 },
    );
    console.log(`[worker] ⏸ מחזור פרסום הושלם — הפסקה עד ${state.cycle?.restUntil}.`);
  }
  if (!holdingForCycle) state.cycleNoticeFor = '';

  const holdingForGap = Boolean(due?.length) && !gate.open && gate.waitMs > PREP_LEAD_MS;
  /*
   * ONCE PER WAIT, and the wait is whichever of the two is holding the queue.
   *
   * Half the gap, which is the only wait this gate has left. It briefly had
   * to take the larger of the gap and a rest; the rest was removed on
   * 08.11.2026 (see PACE_PROFILES in rules.ts) and with it the risk of
   * eighty identical rows in the log the owner reads to find out whether
   * anything is broken.
   */
  if (holdingForGap && Date.now() - state.spacingNoticeAt > gate.gapMs / 2) {
    state.spacingNoticeAt = Date.now();
    await logActivity(
      'info',
      'deferred',
      `ממתין למרווח של ${accountGapLabel(gate.gapSeconds)} בין פרסומים`,
      { until: gate.nextAt },
    );
  }

  /*
   * …AND NOTHING IS PUBLISHING.
   *
   * The chores were mutually exclusive with publishing for free, because the
   * publish loop was AWAITED: reaching this line meant nothing was in flight.
   * With lanes tracked on `state` that is no longer true, and a chore holding
   * the one browser for 240 seconds beside a live publication is the exact
   * bug the owner reported — "אני בא לפרסם סבב פוסטים, במקום זה הוא מפרסם
   * תגובה על הפוסט שכבר פירסמתי" — arriving by a new route.
   *
   * It also preserves what the comment pipeline depends on: one browser, one
   * thing at a time, and CHORE_NEEDS_MS not widened by a millisecond.
   */
  /*
   * AND THE REST ENTERS THIS BRANCH RATHER THAN RETURNING ABOVE IT.
   *
   * A plain `return idle(...)` at the top of the tick would switch the idle
   * chores off for eight hours at a stretch — and one of those chores is
   * verifySubmitted, the sweep that confirms a parked publication. The
   * mechanism would have stopped the very thing that tells it a publication
   * succeeded. So the pause looks to this branch exactly like "nothing is
   * due": the browser is free, the chores decide for themselves whether they
   * fit, and the publishing half below never starts a lane.
   */
  if ((!due?.length || holdingForGap || holdingForCycle) && state.lanes.every((l) => l.done)) {
    /*
     * IDLE CHORES — the work that uses the browser when no post is due.
     *
     * Leaving a round's comment, looking up a post's address, reading view
     * counts. There is ONE browser and one Facebook session, so every one of
     * these is time a publication cannot have, and each holds it for tens of
     * seconds: a metrics read scrolls a feed twenty times, a comment on a post
     * whose address is unknown hunts three pages of a group for the post's own
     * words.
     *
     * EACH ONE MUST FIT IN THE WINDOW. That is this block's whole rule, and
     * getting it wrong is what the owner reported:
     *
     *   "אני בא לפרסם סבב פוסטים, במקום זה הוא מפרסם תגובה על הפוסט שכבר
     *    פירסמתי"
     *
     * The guard was `anyDue` — "is a row due at this instant". Ten seconds
     * after a post goes out, with the next one scheduled for the top of the
     * minute, nothing is due at this instant. So a chore started, ran for
     * minutes, and the next post's turn passed underneath it. And the one
     * after that. On a queue set to one a minute that is every slot, and from
     * the outside it looks exactly like a machine that answered a freshly
     * launched round by publishing comments on last week's posts.
     *
     * So the question is how long until the next publication — see
     * worker/chore-window.ts — and it is re-asked before every chore, because
     * the one before it may have taken the window.
     *
     * COMMENTS FIRST among them, and that ordering is its own hard-won fix.
     * resolveAddresses used to stand in front and take the window every time,
     * so the owner pressed "הוסף תגובה לכל הפרסומים" and watched nothing
     * happen for hours. Nothing else here is urgent in the same way: an
     * address resolved a minute later, a profile picture that fills in
     * tomorrow, a view count six hours old — none of those is a thing somebody
     * asked for and is waiting on. The comment is.
     */
    /*
     * THE CIRCUIT BREAKER — the promise that "חלון אחרי חלון" cannot happen
     * again, whatever causes it next time.
     *
     * Every fix above is a fix for a loop I could name. This one does not
     * care about the cause: an idle worker has no honest reason to open forty
     * browser windows in five minutes, so when it does, it stops and says
     * which kind of window it was. Twice now the owner has had to film their
     * own monitor to tell me something the machine was in a position to say
     * itself; this is the machine saying it.
     *
     * Idle only, and deliberately far above normal: the nightly sweep is two
     * groups a tick with a four-second sleep, roughly 25 windows in five
     * minutes at its very busiest, and a run of comments is slower still. A
     * loop, by contrast, opens one every five seconds — 60 — and does not
     * stop. Publishing is not subject to this at all; it never reaches here.
     */
    const burst = recentPageOpens(5 * 60_000);
    if (burst.count > IDLE_WINDOW_LIMIT) {
      state.attention = `התוכנה פתחה ${burst.count} חלונות דפדפן ב-5 דקות בלי שום פרסום (${burst.why}) — עצרנו את פעולות הרקע כדי לא להעמיס על החשבון. ננסה שוב בעוד עשר דקות לבד, ואם זה חוזר — ספרו לנו.`;
      console.error(`[worker] ✗ ${burst.count} חלונות ב-5 דקות (${burst.why}) — עוצר את פעולות הרקע.`);
      await logActivity('warn', 'worker_window_storm', state.attention, { opens: burst.count, why: burst.why });
      return;
    }

    /*
     * THE SESSION FIRST — see sessionReady(). Every chore below opens a
     * Facebook page, and a chore that meets a login wall has no way to say so
     * except by giving up; asked here, a dead session costs one window and a
     * sentence in the feed instead of a window every five seconds until
     * somebody notices.
     */
    if (!(await sessionReady(state, headless))) return;

    const chores: { run: (s: WorkerState, h: boolean, roomMs: number) => Promise<unknown>; needs: number }[] = [
      { run: runCampaignComments, needs: CHORE_NEEDS_MS.commentKnown },
      { run: resolveAddresses, needs: CHORE_NEEDS_MS.addresses },
      /*
       * AFTER the addresses and BEFORE the cosmetic chores. It opens the same
       * kind of page the address pass does and costs the same, but what it
       * resolves is a row the owner is actually blocked on: 139 publications
       * parked on 03/11 waiting for a human to open a group and look.
       */
      { run: verifySubmitted, needs: CHORE_NEEDS_MS.verifySubmitted },
      { run: resolveShareLinks, needs: CHORE_NEEDS_MS.shareLinks },
      { run: syncGroupProfiles, needs: CHORE_NEEDS_MS.profiles },
    ];
    for (const chore of chores) {
      if (stopping) return;
      const room = await roomForChores(db, state, gate);
      /* Nothing fits any more — a publication is at the door. Leave the
         browser free rather than trying the cheaper chores behind it. */
      if (room <= 0) return;
      if (!choreFits(room, chore.needs)) {
        /* The comments are the one the owner is actively waiting on, so a
           window too small for them is worth saying out loud rather than
           looking like the feature died. */
        if (chore.run === runCampaignComments) await noticeCommentsStarved(db, state, room);
        continue;
      }
      /* A chore that says it did something is work, and work is what keeps
         the loop off its five-second brake. Discarding the answer meant a
         round of comments ran at one every five seconds of dead waiting. */
      if (await chore.run(state, headless, room)) state.worked = true;
    }
    if (choreFits(await roomForChores(db, state, gate), CHORE_NEEDS_MS.restart)) await restartIfUpdated(state);
    return;
  }

  /*
   * NOTHING NEW IS CLAIMED WHILE THE CYCLE RESTS.
   *
   * Reached only when a lane is still in flight — the branch above returns in
   * every other case — and a lane already publishing is deliberately allowed
   * to finish: aborting a post mid-flight is how the same thing gets posted
   * twice. It just may not be followed by another.
   */
  if (holdingForCycle) return;

  // Verify the login before the first job of a batch (and at most every 10 min).
  if (!(await sessionReady(state, headless))) return;
  state.idleNoticeShown = false;

  const jobs = (due as (QueueItem & { target: unknown })[]).map(({ target: _t, ...item }) => item);
  const concurrency = Math.max(1, Math.min(3, browser.concurrentJobs || 1));
  /*
   * ONE AT A TIME, always — `concurrentJobs` decides how many rows this tick
   * takes, never how many run together.
   *
   * These used to go out under Promise.all, and that quietly disabled every
   * limit in rules.ts. Each of the rules is a COUNT taken before any of the
   * batch has written its outcome: three jobs starting together all read the
   * same "published today" number, the same last published_at and the same
   * "has this post gone to this group already" — and then hold a Facebook page
   * open for 30-60 seconds each. So maxPerDay was exceeded by up to
   * concurrency - 1, minGapMinutes (65 by default) was honoured as seconds,
   * and two rows for the same post and group — which the planner can produce
   * when both planners run at once — became two identical posts in one group.
   *
   * Sequentially, each job's outcome is already written when the next one is
   * evaluated, which is what every one of those counts assumes. It costs
   * nothing: there is one browser profile and one Facebook session here, so
   * the jobs were never really parallel in the place it mattered.
   */
  /*
   * ───────────────── AND NOW THEY CAN OVERLAP, CAREFULLY ─────────────────
   *
   * Everything above this line is still true, which is why the dangerous half
   * is still serialised: worker/admission.ts holds the claim, the rules and
   * both cursors ONE LANE AT A TIME, while the page load, the typing and the
   * upload — the part that belongs to a remote machine and takes 30-60
   * seconds — overlap. That is the whole of the parallelism, and it is what
   * stops a publication's own duration from being ADDED to the gap.
   *
   * THE LANES ARE NOT AWAITED HERE. A fan-out inside the tick would re-couple
   * them at the tick boundary, because main() awaits the whole tick — so one
   * lane holding a fifteen-minute video upload would cost the other lane
   * thirty slots at a thirty-second cadence. Tracked on `state` instead: this
   * tick returns in milliseconds and the next poll, five seconds later,
   * starts another lane in whatever slot has freed up. That is requirement 7
   * — a delayed operation must not block the independent ones.
   *
   * `notBefore` is still what makes a gap mean a gap: the gate let this row
   * through up to PREP_LEAD_MS early so the browser work happens INSIDE the
   * remaining wait, and the composer holds the final click. What is new is
   * that the instant it holds for is re-taken AFTER the preparation
   * (ComposeInput.slotAt), so a lane that prepared slowly cannot click on top
   * of one that prepared quickly.
   */
  state.lanes = state.lanes.filter((l) => !l.done);
  /* Confirmation and test mode both park a publication on a question to a
     person for up to fifteen minutes. Two questions at once is two holds for
     one answer, so those modes stay strictly serial. */
  const serial = Boolean(browser.requireConfirmation || browser.testMode);
  const laneLimit = laneCountFor({ want: concurrency, gapMs: gate.gapMs, holdCapMs: PREP_HOLD_CAP_MS, serial });
  /* Every lane shares ONE Chromium context, and session.ensure() tears that
     context down on a headless flip — which would abandon the other lane's
     open composer mid-publish. So the mode is frozen while any lane holds a
     page, and a flip takes effect on the next tick with no lane running. */
  if (state.lanes.length && headless !== state.laneHeadless) return;
  state.laneHeadless = headless;
  const free = Math.max(0, laneLimit - state.lanes.length);
  const held = new Set(state.lanes.map((l) => l.id));
  for (const item of jobs.filter((j) => !held.has(j.id)).slice(0, free)) {
    if (stopping) break;
    const lane: { id: string; done: boolean; p: Promise<void> } = { id: item.id, done: false, p: Promise.resolve() };
    lane.p = runJob(state, item, {
      limits,
      browser,
      headless,
      ...(laneLimit > 1 ? { admission: state.admission, gapMs: gate.gapMs } : {}),
    })
      .catch(async (err) => {
        /* A lane's failure is its own: it must not take another lane's
           publication down with it, and it must not reach main()'s catch as
           an unhandled rejection and stop the loop. */
        console.error('[worker] lane:', err instanceof Error ? err.message : err);
        await logActivity('error', 'worker_error', safeError(err, 'אירעה תקלה בתוכנת הפרסום. היא ממשיכה לנסות בעצמה.'), { detail: String(err) }).catch(() => undefined);
      })
      .finally(() => {
        lane.done = true;
      });
    state.lanes.push(lane);
  }
}

/**
 * Turn schedules into queue rows. Bookkeeping only — nothing is published
 * here — so it runs before the pause check and before the Facebook login is
 * verified: a paused or logged-out owner should still see what is waiting.
 *
 * This process is the planner that actually runs. The deployed app only plans
 * when a request reaches it (a launch, "פרסם עכשיו", or the cron endpoint),
 * and the 5-minute tick in .github/workflows/social-cron.yml never fires —
 * GitHub registers a `schedule:` workflow only from the repository's default
 * branch. Without this, a weekly or one-off campaign sat in social_schedules
 * forever and the dashboard showed "מתוזמנים 0".
 */
async function plan(state: WorkerState): Promise<void> {
  if (Date.now() - state.lastPlanAt < PLAN_EVERY_MS) return;
  state.lastPlanAt = Date.now();
  try {
    const created = await planQueue({ db: await workerDb(), log: logActivity });
    if (created) console.log(`[worker] ✓ ${created} פרסומים נכנסו לתור`);
  } catch (err) {
    // Never let planning take the publishing loop down with it.
    console.error('[worker] תכנון התור נכשל:', err instanceof Error ? err.message : err);
  }
}

/**
 * ─── A WRITE THAT DID NOT LAND MUST NOT BE REPORTED AS ONE THAT DID ─────────
 *
 * "stuck_rows_requeued × 12 ב-30 דקות" — the owner's own activity log, 03:37,
 * with no `published` and no `publish_failed` anywhere near it.
 *
 * Twelve lines, every two minutes, each announcing that stuck publications had
 * been freed and returned to the queue. The sweep runs every two minutes and
 * had found the SAME rows every time: either the UPDATE was matching nothing,
 * or it was being rejected, and the log said "שוחררו" regardless — because the
 * log line was written from `decided.requeue.length`, the number of rows the
 * sweep WANTED to free, never from the number the database actually changed.
 *
 * That is the exact shape of bug that cost this product a full night: an
 * `upsert` with `ignoreDuplicates` returning `data: []` and `error: null`, a
 * bulk cancel bounded by a status filter that matched nothing, a planner that
 * stamped `planned_until` after every insert had failed. In each case the
 * machine did nothing and the screen said it had. The owner then spends hours
 * debugging the publishing engine, because the only instrument he has is
 * lying to him.
 *
 * So: one helper, used by every write in this file whose outcome a person is
 * going to read.
 *
 *   - It asks the database to RETURN the rows it changed (`.select('id')`), so
 *     the count is measured, not assumed.
 *   - A transport or policy error is logged as an error event and counted as
 *     zero. The caller then writes no success line at all, which is the
 *     honest outcome and the one that makes the next sweep's silence mean
 *     something.
 *   - A write that lands on FEWER rows than it asked for is logged too, with
 *     both numbers. Row-level security, a check constraint and a concurrent
 *     claim all look exactly like this, and all three are invisible otherwise.
 *   - It never throws. A sweep that cannot free a row must not take the
 *     publishing loop down with it; the caller's own try/catch is the backstop
 *     for the reads, and this is the backstop for the writes.
 */
type CountableWrite = {
  select: (columns: string) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>;
};

async function applied(write: CountableWrite, asked: number, what: string): Promise<number> {
  let data: unknown[] | null = null;
  let error: { message: string } | null = null;
  try {
    ({ data, error } = await write.select('id'));
  } catch (err) {
    error = { message: safeError(err) };
  }
  if (error) {
    await logActivity('error', 'write_failed', `העדכון "${what}" נכשל ולא שינה כלום במסד הנתונים: ${error.message}`, {
      what,
      asked,
      landed: 0,
      detail: error.message,
    });
    return 0;
  }
  const landed = data?.length ?? 0;
  if (landed < asked) {
    await logActivity(
      'warn',
      'write_partial',
      `העדכון "${what}" היה אמור לשנות ${asked} שורות ושינה ${landed}. השורות החסרות נשארו בדיוק כפי שהיו.`,
      { what, asked, landed },
    );
  }
  return landed;
}

/**
 * ─── A ROW NOBODY IS HOLDING, FREED HERE TOO ─────────────────────────────────
 *
 * The rules are in worker/stranded.ts, with their own test; this is the
 * database around them.
 *
 * Why the worker needs its own, when src/lib/social/server/worker.ts already
 * has sweepStuck(): that one runs on Vercel's cron, and this is the one
 * process that certainly runs for this owner. The startup sweep above covers a
 * crash-and-restart and is scoped to this worker's own id; it does not cover a
 * row with no worker_id, one claimed by a machine that has since gone, or one
 * this process claimed and then lost to a lane that died without finishing —
 * a worker up for days never looks again.
 *
 * The one rule that outranks recovery: a row whose post may already be on
 * Facebook is never re-queued. It is parked for the owner with step
 * 'submitted', which resumeNeedsAttention() deliberately skips.
 */
/** Paced: two small reads, and nothing here changes inside two minutes. */
const STRANDED_EVERY_MS = 2 * 60_000;

async function sweepStranded(state: WorkerState): Promise<void> {
  if (Date.now() - state.lastStrandedAt < STRANDED_EVERY_MS) return;
  state.lastStrandedAt = Date.now();
  const db = await workerDb();
  const scope = queueScope(state);

  let rowQuery = db
    .from('social_queue')
    .select('id, status, step, worker_id, claimed_at, target:social_targets!inner(channel, account_id)')
    .in('status', ['publishing', 'awaiting_confirmation'])
    .eq('target.channel', 'facebook_group')
    /* Only rows old enough to be candidates, so the read is small on a busy
       queue. The same threshold is applied again in pickStranded, where it is
       tested. */
    .lt('claimed_at', new Date(Date.now() - STRANDED_AFTER_MS).toISOString())
    .limit(500);
  if (scope) rowQuery = rowQuery.or(`account_id.eq.${scope},account_id.is.null`, { referencedTable: 'target' });
  const { data: rows, error: rowErr } = await rowQuery;
  if (rowErr) throw new Error(rowErr.message);
  if (!rows?.length) return;

  /*
   * WHO IS ALIVE — and a read that fails is not an answer. `workersKnown`
   * false makes pickStranded leave every other machine's row alone rather
   * than guess, which is the difference between recovering a wedged row and
   * two machines publishing the same one.
   */
  const { data: workers, error: workerErr } = await db.from('social_workers').select('id, last_seen_at, status');

  const decided = pickStranded({
    rows: (rows ?? []) as StrandedRow[],
    workers: (workers ?? []) as WorkerSeen[],
    workersKnown: !workerErr,
    selfId: state.id,
    held: state.currentJobs,
    nowMs: Date.now(),
  });

  if (decided.park.length) {
    const landed = await applied(
      db
        .from('social_queue')
        .update({
          status: 'needs_attention',
          step: 'submitted',
          /* NOT "דלג" — see ErrorDetail.tsx: no such button exists, and the
             nearest one marks the row 'skipped', which releases the only
             brake holding this post out of the next round. */
          error: 'הפרסום נקטע באמצע ואין מי שמחזיק אותו. בדקו בקבוצה אם הפוסט עלה. אם לא — "נסה שוב" מהתפריט של השורה.',
        })
        .in('id', decided.park),
      decided.park.length,
      'stuck_rows_released',
    );
    if (landed > 0) {
      await logActivity(
        'warn',
        'stuck_rows_released',
        `${landed} פרסומים נתקעו אחרי שהלחיצה אולי כבר בוצעה — הועברו ל"דורשים אתכם" לבדיקה בקבוצה`,
        { parked: landed },
      );
    }
  }

  if (decided.requeue.length) {
    const landed = await applied(
      db
        .from('social_queue')
        .update({ status: 'scheduled', step: 'pending', scheduled_at: new Date().toISOString(), error: '', worker_id: null, claimed_at: null })
        .in('id', decided.requeue),
      decided.requeue.length,
      'stuck_rows_requeued',
    );
    if (landed > 0) {
      await logActivity(
        'info',
        'stuck_rows_requeued',
        `${landed} פרסומים שלא הגיעו ללחיצה שוחררו וחזרו לתור — הקבוצות שלהם היו חסומות לסבבים הבאים`,
        { requeued: landed },
      );
    }
  }
}

/**
 * THE WORKER IS HOLDING BACK, AND IT SAYS SO WHERE HE CAN READ IT.
 *
 * This wrote one line to `console.log` and nothing else — and that one line
 * is the whole answer to the question this product gets asked more than any
 * other: "עדיין לא מפרסם כלום". The sentence existed, in Hebrew, correct,
 * naming the exact gate; it was printed into a black window on a machine in
 * another country, once, latched so it never printed again.
 *
 * So an evening went like this: a queue of sixty-eight rows, a green
 * Facebook light, five hours, eleven screenshots, and me asking him three
 * times to go and photograph a terminal — for a sentence the machine had
 * already written and thrown away. Twice before, the same shape: "Twice now
 * the owner has had to film their own monitor to tell me something the
 * machine was in a position to say itself" (the window-storm breaker).
 *
 * It goes to the activity log now, which is the one channel that is on every
 * screen he uses: level 'warn' clears NotificationBell's own predicate
 * (`NOTABLE.has(event) || level !== 'info'`), so it reaches the bell without
 * the bell having to learn a new event name. This is the same fix, for the
 * same reason, that 'comments_waiting' already carries a note about —
 * "it is the sentence that explains a queue that is not moving, and at level
 * 'info' alone the bell's own predicate dropped it."
 *
 * ONCE PER EPISODE, NOT ONCE PER TICK. `idleNoticeShown` already had exactly
 * that meaning for the console line and is cleared in one place only — the
 * tick that gets past these gates and reaches real work (see
 * `state.idleNoticeShown = false` below the session check). A worker held for
 * six hours writes one line; a worker that publishes and then stops again
 * writes a second. A tick that merely finds nothing due never comes here at
 * all, so this cannot become a heartbeat.
 *
 * A DELIBERATE PAUSE IS NOT A WARNING. He pressed that button himself and the
 * dashboard already reads "המערכת מושהית" in its own right; an amber badge
 * for it would be the feed crying wolf about the one state he caused. That
 * call passes 'info' — still written, still the answer if he goes looking,
 * and not a notification.
 */
/** HH:MM in the account's own zone, for a sentence a person reads. The
    worker has no formatter of its own and this is the only place that needs
    one — Intl is in the runtime, so there is nothing to add. */
function hhmmOf(at: Date): string {
  return new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' }).format(at);
}

async function idle(state: WorkerState, reason: string, level: 'info' | 'warn' = 'warn'): Promise<void> {
  if (state.idleNoticeShown) return;
  console.log(`[worker] ${reason}`);
  /* Latched BEFORE the write, so a database error cannot turn one notice into
     one per tick — the same discipline heartbeat() follows for the pulse. */
  state.idleNoticeShown = true;
  await logActivity(level, 'worker_holding', reason, { attention: state.attention, notice: state.notice });
}

/* -------------------------------------------------- the nightly check */

/**
 * ONCE A NIGHT, ASK EVERY GROUP WHETHER THIS ACCOUNT CAN STILL POST IN IT.
 *
 * Asked for: "תעשה את זה כפעולה אוטומטית בכל סוף יום". The owner leaves
 * groups in the normal course of running a business and had to remember to
 * press a button to make the app catch up.
 *
 * WHAT IT ACTUALLY DOES IS ONE UPDATE. It clears last_synced_at, which is the
 * same lever the button pulls; the looking is syncGroupProfiles', and that is
 * already paced — two groups a tick, four seconds apart, and only in a window
 * where no publication is due. So this never competes with publishing even
 * though it fires while a round may be running: it queues the work, it does
 * not do it.
 *
 * THE OFF SWITCH IS THE ONE THAT ALREADY EXISTS. tick() returns above this on
 * control.paused, so "השהה פרסום" stops the nightly check with everything
 * else — which is what an owner who wants nothing touching their Facebook
 * account today would reach for anyway.
 *
 * REMEMBERED IN THE DATABASE, not on WorkerState. This worker updates itself
 * and restarts, sometimes several times a day; an in-memory "already done"
 * would be forgotten on every restart and the sweep would run again each
 * time, which is the opposite of once a night.
 */
async function nightlyGroupCheck(): Promise<void> {
  const now = new Date();
  const seen = await getSetting<{ groupCheckAt?: string }>('maintenance', {});
  if (!nightlyDue({ lastISO: seen.groupCheckAt, now })) return;

  const db = await workerDb();
  /*
   * Written BEFORE the sweep, not after.
   *
   * If the update below fails the stamp still moves, and the check waits for
   * tomorrow rather than retrying every five seconds for the rest of the
   * night — which on a permissions error would be a page load per tick
   * against the owner's Facebook account, all night, over a row the database
   * was never going to accept.
   */
  await saveWorkerSetting('maintenance', { ...seen, groupCheckAt: now.toISOString() });

  /* Before the looking: make the two tables agree about what the last
     night's looking already established. See withdrawRefusedMemberships. */
  await withdrawRefusedMemberships();

  const { data, error } = await db
    .from('social_targets')
    .update({ last_synced_at: null })
    .eq('channel', 'facebook_group')
    .eq('enabled', true)
    .select('id');
  if (error) {
    console.error('[worker] ✗ הבדיקה הלילית של הקבוצות נכשלה:', error.message);
    return;
  }
  const n = data?.length ?? 0;
  if (!n) return;
  console.log(`[worker] 🌙 בדיקה לילית: ${n} קבוצות ייבדקו בהדרגה.`);
  await logActivity(
    'info',
    'nightly_group_check',
    `בדיקה יומית: ${n} קבוצות ייבדקו בהדרגה כדי לוודא שעדיין אפשר לפרסם בהן. זה נעשה לאט, בין פרסומים.`,
    { groups: n },
  );
}

/* ─────────────────────── המאגר הארצי · סנכרון שבועי ───────────────────────
 *
 * "המערכת תבצע סנכרון אוטומטי אחת ל-7 ימים." · "לא צריך ענן, הכל דרך המחשב."
 *
 * ─── IT OPENS NO FACEBOOK PAGE. NOT ONE ──────────────────────────────────
 *
 * This is the whole design, and it is why this function sits here beside the
 * nightly check rather than in the `chores` table: every chore in that table
 * opens a browser window and is paced against the publishing gap, because a
 * window is what gets an account looked at. This is two SELECTs and at most a
 * handful of writes against Postgres. It cannot cost the owner's account
 * anything, so it does not have to be bought from the publishing budget.
 *
 * ─── SO WHERE DO THE GROUPS COME FROM ────────────────────────────────────
 *
 * From what this PC already knows, and nothing else:
 *
 *   · social_discovery_groups — every group a search has ever turned up. The
 *     discovery screen already fills it, already paced, already the owner's
 *     own action.
 *   · social_targets — the groups he publishes to, which carry the best data
 *     in the system: a city somebody checked and a category he filed himself.
 *
 * Both are per-business. The catalog is not: one row per group for every user
 * of the app ("מאגר אחד משותף לכל המשתמשים"), which is what makes it worth
 * having — a group a cleaning business in Arad found is a group a locksmith in
 * Be'er Sheva can publish to tomorrow without searching for it. What stays
 * private is on the other side of the line and is not touched here: whose
 * groups they are, who is a member, which campaign posted what.
 *
 * ─── AND IT IS NOT A SCANNER IN DISGUISE ─────────────────────────────────
 *
 * There is no new Facebook mechanism here and none was invented: no API that
 * lists a country's groups exists, and this product does not pretend
 * otherwise ("אין להמציא יכולות שאינן קיימות"). The catalog grows at exactly
 * the rate the owner's own discovery searches grow it, and the weekly pass is
 * what carries those findings over into the shared table.
 */
/*
 * ─── כל שעה, לא כל שבוע ──────────────────────────────────────────────────
 *
 * "המערכת תבצע סנכרון אוטומטי אחת ל-7 ימים" — and seven days is the floor
 * that clause sets, not the ceiling. Read as a ceiling it produced exactly
 * the complaint it should have: he searched, the groups landed in his own
 * discovery table, and the national catalog went on saying 1,377 because the
 * pass that carries them across was not due for another six days.
 *
 * There was never a reason for the wait. This pass opens no browser window,
 * touches no Facebook page and costs a handful of database statements — the
 * weekly stamp was copied from nightlyGroupCheck, which is paced because it
 * makes the machine LOOK at a hundred groups. This one only reads two tables
 * it already owns.
 *
 * So: hourly, bounded, and silent when there is nothing new.
 */
const CATALOG_SYNC_EVERY_MS = 60 * 60_000;
/** Rows per statement. An `in(...)` list is a URL, and a URL has a length. */
const CATALOG_PUBLISH_BATCH = 200;
/** Rows read from each source table in one pass — PostgREST stops at 1000. */
const CATALOG_READ_PAGE = 500;
/**
 * And a ceiling on the whole read, now that it runs every hour.
 *
 * At his size (1,377 discovered groups) this is three requests. The ceiling
 * is here for the account that has searched for two years: twenty thousand
 * rows is forty requests, and a pass that would read more stops and says so
 * rather than turning an hourly tick into a minute of paging.
 */
const CATALOG_READ_MAX = 20_000;
/**
 * How many rows one weekly pass may change.
 *
 * Inserts are batched, so the ceiling is about statements rather than rows;
 * UPDATES are one row each (every row has a different name) and are the
 * expensive half. A pass that would exceed this stops and says what it left,
 * because a silent cap reads as "everything is in the catalog" when it is
 * not.
 */
const CATALOG_SYNC_MAX_UPDATES = 150;

/** What the catalog stores about a group, as this PC knows it. */
interface CatalogFact {
  external_id: string;
  name: string;
  url: string;
  image_url: string;
  members: number | null;
  privacy: string;
  city: string;
  category: string;
}

/**
 * Every group this PC knows, newest knowledge last so it wins.
 *
 * The order is deliberate: discovery rows first, the owner's own targets
 * after, because a target carries a city somebody verified and a category he
 * chose by hand — strictly better than anything a search result has.
 */
async function catalogFacts(db: Awaited<ReturnType<typeof workerDb>>): Promise<Map<string, CatalogFact>> {
  const facts = new Map<string, CatalogFact>();

  /* ── discovered groups ──────────────────────────────────────────────── */
  for (let from = 0; from < CATALOG_READ_MAX; from += CATALOG_READ_PAGE) {
    const { data, error } = await db
      .from('social_discovery_groups')
      .select('external_id, name, url, image_url, members, privacy')
      .neq('external_id', '')
      .order('last_seen_at', { ascending: false, nullsFirst: false })
      .range(from, from + CATALOG_READ_PAGE - 1);
    if (error) {
      console.error('[worker] ✗ קריאת הקבוצות שהתגלו למאגר הארצי נכשלה:', error.message);
      break;
    }
    const rows = (data ?? []) as Partial<CatalogFact>[];
    for (const r of rows) {
      if (!r.external_id || !r.url) continue;
      /* Newest sighting first, so an id already in hand is the better one. */
      if (facts.has(r.external_id)) continue;
      facts.set(r.external_id, {
        external_id: r.external_id,
        name: r.name ?? '',
        url: r.url,
        image_url: r.image_url ?? '',
        members: typeof r.members === 'number' ? r.members : null,
        privacy: r.privacy ?? 'unknown',
        city: '',
        category: '',
      });
    }
    if (rows.length < CATALOG_READ_PAGE) break;
  }

  /* ── and the groups he actually publishes to ────────────────────────── */
  for (let from = 0; from < CATALOG_READ_MAX; from += CATALOG_READ_PAGE) {
    const { data, error } = await db
      .from('social_targets')
      .select('external_id, name, url, image_url, city, category')
      .eq('channel', 'facebook_group')
      .neq('external_id', '')
      .order('created_at', { ascending: true })
      .range(from, from + CATALOG_READ_PAGE - 1);
    if (error) {
      console.error('[worker] ✗ קריאת הקבוצות שלי למאגר הארצי נכשלה:', error.message);
      break;
    }
    const rows = (data ?? []) as Partial<CatalogFact>[];
    for (const r of rows) {
      if (!r.external_id || !r.url) continue;
      const had = facts.get(r.external_id);
      facts.set(r.external_id, {
        external_id: r.external_id,
        name: r.name || had?.name || '',
        url: r.url,
        image_url: r.image_url || had?.image_url || '',
        /* A target row has no member count; the discovery row might. */
        members: had?.members ?? null,
        privacy: had?.privacy ?? 'unknown',
        city: r.city ?? '',
        category: r.category ?? '',
      });
    }
    if (rows.length < CATALOG_READ_PAGE) break;
  }

  return facts;
}

/* How often the city repair looks at all — see catalogCityPass. */
const CATALOG_CITY_EVERY_MS = 60 * 60_000;
/* How many city-less rows one pass reads. */
const CATALOG_CITY_PAGE = 1000;
/**
 * How many rows one pass may fill in.
 *
 * Grouped by city, so this is about statements rather than round trips: a
 * thousand rows over forty cities is forty updates. The ceiling is here so a
 * catalog of a hundred thousand cannot turn one weekly tick into an hour of
 * writes, and what is left is said out loud.
 */
const CATALOG_CITY_MAX = 4000;

/**
 * ─── THE CITY A GROUP'S OWN NAME SAYS ────────────────────────────────────
 *
 * "במאגר הארצי להוסיף את כל הערים של כל הארץ כולל צפון מרכז דרום ואילת."
 *
 * v49 fills the region from the city — for every row that HAS a city. Most do
 * not: a catalog row that came from a discovery search carries a name, a link
 * and a member count, and nothing else. Seeded as they were, 1,354 groups
 * gave a region filter with a few dozen rows behind it and a city list that
 * was mostly his own three towns.
 *
 * The name is the evidence, and it is good evidence: "דירות להשכרה בתל אביב",
 * "Квартиры в Хайфе", "לוח מודעות קריית שמונה". detectCity knows all 413
 * localities, both of the ways the name is really written (the Hebrew
 * preposition stuck to the front, the Russian case ending) and which names are
 * too ambiguous to read — see src/lib/social/cities.ts.
 *
 * ONE STATEMENT PER CITY, not per row: the rows are grouped by what was
 * found, so a thousand groups across forty cities is forty updates.
 *
 * IT ONLY EVER FILLS AN EMPTY CELL. A city somebody checked, or one that came
 * off a target row, is never written over by a guess from a name.
 */
/* ───────────────────────── כיסוי ארצי · הכיסוי האוטומטי ───────────────────
 *
 * "מאגר... שמכסה את כל הערים בישראל" · "אז תעשה את הקוד."
 *
 * ─── IT DOES ONE THING: IT TYPES A SEARCH ────────────────────────────────
 *
 * Everything else — opening Facebook, reading the results, writing them down,
 * the pacing, the burst guard, the activity line — is the path a search the
 * owner typed already takes. This queues the same `discover` command the
 * dashboard queues, with a phrase out of src/lib/social/coverage.ts, and that
 * is the whole of it. No new way to touch Facebook was invented, which is
 * also why it inherits every protection the old way has.
 *
 * ─── OFF UNLESS HE TURNED IT ON ──────────────────────────────────────────
 *
 * This is the one feature in the catalog that acts on his Facebook account,
 * so the default is off and the switch is in הגדרות. A machine that quietly
 * started searching because it updated itself would be the opposite of what
 * every rule in this file is for.
 *
 * ─── ONE AT A TIME, HOURS APART ──────────────────────────────────────────
 *
 * Six searches a day out of the box, SEVENTY-TWO at the ceiling — one every
 * twenty minutes — and never two in the same window: the stamp is written
 * before the command is queued, so a failure costs the interval rather than
 * retrying every five seconds. The plan is 4,543 phrases: the bare name of
 * all 413 localities first, then ten narrower phrases per city. At the
 * default that is two years and at the ceiling about nine weeks, which is
 * why the ORDER is the thing that matters, and it starts where he already
 * publishes.
 */
const COVERAGE_SETTING = 'coverage';

interface CoverageSettings {
  on?: boolean;
  perDay?: number;
  /** The steps already searched, as `topic|city`. */
  done?: string[];
  /** When the last search was queued. */
  at?: string;
}

/**
 * How long this process waits before READING the coverage setting again.
 *
 * ─── WHY THERE IS AN IN-MEMORY GATE IN FRONT OF A SETTINGS READ ──────────
 *
 * `done` is an append-only list of `topic|city` keys, one per completed
 * step, and the finished plan has 4,543 of them. Measured, not guessed: the
 * 413 city names in cities-data.ts are 5,409 bytes of UTF-8, so eleven
 * phrases' worth of keys is about 130 KB of JSON in one jsonb value.
 * getSetting reads `value` whole — there is no projection — and the tick is
 * five seconds apart. 130 KB × 17,280 ticks is 2.3 GB a day, pulled out of
 * Supabase to answer "is it time yet", on the account this file elsewhere
 * calls "already over its storage quota". Switching the feature OFF did not
 * help, because the read came before the `on` check.
 *
 * So the question is asked from memory first. After each read this process
 * knows the earliest instant a read could change its mind: the gap boundary
 * when the plan is running, five minutes when it is off or finished. Nothing
 * is cached except that instant — the setting itself is always read fresh
 * when it is read at all, so a pace he changes is honoured, and a switch he
 * turns off takes effect within five minutes at the worst.
 *
 * At the ceiling that is 72 reads a day instead of 17,280.
 */
let coverageReadAfter = 0;
const COVERAGE_RECHECK_MS = 5 * 60_000;
/** The "plan finished" line, once per process rather than once a week. */
let coverageDoneSaid = false;

async function coveragePass(): Promise<void> {
  const nowMs = Date.now();
  /* Asked from memory before anything crosses the wire. See coverageReadAfter. */
  if (nowMs < coverageReadAfter) return;

  const cfg = await getSetting<CoverageSettings>(COVERAGE_SETTING, {});
  /* OFF IS THE DEFAULT, and it is checked before anything else is read. */
  if (!cfg.on) {
    coverageReadAfter = nowMs + COVERAGE_RECHECK_MS;
    return;
  }

  const gapMs = coverageGapMs(clampCoveragePerDay(cfg.perDay));
  const lastMs = coverageLastRun(cfg.at, nowMs);
  if (lastMs && nowMs - lastMs < gapMs) {
    /* Nothing can happen before the gap opens, so nothing is asked until then. */
    coverageReadAfter = lastMs + gapMs;
    return;
  }

  const db = await workerDb();
  /*
   * WHERE HE ALREADY PUBLISHES COMES FIRST. Read fresh each time rather than
   * stored: a city he added this week should be searched this week.
   */
  const { data: targets } = await db
    .from('social_targets')
    .select('city')
    .eq('channel', 'facebook_group')
    .neq('city', '')
    .limit(1000);
  const mine = [...new Set(((targets ?? []) as { city: string }[]).map((t) => t.city).filter(Boolean))];

  const step = nextCoverageStep(cfg.done ?? [], mine);
  if (!step) {
    /*
     * THE PLAN IS FINISHED — and this branch is where it used to stop being
     * cheap.
     *
     * It re-stamped `at` only when the stamp was absent or a week old, and
     * the gap check in front of it is the only other thing in the way. So one
     * gap after the last search the check opened and never closed again:
     * every tick from then on read the setting, read up to a thousand
     * social_targets rows, rebuilt the 413-city plan and the 4,543-key Set,
     * found nothing, and returned. Seventeen thousand reads a day, for ever,
     * to re-learn one fact that cannot change. The old comment — "said once,
     * and then it stops asking" — was true of the log line only.
     *
     * Worse, the weekly test re-parsed the stamp raw: with a stamp that will
     * not parse, `NaN < x` is false and `!cfg.at` is false, so the re-stamp
     * and the line never happened at all and the every-tick read became
     * permanent. coverageLastRun, sixty lines up, guards exactly that.
     *
     * Nothing is written now. The terminal state is held in memory, where it
     * belongs, and the line is said once per process.
     */
    coverageReadAfter = nowMs + COVERAGE_RECHECK_MS;
    if (!coverageDoneSaid) {
      coverageDoneSaid = true;
      console.log('[worker] 🗺 כיסוי ארצי: כל הערים והנושאים בתוכנית כבר נסרקו.');
    }
    return;
  }

  /*
   * STAMPED AND MARKED BEFORE THE COMMAND IS QUEUED.
   *
   * If the search fails — Facebook asks for a login, the page does not load —
   * the step is spent and the next one runs in four hours. The alternative is
   * a phrase that cannot succeed being retried every tick for ever, which is
   * a loop of page loads against his account, which is the one thing this
   * whole design is about not doing. A failed phrase is simply searched again
   * when the plan comes round in a future version; nothing is lost but the
   * attempt.
   */
  /*
   * AND WRITTEN OVER A FRESH READ, NOT OVER THE COPY THE STEP WAS CHOSEN FROM.
   *
   * `saveWorkerSetting` is a plain upsert of the whole value, and the settings
   * screen writes the same row with the same read-modify-write shape. Writing
   * `{ ...cfg }` here, where `cfg` was read before a target query and a plan
   * walk, hands back every field as it was at the start — including `on`. So
   * an owner who turned the switch off in that window had it turned back on
   * by this write, and the scan carried on against his account with the
   * screen showing OFF. A kill switch that a background write can undo is not
   * a kill switch.
   *
   * Re-reading costs one round trip and settles it: `on` and `perDay` come
   * from the newest row, and `done` is the UNION, so neither side's progress
   * is lost if both write at once. The Set also stops a replayed step from
   * appending the same key twice.
   */
  const fresh = await getSettingFresh<CoverageSettings>(COVERAGE_SETTING, {});
  if (!fresh.on) {
    coverageReadAfter = nowMs + COVERAGE_RECHECK_MS;
    return;
  }
  await saveWorkerSetting(COVERAGE_SETTING, {
    ...fresh,
    done: [...new Set([...(fresh.done ?? []), step.key])],
    at: new Date(nowMs).toISOString(),
  });
  coverageReadAfter = nowMs + gapMs;

  const { error } = await db.from('social_worker_commands').insert({
    worker_id: null,
    command: 'discover',
    /* `deep` asks the scan to read the whole result list — see DEEP_PASSES.
       Nobody is watching this one, so the extra screenfuls are free.
       `auto` is what runCommands holds back while the machine is paused,
       rate-limited, waiting for a human, or has a publication due — see
       autoCommandHold. Without it the gates below only stop the QUEUING. */
    payload: { query: step.phrase, deep: '1', auto: 'coverage' },
  });
  if (error) {
    console.error('[worker] ✗ כיסוי ארצי: לא הצלחנו לתזמן חיפוש:', error.message);
    return;
  }

  /*
   * AND WHAT IT FINDS GOES INTO THE CATALOG WITHOUT WAITING A WEEK: clearing
   * the weekly stamp makes the next tick carry the new rows across. The pass
   * itself is a handful of database statements, so bringing it forward costs
   * nothing and the owner sees the groups the same day.
   */
  const maintenance = await getSetting<{ catalogSyncAt?: string }>('maintenance', {});
  await saveWorkerSetting('maintenance', { ...maintenance, catalogSyncAt: '' });

  console.log(`[worker] 🗺 כיסוי ארצי: מחפש "${step.phrase}" (${step.city}).`);
  await logActivity(
    'info',
    'coverage_search',
    `כיסוי ארצי: חיפוש "${step.phrase}". מה שיימצא ייכנס למאגר הארצי.`,
    { city: step.city, topic: step.topic.id },
  );
}

async function catalogCityPass(): Promise<void> {
  /*
   * ─── NOT ON THE WEEKLY CLOCK ─────────────────────────────────────────
   *
   * catalogSync carries what this PC knows into the catalog, and once a week
   * is right for that: it is about groups the owner's searches found, and
   * those arrive slowly.
   *
   * This is different work with a different shape. It is a one-time repair
   * of rows that are already in the table — 1,354 of them the day the
   * catalog was seeded — and until it runs, the region filter is empty and
   * the city list is three towns. Making the owner wait a week for a screen
   * that is already on his phone is the wrong answer; so it has its own
   * stamp, it is cheap to ask, and it stops asking the moment there is
   * nothing left to fill.
   */
  const nowMs = Date.now();
  const seen = await getSetting<{ catalogCityAt?: string }>('maintenance', {});
  const last = Date.parse(seen.catalogCityAt ?? '');
  const lastMs = Number.isFinite(last) && last <= nowMs ? last : 0;
  if (lastMs && nowMs - lastMs < CATALOG_CITY_EVERY_MS) return;

  const db = await workerDb();
  /* ONE COUNT, and it is how this stays free once the work is done: a head
     count sends no rows, and on a filled catalog the answer is zero and the
     pass ends here. */
  const { count, error } = await db
    .from('social_group_catalog')
    .select('external_id', { count: 'exact', head: true })
    .eq('city', '')
    .neq('name', '');
  /* A table that is not there yet (the migration has not been run) is not an
     error worth a line every hour. */
  if (error) return;
  await saveWorkerSetting('maintenance', { ...seen, catalogCityAt: new Date(nowMs).toISOString() });
  if (!count) return;

  await fillCatalogCities(db);
}

async function fillCatalogCities(db: Awaited<ReturnType<typeof workerDb>>): Promise<void> {
  const byCity = new Map<string, string[]>();
  let read = 0;
  for (let from = 0; read < CATALOG_CITY_MAX; from += CATALOG_CITY_PAGE) {
    const { data, error } = await db
      .from('social_group_catalog')
      .select('external_id, name')
      .eq('city', '')
      .neq('name', '')
      .order('external_id', { ascending: true })
      .range(from, from + CATALOG_CITY_PAGE - 1);
    if (error) {
      console.error('[worker] ✗ קריאת הקבוצות בלי עיר נכשלה:', error.message);
      return;
    }
    const rows = (data ?? []) as { external_id: string; name: string }[];
    read += rows.length;
    for (const r of rows) {
      const city = detectCity(r.name);
      /* OTHER_CITY is "I could not tell", not a city. Writing it would fill
         the column with a value that means nothing and stop this pass from
         ever looking at the row again. */
      if (!city || city === OTHER_CITY) continue;
      const list = byCity.get(city) ?? [];
      list.push(r.external_id);
      byCity.set(city, list);
    }
    if (rows.length < CATALOG_CITY_PAGE) break;
  }
  if (!byCity.size) return;

  let filled = 0;
  for (const [city, ids] of byCity) {
    const region = regionOf(city);
    for (let i = 0; i < ids.length; i += CATALOG_PUBLISH_BATCH) {
      const slice = ids.slice(i, i + CATALOG_PUBLISH_BATCH);
      const { error } = await db
        .from('social_group_catalog')
        .update({ city, ...(region ? { region } : {}), updated_at: new Date().toISOString() })
        /* The condition is repeated in the write: another machine may have
           filled the same row between the read and here, and its answer is
           no worse than ours. */
        .eq('city', '')
        .in('external_id', slice);
      if (error) {
        console.error('[worker] ✗ מילוי העיר במאגר נכשל:', error.message);
        return;
      }
      filled += slice.length;
    }
  }
  console.log(`[worker] 🗺 מאגר ארצי: ${filled} קבוצות קיבלו עיר לפי שמן${read >= CATALOG_CITY_MAX ? ' (יש עוד — יימשך בסנכרון הבא)' : ''}.`);
  await logActivity(
    'info',
    'catalog_sync',
    `${filled} קבוצות במאגר הארצי קיבלו עיר לפי שם הקבוצה${read >= CATALOG_CITY_MAX ? ', והשאר יושלמו בסנכרון הבא' : ''}.`,
    { filled, scanned: read },
  );
}

/**
 * Once every seven days: carry what this PC knows into the national catalog.
 *
 * @returns nothing. It is silent when there is nothing to carry.
 */
async function catalogSync(): Promise<void> {
  const nowMs = Date.now();
  const seen = await getSetting<{ catalogSyncAt?: string }>('maintenance', {});
  const last = Date.parse(seen.catalogSyncAt ?? '');
  /* A stamp in the FUTURE is treated as never, exactly as nightlyDue() does
     it and for the same reason: a wrong clock must not switch the sync off
     until the date catches up. */
  const lastMs = Number.isFinite(last) && last <= nowMs ? last : 0;
  if (lastMs && nowMs - lastMs < CATALOG_SYNC_EVERY_MS) return;

  const db = await workerDb();
  /*
   * STAMPED BEFORE THE WORK, like the nightly check above. If the writes
   * below fail — a missing table on a database that has not run v48, a
   * permissions error — the next attempt is in a week rather than in five
   * seconds, for ever.
   */
  await saveWorkerSetting('maintenance', { ...seen, catalogSyncAt: new Date(nowMs).toISOString() });

  const facts = await catalogFacts(db);
  if (!facts.size) return;

  const ids = [...facts.keys()];
  /* What the catalog already holds, read in the same batches the writes use. */
  const held = new Map<string, Record<string, unknown>>();
  for (let i = 0; i < ids.length; i += CATALOG_PUBLISH_BATCH) {
    const slice = ids.slice(i, i + CATALOG_PUBLISH_BATCH);
    const { data, error } = await db
      .from('social_group_catalog')
      .select('external_id, name, image_url, members, privacy, city, region, category, language')
      .in('external_id', slice);
    if (error) {
      /* The one error worth a sentence: the table is not there yet. Said
         once a week, not once a tick. */
      console.error('[worker] ✗ קריאת המאגר הארצי נכשלה:', error.message);
      return;
    }
    for (const row of (data ?? []) as { external_id: string }[]) held.set(row.external_id, row);
  }

  /* ── the ones the catalog has never seen ────────────────────────────── */
  const fresh = ids.filter((id) => !held.has(id)).map((id) => facts.get(id) as CatalogFact);
  let added = 0;
  for (let i = 0; i < fresh.length; i += CATALOG_PUBLISH_BATCH) {
    const slice = fresh.slice(i, i + CATALOG_PUBLISH_BATCH);
    const { error } = await db.from('social_group_catalog').insert(
      slice.map((f) => ({
        external_id: f.external_id,
        name: f.name,
        url: f.url,
        image_url: f.image_url,
        members: f.members,
        privacy: f.privacy,
        /* The city it was filed under, or the one its own NAME says. A
           catalog row that came from a discovery search carries no city at
           all, and a catalog nobody can filter by city is not a catalog. */
        city: f.city || detectCity(f.name || ''),
        /* The category a group's own NAME says it is — never the phrase that
           found it, because Facebook's search returns names that carry
           neither word. See detectTopic. */
        category: f.category || detectTopic(f.name),
        language: catalogLanguage(f.name),
        /* The region follows from the city, by the one table in
           src/lib/social/cities-data.ts — the same one v49 fills the existing
           rows from. A city nobody recognises leaves it empty rather than
           guessing a region. */
        region: regionOf(f.city || detectCity(f.name || '')),
        last_seen_at: new Date().toISOString(),
      })),
    );
    if (error) {
      console.error('[worker] ✗ הוספה למאגר הארצי נכשלה:', error.message);
      break;
    }
    added += slice.length;
  }

  /* ── and the ones whose details moved ───────────────────────────────── */
  /*
   * ONLY WHAT REALLY CHANGED, field by field.
   *
   * An UPDATE per group per week over thousands of rows would be thousands
   * of round trips for nothing — a group's name changes once a year. And
   * `last_seen_at` is written only with a real change, which is what makes
   * the "עודכן לאחרונה" line on the screen mean something: the last time the
   * catalog actually learned something, not the last time a loop ran.
   */
  let changed = 0;
  let left = 0;
  for (const id of ids) {
    const row = held.get(id);
    if (!row) continue;
    const f = facts.get(id) as CatalogFact;
    const patch: Record<string, unknown> = {};
    /* A name is only ever replaced by a non-empty one: an empty name in a
       discovery row is "not read yet", not "this group has no name". */
    if (f.name && f.name !== row.name) patch.name = f.name;
    if (f.image_url && f.image_url !== row.image_url) patch.image_url = f.image_url;
    if (typeof f.members === 'number' && f.members !== row.members) patch.members = f.members;
    if (f.privacy !== 'unknown' && f.privacy !== row.privacy) patch.privacy = f.privacy;
    /* A city or a category the owner filled in is better evidence than an
       empty column — but his empty is never written over somebody else's
       answer. */
    if (f.city && f.city !== row.city) patch.city = f.city;
    const category = f.category || detectTopic(f.name || String(row.name ?? ''));
    /* "כללי" is the ABSENCE of a better answer, so it only ever fills an
       empty column. A row that already carries a real category keeps it: one
       the owner filed himself on the group's own screen, the "דוברי רוסית"
       a bulk action filed, or one an earlier name said out loud. A name that
       stopped saying what the group is about is not evidence that the group
       changed, and overwriting the answer with "general" would delete it. */
    const fills = category !== GENERAL_CATEGORY || !row.category;
    if (category && category !== row.category && fills) patch.category = category;
    /* The language is recomputed from the name that is about to be stored,
       so a row the one-time seeding could not classify is corrected here. */
    const language = catalogLanguage(f.name || String(row.name ?? ''));
    if (language && language !== row.language) patch.language = language;
    /* The region follows the city — including on a row that was seeded before
       the country list existed, or whose city was only learned later. */
    const region = regionOf((patch.city as string) ?? String(row.city ?? ''));
    if (region && region !== row.region) patch.region = region;
    if (!Object.keys(patch).length) continue;
    if (changed >= CATALOG_SYNC_MAX_UPDATES) {
      left += 1;
      continue;
    }
    patch.last_seen_at = new Date().toISOString();
    patch.updated_at = new Date().toISOString();
    const { error } = await db.from('social_group_catalog').update(patch).eq('external_id', id);
    if (error) {
      console.error('[worker] ✗ עדכון המאגר הארצי נכשל:', error.message);
      break;
    }
    changed += 1;
  }

  if (!added && !changed) return;
  console.log(`[worker] 🗂 מאגר ארצי: ${added} קבוצות נוספו, ${changed} עודכנו${left ? `, ${left} יחכו לשבוע הבא` : ''}.`);
  await logActivity(
    'info',
    'catalog_sync',
    `מאגר הקבוצות הארצי סונכרן: ${added} קבוצות נוספו ו-${changed} עודכנו מתוך מה שהמחשב הזה כבר מכיר.${
      left ? ` ${left} קבוצות נוספות יעודכנו בסנכרון הבא.` : ''
    }`,
    { added, changed, left },
  );
}

/**
 * ONE GROUP, TWO TABLES, AND THEY HAD STOPPED AGREEING.
 *
 * "יש חוסר סנכרון בין הקבוצות, באפליקציה רושם לי שאני חבר בקבוצה הזאת
 *  ובאפליקציה לא."
 *
 * Three places in this file switch a group OFF the moment Facebook's own page
 * prints "אי אפשר לפרסם" — the nightly check above, a publication that is
 * refused, and leaving a group from inside the app. All three write
 * `social_targets`: `enabled: false`, `last_status: 'left'`. NONE of them
 * touches `social_discovery_groups.membership`, which is the column גילוי
 * קבוצות draws the חבר badge from — so the app knew perfectly well that the
 * account cannot post there and went on telling him he was a member.
 *
 * The screen no longer believes the stale column (client.ts, TargetFacts),
 * and this is the other half: the stored row stops saying it too, so the
 * counts on the "הקבוצות שלך בפייסבוק" card and anything else that reads the
 * column are counting the same groups the screen is showing.
 *
 * WHAT IT WILL NOT DO. Raise anything — a group that is on and healthy is not
 * evidence of a membership and is left exactly as it is. Touch a group he
 * switched back on by hand: `enabled` must be false as well, because that
 * pair is what all three writers set together and a re-enabled group carries
 * yesterday's status word. Delete, hide, or unlink anything: as in
 * reconcileJoined, what goes is one wrong sentence and nothing else.
 *
 * Once a night, with the check it belongs to, and silent when there is
 * nothing to say.
 *
 * @returns how many rows stopped claiming a membership.
 */
async function withdrawRefusedMemberships(): Promise<number> {
  const db = await workerDb();
  const { data: refused, error: read } = await db
    .from('social_targets')
    .select('external_id')
    .eq('channel', 'facebook_group')
    .eq('last_status', 'left')
    .eq('enabled', false)
    .neq('external_id', '');
  if (read) {
    console.error('[worker] ✗ סנכרון סימון החברות נכשל:', read.message);
    return 0;
  }
  const ids = (refused ?? []).map((r) => (r as { external_id: string }).external_id).filter(Boolean);
  if (!ids.length) return 0;

  /* In batches, for the same reason reconcileJoined is: this is an in(...)
     list in a URL and his own account has passed a hundred and sixty groups. */
  let lowered = 0;
  for (let at = 0; at < ids.length; at += 100) {
    const { data: wrote, error } = await db
      .from('social_discovery_groups')
      .update({ membership: 'none' })
      .eq('membership', 'member')
      .in('external_id', ids.slice(at, at + 100))
      .select('id');
    if (error) {
      console.error('[worker] ✗ סנכרון סימון החברות נכשל:', error.message);
      return lowered;
    }
    lowered += wrote?.length ?? 0;
  }
  if (lowered) {
    console.log(`[worker]    ${lowered} קבוצות שפייסבוק לא מאפשרת לפרסם בהן — הסימון "חבר" הוסר מהן`);
    await logActivity(
      'info',
      'membership_synced',
      `${lowered} קבוצות שפייסבוק לא מאפשרת לפרסם בהן מהחשבון הזה כבר לא מסומנות "חבר" במסך גילוי הקבוצות.`,
      { groups: lowered },
    );
  }
  return lowered;
}

/**
 * The worker's own settings writer.
 *
 * getSetting() has been here from the beginning and nothing in this file ever
 * needed to write one back. Same conflict-target discovery as the browser's
 * saveSetting() in client.ts, and for the same reason — see tenant.ts.
 */
async function saveWorkerSetting(key: string, value: unknown): Promise<void> {
  const db = await workerDb();
  const res = await upsertScoped(
    (onConflict) => db.from('social_settings').upsert({ key, value }, { onConflict }),
    'tenant_id,key',
    'key',
  );
  if (res.error) console.error(`[worker] ✗ שמירת ההגדרה "${key}" נכשלה:`, res.error.message);
  /* WHETHER OR NOT IT SAVED. On success the cached copy is behind the row; on
     failure it may be behind a PARTIAL write, and either way the honest answer
     for the rest of this tick is "go and look". */
  settingsThisTick?.delete(key);
}

/* ------------------------------------------------------ group profiles */

const PROFILES_PER_TICK = 2;

/**
 * While idle: groups that were pasted in but never visited get their real
 * name and picture from Facebook (read-only visit), a couple per tick so
 * 40 new groups trickle in over a few minutes.
 */
/**
 * How long a row that a chore could not work out is left alone. Long enough
 * that a permanent failure costs two windows an hour instead of seven hundred,
 * short enough that something the owner fixes on Facebook is picked up in the
 * same sitting.
 */
const CHORE_BACKOFF_MS = 30 * 60_000;

/** Has this row been tried too recently to be worth another window? */
function inBackOff(state: WorkerState, key: string): boolean {
  return (state.retryAfter?.get(key) ?? 0) > Date.now();
}

/** Record that this row was tried and came back with nothing usable. */
function backOff(state: WorkerState, key: string): void {
  (state.retryAfter ??= new Map()).set(key, Date.now() + CHORE_BACKOFF_MS);
}

/**
 * Turn share links into real group addresses.
 *
 * Facebook's app gives https://www.facebook.com/share/g/<token> on "העתק
 * קישור", which is a redirect rather than an address. The dashboard cannot
 * follow it — a browser on the owner's phone cannot read facebook.com across
 * origins — but this worker has a real browser and a real session, so it
 * follows it here and writes back what Facebook resolved it to.
 *
 * Until that happens the row is not publishable, and nothing in this file has
 * to remember that: its url is not a /groups/ address, so parseGroupUrl
 * refuses it in the adapter exactly as it refuses any other stranger.
 */
async function resolveShareLinks(state: WorkerState, headless: boolean): Promise<void> {
  if (state.browserState === 'disconnected' || !session.hasProfile()) return;
  const db = await workerDb();
  const { data } = await db
    .from('social_targets')
    .select('id, url, name, external_id')
    .eq('channel', 'facebook_group')
    .like('external_id', `${PENDING_SHARE_PREFIX}%`)
    .order('created_at')
    .limit(PROFILES_PER_TICK);
  if (!data?.length) return;

  for (const target of data as { id: string; url: string; name: string; external_id: string }[]) {
    if (stopping) break;
    /* Tried recently and it did not resolve — see backOff(). Nothing about
       this row changes in five seconds, and a window per five seconds over a
       link Facebook will never resolve is the whole complaint. */
    if (inBackOff(state, `share:${target.id}`)) continue;
    const page = await session.newPage(headless, 'קישור שיתוף');
    try {
      await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      /* The address bar can still be showing the share link when the load
         settles — the same race /me had. Wait for it to stop saying /share/. */
      await page
        .waitForFunction(() => !/^\/share\//i.test(location.pathname), undefined, { timeout: 15_000 })
        .catch(() => undefined);
      const resolved = parseGroupUrl(page.url());
      if (!resolved) {
        console.log(`[worker] ℹ הקישור של "${target.name}" עוד לא נפתר לכתובת קבוצה.`);
        backOff(state, `share:${target.id}`);
        continue;
      }
      /* Somebody may have added the same group by its real address already.
         Two rows for one group would publish to it twice. */
      const { data: clash } = await db
        .from('social_targets')
        .select('id')
        .eq('channel', 'facebook_group')
        .eq('external_id', resolved.externalId)
        .neq('id', target.id)
        .maybeSingle();
      if (clash) {
        await db.from('social_targets').delete().eq('id', target.id);
        await logActivity('info', 'group_share_duplicate', `הקבוצה "${target.name}" כבר קיימת ברשימה — הקישור הכפול הוסר.`);
        continue;
      }
      await db.from('social_targets').update({ external_id: resolved.externalId, url: resolved.url }).eq('id', target.id);
      console.log(`[worker] ✓ קישור השיתוף נפתר: ${resolved.url}`);
      await logActivity('info', 'group_share_resolved', `הקבוצה "${target.name}" מוכנה לפרסום.`, { url: resolved.url });
    } catch (err) {
      console.error('[worker] ℹ פתיחת קישור השיתוף נכשלה:', err instanceof Error ? err.message.split('\n')[0] : err);
      backOff(state, `share:${target.id}`);
    } finally {
      await page.close().catch(() => undefined);
    }
  }
}

async function syncGroupProfiles(state: WorkerState, headless: boolean): Promise<void> {
  if (state.browserState === 'disconnected' || !session.hasProfile()) return;
  const db = await workerDb();
  const { data } = await db
    .from('social_targets')
    .select('id, url, name, external_id, image_url')
    .eq('channel', 'facebook_group')
    .is('last_synced_at', null)
    .order('created_at')
    .limit(PROFILES_PER_TICK);
  if (!data?.length) return;

  /*
   * HOW MANY GROUPS IN A ROW CAME BACK BLANK.
   *
   * One blank group is a group — deleted, renamed, gone private, a page
   * Facebook served oddly this minute. Two in a row is the account: a login
   * wall or a checkpoint answers every address the same way. The difference
   * matters because the two need opposite handling, and treating the first
   * as the second is the bug the owner filmed twice.
   */
  let blind = 0;

  for (const target of data) {
    /* Blank last time and left alone since — see backOff(). Checked before
       the window opens, because after it the window has already cost what it
       costs. */
    if (inBackOff(state, `profile:${target.id}`)) continue;
    const page = await session.newPage(headless, 'פרטי קבוצה');
    try {
      /*
       * THE PICTURE ONLY WHEN THERE ISN'T ONE — which is what makes a sweep
       * over every group affordable.
       *
       * The cover work is about sixteen of the twenty-seven seconds a group
       * costs, most of it a `networkidle` wait Facebook does not satisfy. A
       * group that already has its picture does not need it re-cropped to
       * answer "can this account still post here", so the check over a hundred
       * groups goes from about an hour to about twenty minutes.
       *
       * Nothing is lost: "בדוק קבוצה מחדש" on a single group clears image_url
       * along with last_synced_at, so the deliberate refresh still fetches a
       * new cover — which is the only time anybody wants one.
       */
      const profile = await readGroupProfile(page, target.url, !((target as { image_url?: string }).image_url ?? ''));
      if (!profile) {
        /*
         * THE ENDLESS WINDOWS, AND THE LINE THAT CAUSED THEM.
         *
         * This used to be `state.lastCheckAt = 0; return;` — "the session
         * looks dead, let the job path report it" — and it wrote NOTHING to
         * the row. The row is selected by `last_synced_at IS NULL` ordered by
         * created_at, so the next tick picked the very same group, got the
         * same blank answer, and returned again: a browser window every five
         * seconds, for ever, over ONE bad group at the head of the queue,
         * while the account was signed in perfectly well the whole time.
         *
         * It was never safe to assume the session. readGroupProfile returns
         * null whenever classifyPage does not say 'ok', and a deleted group,
         * a group gone private, or a page Facebook decided to render behind a
         * prompt all look identical from here to an expired login.
         *
         * So: RECORD THE ATTEMPT, always. The stamp is what lets the sweep
         * reach group two. Nothing is lost — the nightly check clears
         * last_synced_at again tonight, so a group that was merely having a
         * bad minute is asked again, and `last_error` says what happened in
         * the meantime rather than leaving the groups screen silent.
         */
        blind += 1;
        backOff(state, `profile:${target.id}`);
        await db
          .from('social_targets')
          .update({
            last_synced_at: new Date().toISOString(),
            last_error:
              'לא הצלחנו לקרוא את פרטי הקבוצה — ייתכן שפייסבוק ביקש אימות, או שהקבוצה נמחקה או הפכה לפרטית. נבדוק שוב בבדיקה הלילית הבאה.',
          })
          .eq('id', target.id);
        console.log(`[worker] ℹ "${target.name}": לא הצלחנו לקרוא את פרטי הקבוצה.`);
        /*
         * Two in a row is the account, not the groups. Stop the sweep and ask
         * for ONE session check — which, if the login really has expired,
         * raises attention and stops every chore at the top of the next tick.
         * That bounds a dead session to two error stamps instead of marking
         * every group the owner has.
         */
        if (blind >= 2) {
          state.recheckSession = true;
          return;
        }
        continue;
      }
      blind = 0;
      const patch: Record<string, unknown> = { last_synced_at: new Date().toISOString() };
      // The name is always Facebook's own, so the list reads exactly like Facebook.
      if (profile.name) {
        patch.name = profile.name;
        patch.city = detectCity(profile.name);
      }
      if (profile.image) {
        const ext = profile.image.contentType.includes('png') ? 'png' : 'jpg';
        const objectPath = `groups/${target.id}.${ext}`;
        const { error } = await db.storage.from('social-media').upload(objectPath, profile.image.bytes, { contentType: profile.image.contentType, upsert: true, cacheControl: '86400' });
        /*
         * This used to be `if (!error)` and nothing else, so the same missing
         * UPDATE policy that blocked the avatar also quietly stopped a group
         * from ever showing a NEW picture after its first one — a refresh that
         * looked like it worked and changed nothing.
         */
        if (error) console.error(`[worker] ✗ העלאת תמונת הקבוצה "${target.name}" נכשלה:`, error.message);
        else patch.image_url = `${db.storage.from('social-media').getPublicUrl(objectPath).data.publicUrl}?v=${Date.now()}`;
      }
      /*
       * YOU LEFT THIS GROUP — turn it off, and say which of the two it was.
       *
       * Asked for after the owner left a group on Facebook and watched the
       * app go on counting it: "אם אני יוצא מקבוצה כזאת או אחרת אני רוצה שהוא
       * יצא מייד גם באפליקציה שלנו".
       *
       * `enabled: false` rather than a new column and another migration:
       * rules.ts already skips a target that is off, the groups screen already
       * counts and filters by it, and the owner already has a switch to put it
       * back. What was missing was anything writing it.
       *
       * ONLY ON A POSITIVE ANSWER. profile.canPost is null when the check
       * could not run and false only when Facebook's own page says the account
       * cannot post here. A group is never switched off because a selector
       * went missing — that failure belongs to the publication, which reports
       * it, and not to the owner's list of groups.
       *
       * And never switched back ON: an owner who paused a group by hand did so
       * for their own reasons, and a sync that re-enabled it would be the
       * machine overruling a person.
       */
      /*
       * AND NOT WHILE SIGNED IN AS A PAGE — the same guard runJob carries, by
       * the other road, and the one this sweep was missing.
       *
       * "cannot post here" means "you have left the group" only for a personal
       * profile. For a Page it usually means the group's admin does not allow
       * Pages, which is true of most of them — see the long note on
       * `state.asPage` in runJob, which says in full what happens without this:
       * "one round published as a Page would have retired every group whose
       * admin does not allow Pages — silently, permanently, and invisibly
       * until the owner noticed their list had shrunk."
       *
       * This sweep is worse than that round, because nightlyGroupCheck clears
       * last_synced_at on EVERY enabled group, so it walks the whole list
       * between 02:00 and 04:00. Switching a group off here also destroys its
       * queued publications: rules.ts turns every row for a disabled target
       * into a terminal `skipped` on its next claim.
       *
       * So while a Page is signed in, a negative answer is not acted on at
       * all. The group is left exactly as it is, and the publication path
       * (runJob) still reports it per row, naming the Page.
       */
      if (profile.canPost === false && !state.asPage) {
        patch.enabled = false;
        patch.last_status = 'left';
        patch.last_error = 'פייסבוק אומרת שאי אפשר לפרסם בקבוצה הזו מהחשבון הזה — כנראה יצאתם ממנה. הקבוצה כובתה ולא ייכנסו אליה פרסומים חדשים.';
        console.log(`[worker] ⛔ "${patch.name ?? target.name}": אי אפשר לפרסם — הקבוצה כובתה.`);
        await logActivity('warn', 'target_left', `כובתה הקבוצה "${patch.name ?? target.name}" — אי אפשר לפרסם בה מהחשבון הזה`, { targetId: target.id });
      } else if (profile.canPost === true) {
        /* It can post, so whatever the last failure said about this group is
           no longer true. Left in place it would sit on the groups screen for
           ever, describing a problem that has been fixed. */
        patch.last_error = '';
      }
      await db.from('social_targets').update(patch).eq('id', target.id);
      console.log(`[worker] ℹ פרטי קבוצה: "${patch.name ?? target.name}"${profile.image ? ' + תמונה' : ''}`);
    } catch (err) {
      // last_error is printed verbatim on the groups screen, so it gets the
      // same scrubbed Hebrew treatment as every other stored failure.
      await db
        .from('social_targets')
        .update({ last_synced_at: new Date().toISOString(), last_error: `משיכת פרטים נכשלה: ${safeError(err, 'לא הצלחנו לקרוא את פרטי הקבוצה.')}` })
        .eq('id', target.id);
    } finally {
      await page.close().catch(() => undefined);
    }
    await sleep(4000);
  }
}

/**
 * Ids per `in(...)` statement against social_discovery_groups.
 *
 * The same hundred the other three id lists in this project use, and for the
 * same reason: the list goes in the URL. See recordDiscovered.
 */
const DISCOVERY_ID_CHUNK = 100;

/* ----------------------------------------------------------- commands */

/**
 * Why an AUTOMATIC command may not open Facebook this tick, or '' if it may.
 *
 * ─── THE GATES HAVE TO BE WHERE THE WORK HAPPENS ─────────────────────────
 *
 * coveragePass sits below four gates — paused, rate-limit freeze, waiting for
 * a human, disconnected — and a comment there said that meant "a machine in
 * any of those states never starts new work with the owner's account". It did
 * not. Those gates stop a search being QUEUED. The search itself runs in
 * runCommands, the first statement of the tick, above all of them. The
 * sequence that matters: a tick queues a coverage search, a publishing lane
 * in the SAME tick reads Facebook's rate-limit notice and writes the freeze,
 * the idle wait sees a pending row and wakes the loop at once, and the next
 * tick opens a fresh thirty-pass search against the account Facebook is in
 * the middle of limiting — and only then returns 'הפרסום מוקפא'.
 *
 * So the gate moved to the command loop, where the browser actually opens,
 * and it holds the row rather than failing it: the step is already marked
 * done, so dropping the command would lose that city for good. One automatic
 * command can be pending at a time (coveragePass is itself behind the gates
 * and queues one per interval), so holding is bounded at one row.
 *
 * The due-publication clause is the last one for a reason: it is the only one
 * that costs a query, it is only asked when an automatic command is actually
 * waiting, and it is what makes the two sentences on the settings screen —
 * "ורק כשאין פרסום שממתין" — true. A deep search holds this serial tick for
 * up to about three minutes before the due-row query is even reached, which
 * at the new ceiling is a sixth of the day in which a row whose minute has
 * come cannot be claimed. Publishing comes first; that is the whole order of
 * priorities in this file.
 *
 * A command the OWNER typed is not held by any of this. He asked for it, he
 * is watching the spinner, and pausing the publishing queue is not an
 * instruction to break the search box.
 */
async function autoCommandHold(state: WorkerState, control: ControlSettings): Promise<string> {
  if (control.paused) return 'התורים מושהים בלוח הבקרה';
  if (control.rateLimitedUntil) {
    const until = new Date(control.rateLimitedUntil);
    if (Number.isFinite(until.getTime()) && until.getTime() > Date.now()) return 'הפרסום מוקפא אחרי הגבלת קצב מפייסבוק';
  }
  if (state.freezeHold) return 'הפרסום מוקפא אחרי הגבלת קצב מפייסבוק';
  if (state.attention) return 'משהו ממתין לטיפול ידני';
  if (state.browserState === 'disconnected') return 'אין חיבור לפייסבוק';
  const db = await workerDb();
  /*
   * ─── AND IT COUNTS THE SAME ROWS THE PUBLISHER WOULD CLAIM ─────────────
   *
   * The first version of this asked only `status='scheduled'` and
   * `scheduled_at <= now`, while the due query in tick (the one that actually
   * claims a row) adds two filters: `target.channel = 'facebook_group'` and,
   * once a second account exists, queueScope. Two queries that disagree about
   * what "a publication is due" means give a brake that engages on rows the
   * brake's own publisher would never take — and the failure is silent and
   * one-directional: a row belonging to another account, which THIS worker
   * will never publish, holds the automatic search for ever. "חיפוש שלא רץ
   * לעולם" is the exact complaint this whole feature exists to answer, so a
   * fail-safe that produces it is not safe.
   *
   * It is a no-op today — queueScope returns null at one account or fewer, so
   * nothing is narrowed — and that is precisely when to make the two agree,
   * rather than after a second account has been added and somebody is
   * wondering why the catalog stopped filling.
   */
  const scope = queueScope(state);
  let due = db
    .from('social_queue')
    .select('id, target:social_targets!inner(channel, account_id)', { count: 'exact', head: true })
    .eq('status', 'scheduled')
    .eq('target.channel', 'facebook_group')
    .lte('scheduled_at', new Date().toISOString());
  if (scope) due = due.or(`account_id.eq.${scope},account_id.is.null`, { referencedTable: 'target' });
  const { count, error } = await due;
  /* A failed count holds the command: the cheap answer is the safe one. */
  if (error) return 'לא הצלחנו לבדוק אם יש פרסום שממתין';
  if ((count ?? 0) > 0) return 'יש פרסום שממתין';
  return '';
}

/** The last reason an automatic command was held, so it is said once. */
let autoHeldFor = '';

async function runCommands(state: WorkerState, headless: boolean, browser: BrowserSettings, control: ControlSettings): Promise<void> {
  const db = await workerDb();
  const { data } = await db
    .from('social_worker_commands')
    .select('*')
    .eq('status', 'pending')
    .or(`worker_id.eq.${state.id},worker_id.is.null`)
    .order('created_at')
    .limit(5);
  for (const cmd of (data ?? []) as (WorkerCommand & { payload?: { user?: string; pass?: string; name?: string; query?: string; source?: string ; deep?: string; auto?: string; urls?: unknown[]; url?: string } })[]) {
    /*
     * AN AUTOMATIC COMMAND WAITS FOR A QUIET MACHINE. See autoCommandHold.
     * `continue`, not `break`: a held coverage search must not stand in front
     * of a login the owner is waiting on.
     */
    if (cmd.payload?.auto === 'coverage') {
      const held = await autoCommandHold(state, control);
      if (held) {
        if (autoHeldFor !== held) {
          autoHeldFor = held;
          console.log(`[worker] 🗺 כיסוי ארצי: החיפוש האוטומטי ממתין — ${held}.`);
        }
        continue;
      }
      autoHeldFor = '';
    }
    /*
     * CLAIMING A COMMAND ALSO EMPTIES IT.
     *
     * A login command may carry the customer's Facebook username and password,
     * because the whole point of selling this is that they enter their own
     * details on their own phone rather than walking to the machine. That
     * makes the row a one-time envelope, not a record: it is wiped in the same
     * statement that claims the command, before a browser window even opens,
     * and the only copy left is the local const below, which goes out of scope
     * when this iteration ends.
     *
     * Wiping it here rather than after the login also means a command that
     * crashes, or a worker that dies mid-login, does not leave anything
     * sitting in the database waiting for the next poll.
     */
    const entered = cmd.payload?.user && cmd.payload?.pass ? { user: cmd.payload.user, pass: cmd.payload.pass } : null;
    const claimed = await claimCommand(cmd.id, state.id, { status: 'running' });
    if (!claimed) continue;
    // The command NAME only. Its payload is never printed, here or anywhere.
    console.log(`[worker] פקודה: ${cmd.command}`);
    let result = '';
    let raw = '';
    let ok = true;
    try {
      if (cmd.command === 'login') {
        await heartbeat(state, 'online', browser.debugMode, 'needs_auth');
        const r = await session.interactiveLogin(entered, { onChallenge: (shot) => askOnScreen(state, shot) });
        await clearChallenge(state);
        state.browserState = r.state;
        state.lastCheckAt = Date.now();
        if (r.state === 'connected') {
          state.attention = '';
          /* A fresh login is the one moment the account may have CHANGED, so
             it is re-read rather than left on whoever was signed in before. */
          const who = await session.checkLogin(headless).catch(() => null);
          await recordAccount(state, who?.account);
        }
        result = r.detail;
      } else if (cmd.command === 'check') {
        const r = await session.checkLogin(headless);
        state.browserState = r.state;
        state.lastCheckAt = Date.now();
        await recordAccount(state, r.account);
        if (r.state === 'connected') state.attention = '';
        else state.attention = r.detail;
        result = r.detail;
      } else if (cmd.command === 'logout') {
        await session.logout();
        state.browserState = 'disconnected';
        state.attention = '';
        /*
         * AND FORGET WHOSE SESSION IT WAS.
         *
         * Disconnecting wipes the Chrome profile, so the account is gone from
         * the machine — but the name and face live in the database, and left
         * there the dashboard goes on showing the previous person beside a
         * chip that says nothing is connected. Somebody switching accounts
         * would see the account they just left.
         */
        await forgetAccount(state);
        result = 'הפרופיל המקומי נמחק — הדפדפן מנותק מפייסבוק.';
      } else if (cmd.command === 'profiles') {
        /*
         * WHICH IDENTITIES THIS ACCOUNT HOLDS.
         *
         * Read on request and not on the ten-minute clock: the answer changes
         * perhaps twice a year, and every avoidable click on somebody's real
         * Facebook account is one worth avoiding.
         */
        const r = await session.listProfiles(headless);
        await recordProfiles(state, r.profiles);
        result = r.detail;
      } else if (cmd.command === 'switch') {
        /*
         * AND MOVE ONTO ONE — Facebook's own menu, Facebook's own row.
         *
         * The name comes from the dashboard, so it is checked against the list
         * the worker itself read before anything is pressed: a name that was
         * never on that menu is refused here rather than typed into a search.
         * An id arriving from a screen is not a permission, and neither is a
         * name.
         */
        const wanted = String(cmd.payload?.name ?? '').trim();
        if (!wanted) {
          ok = false;
          result = 'לא צוין לאיזה פרופיל לעבור.';
        } else {
          /*
           * ASK FOR THE LOGOS ONLY WHILE ANY IS MISSING.
           *
           * The owner's screen showed three identities and three grey initials:
           * the pictures are collected when the profile LIST is read, and a
           * machine that had never been asked to re-read it since the pictures
           * existed had none — and the fast switch no longer re-reads the menu
           * afterwards, so they would never have arrived on their own.
           *
           * The menu is open during the switch anyway, so this is a few element
           * screenshots on the first switch and nothing at all on every one
           * after it.
           */
          const needLogos = !state.profiles?.length || state.profiles.some((p) => !p.image);
          const r = await session.switchTo(headless, wanted, { pictures: needLogos });
          ok = r.ok;
          result = r.detail;
          if (r.ok) {
            state.lastCheckAt = Date.now();
            state.browserState = 'connected';
            state.attention = '';
            /*
             * The account changed, so everything derived from it follows: the
             * chip, and the scope that decides which groups this browser may
             * publish to.
             *
             * THE FACE COMES FROM THE LIST, not from a fresh screenshot. It was
             * photographed out of Facebook's own account menu when the profiles
             * were read, so the dashboard gets the right picture with the right
             * name immediately — and the switch does not spend ten seconds
             * taking a photograph of something it already has. The ordinary
             * login check refreshes the full-size avatar later, on its own
             * clock, costing the owner no waiting.
             */
            /* Store the freshly photographed menu first, so the logo looked up
               below is the one that was just taken rather than the one that was
               missing a moment ago. */
            if (r.profiles?.length) await recordProfiles(state, r.profiles);
            const logo = state.profiles?.find((p) => p.name === (r.account?.name || wanted))?.image;
            await recordAccount(state, r.account, logo);
          }
        }
      } else if (cmd.command === 'discover') {
        /*
         * גילוי קבוצות — READ FACEBOOK'S SEARCH, WRITE DOWN WHAT IT SAID.
         *
         * The phrase comes from the dashboard, so it is checked here rather
         * than trusted: a length and nothing else, because unlike the profile
         * switcher there is no list of legal values to check it against — it
         * is a search box. What protects the account is not the phrase but
         * what this branch is allowed to DO with it, which is: open a search
         * page and read it. No join, no request, no click.
         */
        /*
         * TWO SOURCES, ONE COMMAND — and no migration for the owner.
         *
         * "אילו קבוצות שאני חבר בהן עוד לא במערכת" is a discovery job whose
         * candidates come from Facebook's own list of his groups instead of
         * from a search. A command name of its own would have been tidier and
         * would have cost him another SQL paste, because the CHECK on
         * social_worker_commands lists every command by name. This is the same
         * verb with a different source, so it travels in the payload.
         */
        const phrase = String(cmd.payload?.query ?? '').trim();
        if (cmd.payload?.source === 'joined') {
          const mine = await session.myGroups(headless, { havePictures: await groupsWithPictures() });
          if (mine.problem) {
            ok = false;
            result = mine.problem;
          } else {
            const wrote = await recordDiscovered(JOINED_QUERY, mine.groups, mine.pictures);
            /*
             * AND WHAT IS NO LONGER ON THE LIST COMES OFF THE CARD.
             *
             * Writing what was found is only half of reading a list. The owner
             * opened the card and saw ninety-three groups he had never joined —
             * "I Got Bored So I Joined a Bunch of Face Book Groups", "group
             * joined" — offered as his own. A leaked search had put them in the
             * bucket, and because their NAMES carry the word "joined" they were
             * each written down as a membership. Both of those are fixed, and
             * neither fix reaches a row already in his database: it is stored
             * as `member`, so the card's membership filter shows it, and a
             * re-scan never touches it because it is not on his list.
             *
             * It is not on his list — and that IS the answer. This page is
             * Facebook's own complete enumeration of the groups an account is
             * in, so a row in this bucket that the page does not mention is not
             * a group of his, whether it arrived by that bug or because he
             * simply left. A snapshot that only ever adds is not a snapshot.
             *
             * Nothing is deleted: the row keeps its name, its picture and its
             * history, and only the claim that he is IN it is withdrawn.
             */
            const dropped = await reconcileJoined(mine.groups, mine.truncated);
            /* A read that came back with nothing is a failed read, not an
               account with no groups: Facebook does not show an empty list to
               somebody who has groups, and reporting it green leaves the card
               showing yesterday's numbers under a tick. */
            if (!mine.groups.length) ok = false;
            result = mine.groups.length
              ? `נמצאו ${mine.groups.length} קבוצות שאתה חבר בהן${wrote.fresh ? `, מתוכן ${wrote.fresh} חדשות` : ''}.${dropped ? ` ${dropped === 1 ? 'קבוצה אחת כבר אינה ברשימה שלך בפייסבוק' : `${dropped} קבוצות כבר אינן ברשימה שלך בפייסבוק`} — הסימון "חבר" הוסר מהן.` : ''}${mine.truncated ? ' יש עוד — הרשימה ארוכה מהרגיל, ולכן לא הסרנו הפעם כלום.' : ''}`
              : 'לא הצלחנו לקרוא את רשימת הקבוצות שלך בפייסבוק.';
          }
        } else if (normalizeQuery(phrase) === JOINED_QUERY) {
          /*
           * THE RESERVED PHRASE IS NOT A SEARCH, AND THIS IS WHERE THAT IS TRUE.
           *
           * It reached a real Facebook search once: the phrase the "my groups"
           * scan files its results under came back from listSearches as an
           * ordinary saved search, the screen loads the newest search into the
           * box on arrival, and the machine searched "joined" literally.
           * Ninety-three English groups with "joined" in their names landed in
           * the bucket the "הקבוצות שלך בפייסבוק" card reads, and he was one
           * button from putting them in his publishing list — groups he had
           * never heard of, let alone joined.
           *
           * The screen refuses it too (queryProblem), and the screen is not
           * where a refusal belongs: the phrase arrives in a row of a database
           * table, and the dashboard that wrote it is a different program on a
           * different machine, often a different version. So the branch that
           * would open the browser says no on its own, and the bucket cannot be
           * poisoned by any caller — old build, new build, or hand-written row.
           */
          ok = false;
          result = 'זה ביטוי פנימי של המערכת ולא מילת חיפוש.';
        } else if (!phrase || phrase.length > 80) {
          ok = false;
          result = phrase ? 'מילת החיפוש ארוכה מדי.' : 'לא צוין מה לחפש.';
        } else {
          /*
           * WHICH PICTURES ARE STILL MISSING — asked before the search, so the
           * browser fetches each thumbnail once in the life of the row rather
           * than on every re-search. A repeated "באר שבע" costs no images at
           * all, which matters on an account already over its storage quota.
           *
           * The list cannot be known until the search has run (we do not know
           * what it will find), so this is deliberately generous: every group
           * this business has ever seen WITHOUT a stored picture. searchGroups
           * intersects it with what it actually found.
           */
          const stored = await storedDiscovery();
          const found = await session.discoverGroups(headless, phrase, {
            havePictures: stored.pictures,
            /* What it has no reason to stop on. See storedDiscovery. */
            haveFacts: stored.facts,
            /*
             * THE AUTOMATIC PASS READS THE LIST TO THE END; a search he typed
             * does not. The flag arrives in the payload rather than being
             * inferred, because "who asked for this" is not something the
             * browser can work out — and the difference is twenty-five
             * seconds of spinner on a screen somebody is watching.
             */
            deep: cmd.payload?.deep === '1',
          });
          if (found.problem) {
            ok = false;
            result = found.problem;
          } else {
            const wrote = await recordDiscovered(phrase, found.groups, found.pictures);
            /*
             * THE PICTURE COUNT IS IN THE SENTENCE ON PURPOSE.
             *
             * When the rows came back showing letters instead of pictures
             * there was no way to tell from the outside which half had failed
             * — the fetch through Facebook, or the upload to storage — and the
             * owner is on a Supabase account that is over its quota, where an
             * upload really can be refused. A number he can read means the
             * next report is "0 תמונות" or "54 תמונות" rather than "still
             * letters", and those are different bugs.
             *
             * Printed only when pictures were asked for at all: a re-search
             * that needed none would otherwise report zero and look broken.
             */
            /*
             * THE WORDING FACEBOOK REALLY USES, INTO THE ACTIVITY LOG.
             *
             * The owner joined several groups and the search recognised zero
             * of ninety-two as his. The patterns that decide "you are a member
             * of this one" were written from reasoning and never checked
             * against a real Hebrew card, and a second guess would be worth
             * exactly as much as the first.
             *
             * So the cards it could not read are written down, with the labels
             * that were on them. One search and the question is settled — in
             * the wording of the browser the worker actually drives, which is
             * not the page a phone shows.
             */
            if (found.unread.length) {
              const sample = found.unread.map((c) => `${c.name}: [${c.buttons.join(' | ')}]`).join('   ·   ');
              await logActivity('info', 'discover_unread', `לא הצלחנו לקרוא סטטוס חברות ב-${found.unread.length} כרטיסים. מה שהיה עליהם: ${sample}`);
            }
            /* Said whenever anything was stored. The old condition asked
               whether pictures had been REQUESTED, which under the new shape is
               always — and the number is the useful part anyway: "0 תמונות" and
               "54 תמונות" are different bugs, which is why it is on screen. */
            const shots = wrote.pictures ? ` ${wrote.pictures} תמונות.` : '';
            /*
             * ─── AND WHAT IT DID NOT PICTURE, SAID OUT LOUD ───────────────
             *
             * The picture cap (PICTURE_LIMIT, 120) is lower than the number of
             * groups a search may now return (MAX_GROUPS, 300), because the
             * cap is about Supabase storage on an account already over its
             * quota — and the groups are free.
             *
             * That is a real gap and it must not be silent: a broad phrase
             * that finds three hundred groups pictures a hundred and twenty of
             * them, and the hundred and eighty purple letters on screen look
             * exactly like the bug he already reported once. So the sentence
             * says it, and says what closes it: the caller only ever asks for
             * the groups it has no picture for, so the next search for that
             * phrase picks up where this one stopped.
             */
            /*
             * AND IT IS COUNTED FROM THE RIGHT POPULATION.
             *
             * It was `found.groups.length - wrote.pictures`, which subtracts
             * "uploaded in this run" from "every group the search returned" —
             * two different sets. `found.groups` includes every group that
             * ALREADY had a stored thumbnail (searchGroups excludes those
             * from the fetch, never from the list), so the number went UP as
             * the backlog went down: three hundred groups, a hundred and
             * twenty pictured each run, and run three promised two hundred
             * and forty more pictures while nothing at all was outstanding.
             * It also counted the cards that carried no image address, which
             * the very next sentence reports separately as `blind`.
             *
             * The honest number is: found, had no stored picture before this
             * search, had an address to fetch, and still has none.
             *
             * And it is printed whenever it is non-zero. The old guard
             * `wrote.pictures && missed > 0` deleted the sentence in exactly
             * the case the comment above says must never be silent — storage
             * refusing every upload makes `wrote.pictures` zero, so three
             * hundred purple letters were reported with no explanation.
             */
            const hadPicture = new Set(stored.pictures);
            const wanted = found.groups.filter((g) => !hadPicture.has(g.externalId)).length;
            const missed = Math.max(0, wanted - found.pictureless - wrote.pictures);
            const rest = missed > 0
              ? ` ל-${missed} קבוצות נוספות תמונה תימשך בחיפוש הבא לאותו ביטוי.`
              : '';
            /*
             * AND THE OTHER HALF OF THE SAME QUESTION.
             *
             * "0 תמונות" has had two completely different causes, and from the
             * outside they look identical: either no address was found on the
             * cards at all, or addresses were found, downloaded, and refused
             * by storage. The first is this number; the second is the
             * picture_upload_failed line storeDiscoveryPictures writes. With
             * both on screen the next report names the half that failed
             * instead of the symptom.
             */
            const blind = found.pictureless ? ` ${found.pictureless} כרטיסים בלי כתובת תמונה.` : '';
            /*
             * HOW THE RESULTS DIVIDE — NOT WHAT WAS TAKEN AWAY.
             *
             * This sentence used to read "(37 תוצאות שלא הכילו את המילה
             * סוננו)", and it was true: the search filtered them out. Since
             * "להראות הכל, לסמן מה מדויק" nothing is filtered, so the same
             * sentence would now be a lie about his own screen — it would
             * promise 37 missing groups that are in fact sitting in the list
             * he is looking at.
             *
             * So it reports the split instead. `offTopic` counts the rows
             * that are IN the list and sorted below the exact ones, and the
             * remainder is the exact count, which is the number he actually
             * wants when he typed a city name.
             */
            const split = found.offTopic
              ? ` מתוכן ${found.groups.length - found.offTopic} מכילות את המילה במדויק, ו-${found.offTopic} קרובות אליה ומסומנות בהמשך הרשימה.`
              : '';
            /*
             * ─── A WALL THAT WENT UP MID-SCROLL IS NOT "יש עוד" ───────────
             *
             * `security` is set when Facebook replaced the page with a check
             * or a login AFTER cards had been read. The rows are kept — they
             * are real — but three things have to happen that silence did
             * not: the sentence has to name it instead of blaming the
             * phrase, the attention flag has to go up so autoCommandHold
             * stops the next automatic search, and the activity log has to
             * carry it where the owner reads it. Without this the automatic
             * pass marked a city scanned off a truncated read and went
             * straight back to Facebook twenty minutes later.
             */
            if (found.security) {
              ok = false;
              state.attention = found.security;
              state.attentionAt = Date.now();
              await logActivity('warn', 'discover_interrupted',
                `החיפוש "${phrase}" נקטע באמצע: ${found.security} ${found.groups.length} קבוצות שכבר נקראו נשמרו.`,
                { query: phrase, found: found.groups.length });
            }
            result = found.security
              ? `החיפוש נקטע באמצע — ${found.security} ${found.groups.length} הקבוצות שנקראו עד אז נשמרו.`
              : found.groups.length
                ? `נמצאו ${found.groups.length} קבוצות${wrote.fresh ? `, ${wrote.fresh} חדשות` : ''}.${split}${shots}${rest}${blind}${found.truncated ? ' יש עוד — נסו מילה מדויקת יותר.' : ''}`
                : `לא נמצאו קבוצות עבור "${phrase}".`;
          }
        }
      } else if (cmd.command === 'join') {
        /*
         * הצטרפות אוטומטית לקבוצות שהוא סימן.
         *
         * "תוסיף לי אופציה שאני יכול לסמן את הקבוצות האלה שאני לא נמצא בהם,
         *  ושהתוכנה תפתח קבוצה קבוצה ותצרתף אוטומטי."
         *
         * A COMMAND OF ITS OWN, and that is deliberate even though it costs a
         * line of SQL. `discover` would have carried it with no migration —
         * that is how the joined-groups scan travels — but the discover branch
         * is documented as "No join, no request, no click", and that sentence
         * is the thing that makes it safe to point at a search box the owner
         * types into. Smuggling a join into it would make the comment a lie
         * and the branch a different risk.
         *
         * THE ADDRESSES ARE CHECKED HERE, not trusted. They arrive from the
         * dashboard, so each one must parse as a Facebook group address and
         * nothing else: this branch opens pages in a browser carrying his live
         * session, and "whatever the payload said" is not an address.
         */
        const asked = Array.isArray(cmd.payload?.urls) ? (cmd.payload.urls as unknown[]) : [];
        const urls: string[] = [];
        for (const raw of asked.slice(0, 200)) {
          const group = parseGroupUrl(String(raw ?? ''));
          if (group && !urls.includes(group.url)) urls.push(group.url);
        }
        if (!urls.length) {
          ok = false;
          result = 'לא הגיעו כתובות קבוצות תקינות.';
        } else {
          let joined = 0;
          let pending = 0;
          /*
           * EVERY OUTCOME, NOT JUST THE TWO THAT READ AS SUCCESS.
           *
           * Measured on his own account tonight, 12.11: he pressed הצטרף
           * twice, each on one group, and both came back `already` — he was
           * in them. The sentence he got was "הצטרפנו ל-0, 0 ממתינות לאישור
           * מנהל", which is true and reads as a total failure. It counted
           * `joined` and `pending` and silently dropped the other five
           * outcomes, so a run where nothing was WRONG reported nothing at
           * all.
           */
          const tally = new Map<JoinResult['outcome'], number>();
          /* The live position, for the screen he is watching. It can be
             switched off by a missing column and cannot fail the run. */
          const progress = makeProgressReporter(cmd.id, urls.length);
          progress.run();
          const run = await session.joinGroups(headless, urls, {
            /*
             * WRITTEN DOWN AS IT HAPPENS. A run that is stopped halfway — by
             * Facebook, by the owner, by the app closing — must leave behind
             * what it already did. Collecting the outcomes and writing them at
             * the end would lose exactly the runs worth keeping.
             */
            onEach: async (r) => {
              if (r.outcome === 'joined') joined += 1;
              if (r.outcome === 'pending') pending += 1;
              tally.set(r.outcome, (tally.get(r.outcome) ?? 0) + 1);
              progress.finished(r);
              await recordJoinOutcome(r);
            },
            onStage: (index, url, stage) => progress.stage(index, url, stage),
            /* The gap is longer than the ninety seconds after which the
               dashboard calls this machine offline. Keep saying we are here. */
            onWait: async (msLeft) => {
              /* The pause between groups, named as what it is. It is not a
                 stage: the answer already arrived, and this minute or two is
                 the pacing that keeps Facebook from blocking the account. */
              progress.gap(msLeft);
              await heartbeat(state, 'online');
            },
            stopped: () => stopping,
          });
          progress.done();
          if (run.problem) {
            ok = false;
            result = run.problem;
          } else {
            const why =
              run.stoppedBy === 'blocked'
                ? ' — פייסבוק הגביל את ההצטרפויות, עצרנו.'
                : run.stoppedBy === 'unavailable'
                  ? ' — העמוד לא נפתח או שיש בדיקת אבטחה, עצרנו.'
                  : run.stoppedBy === 'cap'
                    ? ` — זו המכסה לריצה אחת (${JOIN_RUN_CAP}); הריצו שוב להמשך.`
                    : run.stoppedBy === 'stopped'
                      ? ' — נעצר.'
                      : '';
            /*
             * THE SENTENCE SAYS WHAT HAPPENED TO EVERY GROUP, in the order a
             * person cares about, and names only the outcomes that actually
             * occurred — so a clean run of three stays one short line.
             */
            const said: [JoinResult['outcome'], (n: number) => string][] = [
              ['joined', (n) => `הצטרפנו ל-${n}`],
              ['pending', (n) => `${n} ממתינות לאישור מנהל`],
              ['already', (n) => `ב-${n} כבר היית חבר`],
              ['questions', (n) => `${n} שואלות שאלות הצטרפות — צריך לענות ידנית`],
              ['no-button', (n) => `ב-${n} לא נמצא כפתור הצטרפות`],
              ['unavailable', (n) => `${n} לא נפתחו`],
              ['blocked', (n) => `${n} נחסמו על ידי פייסבוק`],
            ];
            const parts = said.filter(([o]) => (tally.get(o) ?? 0) > 0).map(([o, say]) => say(tally.get(o) ?? 0));
            /* A run that reached no group at all still says something: the
               old sentence at least always printed two numbers. */
            result = `${parts.length ? parts.join(', ') : 'לא נבדקה אף קבוצה'}${why}`;
            ok = run.stoppedBy !== 'blocked';
          }
        }
      } else if (cmd.command === 'leave') {
        /*
         * ─── OUT OF A GROUP THAT WILL NOT TAKE A POST ────────────────────
         *
         * "תוסיף כאן אופציה מהירה לצאת מהקבוצות שכשלו ולא ניתן לפרסם בהן."
         *
         * Measured on his account 10.11: fifteen failures in a day, fourteen
         * of them the same "לא מצאתי את תיבת כתבו משהו…", and all
         * fifteen groups still switched ON — composer.ts throws
         * PublishError('composer') and only `cannot_post` retires a target.
         *
         * ONE GROUP, AND ITS ADDRESS IS CHECKED HERE RATHER THAN TRUSTED.
         * The same rule the join branch follows and for a sharper reason:
         * this opens a page in a browser carrying his live session and
         * presses a button that ENDS A MEMBERSHIP. "Whatever the payload
         * said" is not an address, and an id from the dashboard is not a
         * group — the row is found by the address, inside this worker's own
         * tenant, so a payload cannot name somebody else's group.
         */
        const group = parseGroupUrl(String(cmd.payload?.url ?? ''));
        if (!group) {
          ok = false;
          result = 'לא הגיעה כתובת קבוצה תקינה.';
        } else {
          const db = await workerDb();
          const found = await db.from('social_targets').select('id, name, enabled').eq('url', group.url).limit(1);
          const target = (found.data?.[0] as { id: string; name: string; enabled: boolean } | undefined) ?? null;
          const name = target?.name ?? group.url;
          const run = await session.leaveGroup(headless, group.url, cmd.id);
          if (run.problem || !run.result) {
            ok = false;
            result = run.problem || 'היציאה לא התבצעה.';
          } else {
            const { outcome, detail } = run.result;
            /*
             * THE GROUP IS SWITCHED OFF ONLY ON AN ANSWER THE PAGE GAVE.
             *
             * `left` and `not-member` are both "it is not ours any more" — he
             * may have left by hand, or a previous run may have worked and
             * failed to report, and in both cases the state he asked for is
             * the state we are in. Every other outcome leaves the group ON:
             * switching it off on a click nobody confirmed would hide a
             * working group behind a failure that never happened.
             */
            if ((outcome === 'left' || outcome === 'not-member') && target) {
              await db
                .from('social_targets')
                .update({
                  enabled: false,
                  last_status: 'left',
                  last_error:
                    outcome === 'left'
                      ? 'יצאתם מהקבוצה מתוך התוכנה. הקבוצה כובתה ולא ייכנסו אליה פרסומים חדשים.'
                      : 'לא הייתם חברים בקבוצה הזו. הקבוצה כובתה ולא ייכנסו אליה פרסומים חדשים.',
                })
                .eq('id', target.id);
              await logActivity('warn', 'target_left', `כובתה הקבוצה "${name}" — ${detail}`, { targetId: target.id });
            }
            ok = outcome === 'left' || outcome === 'not-member';
            result = ok
              ? `${detail} הקבוצה "${name}" כובתה ולא ייכנסו אליה פרסומים חדשים.`
              : `${detail} הקבוצה "${name}" לא שונתה.${run.shot ? ' צילום מסך של העמוד נשמר.' : ''}`;
            if (!ok) {
              /* The page, the labels it offered and the picture — in the log
                 the owner reads, so the next layout Facebook ships can be
                 covered without asking him what he saw. */
              await logActivity('warn', 'leave_failed', `היציאה מהקבוצה "${name}" לא הושלמה — ${detail}`, {
                targetId: target?.id ?? null,
                targetUrl: group.url,
                screenshot: run.shot ?? null,
                outcome,
              });
            }
          }
        }
      } else if (cmd.command === 'resume') {
        state.attention = '';
        state.browserState = session.hasProfile() ? 'unknown' : 'disconnected';
        result = 'ממשיך. עבודות שסומנו "דורש טיפול" יחזרו לתור אם הפעלתם אותן מחדש בלוח הבקרה.';
      } else {
        /*
         * A COMMAND THIS VERSION HAS NEVER HEARD OF.
         *
         * The dashboard is deployed the moment it is written; the program on
         * somebody's PC is whatever they last installed. So a new button ships
         * to a phone hours or weeks before the machine that answers it knows
         * what to do — and until now that chain ended here, in an if/else with
         * no final branch: the command was claimed, marked DONE, and left an
         * empty result. On screen that is a button that reports success and
         * changes nothing, which is the worst answer a control can give.
         *
         * It was the profile switcher that walked into it. It will not be the
         * last: this is a product that is sold, so the two halves will always
         * be out of step for a while.
         */
        ok = false;
        result = `הפעולה הזאת לא קיימת בגרסה שמותקנת במחשב (${VERSION}). עדכנו את התוכנה במחשב ונסו שוב.`;
      }
    } catch (err) {
      ok = false;
      // `result` is echoed back on the dashboard and into the activity log, so
      // it carries the Hebrew sentence; `raw` stays for the console and meta.
      raw = err instanceof Error ? err.message : String(err);
      result = safeError(err, 'הפקודה נכשלה. נסו שוב בעוד רגע.');
    }
    await db.from('social_worker_commands').update({ status: ok ? 'done' : 'failed', result, finished_at: new Date().toISOString() }).eq('id', cmd.id);
    await logActivity(ok ? 'info' : 'error', `worker_${cmd.command}`, result, raw ? { detail: raw } : {});
    console.log(`[worker] ${cmd.command}: ${raw || result}`);
  }
}

/* ---------------------------------------------------------------- job */

interface JobEnv {
  limits: LimitsSettings;
  browser: BrowserSettings;
  headless: boolean;
  /** The admission section, when this lane is one of several. */
  admission?: Admission;
  /** The account floor this lane is being paced against, in ms. */
  gapMs?: number;
  /**
   * Called once the claim and the rules are done and the browser work is about
   * to start — which is where this lane stops excluding the others.
   */
  onAdmitted?: () => void;
}

async function runJob(state: WorkerState, item: QueueItem, jobEnv: JobEnv): Promise<void> {
  /*
   * THE SLOT IS RELEASED WHATEVER HAPPENS.
   *
   * There are five separate `currentJobs.delete` sites on the paths this
   * function can leave by, and with one lane a missed one was survivable: the
   * next claim overwrote the single slot. With a SET it is not — a row that is
   * never deleted pins restartIfUpdated() off for the life of the process, so
   * the worker stops taking updates and nothing says why.
   */
  /*
   * THE ADMISSION SECTION — the claim and the rules, one lane at a time.
   *
   * Every limit in rules.ts is a COUNT or a read taken BEFORE any of the
   * batch writes its outcome: maxPerDay, maxPerCampaignPerDay, the duplicate
   * check, the repeat rule. Two lanes evaluating them together each read the
   * same numbers and both pass, which is how a cap of N becomes N + lanes - 1.
   * The claim itself is already a compare-and-set and was never the risk; the
   * COUNTS were.
   *
   * So the mutex is held from the start of the lane until the browser work is
   * about to begin — `onAdmitted` — and not a moment longer. The page load,
   * the typing and the upload, which are the 30-60 seconds that actually
   * matter, run outside it and overlap. That is the whole of the parallelism.
   */
  let release = () => {};
  const admitted = new Promise<void>((r) => {
    release = r;
  });
  if (jobEnv.admission) void jobEnv.admission.run(() => admitted);
  try {
    await runJobInner(state, item, { ...jobEnv, onAdmitted: release });
  } finally {
    /* Belt and braces: a lane that threw between the claim and the browser
       must not wedge every other lane behind it for the life of the process. */
    release();
    state.currentJobs.delete(item.id);
  }
}

async function runJobInner(state: WorkerState, item: QueueItem, jobEnv: JobEnv): Promise<void> {
  const db = await workerDb();
  const now = new Date().toISOString();
  const attempts = item.attempts + 1;
  /*
   * ─── THE CLAIM, AND THE TWO OPPOSITE FACTS IT USED TO COLLAPSE ──────────
   *
   * This kept only `data`, so `if (!claimed?.length) return;` answered two
   * completely different questions the same way:
   *
   *   · another lane won the compare-and-set — ordinary, expected, silent
   *   · THE DATABASE REFUSED THIS WRITE — row-level security, an expired
   *     token, a migration that was never run, a dropped connection
   *
   * supabase-js resolves rather than throws on the second, so the worker
   * returned and polled again. And nothing else in the product would have
   * said a word: the due SELECT above throws on its own error, but a SELECT
   * stays legal under an UPDATE-only policy denial; idleNoticeShown is
   * cleared before the lanes start, so idle()'s `worker_holding` cannot fire;
   * the lane's catch needs a throw and nothing throws. A queue that cannot be
   * claimed at all looks exactly like a queue with nothing due — which is the
   * sentence this product has had to explain more times tonight than any
   * other.
   *
   * The comment chore already had this fix, sixty lines away, with the note
   * "SAID, not swallowed — discarding it left the terminal silent, the log
   * silent". This is the same line on the publishing path, and it was the one
   * that mattered.
   */
  const { data: claimed, error: claimErr } = await db
    .from('social_queue')
    .update({ status: 'publishing', step: 'opening', step_at: now, claimed_at: now, worker_id: state.id, attempts })
    .eq('id', item.id)
    .eq('status', 'scheduled')
    .select('id');
  if (claimErr) {
    /* ONCE PER EPISODE, like every other notice in this file: the tick runs
       every few seconds and a permission fault does not clear by itself, so
       an unlatched line here buries its own feed. Cleared on the first claim
       that works, below. */
    if (!state.claimNoticeShown) {
      state.claimNoticeShown = true;
      state.notice = 'לא הצלחנו לתפוס פרסומים מהתור. התור נראה עומד אף שהמחשב פועל.';
      console.error('[worker] ✗ תפיסת פרסום נכשלה:', claimErr.message);
      await logActivity('error', 'claim_failed', 'לא הצלחנו לתפוס פרסום מהתור — התור עומד אף שהמחשב פועל.', {
        queueId: item.id,
        detail: claimErr.message,
      });
    }
    return;
  }
  if (!claimed?.length) return;
  state.claimNoticeShown = false;
  state.currentJobs.add(item.id);
  /* Both of these are in the same unguarded window as the rules below — see
     the note there. heartbeat() calls workerDb(), which throws when a token
     refresh fails, and a throw here left the row on 'publishing' with no way
     back. Handing it straight back costs a minute and cannot double-post:
     the browser has not been opened. */
  try {
    await heartbeat(state, 'online', jobEnv.browser.debugMode);
  } catch (err) {
    await db
      .from('social_queue')
      .update({ status: 'scheduled', step: 'pending', scheduled_at: new Date(Date.now() + 60_000).toISOString(), attempts: item.attempts, step_at: new Date().toISOString() })
      .eq('id', item.id);
    state.currentJobs.delete(item.id);
    console.log(`[worker] ⏲ heartbeat נכשל אחרי התפיסה — השורה הוחזרה לתור. ${safeError(err)}`);
    return;
  }

  const [{ data: target }, { data: post }, { data: variant }] = await Promise.all([
    db.from('social_targets').select('*').eq('id', item.target_id).maybeSingle(),
    db.from('social_posts').select('*').eq('id', item.post_id).maybeSingle(),
    item.variant_id ? db.from('social_variants').select('*').eq('id', item.variant_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const t = (target as SocialTarget | null) ?? null;
  const p = (post as Post | null) ?? null;
  const v = (variant as Variant | null) ?? null;

  const finish = async (patch: Partial<QueueItem> & Record<string, unknown>) => {
    await db.from('social_queue').update({ ...patch, step_at: new Date().toISOString() }).eq('id', item.id);
    state.currentJobs.delete(item.id);
  };
  /**
   * finish(), but it THROWS when the write did not land.
   *
   * supabase-js resolves with `{ error }` instead of rejecting, so an awaited
   * update tells you nothing unless you look. That is fine for the failure
   * paths — a lost error message costs an error message — but the "published"
   * write is the one the whole no-double-post guarantee rests on, so it has to
   * be able to report that it failed.
   */
  const finishChecked = async (patch: Partial<QueueItem> & Record<string, unknown>) => {
    const { error } = await db.from('social_queue').update({ ...patch, step_at: new Date().toISOString() }).eq('id', item.id);
    if (error) throw new Error(error.message);
    state.currentJobs.delete(item.id);
  };

  /*
   * ─── FROM THE CLAIM TO HERE, NOTHING HAS TOUCHED FACEBOOK ──────────────
   *
   * …and until now nothing caught a failure in between either. The claim flips
   * the row to 'publishing' and stamps this worker on it; everything after
   * that is Supabase round trips — the heartbeat, the three entity reads, and
   * evaluateQueueItem's five to seven queries, four of which go through
   * countPublished, which THROWS on any error.
   *
   * One transient failure there (a token refresh that did not land, a dropped
   * connection on a home line) threw straight out of runJob, out of tick, into
   * main's loop catch — and left the row on 'publishing' for ever. Nothing can
   * recover it: 'publishing' is in neither RETRYABLE nor CANCELLABLE, so
   * "נסה שוב" and "בטל" both miss it; the server sweep only frees rows whose
   * worker has stopped heartbeating, and this one is alive. Worse, the group
   * is then blocked from every future plan, because targetsAlreadyWaiting
   * counts OPEN_STATUSES and 'publishing' is one — a relaunch to 28 groups
   * quietly queues 27, and the card reads "רץ" indefinitely.
   *
   * So the window gets the same hand-back every "not yet" in this file uses.
   * It is safe precisely because the browser has not been opened: there is no
   * post to double.
   */
  let decision: Awaited<ReturnType<typeof evaluateQueueItem>>;
  try {
    decision = await evaluateQueueItem(db, { item: { ...item, attempts }, target: t, post: p, variant: v, limits: jobEnv.limits, browser: jobEnv.browser });
  } catch (err) {
    /* `attempts: item.attempts` — the value before the claim incremented it.
       Nothing was tried, so nothing should be spent. */
    await finish({ status: 'scheduled', step: 'pending', scheduled_at: new Date(Date.now() + 60_000).toISOString(), attempts: item.attempts });
    console.log(`[worker] ⏲ "${t?.name ?? item.target_id}": לא הצלחתי לבדוק את הכללים — מנסה שוב בעוד דקה. ${safeError(err)}`);
    return;
  }
  if (decision.action === 'skip') {
    await finish({ status: 'skipped', step: '', skip_reason: decision.reason });
    await logActivity('warn', 'skipped', decision.reason, { queueId: item.id, target: t?.name });
    console.log(`[worker] ⏭ "${t?.name ?? item.target_id}": ${decision.reason}`);
    return;
  }
  if (decision.action === 'defer') {
    /*
     * The attempt goes back, exactly as it does for a parked row two branches
     * down: nothing was tried, so nothing should be spent. Without this a row
     * waiting its turn for the spacing gap burned an attempt every time it
     * came round, and at forty it became a permanent skip — so a queue denser
     * than the owner's own gap quietly destroyed its own tail. `item.attempts`
     * is the value before the claim incremented it.
     */
    await finish({ status: 'scheduled', step: 'pending', scheduled_at: decision.until, attempts: item.attempts });
    /* Same as the server worker's copy of this line: decision.reason is
       already a whole Hebrew sentence, and the ISO instant that used to be
       bracketed onto it is not. The bell reads this; meta keeps the stamp. */
    await logActivity('info', 'deferred', decision.reason, { queueId: item.id, until: decision.until });
    console.log(`[worker] ⏲ "${t?.name ?? item.target_id}": ${decision.reason} (${decision.until})`);
    return;
  }
  if (decision.action === 'wait') {
    // Parked, not attempted — see the same branch in server/worker.ts. Without
    // the new instant this row is due again on the next 5-second poll, and the
    // claim has already spent one of its attempts.
    /*
     * A WAIT THE MACHINE CAUSED HAS TO REACH A SCREEN.
     *
     * An ordinary wait — "הסבב מושהה" — happens on every poll of every paused
     * campaign, and logging those would bury the feed. `attention` marks the
     * other kind: the engine refused to guess because a read failed. Without
     * this line, a database that cannot be read is a queue that quietly stops
     * moving with nothing anywhere saying why — and that is how every defect
     * in this product has been found so far: by the owner, not by the system.
     */
    if (decision.attention) await logActivity('warn', decision.code ?? 'rule_read_failed', decision.reason, { queueId: item.id, until: decision.until });
    await finish({ status: 'scheduled', step: 'pending', scheduled_at: decision.until, attempts: item.attempts });
    console.log(`[worker] ⏸ "${t?.name ?? item.target_id}": ${decision.reason}`);
    return;
  }
  const tt = t as SocialTarget;
  const pp = p as Post;
  const text = item.rendered_text || renderPostText(pp, v);
  const requireConfirmation = Boolean(item.require_confirmation || jobEnv.browser.requireConfirmation || jobEnv.browser.testMode);

  let livePage: Page | null = null;
  let lastStep = 'opening';
  let failureShot: string | null = null;
  /*
   * A PUBLICATION is work; being told "not yet" is not.
   *
   * The loop skips its five-second sleep when a tick worked, so it can go
   * straight on to the next row instead of idling between publications. Set
   * before the rules ran, a row that merely deferred also counted — and at a
   * gap boundary that turned the whole due set into a back-to-back burst of
   * claims and log lines with no brake at all. It is set here, past every
   * branch that does not publish.
   */
  state.worked = true;
  console.log(`[worker] ▶ "${tt.name}" — ${pp.title || 'פוסט'}${v ? ` (גרסה ${v.label})` : ''}`);

  /*
   * The publish call is the ONLY thing inside this try.
   *
   * The outcome write used to sit inside it too, and that is a double-post: if
   * the Supabase write failed after Facebook had already accepted the post —
   * a dropped connection, a JWT that expired during a 40-second upload — the
   * failure landed in the catch below as a generic error, `attempts < 3` put
   * the row back on the queue, and on the next claim rules.ts found no
   * published row for this post and target (its own outcome had never been
   * recorded) and published the same text to the same group a second time.
   *
   * Now a write failure after a successful publish can only leave the row on
   * 'publishing' — visible, recoverable by hand, and never re-claimed, because
   * both claims filter on status = 'scheduled'.
   */
  /* The claim and the rules are done; everything from here is the browser, and
     the browser is where the lanes are allowed to overlap. Released OUTSIDE the
     try so the string the publish block is found by stays one line. */
  jobEnv.onAdmitted?.();
  let result: Awaited<ReturnType<typeof adapter.publish>>;
  try {
    result = await adapter.publish({
      queueId: item.id,
      target: tt,
      text,
      media: pp.media as MediaItem[],
      campaignId: item.campaign_id ?? pp.campaign_id,
      variantId: v?.id ?? null,
      headless: jobEnv.headless,
      /* The id this worker signed in as. The composer uses it to verify the
         post on `/groups/<id>/user/<our id>/` when the feed does not show it —
         the same page the comment feature has relied on since the feed proved
         unreliable on this machine. */
      authorId: state.accountId ?? '',
      /* The rule's own instant, not a second reading of the same column: the
         gate above decides WHETHER to claim, rules.ts decides when the click
         may land, and only one of them may own that number. */
      notBefore: decision.notBefore ?? null,
      /*
       * THE SLOT, RE-TAKEN AFTER THE PREPARATION — the line that makes the
       * floor hold with more than one lane.
       *
       * `notBefore` above is decided before the page is opened, which is
       * right for one lane and wrong for two: preparation is a page load, a
       * photo upload and a remote machine's mood, so lane 0 can finish LATE
       * and lane 1 EARLY and each clicks at the instant it was promised
       * before either knew. Measured on worker/test/cadence-30s.test.ts, two
       * naive lanes on a thirty-second floor published at a mean of 14.85s
       * with 99 of 99 intervals under the floor.
       *
       * admission.commit() is monotonic and is taken under the same mutex as
       * every other lane's, so two consecutive clicks are a gap apart by
       * construction rather than by an estimate of how long a publication
       * takes. Absent (one lane) this is undefined and the hold is exactly
       * `notBefore`, as it has always been.
       */
      slotAt:
        jobEnv.admission && jobEnv.gapMs
          ? async () => {
              const a = jobEnv.admission as Admission;
              const gapMs = jobEnv.gapMs as number;
              return a
                .run(async () =>
                  new Date(
                    a.commit({
                      gapMs,
                      slotMs: decision.notBefore ? Date.parse(decision.notBefore) : Date.now(),
                      nowMs: Date.now(),
                      lastPublishedMs: 0,
                    }),
                  ).toISOString(),
                )
                .catch(() => null);
            }
          : undefined,
      /*
       * HOW LONG THIS PUBLICATION MAY OCCUPY THE BROWSER.
       *
       * "ותעשה ככה שכל פרסום לא יקח יותר מ 30 שניות." It is the gap, because
       * the gap is the only honest answer to "how long may this take": there
       * is ONE browser, the rows run one after another, and row N+1's click
       * cannot land at T + gap if row N is still hunting its post at T + 90.
       * Choose thirty seconds and a publication gets thirty seconds; leave the
       * default 65 minutes and nothing is cut, because nothing is waiting.
       *
       * THE ACCOUNT GAP, NOT THE CAMPAIGN'S, and that is the conservative one
       * on purpose: matchAccountGapTo keeps the account floor at or below the
       * campaign's gap, so this is the smaller of the two and a budget built
       * from it can never be longer than the real interval.
       *
       * Zero means no spacing rule at all, which is no second publication to
       * be late for — so it is passed as undefined, which the composer reads
       * as unbounded rather than as "no time".
       */
      budgetMs: accountGapSeconds(jobEnv.limits, jobEnv.browser, true) * 1000 || undefined,
      /* The hold can be most of a minute; the dashboard calls a worker
         offline after ninety seconds of silence. Keep saying we are here. */
      onHold: async () => {
        await heartbeat(state, 'online');
      },
      onPage: (page) => {
        livePage = page;
      },
      onError: async (page) => {
        failureShot = await captureScreenshot(page, item.id, lastStep);
      },
      onStep: async (step) => {
        lastStep = step;
        console.log(`[worker]    ${step}`);
        const { error: stepErr } = await db.from('social_queue').update({ step, step_at: new Date().toISOString() }).eq('id', item.id);
        if (!stepErr) return;
        /* 'verifying' is the only step AFTER the click. See the note on
           STEP_WRITE_REFUSED: the post may be live, so this is carried, and the
           row stays on 'publishing', which both sweeps read as maybe-live. */
        if (step === 'verifying') {
          console.error(`[worker] ⚠ רישום השלב "${step}" נכשל אחרי הלחיצה — השורה נשארת כ"אולי פורסם". ${stepErr.message}`);
          await logActivity('warn', 'step_write_lost', `רישום שלב הפרסום נכשל אחרי הלחיצה (${tt.name}) — השורה תטופל כפרסום שאולי עלה`, {
            queueId: item.id,
            step,
            detail: stepErr.message,
          });
          return;
        }
        /* Before the click. Refusing costs a minute; continuing can cost a
           second post in the same group. */
        throw new Error(`${STEP_WRITE_REFUSED}: ${stepErr.message}`);
      },
      confirm: requireConfirmation ? (page) => waitForConfirmation(item.id, page) : undefined,
    });
  } catch (err) {
    const screenshot = failureShot ?? (await captureScreenshot(livePage, item.id, lastStep));
    /*
     * One shape for everything that reaches a column the dashboard renders:
     * token-scrubbed, and Hebrew. `err.message` went in raw before, so
     * social_queue.error and social_targets.last_error — the two fields
     * ErrorDetail.tsx prints verbatim — were the only writes TOKEN_RE never
     * saw, and a Playwright timeout arrived in English inside an RTL sentence.
     * The untouched text stays on `meta.detail` for the activity log, which
     * scrubs it and does not put it on screen.
     */
    const raw = err instanceof Error ? err.message : String(err);
    const message = safeError(err);
    /*
     * ─── DID THE "פרסם" BUTTON ALREADY GET CLICKED? ────────────────────────
     *
     * `lastStep` is the composer's own progress, and the click sits between
     * 'publishing' and 'verifying' (worker/facebook/composer.ts). So a row
     * parked at either of those — or one whose PublishError says so outright
     * — may ALREADY BE ON FACEBOOK, and re-running it would post the same
     * text to the same group a second time.
     *
     * That matters because rules.ts cannot see it: its two duplicate guards
     * both count rows with `status = 'published'`, and this row is about to
     * be written as `needs_attention`. The publication happened; nothing in
     * the database says so.
     *
     * The distinction is written into `step` so one screen can act on it:
     * "המשך סבב" re-arms every needs_attention row in the queue at once, and
     * must skip these. Per-row "נסה שוב" is untouched — the owner presses
     * that while looking at this row and its screenshot, having checked the
     * group, which is exactly the decision these rows need.
     */
    const mayAlreadyBePosted = lastStep === 'publishing' || lastStep === 'verifying';
    if (err instanceof SessionError) {
      state.attention = message;
      state.browserState = 'needs_auth';
      await finish({ status: 'needs_attention', step: mayAlreadyBePosted ? 'submitted' : 'needs_attention', error: message, screenshot_path: screenshot });
      await db.from('social_targets').update({ last_status: 'needs_attention', last_error: message }).eq('id', tt.id);
      await heartbeat(state, 'needs_attention', jobEnv.browser.debugMode, 'needs_auth');
      await logActivity('error', 'needs_attention', `Facebook דורש פעולה ידנית (${tt.name}): ${message}`, { queueId: item.id, kind: err.kind, detail: raw, targetUrl: tt.url ?? null });
      console.log(`[worker] ⚠ ${raw}`);
      return;
    }
    /*
     * ─── פייסבוק אמר "מהר מדי" — עוצרים הכל, ואומרים את זה למעלה ─────────
     *
     * "ברגע שיש דבר כזה לשלוח התראה חמורה למעלה ליד התמונה של השם משתמש שלי
     *  ולרשום שפייסבוק הגבילה את הפרסום שלי ! ולעצור הכל מיד"
     *
     * מצולם אצלו, 03/11 19:08: חלון הפוסט פתוח, הטקסט שלו בפנים, ומתחת
     * ההודעה של פייסבוק על הגבלת תדירות. עד עכשיו זה נפל להודעה הגנרית
     * "החלון לא נסגר", המערכת המשיכה לקבוצה הבאה, וחזרה על זה מאות פעמים
     * מול חשבון חסום — כי כל שער קצב במערכת נמדד מהפרסום המוצלח האחרון,
     * וכשאין הצלחות אין גם מרווח. כישלון רצוף לא האט כלום; הוא האיץ.
     *
     * state.attention הוא בדיוק המנגנון הנכון ולא צריך חדש: הוא עוצר את
     * הפרסום בתחילת ה-tick הבא, הוא נשלח ב-heartbeat כ-attention_message,
     * ו-status 'needs_attention' הוא מה שמדליק את "נדרשת התערבות" ליד שמו
     * ותמונתו בראש המסך. הבעלים מנקה אותו עם "המשך" בלוח הבקרה, כמו כל
     * מצב אחר שדורש אותו.
     *
     * השורה נרשמת failed ולא needs_attention, ובמכוון: הפוסט לא עלה —
     * פייסבוק סירב לו בכתב והחלון עדיין החזיק את הטקסט — ולכן אין פה מה
     * לבדוק בקבוצה. ורק שורה אחת נרשמת כך, כי מכאן לא ממשיכים.
     */
    if (err instanceof PublishError && err.kind === 'rate_limited') {
      /*
       * ─── SEEN TWICE, OR NOT AT ALL ─────────────────────────────────────
       *
       * "אתה נכנס לפייסבוק מאמת פעמיים שרשום שפייסבוק הגבילה את הפרסום
       *  למניעת ספאם … ומקפיא את הפרסום למשך 3 שעות."
       *
       * The composer put the notice to the page twice (rateLimit.ts). Only
       * two agreeing reads may freeze the account, because a freeze is three
       * hours of a working day and this check has had a false positive in
       * production — 05/11, on his own account, on a group he could post to
       * by hand a minute later.
       *
       * A single sighting still parks THIS row and still tells him what it
       * saw. It simply does not stop the account.
       */
      const confirmed = err.rateLimit?.confirmed ?? false;
      /*
       * ─── AND THE ROW'S FATE FOLLOWS THE PROOF, NOT THE DETECTION ───────
       *
       * This used to write `failed` unconditionally, on the reasoning in the
       * comment above: Facebook refused the post in writing, so there is
       * nothing in the group to check and the row may be tried again. That
       * reasoning is only as good as the detection — and on 05/11 the
       * detection was wrong, which made "may be tried again" a route to
       * posting something that was already live a second time. Every guard
       * against that counts `step = 'submitted'` (MAYBE_LIVE_STEP), and this
       * branch was the one that never set it.
       *
       * composer.ts now measures the one thing that tells them apart — our
       * own text still in the box — and carries it in `afterSubmit`. Held:
       * refused, `failed`, retryable, as before. Not held, or the job had
       * already reached a step where the click had happened: parked, for the
       * owner to look before anything goes out again.
       */
      const maybeLive = err.afterSubmit || mayAlreadyBePosted;
      await finish(
        maybeLive
          ? { status: 'needs_attention', step: 'submitted', error: message, screenshot_path: screenshot }
          : { status: 'failed', step: 'failed', error: message, screenshot_path: screenshot },
      );
      await db
        .from('social_targets')
        .update({ last_status: maybeLive ? 'needs_attention' : 'failed', last_error: message })
        .eq('id', tt.id);
      /*
       * ─── THE FREEZE, WRITTEN WHERE A RESTART CANNOT LOSE IT ────────────
       *
       * Three hours in social_settings, not a flag on this process. See the
       * gate at the top of tick() for why, and types.ts for the number.
       *
       * The banner beside his photo is still raised — "ולעצור הכל מיד",
       * asked for on 03/11 and still right — but it now carries an hour and
       * is taken down by the thaw rather than by a button. `freezeHold` is
       * what lets the thaw take down THIS banner and not somebody else's.
       */
      if (confirmed) {
        const until = new Date(Date.now() + RATE_LIMIT_FREEZE_MS);
        const control = await getSettingFresh<ControlSettings>('control', { paused: false, rateLimitedUntil: null });
        await saveWorkerSetting('control', { ...control, rateLimitedUntil: until.toISOString() });
        state.attention = `פייסבוק הגבילה את קצב הפרסום של החשבון. הפרסום מוקפא ל-${RATE_LIMIT_FREEZE_HOURS} שעות ויחזור אוטומטית ב-${hhmmOf(until)}, בלי שתצטרכו לעשות דבר.`;
        state.freezeHold = true;
      }
      await heartbeat(state, 'needs_attention', jobEnv.browser.debugMode);
      /*
       * ─── AND THE LINE IN THE FEED FOLLOWS THE ROW'S OWN VERDICT ────────
       *
       * It used to end with "הפוסט לא עלה לקבוצה" as a fixed string, in a
       * branch that may have just parked the row as `submitted` — which in
       * this product means the opposite: "it may already be up, go and
       * look". Found live on 06/11 on row acbe7be1, where the feed and the
       * row said different things about the same publication.
       *
       * The screenshot goes with it. The worker has saved one at the failing
       * step all along and nothing carried it to the feed, so the one
       * picture that settles "did it or didn't it" was reachable only from
       * the history screen.
       */
      await logActivity(
        'error',
        'rate_limited',
        `פייסבוק הגביל את קצב הפרסום של החשבון (${tt.name}). ${
          maybeLive ? 'ייתכן שהפוסט כבר עלה — בדקו בקבוצה.' : 'הפוסט לא עלה לקבוצה.'
        }${confirmed ? ` הפרסום מוקפא ל-${RATE_LIMIT_FREEZE_HOURS} שעות ויחזור אוטומטית.` : ' נראה פעם אחת בלבד, ולכן לא הקפאנו את הפרסום.'}`,
        {
          queueId: item.id,
          step: lastStep,
          detail: raw,
          targetUrl: tt.url ?? null,
          screenshot: screenshot ?? null,
          confirmed,
          notice: err.rateLimit?.notice ?? null,
          secondNotice: err.rateLimit?.secondNotice ?? null,
          frozenUntil: confirmed ? new Date(Date.now() + RATE_LIMIT_FREEZE_MS).toISOString() : null,
        },
      );
      console.error(
        confirmed
          ? `[worker] ⛔ פייסבוק הגביל את קצב הפרסום — מקפיא ${RATE_LIMIT_FREEZE_HOURS} שעות. (${tt.name})`
          : `[worker] ⚠ נראתה הודעת הגבלה פעם אחת בלבד — לא מקפיא. (${tt.name})`,
      );
      return;
    }
    if (err instanceof PublishError && err.kind === 'cannot_post') {
      /*
       * A PAGE BEING REFUSED IS NOT A GROUP YOU LEFT.
       *
       * Facebook lets a Page post in a group only where the admin switched
       * Pages on, and most have not. So this sentence — "you cannot post
       * here" — means two completely different things depending on who is
       * signed in, and the branch below acts on the wrong one: it switches
       * the group OFF FOR GOOD, on the reasoning that a person who cannot
       * post has left. For a Page that reasoning is simply false, and one
       * round published as a Page would have retired every group whose admin
       * does not allow Pages — silently, permanently, and invisibly until the
       * owner noticed their list had shrunk.
       *
       * So while a Page is publishing the row is skipped and the group is
       * left exactly as it is. The reason is written onto the group so the
       * groups screen lists them, and it names the Page, because "this group
       * does not allow Pages" is only true of that identity.
       */
      if (state.asPage) {
        const why = `הקבוצה הזו לא מאפשרת פרסום בתור דף${state.accountName ? ` ("${state.accountName}")` : ''}. דילגנו עליה. מפרופיל אישי היא עובדת כרגיל.`;
        await finish({ status: 'skipped', step: '', skip_reason: why, screenshot_path: screenshot });
        await db.from('social_targets').update({ last_status: 'skipped', last_error: why }).eq('id', tt.id);
        await logActivity('warn', 'page_not_allowed', `"${tt.name}" לא מאפשרת פרסום בתור דף — דילגנו`, {
          queueId: item.id,
          targetId: tt.id,
        });
        console.log(`[worker] ⤼ "${tt.name}": לא מאפשרת דפים — דילגנו (הקבוצה נשארה פעילה).`);
        return;
      }
      await finish({ status: 'skipped', step: '', skip_reason: message, screenshot_path: screenshot });
      /*
       * AND TURN IT OFF, which is the half that was missing.
       *
       * This branch fires on Facebook's own sentence — "אי אפשר לפרסם", "רק
       * חברי הקבוצה", "join group" — so it is the same certain signal the
       * profile sync now reads, arriving by the other road: the account cannot
       * post here. It used to write the reason onto the group and leave it
       * switched on, so every later round queued another publication into a
       * group the owner had left, each one skipped with the same sentence.
       *
       * `enabled: false` makes rules.ts skip it before it is ever claimed, and
       * the groups screen stops counting it — which is what the owner asked
       * for. Their own switch puts it back.
       */
      await db
        .from('social_targets')
        .update({ enabled: false, last_status: 'left', last_error: `${message} הקבוצה כובתה ולא ייכנסו אליה פרסומים חדשים.` })
        .eq('id', tt.id);
      await logActivity('warn', 'target_left', `כובתה הקבוצה "${tt.name}" — ${message}`, { queueId: item.id, targetId: tt.id, detail: raw });
      return;
    }
    /*
     * ─── TWO WAYS TO KNOW THE BUTTON WAS CLICKED, AND ONLY ONE WAS USED ───
     *
     * `err.afterSubmit` is the composer raising its own exception after the
     * click. `mayAlreadyBePosted` — computed twenty lines up and, until now,
     * consulted only by the SessionError branch — is the step the job had
     * actually reached, which is the evidence that survives ANY throw.
     *
     * So a Playwright error that is not a PublishError — the window closed,
     * the context torn down, the page navigated, Chromium killed — landed on
     * neither and fell through to the branches below. The post was already
     * live on Facebook; the row went back on the queue and the same post went
     * to the same group a second time, under the owner's own account, and
     * there is no undo.
     *
     * debugMode ships TRUE (types.ts), so the owner watches a real Chromium
     * window while a round runs: closing it mid-publication is an ordinary
     * thing for him to do, not an edge case.
     *
     * The step is the stricter test and it is the one that decides now. A
     * failure BEFORE the click goes on to the two branches below — `lastStep`
     * is 'composer' or 'submit' there, and neither is in the pair — where
     * this computer's own faults are handed back and everything else is
     * final on the spot.
     */
    const afterSubmit = (err instanceof PublishError && err.afterSubmit) || mayAlreadyBePosted;
    if (afterSubmit) {
      // Never retry automatically once "Post" was clicked — the owner checks the group first.
      // 'submitted' is what makes that true for the bulk "המשך סבב" as well; see above.
      await finish({ status: 'needs_attention', step: 'submitted', error: message, screenshot_path: screenshot });
      await db.from('social_targets').update({ last_status: 'needs_attention', last_error: message }).eq('id', tt.id);
      await logActivity('error', 'needs_attention', `${tt.name}: ${message}`, { queueId: item.id, step: lastStep, detail: raw, targetUrl: tt.url ?? null });
      console.log(`[worker] ⚠ ${raw}`);
      return;
    }
    /*
     * ─── BUT FIRST: WAS IT THE GROUP, OR WAS IT THIS COMPUTER? ────────────
     *
     * Only the group's own failures are final. A closed Chromium window or a
     * dropped line never reached Facebook, so the row goes back exactly as it
     * does when the rules could not be read a few branches up: one minute
     * out, with the attempt handed back, because nothing was tried.
     *
     * AFTER the afterSubmit test above and never before it — a window closed
     * a moment after the Post click may already be live, and that row must go
     * to a person, not back into the queue.
     */
    if (LOCAL_FAULT_RE.test(raw)) {
      await finish({
        status: 'scheduled',
        step: 'pending',
        scheduled_at: new Date(Date.now() + 60_000).toISOString(),
        attempts: item.attempts,
        error: message,
        screenshot_path: screenshot,
        /* Per-attempt state, cleared like every other path that re-queues a
           row: a stamp from this round must not answer the next round's
           question (see waitForConfirmation). */
        confirmed_at: null,
      });
      await logActivity('warn', 'retry', `${tt.name}: ${message} זה לא נספר כניסיון — הפרסום יחזור לתור בעוד דקה.`, {
        queueId: item.id,
        step: lastStep,
        detail: raw,
      });
      console.log(`[worker] ⏲ "${tt.name}": ${raw} (לא נספר כניסיון)`);
      return;
    }
    /*
     * ─── ONE ATTEMPT. THEN ON TO THE NEXT GROUP. ──────────────────────────
     *
     * "אם לא הצליח לפרסם אחרי פעם ראשונה פשוט לדלג, שזה לא יעקב את כל הקמפיין."
     *
     * There used to be a ladder here: a failure before the Post click was put
     * back on the queue at now + 10 minutes, then at now + 20, and only the
     * THIRD attempt was allowed to fail for good. Three consequences, all of
     * them the owner's complaint:
     *
     *   · THE GROUP WAS HELD for those thirty minutes. An unfinished row is an
     *     open row, and social_queue_one_open_per_target_idx allows exactly one
     *     open row per group — so the next round could not queue that group at
     *     all while its predecessor sat waiting to fail.
     *   · NOTHING SAID SO. The first two attempts write status 'scheduled',
     *     which is not terminal, so they never appear on the dashboard's
     *     timeline. A group in trouble went quiet for half an hour and then
     *     turned red, with the stamp of a slot rather than of the failure.
     *   · AND THE HALF HOUR BOUGHT LITTLE. What still reaches this branch is
     *     everything that failed BEFORE the Post button was reachable: the
     *     composer errors (no "כתבו משהו…" box, no text field, no enabled
     *     "פרסום"), an upload that never finished, and a page that would not
     *     load. The common one by far is a group this account can no longer
     *     post in, and that fails identically on all three attempts.
     *
     * So the first failure is the last. The row is written terminal here and
     * now, the group is free again the same second, and the queue goes on to
     * the next row without waiting for anything.
     *
     * WHAT THIS COSTS, said plainly: a genuinely passing hiccup — one slow
     * photo upload — used to be absorbed silently by attempt two. Now it
     * costs that group this round. It gets the next round normally, and "נסה
     * שוב" re-runs the row by hand (retryQueueItem accepts a failed row) —
     * neither of which was reachable while the row sat parked mid-ladder.
     * "המשך סבב" is NOT one of them: it re-arms needs_attention rows only.
     *
     * The three kinds that must NOT land here still return above: Facebook
     * asking for a human (SessionError), a group that refuses the account
     * (cannot_post), and anything that may already be live (afterSubmit).
     */
    await finish({ status: 'failed', step: 'failed', error: message, screenshot_path: screenshot });
    await db.from('social_targets').update({ last_status: 'failed', last_error: message }).eq('id', tt.id);
    /*
     * THE GROUP'S OWN ADDRESS GOES IN THE LOG LINE.
     *
     * "שיש שגיאה לא מצאתי כתוב משהו לצרף לינק קישור לקבוצה." Every answer this
     * error has is on Facebook — is the account still a member, is posting
     * still allowed, has the group changed its posting rules — and the owner
     * was reading the group's NAME on a phone and then hunting for it by hand.
     * The address is sitting right here in the row the worker just failed on.
     *
     * In `meta` rather than in the sentence: the sentence is read aloud in
     * three places and a URL in the middle of it would be noise in all of
     * them. The dashboard turns this into a button. Rows written before this
     * carry no targetUrl and get no button — a link that is guessed is worse
     * than none, and the group page in the app still reaches it.
     */
    await logActivity('error', 'publish_failed', `${tt.name}: ${message}`, { queueId: item.id, step: lastStep, detail: raw, targetUrl: tt.url ?? null });
    console.log(`[worker] ✖ ${raw}`);
    return;
  }

  if (result.outcome === 'cancelled') {
    /*
     * A TIMEOUT IS "NOT NOW". A SHUTDOWN IS "NOT NOW". ONLY A PERSON IS "NO".
     *
     * This wrote a terminal `skipped` for all three, so a worker closed for
     * the evening — or fifteen minutes with the dashboard in a pocket — threw
     * the publication away for good, and told the owner it had been cancelled
     * before the final click. `skipped` is terminal and the schedule is
     * already stamped, so nothing re-creates the row.
     *
     * The two that are not a decision hand the row back instead, the same way
     * every other "not yet" in this worker does: same row, same group, same
     * place, five minutes later. confirmed_at is cleared with it so the next
     * round still asks — see the gate in waitForConfirmation.
     */
    if (result.cancelReason === 'timeout' || result.cancelReason === 'stopped') {
      const why = result.cancelReason === 'timeout' ? 'לא הספקתם לאשר — ננסה שוב בעוד חמש דקות.' : 'התוכנה נסגרה לפני האישור — נמשיך כשהיא תעלה.';
      await finish({
        status: 'scheduled',
        step: 'pending',
        scheduled_at: new Date(Date.now() + 5 * 60_000).toISOString(),
        attempts: item.attempts,
        confirmed_at: null,
        error: null,
      });
      await logActivity('info', 'deferred', `"${tt.name}": ${why}`, { queueId: item.id, reason: result.cancelReason });
      console.log(`[worker] ⏲ "${tt.name}": ${why}`);
      return;
    }
    await finish({ status: 'skipped', step: '', skip_reason: 'לא אושר לפני הפרסום הסופי.' });
    await logActivity('warn', 'cancelled', `"${tt.name}": הפרסום בוטל לפני הלחיצה הסופית`, { queueId: item.id });
    return;
  }

  /*
   * "לא הצלחתי לאמת" MEANT TWO DIFFERENT THINGS AND SAID ONE SENTENCE.
   *
   * Looked everywhere and did not find it → go and check the group, something
   * may be wrong. Ran out of time to look → nothing is wrong; the post is on
   * Facebook and only our proof of it is missing. Sending him to check a group
   * where nothing is wrong, several times an hour, is how a true sentence
   * becomes noise — and he has already asked about this line once.
   */
  const note = [
    result.pendingApproval ? 'הפוסט ממתין לאישור מנהל הקבוצה.' : '',
    result.verified
      ? ''
      : result.verifyCutShort
        ? 'הפוסט פורסם. לא בדקתי אותו בפיד כדי לא לעכב את הפרסום הבא.'
        : 'לא הצלחתי לאמת את הפוסט בפיד — בדקו בקבוצה.',
  ]
    .filter(Boolean)
    .join(' ');

  /*
   * The post exists on Facebook from here on, so this write is retried rather
   * than allowed to fail once. If it still will not land the row is LEFT on
   * 'publishing' on purpose — a human sees it stuck and decides, which is the
   * only outcome that cannot post the same thing twice.
   */
  const recorded = await persist(() =>
    finishChecked({
      status: 'published',
      step: 'published',
      /*
       * The instant the POST went live, not the instant we finished looking
       * at it. The spacing rule measures the next publication's gap from this
       * column, so stamping it after verification charged the verification to
       * the gap — which is why a queue set to one a minute produced a "נדחה"
       * for every row. The composer reports the moment the dialog detached
       * with no error banner; `new Date()` remains the fallback for the
       * cancelled path, which has no such moment.
       */
      published_at: result.publishedAt || new Date().toISOString(),
      error: note || null,
      rendered_text: text,
      /* Written only when the feed actually yielded one. Everything that reads
         it later has to work without it anyway — every post published before
         this existed has none. */
      ...(result.permalink ? { permalink: result.permalink } : {}),
    }),
  );
  if (!recorded) {
    state.currentJobs.delete(item.id);
    await logActivity('error', 'publish_unrecorded', `פורסם ל-"${tt.name}" אבל לא הצלחתי לרשום את התוצאה. הפרסום קיים בפייסבוק — סמנו את השורה ידנית.`, { queueId: item.id });
    console.error(`[worker] ⚠ פורסם ל-"${tt.name}" אבל רישום התוצאה נכשל — השורה נשארת "מפרסם" ודורשת בדיקה ידנית.`);
    return;
  }

  /*
   * ─── AND THE CYCLE COUNTS IT ───────────────────────────────────
   *
   * HERE, AND NOWHERE ELSE. Below `if (!recorded) return`, so the cursor is
   * advanced by a publication the DATABASE accepted — not by one the composer
   * believed. A post that went out and whose row would not save leaves the
   * queue row on 'publishing' for a human (see above) and does not count:
   * the owner is told about it by name, and a counter that moved on an
   * unrecorded publication would be a number nobody could reconcile.
   *
   * A post waiting in a group admin's approval queue DOES count — his
   * decision on 11.11, and the right one: Facebook saw the action, and what
   * Facebook saw is the whole subject of the ceiling.
   *
   * The answer is kept so the gate above holds from the very next tick
   * instead of waiting for its own read, and `crossed` is what makes the
   * "הושלמו 100 פרסומים" line fire once per pause rather than once per
   * publication. A failed call changes nothing: the publication stands, and
   * the next tick's read picks the number up.
   */
  const counted = await cycleTick(db, true);
  if (counted) {
    state.cycle = counted;
    state.cycleReadAt = Date.now();
  }

  const targetPatch: Record<string, unknown> = { last_published_at: new Date().toISOString(), last_status: result.pendingApproval ? 'pending_approval' : 'published', last_error: '' };
  if (result.groupTitle && (tt.name === tt.external_id || !tt.name)) targetPatch.name = result.groupTitle;
  await db.from('social_targets').update(targetPatch).eq('id', tt.id).then(() => undefined, () => undefined);
  await logActivity('info', 'published', `פורסם לקבוצה "${result.groupTitle || tt.name}"${v ? ` (גרסה ${v.label})` : ''}${note ? ` — ${note}` : ''}`, { queueId: item.id, verified: result.verified, verifyCutShort: Boolean(result.verifyCutShort), lookedIn: result.lookedIn ?? [] });
  console.log(`[worker] ✔ פורסם ל-"${tt.name}"${note ? ` (${note})` : ''}`);
}

/** Three tries with a short backoff, for a write that must not be lost. */
async function persist(write: () => Promise<unknown>): Promise<boolean> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await write();
      return true;
    } catch (err) {
      console.error(`[worker] רישום התוצאה נכשל (ניסיון ${attempt}/3):`, err instanceof Error ? err.message : err);
      if (attempt < 3) await sleep(2000 * attempt);
    }
  }
  return false;
}

/** Parks the job as awaiting_confirmation with a screenshot and polls for the owner's click. */
/**
 * THREE DIFFERENT ANSWERS, AND THEY USED TO BE ONE.
 *
 * This returns 'declined' only when the owner actually said no — the row left
 * `awaiting_confirmation` under them. 'timeout' is fifteen minutes with nobody
 * looking at the dashboard, and 'stopped' is the worker being shut down with
 * the job in hand. All three used to come back as 'cancelled', composer.ts
 * flattened them into one outcome, and runJob wrote a terminal `skipped` for
 * all of them — so closing the worker window to go home, or not watching the
 * screen for a quarter of an hour, DESTROYED the publication and wrote
 * "הפרסום בוטל לפני הלחיצה הסופית" into the history, which is not what
 * happened. `skipped` is terminal: the planner will not re-create the row.
 */
async function waitForConfirmation(queueId: string, page: Page): Promise<'confirmed' | 'declined' | 'timeout' | 'stopped'> {
  const db = await workerDb();
  const screenshot = await captureScreenshot(page, queueId, 'ready_to_publish');
  /*
   * confirmed_at: null is the whole gate.
   *
   * Nothing used to clear this column once it was stamped, and every path that
   * puts a row back in the queue — the pre-submit retry below, "נסה שוב",
   * resumeNeedsAttention — left it set. The next time the same row reached
   * this point the first poll, under three seconds later, read the stamp from
   * the PREVIOUS round and returned 'confirmed': the Post button was clicked
   * without anybody being asked. The owner is told "המערכת תעצור ותחכה לאישור
   * שלכם", so this must be a question every single time.
   */
  /*
   * AND THE PARK ITSELF IS CHECKED, because a refused write here does not
   * fail — it CANCELS.
   *
   * This was a bare await. If the write did not land the row stayed
   * 'publishing', the poll below read a status that is not
   * 'awaiting_confirmation', and returned 'declined' — which the caller
   * turns into a terminal `skipped` reading "הפרסום בוטל לפני הלחיצה
   * הסופית". Nobody cancelled anything. The owner is told he stopped a
   * publication he never saw, and the row is dead: 'skipped' is terminal.
   *
   * Handing it back instead costs five minutes and cannot double-post — the
   * Post button has not been touched.
   */
  const { data: parked, error: parkErr } = await db
    .from('social_queue')
    .update({ status: 'awaiting_confirmation', confirmed_at: null, screenshot_path: screenshot, step: 'ready_to_publish', step_at: new Date().toISOString() })
    .eq('id', queueId)
    .select('id');
  if (parkErr || !parked?.length) {
    console.error('[worker] ✗ לא הצלחנו לבקש אישור על המסך:', parkErr?.message ?? 'השורה לא עודכנה');
    return 'stopped';
  }
  console.log('[worker]    ממתין לאישור סופי בלוח הבקרה…');
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (stopping) return 'stopped';
    const { data } = await db.from('social_queue').select('status, confirmed_at').eq('id', queueId).maybeSingle();
    /* The row is gone — deleted, or its campaign was. Nothing to hand back. */
    if (!data) return 'declined';
    /*
     * ─── THE STATUS IS ASKED FIRST, AND IT WAS ASKED SECOND ───────────────
     *
     * Somebody moving the row — the panic button, a stop, "דלג" — is a
     * DECISION, and it has to beat a stale `confirmed_at`. Read the other way
     * round, a row that was approved and then cancelled came back here with
     * the old stamp still on it, was switched from 'skipped' straight to
     * 'publishing', and the post the owner had just cancelled went out.
     *
     * And both writes below are guarded, because a status read a moment ago
     * is not a status now: `.eq('status','awaiting_confirmation')` makes the
     * flip a compare-and-set, so a cancel that lands between the read and the
     * write wins instead of being overwritten.
     */
    if (data.status !== 'awaiting_confirmation') return 'declined';
    if (data.confirmed_at) {
      const { data: taken } = await db
        .from('social_queue')
        .update({ status: 'publishing' })
        .eq('id', queueId)
        .eq('status', 'awaiting_confirmation')
        .select('id');
      /* Lost the race to a cancel — that is the decision, not this. */
      if (!taken?.length) return 'declined';
      return 'confirmed';
    }
    await sleep(3000);
  }
  const { data: resumed } = await db
    .from('social_queue')
    .update({ status: 'publishing' })
    .eq('id', queueId)
    .eq('status', 'awaiting_confirmation')
    .select('id');
  if (!resumed?.length) return 'declined';
  return 'timeout';
}

/* ----------------------------------------------------- signed-in account */

/**
 * Record WHO the browser is signed in as.
 *
 * Called after every login check that came back connected. The avatar is
 * uploaded rather than linked: Facebook's CDN URLs expire and are
 * hotlink-protected, so a stored link would be a broken image on the
 * dashboard within the hour — the same reason group pictures are copied.
 *
 * Every field is written only when it was actually read. A layout change that
 * hides the name leaves the previous name in place rather than blanking it,
 * because "we could not read it this minute" is not the same fact as "there
 * is nobody signed in" — and browser_state already carries the second one.
 */
/**
 * Which account this worker publishes as, and whether that matters yet.
 *
 * THE FILTER TURNS ITSELF ON. While there is one Facebook account in the
 * system — which is every day of this product's life so far — the queue is
 * read exactly as it always has been, with no filter at all. The moment a
 * second account exists, every worker starts taking only the groups that
 * belong to the account it is signed into.
 *
 * That shape is deliberate. A filter that is always on would have to be right
 * on the first tick after an update, on a live machine, against rows that may
 * not have been linked yet — and if it were wrong the symptom is not an error
 * message, it is a business that quietly stops publishing. A filter that is
 * inert until a second account exists cannot do that: today it is provably a
 * no-op, and by the time it is not, the owner has deliberately added an
 * account and is watching.
 *
 * The groups are adopted here too, and under the same guard: with exactly one
 * account, every group with no account yet belongs to it. With two, nothing
 * is adopted — by then a group's account is a decision, not an inference.
 */
async function learnAccountScope(state: WorkerState, db: SupabaseClient, fbUserId: string): Promise<void> {
  const mine = await db
    .from('social_accounts')
    .select('id')
    .eq('provider', 'facebook')
    .eq('provider_user_id', fbUserId)
    .maybeSingle();
  if (mine.error) {
    console.error('[worker] ℹ לא זוהתה שורת החשבון:', mine.error.message);
    return;
  }
  /* Only when there IS a row. A read that merely came back empty — a replica
     a moment behind, a policy hiccup — would otherwise blank an account this
     worker had already identified, and with a second account present that
     turns the scope into "match nothing" until the next login check. */
  if (mine.data) state.accountRow = (mine.data as { id?: string }).id;

  const all = await db.from('social_accounts').select('id', { count: 'exact', head: true });
  if (all.error) {
    console.error('[worker] ℹ לא נספרו החשבונות:', all.error.message);
    return;
  }
  state.accountsTotal = all.count ?? 0;

  /*
   * A QUEUE THAT STOPS MUST NEVER BE SILENT.
   *
   * Once a second account exists this worker takes only its own groups — and
   * "only its own" can be none of them: sign the browser into a second
   * Facebook account and every group still belongs to the first. The due
   * query then matches nothing, the gate opens, the chores run, the heartbeat
   * says online and the dashboard is green, while the queue fills with
   * past-due rows. The owner finds out when a customer mentions it.
   *
   * So the narrowing announces itself, on the card and in the log. This is
   * the one thing the step cannot ship without.
   */
  if ((state.accountsTotal ?? 0) > 1) {
    const stranded = await db
      .from('social_targets')
      .select('id', { count: 'exact', head: true })
      .eq('channel', 'facebook_group')
      .not('account_id', 'is', null)
      .neq('account_id', state.accountRow ?? NO_ACCOUNT);
    if (stranded.count) {
      /*
       * AND IT COUNTS WHAT THIS COMPUTER *CAN* PUBLISH, which is the half
       * that was missing. "M groups belong to another account" does not tell
       * him whether the answer is "most of them still work" or "this machine
       * will publish nothing at all" — and those are completely different
       * problems with completely different remedies. The second number makes
       * them one glance apart.
       */
      const mineCount = await db
        .from('social_targets')
        .select('id', { count: 'exact', head: true })
        .eq('channel', 'facebook_group')
        .or(`account_id.eq.${state.accountRow ?? NO_ACCOUNT},account_id.is.null`);
      const mine = mineCount.error ? null : (mineCount.count ?? 0);
      const says =
        mine === 0
          ? `המחשב הזה מחובר לחשבון פייסבוק שאף קבוצה לא שייכת לו: כל ${stranded.count} הקבוצות שייכות לחשבון אחר מתוך ${state.accountsTotal} החשבונות במערכת. כל עוד זה המצב, לא יֵצא מכאן שום פרסום לקבוצות — עברו בחזרה לחשבון שהקבוצות שייכות לו (הצ'יפ בראש המסך), או שייכו את הקבוצות לחשבון הזה.`
          : `יש ${state.accountsTotal} חשבונות פייסבוק במערכת, ו-${stranded.count} קבוצות שייכות לחשבון אחר — הן לא יפורסמו מהמחשב הזה.${
              mine === null ? '' : ` ${mine} קבוצות כן שייכות לחשבון הזה וממשיכות לפרסם כרגיל.`
            }`;
      /*
       * ─── A NOTICE, NOT THE GATE. THIS LINE IS THE FIX. ──────────────────
       *
       * It used to be `state.attention = says`, and `attention` is what the
       * top of tick() returns on: so this sentence — which is about SOME
       * groups, and is only ever true because somebody deliberately added a
       * second Facebook account — stopped the worker publishing ANY group,
       * in ANY campaign, and stopped every chore with it.
       *
       * Worse, it was unbreakable. The only things that blank `attention`
       * are the login, check, logout, switch and resume commands, and all
       * five of them run a login check on the way — recordAccount() →
       * learnAccountScope() → here → set again. So "המשך סבב" worked for
       * exactly one tick and the worker was dead again before the next
       * screenshot could be taken. That is a permanent, un-clearable halt
       * reachable by a supported action (adding an account, switching
       * identity), and it reports itself as "ממתין לטיפול ידני" — a sentence
       * that invites exactly the manual action that cannot help.
       *
       * The narrowing still announces itself; the comment above this block
       * calls that "the one thing the step cannot ship without" and it is
       * right. It announces itself on the card (heartbeat carries `notice`)
       * and in the activity log, which is where it belonged: the queue
       * narrowing is news, not a fault, and news must not be able to stop a
       * business publishing.
       *
       * The GROUPS of the other account are still never touched from here —
       * queueScope() does that, in account-scope.ts, by filtering the due
       * query. That protection is untouched and is the one that matters: it
       * is what stops this browser publishing another identity's group under
       * the wrong name. Nothing about this change widens what may be
       * published; it only stops a true sentence from being a brake.
       */
      if (state.notice !== says) {
        state.notice = says;
        await logActivity('warn', 'account_scope_narrowed', says, {
          accounts: state.accountsTotal,
          stranded: stranded.count,
          mine,
        });
      }
    } else if (state.notice) {
      /* The narrowing ended — the groups were re-assigned, or the identity
         switched back. A notice nobody retracts is a notice nobody believes. */
      state.notice = '';
    }
  } else if (state.notice) {
    state.notice = '';
  }

  if (state.accountsTotal === 1 && state.accountRow) {
    const adopted = await db
      .from('social_targets')
      .update({ account_id: state.accountRow })
      .is('account_id', null)
      .eq('channel', 'facebook_group')
      .select('id');
    if (adopted.error) console.error('[worker] ℹ לא שויכו קבוצות לחשבון:', adopted.error.message);
    else if (adopted.data?.length) console.log(`[worker] ✓ ${adopted.data.length} קבוצות שויכו לחשבון המחובר.`);
  }
}

/**
 * An identity as this worker may learn it: everything readAccountProfile()
 * returns, or just the id and the name when that is all that was asked for.
 *
 * The cheap form exists for the profile switch, which has to answer in seconds
 * (see BrowserSession.switchTo): there the picture is already stored beside the
 * name, photographed out of Facebook's own account menu, so paying for a
 * screenshot and possibly a second page load to learn it again is paying for
 * nothing the owner can see.
 */
type LearnedAccount = AccountProfile | { id: string; name: string; image?: undefined; imageNote?: undefined; probe?: undefined };

async function recordAccount(
  state: WorkerState,
  account: LearnedAccount | null | undefined,
  /**
   * The picture to store, when the caller has one and no screenshot was taken.
   *
   * Passed on the switch path, where it is the logo already photographed for
   * that identity. Without it a light read would fall into the "nothing on the
   * page was provably theirs" branch below and CLEAR a perfectly good avatar —
   * the dashboard would lose the face every time the owner switched.
   */
  storedPicture?: string,
): Promise<void> {
  /*
   * NOTHING HERE FAILS QUIETLY, and the first version of it did.
   *
   * Three different things can stop the owner's name reaching the dashboard —
   * the page not yielding one, the storage upload failing, and the columns not
   * existing yet because v9 has not been run — and all three used to look
   * exactly alike from the outside: a chip that said "מחובר" and no name, with
   * nothing written anywhere to say which. supabase-js returns errors rather
   * than throwing, so ignoring the result of an update is a decision to not
   * know. Each case now names itself in the terminal, and the one the owner
   * can actually fix reaches the activity log too.
   */
  if (!account?.id) {
    console.log('[worker] ℹ לא זוהה חשבון פייסבוק מחובר (אין עוגיית c_user).');
    return;
  }
  state.accountId = account.id;
  state.accountName = account.name;
  markIdentity(state);
  const db = await workerDb();
  const patch: Record<string, string> = { fb_user_id: account.id };
  /*
   * THE NAME IS WRITTEN EVEN WHEN IT IS EMPTY, and that is a correction.
   *
   * It used to be written only when non-empty, so a wrong value could never be
   * undone — and one was: an early version of the profile-page fallback raced
   * the title and stored the owner's name as "Facebook". A stored answer that
   * is wrong and permanent is worse than no answer, because the screen shows
   * it with the same confidence as a real one.
   *
   * An empty name is now a real answer rather than a gap: readAccountProfile
   * makes two independent attempts — the rail link, then the profile page —
   * and returns a profile object only when it actually reached a signed-in
   * session. A blank after both means there is nothing to show, the chip falls
   * back to the machine state, and a bad value from before is cleared.
   */
  patch.fb_user_name = account.name;
  if (!account.name) console.log('[worker] ℹ זוהה חשבון פייסבוק אבל לא נקרא ממנו שם — הדשבורד יציג "מחובר" בלבד.');

  if (!account.image && account.imageNote === undefined) {
    /*
     * NOBODY LOOKED FOR A PICTURE ON THIS READ — so the stored one stays.
     *
     * This is the light read: `imageNote` is absent, which is a different fact
     * from "we looked and found nothing" (that comes back as a note) and must
     * not be treated as it. A caller that has the identity's own logo hands it
     * over and it is written; otherwise the column is left exactly as it was.
     */
    if (storedPicture) patch.fb_avatar_url = storedPicture;
  } else if (account.image) {
    const objectPath = `workers/${state.id}.png`;
    const { error } = await db.storage
      .from('social-media')
      .upload(objectPath, account.image.bytes, { contentType: account.image.contentType, upsert: true, cacheControl: '86400' });
    // The cache-buster matters: the object path is stable, so without it the
    // dashboard keeps showing the previous owner's face after a re-login.
    if (error) {
      console.error('[worker] ✗ העלאת תמונת הפרופיל נכשלה:', error.message);
      /*
       * The overwhelmingly likely cause is the missing UPDATE policy, and the
       * owner can fix it in a minute — so it goes where they read rather than
       * only into a terminal they do not watch. The path is stable on purpose,
       * so the SECOND write is the normal case here, not the exception:
       * without that policy the avatar can be created once and never replaced,
       * which is precisely the failure this feature exists to avoid.
       */
      if (/row-level security/i.test(error.message)) {
        await logActivity(
          'warn',
          'avatar_upload_blocked',
          'לא הצלחנו לשמור את תמונת הפרופיל של פייסבוק. צריך להריץ את social-latest.sql ב-Supabase.',
          { detail: error.message },
        );
      }
    } else patch.fb_avatar_url = `${db.storage.from('social-media').getPublicUrl(objectPath).data.publicUrl}?v=${Date.now()}`;
  } else if (account.imageNote === 'screenshot-failed') {
    /*
     * We found the owner's picture and could not photograph it. The stored one
     * stays: this is a transient failure, and blanking a good picture over it
     * would make the chip flicker between a face and an initial.
     */
    console.log('[worker] ℹ נמצאה תמונת פרופיל אבל לא הצלחנו לצלם אותה — נשארת התמונה הקודמת.');
  } else {
    /*
     * NOTHING ON THE PAGE WAS PROVABLY THE OWNER'S — so the stored picture is
     * cleared, and that is deliberate.
     *
     * A previous version had a "biggest square-ish picture" fallback and it
     * photographed a stranger's post from the feed; the dashboard then showed
     * that as the owner's face. Writing only on success would leave that wrong
     * face on screen forever, because the fixed version correctly finds
     * nothing to replace it with. This is the same correction the name got,
     * for the same reason: a stored wrong answer is worse than no answer,
     * since the screen shows it with the same confidence as a real one.
     */
    patch.fb_avatar_url = '';
    console.log('[worker] ℹ לא נמצאה תמונת פרופיל שאפשר לאמת שהיא שלכם — הדשבורד יציג עיגול עם האות הראשונה.');
    /*
     * AND WHAT IT DID SEE. Two guesses at this markup have been wrong, and
     * each one cost a trip to the owner's machine to discover. An empty search
     * that describes what it rejected makes the next attempt reading rather
     * than guessing. Terminal only, and only on failure.
     */
    if (account.probe) {
      console.log(
        `[worker]   (בעמוד ${account.probe.nodes} תמונות, מתוכן ${account.probe.shaped} בגודל מתאים · ${account.probe.note} · ${account.probe.where})`,
      );
      for (const line of account.probe.sample) console.log(`[worker]   · ${line}`);
    }
  }

  /*
   * THE ACCOUNT BECOMES A ROW OF ITS OWN, and that is the whole of this step.
   *
   * Until now the connected Facebook account existed only as three columns on
   * the WORKER — fb_user_id, fb_user_name, fb_avatar_url. That is exactly one
   * account, by construction: a second one would have to overwrite the first.
   *
   * social_accounts has been in the schema since the beginning and nothing
   * has ever written to it (social-schema.sql:38). social_targets.account_id
   * already points at it (social-schema.sql:47). The shape for more than one
   * account, and for saying which groups belong to which, was there all along
   * and unused. This fills it in.
   *
   * NOTHING READS IT YET. The dashboard still takes the connected account from
   * the worker's own columns, the queue is still claimed the same way, and one
   * machine still means one account. This only means that when the second
   * account arrives it has somewhere to be, and that the row it needs already
   * exists for the first one.
   *
   * Failure is reported and then ignored: a missing table or a policy must
   * never stop a publication over bookkeeping nobody is reading.
   */
  const upsert = await upsertScoped(
    (onConflict) =>
      db.from('social_accounts').upsert(
        {
          provider: 'facebook',
          provider_user_id: account.id,
          name: account.name,
          last_synced_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict },
      ),
    'tenant_id,provider,provider_user_id',
    'provider,provider_user_id',
  );
  if (upsert.error) console.error('[worker] ℹ לא נרשם חשבון פייסבוק בטבלת החשבונות:', upsert.error.message);
  else await learnAccountScope(state, db, account.id);

  const { error } = await db.from('social_workers').update(patch).eq('id', state.id);
  if (error) {
    /*
     * The overwhelmingly likely cause is v9 not having been run, and that is
     * something the owner can fix in a minute — so it goes where they read,
     * not only into a terminal they do not watch.
     */
    console.error('[worker] ✗ שמירת פרטי החשבון נכשלה:', error.message);
    await logActivity(
      'warn',
      'account_save_failed',
      'לא הצלחנו לשמור את פרטי חשבון הפייסבוק המחובר. סביר שצריך להריץ את social-latest.sql ב-Supabase.',
      { detail: error.message },
    );
    return;
  }
  console.log(`[worker] ✓ חשבון פייסבוק מחובר: ${patch.fb_user_name || account.id}`);
}

/**
 * Remember what Facebook's account menu offered.
 *
 * Stamped even when the list is EMPTY, and that is the point of the timestamp
 * beside it. "We looked and there is only one profile" and "nobody has ever
 * looked" are different facts that an empty array alone cannot tell apart, and
 * the screen that reads this is one where a person decides whether their
 * business profile exists at all.
 *
 * A failure here is logged and swallowed: the switch itself either happened or
 * did not, and that answer has already been given to the command. Losing the
 * list costs a button press to read it again.
 */
/**
 * WHAT THE SEARCH FOUND, WRITTEN DOWN WITHOUT LOSING WHAT WAS ALREADY KNOWN.
 *
 * "אם אותה קבוצה נמצאה בחיפוש קודם, לא ליצור אותה שוב." De-duplication is by
 * (business, Facebook's own id), which the database enforces — but an upsert
 * alone would have quietly destroyed three things the row holds and the search
 * does not:
 *
 *   • `queries`, the phrases that have ever turned this group up. Sent as just
 *     this search's phrase it would REPLACE the list, and a group found by
 *     "באר שבע" and then by "דרום" would stop belonging to the first search —
 *     so it would vanish from a screen the owner had already filled.
 *   • `first_seen_at`, which is the whole of "נמצאו 7 קבוצות חדשות מאז החיפוש
 *     האחרון". Overwritten with now() on every re-search, EVERY group is new
 *     for ever and the badge means nothing.
 *   • `target_id` and `hidden` — his own decisions: this one is already in the
 *     publishing list, that one he does not want to see again. A search must
 *     never be able to undo a decision a person made.
 *
 * So the existing rows are read first, in ONE query, and the merge happens
 * here. Two round trips for a hundred and twenty groups rather than two
 * hundred and forty.
 *
 * The membership and the count, by contrast, are REPLACED, because those are
 * facts about Facebook rather than decisions of his — except when the fresh
 * read could not tell, in which case what was known last time is kept rather
 * than downgraded to "unknown".
 */
/**
 * The bucket, told what is NOT on Facebook's own list of this account's groups.
 *
 * ONLY EVER CALLED WITH A COMPLETE READ, and that is the whole safety of it.
 * `truncated` means the scroll hit its ceiling instead of the end of the list,
 * so the page did not finish enumerating — and a partial list used this way
 * would quietly withdraw the membership of every group past the cut-off. The
 * caller passes the flag and this refuses; the owner is told nothing was
 * removed rather than left to discover it.
 *
 * It narrows further than it has to, twice over. Only rows that currently
 * claim `member` are touched, so a row that already says nothing keeps saying
 * nothing; and the claim is lowered to 'none' rather than the row being hidden
 * or deleted, because `hidden` means "the owner dismissed this" and only he may
 * say that. The row survives with its name, its picture and its first-seen
 * date — what goes is one wrong sentence about it.
 *
 * @returns how many rows stopped claiming a membership.
 */
async function reconcileJoined(found: DiscoveredGroup[], truncated: boolean): Promise<number> {
  if (truncated || !found.length) return 0;
  const db = await workerDb();
  /*
   * EVERY ROW THAT CLAIMS A MEMBERSHIP, NOT ONLY THE ONES IN THE BUCKET.
   *
   * It was filtered to the "my groups" bucket alone — a containment test on
   * the queries array — and that is the hole he walked into: "יש חוסר סנכרון בין
   * הקבוצות, באפליקציה רושם לי שאני חבר בקבוצה הזאת ובאפליקציה לא". The row
   * he was looking at came from a phrase search, so it was never in the
   * bucket, so the one reader that KNOWS the answer — Facebook's own list of
   * this account's groups — could not touch it. He could press "בדוק את
   * הקבוצות שלי" all day and the חבר stayed.
   *
   * The reasoning this function was written on does not mention the bucket.
   * It is that the page just read is Facebook's own complete enumeration of
   * the groups an account is in, so ANY row claiming a membership that the
   * page does not mention is claiming something untrue — whether it got there
   * by a misread search card, by his leaving the group, or by an admin
   * removing him. The bucket was only where the first instance of the bug
   * happened to live.
   *
   * The guard above is what makes this safe to widen: on anything short of a
   * PROVEN complete read, nothing here runs at all. And the filter is asked
   * of the database now as well as below, so a row that says nothing is never
   * even fetched.
   */
  const { data, error } = await db
    .from('social_discovery_groups')
    .select('id, external_id, membership')
    .eq('membership', 'member');
  if (error) throw error;

  const onTheList = new Set(found.map((g) => g.externalId));
  const stale = (data ?? [])
    .filter((row) => (row as StoredGroup).membership === 'member' && !onTheList.has((row as StoredGroup).external_id))
    .map((row) => (row as { id: string }).id);
  if (!stale.length) return 0;

  /* In batches: this is an `in (...)` list in a URL, and the owner's account
     reached a hundred and sixty-four groups in the bucket on its own. */
  for (let at = 0; at < stale.length; at += 100) {
    const { error: wrote } = await db
      .from('social_discovery_groups')
      .update({ membership: 'none' })
      .in('id', stale.slice(at, at + 100));
    if (wrote) throw wrote;
  }
  console.log(`[worker]    ${stale.length} קבוצות כבר לא ברשימת הקבוצות שלך בפייסבוק — הסימון "חבר" הוסר מהן`);
  return stale.length;
}

/**
 * Every discovered group of this business that has no stored picture.
 *
 * Read as ids and nothing else: it is handed to the browser as "fetch these if
 * you meet them", and a search that meets none of them downloads nothing. A
 * group whose picture is already stored is never fetched twice.
 */
/**
 * The groups this business ALREADY has a picture of — the ones a read may skip.
 *
 * It used to answer the opposite question, "which stored rows are missing a
 * picture", and the reader fetched exactly those. Which meant a group found for
 * the FIRST time — with no row yet, and so on no list — was never fetched. The
 * owner searched his city, eighty of the results were new, and every one of
 * them drew a letter instead of a picture. Asking which ones we HAVE makes the
 * new ones the default rather than the exception.
 *
 * OUR OWN COPIES ONLY. A row holding a signed scontent URL does not really have
 * a picture: those render for an hour and then the row shows a letter for ever,
 * because the column is not empty. Only something under Supabase storage counts.
 */
async function groupsWithPictures(): Promise<string[]> {
  return (await storedDiscovery()).pictures;
}

/**
 * WHAT THE DATABASE ALREADY KNOWS, so the search does not stop to re-learn it.
 *
 * Two lists out of one read:
 *
 *   `pictures` — rows whose thumbnail is already in our own storage bucket, so
 *     the browser fetches each one once in the life of the row rather than on
 *     every re-search. (A signed scontent URL is not one: it expires, which is
 *     why the filter looks for the public object path.)
 *
 *   `facts` — rows that already carry a member count AND a privacy word. The
 *     second pass of the search stops on a card for 450ms to let Facebook fill
 *     that line in, and since the phrase filter was removed it walks every
 *     result instead of a third of them: 18.0s → 37.3s on the 56-result
 *     fixture. A row that has both has nothing to learn, so it is skipped —
 *     and mergeDiscovered keeps the stored values either way, so skipping
 *     cannot erase anything.
 *
 * Unchecked on purpose, and it is a different kind of unchecked: a failed read
 * returns nothing, which means the search does the full work it used to do.
 * Slower, never destructive.
 */
async function storedDiscovery(): Promise<{ pictures: string[]; facts: string[] }> {
  const db = await workerDb();
  /*
   * PAGED, BECAUSE POSTGREST STOPS AT A THOUSAND ROWS WITHOUT SAYING SO.
   *
   * This read had no .limit() and no .range(), and catalogFacts — 2,900 lines
   * up, over the SAME table — pages it in blocks of 500 with that sentence in
   * its own comment. The silent ceiling has already shipped one bug in this
   * project. Truncation is not an error, so the deliberately unchecked
   * `const { data }` could not notice it, and the function's defence — "a
   * failed read returns nothing, so the search does the full work it used to
   * do; slower, never destructive" — does not hold for a truncated one: the
   * missing ids are absent from `pictures`, so their thumbnails are fetched
   * and UPLOADED again to a bucket already over quota, and absent from
   * `facts`, so the 450ms-per-card pass stops on cards it has nothing to
   * learn from — the 18.0s → 37.3s regression `facts` exists to undo.
   *
   * It matters more than it did: the table was at 1,377 rows when the catalog
   * was built, so the cap was ALREADY being hit, and the whole justification
   * for reading 300 groups while picturing 120 of them is that "the next
   * search for that phrase picks up where this one stopped" — which is this
   * list. A truncated list means the picture gap for the rows past the
   * thousandth never closes, however many times the phrase runs.
   */
  const rows: { external_id: string; image_url: string | null; members: number | null; privacy: string | null }[] = [];
  for (let from = 0; from < CATALOG_READ_MAX; from += CATALOG_READ_PAGE) {
    const { data, error } = await db
      .from('social_discovery_groups')
      .select('external_id, image_url, members, privacy')
      .order('external_id', { ascending: true })
      .range(from, from + CATALOG_READ_PAGE - 1);
    if (error) {
      /* Unchecked became reported, not fatal: a partial list is still only
         slower, and a search that cannot read it does the old full work. */
      console.error('[worker] ✗ קריאת הקבוצות שכבר יש להן תמונה נכשלה:', error.message);
      break;
    }
    const page = (data ?? []) as typeof rows;
    rows.push(...page);
    if (page.length < CATALOG_READ_PAGE) break;
  }
  return {
    pictures: rows.filter((r) => /\/storage\/v1\/object\/public\//.test(r.image_url ?? '')).map((r) => r.external_id),
    facts: rows.filter((r) => r.members !== null && !!r.privacy && r.privacy !== 'unknown').map((r) => r.external_id),
  };
}

/**
 * The thumbnails, into the same bucket the groups screen's pictures live in.
 *
 * A COPY AND NOT A LINK, for the reason discover.ts states: Facebook's card
 * thumbnails are signed scontent URLs that expire and are not served to another
 * origin, so a row that stored one showed a letter where a picture should be.
 * This is the same upload the group sweep does at social-worker.ts:1181, to the
 * same bucket, and it fails the same way — loudly in the terminal, silently on
 * screen, because a missing picture is a cosmetic loss and a failed search is
 * not.
 */
async function storeDiscoveryPictures(pictures: Map<string, { bytes: Buffer; contentType: string }>): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  if (!pictures.size) return urls;
  let failed = 0;
  let refused = '';
  const db = await workerDb();
  for (const [externalId, pic] of pictures) {
    const ext = pic.contentType.includes('png') ? 'png' : 'jpg';
    /* The id is Facebook's own and can hold anything a vanity name can, so it
       is hashed rather than pasted into a storage path. */
    const objectPath = `discovery/${createHash('sha1').update(externalId).digest('hex').slice(0, 20)}.${ext}`;
    const { error } = await db.storage.from('social-media').upload(objectPath, pic.bytes, { contentType: pic.contentType, upsert: true, cacheControl: '86400' });
    if (error) {
      console.error(`[worker] ✗ העלאת תמונת קבוצה מהחיפוש נכשלה:`, error.message);
      if (!refused) refused = error.message;
      failed += 1;
      continue;
    }
    urls.set(externalId, db.storage.from('social-media').getPublicUrl(objectPath).data.publicUrl);
  }
  console.log(`[worker]    תמונות קבוצות מהחיפוש: ${urls.size} נשמרו`);
  /*
   * A REFUSED UPLOAD HAS TO REACH HIM, not only this console.
   *
   * The owner is on a storage account that has been over its quota, and when
   * the bucket says no, every picture is dropped here and the rows keep drawing
   * letters. From the outside that is indistinguishable from "the pictures were
   * never fetched" — which is the other bug on this exact path, and the two
   * need completely different fixes. One line in the log tells them apart.
   */
  if (failed) {
    await logActivity(
      'warn',
      'picture_upload_failed',
      `${failed} תמונות קבוצות ירדו מפייסבוק אבל לא נשמרו, ולכן הקבוצות האלה עדיין מציגות אות. הסיבה שהאחסון החזיר: ${refused}`,
      { failed },
    );
  }
  return urls;
}

/**
 * ONE GROUP'S JOIN OUTCOME, written down the moment it happens.
 *
 * Two places, because they answer two different questions. The discovery row's
 * `membership` is what the groups screen reads — and it is raised to 'member'
 * ONLY on a confirmed join, never on a request that is still waiting for an
 * admin: a pending request treated as a membership would put the group in the
 * publishing list and queue posts into somewhere this account cannot post yet.
 * The activity log is the owner's own record of what the machine did on his
 * account, which for an action like this is not optional.
 */
async function recordJoinOutcome(r: JoinResult): Promise<void> {
  const db = await workerDb();
  const group = parseGroupUrl(r.url);
  if (group && (r.outcome === 'joined' || r.outcome === 'already')) {
    await db.from('social_discovery_groups').update({ membership: 'member' }).eq('external_id', group.externalId);
  }
  const said: Record<JoinResult['outcome'], string> = {
    joined: 'הצטרפנו לקבוצה',
    pending: 'נשלחה בקשת הצטרפות — ממתינה לאישור מנהל',
    already: 'כבר היינו חברים בקבוצה',
    questions: 'הקבוצה שואלת שאלות הצטרפות — צריך לענות ידנית',
    'no-button': 'לא נמצא כפתור הצטרפות',
    blocked: 'פייסבוק הגביל את ההצטרפויות',
    unavailable: 'הקבוצה לא נפתחה',
  };
  const level = r.outcome === 'blocked' ? 'error' : r.outcome === 'joined' || r.outcome === 'already' ? 'info' : 'warn';
  await logActivity(level, 'group_join', `${said[r.outcome]}${r.detail ? ` — ${r.detail}` : ''}`, {
    url: r.url,
    outcome: r.outcome,
  });
}

async function recordDiscovered(
  phrase: string,
  groups: DiscoveredGroup[],
  pictures: Map<string, { bytes: Buffer; contentType: string }> = new Map(),
): Promise<{ fresh: number; pictures: number }> {
  if (!groups.length) return { fresh: 0, pictures: 0 };
  const db = await workerDb();
  const stored = await storeDiscoveryPictures(pictures);
  const normalized = normalizeQuery(phrase);

  /*
   * THE RESERVED BUCKET HAS EXACTLY ONE WRITER, AND IT IS CHECKED HERE.
   *
   * Everything filed under JOINED_QUERY is read back by the card that says
   * "these are your groups on Facebook" and offered for the publishing list, so
   * a row in it is a claim about membership that nobody re-checks. Only
   * readMyGroups() may make that claim, because it reads Facebook's own list of
   * this account's groups — where membership is true by construction rather
   * than parsed out of the words on a card, which has been wrong on this
   * account twice.
   *
   * So the one function that writes the table refuses to file anything there
   * that does not carry a confirmed membership. The screen filters, the command
   * branch refuses the phrase, and this is the floor under both: whatever asked
   * for it, the junk cannot be written in the first place.
   */
  if (normalized === JOINED_QUERY && groups.some((g) => g.membership !== 'member')) {
    throw new Error('סירוב פנימי: תחת הביטוי השמור נשמרת רק רשימת הקבוצות של החשבון עצמו.');
  }

  const ids = groups.map((g) => g.externalId);

  /*
   * THIS READ IS CHECKED, because everything below is written FROM it.
   *
   * It was `const { data: existing } = ...` with no error at all, and one
   * failed request turns the whole command into a rewrite from nothing: `was`
   * is undefined for every group, so mergeDiscovered resolves image_url to '',
   * first_seen_at to now and queries to just this phrase — and the upsert
   * twelve lines down commits all of it. Every picture the owner was looking
   * at becomes a purple letter again, every group is "new since the last
   * search" again, and groups drop out of their other saved searches. The
   * reserved-bucket guard is keyed on `was` too, so it would go quiet in the
   * same breath.
   *
   * The upsert already throws on its own error. The read that feeds it has to
   * as well — the standard reconcileJoined in this same file already holds.
   */
  /*
   * AND IT IS CHUNKED, because PostgREST puts the whole `in` list in the URL.
   *
   * MAX_GROUPS went from 120 to 300 on 18.11, and three hundred is the exact
   * figure the other three `in(...)` sites in this project name as the
   * breaking point — TARGET_ID_CHUNK in plan.ts, withdrawRefusedMemberships
   * and reconcileJoined both a hundred at a time, each with a comment saying
   * why. This read was the one that was not batched, and the read above is
   * deliberately fatal (`if (read) throw read`), so a refused URL did not
   * degrade: it threw, runCommands marked the command failed, and all three
   * hundred groups and a hundred and twenty freshly downloaded thumbnails
   * were discarded. For an automatic search that is worse than it sounds,
   * because the step was stamped into `done` before the command was queued,
   * so the city was recorded as covered and never searched again.
   *
   * external_id is Facebook's own and can hold anything a vanity name can
   * (storeDiscoveryPictures hashes it for exactly that reason), so three
   * hundred of them is not three hundred short numbers.
   */
  const before = new Map<string, StoredGroup>();
  for (let at = 0; at < ids.length; at += DISCOVERY_ID_CHUNK) {
    const { data: existing, error: read } = await db
      .from('social_discovery_groups')
      .select('external_id, queries, first_seen_at, members, privacy, membership, name, image_url')
      .in('external_id', ids.slice(at, at + DISCOVERY_ID_CHUNK));
    if (read) throw read;
    for (const row of (existing ?? []) as StoredGroup[]) before.set(row.external_id, row);
  }

  const now = new Date().toISOString();
  /* The rules themselves are in lib/social/discovery.ts, where they can be
     tested without a database — see mergeDiscovered's own comment for what
     each of them is protecting. */
  const rows = groups.map((g) => {
    const was = before.get(g.externalId);
    /*
     * `g.image` is REPLACED by our own copy before the merge sees it, and by an
     * empty string when there is no copy. The signed Facebook URL must never
     * reach the database: it renders for an hour and then the row shows a
     * letter, which is the bug this whole path exists to fix. An empty string
     * lets mergeDiscovered keep whatever was stored last time.
     */
    const row = mergeDiscovered({ ...g, image: stored.get(g.externalId) ?? '' }, was, normalized, now);
    /*
     * THE RESERVED BUCKET'S MEMBERSHIP COLUMN BELONGS TO THE JOINED SCAN ALONE.
     *
     * A search may find a group that is also in that bucket, and mergeDiscovered
     * never lowers a known value — so a search that read a card as 'member'
     * could raise a row the scan had just reconciled down to 'none', and put it
     * straight back on the "your groups" card. That is reconciliation being
     * undone by exactly the kind of guess it exists to overrule.
     *
     * Everything else a search learns about such a row — its name, its picture,
     * its member count, the query that found it — is still written. Only the
     * one sentence the card reads is reserved to the one reader that cannot be
     * wrong about it.
     */
    if (normalized !== JOINED_QUERY && was?.membership && (was.queries ?? []).includes(JOINED_QUERY)) {
      row.membership = was.membership;
    }
    return row;
  });

  /*
   * The conflict target is per-business from the day the table was created, so
   * unlike the four upserts in tenant.ts this one needs no fallback for a
   * database that is behind: a database without social_discovery_groups cannot
   * have sent this command at all — its CHECK constraint refuses the word.
   */
  const { error } = await db.from('social_discovery_groups').upsert(rows, { onConflict: 'tenant_id,external_id' });
  if (error) throw error;

  const fresh = rows.filter((r) => !before.has(r.external_id)).length;

  /* The search itself: when it last ran, and the run before that, which is the
     pair "חדשות מאז החיפוש האחרון" subtracts. */
  const { data: search } = await db
    .from('social_discovery_searches')
    .select('id, last_run_at')
    .eq('normalized', normalized)
    .maybeSingle();
  const patch = {
    query: phrase,
    normalized,
    previous_run_at: (search?.last_run_at as string | null) ?? null,
    last_run_at: now,
    last_found: groups.length,
  };
  if (search?.id) await db.from('social_discovery_searches').update(patch).eq('id', search.id);
  else await db.from('social_discovery_searches').insert(patch);

  return { fresh, pictures: stored.size };
}

async function recordProfiles(state: WorkerState, profiles: FacebookProfile[]): Promise<void> {
  const db = await workerDb();
  state.profiles = profiles.map((p) => ({ name: p.name, kind: p.kind }));
  markIdentity(state);

  /*
   * THE PICTURE OF EACH IDENTITY, so the app can show the one that was chosen
   * the instant it is chosen — "שזה ישר יעבור לשם שבחרתי יחד אם הלוגו שלו".
   *
   * THE PATH IS DERIVED FROM THE NAME, not from the row's position. An index
   * would be reused: Facebook reorders that menu (the signed-in profile moves
   * to the top after a switch), so `…-p0.png` would hold the personal face one
   * minute and the business logo the next, and every screen that had already
   * loaded the first one would keep showing it beside the other name. A digest
   * of the name is stable for as long as the name is, which is exactly as long
   * as the picture is right.
   *
   * A ROW WITH NO NEW PICTURE KEEPS THE ONE IT HAD. Same rule as the avatar in
   * recordAccount: failing to photograph a face is a transient failure, and
   * blanking a good picture over it would make the list flicker between logos
   * and initials. Only a name that never had one shows an initial.
   */
  const { data: kept } = await db.from('social_workers').select('fb_profiles').eq('id', state.id).maybeSingle();
  const before = new Map<string, string>();
  for (const row of ((kept as { fb_profiles?: { name?: string; image?: string }[] } | null)?.fb_profiles ?? [])) {
    if (row?.name && row.image) before.set(row.name, row.image);
  }

  const stored: { id: string; name: string; kind: 'profile' | 'page'; image: string }[] = [];
  for (const p of profiles) {
    let image = before.get(p.name) ?? '';
    if (p.image) {
      const slug = createHash('sha1').update(p.name).digest('hex').slice(0, 16);
      const objectPath = `workers/${state.id}-p-${slug}.png`;
      const up = await db.storage
        .from('social-media')
        .upload(objectPath, p.image.bytes, { contentType: p.image.contentType, upsert: true, cacheControl: '86400' });
      if (up.error) {
        /* Reported and then ignored, in the terminal only: the names are the
           feature and they are already in hand. The avatar's own upload failure
           reaches the activity log because without it the dashboard shows no
           face at all; this one costs a logo beside a name that is right. */
        console.error(`[worker] ℹ לא נשמרה תמונת הפרופיל "${p.name}":`, up.error.message);
      } else {
        // The path is stable per name, so the cache-buster is what makes a
        // replaced logo actually appear.
        image = `${db.storage.from('social-media').getPublicUrl(objectPath).data.publicUrl}?v=${Date.now()}`;
      }
    }
    stored.push({ id: p.id, name: p.name, kind: p.kind, image });
  }

  /* The logos go into the worker's own memory as well, because the switch path
     reads them from there to answer without photographing anything. */
  state.profiles = stored.map((p) => ({ name: p.name, kind: p.kind, image: p.image || undefined }));
  markIdentity(state);

  const { error } = await db
    .from('social_workers')
    .update({ fb_profiles: stored, fb_profiles_at: new Date().toISOString() })
    .eq('id', state.id);
  if (error) {
    console.error('[worker] ✗ שמירת רשימת הפרופילים נכשלה:', error.message);
    await logActivity(
      'warn',
      'profiles_save_failed',
      'לא הצלחנו לשמור את רשימת הפרופילים. סביר שצריך להריץ את social-latest.sql ב-Supabase.',
      { detail: error.message },
    );
    return;
  }
  console.log(`[worker] ✓ פרופילים בחשבון: ${profiles.length}`);
}

/**
 * Is the identity that publishes a Page?
 *
 * By NAME, against the rows the worker read itself. Cheap, and it re-derives
 * every time either half changes rather than being set once and trusted — a
 * person who switches profiles in the browser by hand would otherwise leave
 * this saying the opposite of the truth, and the one thing it guards is
 * whether a group is switched off for ever.
 *
 * Unknown answers false. The consequence of a wrong `true` is a group that
 * stays on when it should have been retired — a queued publication that gets
 * skipped, noisy and harmless. The consequence of a wrong `false` is a group
 * switched off for ever on a technicality. They are not symmetrical, and this
 * leans the way that loses nothing.
 */
function markIdentity(state: WorkerState): void {
  const name = state.accountName ?? '';
  if (!name || !state.profiles?.length) {
    state.asPage = false;
    return;
  }
  state.asPage = state.profiles.some((p) => p.name === name && p.kind === 'page');
}

/**
 * Clear the signed-in account from the dashboard.
 *
 * The mirror of recordAccount, and it exists for the same reason that one
 * writes an empty name rather than skipping the write: a stored answer that
 * has stopped being true is worse than none, because the screen shows it with
 * the same confidence as a live one.
 */
async function forgetAccount(state: WorkerState): Promise<void> {
  const db = await workerDb();
  const { error } = await db
    .from('social_workers')
    .update({ fb_user_id: '', fb_user_name: '', fb_avatar_url: '' })
    .eq('id', state.id);
  if (error) console.error('[worker] ✗ ניקוי פרטי החשבון נכשל:', error.message);
  else console.log('[worker] ✓ פרטי חשבון הפייסבוק נוקו.');
}

/* ------------------------------------------- comments the owner asked for */

/** The group's address out of an embedded select, which may come back either way. */
function groupUrlOf(target: { url: string } | { url: string }[] | null | undefined): string | null {
  if (!target) return null;
  return (Array.isArray(target) ? target[0]?.url : target.url) ?? null;
}

/**
 * The group, filtered to the posts WE put there.
 *
 * Falls back to the group itself when the signed-in id is not known yet, which
 * is only true before the first login check of a run.
 */
function ourPostsIn(groupUrl: string | null, accountId: string | undefined): string | null {
  if (!groupUrl) return null;
  if (!accountId) return groupUrl;
  /* Through parseGroupUrl rather than by string surgery: a stored address can
     carry a trailing slash, a ?ref= or a /posts/ tail, and appending to any of
     those produces a page that is not the group filtered to anybody. */
  const group = parseGroupUrl(groupUrl);
  if (!group) return groupUrl;
  return `${group.url}/user/${accountId}/`;
}

/**
 * How many groups to look up per tick. One, and it is not a throttle for its
 * own sake: this opens a real Facebook page and reads it.
 */
const GROUPS_PER_TICK = 1;

/**
 * FIND EACH POST'S OWN ADDRESS ONCE, AND KEEP IT.
 *
 * This is the owner's instruction, and they were right to give it. Everything
 * that touches a published post used to find it by hunting the group for its
 * own words — and that hunt failed for a different reason every round: text
 * containing an emoji that Facebook renders as an image, a scroll that gave up
 * after two passes, a group search that misses recent posts. Each fix bought
 * one round. The approach was the problem: searching for a post by its words
 * is a guess, and a hundred and seventeen guesses fail a hundred and
 * seventeen ways.
 *
 * So: one page per group — the group filtered to OUR posts — read once, and
 * the addresses written down. After this, nothing searches. The comment opens
 * the post. A retry opens the post. The counters are read off the post.
 *
 * Runs before the comments and before the metrics, because both of them are
 * now allowed to assume the address is there.
 */
async function resolveAddresses(state: WorkerState, headless: boolean): Promise<void> {
  if (state.browserState !== 'connected' || !session.hasProfile()) return;
  if (!state.accountId) return;
  const db = await workerDb();

  /* Rows that WANT an address: a comment was asked for and none is stored. */
  const { data, error } = await db
    .from('social_queue')
    .select('id, rendered_text, target_id, target:social_targets(url)')
    .eq('comment_status', 'pending')
    .is('permalink', null)
    .order('published_at')
    .limit(200);
  if (error || !data?.length) return;

  const rows = data as unknown as {
    id: string;
    rendered_text: string;
    target_id: string;
    target: { url: string } | { url: string }[] | null;
  }[];

  /* One group at a time, all of its rows together — which is the entire point
     of doing this by group rather than by post. */
  const byGroup = new Map<string, typeof rows>();
  for (const row of rows) {
    const url = groupUrlOf(row.target);
    if (!url) continue;
    const group = parseGroupUrl(url);
    if (!group) continue;
    byGroup.set(group.url, [...(byGroup.get(group.url) ?? []), row]);
  }

  const todo = [...byGroup].filter(([groupUrl]) => !state.addressTried?.has(groupUrl));
  for (const [groupUrl, groupRows] of todo.slice(0, GROUPS_PER_TICK)) {
    if (stopping) break;
    /*
     * ONCE PER GROUP PER RUN, whatever the answer.
     *
     * Without this the same group is opened every few seconds forever: the
     * rows keep no record of having been looked up, so a group whose page
     * yields nothing is asked again, and again, and no other group is ever
     * reached.
     */
    state.addressTried = (state.addressTried ?? new Set()).add(groupUrl);
    const page = await session.newPage(headless, 'איתור כתובת פוסט');
    try {
      const posts = await ourPostsInGroup(page, groupUrl, state.accountId);
      const found = posts.length
        ? matchPosts(
            groupRows.map((r) => ({ id: r.id, text: r.rendered_text })),
            posts,
          )
        : {};

      let kept = 0;
      for (const row of groupRows) {
        const url = found[row.id];
        if (!url) continue;
        const saved = await db.from('social_queue').update({ permalink: url }).eq('id', row.id);
        if (saved.error) console.error('[worker] ✗ לא הצלחנו לשמור את כתובת הפוסט:', saved.error.message);
        else kept += 1;
      }
      console.log(`[worker] 🔗 ${groupUrl}: ${posts.length} פרסומים שלנו, ${kept} כתובות נשמרו.`);

      /*
       * NOTHING IS MARKED FAILED HERE, AND THAT IS THE WHOLE RULE.
       *
       * This pass is an OPTIMISATION: it saves the address so nothing has to
       * search for the post twice. When it cannot — the page did not load, the
       * address is shaped differently on this account, Facebook asked for
       * something — the right answer is to leave the row alone and let the
       * comment do its own lookup, which still has the group's search and the
       * feed behind it.
       *
       * The first version of this failed the row instead, and it was worse
       * than the problem it was written to solve: one group per tick, an
       * entire round marked "לא הצליח" over a page that was never essential.
       * A helper that cannot help must stand aside, not take the work down
       * with it.
       */
      if (kept < groupRows.length) {
        console.log(`[worker] ℹ ${groupRows.length - kept} פרסומים בקבוצה הזאת יחופשו בדרך הרגילה.`);
      }
    } catch (err) {
      console.error('[worker] ℹ איתור כתובות לא הצליח (ממשיכים רגיל):', err instanceof Error ? err.message.split('\n')[0] : err);
    } finally {
      await page.close().catch(() => undefined);
    }
  }
}

/**
 * How many groups to verify per tick. One, for the same reason as
 * GROUPS_PER_TICK: this opens a real Facebook page and reads it.
 */
const VERIFY_GROUPS_PER_TICK = 1;

/**
 * How many parked rows to consider in one pass.
 *
 * Deliberately far above the 139 this was written for. Rows the sweep cannot
 * decide write nothing — that is the whole safety rule — so they keep their
 * updated_at and stay at the head of this ascending window for ever. Above
 * this many permanently undecidable rows (a post awaiting admin approval, a
 * Page's posts, text too short to identify) a newly parked row would never be
 * read at all. The headroom buys time; it does not remove the limit.
 */
const VERIFY_ROWS_SCANNED = 500;

/** The shortest gap between two of this sweep's browser windows. See
    WorkerState.submittedSweptAt: at one window per five-second tick this
    feature trips the idle window-storm breaker in under four minutes. */
const VERIFY_EVERY_MS = 4 * 60_000;

/** How long before a group is worth opening again. A page that was blocked,
    or a post that had not rendered yet, is a temporary condition — but one
    worth a browser window only every couple of hours. */
const VERIFY_GROUP_AGAIN_MS = 2 * 60 * 60_000;

/**
 * DID THE POST ACTUALLY GO UP? — asking the group instead of asking the owner.
 *
 * "הפסיק לפרסם אחרי השינוי האחרון". On 03/11 this machine published 136 posts
 * and then stopped at 09:22 — every attempt after that reached the group,
 * clicked "פרסום", and the dialog never closed. The branch at the top of this
 * file's error handling does the only safe thing with that: parks the row at
 * `needs_attention` / step 'submitted' and never retries it, because the post
 * may well be live and a retry posts it twice under the owner's own account
 * with no undo. By evening there were 139 rows parked that way, and the only
 * thing that could unstick them was a person opening 139 groups.
 *
 * So the machine opens them. /groups/<id>/user/<us>/ lists ONLY our posts in
 * that group — the exact question — and postIndex.ts already reads it.
 *
 * WHAT THIS IS ALLOWED TO DO, and what it very deliberately is not:
 *
 *   found      → the row WAS a publication. Mark it published, keep the
 *                address, and stamp published_at with the moment the worker
 *                clicked — not now. The spacing rule measures the next post's
 *                gap from that column, and "now" would charge this check to
 *                the gap.
 *   absent     → put it back on the queue, which is the only outcome that
 *                actually gets the post out. verify-submitted.ts spells out
 *                the three things that must all be true first.
 *   anything   → write NOTHING. The row stays parked exactly as it is today.
 *   else         An unknown costs a manual check; a wrong "absent" costs a
 *                duplicate in a real group, forever. They are not the same
 *                size, and this sweep is built around that asymmetry.
 */
async function verifySubmitted(state: WorkerState, headless: boolean): Promise<void> {
  if (state.browserState !== 'connected' || !session.hasProfile()) return;
  if (!state.accountId) return;
  const now = Date.now();
  if (now - (state.submittedSweptAt ?? 0) < VERIFY_EVERY_MS) return;
  const db = await workerDb();

  /*
   * SCOPED LIKE EVERY OTHER QUEUE READ, and the review is why.
   *
   * This was the one read in the worker that was not. Two identities are live
   * on this database at once; unscoped, worker A reads a row B parked for B's
   * group, opens that group under A's id — a group A is not even in — and
   * decides about B's publication. account-scope.ts exists for exactly this.
   */
  const scope = queueScope(state);
  let parked = db
    .from('social_queue')
    .select('id, rendered_text, updated_at, claimed_at, published_at, target_id, target:social_targets!inner(name, url, channel, account_id)')
    .eq('status', 'needs_attention')
    .eq('step', 'submitted')
    .eq('target.channel', 'facebook_group');
  if (scope) parked = parked.or(`account_id.eq.${scope},account_id.is.null`, { referencedTable: 'target' });
  const { data, error } = await parked.order('updated_at').limit(VERIFY_ROWS_SCANNED);
  /*
   * A failed read is not "nothing to verify". Saying so out loud is the whole
   * lesson of AUDIT-silent-writes.md: the reads that decided in our place all
   * decided the comfortable way.
   */
  if (error) {
    await logActivity('warn', 'verify_read_failed', `לא הצלחתי לקרוא את הפרסומים הממתינים לבדיקה: ${error.message}`, { detail: error.message });
    return;
  }
  if (!data?.length) return;
  /*
   * SATURATION MUST NOT BE SILENT.
   *
   * Rows the sweep cannot decide write nothing, so they keep their updated_at
   * and hold their place at the head of this ascending window for ever. When
   * the window comes back full, newly parked rows may be behind it and will
   * never be read — and the per-group line printed at the end of a pass looks
   * exactly the same whether that is happening or not. Said once, where the
   * owner can see it, rather than inferred later from a backlog that stopped
   * shrinking.
   */
  if (data.length >= VERIFY_ROWS_SCANNED) {
    await logActivity(
      'warn',
      'verify_window_full',
      `יש לפחות ${VERIFY_ROWS_SCANNED} פרסומים שממתינים לבדיקה. אנחנו בודקים את הוותיקים שבהם, וייתכן שחדשים יותר לא ייבדקו עד שאלה ייסגרו.`,
      { scanned: data.length },
    );
  }

  const rows = (data as unknown as {
    id: string;
    rendered_text: string;
    updated_at: string | null;
    claimed_at: string | null;
    published_at: string | null;
    target_id: string;
    target: { name: string; url: string } | { name: string; url: string }[] | null;
  }[]).filter((r) => ripeForVerify(r.updated_at, now));
  if (!rows.length) return;

  /* One group at a time, all of its rows together — the author page answers
     for every row in that group at once, so asking per row would open the
     same page five times. */
  const byGroup = new Map<string, typeof rows>();
  for (const row of rows) {
    const url = groupUrlOf(row.target);
    if (!url) continue;
    const group = parseGroupUrl(url);
    if (!group) continue;
    byGroup.set(group.url, [...(byGroup.get(group.url) ?? []), row]);
  }

  const todo = [...byGroup].filter(([groupUrl]) => (state.submittedTried?.get(groupUrl) ?? 0) <= now - VERIFY_GROUP_AGAIN_MS);
  for (const [groupUrl, groupRows] of todo.slice(0, VERIFY_GROUPS_PER_TICK)) {
    if (stopping) break;
    state.submittedTried = (state.submittedTried ?? new Map()).set(groupUrl, now);
    state.submittedSweptAt = now;
    const page = await session.newPage(headless, 'בדיקה אם הפוסט עלה');
    try {
      const read = await readOurPostsInGroup(page, groupUrl, state.accountId);
      const matched = read.ok && read.posts.length
        ? matchPosts(groupRows.map((r) => ({ id: r.id, text: r.rendered_text })), read.posts)
        : {};
      const verdicts = decideSubmitted(
        groupRows.map((r) => ({ id: r.id, text: r.rendered_text })),
        read,
        matched,
      );

      for (const verdict of verdicts) {
        if (stopping) break;
        const row = groupRows.find((r) => r.id === verdict.id);
        if (!row) continue;
        const name = (Array.isArray(row.target) ? row.target[0]?.name : row.target?.name) ?? 'הקבוצה';

        if (verdict.outcome !== 'live') continue;

        const landed = await applied(
          db
            .from('social_queue')
            .update({
              status: 'published',
              step: 'published',
              /* Every other status write in this file stamps it; without it a
                 row verified at 17:40 reads as eight hours in the 'published'
                 stage, because step_at still holds the moment it was parked. */
              step_at: new Date().toISOString(),
              permalink: verdict.url,
              /*
               * WHEN IT WENT LIVE, NOT WHEN WE LOOKED — the spacing gate and
               * the daily ceilings both read this column, so "now" would
               * charge this check to the owner's next publication.
               *
               * claimed_at and NOT updated_at: a trigger moves updated_at on
               * every write to the row, and the startup sweep, the stranded
               * sweep and the address pass all write to parked rows. It is
               * the last thing that touched the row, which is not a time
               * anything went live. claimed_at is stamped once, at the claim,
               * seconds before the click, and nothing moves it afterwards.
               */
              published_at: row.published_at || row.claimed_at || row.updated_at || new Date().toISOString(),
              /* NOT an error string. social_queue.error is printed verbatim
                 and in red by ErrorDetail.tsx, and this row is a success. The
                 explanation goes to the feed, where it reads as news. */
              error: null,
            })
            .eq('id', verdict.id)
            .eq('status', 'needs_attention')
            .eq('step', 'submitted'),
          1,
          'סימון פרסום שאומת בקבוצה',
        );
        if (landed) {
          await logActivity('info', 'submitted_verified_live', `בדקנו בקבוצה "${name}" — הפוסט כן עלה. סימנו אותו כפורסם, והוא כבר לא ממתין לבדיקה שלכם.`, { queueId: verdict.id, permalink: verdict.url });
        }
        /* Every other verdict writes NOTHING, on purpose. The row stays
           parked and the owner decides, exactly as before this existed. */
      }

      const tally = verdictTally(verdicts);
      console.log(`[worker] 🔎 ${groupUrl}: ${tally.live} אותרו בקבוצה, ${tally.unknown} נשארו לבדיקה ידנית.`);
    } catch (err) {
      console.error('[worker] ℹ בדיקת פרסומים ממתינים לא הצליחה (השורות נשארות כפי שהן):', err instanceof Error ? err.message.split('\n')[0] : err);
    } finally {
      await page.close().catch(() => undefined);
    }
  }
}

/** Posts commented per idle tick. Deliberately small — see below. */
const COMMENTS_PER_TICK = 1;
/**
 * How many pending rows to LOOK at to find one that is due.
 *
 * Still one comment per tick. The window exists because the pick is global
 * and the gap is per round: with a single candidate, one round whose gap had
 * not elapsed stopped the chore outright and a second live round got nothing
 * at all until the first had drained. Looking a little further along the
 * queue lets the second round's turn come round.
 */
const COMMENT_CANDIDATES = 5;
/**
 * After this long, a row still marked 'commenting' is not in flight.
 *
 * The slowest honest path — no stored address, three lookup pages, each a
 * page load and a scrolling search — is minutes, not a quarter of an hour.
 * Anything older belongs to a worker that died, and the age is what makes
 * this safe to run while another worker is alive: it cannot reach a claim
 * that was taken since that worker started.
 */
const COMMENT_CLAIM_STALE_MS = 15 * 60_000;


/**
 * ─── HOW MANY PUBLICATIONS ONE ARMING PASS MAY MARK ───────────────────────
 *
 * The pass is two reads and one write per round — no browser, no Facebook —
 * so it is cheap, and it runs inside the comment chore's own 45-second window.
 * The cap is here because an account that switches the feature on after a
 * month of publishing has thousands of rows that have never been commented,
 * and marking all of them in one statement would turn "comments from now on"
 * into a backlog of thousands which the chore drains at one per tick for
 * weeks. Twenty-five a pass is the newest twenty-five, which is also the only
 * end a comment can still be left at: an old group post is the one most likely
 * to have been deleted or to have fallen past a scrolling search.
 */
const COMMENT_ARM_MAX = 25;
/**
 * How many rounds one pass may actually ARM in — counted on rounds that had
 * work, never on rounds that were merely read. The distinction is the fix for
 * a starvation an adversarial review found: rounds with no text and rounds
 * with no floor used to consume this budget before doing anything, so ten
 * stale rounds could hide a live one for ever.
 */
const COMMENT_ARM_CAMPAIGNS = 10;
/**
 * And a ceiling on the READ, which is a different question: a backstop against
 * an account with more armed rounds than anyone imagined, not a work budget.
 * Ordered, so that even at the ceiling the answer is repeatable rather than
 * whatever the heap happens to hand back.
 */
const COMMENT_ARM_CEILING = 200;

/**
 * ─── ARM THE COMMENTS THE OWNER ASKED FOR AUTOMATICALLY ───────────────────
 *
 *   "לאחר פרסום מוצלח, המערכת מנסה להוסיף את התגובה לפוסט המתאים, רק במקומות
 *    שבהם קיימת הרשאה ותמיכה בפלטפורמה... מניעת כפילויות באמצעות מזהה פרסום
 *    ייחודי... כישלון בתגובה לא יגרום לפרסום חוזר של הפוסט." — 18.11.2026
 *
 * THIS IS THE ONLY NEW WIRE IN THE WHOLE FEATURE. Everything after it — the
 * candidate window below, finding the post, writing the comment, verifying it
 * against Facebook, recording success, failure and reason on the row — already
 * existed for the button a person presses. What did not exist was anybody
 * marking a publication "ready for its comment" except that person.
 *
 * ─── WHY IT IS HERE AND NOT IN THE PUBLISH PATH ──────────────────────────
 *
 * The obvious place is the line that writes status 'published'. It is the wrong
 * one, for three reasons that each cost something real:
 *
 *   1. THERE ARE THREE SUCH LINES, not one — the normal publish, the late
 *      verification that promotes a parked row (the owner had 139 of those
 *      parked on a single day), and the manual "I posted this myself" mark.
 *      A hook on the first would silently skip two whole classes of post.
 *   2. A PUBLICATION MUST NOT CARRY A COMMENT'S RISK. Marking the row inside
 *      the publish transaction puts a comment column into the one write whose
 *      failure modes end in a repeat post. Keeping the two apart is what makes
 *      "כישלון תגובה לא יגרום לפרסום חוזר" structural rather than a promise:
 *      nothing in this function or anything it calls touches `status`.
 *   3. THE DELAY IS AN AGE, and an age cannot be evaluated at the moment of
 *      publishing. Asked here, it is simply "published_at is older than the
 *      round's delay" — one comparison, re-asked every pass, with no timer to
 *      lose when the worker restarts.
 *
 * ─── ONE COMMENT PER PUBLICATION, KEYED ON THE PUBLICATION ────────────────
 *
 * The "מזהה פרסום ייחודי" is the queue row's own id. A row is armed only while
 * its `comment_status` is still '' — never a 'done', a 'failed' or an
 * 'unverified' one — and the UPDATE repeats that condition, so two workers
 * racing cannot both arm it and a row that has already had its attempt is
 * never armed again. The claim the chore makes before commenting is a second
 * compare-and-set on top of that.
 *
 * It deliberately does NOT re-arm a failure. A person pressing "נסה שוב" may
 * ask for a second attempt; an automatic loop that retried for ever would keep
 * re-opening the same group page and would keep the owner believing a comment
 * is on its way that never arrives.
 *
 * ─── AND ONLY WHERE THE PLATFORM CAN DO IT ────────────────────────────────
 *
 * Commenting is implemented for Facebook GROUPS and nothing else: the lookup
 * builds /groups/<id>/ addresses and gives up without one. So a target whose
 * url is not a group is left at '' rather than armed — "אם הפלטפורמה לא
 * מאפשרת זאת, יש להציג מצב ברור ולא לדמות הצלחה". Arming it would produce a
 * row that hunts, fails and reads as a comment that was tried and lost, which
 * is worse than a row that honestly never had one.
 */
async function armAutoComments(db: SupabaseClient): Promise<number> {
  /*
   * ─── EVERY ARMED ROUND, NOT AN ARBITRARY TEN ────────────────────────────
   *
   * THIS WAS `.limit(COMMENT_ARM_CAMPAIGNS)` WITH NO ORDER BY, and an
   * adversarial review was right about what that costs. Without an ORDER BY
   * the ten rows are whatever the heap answers with — the SAME ten on every
   * pass while the table does not move — so an eleventh round could be
   * switched on, saved, and never looked at. Worse, the two guards below
   * (`continue` on no text, `continue` on no floor) threw those slots away
   * before any work was done, so ten stale rounds could starve the live one
   * indefinitely.
   *
   * The cap belonged to the wrong thing. Rounds with the switch on are a
   * handful; it is PUBLICATIONS that are many, and those are capped per round
   * below by COMMENT_ARM_MAX. So the read takes them all, ordered so the
   * answer is at least repeatable, and the work cap moves to the loop — where
   * it counts rounds that actually HAD something to arm rather than rounds
   * that were merely looked at.
   *
   * The ceiling stays as a backstop against an account nobody imagined.
   */
  const rounds = await db
    .from('social_campaigns')
    .select('id, comment_auto, comment_delay_seconds, comment_text')
    .eq('comment_auto', true)
    .neq('status', 'archived')
    .order('created_at', { ascending: true })
    .limit(COMMENT_ARM_CEILING);
  /*
   * A DATABASE THAT HAS NOT RUN v44 SAYS SO ONCE AND CHANGES NOTHING.
   *
   * Naming an absent column refuses the whole statement, so there is no half
   * answer to work with. The feature is simply off until social-latest.sql has
   * been run — which is exactly the state every account is in before it — and
   * the screen already explains that in Hebrew when the switch is pressed.
   */
  if (rounds.error) {
    if (/column|comment_auto|comment_delay_seconds/i.test(rounds.error.message)) return 0;
    throw new Error(rounds.error.message);
  }
  const list = (rounds.data ?? []) as unknown as {
    id: string;
    comment_delay_seconds: number | null;
    comment_text: string | null;
  }[];

  /*
   * ─── THE FLOOR, FROM THE SETTINGS ROW AND NOT FROM A COLUMN ───────────
   *
   *   "למה כל פעם צריך להריץ את זה... תסדר את זה מעכשיו" — 18.11.2026
   *
   * One instant per round — when its switch was last turned on. It was a
   * column for a day, and that day cost the owner a third trip to the SQL
   * editor for a value that is read once a pass by a loop already holding ten
   * rows in memory, and never filtered or sorted on. The browser writes the
   * same key; COMMENT_AUTO_SINCE_KEY in client.ts names it once for both.
   */
  const since = await getSetting<Record<string, string>>('comment-auto-since', {});

  let armed = 0;
  /* Rounds this pass actually did something in — see COMMENT_ARM_CAMPAIGNS. */
  let worked = 0;
  for (const round of list) {
    if (worked >= COMMENT_ARM_CAMPAIGNS) break;
    /* NO WORDS, NOTHING TO SAY. A round with the switch on and an empty text
       would arm rows the chore then has to refuse — see the guard it already
       has — so they are not armed in the first place. */
    if (!round.comment_text || !round.comment_text.trim()) continue;

    /*
     * ─── THE FLOOR: NOTHING FROM BEFORE THE SWITCH WAS TURNED ON ──────────
     *
     *   "אז מה זה כל התגובות שצריכות לצאת כאן?" — 18.11.2026
     *
     * This read had no lower bound, so the first pass after the switch went on
     * considered EVERY publication the round had ever made. The owner watched
     * his queue go from 25 to 166 in half an hour, on posts from previous
     * days. "תגובה מהירה אחרי פוסט" means from the moment it is switched on.
     *
     * A ROUND WITH NO STAMP ARMS NOTHING, and that is deliberate rather than
     * lenient: the column is null on a database that has not run v46 and on a
     * round switched on before it existed, and in both cases the only safe
     * reading is "we do not know when this began" — the alternative is
     * reaching into the history again. One tap on the switch gives it a stamp.
     */
    const floor = since[round.id];
    if (!floor) continue;

    /* THE SAME CLAMP THE SCREEN AND THE CLIENT USE, from the one place it is
       written. A stored value older than v45 — or one a future version widens
       the column to — is brought inside the range here rather than obeyed, so
       the arm can never wait on a number no screen can express. */
    const delay = clampCommentDelay(round.comment_delay_seconds);
    /* THE CUTOFF COMES FROM rules.ts, and that is not tidiness: auto-comment
       .test.ts sends the string this very function returns into a real
       Postgres and checks which rows come back, so "לא מיד אחרי הפוסט" is
       proved against the database rather than against a copy of this line. */
    const cutoff = commentArmCutoff(round.comment_delay_seconds, Date.now());
    const ready = await db
      .from('social_queue')
      .select('id, target:social_targets(url)')
      .eq('campaign_id', round.id)
      .eq('status', 'published')
      .eq('comment_status', '')
      /* OLD ENOUGH … */
      .lte('published_at', cutoff)
      /* … AND NOT FROM BEFORE THE SWITCH. Both bounds in the database, so the
         window is one question the index can answer rather than a filter
         applied to rows that were fetched anyway. */
      .gte('published_at', floor)
      /* NEWEST FIRST — the end a comment can still be left at. The oldest end
         is where this chore's own candidate window used to be stuck, and the
         note on `pending()` below is the record of what that cost. */
      .order('published_at', { ascending: false, nullsFirst: false })
      .limit(COMMENT_ARM_MAX);
    if (ready.error) {
      if (/column|comment_status|published_at/i.test(ready.error.message)) return armed;
      throw new Error(ready.error.message);
    }
    const rows = (ready.data ?? []) as unknown as { id: string; target?: { url?: string | null } | null }[];
    /* THE PLATFORM GATE, through parseGroupUrl rather than by string surgery:
       a stored address can be /groups/123, a vanity name, or carry a query. */
    const ids = rows.filter((r) => parseGroupUrl(String(r.target?.url ?? ''))).map((r) => r.id);
    if (!ids.length) continue;

    const wrote = await db
      .from('social_queue')
      .update({ comment_status: 'pending', comment_at: null, comment_note: '' })
      .in('id', ids)
      /* THE COMPARE-AND-SET. Two workers, or this worker twice, cannot both
         arm one row: the second update matches nothing. */
      .eq('comment_status', '')
      .select('id');
    if (wrote.error) throw new Error(wrote.error.message);
    const n = (wrote.data ?? []).length;
    armed += n;
    /* Counted here and not at the top of the loop: a round that turned out to
       have nothing ready has not used the budget, and must not push a round
       behind it out of this pass. */
    worked += 1;
    if (n) console.log(`[comments] armed ${n} publication(s) for an automatic comment (round ${round.id}, not before ${delay}s)`);
  }
  return armed;
}

/**
 * Rows left claimed by a worker that never came back.
 *
 * 'unverified' rather than 'pending', and that is the whole point: nobody
 * knows whether the comment went up before the machine stopped, and the one
 * outcome that must never happen is a second comment under a live post. The
 * row asks for a person instead, and the bulk retry leaves it alone.
 */
async function sweepStuckComments(db: SupabaseClient): Promise<void> {
  await db
    .from('social_queue')
    .update({ comment_status: 'unverified', comment_note: 'ה-worker נעצר באמצע הוספת התגובה. בדקו בפוסט אם היא נוספה לפני שתנסו שוב.' })
    .eq('comment_status', 'commenting')
    .lt('comment_at', new Date(Date.now() - COMMENT_CLAIM_STALE_MS).toISOString());
}
/**
 * The gap between one comment and the next, when the round has not said.
 *
 * It used to be a fixed 20-40s with no say in it. How fast to go is a
 * judgement about the owner's own account and belongs to them, per round — a
 * hundred posts at ten seconds is twenty minutes, at sixty it is an hour and a
 * half. This is only the fallback for a round saved before the field existed.
 */
const COMMENT_GAP_DEFAULT_SEC = 30;
/**
 * A quarter of the gap, added at random on top of it.
 *
 * Not caution — shape. A hundred and seventeen comments at an exact ten
 * seconds is a metronome, and a metronome is the thing that is recognisable.
 * The same comments at ten-to-twelve seconds are a hundred and seventeen
 * comments. It only ever ADDS, so a chosen ten never becomes eight.
 */
const COMMENT_JITTER = 0.25;

/**
 * This comment's share of the jitter — drawn from its own id, not from a die.
 *
 * The spacing is read back from the database now rather than kept in memory,
 * which is what makes it survive a restart and stay separate per round. That
 * only works if the answer is the SAME every time it is asked: a fresh
 * Math.random() each tick would let a comment whose draw came up low go early
 * simply by being asked again a few seconds later, which is the metronome the
 * jitter exists to break, inside out.
 */
function jitterFor(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i += 1) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return ((h % 1000) / 1000) * COMMENT_JITTER;
}

/**
 * Both ends of the queue, in the order given, with no row named twice.
 *
 * The candidate read below asks the database twice — newest publications and
 * oldest — and the two overlap on any queue shorter than twice the candidate
 * limit. A row drawn twice would be offered to the claim twice in one pass.
 * The claim is a compare-and-set and would refuse the second one anyway; this
 * removes the question rather than relying on something else to answer it.
 */
function dedupeById<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  return rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
}

/**
 * Leave the round's comment on the posts the owner asked for.
 *
 * ONE PER TICK, and that is not caution for its own sake. Twenty-eight
 * comments appearing across twenty-eight groups inside a minute is a pattern
 * worth nothing to anybody reading them and worth a great deal to whatever at
 * Facebook watches for bursts. Spread over the poll interval they arrive the
 * way a person leaving comments arrives.
 *
 * Runs only when there is nothing to publish: a comment is never more urgent
 * than a post that is due.
 *
 * A row that cannot be commented is marked 'failed' rather than retried
 * forever. The post is live, the owner believes the comment is under it, and
 * an endless retry would keep that belief alive while re-opening the same page
 * every few seconds.
 */
async function runCampaignComments(state: WorkerState, headless: boolean, roomMs: number): Promise<boolean> {
  if (state.browserState !== 'connected' || !session.hasProfile()) return false;
  const db = await workerDb();

  /*
   * NO PERMALINK REQUIRED, and that was a real bug: publishing to a group
   * never captures one — nothing in this file has ever written that column —
   * so requiring it meant the queue matched nothing, the button stayed dead,
   * and the owner was told their round had published nothing to comment on
   * while a hundred and twenty-two posts sat above it on the same screen.
   *
   * The post is found by its own text on the group's page instead, which is
   * the only handle a group post actually gives us.
   */
  /*
   * THE ONES WE ALREADY HAVE AN ADDRESS FOR, FIRST.
   *
   * A comment on a post whose address is known is a page load and a box: ten
   * to twenty seconds, which fits in the window between two publications. A
   * comment on a post whose address is NOT known has to hunt the group for
   * the post's own words — up to three pages, each with a scrolling search —
   * and that is minutes, holding the one browser the whole time.
   *
   * Both still happen. But doing the cheap ones first means a round whose
   * posts were published by this version (which writes the address down as it
   * publishes) drains at the owner's chosen pace, instead of being held up
   * behind one old row that has to be excavated. The slow ones are picked up
   * when there is nothing quick left, which is also when there is most likely
   * to be room for them.
   */
  /*
   * A CLAIM NOBODY IS HOLDING, cleared here rather than only at startup.
   *
   * The startup sweep covers a crash, because start-worker.cmd restarts. It
   * does not cover a worker that has been up for days and lost one row to a
   * write that failed: that row is claimed, invisible to the retry button
   * (which only sees 'failed'), and counted as "ממתין" on the screen for ever
   * — a post that reads as waiting for a comment it will never get.
   */
  await sweepStuckComments(db);

  /*
   * AND THE ROUNDS THAT COMMENT BY THEMSELVES, ARMED BEFORE THE WINDOW BELOW
   * IS BUILT — so a publication that has just aged past its delay can be
   * commented on in this very pass instead of waiting for the next one.
   *
   * Inside this chore and nowhere else, which is three guarantees at once: it
   * never runs beside a live publication (the chore is idle-only), it never
   * runs without a browser to follow it (the guard at the top of this
   * function), and it cannot delay a post, because by the time it runs there
   * is nothing due.
   *
   * A failure here must not take the chore down with it: the comments that are
   * already pending are the ones somebody is waiting for.
   */
  try {
    await armAutoComments(db);
  } catch (err) {
    console.warn('[comments] arming failed:', err instanceof Error ? err.message : err);
  }

  const pending = (known: boolean, newest: boolean) => {
    const q = db
      .from('social_queue')
      .select('id, permalink, rendered_text, campaign_id, target:social_targets(url)')
      /*
       * THE POST HAS TO BE LIVE. Today nothing can mark an unpublished row —
       * both writers in src/lib/social/client.ts filter on status='published'
       * — so this line changes no behaviour and is here so that it stays true
       * from this side too. Without it the invariant lives in another file,
       * and the failure if it ever broke is a browser sent to hunt a group for
       * a post that has not gone out yet: minutes of the only browser, then
       * 'failed' on a row whose post was simply still in the queue.
       */
      .eq('status', 'published')
      .eq('comment_status', 'pending');
    /*
     * WHICH END OF THE QUEUE — and this is the line that produced
     * "0 הגיבו היום · 879 בתור".
     *
     * It was `published_at` ASCENDING with a limit of five: the five OLDEST
     * posts still owed a comment. On a fresh account that is the whole queue.
     * On this one it is five rows from weeks ago, and it never moves off them.
     * An old group post is the one most likely to have been deleted, or to
     * have fallen past the end of a scrolling search — so each attempt fails,
     * writes comment_at, arms that round's gap, and the next tick looks at the
     * next five of the same vintage. Meanwhile the two hundred and twenty-two
     * posts published TODAY — the ones whose comment was actually asked for,
     * and the only ones certain to still be on the page — sit eight hundred
     * rows behind the window and are never candidates at all.
     *
     * This is the same cap-and-order trap listCommentsWaiting() in
     * src/lib/social/client.ts was written to escape, in the same table, on
     * the same account. The worker never got the correction.
     *
     * `nullsFirst: false` so a row with no publication stamp cannot head the
     * new end for ever.
     */
    return (known ? q.not('permalink', 'is', null) : q.is('permalink', null))
      .order('published_at', { ascending: !newest, nullsFirst: false })
      .limit(COMMENT_CANDIDATES);
  };
  /*
   * AND THE EXPENSIVE ONE ONLY WHEN THERE IS ROOM FOR IT.
   *
   * These two branches cost wildly different amounts of the one browser — a
   * known address is a page load and a box, an unknown one is up to three
   * lookup pages with a scrolling search each. The caller only promised room
   * for the cheap kind, so the hunt waits for a window that can hold it.
   * Without this the fix above would still let one old row take four minutes
   * out of a queue running at one post a minute.
   */
  /*
   * NEWEST FIRST, OLDEST BEHIND IT — both ends in one pass, still ONE comment
   * out of it.
   *
   * The fresh rows go first because they are the request: he published this
   * evening and asked for the round's comment on it. The old end stays in the
   * list behind them so the backlog keeps draining rather than being traded
   * away — the per-round gap clock is read per campaign_id, so a live round
   * and a historic one pace themselves independently and neither starves the
   * other.
   *
   * TWO SELECTS, NOT TWO PAGES. No session.newPage, no goto, no extra hold on
   * the one browser — so the publishing window this is admitted into is
   * exactly the window it was admitted into before.
   */
  const fresh = await pending(true, true);
  const oldest = fresh.error ? fresh : await pending(true, false);
  let error = fresh.error ?? oldest.error;
  let data = error ? null : dedupeById([...(fresh.data ?? []), ...(oldest.data ?? [])]);
  if (!error && !data?.length && choreFits(roomMs, CHORE_NEEDS_MS.commentHunt)) {
    const hunt = await pending(false, true);
    error = hunt.error;
    data = hunt.error ? null : hunt.data;
  }
  if (error) {
    if (/comment_status/.test(error.message) && !state.commentNoticeShown) {
      state.commentNoticeShown = true;
      console.error('[worker] ✗ אין עמודות תגובה — הריצו את social-latest.sql ב-Supabase.');
      await logActivity('warn', 'comment_columns_missing', 'כדי להוסיף תגובה לפרסומים של סבב צריך להריץ את social-latest.sql ב-Supabase.', {
        detail: error.message,
      });
    }
    return false;
  }
  if (!data?.length) return false;

  /* True only once the browser has actually been used: the tick's five-second
     brake is what keeps a worker with nothing to do from spinning, and a row
     that was merely re-labelled is not a reason to give it up. */
  let worked = false;
  for (const row of data as unknown as {
    id: string;
    permalink: string | null;
    rendered_text: string;
    campaign_id: string | null;
    /* supabase-js types an embedded relation as an array even when the foreign
       key makes it at most one row. Read defensively rather than asserting a
       shape the client does not promise. */
    target: { url: string } | { url: string }[] | null;
  }[]) {
    if (stopping) break;
    if (!row.campaign_id) {
      /* With a reason. A row that says "לא הצליח" and nothing else is the
         exact failure comment_note was added to end. */
      await db
        .from('social_queue')
        .update({
          comment_status: 'failed',
          comment_at: new Date().toISOString(),
          comment_note: 'הפרסום הזה כבר לא משויך לסבב, ולכן אין ממה לקחת את נוסח התגובה.',
        })
        .eq('id', row.id);
      continue;
    }
    const { data: campaign } = await db
      .from('social_campaigns')
      .select('comment_text, comment_media, comment_gap_seconds')
      .eq('id', row.campaign_id)
      .maybeSingle();
    const text = ((campaign?.comment_text as string) ?? '').trim();
    const media = ((campaign?.comment_media as MediaItem[]) ?? []).filter((m) => m.kind === 'image').slice(0, 1);
    if (!text && !media.length) {
      /* The round's comment was cleared after the rows were marked. Nothing to
         say is not a failure — it is a cancelled request. */
      await db.from('social_queue').update({ comment_status: '', comment_at: null }).eq('id', row.id);
      continue;
    }

    /*
     * THE GAP, READ BACK FROM THE DATABASE AND SCOPED TO THIS ROUND.
     *
     * It used to be two numbers on WorkerState, and both were wrong in a way
     * the owner could feel:
     *
     * - IN MEMORY. The worker updates itself and restarts; the numbers came
     *   back as zero, and the first comment after every update went out with
     *   no gap at all. On a machine that checks for a new version every ten
     *   minutes that is not an edge case.
     * - GLOBAL. One `lastCommentAt` for the whole worker, while the queue is
     *   ordered across every round at once. Two live rounds interleaved, each
     *   got half the rate it asked for, and the gap actually applied to one
     *   round's comment was whatever the OTHER round had been set to.
     * - AND IT WAS ONLY WRITTEN ON SUCCESS. A comment that failed left the
     *   clock untouched, so the next tick — seconds later — tried again with
     *   no gap whatsoever. The one moment slowing down matters most is right
     *   after Facebook has refused something.
     *
     * `comment_at` is written on every outcome, success and failure alike, so
     * the latest one for THIS campaign is all three fixes at once and needs no
     * state of its own.
     */
    const { data: previous, error: previousErr } = await db
      .from('social_queue')
      .select('comment_at')
      .eq('campaign_id', row.campaign_id)
      .in('comment_status', ['done', 'failed', 'unverified'])
      .not('comment_at', 'is', null)
      .order('comment_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    /*
     * A SPACING READ THAT FAILED MEANS WAIT, NOT GO — the same rule
     * spacingGate() states in those words for publications, three thousand
     * lines above, and the same reason: `since` would be undefined, the gap
     * below is guarded on `since`, and the whole rate limit would simply not
     * apply. One dropped request and this account comments as fast as the
     * chore can loop, which is how an account gets flagged.
     */
    if (previousErr) continue;
    const gapSec = Math.max(5, Math.min(600, Number(campaign?.comment_gap_seconds) || COMMENT_GAP_DEFAULT_SEC));
    const waitMs = Math.round(gapSec * 1000 * (1 + jitterFor(row.id)));
    const since = (previous as { comment_at?: string } | null)?.comment_at;
    /*
     * PAST THIS ROUND, NOT OUT OF THE CHORE.
     *
     * The pick is global and ordered by publication time; the gap is per
     * round. Returning here stopped everything on the first row whose round
     * was not due, so a second live round waited for the first to drain
     * completely — which is the behaviour the per-round clock was supposed to
     * end. The next candidate may belong to a round whose turn it is.
     */
    if (since && Date.now() - new Date(since).getTime() < waitMs) continue;

    /*
     * CLAIMED BEFORE THE BROWSER IS TOUCHED, exactly as a publication is.
     *
     * Without it the only thing keeping a comment from going out twice was
     * the write that records the outcome — so a write that failed, or a
     * machine that died mid-comment, left the row 'pending' and the next tick
     * commented on the same live post again, and again. The claim takes the
     * row out of the pending set first; if recording the outcome then fails,
     * the row is visibly stuck rather than silently repeated.
     */
    const claimed = await db
      .from('social_queue')
      .update({ comment_status: 'commenting', comment_at: new Date().toISOString() })
      .eq('id', row.id)
      .eq('comment_status', 'pending')
      .select('id');
    if (claimed.error) {
      /*
       * SAID, not swallowed. A claim the database refuses — a policy on the
       * worker's role, a column a migration never created — fails the same
       * way for every row, every tick, for ever. Discarding it left the
       * terminal silent, the log silent, and every post reading "ממתין"
       * while nothing whatsoever was happening.
       */
      if (!state.commentNoticeShown) {
        state.commentNoticeShown = true;
        console.error('[worker] ✗ לא הצלחנו לסמן תגובה לכתיבה:', claimed.error.message);
        await logActivity('warn', 'comment_claim_failed', 'לא הצלחנו לסמן פרסום לכתיבת תגובה. ייתכן שצריך להריץ את social-latest.sql ב-Supabase.', {
          detail: claimed.error.message,
        });
      }
      return false;
    }
    /* Somebody else took it between the read and the write. Normal. */
    if (!claimed.data?.length) continue;

    let local: LocalMedia | null = null;
    /*
     * INSIDE THE TRY, because the row is already claimed by this point.
     *
     * Opening a page can fail — a profile that will not start, a browser that
     * died — and thrown from out here it escaped the chore entirely and left
     * the claim standing with no outcome written. The sweep above eventually
     * frees it, but only after fifteen minutes of the post reading "ממתין".
     * Inside, the catch records a real failure the owner can act on.
     */
    let page: Page | null = null;
    try {
      page = await session.newPage(headless, 'תגובה לפוסט');
      local = media.length ? await downloadMedia(media).catch(() => null) : null;
      /*
       * THE PICTURE HAS TO GET AS FAR AS THIS MACHINE FIRST.
       *
       * A download that failed used to leave `local` null, and null means "no
       * picture asked for" everywhere below — so the comment went out with the
       * words alone and the screen said "הגיב". Same class of silence as every
       * other bug in this feature: a failure that renamed itself into a
       * different, smaller request.
       */
      if (media.length && !local?.images.length) {
        await saveCommentOutcome(
          db,
          row.id,
          { ok: false, reason: 'לא הצלחנו להוריד את התמונה של התגובה למחשב, ולכן לא פרסמנו אותה בלי התמונה.', permalink: '', tried: [], step: 'no-photo' },
          row.permalink,
          null,
        );
        console.error('[worker] ✗ הורדת התמונה לתגובה נכשלה.');
        continue;
      }
      /* The permalink when there is one, the group otherwise — and for a post
         published before this version there never is one. */
      const where = row.permalink ?? groupUrlOf(row.target) ?? '';
      const outcome = where
        ? await commentOnPost(page, where, row.rendered_text, text, local?.images[0] ?? null, state.accountId ?? '')
        : { ok: false, reason: 'אין לנו כתובת לקבוצה הזאת.', permalink: '', tried: [], step: 'no-post' as const };
      /*
       * The address is written back whether it worked or not. Finding a group
       * post by its own text is the slow, fragile part of this — a search, a
       * scroll, and a guess about which article is ours — and once it has been
       * done the answer is permanent. A retry, and every later read of how the
       * post did, goes straight to the post.
       */
      /*
       * A PICTURE WHEN IT FAILS, because words have not been enough.
       *
       * Three rounds were spent on "לא מצאנו את הפוסט" while the owner was
       * looking straight at the post on his phone. The one thing neither of us
       * could see was the page as the WORKER'S browser had it — whether it was
       * the group, a login wall, or a feed that never loaded. The screenshot
       * ends that argument: it is the same private bucket the login challenge
       * already uses, opened through a short-lived signed link.
       */
      const shot = outcome.ok ? null : await captureScreenshot(page, row.id, 'comment');
      await saveCommentOutcome(db, row.id, outcome, row.permalink, shot);
      if (outcome.ok) console.log('[worker] 💬 נוספה תגובה לפרסום.');
      else console.log(`[worker] ℹ לא הצלחנו להוסיף תגובה: ${outcome.reason} (${outcome.tried.join(' → ') || 'לא ניסינו כתובת'})`);
    } catch (err) {
      const detail = err instanceof Error ? err.message.split('\n')[0] : String(err);
      const shot = page ? await captureScreenshot(page, row.id, 'comment') : null;
      await saveCommentOutcome(db, row.id, { ok: false, reason: `התוכנה נתקלה בתקלה: ${detail}`, permalink: '', tried: [], step: 'not-sent' }, row.permalink, shot);
      console.error('[worker] ✗ הוספת תגובה נכשלה:', detail);
    } finally {
      await page?.close().catch(() => undefined);
      /*
       * SAID OUT LOUD, because a comment can take most of a minute and the
       * dashboard calls a worker disconnected after ninety seconds of silence.
       * Nothing else in this chore speaks to social_workers at all, so a
       * round of slow comments showed the owner "מנותק" while the machine was
       * in the middle of doing exactly what they asked for.
       *
       * `!headless` is passed along rather than left to default: the third
       * argument is debug_mode, and omitting it wrote `false` after every
       * comment — the dashboard's "חלון גלוי" flickering off and back on for
       * an owner running the browser headed.
       */
      await heartbeat(state, 'online', !headless).catch(() => undefined);
    }
    /* One comment per pass. The candidate window above is for FINDING a row
       whose round is due, never for doing several in a breath. */
    worked = true;
    break;
  }
  return worked;
}

/**
 * Write down how it went — including, on a failure, why.
 *
 * `comment_note` arrived after `comment_status` did, so a database that has
 * not been updated yet would reject the whole write over the one column it is
 * missing, and the row would stay 'pending' forever: the queue would pick it
 * up again next tick, comment again, and fail to record that too. The status
 * is what keeps this moving, so it is never allowed to depend on the note.
 */
async function saveCommentOutcome(
  db: Awaited<ReturnType<typeof workerDb>>,
  id: string,
  outcome: CommentOutcome,
  known: string | null,
  shot: string | null,
): Promise<void> {
  /*
   * 'failed' AND 'unverified' ARE NOT THE SAME THING, and the difference is
   * whether pressing "נסה שוב" is safe.
   *
   * 'sent-unsure' means Enter was pressed and Facebook never confirmed. The
   * comment may be under the post right now. Calling that "failed" put it in
   * the bulk retry, and the bulk retry would have put a second comment under
   * a post that already had one — under the owner's own name, permanently.
   * The row says so instead, and waits for a person to look.
   */
  const base: Record<string, unknown> = {
    comment_status: outcome.ok ? 'done' : outcome.step === 'sent-unsure' ? 'unverified' : 'failed',
    comment_at: new Date().toISOString(),
  };
  if (outcome.permalink && outcome.permalink !== known) base.permalink = outcome.permalink;

  const withNote = await db
    .from('social_queue')
    /*
     * The reason, whether it worked or not. A comment CAN now succeed with
     * something worth saying — the picture went in and Facebook never showed
     * it back — and blanking the note on success would have thrown that away.
     * It is '' on a clean success, so nothing else changes.
     */
    .update({ ...base, comment_note: outcome.reason, comment_shot: shot ?? '' })
    .eq('id', id);
  if (!withNote.error) return;
  if (!/comment_note|comment_shot/.test(withNote.error.message)) {
    console.error('[worker] ✗ לא הצלחנו לרשום את תוצאת התגובה:', withNote.error.message);
    return;
  }
  const plain = await db.from('social_queue').update(base).eq('id', id);
  if (plain.error) console.error('[worker] ✗ לא הצלחנו לרשום את תוצאת התגובה:', plain.error.message);
}

/* ------------------------------------------------------------ self-update */

/**
 * Stand down so the launcher can start a newer version.
 *
 * ONLY WHEN THERE IS NOTHING TO PUBLISH. This is called from the idle branch
 * of the tick, after the queue has come back empty, so a restart can never
 * interrupt a post mid-upload — and `currentJob` is checked again anyway,
 * because the cost of being wrong is a post that exists on Facebook with no
 * record of it here.
 *
 * The exit is the whole mechanism. start-worker.cmd already pulls, installs
 * and starts; it simply never got the chance while this process was alive.
 * Nothing here writes to the repository, so a bad checkout cannot be made
 * worse by an update that goes wrong.
 */
async function restartIfUpdated(state: WorkerState): Promise<void> {
  /* Any lane holding a row, and any lane still running at all. The set is the
     fast answer; the lane list catches the window between a lane being started
     and its claim landing, which is milliseconds but is not zero. */
  if (state.currentJobs.size || state.lanes.some((l) => !l.done)) return;
  /*
   * AND THE QUEUE'S OWN ANSWER, not only this process's memory.
   *
   * desktop/main.ts already refuses to install an update while a row is
   * 'publishing' or 'awaiting_confirmation', and it asks the DATABASE. This
   * asks the same question for the same reason: ending the process mid-upload
   * leaves a post on Facebook with no record of it here, and that is too
   * expensive to let ride on in-memory state surviving correctly.
   */
  try {
    const db = await workerDb();
    const { count } = await db
      .from('social_queue')
      .select('id', { count: 'exact', head: true })
      .in('status', ['publishing', 'awaiting_confirmation']);
    if ((count ?? 0) > 0) return;
  } catch {
    /* Cannot tell — so do not restart. The update waits for the next tick. */
    return;
  }
  if (Date.now() - (state.lastUpdateCheckAt ?? 0) < UPDATE_CHECK_MS) return;
  state.lastUpdateCheckAt = Date.now();
  const check = await updateAvailable();
  if (check.problem) {
    /*
     * SAID ONCE, AND SAID ON THE DASHBOARD — because the owner is not at this
     * machine and the terminal is not where they look. A check that cannot run
     * used to be indistinguishable from a machine that is already up to date,
     * so a worker whose GitHub access had expired went on running old code for
     * as long as nobody happened to compare two version numbers by hand.
     */
    if (state.updateProblem !== check.problem) {
      state.updateProblem = check.problem;
      console.error(`[worker] ✗ ${check.problem}${check.detail ? ` (${check.detail})` : ''}`);
      await logActivity('warn', 'worker_update_blocked', check.problem, { detail: check.detail });
    }
    return;
  }
  state.updateProblem = '';
  if (!check.ready) return;

  console.log('[worker] ↻ ירדה גרסה חדשה — מפעיל את עצמי מחדש כדי להתקין אותה.');
  await logActivity('info', 'worker_self_update', 'ירדה גרסה חדשה של התוכנה במחשב. היא מתקינה אותה ומפעילה את עצמה מחדש — אין צורך לגעת במחשב.');
  /* Offline before exiting, so the dashboard shows the gap as a restart in
     progress rather than a machine that stopped answering. */
  pulse?.stop();
  await heartbeat(state, 'offline');
  await session.close().catch(() => undefined);
  process.exit(EXIT_UPDATE);
}

/* ------------------------------------------------ how a published post did */

/*
 * NOTHING READS VIEW COUNTS ANY MORE, and that is the owner's decision:
 * "לא צריך לבדוק צפיות .. גם ככה לא רואים את זה בפייסבוק".
 *
 * They are right on both counts. Facebook shows a group post's counters
 * barely or not at all, and collecting them was by far the most expensive
 * thing this worker did: a group post has no permalink, so ONE reading meant
 * opening its group and scrolling until our post was found among other
 * people's — about half a minute — repeated across every post of the last
 * month, every few hours, for ever. It was ~920 group page loads a day
 * against the owner's account, silently, and it is what they filmed their
 * monitor three times to report.
 *
 * The columns and every number already collected are left exactly as they
 * are. Nothing is deleted; the campaign page simply stops promising more.
 * If this is ever wanted back, it is one commit away in the history rather
 * than a dead function here pretending to be a feature.
 */

/* --------------------------------------------------------- claiming a command */

/**
 * Take a command, emptying its one-time payload in the same statement.
 *
 * THE FALLBACK IS THE POINT, and it exists because of a real failure on the
 * owner's machine: a command sat at "pending" forever with nothing written
 * anywhere to say why. The claim writes `payload: {}` — correct, and the whole
 * reason a password never becomes a stored secret — but on a database where
 * social-latest.sql has not been run that column does not exist, so the
 * update fails, the row is never claimed, and supabase-js returns the error
 * rather than throwing it. Discarding that result was a decision not to know,
 * and it turned one un-run migration into a worker that silently ignored every
 * instruction the dashboard sent it.
 *
 * So: try the safe form, and if the column is missing, say so where the owner
 * reads and claim the command anyway. A missing column must not stop the
 * product working; it must only stop it being tidy.
 */
/**
 * ─── WHERE A JOIN RUN IS, WRITTEN DOWN AS IT MOVES ───────────────────────
 *
 * "אני תמיד רוצה שיהיה איזה שהוא אינדיקטור שאני ידע את ההתקדמות שלו ולא
 *  שהוא נתקע." The discovery screen used to press "הצטרף ל-N" and then show
 * one spinner for up to half an hour while this machine opened group after
 * group, pausing a minute or two between each on purpose. Nothing on that
 * screen could tell a run that was pacing itself from a run that had died.
 *
 * THREE PROPERTIES, AND EACH ONE IS A BUG THIS WOULD OTHERWISE HAVE.
 *
 * It must not be able to END A RUN. `await hooks.onEach(result)` in
 * worker/facebook/join.ts is bare, and the only try/catch above it is the
 * command-level one — which would finish the whole command as `failed`
 * because a progress write failed. So every entry point here is synchronous,
 * returns void, and does its work in a detached promise that catches
 * everything.
 *
 * It must not FLOOD. The writes are single-flight and coalescing: while one
 * is in the air the newest state replaces the pending one, so a fifteen-group
 * run is a few dozen updates to ONE row rather than one per event.
 *
 * And on a database that never ran the migration it must SAY SO ONCE AND
 * STOP — the same bargain claimCommand strikes below, for the same reason:
 * a missing column must not stop the product working, only stop it being
 * tidy. The screen keeps showing the outcomes either way; it just loses the
 * four steps.
 */
function makeProgressReporter(commandId: string, total: number) {
  const startedAt = new Date().toISOString();
  let blob: Record<string, unknown> = {
    v: 1,
    total,
    done: 0,
    joined: 0,
    pending: 0,
    index: 0,
    url: '',
    stage: null,
    clicked: false,
    outcome: '',
    gapUntil: null,
    at: startedAt,
    startedAt,
  };
  let inFlight = false;
  let dirty = false;
  let off = false;
  let gapArmed = false;

  const flush = (): void => {
    if (off || inFlight || !dirty) return;
    inFlight = true;
    dirty = false;
    const snapshot = { ...blob };
    void (async () => {
      try {
        const db = await workerDb();
        const { error } = await db.from('social_worker_commands').update({ progress: snapshot }).eq('id', commandId);
        if (error && /progress/i.test(error.message)) {
          off = true;
          console.error('[worker] ✗ אין עמודת progress — שלבי ההצטרפות לא יוצגו. הריצו את social-latest.sql ב-Supabase.');
          await logActivity(
            'warn',
            'commands_progress_missing',
            'צריך להריץ את social-latest.sql ב-Supabase. בלעדיו מסך גילוי הקבוצות מראה את תוצאות ההצטרפות אבל לא את השלבים בזמן אמת. ההצטרפות עצמה עובדת כרגיל.',
            { detail: error.message },
          );
        } else if (error) {
          console.error('[worker] דיווח התקדמות נכשל:', error.message);
        }
      } catch (err) {
        console.error('[worker] דיווח התקדמות נכשל:', err instanceof Error ? err.message : err);
      } finally {
        inFlight = false;
        flush();
      }
    })();
  };

  const set = (patch: Record<string, unknown>): void => {
    blob = { ...blob, ...patch, at: new Date().toISOString() };
    dirty = true;
    flush();
  };

  return {
    /** Picked up. The browser is opening and no group is on screen yet. */
    run: (): void => set({ stage: null }),
    stage: (index: number, url: string, stage: JoinStage): void => {
      gapArmed = false;
      /* `clicked` latches on 'sent' and resets on the next group's
         'locating', because it is the one thing the outcome cannot tell the
         screen: `pending` is returned both before a click and after one. */
      set({ index, url, stage, clicked: stage === 'sent' || stage === 'waiting', outcome: '', gapUntil: null });
    },
    finished: (r: JoinResult): void =>
      set({
        stage: 'done',
        url: r.url,
        outcome: r.outcome,
        done: (blob.done as number) + 1,
        joined: (blob.joined as number) + (r.outcome === 'joined' ? 1 : 0),
        pending: (blob.pending as number) + (r.outcome === 'pending' ? 1 : 0),
        gapUntil: null,
      }),
    /** Once per gap, from the real remaining time join.ts hands onWait. */
    gap: (msLeft: number): void => {
      if (gapArmed) return;
      gapArmed = true;
      set({ gapUntil: new Date(Date.now() + msLeft).toISOString() });
    },
    /** The run is over: nothing may still read as live on a finished row. */
    done: (): void => set({ stage: null, url: '', gapUntil: null }),
  };
}

async function claimCommand(id: string, workerId: string, patch: Record<string, unknown>): Promise<boolean> {
  const db = await workerDb();
  const attempt = async (withPayload: boolean) =>
    db
      .from('social_worker_commands')
      .update({ ...patch, worker_id: workerId, ...(withPayload ? { payload: {} } : {}) })
      .eq('id', id)
      .eq('status', 'pending')
      .select('id');

  const { data, error } = await attempt(true);
  if (!error) return Boolean(data?.length);

  if (!/payload/i.test(error.message)) {
    console.error('[worker] ✗ נטילת הפקודה נכשלה:', error.message);
    return false;
  }
  console.error('[worker] ✗ אין עמודת payload — הפקודות לא ינוקו. הריצו את social-latest.sql ב-Supabase.');
  await logActivity(
    'warn',
    'commands_payload_missing',
    'צריך להריץ את social-latest.sql ב-Supabase. בלעדיו פרטי ההתחברות שנשלחים מהמסך לא נמחקים אוטומטית.',
    { detail: error.message },
  );
  const retry = await attempt(false);
  if (retry.error) {
    console.error('[worker] ✗ נטילת הפקודה נכשלה:', retry.error.message);
    return false;
  }
  return Boolean(retry.data?.length);
}

/* ------------------------------------------- Facebook's questions, on screen */

/** How long a person gets to read the challenge and answer it. */
const CHALLENGE_WAIT_MS = 6 * 60_000;

/**
 * Show what Facebook is asking, and wait for the answer from the app.
 *
 * This is the piece that makes a login finishable by somebody who is nowhere
 * near the machine — which is the whole point of selling this: their browser
 * runs on a server they will never see, and "go to the computer and type the
 * code" is not an instruction anybody can follow.
 *
 * The picture goes to the PRIVATE social-debug bucket, because it is a
 * photograph of somebody's Facebook mid-login; the app reads it through a
 * short-lived signed URL. Nothing about the page is interpreted here — it is
 * photographed as-is, so a challenge in any language, of any kind, reaches the
 * person who can actually answer it.
 *
 * Returns the answer, or null if nobody replied in time. Null is a real
 * outcome: the login loop simply goes on waiting for a session until its own
 * deadline, exactly as it did before this existed.
 */
async function askOnScreen(state: WorkerState, shot: Buffer): Promise<string | null> {
  const db = await workerDb();
  const objectPath = `login/${state.id}-${Date.now()}.png`;
  const { error: upErr } = await db.storage.from('social-debug').upload(objectPath, shot, { contentType: 'image/png', upsert: true });
  if (upErr) console.error('[worker] ✗ העלאת צילום האימות נכשלה:', upErr.message);
  const { error } = await db
    .from('social_workers')
    .update({ login_stage: 'challenge', login_shot: upErr ? '' : objectPath, login_asked_at: new Date().toISOString() })
    .eq('id', state.id);
  if (error) {
    console.error('[worker] ✗ פרסום שאלת האימות נכשל:', error.message);
    await logActivity('warn', 'login_challenge_failed', 'פייסבוק ביקשה אימות אבל לא הצלחנו להציג אותו במסך. סביר שצריך להריץ את social-latest.sql ב-Supabase.', { detail: error.message });
    return null;
  }
  console.log('[worker] ℹ פייסבוק מבקשת אימות — השאלה הועברה למסך, ממתין לתשובה.');
  /* NOT "to complete the login" any more: since 25.11.2026 this is also
     raised by the periodic connection check, which is what makes a browser
     in a container answerable. The sentence says what is true either way. */
  await logActivity('warn', 'login_challenge', 'פייסבוק מבקשת אימות. פתחו את מסך החשבון — הצילום שם — והזינו את מה שהיא מבקשת.');

  /*
   * Polled from inside the login rather than through the command loop, because
   * the login command is still holding that loop. Same one-time envelope as
   * the password: read, then emptied in the statement that claims it.
   */
  const deadline = Date.now() + CHALLENGE_WAIT_MS;
  while (Date.now() < deadline) {
    const { data } = await db
      .from('social_worker_commands')
      .select('id, payload')
      .eq('status', 'pending')
      .eq('command', 'verify')
      .or(`worker_id.eq.${state.id},worker_id.is.null`)
      .order('created_at')
      .limit(1);
    const row = (data ?? [])[0] as { id: string; payload?: { code?: string } } | undefined;
    if (row) {
      const code = row.payload?.code ?? '';
      const claimed = await claimCommand(row.id, state.id, {
        status: 'done',
        result: 'התשובה הועברה לפייסבוק.',
        finished_at: new Date().toISOString(),
      });
      if (claimed && code) {
        console.log('[worker] ✓ התקבלה תשובת אימות מהמסך.');
        /*
         * TAKEN OFF THE SCREEN BY THE FUNCTION THAT PUT IT THERE.
         *
         * clearChallenge used to be called only on the way out of the login
         * command (one caller). Now that the periodic check raises this too,
         * a question answered mid-cycle would otherwise sit on the account
         * screen for ever, asking for a code nobody is waiting for — which
         * the account screen's own comment calls worse than no picture. The
         * login path still clears on its own exits; this is idempotent.
         */
        await clearChallenge(state);
        return code;
      }
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  console.log('[worker] ℹ לא התקבלה תשובת אימות בזמן.');
  /* A question that expired is resolved too — see above. */
  await clearChallenge(state);
  return null;
}

/**
 * Take the question off the screen.
 *
 * A challenge that has been resolved — answered, abandoned or timed out — must
 * not still be sitting on the account screen asking for a code, or the next
 * person to look at it answers a question nobody is listening to. Called on
 * every exit from a login, whatever its outcome.
 */
async function clearChallenge(state: WorkerState): Promise<void> {
  const db = await workerDb();
  await db.from('social_workers').update({ login_stage: '', login_shot: '', login_asked_at: null }).eq('id', state.id);
}

/* ------------------------------------------------------------ helpers */

/**
 * THE BROWSER SETTINGS, WITH THE THREE SWITCHES THAT NO LONGER EXIST FORCED.
 *
 * "כל מה שקשור לבטיחות הרצה גם תמחק והחלון דפדפן שיהיה תמיד סגור כברירת
 *  מחדל לא צריך שזה יפתח לי חלונות במחשב וגם לא ללקוחות"
 *
 * Deleting the three toggles from the settings screen is not the same as
 * turning them off. Their values live in a saved row, and every machine that
 * has ever run this product has `debugMode: true` in it — that is what opens
 * a Chromium window for every round. A customer whose row also says
 * requireConfirmation would sit waiting for an approval with no switch left
 * to give it.
 *
 * So the reads are normalised here, in the one place both of them pass
 * through, rather than migrated: no SQL to run, no row to miss, and a
 * customer who never updates their dashboard is covered the moment their
 * worker does.
 *
 * SOCIAL_BROWSER_HEADED=1 still opens a visible window. It is an environment
 * variable on a developer's machine, not something a customer can reach.
 *
 * Signing in is NOT affected and must not be: interactiveLogin opens its own
 * visible window regardless (session.ts, newPage(false, 'התחברות ידנית')),
 * so "התחבר לפייסבוק" still shows the person the page they type into.
 */
async function browserSettings(): Promise<BrowserSettings> {
  const stored = await getSetting<BrowserSettings>('browser', DEFAULT_BROWSER);
  return { ...stored, debugMode: env.forceHeaded, testMode: false, requireConfirmation: false };
}

/**
 * ─── שני workers על חשבון פייסבוק אחד ────────────────────────────────────
 *
 * "אני רוצה להוריד את התלות במחשב, שתוכנה והדפדפן ירוצו על ענן גם אצלי
 *  וגם אצל הלקוחות" — 26.11.2026.
 *
 * THE ONE THING THAT BREAKS EVERY MIGRATION, AND IT BREAKS IT WEEKS LATER.
 *
 * A worker registers on (tenant_id, name), so `worker@cloud` and
 * `worker@DESKTOP-4F2A` are two rows and BOTH may be online at once — with
 * the same fb_user_id, because the cloud profile was COPIED from the PC and
 * not moved. desktop/main.ts defaults openAtLogin to true, so the machine
 * that was "turned off" rejoins by itself at the next Windows update.
 *
 * The queue is claimed atomically, so this is not duplicate posts. It is one
 * Facebook account live from a home connection in Israel and a datacenter at
 * the same minute — which is not a risk signal, it is THE risk signal, the
 * literal definition of a stolen session. And nobody would notice: both
 * workers show green.
 *
 * At one customer that is a footgun. At ten it is systematic: every customer
 * who migrates leaves one behind.
 *
 * WHICH ONE STANDS DOWN. The newcomer. The scenario that actually happens is
 * a cloud worker running steadily for weeks and a PC waking up into it, so
 * the PC must yield. The reverse — deploying the cloud worker while the PC
 * is still on — then refuses to start and says why, which is the correct
 * answer to doing the migration in the wrong order, not a bug.
 *
 * IT ADDS NO GATE. It sets state.attention, and the gate that already exists
 * for that does the rest. Nothing in the publishing path changes.
 */
const TWIN_CHECK_EVERY_MS = 60_000;
let twinCheckedAt = 0;

async function twinWorkerHold(state: WorkerState): Promise<string> {
  /* Only once we know WHOSE account this is: an empty fb_user_id would match
     every worker that has not logged in yet, which is not a twin. */
  const mine = state.accountId;
  if (!mine) return '';
  const now = Date.now();
  if (now - twinCheckedAt < TWIN_CHECK_EVERY_MS) return state.twinHold ?? '';
  twinCheckedAt = now;

  const db = await workerDb();
  const { data, error } = await db
    .from('social_workers')
    .select('id, name, host, last_seen_at, created_at')
    .eq('fb_user_id', mine)
    .neq('id', state.id)
    .gt('last_seen_at', new Date(now - 2 * 60_000).toISOString());
  /* A read that failed says nothing, and silence here must not stop a queue:
     the hazard is rare and the cure cannot be worse than it. */
  if (error) return state.twinHold = '';

  const twins = (data ?? []) as { name: string; host: string; created_at: string }[];
  if (!twins.length) return state.twinHold = '';
  /* The older registration keeps the account; the newcomer yields. */
  const ours = Date.parse(state.registeredAt ?? '') || now;
  const elder = twins.find((t) => (Date.parse(t.created_at) || 0) < ours);
  if (!elder) return state.twinHold = '';
  return state.twinHold =
    `אותו חשבון פייסבוק פעיל גם ב-worker אחר ("${elder.name}"${elder.host ? ` על ${elder.host}` : ''}). ` +
    'שני מחשבים על חשבון אחד נראים לפייסבוק כהשתלטות — כבו אחד מהם. ' +
    'אם העברתם לענן: בטלו את "הפעל עם Windows" במחשב הישן.';
}

async function heartbeat(state: WorkerState, status: 'online' | 'needs_attention' | 'offline', debugMode = false, browserOverride?: WorkerState['browserState']): Promise<void> {
  /* Recorded BEFORE the write, so a transition the database refused is still
     the status the pulse repeats — the alternative is a pulse that keeps
     re-asserting a stale 'online' every five seconds precisely while the
     machine is failing to report that it needs help. */
  state.pulseStatus = status;
  state.pulseDebug = debugMode;
  const db = await workerDb();
  await db
    .from('social_workers')
    .update({
      status,
      browser_state: browserOverride ?? state.browserState,
      /*
       * THE BLOCK IF THERE IS ONE, OTHERWISE THE NEWS — and `status` is
       * untouched either way, so a notice can never present itself as a
       * fault. The dashboard reads the two apart exactly that way:
       * BrowserStatusCard's `needsHuman` is (status === 'needs_attention' ||
       * browser_state === 'needs_auth'), so a worker that is online and
       * connected with a sentence here renders it as news, under its own
       * heading, instead of under "Facebook דורש פעולה ידנית" — which would
       * be a lie about a queue that is merely narrower than he thinks.
       *
       * No migration: this is the column that has carried the worker's one
       * sentence to the dashboard since the beginning.
       */
      attention_message: state.attention || state.notice,
      current_job_id: [...state.currentJobs][0] ?? null,
      debug_mode: debugMode,
      last_seen_at: new Date().toISOString(),
      version: VERSION,
    })
    .eq('id', state.id);
}

/**
 * A settings row, or the factory defaults — AND IT SAYS WHICH.
 *
 * The defaults are not neutral. DEFAULT_BROWSER (src/lib/social/types.ts) is
 * the first-run posture, and every value in it is deliberately hostile to
 * publishing: `testMode: true` and `requireConfirmation: true`, which stop the
 * worker before EVERY "פרסום" click and wait up to fifteen minutes for a
 * person to approve it on screen; `maxPerCampaignPerDay: 8`;
 * `groupMinGapMinutes: 20`. That is exactly right for somebody's first round
 * and exactly wrong for a queue of two hundred.
 *
 * A MISSING ROW IS THEREFORE A STOPPED QUEUE, AND IT LOOKED LIKE NOTHING.
 * This returned the fallback and said not a word, so "the settings row for
 * 'browser' is absent" and "the system is broken" were the same screen: a
 * worker that is online, a Facebook light that is green, rows that are due,
 * and nothing coming out. The row can be absent for ordinary reasons — a
 * tenant that never opened the settings screen, a key the dashboard has not
 * written yet — and after v17 widened social_settings' primary key from
 * (key) to (tenant_id, key) there is a second shape in the wild for a read
 * that filters on `key` alone.
 *
 * Once per key per process. It is a fact about this machine's configuration,
 * not an event, so repeating it on every tick would bury the feed it is
 * trying to reach — and the ticks are five seconds apart.
 */
const defaultedSettings = new Set<string>();

/*
 * ─── ONE READ PER KEY PER TICK ────────────────────────────────────────────
 *
 *   "עוד פעם התוכנה תקועה ולא עולה"                           — 19-20.12.2026
 *
 * The database collapsed twice in a day, and the slow-query log named the
 * culprit without ambiguity: every entry in it was SUPABASE'S OWN monitoring
 * — `select sum(calls) from pg_stat_statements` — taking 10 to 17 SECONDS for
 * a plan costed at 13.81. Not one application query appeared. A trivial
 * aggregate taking seventeen seconds is a machine starved of CPU, and what
 * starves it is volume: 13,000-16,500 requests an hour, round the clock.
 *
 * Measured over two hours, the worker is the bulk of it, and `maintenance`
 * alone was read 1,769 times against 589 for every other key — because
 * `getSetting` opened a fresh round trip on every call and four separate
 * chores each ask for `maintenance` inside the SAME tick (the nightly sweep's
 * stamp, the catalog sync's, the city pass's, and the sync's again).
 *
 * So the reads inside one tick are answered once. This changes no decision,
 * no cadence, no limit and no delay: within a tick the four reads were
 * milliseconds apart and returned the same row anyway — the only thing that
 * is gone is asking four times for one answer.
 *
 * TWO THINGS MAKE IT SAFE, and neither is optional:
 *   · `saveWorkerSetting` drops the key, so a read after a write in the same
 *     tick sees the write and not the value from before it;
 *   · `getSettingFresh` exists for the three callers that deliberately want
 *     the row as it is RIGHT NOW — the freeze-race check at the top of the
 *     tick, and the two read-modify-writes (coverage `done`, control
 *     `rateLimitedUntil`). A cached read in any of those would lose a write.
 *
 * Outside a tick the map is null and every read goes to the database, which
 * is what startup and the command handlers want.
 */
let settingsThisTick: Map<string, unknown> | null = null;

async function getSetting<T>(key: string, fallback: T): Promise<T> {
  if (settingsThisTick?.has(key)) return settingsThisTick.get(key) as T;
  const value = await readSetting(key, fallback);
  settingsThisTick?.set(key, value);
  return value;
}

/** The row as it is now, past the per-tick cache. See the note above. */
async function getSettingFresh<T>(key: string, fallback: T): Promise<T> {
  const value = await readSetting(key, fallback);
  settingsThisTick?.set(key, value);
  return value;
}

async function readSetting<T>(key: string, fallback: T): Promise<T> {
  const db = await workerDb();
  const row = unwrap<{ value: Record<string, unknown> } | null>(await db.from('social_settings').select('value').eq('key', key).maybeSingle());
  if (row) return { ...fallback, ...row.value } as T;
  if (!defaultedSettings.has(key)) {
    defaultedSettings.add(key);
    /*
     * THE WARNING OUTLIVED THE HAZARD IT NAMED, SO ITS WORDS CHANGED WITH IT.
     *
     * It used to say that "browser" defaults mean test mode and a manual
     * approval before every post — which was true, and was the whole reason
     * this event exists: a tenant that had never saved its settings looked
     * exactly like a broken system, because the defaults STOPPED the queue.
     *
     * Those two are forced off now (see browserSettings, and the owner's
     * "כל מה שקשור לבטיחות הרצה גם תמחק"), so an absent row no longer stops
     * anything. Repeating the old sentence would send somebody hunting for a
     * switch that is not there. What remains worth saying is the fact itself:
     * the numbers in use are a new install's, not theirs.
     */
    const says = `אין שורת הגדרות "${key}" במסד הנתונים, ולכן התוכנה עובדת לפי ברירות המחדל של התקנה חדשה — כולל הקצב והמכסות היומיות. הפרסום כן יצא, אבל לפי מספרים שלא אתם קבעתם. פתחו את מסך ההגדרות ושמרו אותן פעם אחת.`;
    console.warn(`[worker] ⚠ ${says}`);
    await logActivity('warn', 'settings_defaulted', says, { key });
  }
  return fallback;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

main().catch((err) => {
  console.error('[worker] נכשל:', err instanceof Error ? err.message : err);
  process.exit(1);
});
