import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { adapterFor } from '../channels/registry';
import { renderPostText } from '../compose';
import { evaluateQueueItem } from '../rules';
import { stampText } from '../time';
import {
  DEFAULT_BROWSER,
  DEFAULT_LIMITS,
  type BrowserSettings,
  type ControlSettings,
  type LimitsSettings,
  type MediaItem,
  type Post,
  type QueueItem,
  type SocialTarget,
  type Variant,
  WORKER_OFFLINE_AFTER_SECONDS,
} from '../types';
import { getSetting, serviceDb, setSetting } from './db';
import { GraphError } from './graph';
import { logActivity } from './log';
import { planQueue } from './planner';
import { friendlyMessage } from '@/lib/social/errors';

/**
 * The server-side publishing worker (Pages through the Graph API). Called by
 * /api/social/cron (scheduled) and /api/social/run ("publish now"). One run:
 *
 *   1. bails out if the owner paused everything or Meta asked us to cool down;
 *   2. materialises upcoming schedules into queue rows;
 *   3. claims due rows whose channel is API-publishable (atomic status flip),
 *      applies the shared anti-spam rules, then hands each to its adapter;
 *   4. records the outcome and writes the activity log.
 *
 * Facebook Group rows are deliberately NOT touched here — the local browser
 * worker (worker/social-worker.ts) claims those.
 *
 * MAX_PER_RUN keeps a single invocation short (serverless time limits) and
 * naturally spreads bursts across cron ticks.
 */
const MAX_PER_RUN = 5;
const MAX_ATTEMPTS = 4;
const STUCK_MINUTES = 15;
/** Channels this (server) worker publishes. Everything else belongs to another worker. */
const SERVER_CHANNELS = ['facebook_page', 'facebook_group_manual'];

export interface WorkerReport {
  ran: boolean;
  reason?: string;
  /**
   * WOULD PRESSING "המשך" CHANGE THIS? — and the answer is no for three of the
   * four reasons this route can decline.
   *
   * The launch screen used to append "לחצו \"המשך\" בראש הדף כדי לשחרר את
   * התור" to EVERY reason, because `ran: false` was the only thing it had to
   * go on. It is right for exactly one of them, `control.paused`. For the
   * other three it sends the owner to press a button that does nothing:
   *
   *   multi-tenant   — this route cannot tell whose account it is acting for.
   *                    Nothing on any screen changes that, and groups were
   *                    never affected: SERVER_CHANNELS is page + manual only.
   *   run lock       — a previous run is still in flight. Waiting is the
   *                    remedy; pressing anything is not.
   *   rate limited   — Meta decides when, not the owner.
   *
   * He launched 218 groups, read "הפרסום עצמו מושהה", and had no way to tell
   * that his round was fine and already saved. So the route says which kind of
   * "no" this is instead of leaving the screen to guess.
   */
  resumable?: boolean;
  /**
   * DOES THIS "NO" HOLD THE GROUPS? — 18.12.2026.
   *
   *   "כל פעם שאני מפרסם פוסט זה שולח לי את ההתראה הירוקה למרות שהפוסט
   *    יוצא."
   *
   * `resumable` answers "would a button help", which is the right question
   * for the remedy and the wrong one for the HEADLINE. Two of the four
   * declines do not touch the groups at all — this route never publishes to
   * them (SERVER_CHANNELS is page + manual), and the engine on the owner's PC
   * plans and publishes every sixty seconds whatever this one decided. The
   * launch screen could not tell those apart from the two that DO hold the
   * queue, so it printed the same anxious sentence for all four, with the
   * route's internal reason inside it, over a round that was already on its
   * way out.
   *
   * So the route says which kind it is, and the screen stops guessing:
   *
   *   multi-tenant / run lock  — holdsGroups is absent. The round is saved
   *                              and the PC is already publishing it.
   *   paused / rate limited    — holdsGroups true. Nothing goes out until the
   *                              owner resumes or Meta lifts it, and saying
   *                              otherwise would be the fabricated success
   *                              this product does not ship.
   */
  holdsGroups?: boolean;
  planned: number;
  processed: number;
  published: number;
  manual: number;
  skipped: number;
  failed: number;
  deferred: number;
}

/**
 * How long a run is assumed to still be in flight. Shorter than the route's
 * maxDuration so a crashed run cannot wedge the queue.
 */
const RUN_LOCK_SECONDS = 70;

/*
 * THIS ROUTE STILL SPEAKS FOR ONE BUSINESS, AND IT HAS TO SAY SO.
 *
 * Everything below runs on the service-role key, which bypasses row-level
 * security by design — it is how the server reaches social_secrets, a table
 * with no policies at all. That was correct while "every row" and "the owner's
 * rows" were the same set. Once a second business exists it stops being
 * correct in ways that are silent and expensive:
 *
 *   * getSetting('limits') sees two rows and throws, or worse, returns one at
 *     random and applies another business's anti-spam gap to this one;
 *   * the offline-worker sweep below reads EVERY social_workers row, so one
 *     customer's PC going quiet would move ANOTHER customer's queue rows to
 *     "דורשים אתכם";
 *   * setSetting writes the run lock into a business chosen by accident.
 *
 * None of that shows up on a screen. The real fix is for /api/social/run to
 * learn whose request it is serving and filter every query by it — seventeen
 * of them — and that is a step of its own, not something to bolt on here.
 *
 * Until then this refuses, loudly, rather than doing quiet damage. It costs
 * nothing today: there is one business, and group publishing does not come
 * through here at all — it comes from the worker on the PC, which signs in as
 * a person and is scoped by the ordinary policies.
 *
 * A database that has never heard of businesses (no social_tenants table) is
 * the old single-owner world and is allowed through unchanged.
 */
async function moreThanOneBusiness(db: SupabaseClient): Promise<boolean> {
  const { data, error } = await db.from('social_tenants').select('id').limit(2);
  if (error) return false;
  return (data?.length ?? 0) > 1;
}

export async function runWorker(trigger: 'cron' | 'manual'): Promise<WorkerReport> {
  const db = serviceDb();
  const report: WorkerReport = { ran: false, planned: 0, processed: 0, published: 0, manual: 0, skipped: 0, failed: 0, deferred: 0 };

  /*
   * RECOVERY RUNS FIRST — ABOVE THE REFUSAL, AND THAT IS THE WHOLE POINT.
   *
   * It used to sit inside runWorkerLocked(), where it had already been moved
   * above the pause and rate-limit checks for a good reason: "recovering a
   * wedged row is bookkeeping, not publishing", and while publishing is paused
   * — the state an owner chooses precisely BECAUSE something looks wrong —
   * nothing was ever recovered.
   *
   * Then the multi-business refusal was added ABOVE all of it, for an
   * unrelated reason, and switched the sweep off completely. There are two
   * businesses in social_tenants now, so it has not run since the customer was
   * added. That is the most expensive quiet failure in the product:
   * social_queue_one_open_per_target_idx allows ONE OPEN ROW PER GROUP, and a
   * row left in 'publishing' is open — so the group is excluded from every
   * round the planner builds afterwards, the campaign card reads רץ below 100%
   * for ever because the row never finishes, and because the lock is per group
   * and account-wide, one wedged row shortens the next round of a DIFFERENT
   * campaign. "פוסטים לא מתפרסמים בשעות שהגדרתי" and "קמפיינים מתבלבלים עם
   * תורים של קמפיינים אחרים", from one cause.
   *
   * It is safe above the refusal for the same reason it is safe above the
   * pause: it publishes nothing and it reads nothing it must attribute to a
   * business. It writes status, step and error onto rows that are ALREADY
   * stranded, and a stranded row needs freeing whoever it belongs to. The
   * refusal exists because the publishing path below it cannot tell whose
   * request it is serving; recovery does not need to know.
   */
  await sweepStuck(db);

  if (await moreThanOneBusiness(db)) {
    report.reason = 'יש יותר מעסק אחד במערכת, והמסלול הזה עדיין לא יודע בשם מי הוא פועל — לכן הוא לא רץ. הפרסום לקבוצות ממשיך כרגיל מהמחשב.';
    return report;
  }

  /*
   * A soft lock against overlapping runs — a double-tap on "publish now", a
   * retried request, a cron tick landing on top of a manual one. It is not a
   * distributed lock (two requests could still read it in the same instant),
   * and it is not what makes publishing safe: the atomic claim below
   * (UPDATE … WHERE status = 'scheduled') is the guarantee that one queue row
   * is published exactly once. This just stops the pointless work.
   */
  const lock = await getSetting<{ startedAt: string | null }>('run_lock', { startedAt: null });
  if (lock.startedAt && Date.now() - new Date(lock.startedAt).getTime() < RUN_LOCK_SECONDS * 1000) {
    report.reason = 'ריצה קודמת עדיין פועלת';
    return report;
  }
  await setSetting('run_lock', { startedAt: new Date().toISOString() });

  try {
    return await runWorkerLocked(db, trigger, report);
  } finally {
    await setSetting('run_lock', { startedAt: null });
  }
}

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
async function runWorkerLocked(db: any, trigger: 'cron' | 'manual', report: WorkerReport): Promise<WorkerReport> {
  const control = await getSetting<ControlSettings>('control', { paused: false, rateLimitedUntil: null });

  /*
   * Planning first, and whatever the controls say. Materialising a schedule
   * into queue rows publishes nothing — it only writes down what is going to
   * go out — so a paused or rate-limited queue should still fill up. Doing it
   * the other way round meant that launching a campaign while publishing was
   * paused left the dashboard on "מתוזמנים 0 / אין סבב פעיל": the schedule
   * existed, but nothing had turned it into anything the owner could see, and
   * pressing "המשך" had nothing to resume.
   */
  report.planned = await planQueue();

  if (control.paused) {
    report.reason = 'התורים מושהים';
    /* THE ONE REASON A BUTTON FIXES. */
    report.resumable = true;
    /* And it really does stop the groups: control.paused is one settings row
       for the whole account, read by the PC engine on every tick too. */
    report.holdsGroups = true;
    return report;
  }
  if (control.rateLimitedUntil && new Date(control.rateLimitedUntil) > new Date()) {
    report.reason = `המתנה להסרת הגבלת קצב של Meta (עד ${control.rateLimitedUntil})`;
    /* Same row, same reach — the freeze is account-wide and the PC honours
       it. Nothing is going out, and the screen must not imply it is. */
    report.holdsGroups = true;
    return report;
  }
  if (control.rateLimitedUntil) await setSetting('control', { ...control, rateLimitedUntil: null });

  report.ran = true;

  const limits = await getSetting<LimitsSettings>('limits', DEFAULT_LIMITS);
  const browser = await getSetting<BrowserSettings>('browser', DEFAULT_BROWSER);
  const { data: due, error } = await db
    .from('social_queue')
    .select('*, target:social_targets!inner(channel)')
    .eq('status', 'scheduled')
    .in('target.channel', SERVER_CHANNELS)
    .lte('scheduled_at', new Date().toISOString())
    .order('scheduled_at')
    .limit(MAX_PER_RUN);
  if (error) throw new Error(error.message);

  for (const raw of (due ?? []) as (QueueItem & { target: unknown })[]) {
    const { target: _joined, ...item } = raw;
    // Atomic claim — two overlapping runs can never publish the same row.
    const { data: claimed } = await db
      .from('social_queue')
      .update({ status: 'publishing', claimed_at: new Date().toISOString(), attempts: item.attempts + 1, step: 'publishing', step_at: new Date().toISOString() })
      .eq('id', item.id)
      .eq('status', 'scheduled')
      .select('id');
    if (!claimed || !claimed.length) continue;
    report.processed += 1;

    try {
      const outcome = await processItem({ ...item, attempts: item.attempts + 1 }, limits, browser);
      report[outcome] += 1;
    } catch (err) {
      report.failed += 1;
      const message = friendlyMessage(err, 'שגיאה לא ידועה');
      await db.from('social_queue').update({ status: 'failed', step: 'failed', error: message }).eq('id', item.id);
      await logActivity('error', 'publish_failed', message, { queueId: item.id });
    }

    // If Meta asked for a cooldown mid-run, stop here; the rest stays scheduled.
    const latest = await getSetting<ControlSettings>('control', { paused: false, rateLimitedUntil: null });
    if (latest.paused || (latest.rateLimitedUntil && new Date(latest.rateLimitedUntil) > new Date())) break;
  }

  if (report.processed) {
    await logActivity('info', 'worker_run', `ריצה (${trigger === 'cron' ? 'מתוזמנת' : 'ידנית'}): ${report.published} פורסמו, ${report.manual} ידניים, ${report.skipped} דולגו, ${report.failed} נכשלו`, { ...report });
  }
  return report;
}

/**
 * Rows nobody is coming back for.
 *
 * Two separate cases, and they are recovered differently:
 *
 *   • worker_id null — this (server) worker crashed mid-publish. Failed, so it
 *     can be retried by hand. Unchanged behaviour.
 *
 *   • worker_id set, and that worker has not heartbeat in a long time — a PC
 *     worker that was renamed, moved to another machine, or simply never came
 *     back. Nothing used to touch these AT ALL: the local worker's own recovery
 *     sweep filters on `worker_id = its own id` (worker/social-worker.ts) and
 *     the id comes from an upsert on the machine's hostname, so renaming the PC
 *     or setting SOCIAL_WORKER_NAME orphaned every row the old id was holding.
 *     They stayed 'publishing' or 'awaiting_confirmation' for ever: counted in
 *     the dashboard's in-flight tile, enough to keep resolveState() returning
 *     'running', so a run card pulsed "רץ" on a campaign where nothing had
 *     happened for days.
 *
 * The orphans become needs_attention rather than failed or scheduled, which is
 * the only safe direction: the browser may well have clicked Post before the
 * machine went away, so a person looks in the group and decides. Nothing
 * re-claims them in the meantime — both claims filter on status = 'scheduled'.
 *
 * ORPHAN_MINUTES is deliberately far longer than STUCK_MINUTES: a group
 * publication can legitimately hold a page for a 15-minute video upload, and
 * the confirmation gate waits 15 minutes for a person.
 */
const ORPHAN_MINUTES = 45;

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
async function sweepStuck(db: any): Promise<void> {
  const stuckBefore = new Date(Date.now() - STUCK_MINUTES * 60_000).toISOString();
  await db
    .from('social_queue')
    .update({ status: 'failed', error: 'הריצה נקטעה באמצע הפרסום — אפשר לנסות שוב.' })
    .eq('status', 'publishing')
    .is('worker_id', null)
    .lt('claimed_at', stuckBefore);

  try {
    const { data: workers } = await db.from('social_workers').select('id, last_seen_at');
    const cutoff = Date.now() - WORKER_OFFLINE_AFTER_SECONDS * 1000;
    const gone = ((workers ?? []) as { id: string; last_seen_at: string | null }[])
      .filter((w) => !w.last_seen_at || new Date(w.last_seen_at).getTime() < cutoff)
      .map((w) => w.id);
    if (!gone.length) return;
    const orphanBefore = new Date(Date.now() - ORPHAN_MINUTES * 60_000).toISOString();
    const { data: freed } = await db
      .from('social_queue')
      .update({
        status: 'needs_attention',
        /*
         * 'submitted', NOT 'needs_attention' — the same word the PC's own
         * startup sweep writes for the identical situation
         * (worker/social-worker.ts). These rows were in flight when the
         * machine stopped reporting, so the Post button may already have been
         * clicked and the post may already be live.
         *
         * `step` is what the bulk "המשך סבב" reads: resumeNeedsAttention()
         * re-arms every needs_attention row EXCEPT the ones marked
         * 'submitted'. Writing 'needs_attention' here put rows that are
         * probably live back in the queue on one tap, and the worst of them
         * is the row that is CERTAIN to be live — a publication whose
         * outcome write failed three times is deliberately left on
         * 'publishing' with publish_unrecorded logged, and this sweep is what
         * finds it.
         *
         * Per-row "נסה שוב" is untouched: the owner presses that while
         * looking at the row and its screenshot, having checked the group.
         */
        step: 'submitted',
        /* NOT "דלג": there is no such button anywhere in the product, and the
           nearest one ("בטל פרסום") marks the row 'skipped', which releases
           the only brake holding this post out of the next round. See
           ErrorDetail.tsx, the needs_attention branch. */
        error: 'המחשב שמפרסם לקבוצות הפסיק לדווח באמצע העבודה. בדקו בקבוצה אם הפוסט עלה. אם לא — "נסה שוב" מהתפריט של השורה.',
      })
      .in('worker_id', gone)
      .in('status', ['publishing', 'awaiting_confirmation'])
      .lt('claimed_at', orphanBefore)
      .select('id');
    if (freed?.length) {
      await logActivity('warn', 'stuck_rows_released', `${freed.length} פרסומים נתקעו אצל worker שאינו מדווח והועברו ל"דורשים אתכם"`, {
        released: freed.length,
      });
    }
  } catch {
    // social_workers is a v2 table; an install that has not run
    // supabase/social-schema-v2.sql simply has no browser workers to sweep.
  }
}

type Outcome = 'published' | 'manual' | 'skipped' | 'failed' | 'deferred';

async function processItem(item: QueueItem, limits: LimitsSettings, browser: BrowserSettings): Promise<Outcome> {
  const db = serviceDb();
  const now = new Date();

  const [{ data: target }, { data: post }, { data: variant }] = await Promise.all([
    db.from('social_targets').select('*').eq('id', item.target_id).maybeSingle(),
    db.from('social_posts').select('*').eq('id', item.post_id).maybeSingle(),
    item.variant_id
      ? db.from('social_variants').select('*').eq('id', item.variant_id).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const t = (target as SocialTarget | null) ?? null;
  const p = (post as Post | null) ?? null;
  const v = (variant as Variant | null) ?? null;

  const skip = async (reason: string) => {
    await db.from('social_queue').update({ status: 'skipped', step: '', skip_reason: reason }).eq('id', item.id);
    await logActivity('warn', 'skipped', reason, { queueId: item.id, target: t?.name });
    return 'skipped' as const;
  };

  const decision = await evaluateQueueItem(db, { item, target: t, post: p, variant: v, limits, browser, now });
  if (decision.action === 'skip') return skip(decision.reason);
  /*
   * `publish` can carry `notBefore`: the spacing gap has not closed yet, and
   * the caller is expected to prepare the post and hold the final submit for
   * that instant. The local browser worker does exactly that. THIS worker has
   * no such moment — its only adapter parks the row for a human — so it may
   * not treat a conditional yes as a yes. It waits instead, which is the same
   * answer the rule would have given before the lead existed.
   *
   * Unreachable today (SERVER_CHANNELS is manual-only, so this path always
   * ends in manual_pending), and here so that it stays correct if an
   * api-publishing adapter is ever registered again.
   */
  if (decision.action === 'publish' && decision.notBefore) {
    await db
      .from('social_queue')
      .update({ status: 'scheduled', step: 'pending', scheduled_at: decision.notBefore, attempts: Math.max(0, item.attempts - 1) })
      .eq('id', item.id);
    return 'deferred';
  }
  if (decision.action === 'defer') {
    /* The attempt goes back, exactly as it does for a parked row below:
       nothing was tried, so nothing should be spent. Without this a row
       waiting its turn for the spacing gap burned an attempt every time it
       came round, and at forty it became a permanent skip. */
    await db
      .from('social_queue')
      .update({ status: 'scheduled', step: 'pending', scheduled_at: decision.until, attempts: Math.max(0, item.attempts - 1) })
      .eq('id', item.id);
    /* decision.reason is already a whole Hebrew sentence ("הסבב מושהה.",
       "המרווח המינימלי בין פרסומים."). The ISO instant that used to be
       bracketed onto the end of it is not a sentence, and this line is read in
       the notification bell; it belongs in meta. */
    await logActivity('info', 'deferred', decision.reason, { queueId: item.id, until: decision.until });
    return 'deferred';
  }
  if (decision.action === 'wait') {
    // Parked, not attempted: the instant moves forward so the row is not
    // immediately due again, and the attempt the claim just counted is given
    // back. Nothing was tried, so nothing should be spent.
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
    await db
      .from('social_queue')
      .update({ status: 'scheduled', step: 'pending', scheduled_at: decision.until, attempts: Math.max(0, item.attempts - 1) })
      .eq('id', item.id);
    return 'deferred';
  }
  // From here on target/post are non-null (the rules skip otherwise).
  const tt = t as SocialTarget;
  const pp = p as Post;
  const text = item.rendered_text || renderPostText(pp, v);

  const adapter = adapterFor(tt.channel);
  if (adapter.apiPublishing && !tt.can_api_publish) {
    return skip(`ליעד "${tt.name}" אין הרשאת פרסום דרך API (${tt.permission_status}). סנכרנו יעדים או התחברו מחדש.`);
  }

  try {
    const result = await adapter.publish({
      target: tt,
      text,
      link: pp.link_url,
      cta: pp.cta_type,
      media: pp.media as MediaItem[],
      whatsappUrl: pp.whatsapp_url,
      phone: pp.phone,
    });

    if (result.mode === 'manual') {
      await db.from('social_queue').update({ status: 'manual_pending', step: '', rendered_text: text, error: null }).eq('id', item.id);
      await logActivity('info', 'manual_pending', `"${tt.name}": ${result.instructions}`, { queueId: item.id });
      return 'manual';
    }

    await db
      .from('social_queue')
      .update({
        status: 'published',
        step: 'published',
        published_at: new Date().toISOString(),
        external_post_id: result.externalPostId,
        permalink: result.permalink,
        rendered_text: text,
        error: result.notes ?? null,
      })
      .eq('id', item.id);
    await db.from('social_targets').update({ last_published_at: new Date().toISOString(), last_status: 'published', last_error: '' }).eq('id', tt.id);
    await logActivity('info', 'published', `פורסם ל-"${tt.name}"${v ? ` (גרסה ${v.label})` : ''}`, {
      queueId: item.id,
      permalink: result.permalink,
    });
    return 'published';
  } catch (err) {
    if (err instanceof GraphError) {
      if (err.kind === 'duplicate') return skip(err.message);
      if (err.kind === 'rate_limit' || err.kind === 'blocked') {
        // Cooldown already recorded by the graph client; put the row back.
        const retryAt = new Date(now.getTime() + (err.retryAfterMinutes ?? 60) * 60_000).toISOString();
        await db.from('social_queue').update({ status: 'scheduled', step: 'pending', scheduled_at: retryAt, error: err.message }).eq('id', item.id);
        return 'deferred';
      }
      if (err.kind === 'auth' || err.kind === 'permission') {
        await db
          .from('social_targets')
          .update({ permission_status: err.kind === 'auth' ? 'revoked' : 'missing_permissions', can_api_publish: false })
          .eq('id', tt.id);
      }
      if (err.kind === 'unknown' && item.attempts < MAX_ATTEMPTS) {
        const retryAt = new Date(now.getTime() + 10 * 60_000 * item.attempts).toISOString();
        await db.from('social_queue').update({ status: 'scheduled', step: 'pending', scheduled_at: retryAt, error: err.message }).eq('id', item.id);
        /*
         * This line is what the owner reads in the notification bell, days
         * after it was written. An ISO instant is not a sentence and a
         * relative phrase goes stale in the row, so the retry is stated as an
         * absolute time, isolated so the stamp reads left-to-right inside the
         * Hebrew.
         */
        await logActivity('warn', 'retry', `ניסיון ${item.attempts} לפרסום נכשל. ${err.message} המערכת תנסה שוב ב-${stampText(retryAt)}.`, {
          queueId: item.id,
          retryAt,
        });
        return 'deferred';
      }
    }
    await db.from('social_targets').update({ last_status: 'failed', last_error: friendlyMessage(err, 'failed') }).eq('id', tt.id);
    throw err;
  }
}
