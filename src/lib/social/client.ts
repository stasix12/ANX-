'use client';

import { supabase } from '@/lib/supabase';
import { campaignState, type CampaignQueueRow, type CampaignState } from './campaign';
import { detectCity } from './cities';
import { COVERAGE_PER_DAY_DEFAULT, clampCoveragePerDay } from './coverage';
import { cycleTick, type PublishCycle } from './publish-cycle';
import { addDaysISO, counted, startOfZonedDay, zonedDateISO, zonedHM, zonedToUtc } from './time';
import { DEFAULT_CAMPAIGN_REPEAT, MAX_GAP_SECONDS, MIN_GAP_SECONDS, MIN_REPEAT_HOURS, gapMinutesFor, dayRelativeHe, repeatWindowSentence, gapChoiceLabel, readRounds, readSchedule, readRepeat, repeatColumns, postOfDay, roundsColumn, roundsWindowFix, shownSchedule, weeklyPlanFor, type RoundsVerdict, type CampaignRepeat, type CampaignRound, type CampaignSchedule, type RoundFields, type ScheduleFields } from './campaign-schedule';
import { projectQueue, roundAnchor, spacingFrom, windowedCascade, type AccountSpacing, type CampaignGate } from './projection';
import { JOINED_QUERY, normalizeQuery } from './discovery';
import type { JoinProgress } from './join-run';
import { dedupeKey, renderPostText } from './compose';
import { friendlyError, friendlyMessage } from './errors';
import { queueIdOf } from './activity';
import { accountGapLabel, accountGapSeconds, clampCommentDelay, paceProfile, splitAccountGap, type PaceProfile } from './rules';
import { checkCampaignInvariants, checkQueueInvariants, takeUnreported, type InvariantViolation } from './invariants';
import {
  ALL_QUEUE_STATUSES,
  AUTOMATIC_WAITING_STATUSES,
  NEEDS_HUMAN_STATUSES,
  TERMINAL_STATUSES,
  CANCELLABLE_STATUSES,
  IN_FLIGHT_STATUSES,
  OPEN_STATUSES,
  summarizeQueue,
  type QueueSummary,
  MAYBE_LIVE_STEP,
} from './status';
import { upsertScoped } from './tenant';
import {
  DEFAULT_BROWSER,
  DEFAULT_BUSINESS,
  DEFAULT_LIMITS,
  WORKER_OFFLINE_AFTER_SECONDS,
  parseGroupUrl,
  parseGroupShareUrl,
  TIMEZONE,
  type ActivityEntry,
  type AdminPresence,
  type WeeklyPlan,
  type BrowserSettings,
  type BusinessSettings,
  type Campaign,
  type CampaignProgress,
  type ControlSettings,
  type LimitsSettings,
  type PaceId,
  type MediaItem,
  type Post,
  type QueueItem,
  type Schedule,
  type SocialAccount,
  type SocialTarget,
  type SocialWorker,
  type QueueStatus,
  type Variant,
  type WorkerCommand,
  type WorkerCommandName,
  type DiscoveredGroupRow,
  type DiscoverySearchRow,
} from './types';

/**
 * Browser-side data access for the social module. Runs through the anon key
 * plus the admin's session, so RLS (supabase/social-schema.sql) is the real
 * gate. Tokens are never readable from here — social_secrets has no policy.
 * Anything that must talk to Meta goes through callSocialApi() instead.
 */

function db() {
  if (!supabase) {
    throw new Error('Supabase לא מוגדר — חסרים NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY.');
  }
  return supabase;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function unwrap<T>(res: { data: any; error: any }): T {
  if (res.error) throw friendlyError(res.error);
  return res.data as T;
}

/* ------------------------------------------------------------------ API */

export async function callSocialApi<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const { data } = await db().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('נדרשת התחברות.');
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch (err) {
    // fetch itself rejects only on a transport failure — no server, no signal.
    throw friendlyError(err, 'אין חיבור לשרת. בדקו את האינטרנט ונסו שוב.');
  }
  /*
   * Every route under /api/social answers with JSON, so a body that will not
   * parse did not come from this app: a hotel or airport captive portal, a CDN
   * interstitial or an SSO page, all of which answer 200 with HTML. This used
   * to parse the body with an empty-object fallback, so that HTML became an
   * empty object — `res.ok`
   * was true, nothing threw, and the caller dereferenced fields of an object
   * that had none. On /social/targets that put a raw English TypeError on a
   * Hebrew phone screen with no way forward.
   *
   * Unparseable now fails like any other failure: one Hebrew sentence, through
   * the same classifier.
   */
  const raw = await res.text().catch(() => '');
  let body: any = null;
  let parsed = false;
  try {
    body = raw ? JSON.parse(raw) : {};
    parsed = true;
  } catch {
    parsed = false;
  }
  // A route may hand back a raw backend message; it never reaches the screen
  // unclassified.
  if (!res.ok) throw friendlyError(parsed ? (body?.error ?? `HTTP ${res.status}`) : `HTTP ${res.status}`, `הבקשה נכשלה (${res.status}).`);
  if (!parsed) throw new Error('החיבור לאינטרנט מחזיר דף אחר במקום את המערכת. בדקו את הרשת (רשת אורחים / הזדהות ב-WiFi) ונסו שוב.');
  return body as T;
}

/* ------------------------------------------------------------- settings */

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const row = unwrap<{ value: any } | null>(await db().from('social_settings').select('value').eq('key', key).maybeSingle());
  return row ? ({ ...fallback, ...row.value } as T) : fallback;
}

export async function saveSetting(key: string, value: unknown): Promise<void> {
  // 'tenant_id,key' once supabase/social-latest.sql has widened the settings
  // key to one row per business, 'key' before then. src/lib/social/tenant.ts
  // says why the target is discovered rather than assumed.
  unwrap(await upsertScoped(
    (onConflict) => db().from('social_settings').upsert({ key, value }, { onConflict }),
    'tenant_id,key',
    'key',
  ));
}

export const getLimits = () => getSetting<LimitsSettings>('limits', DEFAULT_LIMITS);
export const getControl = () => getSetting<ControlSettings>('control', { paused: false, rateLimitedUntil: null });
export const getBusiness = () => getSetting<BusinessSettings>('business', DEFAULT_BUSINESS);
export const getBrowserSettings = () => getSetting<BrowserSettings>('browser', DEFAULT_BROWSER);

export async function setPaused(paused: boolean): Promise<void> {
  const control = await getControl();
  await saveSetting('control', { ...control, paused });
}

/**
 * ─── END THE META HOLD NOW, BY HAND ───────────────────────────────────────
 *
 * "תן לי אופציה לעצור את ההשהיה בתוכנה איפה שהחלון הכתום, התחברתי דרך משתמש
 *  אחר" — 08.11.2026.
 *
 * WHY A HOLD THE SYSTEM SET NEEDS A HUMAN WAY OUT. `rateLimitedUntil` is
 * written when Facebook's own rate-limit notice has been read twice on the
 * page, and it expires on its own three hours later. That is right when the
 * limit belongs to the account the worker is signed into — and wrong the
 * moment the owner signs in as somebody else, which is exactly what he did:
 * the hold describes a restriction on an account the browser is no longer
 * using, and nothing in the product could say so.
 *
 * It re-reads the row and MERGES rather than writing a whole object, for the
 * same reason setPaused() above does: `paused` may have been written by the
 * header a second ago, and a stale copy of this row would undo it.
 *
 * THE SAME WRITE THE SETTINGS SCREEN HAS MADE SINCE 4.38 — one function now,
 * called from both, so the dashboard's button and the settings link cannot
 * drift into two different ideas of what clearing a hold means.
 */
export async function clearMetaHold(): Promise<void> {
  const control = await getControl();
  await saveSetting('control', { ...control, rateLimitedUntil: null });
}

/* -------------------------------------------------------------- targets */

/* ═══════════════════════════════════════════════════════════════════════════
 * מאגר הקבוצות הארצי — THE READS
 *
 *   "כאשר משתמש פותח את מסך הקבוצות, המערכת חייבת להציג מיד את הקבוצות שכבר
 *    קיימות במסד הנתונים. אין לבצע חיפוש חיצוני בכל כניסה למסך...
 *    יעד הביצועים: הצגת תוצאות ראשוניות בתוך שנייה."
 *   — 18.11.2026
 *
 * WHY THESE ARE NOT listTargets(). That one selects '*' with no limit, hands
 * the whole array to the screen, and lets the screen filter it in JavaScript.
 * On a catalog it fails twice over: PostgREST stops at a thousand rows without
 * saying so, and every count drawn beside the list is then computed from a
 * truncated array — authoritative-looking numbers about a list that is not all
 * of it.
 *
 * So the filtering, the ordering, the paging AND the count all happen in
 * Postgres, against the indexes v48 creates. What crosses the wire is one page
 * and one number.
 * ═══════════════════════════════════════════════════════════════════════════ */

export interface CatalogGroup {
  external_id: string;
  name: string;
  url: string;
  image_url: string;
  members: number | null;
  privacy: 'public' | 'private' | 'unknown';
  city: string;
  region: string;
  language: string;
  category: string;
  status: 'active' | 'unavailable';
  first_seen_at: string;
  last_seen_at: string;
}

/**
 * The three orders the catalog can be read in — the same control גילוי קבוצות
 * carries over its results ("מיון").
 *
 *   · 'members' — available first, then the biggest. The default, and the one
 *     the rank index is built for.
 *   · 'name'    — alphabetical, for finding a group somebody named to you.
 *   · 'new'     — what entered the catalog most recently (first_seen_at).
 *
 * ALL THREE ARE ORDER BY IN POSTGRES. Sorting a page in the browser would
 * sort sixty rows out of fourteen hundred and call it an order.
 */
export type CatalogSort = 'members' | 'name' | 'new';

export interface CatalogQuery {
  q?: string;
  city?: string;
  /** צפון · מרכז · דרום · אילת — the four the owner named, and only those. */
  region?: string;
  language?: string;
  category?: string;
  sort?: CatalogSort;
  /** Rows already shown — the next page starts here. */
  offset?: number;
  limit?: number;
}

/** One page of a catalog list, and the TRUE size of the set it came from. */
export interface CatalogPage {
  rows: CatalogGroup[];
  /** Every row matching the filters, counted by Postgres — not rows.length. */
  total: number;
}

/** PostgREST's page size here. Sixty is what the groups screen already draws. */
export const CATALOG_PAGE = 60;

/*
 * A SEARCH PHRASE IS NOT A PATTERN. `%` and `_` are wildcards to LIKE, and a
 * comma or a parenthesis ends a PostgREST filter expression — a group called
 * "ניקיון (דרום)" would otherwise produce a 400 rather than a result. So the
 * phrase is escaped for both languages before it is sent.
 */
function likeSafe(text: string): string {
  return text.trim().replace(/[\\%_]/g, (c) => `\\${c}`).replace(/[,()]/g, ' ');
}

/**
 * One page of the national catalog, filtered and counted BY THE DATABASE.
 *
 * ORDER: available first, then the biggest. A catalog opens on the groups
 * worth publishing in, and `members desc nulls last` keeps the ones whose size
 * we never learned out of the top without pretending they are small.
 * social_group_catalog_rank_idx is exactly this order.
 */
export async function searchCatalog(query: CatalogQuery = {}): Promise<CatalogPage> {
  const limit = Math.max(1, Math.min(200, query.limit ?? CATALOG_PAGE));
  const from = Math.max(0, query.offset ?? 0);

  let req = db()
    .from('social_group_catalog')
    .select(
      'external_id, name, url, image_url, members, privacy, city, region, language, category, status, first_seen_at, last_seen_at',
      /* The count is the whole point: "הצגת מספר הקבוצות האמיתי". `exact`
         and not `estimated` — an estimate beside a filter the owner just
         typed is a number he cannot reconcile with what he sees. */
      { count: 'exact' },
    );

  const phrase = likeSafe(query.q ?? '');
  if (phrase) req = req.ilike('name', `%${phrase}%`);
  if (query.city) req = req.eq('city', query.city);
  if (query.region) req = req.eq('region', query.region);
  if (query.language) req = req.eq('language', query.language);
  if (query.category) req = req.eq('category', query.category);

  /*
   * AVAILABLE FIRST, WHATEVER THE SORT. A group Facebook no longer answers
   * for is not what anybody is looking for, in any order — so `status` leads
   * all three and the chosen order decides within it. 'members' is then
   * exactly social_group_catalog_rank_idx.
   */
  let res = req.order('status', { ascending: true });
  if (query.sort === 'name') res = res.order('name', { ascending: true });
  /* first_seen_at, NOT last_seen_at. "נוספו לאחרונה" is when a group entered
     the catalog; last_seen_at is when its details were last refreshed, which
     the weekly pass moves on groups that have been there for months. */
  else if (query.sort === 'new') res = res.order('first_seen_at', { ascending: false, nullsFirst: false });
  else res = res.order('members', { ascending: false, nullsFirst: false });
  /* A TIE-BREAK, so paging cannot repeat or skip a row. Two groups with the
     same size (or the same name) have no defined order between them, and
     Postgres is free to return them differently on page 1 and page 2. */
  const page = await res.order('external_id', { ascending: true }).range(from, from + limit - 1);
  if (page.error) {
    /* A database that has not run the migration says so in Hebrew, naming the
       file — the same answer every other feature here gives, because the
       alternative is a screen that looks empty rather than un-migrated. */
    if (CATALOG_MISSING.test(page.error.message)) {
      throw new Error('מאגר הקבוצות הארצי עוד לא קיים במסד. צריך להריץ את social-latest.sql ב-Supabase פעם אחת.');
    }
    throw new Error(page.error.message);
  }
  return { rows: (page.data ?? []) as unknown as CatalogGroup[], total: page.count ?? 0 };
}

/**
 * What the header line says: how many groups the catalog holds and when it was
 * last touched. Two counts and one instant, all from the database — a head
 * count never sends a row over the wire.
 */
/** How many cities the admin panel lists before it stops. */
const CATALOG_PANEL_CITIES = 10;

/**
 * "the catalog table is not there yet" — one pattern, because two copies of
 * it drift and the second one then throws a red error on a database that is
 * simply one migration behind.
 */
const CATALOG_MISSING = /social_group_catalog|relation|does not exist/i;

/** One head count against the catalog: Postgres counts, nothing is sent. */
const catalogQuery = () => db().from('social_group_catalog').select('external_id', { count: 'exact', head: true });

export async function catalogStats(): Promise<{ total: number; unavailable: number; updatedAt: string | null }> {
  const all = await db().from('social_group_catalog').select('external_id', { count: 'exact', head: true });
  if (all.error) {
    if (CATALOG_MISSING.test(all.error.message)) return { total: 0, unavailable: 0, updatedAt: null };
    throw new Error(all.error.message);
  }
  const gone = await db()
    .from('social_group_catalog')
    .select('external_id', { count: 'exact', head: true })
    .eq('status', 'unavailable');
  const newest = await db()
    .from('social_group_catalog')
    .select('last_seen_at')
    .order('last_seen_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return {
    total: all.count ?? 0,
    unavailable: gone.count ?? 0,
    updatedAt: (newest.data as { last_seen_at?: string } | null)?.last_seen_at ?? null,
  };
}

/**
 * ─── WHAT THIS ACCOUNT ALREADY KNOWS ABOUT BEING A MEMBER ────────────────
 *
 * "יש לי איקון מהיר להצטרפות / לראות אם אני חבר כמו בעמוד של הגילוי קבוצות."
 *
 * The catalog itself cannot answer that and never will: it is one shared
 * table of groups that EXIST, with no tenant column, and "I am a member of
 * this group" is a fact about one Facebook account. Written there it would be
 * one customer's membership shown to another.
 *
 * But this business has its own answer for the groups IT has seen, in its own
 * table: social_discovery_groups.membership is what Facebook's own search
 * said, as this account, when it last looked. That table is tenant-scoped by
 * RLS, so this read returns his rows and nobody else's — and the catalog
 * screen can then say "חבר" exactly where גילוי קבוצות would say it, and say
 * NOTHING where it has not looked.
 *
 * @returns external_id → what Facebook last said about this account in it.
 */
export async function listMembershipByExternalId(): Promise<Map<string, 'member' | 'requested' | 'none' | 'unknown'>> {
  const out = new Map<string, 'member' | 'requested' | 'none' | 'unknown'>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db()
      .from('social_discovery_groups')
      .select('external_id, membership')
      .neq('external_id', '')
      .order('external_id', { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as { external_id: string; membership: string | null }[];
    for (const r of rows) {
      const said = (r.membership ?? 'unknown') as 'member' | 'requested' | 'none' | 'unknown';
      /* A row seen twice under two searches: the stronger claim wins, because
         "member" was something Facebook printed and "unknown" is the absence
         of an answer, not a denial. */
      const had = out.get(r.external_id);
      if (!had || had === 'unknown' || (had === 'none' && said !== 'unknown')) out.set(r.external_id, said);
    }
    if (rows.length < 1000) break;
  }
  return out;
}

/**
 * WHICH OF THESE GROUPS HE ALREADY HAS — the "כבר במערכת" mark.
 *
 * ONE QUERY FOR THE WHOLE SCREEN, not one per row. The catalog shows sixty
 * groups at a time out of thousands; asking "is this one mine" per row is
 * sixty round trips for a question one `in(...)` answers.
 *
 * IDS ONLY. The screen needs to know whether a row is already in his list —
 * not its name, its city or anything else about it — and a target row carries
 * things the catalog has no business drawing.
 */
export async function listTargetExternalIds(): Promise<Set<string>> {
  const out = new Set<string>();
  /* Paged, because PostgREST stops at a thousand rows and his own list has
     passed two hundred and ninety. */
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db()
      .from('social_targets')
      .select('external_id')
      .eq('channel', 'facebook_group')
      .neq('external_id', '')
      .order('external_id', { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as { external_id: string }[];
    for (const r of rows) if (r.external_id) out.add(r.external_id);
    if (rows.length < 1000) break;
  }
  return out;
}

/**
 * ─── כיסוי ארצי · THE SWITCH AND WHAT IT HAS DONE ─────────────────────────
 *
 * The one part of the catalog that acts on his Facebook account, so it is off
 * until somebody turns it on and the screen says exactly what it will do.
 *
 * `done` is the plan's cursor — one entry per city-and-topic already searched
 * — and it is read here only to draw an honest progress line. The worker owns
 * writing it; the screen never edits it, because two writers of a cursor is
 * how a plan starts over.
 */
export interface CoverageSettings {
  on: boolean;
  perDay: number;
  done: string[];
  at: string;
}

export const DEFAULT_COVERAGE: CoverageSettings = { on: false, perDay: COVERAGE_PER_DAY_DEFAULT, done: [], at: '' };

export async function getCoverage(): Promise<CoverageSettings> {
  const row = await getSetting<CoverageSettings>('coverage', DEFAULT_COVERAGE);
  return { ...row, perDay: clampCoveragePerDay(row.perDay), done: Array.isArray(row.done) ? row.done : [] };
}

/**
 * Turn it on or off, or change the pace — WITHOUT touching the cursor.
 *
 * Read-modify-write on the row as it is NOW: the worker writes `done` and
 * `at` on the same row every few hours, and writing back a copy this screen
 * read a minute ago would hand the plan back its old position and search the
 * same phrases again.
 *
 * ─── AND CHECKED AFTERWARDS, BECAUSE A FRESH READ IS NOT A LOCK ──────────
 *
 * The read above closes the minute between opening the screen and tapping
 * the switch. It does not close the round trip between the read and the
 * write, and the whole row is upserted, so the worker queueing a step in
 * that window loses it twice over: the key is gone from the cursor, which
 * costs one repeated search and nothing else, and `at` goes back to the
 * previous search's stamp — which is the only pace interlock the worker has,
 * so the next search is allowed up to a full interval early. On an account
 * where the point of the interval is not provoking Facebook, that is the
 * half that matters.
 *
 * So the write is verified and, if the cursor moved under it, re-applied
 * over the newer one. Once: the owner's flags are what this function owns,
 * the cursor is what the worker owns, and after one re-apply each side holds
 * its own half. No lock, no version column, no migration — and the losing
 * case is now "one more round trip", not "a search before its time".
 */
export async function saveCoverage(next: { on?: boolean; perDay?: number }): Promise<CoverageSettings> {
  const mine = (over: CoverageSettings): CoverageSettings => ({
    ...over,
    ...(next.on === undefined ? {} : { on: next.on }),
    ...(next.perDay === undefined ? {} : { perDay: clampCoveragePerDay(next.perDay) }),
  });

  let merged = mine(await getCoverage());
  await saveSetting('coverage', merged);

  const after = await getCoverage();
  /* The worker only ever appends to `done` and moves `at` forward. */
  if (after.done.length !== merged.done.length || after.at !== merged.at) {
    merged = mine(after);
    await saveSetting('coverage', merged);
  }
  return merged;
}

/**
 * ─── המאגר הארצי · לוח המנהל ──────────────────────────────────────────────
 *
 * "לוח בקרה (למנהל בלבד): מספר קבוצות במאגר, התפלגות לפי עיר/אזור/קטגוריה,
 *  קבוצות שנמצאו לאחרונה, קבוצות שהפכו ללא זמינות, תאריך סנכרון אחרון."
 *
 * HEAD COUNTS, NOT ROWS. Every number here is `count: 'exact', head: true` —
 * Postgres counts and sends a number, not a page of groups. The whole panel
 * is about a dozen counts, which is why it can ask honest questions
 * ("how many have no city at all") instead of estimating from a sample.
 *
 * WHY THE COVERAGE NUMBERS AND NOT JUST THE TOTAL. The total says the table
 * is filling; it does not say whether the catalog is USEFUL. A group with no
 * city cannot be found by the city filter, and one with no language cannot be
 * chosen for a Russian campaign — so "how many are filed" is the measure of
 * the thing, and it is the number that tells us whether the weekly pass is
 * doing its job.
 *
 * NOT GATED HERE. The gate is the admin panel it is drawn in (the settings
 * screen asks loadAdminPresence first), and it is honest about what it is:
 * the catalog is shared and readable by every signed-in user, so none of
 * these numbers is somebody's private data. There is nothing here about WHO
 * publishes where, which is the part that is private and stays in
 * social_targets.
 */
export interface CatalogCoverage {
  total: number;
  unavailable: number;
  withCity: number;
  withLanguage: number;
  withCategory: number;
  byLanguage: { language: string; groups: number }[];
  topCities: { city: string; groups: number }[];
  addedThisWeek: number;
  updatedAt: string | null;
}

export async function catalogCoverage(): Promise<CatalogCoverage> {
  const head = async (apply: (q: ReturnType<typeof catalogQuery>) => ReturnType<typeof catalogQuery>): Promise<number> => {
    const res = await apply(catalogQuery());
    if (res.error) {
      if (CATALOG_MISSING.test(res.error.message)) return 0;
      throw new Error(res.error.message);
    }
    return res.count ?? 0;
  };

  const stats = await catalogStats();
  const [withCity, withLanguage, withCategory, addedThisWeek] = await Promise.all([
    head((q) => q.neq('city', '')),
    head((q) => q.neq('language', '')),
    head((q) => q.neq('category', '')),
    head((q) => q.gte('first_seen_at', new Date(Date.now() - 7 * 86_400_000).toISOString())),
  ]);

  /*
   * THE BREAKDOWNS ARE COUNTS TOO, one per value, from the values the catalog
   * really holds — never a GROUP BY faked by paging a thousand rows into the
   * browser and tallying them there. The city list is capped at the ten
   * biggest because that is a panel, and the cap is visible in the number
   * beside it rather than silent.
   */
  const facets = await catalogFacets();
  /*
   * THE COUNTS COME WITH THE VALUES NOW. catalogFacets() groups and counts in
   * Postgres (v49), so the per-value head counts this used to fire — one
   * request per language and one per city — are a round trip each for a
   * number it already has. They are still counted here when the database is
   * a migration behind, where the facets came from a sample and its counts
   * are a sample's counts.
   */
  const byLanguage = facets.capped
    ? await Promise.all(facets.languages.map(async (l) => ({ language: l.value, groups: await head((q) => q.eq('language', l.value)) })))
    : facets.languages.map((l) => ({ language: l.value, groups: l.groups }));
  const cityCounts = facets.capped
    ? await Promise.all(
        facets.cities.slice(0, CATALOG_PANEL_CITIES).map(async (c) => ({ city: c.value, groups: await head((q) => q.eq('city', c.value)) })),
      )
    : facets.cities.slice(0, CATALOG_PANEL_CITIES).map((c) => ({ city: c.value, groups: c.groups }));

  return {
    total: stats.total,
    unavailable: stats.unavailable,
    withCity,
    withLanguage,
    withCategory,
    byLanguage: byLanguage.sort((a, b) => b.groups - a.groups),
    topCities: cityCounts.sort((a, b) => b.groups - a.groups),
    addedThisWeek,
    updatedAt: stats.updatedAt,
  };
}

/**
 * The values the filter chips offer — only ones the catalog actually holds.
 *
 * READ FROM THE CATALOG rather than from a constant, because a list of cities
 * the owner cannot find a single group in is a filter that produces an empty
 * screen and looks broken. A city appears here when a group there exists.
 *
 * Capped: PostgREST would stop at a thousand rows anyway, and a chip row with
 * a thousand entries is not a chip row. The cap is stated so a caller can say
 * so rather than quietly drawing a short list as if it were all of them.
 */
export interface CatalogFacets {
  cities: { value: string; groups: number }[];
  regions: { value: string; groups: number }[];
  languages: { value: string; groups: number }[];
  categories: { value: string; groups: number }[];
  /** True when the values came from a sample of rows rather than from the
      whole table — i.e. the database has not run v49 yet. */
  capped: boolean;
}

export async function catalogFacets(query: CatalogQuery = {}): Promise<CatalogFacets> {
  /*
   * ─── FROM THE WHOLE TABLE, NOT FROM A SAMPLE OF IT ──────────────────────
   *
   * This used to read a thousand rows and take DISTINCT over them in the
   * browser. On his catalog — 1,354 groups and growing with every city in the
   * country — that is a filter list built from the first three quarters of
   * the table: a city whose groups all sort below row 1000 simply had no chip,
   * and nothing on screen said so.
   *
   * social_catalog_facets() (v49) groups and counts in Postgres and returns a
   * few dozen rows. One round trip, every value, with the real count beside
   * it.
   */
  /*
   * ─── 30.11.2026 · AND NARROWED BY WHAT HE IS LOOKING AT ─────────────────
   *
   *   "בקטגוריות זה לא משקף לי את המספר האמיתי של הערך חיפוש שאני מחפש
   *    בקבוצות."
   *
   * He was right. v49's function takes no arguments, so while his result
   * list was down to 38 rows the dropdown still read "נדל״ן (2,324)" — two
   * numbers on one screen, counted over two different sets of rows.
   *
   * v50 adds a SECOND function that takes the filters. The old one is left
   * exactly as it was, signature and all: a database that has not run v50
   * answers undefined_function here and falls through to it, and that
   * account keeps working with whole-catalog counts rather than an empty
   * dropdown.
   *
   * EACH KIND IS COUNTED WITHOUT ITS OWN FILTER, which is the behaviour and
   * not a shortcut — see the note in the migration. Picking "נדל״ן" must not
   * leave "נדל״ן" as the only option in the list he picked it from.
   */
  const shape = (rows: { kind: string; value: string; groups: number }[]): CatalogFacets => {
    const of = (kind: string) =>
      rows
        .filter((r) => r.kind === kind && r.value)
        .map((r) => ({ value: r.value, groups: Number(r.groups) || 0 }))
        .sort((a, b) => b.groups - a.groups || a.value.localeCompare(b.value, 'he'));
    return { cities: of('city'), regions: of('region'), languages: of('language'), categories: of('category'), capped: false };
  };
  if (query.q || query.city || query.region || query.language || query.category) {
    const filtered = await db().rpc('social_catalog_facets_for', {
      p_q: (query.q ?? '').trim(),
      p_city: query.city ?? '',
      p_region: query.region ?? '',
      p_language: query.language ?? '',
      p_category: query.category ?? '',
    });
    if (!filtered.error) return shape((filtered.data ?? []) as { kind: string; value: string; groups: number }[]);
    /* Not worth showing: an account still on v49 gets the whole-catalog
       answer below, which is what it got yesterday. */
  }
  const rpc = await db().rpc('social_catalog_facets');
  if (!rpc.error) {
    const rows = (rpc.data ?? []) as { kind: string; value: string; groups: number }[];
    return shape(rows);
  }
  /*
   * THE DATABASE IS ONE MIGRATION BEHIND — and the screen still has to work.
   * The old read, kept exactly as it was, with `capped` telling the truth so
   * the screen can say the list is partial rather than looking complete.
   */
  if (!CATALOG_MISSING.test(rpc.error.message) && !/function|does not exist|schema cache/i.test(rpc.error.message)) {
    throw new Error(rpc.error.message);
  }
  const { data, error } = await db().from('social_group_catalog').select('city, region, language, category').limit(1000);
  if (error) {
    if (CATALOG_MISSING.test(error.message)) {
      return { cities: [], regions: [], languages: [], categories: [], capped: false };
    }
    throw new Error(error.message);
  }
  const rows = (data ?? []) as { city: string; region: string; language: string; category: string }[];
  const tally = (get: (r: (typeof rows)[number]) => string) => {
    const n = new Map<string, number>();
    for (const r of rows) {
      const v = get(r);
      if (v) n.set(v, (n.get(v) ?? 0) + 1);
    }
    return [...n.entries()]
      .map(([value, groups]) => ({ value, groups }))
      .sort((a, b) => b.groups - a.groups || a.value.localeCompare(b.value, 'he'));
  };
  return {
    cities: tally((r) => r.city),
    regions: tally((r) => r.region),
    languages: tally((r) => r.language),
    categories: tally((r) => r.category),
    capped: rows.length >= 1000,
  };
}

/**
 * Groups and pages this account can publish to, with one piece of repair work
 * attached — and the repair is now done ONCE.
 *
 * THE BACKFILL. A row created before the city column existed has no city, and
 * every screen that groups by city needs one, so detectCity() fills it in from
 * the name and the row is updated to match. That part is unchanged: the same
 * function, the same value, the same column.
 *
 * WHAT WAS WRONG WITH IT. The updates were fired on EVERY call, with no memory
 * and no bound — one request per city-less group, all at once, every time
 * anything asked for the list. This function is called by the groups screen,
 * the post editor, the target picker, the queue tuner, the library's reach
 * calculation AND the dashboard's thirty-second poll. On an account where a
 * hundred groups predate the column, opening the groups screen opened a
 * hundred concurrent writes alongside the reads the screen was waiting for,
 * through the same connection — and did it again on the next visit, and the
 * one after, for ever, because a write that failed and a write that succeeded
 * both left the next call looking at the same freshly-read row.
 *
 * NOW: attempted once per row per session. `t.city` is still set in memory on
 * every call whether or not the write is made, so what the caller gets back is
 * byte-for-byte what it got before — the saving is entirely in requests that
 * were repeating work already done.
 */
const cityBackfilled = new Set<string>();

export async function listTargets(): Promise<SocialTarget[]> {
  const rows = unwrap<SocialTarget[]>(await db().from('social_targets').select('*').order('channel').order('name'));
  // Backfill cities for rows created before the column existed (or never classified).
  for (const t of rows) {
    if (t.city) continue;
    /* In memory for the caller, every time — this is what the screens read. */
    t.city = detectCity(t.name);
    if (cityBackfilled.has(t.id)) continue;
    cityBackfilled.add(t.id);
    db().from('social_targets').update({ city: t.city }).eq('id', t.id).then(() => undefined, () => undefined);
  }
  return rows;
}

export async function updateTarget(
  id: string,
  patch: Partial<Pick<SocialTarget, 'enabled' | 'name' | 'url' | 'notes' | 'city' | 'favorite' | 'category'>>,
): Promise<void> {
  unwrap(await db().from('social_targets').update(patch).eq('id', id));
}

/** Adds a Facebook Group by URL. Published by the local browser worker. */
export async function addGroup(input: { url: string; name?: string; notes?: string }): Promise<SocialTarget> {
  /*
   * A share link is accepted and resolved later, by the worker. It is what
   * Facebook's app gives on "העתק קישור", so refusing it means refusing the
   * link most people actually have — while parseGroupUrl stays exactly as
   * strict as it was about what may be PUBLISHED to.
   */
  const parsed = parseGroupUrl(input.url) ?? parseGroupShareUrl(input.url);
  if (!parsed) throw new Error('כתובת לא תקינה — צריך קישור לקבוצה מפייסבוק.');
  const { data: existing } = await db().from('social_targets').select('id').eq('channel', 'facebook_group').eq('external_id', parsed.externalId).maybeSingle();
  if (existing) throw new Error('הקבוצה הזו כבר קיימת ברשימה.');
  return unwrap<SocialTarget>(
    await db()
      .from('social_targets')
      .insert({
        channel: 'facebook_group',
        external_id: parsed.externalId,
        name: input.name?.trim() || parsed.externalId,
        url: parsed.url,
        city: detectCity(input.name?.trim() || parsed.externalId),
        notes: input.notes ?? '',
        permission_status: 'browser',
        can_api_publish: false,
        enabled: true,
      })
      .select('*')
      .single(),
  );
}

/** @deprecated phase-1 name; groups are now browser-published. */
export const addManualGroup = (input: { name: string; url: string; notes?: string }) => addGroup(input);

/** Ask the worker to (re)fetch name + picture from Facebook for these groups. */
/**
 * Asks the worker to open these groups again — the one lever the browser has
 * over what the machine looks at next.
 *
 * `picture` is what separates the two callers. A sweep over every group is
 * asking one question: can this account still post there. A deliberate
 * refresh of ONE group is usually asking for its new cover. The worker cannot
 * tell those apart from a null timestamp, so the second one clears image_url
 * as well and the worker's rule becomes simply "fetch a picture when there
 * isn't one".
 *
 * It is worth the extra column, because the cover work is about sixteen of
 * the twenty-seven seconds a group costs — most of it a `networkidle` wait
 * Facebook does not satisfy — and over a hundred groups that is the
 * difference between an hour and twenty minutes.
 */
/* ────────────────────────────── גילוי קבוצות ──────────────────────────────
 *
 * Reads and writes for the discovery screen. None of these talk to Facebook:
 * the machine does that, once, when it is sent a `discover` command, and
 * everything below is about the rows it left behind.
 */

const DISCOVERY_COLUMNS =
  'id, external_id, name, url, image_url, members, privacy, membership, queries, first_seen_at, last_seen_at, target_id, hidden';

/** Every group a given phrase has ever turned up, newest sighting first. */
export async function listDiscovered(query?: string): Promise<DiscoveredGroupRow[]> {
  let q = db().from('social_discovery_groups').select(DISCOVERY_COLUMNS).order('last_seen_at', { ascending: false }).limit(500);
  if (query) {
    /*
     * `contains` on the array column, which the GIN index serves. The phrase
     * is normalised on the way in for the same reason it is normalised on the
     * way out: a chip copied from a Hebrew page carries invisible bidi marks,
     * and an exact match against the raw text would find nothing while looking
     * identical on screen.
     */
    q = q.contains('queries', [normalizeQuery(query)]);
  }
  return unwrap<DiscoveredGroupRow[]>(await q);
}

/**
 * The chips under the search box — what he has looked for before.
 *
 * THE RESERVED PHRASE IS NOT ONE OF THEM, and leaving it in did real damage.
 * The "my own groups" scan files its results under JOINED_QUERY so they share
 * the table, and that row came back here as an ordinary saved search: it
 * appeared as a chip, the screen loaded the newest search into the box on
 * arrival, and Facebook was handed "@joined" to search. It searched it
 * literally. The owner's screen filled with "JAMS Joined Artists Musicians
 * and Singers" and "I Started a Facebook Group But Nobody Joined", offered as
 * groups he belongs to — and because those results were filed under the same
 * reserved phrase, they became the "my groups" list itself.
 *
 * He never typed it. The machinery typed it for him.
 */
export async function listSearches(limit = 12): Promise<DiscoverySearchRow[]> {
  return unwrap<DiscoverySearchRow[]>(
    await db()
      .from('social_discovery_searches')
      .select('id, query, normalized, watching, last_run_at, previous_run_at, last_found')
      .neq('normalized', JOINED_QUERY)
      .order('last_run_at', { ascending: false, nullsFirst: false })
      .limit(limit),
  );
}

/** What the publishing list already knows about the groups a search turns up. */
export interface TargetFacts {
  /** The external ids already in the publishing list. */
  inList: Set<string>;
  /**
   * THE ONES FACEBOOK ITSELF HAS ALREADY REFUSED THIS ACCOUNT.
   *
   * "יש חוסר סנכרון בין הקבוצות, באפליקציה רושם לי שאני חבר בקבוצה הזאת
   *  ובאפליקציה לא" — the discovery row said חבר while Facebook's own page
   * for the same group offered him "הצטרפות לקבוצה".
   *
   * Both halves of that sentence were written by this app, out of two tables
   * that never spoke. Three different places turn a group off the moment
   * Facebook prints "אי אפשר לפרסם" — the nightly group check, a publication
   * that is refused, and leaving a group from inside the app — and all three
   * write it to `social_targets` ONLY. `social_discovery_groups.membership`
   * is written by the search and by the "my groups" scan, and neither of them
   * runs because a publication failed. So the row went on claiming a
   * membership the rest of the app had already stopped believing.
   *
   * This is the cheap half of the answer: the screen stops saying חבר about a
   * group its own publishing list has switched off as left. It costs no extra
   * query — the same read that fills `inList` — and it writes nothing, so a
   * group he switches back on by hand is believed again at once.
   *
   * BOTH COLUMNS, not `last_status` alone. `enabled: false` is written in the
   * same statement by all three, and a group he re-enabled by hand is a
   * decision of his that still carries yesterday's status word.
   */
  refused: Set<string>;
}

/**
 * The external ids already in the publishing list, and what became of them.
 *
 * "אם הקבוצה כבר קיימת ברשימת הקבוצות של מערכת הפרסום — להציג ✓ כבר במערכת."
 * The discovery row's own `target_id` is not enough on its own: a group he
 * added by pasting a link last month has no link to this row, and without
 * this read the screen would offer to add it a second time and the insert
 * would be refused by the unique index with an error he did not earn.
 *
 * Three columns, and only the groups — this runs beside a list of results.
 */
export async function listTargetFacts(): Promise<TargetFacts> {
  const rows = unwrap<{ external_id: string; last_status: string | null; enabled: boolean | null }[]>(
    await db()
      .from('social_targets')
      .select('external_id, last_status, enabled')
      .eq('channel', 'facebook_group')
      .neq('external_id', ''),
  );
  return {
    inList: new Set(rows.map((r) => r.external_id)),
    refused: new Set(rows.filter((r) => r.last_status === 'left' && r.enabled === false).map((r) => r.external_id)),
  };
}

/**
 * THE PICTURES THE PUBLISHING LIST ALREADY HAS, BY GROUP.
 *
 * "בקוביה הסגולה איפה שהאות תכניס לשם את התמונה של הקבוצה (כמו שאתה מושך
 *  מקבוצות שאני מכניס ידני)."
 *
 * He is pointing at a picture this app already holds. A group he added by hand
 * had its page opened once and its cover stored — so for every discovery row
 * marked "במערכת", the picture is sitting in social_targets under the same
 * Facebook id, and the row was drawing a letter beside it.
 *
 * Costs one small read of a table the screen already queries, and nothing else:
 * no Facebook traffic, no storage upload, no worker, and no waiting for the
 * next search. The discovery feature's own picture path still fills in the
 * groups he is NOT in — this is for the ones the app has already met.
 */
export async function listTargetPictures(): Promise<Map<string, string>> {
  const rows = unwrap<{ external_id: string; image_url: string | null }[]>(
    await db()
      .from('social_targets')
      .select('external_id, image_url')
      .eq('channel', 'facebook_group')
      .neq('external_id', '')
      .neq('image_url', ''),
  );
  const out = new Map<string, string>();
  for (const r of rows) if (r.image_url) out.set(r.external_id, r.image_url);
  return out;
}

/** Ask the machine to run a search. The answer arrives as rows, not as text. */
export async function startDiscovery(workerId: string | null, query: string): Promise<{ id: string }> {
  return sendWorkerCommand(workerId, 'discover', { query: query.trim() });
}

/**
 * Ask the machine to read Facebook's own list of the groups this account is
 * in — not a search.
 *
 * "אני רוצה לאחר שאני מצטרף לקבוצות שיהיה אופציה לראות קבוצות שעדיין לא
 *  התווספו למערכת ולהוסיף אותם במכה."
 *
 * It rides the `discover` command with a different source rather than taking a
 * name of its own, so the owner does not have to run another migration: the
 * CHECK on social_worker_commands lists every command by name.
 */
export async function startJoinedScan(workerId: string | null): Promise<{ id: string }> {
  return sendWorkerCommand(workerId, 'discover', { source: 'joined' });
}

/**
 * ASK THE MACHINE TO JOIN THE GROUPS HE TICKED.
 *
 * "תוסיף לי אופציה שאני יכול לסמן את הקבוצות האלה שאני לא נמצא בהם, ושהתוכנה
 *  תפתח קבוצה קבוצה ותצרתף אוטומטי."
 *
 * ADDRESSES AND NOT IDS, because the worker opens them: an id would have to be
 * turned into an address somewhere, and the place that builds a URL a browser
 * will visit with his live session should be the place that can be read for
 * it. The worker checks every one of them again with parseGroupUrl before it
 * opens anything — this list comes from a screen, and a screen is not
 * evidence.
 *
 * A COMMAND OF ITS OWN rather than riding `discover`, which costs one line of
 * SQL: the discover branch is documented "No join, no request, no click", and
 * that sentence is what makes it safe to point at a box the owner types into.
 */
export async function startJoinGroups(workerId: string | null, urls: string[]): Promise<{ id: string }> {
  return sendWorkerCommand(workerId, 'join', { urls: urls.slice(0, 200) });
}

/**
 * OUT OF ONE GROUP, BY ITS ADDRESS AND NOT BY ITS ID.
 *
 * "תוסיף כאן אופציה מהירה לצאת מהקבוצות שכשלו ולא ניתן לפרסם בהן."
 *
 * THE ADDRESS IS THE PAYLOAD BECAUSE THE WORKER HAS TO CHECK IT. An id would
 * travel from this browser to a branch that opens a page in his live Facebook
 * session and presses a button that ends a membership; the worker re-parses
 * this address with parseGroupUrl and finds the row itself, inside its own
 * tenant, so nothing this file sends can name a group the worker would not
 * have found on its own.
 *
 * IT ONLY QUEUES. The leaving happens on his PC, in the browser that is
 * already signed in, and the answer comes back on the command row — which is
 * why the screen that calls this waits for it rather than announcing success.
 */
export async function leaveGroupOnFacebook(workerId: string | null, url: string): Promise<{ id: string }> {
  return sendWorkerCommand(workerId, 'leave', { url });
}

/**
 * ─── THE PUBLISHING CYCLE, FOR THE SCREEN ───────────────────────────
 *
 * A READ, through the same function the engine counts with, so the card and
 * the worker can never compute the state two different ways. `p_count=false`
 * is what makes it a read: it advances nothing, which matters because this
 * runs on every dashboard poll and a counter that moved when somebody looked
 * at it would climb while nothing published.
 *
 * null when v41 has not been run, and the card simply does not draw.
 */
export async function readPublishCycle(): Promise<PublishCycle | null> {
  return cycleTick(db(), false);
}

/**
 * The switch on the card.
 *
 * TURNING IT OFF RELEASES A PAUSE THAT IS ALREADY RUNNING — his decision on
 * 11.11, and the right one: a switch that leaves the queue held for another
 * seven hours is a switch somebody presses twice and then reports as broken.
 * The brief asked for the policy to be stated rather than assumed
 * ("כיבוי המנגנון — התנהגות לפי מדיניות הכיבוי שהוגדרה"), and this is it.
 *
 * TURNING IT ON STARTS A FRESH ROUND rather than resuming a stale count from
 * whenever it was last off. A number the owner never chose is not a ceiling
 * he agreed to.
 *
 * ─── BUT IT STARTS A FRESH ROUND, NOT A FRESH DAY ─────────────────────────
 *
 * This patch used to send `rounds_in_window: 0` and a new `window_started_at`
 * as well, and that turned the switch into an unlimited supply of days.
 *
 * MEASURED AGAINST A REAL POSTGRES, 16.11, with the engine's own constants:
 *
 *   220 published · the day closes · hold runs to the window's end
 *   press OFF  → `rest_until` is cleared; the card says so, by design
 *   press ON   → a brand-new window, rounds spent reset to zero
 *   220 MORE PUBLISHED — 440 inside the same 24 hours, and unbounded:
 *   every further press buys another 220.
 *
 * And this is not an exotic gesture. The hold is the moment the queue stops,
 * the switch is on that same card, and turning it off is advertised two lines
 * below as exactly the remedy — "הפסקה שהייתה בתוקף בוטלה והפרסום חוזר מיד".
 * The owner pressing off and on when publishing stops is the expected use of
 * this control, not a misuse of it. 440 a day sits far above the 210–265 band
 * where every rate limit either account has ever hit landed.
 *
 * So the window is left exactly as it was. `cycle_count` still resets — that
 * is the fresh round, and it is all the sentence above ever promised — while
 * `rounds_in_window` and `window_started_at` stay with the day they belong to.
 * If the day's rounds are already spent, v43's ceiling re-imposes the hold on
 * the next call and nothing publishes until the window really ends. That is
 * the cap doing its job, and the card shows the countdown for it.
 *
 * THE SQL HALF IS REQUIRED for the last round of this: without the v43
 * function, a row with its rounds spent and no hold (which is what
 * off-then-on leaves behind) still lets ONE more round through — 330 rather
 * than 440. The two halves together are what hold it at 220. The migration
 * sits beside the others in supabase/ and is run by hand, like v41 and v42.
 */
export async function setPublishCycleEnabled(on: boolean): Promise<void> {
  const patch = on
    ? { enabled: true, cycle_count: 0, rest_until: null, cycle_started_at: new Date().toISOString() }
    : { enabled: false, rest_until: null };
  /*
   * UPSERT, because the row is created on demand by the counter function and a
   * dashboard that pressed the switch before anything published would
   * otherwise have nothing to update.
   *
   * AND IT SENDS NO tenant_id. "אסור לסמוך על ID שנשלח מה-Frontend בלבד" —
   * the business is stamped by social_publish_cycle_stamp_tenant, the same
   * BEFORE INSERT trigger every other table here carries. That trigger was
   * MISSING from the first version of v41 (the v16 loop that installs it runs
   * over a list this table is not on), so this very call would have failed on
   * the primary key the first time it was pressed. Both the stamp and this
   * exact upsert — column list without tenant_id, conflict inferred after the
   * trigger — are now asserted in worker/test/cycle-db.test.ts §11.
   */
  unwrap(await db().from('social_publish_cycle').upsert(patch as never, { onConflict: 'tenant_id' }));
  await logClientActivity(
    'info',
    on ? 'cycle_enabled' : 'cycle_disabled',
    on
      ? 'מנגנון ההפסקה הופעל — הספירה מתחילה מחדש מאפס.'
      : 'מנגנון ההפסקה כובה — הפסקה שהייתה בתוקף בוטלה והפרסום חוזר מיד.',
  );
}

/**
 * Everything that scan has ever found — AND ONLY WHAT IT CONFIRMED.
 *
 * The bucket alone is not enough. It was, and the owner watched ninety-three
 * groups named things like "joined me" offered to him as his own: a literal
 * search for the reserved phrase had landed in the same bucket, and the card
 * showed whatever was in it.
 *
 * `membership = member` is the second lock and the honest one. readMyGroups
 * sets it on every row it returns, because Facebook's own list of a person's
 * groups IS their membership; nothing a search writes can claim it without
 * the card having said so. Two independent things now have to be true before
 * a group is called his.
 */
export async function listJoined(): Promise<DiscoveredGroupRow[]> {
  const rows = await listDiscovered(JOINED_QUERY);
  /*
   * `hidden` goes out HERE rather than only where the missing list is built,
   * so the card's two numbers count the same set. They did not: the headline
   * counted every row and the list under it skipped the dismissed ones, so
   * dismissing the last missing group turned "מתוך 164 … 1 עוד לא ברשימת
   * הפרסום" into "כל 164 הקבוצות … כבר ברשימת הפרסום" — a sentence about 164
   * groups that was true of 163. On this card a dismissal means "זאת לא קבוצה
   * שלי", so a dismissed row is not one of his groups and is not counted as
   * one.
   */
  return rows.filter((r) => r.membership === 'member' && !r.hidden);
}

/** "לא מעניין אותי" — kept rather than deleted, or the next search brings it back. */
export async function hideDiscovered(id: string, hidden: boolean): Promise<void> {
  unwrap(await db().from('social_discovery_groups').update({ hidden }).eq('id', id));
}

/** Remember a phrase, so the screen can re-run it and say what is new. */
export async function watchSearch(id: string, watching: boolean): Promise<void> {
  unwrap(await db().from('social_discovery_searches').update({ watching }).eq('id', id));
}

/**
 * "הוסף לרשימת הקבוצות שלי" — one discovered group into the publishing list.
 *
 * The link back is written in a SECOND statement, on purpose: the group being
 * in the publishing list is the thing that matters, and a failure to record
 * which discovery row it came from must not undo it. Worst case the row says
 * "כבר במערכת" from listTargetExternalIds instead of from its own column,
 * which is the same sentence on screen.
 */
export async function adoptDiscovered(row: Pick<DiscoveredGroupRow, 'id' | 'url' | 'name'>): Promise<SocialTarget> {
  const target = await addGroup({ url: row.url, name: row.name });
  await db()
    .from('social_discovery_groups')
    .update({ target_id: target.id })
    .eq('id', row.id)
    .then(undefined, () => undefined);
  return target;
}

/**
 * "הוסף לקבוצות שלי" — a selection out of the national catalog into the
 * publishing list, in one statement.
 *
 * ─── WHY NOT addGroup IN A LOOP ───────────────────────────────────────────
 *
 * Because a selection here is sixty groups, and sixty sequential round trips
 * to Supabase is the better part of a minute of a spinner. The rows below are
 * built with exactly the field set addGroup writes — there is a test that
 * fails if the two ever drift (worker/test/catalog.test.ts) — and go up as a
 * single insert.
 *
 * ─── WHAT IS ALREADY THERE IS NOT AN ERROR ────────────────────────────────
 *
 * The owner picks from a catalog of thousands; some of them are groups he
 * added years ago. "הקבוצה הזו כבר קיימת" per row would turn a normal action
 * into a wall of red. So the ids he already has are read first, skipped, and
 * COUNTED — the screen says "12 נוספו · 3 כבר היו" and that is the whole
 * story.
 *
 * ─── AND A COLLISION STILL CANNOT LOSE THE OTHERS ─────────────────────────
 *
 * The read-then-insert above is not a lock: the worker can adopt the same
 * group between the two statements, and then the partial unique index
 * (tenant, channel, external_id) rejects the INSERT — all of it, including
 * the fifty-nine rows that were fine. So a failed batch falls back to one
 * insert per row, where a collision costs only its own row.
 *
 * ─── SELECTING IS NOT PERMISSION TO PUBLISH ───────────────────────────────
 *
 * "בחירת קבוצה אינה מקנה הרשאה לפרסום" — these rows land with
 * permission_status 'browser' and can_api_publish false, which is what every
 * group in this product has: publishing is still the local browser, in groups
 * this account is really a member of, and the worker still finds out per
 * group whether it can post. Nothing here grants anything.
 *
 * ─── AND THE LINK IS PARSED, NOT TRUSTED ──────────────────────────────────
 *
 * This is the bug that was in the first version of this function, caught by
 * re-reading it rather than by a test: it inserted the catalog's `url`
 * verbatim. addGroup has never done that — it runs the link through
 * parseGroupUrl / parseGroupShareUrl and stores the NORMALIZED form and the
 * id that came out of it. The catalog is filled from discovery rows and from
 * other people's target rows, so it can hold a share link
 * (facebook.com/share/g/…) whose group id is not known yet. Inserted raw,
 * that becomes a target the worker cannot publish to and nobody can see why.
 *
 * So the link decides: a row whose url does not parse is not adopted at all
 * and is counted as a failure, and a share link is adopted exactly as the
 * "+ הוסף" field adopts one — pending, for the worker to follow.
 *
 * @returns what happened, and `ids` — the target rows for every group he
 *          picked, the ones that were already there included, so the screen
 *          that opened this can select them.
 */
export async function adoptCatalogGroups(
  rows: Pick<CatalogGroup, 'external_id' | 'url' | 'name' | 'city' | 'category'>[],
): Promise<{ added: number; existed: number; failed: number; ids: string[] }> {
  /* THE ID COMES OUT OF THE LINK, as it does in addGroup — never from the
     catalog column alone. If the two ever disagreed, the link is the thing
     the worker will actually open. */
  const wanted = rows
    .map((r) => ({ row: r, parsed: parseGroupUrl(r.url) ?? parseGroupShareUrl(r.url) }))
    .filter((x): x is { row: (typeof rows)[number]; parsed: { url: string; externalId: string } } => Boolean(x.parsed));
  const unparsed = rows.length - wanted.length;
  if (!wanted.length) return { added: 0, existed: 0, failed: unparsed, ids: [] };

  /* One query, not one per row. `.in()` on sixty ids is one URL and one
     index scan on the same unique index the insert will be checked against. */
  const { data: have } = await db()
    .from('social_targets')
    .select('id, external_id')
    .eq('channel', 'facebook_group')
    .in('external_id', wanted.map((x) => x.parsed.externalId));
  const mine = new Map((have ?? []).map((r: { id: string; external_id: string }) => [r.external_id, r.id]));

  const fresh = wanted.filter((x) => !mine.has(x.parsed.externalId));
  const ids = [...mine.values()];
  if (!fresh.length) return { added: 0, existed: wanted.length, failed: unparsed, ids };

  /* The SAME shape addGroup inserts. Kept in one place here, used by both
     paths below, so the batch and the fallback cannot differ. */
  const rowOf = ({ row, parsed }: (typeof fresh)[number]) => ({
    channel: 'facebook_group',
    external_id: parsed.externalId,
    name: row.name || parsed.externalId,
    url: parsed.url,
    /* The catalog's own city when it has one — it was read off the group's
       page, which is better evidence than a guess from the name. */
    city: row.city || detectCity(row.name || ''),
    ...(row.category ? { category: row.category } : {}),
    notes: '',
    permission_status: 'browser',
    can_api_publish: false,
    enabled: true,
  });

  const { data: inserted, error } = await db().from('social_targets').insert(fresh.map(rowOf)).select('id');
  if (!error) {
    for (const r of (inserted ?? []) as { id: string }[]) ids.push(r.id);
    return { added: fresh.length, existed: wanted.length - fresh.length, failed: unparsed, ids };
  }

  /* The batch was rejected — almost always because something else adopted one
     of these in the last second. Per row, so the rest still land. */
  let added = 0;
  let existed = wanted.length - fresh.length;
  let failed = unparsed;
  for (const x of fresh) {
    const one = await db().from('social_targets').insert(rowOf(x)).select('id');
    /* A COLLISION AND A REFUSAL ARE NOT THE SAME SENTENCE. Counting every
       rejected row as "already in the list" would turn a permissions problem
       into a reassuring number; the duplicate code (23505) is the only one
       that means "someone else has it". */
    if (!one.error) {
      added += 1;
      for (const r of (one.data ?? []) as { id: string }[]) ids.push(r.id);
    } else if (one.error.code === '23505') {
      existed += 1;
      /* It is in the list now, just not ours to have inserted — so the
         screen still gets its id and can select it. */
      const { data: late } = await db()
        .from('social_targets')
        .select('id')
        .eq('channel', 'facebook_group')
        .eq('external_id', x.parsed.externalId)
        .maybeSingle();
      if (late?.id) ids.push(late.id);
    } else {
      failed += 1;
    }
  }
  return { added, existed, failed, ids };
}

export async function requestGroupRefresh(ids?: string[], opts?: { picture?: boolean }): Promise<void> {
  const patch: Record<string, unknown> = { last_synced_at: null };
  if (opts?.picture) patch.image_url = '';
  let q = db().from('social_targets').update(patch).eq('channel', 'facebook_group');
  if (ids?.length) q = q.in('id', ids);
  unwrap(await q);
}

export async function bulkUpdateTargets(
  ids: string[],
  patch: Partial<Pick<SocialTarget, 'enabled' | 'favorite' | 'category' | 'city'>>,
): Promise<void> {
  if (!ids.length) return;
  unwrap(await db().from('social_targets').update(patch).in('id', ids));
}

/**
 * REMOVING A GROUP IS A DECISION, AND גילוי קבוצות HAS TO REMEMBER IT.
 *
 * "ברגע שאני מסיר קבוצה באפליקציה שלי שלא תקפוץ לי בתור אופציה להוספה
 *  לקבוצות שאני כבר חבר בהם."
 *
 * He is right, and until now it did the opposite. The "הקבוצות שלך בפייסבוק"
 * card offers every group he is in that the publishing list does not have — so
 * the moment he removed one, it became a group he is in that the list does not
 * have, and the card offered it straight back. The only way out of that loop
 * was to remove it and then dismiss it, twice, for ever.
 *
 * So a removal marks the discovery row dismissed. `hidden` already means "the
 * owner said no to this one" — it is what the ✕ on the card and "לא רלוונטי"
 * in the search results write — and removing the group from the publishing
 * list says the same thing with a bigger gesture. Reusing it costs him no
 * migration and is reversible from the screen he already has
 * ("הצג קבוצות שהוסתרו").
 *
 * READ BEFORE THE DELETE, because it cannot be read after: `target_id` is a
 * foreign key with ON DELETE SET NULL, so the link this needs is gone the
 * instant the row is. And matched on BOTH sides — the link and the group's own
 * id — because a group added by hand has no link but can still have been found
 * by a search.
 *
 * The dismissal is deliberately second: if it fails, the group is still
 * removed, which is what he asked for. A removal that failed because the
 * discovery table did not take an update would be a worse answer than a card
 * that offers the group again.
 */
async function dismissDiscoveredFor(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const { data } = await db().from('social_targets').select('id, external_id').in('id', ids);
  const externalIds = (data ?? []).map((r) => (r as { external_id: string }).external_id).filter(Boolean);
  await db()
    .from('social_discovery_groups')
    .update({ hidden: true })
    .in('target_id', ids)
    .then(undefined, () => undefined);
  if (externalIds.length) {
    await db()
      .from('social_discovery_groups')
      .update({ hidden: true })
      .in('external_id', externalIds)
      .then(undefined, () => undefined);
  }
}

/**
 * ─── A DELETED GROUP MUST LEAVE THE ROUNDS THAT LISTED IT ─────────────────
 *
 * "לעתיד קבוצות שמחקתי שיזהה אותם ולא יעתקב אליהם בסבב הבא."
 *
 * `social_schedules.target_ids` is a plain uuid[] with no foreign key, so
 * deleting a group left its id in every round that had ever included it.
 * `social_queue.target_id` DOES have one, with ON DELETE CASCADE — the
 * group's queued rows go with it, and every later attempt to plan a new one
 * is refused by the database:
 *
 *     insert or update on table "social_queue"
 *     violates foreign key constraint "social_queue_target_id_fkey"
 *
 * Measured on the owner's live database on 05/11: ten deleted groups across
 * two active rounds, `failed=14` and `failed=6` written to the activity log
 * once a minute, for ever, under a sentence claiming the database could not
 * be reached.
 *
 * AFTER THE DELETE, NEVER BEFORE. If this ran first and the delete then
 * failed, a round would have lost a group that still exists — the one
 * outcome worse than the bug. And it never throws: the owner's action
 * succeeded, the clean-up is housekeeping, and plan.ts skips a stale id
 * anyway (liveTargetIds). Silence here costs a line in the log, not a
 * publication.
 */
async function forgetTargetsInSchedules(ids: string[]): Promise<void> {
  if (!ids.length) return;
  try {
    const rows = unwrap<{ id: string; target_ids: string[] | null }[]>(
      await db().from('social_schedules').select('id, target_ids').overlaps('target_ids', ids),
    );
    const gone = new Set(ids);
    for (const row of rows ?? []) {
      const listed = row.target_ids ?? [];
      const kept = listed.filter((t) => !gone.has(t));
      if (kept.length === listed.length) continue;
      await db().from('social_schedules').update({ target_ids: kept }).eq('id', row.id);
    }
  } catch {
    /* See the note above: plan.ts no longer fails on a stale id. */
  }
}

/**
 * ───── SWITCHING A GROUP OFF TAKES ITS WAITING PUBLICATIONS WITH IT ─────
 *
 * "השהיתי עכשיו את הקבוצות האלה, למה זה לא ירד במספר ב״ממתינים היום״" ·
 * "מהיום כל קבוצה שאני משהה / מסיר זה מוריד אותן אוטומטית מהספירה ומהפרסום
 *  והמספרים צריכים להתעדכן באותו הרגע." — 07.11.2026.
 *
 * THE MEASUREMENT, from his own database at the moment he asked: 284 rows
 * waiting for today, 21 of them belonging to the 21 groups he had switched
 * off ninety seconds earlier. The switch did two of the three things it
 * reads as doing — the planner would stop adding, and rules.ts:252 would
 * refuse each row at claim time — and left the third undone. So the rows sat
 * there being counted until their own instants came round that evening,
 * burning a claim and a "דולג" line each to reach a verdict the owner had
 * already given.
 *
 * SO THE SWITCH DOES ALL THREE NOW, and the third one is this function.
 *
 * IT IS DELIBERATELY IDEMPOTENT. Calling it on a group that is already off
 * is not a mistake to guard against — it is the repair path for every group
 * switched off before this existed, and the only one the owner has.
 *
 * WHAT IT WILL NOT TOUCH, and these are the same two exclusions
 * removeTargetFromQueue() carries, for the same reasons:
 *   • a row whose step is MAYBE_LIVE_STEP — the post may already be on the
 *     page, and cancelling it would hide a publication that happened;
 *   • anything outside CANCELLABLE_STATUSES — published and failed rows are
 *     history, and a row in flight is not ours to re-decide.
 *
 * AND IT DOES NOT UNPLAN. removeTargetFromQueue() takes the group out of the
 * round's target_ids because removing is final; a pause is not. The group
 * stays in the round, liveTargetIds() skips it while it is off, and
 * switching it back on puts it in the next plan with nothing to re-add by
 * hand. That pairing is the whole design: without the planner change this
 * would free the group from targetsAlreadyWaiting and the next pass would
 * queue it straight back.
 */
export async function pauseTargets(ids: string[]): Promise<{ cancelled: number }> {
  if (!ids.length) return { cancelled: 0 };
  unwrap(await db().from('social_targets').update({ enabled: false }).in('id', ids));
  const rows = unwrap<{ id: string }[]>(
    await db()
      .from('social_queue')
      .update({ status: 'skipped', step: '', skip_reason: 'הקבוצה הושהתה' })
      .neq('step', MAYBE_LIVE_STEP)
      .in('target_id', ids)
      .in('status', CANCELLABLE)
      .select('id'),
  );
  if (rows.length) {
    await logClientActivity(
      'info',
      'queue_target_removed',
      `${ids.length === 1 ? 'קבוצה הושהתה' : `${ids.length} קבוצות הושהו`} — ${counted(rows.length, 'פרסום אחד שהמתין בוטל', 'פרסומים שהמתינו בוטלו', 'שני פרסומים שהמתינו בוטלו')}`,
      { targetIds: ids.slice(0, 50), targets: ids.length, cancelled: rows.length },
    );
  }
  return { cancelled: rows.length };
}

export async function bulkDeleteTargets(ids: string[]): Promise<void> {
  if (!ids.length) return;
  await dismissDiscoveredFor(ids);
  unwrap(await db().from('social_targets').delete().in('id', ids));
  await forgetTargetsInSchedules(ids);
}

export async function deleteTarget(id: string): Promise<void> {
  await dismissDiscoveredFor([id]);
  unwrap(await db().from('social_targets').delete().eq('id', id));
  await forgetTargetsInSchedules([id]);
}

export async function getAccount(): Promise<SocialAccount | null> {
  return unwrap<SocialAccount | null>(
    await db().from('social_accounts').select('*').is('revoked_at', null).order('connected_at', { ascending: false }).limit(1).maybeSingle(),
  );
}

/* ------------------------------------------------------------ campaigns */

export async function listCampaigns(): Promise<Campaign[]> {
  return unwrap<Campaign[]>(await db().from('social_campaigns').select('*').order('created_at', { ascending: false }));
}

/**
 * ─── WRITES THE SCHEDULE COLUMNS AND NOTHING ELSE ────────────────────────────
 *
 * saveCampaign() takes `name` because an INSERT needs one, and every caller
 * that only wants to change the schedule has to supply it anyway — from
 * whatever copy of the row it happens to be holding. On a screen whose copy is
 * fresh that is harmless. On one holding a snapshot taken when a sheet opened
 * it is a last-write-wins revert of a field nobody was editing.
 *
 * The queue tuner was doing both at once: writing the whole window from its
 * open-time snapshot (so a start hour or a day chosen on the card in between
 * was restored to what it had been) AND carrying that snapshot's `name`. One
 * control, three unrelated fields quietly rolled back.
 *
 * So the narrow writer exists, and it names the columns it touches. Anything
 * absent from the patch keeps whatever is stored, which is the same rule
 * scheduleColumns() already follows for schedule_end: "אסור למחוק מידע".
 */
export async function saveCampaignSchedule(id: string, patch: Partial<ScheduleFields>): Promise<void> {
  if (!id || !Object.keys(patch).length) return;
  unwrap(await db().from('social_campaigns').update(patch).eq('id', id).select('id').single());
}

export async function saveCampaign(input: Partial<Campaign> & { name: string }): Promise<Campaign> {
  const { id, created_at: _c, ...rest } = input as any;
  if (id) return unwrap<Campaign>(await db().from('social_campaigns').update(rest).eq('id', id).select('*').single());
  return unwrap<Campaign>(await db().from('social_campaigns').insert(rest).select('*').single());
}

/**
 * The run a post's publications belong to, creating it on first launch.
 *
 * A run (social_campaigns) is what "pause this" and "stop this" act on, and
 * what the dashboard scopes its progress card by. Quick publish already opened
 * one per post; scheduling from the editor did not, so a weekly schedule set up
 * there produced queue rows with campaign_id null — they published, but the
 * owner went to "סבבי פרסום" to watch them and found nothing, because there was
 * nothing to find. Both paths now go through here.
 *
 * One run per post, reused on every later launch: that is what makes the
 * progress bar and "פורסם N פעמים" accumulate across rounds instead of
 * resetting. A run the owner STOPPED is finished and is not reused - the next
 * launch opens a fresh one, counting from zero.
 */
/** העמודות שקמפיין חדש מנסה לכתוב, ושמסד שלא עודכן עשוי לא להכיר. */
const OPTIONAL_CAMPAIGN_COLUMNS = ['repeat_enabled', 'repeat_min_hours', 'schedule_gap_seconds', 'schedule_gap_minutes'] as const;

/**
 * קמפיין חדש, עם ברירת המחדל של המוצר כתובה בו במפורש.
 *
 * אותה דיסציפלינה של createSchedule ומאותה סיבה: ניסיון אחד עם העמודות,
 * ואם — ורק אם — מסד הנתונים אומר שהעמודה לא קיימת, ניסיון שני בלעדיהן.
 * לא על כתיבה שנדחתה, לא על חיבור שנפל ולא על טוקן שפג: אלה תשובות אחרות
 * וחייבות להמשיך להיכשל בקול.
 *
 * ונאמר בפעם הבאה שהוא מסתכל, כי מסד בלי העמודות האלה חוזר להתנהגות שבה
 * פוסט לא יוצא פעמיים לאותה קבוצה — וזאת בדיוק ההגבלה שהוא ביקש להסיר.
 */
/**
 * ─── המרווח שסבב חדש נולד איתו ─────────────────────────────────────────────
 *
 *   "לא אמור ליהנות גם 600 שניות, הפרסום צריך לצאת אחד אחרי השני לפי קצב
 *    מהיר בינוני או בטוח לפי מה שבחרתי"   (09.11.2026)
 *
 * schedule_gap_seconds הוא עמודה עם `default 600` במסד. אף מסך לא כותב
 * אותה בלידה, ולכן כל סבב נפתח עם עשר דקות שאף אחד לא בחר — ו-plan.ts:334
 * וגם rules.ts לוקחים max(קצב החשבון, מרווח הסבב), כך שעשר הדקות האלה
 * מנצחות כל מצב פרסום שהוא יבחר. ככה נולדו עשרים שורות עם 600 בטבלה, ואחת
 * מהן מתחה סבב של 90 קבוצות על ארבעה ימים.
 *
 * מהיום העמודה היא מראה של קצב החשבון, לא מקור שמתחרה בו: סבב נולד עם
 * בדיוק מה ש-rules.ts ידרוש ממילא בין שני פרסומים לקבוצה.
 *
 * הקיצוץ הוא כלפי MAX_GAP_SECONDS ובכוונה, לא כלפי MIN: ה-CHECK על העמודה
 * הוא 30..1800, ולכן חשבון איטי מ-1800 חייב קיצוץ אחרת ההוספה נדחית לגמרי
 * ופתיחת סבב נשברת. MAX לא יכול להאיץ שום דבר — max(3900, 1800) = 3900,
 * והחשבון נשאר השער הקובע. MIN היה המספר המהיר ביותר במערכת, ובזמן שהיה
 * מסך שדוחף את העמודה אל קצב החשבון הוא היה מוריד חשבון של 65 דקות ל-30
 * שניות. אותו מסך הוסר בשינוי הזה, ו-MAX בטוח בשני המצבים.
 */
async function bornGapSeconds(): Promise<number> {
  const [limits, browser] = await Promise.all([getLimits(), getBrowserSettings()]);
  return Math.min(MAX_GAP_SECONDS, Math.max(MIN_GAP_SECONDS, effectiveGroupGapSeconds(limits, browser)));
}

async function createRunWithRepeat(name: string): Promise<Campaign> {
  const born = await bornGapSeconds();
  const wanted = {
    name,
    status: 'active' as const,
    repeat_enabled: DEFAULT_CAMPAIGN_REPEAT.enabled,
    repeat_min_hours: DEFAULT_CAMPAIGN_REPEAT.minHours,
    schedule_gap_seconds: born,
    schedule_gap_minutes: gapMinutesFor(born),
  };
  const first = await db().from('social_campaigns').insert(wanted).select('*').single();
  if (!first.error) return first.data as Campaign;

  const missing = OPTIONAL_CAMPAIGN_COLUMNS.filter((c) =>
    isMissingColumnNamed(first.error as { code?: string; message?: string }, c),
  );
  if (!missing.length) return unwrap<Campaign>(first);

  const rest = { ...(wanted as Record<string, unknown>) };
  for (const c of missing) delete rest[c];
  const second = unwrap<Campaign>(await db().from('social_campaigns').insert(rest).select('*').single());
  await logClientActivity(
    'warn',
    'campaign_column_missing',
    `הסבב נפתח, אבל בבסיס הנתונים חסרה העמודה ${missing.join(', ')} — ולכן אותו פוסט לא יֵצא שוב לקבוצה שהוא כבר פורסם אליה. הריצו את supabase/social-latest.sql כדי לאפשר את זה.`,
    { columns: missing, campaignId: second.id },
  );
  return second;
}

export async function ensureRunForPost(post: Pick<Post, 'id' | 'title' | 'campaign_id'>): Promise<string> {
  if (post.campaign_id) {
    const existing = await getCampaign(post.campaign_id);
    if (existing && existing.status !== 'archived') return existing.id;
  }
  /*
   * ─── וְהַמְּתָג, שֶׁלֹּא נִכְתַּב כְּלָל ───────────────────────────────────────
   *
   *   "זה לא מפרסם, זה פשוט מדלג על הפוסטים, כמו שהיה מקודם"
   *   "0 מגבלה"
   *
   * זה נכתב `{ name, status: 'active' }` — שני שדות. repeat_enabled
   * ו-repeat_min_hours נפלו לברירת המחדל של מסד הנתונים, ו-
   * DEFAULT_CAMPAIGN_REPEAT — ההערה שלו אומרת במילים שלה "what a new campaign
   * starts as, AND WHAT GETS WRITTEN" — לא נכתב לאף מקום.
   *
   * ולמה זה בדיוק הסימפטום שלו: rules.ts:629 בודק את המתג לפני המרווח —
   *
   *     if (previous && previous.length > 0) {
   *       if (!repeat.enabled) return { action: 'skip', reason: `הפוסט הזה כבר פורסם ל-"${'$'}{target.name}"` };
   *
   * — אז על פוסט שכבר פורסם ל-252 הקבוצות, מתג כבוי מדלג על כל 252 מיד, לפני
   * שהמרווח נבדק בכלל. v35 אפס את repeat_min_hours ואת כל הרצפות, ולא נגע
   * ב-repeat_enabled אפילו פעם אחת (grep -c repeat_enabled v35.sql → 0). לכן
   * "0 מגבלה" הוריד את המרווח והשאיר את המתג, וכל השקה מחדש פתחה קמפיין חדש
   * שנשען על ברירת מחדל שאיש לא כתב.
   *
   * v31 הופך את ברירת המחדל במסד ל-true, וזה נכון וקיים — אבל ברירת מחדל של
   * מסד נתונים אינה החלטה של המוצר: היא תלויה בכך שקובץ מסוים הורץ, והערך
   * שלפניו היה false. מוצר שמסתמך עליה אומר דבר אחד בקוד ודבר אחר בפועל,
   * בדיוק בנקודה שבה אי אפשר להבדיל בין "הוא כיבה" לבין "אף אחד לא בחר" —
   * מה ש-readRepeat מסביר באריכות ולא יכול לפתור.
   *
   * אז הערכים נכתבים במפורש, וממשיכים להיכתב גם אם העמודות אינן קיימות:
   * PostgREST מסרב לכל הכתיבה כשעמודה אחת חסרה, ולכן כתיבה תמימה הייתה הורגת
   * כל השקה על מסד שלא הריץ v25 — זאת בדיוק התקלה ש-OPTIONAL_SCHEDULE_COLUMNS
   * למעלה הוא הצלקת שלה, אחת-עשרה ימים של השקות שלא הכניסו כלום לתור.
   */
  const run = await createRunWithRepeat(post.title.trim() || 'סבב פרסום');
  unwrap(await db().from('social_posts').update({ campaign_id: run.id }).eq('id', post.id));

  /*
   * Adopt what is already waiting. plan.ts stamps campaign_id from the post at
   * the moment a row is created, so publications queued before the post had a
   * run keep null for ever: they publish on time and stay invisible on the
   * screen built to watch them, with no way to pause or stop them as a group.
   *
   * Only rows that have not finished — a row that already PUBLISHED is its
   * run's history and is never moved. OPEN_STATUSES is waiting + in-flight, so
   * that promise is kept by the filter rather than by remembering it.
   *
   * ─── AND NOT ONLY ORPHANS. THIS IS THE FIX FOR "הסבב נעצר". ─────────────
   *
   * This read said `.is('campaign_id', null)` and its note said "a row
   * belonging to an earlier run is that run's history and is never moved".
   * That is right about a published row and wrong about a WAITING one, and the
   * difference cost the owner a day:
   *
   *   "הוא מדלג ורושם הסבב נעצר למרות שלא עשיתי כלום"
   *
   * He reset a round — which archives it — and launched it again. The relaunch
   * opened a fresh run and repointed the post, so his card correctly read
   * פעיל. But rules.ts:290 reads `item.campaign_id ?? post.campaign_id`: THE
   * ROW'S label wins. So every row still attached to the stopped run was
   * skipped with "הסבב נעצר." as its turn came, one at a time, under a card
   * that said the round was active — and worker/revive.ts handed the failures
   * back for another attempt on every idle tick, each one burning an attempt
   * to write the same skip again. plan.ts:812 swept them in bulk on top.
   *
   * A waiting row has no history to protect: it never published. Left on the
   * stopped run it can never publish either — it is not "that run's history",
   * it is a publication the owner is still expecting. So it comes with him.
   *
   * TWO WRITES, NOT ONE `.or()`. The stranded id reaches us from the browser
   * (PostEditor passes post.campaign_id straight through), and PostgREST's
   * `or=` takes a STRING — interpolating a caller-supplied value into it is a
   * filter-injection surface. `.eq()` and `.is()` are parameterised by
   * supabase-js, so the id never becomes syntax.
   */
  const stranded = post.campaign_id ?? null;
  const orphans = unwrap<{ id: string }[]>(
    await db()
      .from('social_queue')
      .update({ campaign_id: run.id })
      .eq('post_id', post.id)
      .is('campaign_id', null)
      .in('status', OPEN_STATUSES)
      .select('id'),
  );
  /*
   * Only reachable when the run we are leaving is finished or gone: the early
   * return above hands back any run that is still active or paused, so this
   * never moves a row out from under a round that is merely paused — which
   * would be a stop the owner did not ask for.
   */
  const rescued = stranded
    ? unwrap<{ id: string }[]>(
        await db()
          .from('social_queue')
          .update({ campaign_id: run.id })
          .eq('post_id', post.id)
          .eq('campaign_id', stranded)
          .in('status', OPEN_STATUSES)
          .select('id'),
      )
    : [];
  const adopted = [...orphans, ...rescued];
  if (adopted.length) {
    await logClientActivity(
      'info',
      'run_adopted_queue',
      `${adopted.length} פרסומים שכבר המתינו בתור צורפו לסבב "${run.name}"${
        rescued.length ? ` (${rescued.length} מהם נשארו תקועים על סבב שנעצר ולא היו יוצאים)` : ''
      }`,
      {
        campaignId: run.id,
        adopted: adopted.length,
        orphans: orphans.length,
        rescued: rescued.length,
        strandedFrom: stranded,
      },
    );
  }
  return run.id;
}

/**
 * Delete a run — and stop it first.
 *
 * social_queue.campaign_id is `on delete set null` (supabase/social-schema-v2.sql)
 * and social_posts.campaign_id is too, so deleting the row alone used to leave
 * every publication of that run in the queue with a null campaign. rules.ts
 * only consults the campaign when a row HAS one (`if (campaignId)`), so those
 * orphans sailed past the pause/stop check and kept publishing to Facebook for
 * hours — with no run card left anywhere to pause them, because the card was
 * the thing that had just been deleted. The owner deleted a round to stop it
 * and watched it keep going.
 *
 * So delete now does what stop does first: schedules off, everything that has
 * not gone out cancelled (CANCELLABLE — a job already running is left to finish
 * safely), and only then the row itself. Returns how many publications were
 * cancelled, so the screen can say it.
 */
export async function deleteCampaign(id: string): Promise<number> {
  const { data: campaign } = await db().from('social_campaigns').select('name').eq('id', id).maybeSingle();
  const name = (campaign as { name?: string } | null)?.name ?? '';

  const posts = unwrap<{ id: string }[]>(await db().from('social_posts').select('id').eq('campaign_id', id));
  const postIds = posts.map((p) => p.id);
  if (postIds.length) unwrap(await db().from('social_schedules').update({ active: false }).in('post_id', postIds));

  const rows = unwrap<{ id: string }[]>(
    await db()
      .from('social_queue')
      .update({ status: 'skipped', step: '', skip_reason: 'הסבב נמחק' })
      .neq('step', MAYBE_LIVE_STEP)
      .eq('campaign_id', id)
      .in('status', CANCELLABLE)
      .select('id'),
  );

  unwrap(await db().from('social_campaigns').delete().eq('id', id));
  await logClientActivity('warn', 'campaign_deleted', `הסבב "${name}" נמחק — ${rows.length} פרסומים שטרם יצאו בוטלו`, {
    campaignId: id,
    cancelled: rows.length,
  });
  return rows.length;
}

/* ---------------------------------------------------------------- posts */

export async function listPosts(): Promise<Post[]> {
  return unwrap<Post[]>(await db().from('social_posts').select('*').neq('status', 'archived').order('updated_at', { ascending: false }));
}

/**
 * WHAT THE CAMPAIGNS LIST NEEDS TO KNOW ABOUT POSTS, and not a byte more.
 *
 * That screen draws, per campaign: a cover, how many posts the run has, and
 * where "ערוך" goes. Three facts. It got them by calling listPosts() — every
 * non-archived post in the account, `base_text` and all, with no limit — and
 * filtering the result in the browser. An owner with two hundred drafts
 * downloaded two hundred post bodies to draw twenty-five thumbnails, on every
 * visit to the screen.
 *
 * The columns here are exactly the three uses plus the one the ORDER depends
 * on. Same rows, same order, same results on screen; a fraction of the bytes.
 *
 * `campaign_id is not null` is not a narrowing of the result either: the
 * caller matches each row against a campaign id, and a post belonging to no
 * campaign can never match one.
 */
export interface CampaignPostSummary {
  id: string;
  campaign_id: string;
  media: MediaItem[];
  updated_at: string;
  /*
   * ─── AND TWO COLUMNS MORE, SINCE 03.12.2026 ───────────────────────────
   *
   *   "שיהיה ניתן גם לבחור פוסט אחר בתוך הקמפיין"
   *
   * A picker needs something to call each post by. With four columns the
   * only thing that told two posts of one campaign apart was their
   * thumbnail — and two drafts of the same advert share it.
   *
   * `title` and `status` and NOT `base_text`: the body is what made
   * listPosts() expensive on this screen in the first place, the picker
   * labels a row rather than previewing it, and performance.test.ts holds
   * this read to that line by name.
   */
  title: string;
  status: Post['status'];
  /*
   * ─── 03.12.2026 · ועמודה שלא זזה ───────────────────────────────────────
   *
   *   "מתג כיבוי הדלקה לא עובד."
   *
   * This read is ordered by `updated_at`, and social_posts has a BEFORE
   * UPDATE trigger that bumps it (supabase/social-schema.sql:139-142). So
   * every tap of the posts sheet's on/off switch REORDERS the list: the post
   * he switched jumps to the top, the ones switched off jump after it, and
   * the row under his finger becomes a different post. Tapping twice toggles
   * two different posts. That is a switch that does not work.
   *
   * The order itself has to stay — the campaigns screen takes [0] as "the
   * post last worked on", which is what the pencil opens — so the sheet sorts
   * by this instead, and `created_at` is the one column a status write cannot
   * move.
   */
  created_at: string;
}

/*
 * ═══════════ שיוך ימי פרסום לפוסטים של סבב ═══════════════════════════════
 *
 *   "לאפשר למשתמש להגדיר לכל פוסט בנפרד את ימי הפרסום שלו מתוך ימי
 *    הפעילות שנבחרו לסבב. חוק מערכת מחייב: לא ניתן לשייך יותר מפוסט אחד
 *    לאותו יום באותו קמפיין." — 11.12.2026
 *
 * THE RULE LIVES IN THE DATABASE, NOT HERE. social_campaign_post_days has
 * (campaign_id, weekday) as its PRIMARY KEY (supabase/social-latest.sql, and
 * the migration beside it),
 * so a second post on a taken day is refused by Postgres itself. That matters
 * because there is no server between this file and the database: every
 * campaign write in this product goes straight from the browser to Supabase
 * under RLS. A check written here would be a check two phones can both pass.
 *
 * WHAT THIS LAYER ADDS is the SENTENCE. A primary-key violation reads
 * "duplicate key value violates unique constraint"; the owner needs to be
 * told which post already holds the day, which is a second read, taken only
 * when the write has already been refused.
 */

/** One assignment: which post of a campaign owns which weekday. */
export interface CampaignPostDay {
  campaign_id: string;
  /** 0 = ראשון … 6 = שבת — the numbering zonedWeekday() returns. */
  weekday: number;
  post_id: string;
}

/**
 * Every day assignment of one campaign, or of several in one read.
 *
 * EMPTY IS THE ORDINARY ANSWER and it means something precise: nothing is
 * assigned, so the round still behaves exactly as it did before v52 — its
 * live post publishes on every active day. The screen says that in words
 * rather than drawing seven empty rows.
 *
 * It also answers [] on a database where v52 has not been run: PostgREST
 * reports the missing table as an error, and a screen that cannot read
 * assignments has none to show. Nothing about this feature can break a round
 * that is publishing today.
 */
export async function listCampaignPostDays(campaignIds: string[]): Promise<{ days: CampaignPostDay[]; installed: boolean }> {
  const ids = [...new Set(campaignIds.filter(Boolean))];
  if (!ids.length) return { days: [], installed: true };
  const res = await db().from('social_campaign_post_days').select('campaign_id, weekday, post_id').in('campaign_id', ids);
  if (res.error) {
    /*
     * ─── 11.12.2026 (ii) · "לא נותן לסמן ימים" ──────────────────────────
     *
     * 42P01 — the table is not there yet, because the owner has not run the
     * update. This used to answer [] and nothing else, which is
     * indistinguishable from "nothing is assigned": the screen drew seven
     * tappable chips, every tap failed, and the only explanation was a toast
     * that had to be caught in the act.
     *
     * `installed` is that difference, said once, so the sheet can put the
     * sentence ON the screen instead of behind a tap.
     */
    if (/42P01|does not exist|schema cache/i.test(String(res.error.message ?? ''))) return { days: [], installed: false };
    throw friendlyError(res.error);
  }
  return { days: (res.data ?? []) as CampaignPostDay[], installed: true };
}

/**
 * Give a day to a post, or take it back.
 *
 * NEVER STEALS. "אין להעביר יום בין פוסטים באופן אוטומטי. כדי להעביר יום
 * לפוסט אחר, יש להסיר תחילה את השיוך הקיים." So this is an INSERT and not an
 * upsert: a day another post holds is refused, and the refusal names the post
 * that holds it. An upsert here would be a tap that silently moves somebody
 * else's day — the one behaviour the brief forbids outright.
 *
 * CLEARING IS NARROW in the same way: the delete carries post_id, so a stale
 * screen cannot clear a day that has since been given to another post.
 */
export async function setCampaignPostDay(input: {
  campaignId: string;
  postId: string;
  weekday: number;
  on: boolean;
}): Promise<void> {
  const { campaignId, postId, weekday, on } = input;
  if (!campaignId || !postId) throw new Error('חסרים פרטים לשיוך היום.');
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new Error('יום לא תקין.');

  if (!on) {
    const del = await db()
      .from('social_campaign_post_days')
      .delete()
      .eq('campaign_id', campaignId)
      .eq('weekday', weekday)
      .eq('post_id', postId);
    if (del.error) throw friendlyError(del.error);
    return;
  }

  const res = await db().from('social_campaign_post_days').insert({ campaign_id: campaignId, weekday, post_id: postId });
  if (!res.error) return;

  const message = String(res.error.message ?? '');
  if (/42P01|does not exist/i.test(message)) {
    /* ONE FILE, NEVER A VERSION NUMBER. unit.test.ts holds every screen to
       that: the owner runs supabase/social-latest.sql, which carries every
       migration, and a sentence naming "v52" sends him to a file he was
       never told to look for. */
    throw new Error('שיוך ימים לפוסטים דורש עדכון של המסד. הריצו את קובץ העדכון של המערכת ונסו שוב.');
  }
  /* 23505 — somebody already holds the day. WHO is a second read, taken only
     now, because on the ordinary path it is a query nobody needs. */
  if (/23505|duplicate key/i.test(message)) {
    const owner = await db()
      .from('social_campaign_post_days')
      .select('post_id')
      .eq('campaign_id', campaignId)
      .eq('weekday', weekday)
      .maybeSingle();
    const ownerId = (owner.data as { post_id?: string } | null)?.post_id ?? '';
    let name = '';
    if (ownerId) {
      const post = await db().from('social_posts').select('title').eq('id', ownerId).maybeSingle();
      name = String((post.data as { title?: string } | null)?.title ?? '').trim();
    }
    throw new Error(name ? `יום זה כבר משויך לפוסט אחר בקמפיין: "${name}".` : 'יום זה כבר משויך לפוסט אחר בקמפיין.');
  }
  throw friendlyError(res.error);
}

export async function listCampaignPosts(): Promise<CampaignPostSummary[]> {
  return unwrap<CampaignPostSummary[]>(
    await db()
      .from('social_posts')
      .select('id, campaign_id, title, status, media, updated_at, created_at')
      .neq('status', 'archived')
      .not('campaign_id', 'is', null)
      /* The same order listPosts() used, because the caller takes [0] as "the
         post last worked on" — the one "ערוך" opens. */
      .order('updated_at', { ascending: false }),
  );
}

/**
 * The posts of ONE run.
 *
 * The campaign control centre polls every five seconds and used to call
 * listPosts() — every non-archived post in the account, base_text and media
 * included — only to run `.filter((x) => x.campaign_id === id)` on the result
 * and keep, almost always, exactly one of them. An owner with two hundred
 * drafts paid for all of them twelve times a minute for the life of the screen.
 * The filter now happens in Postgres.
 */
/**
 * The most recently edited posts, for the "start from one of mine" picker.
 *
 * Its own read rather than listPosts(), which fetches every non-archived post
 * in the account with base_text and media included, has no limit, and is
 * therefore capped by PostgREST's own row ceiling without saying so. A picker
 * needs a dozen covers; a phone on a metered plan should not download the
 * whole library to draw them.
 */
export async function listRecentPosts(limit = 12): Promise<Post[]> {
  return unwrap<Post[]>(
    await db()
      .from('social_posts')
      .select('id, title, base_text, language, link_url, cta_type, phone, whatsapp_url, media, campaign_id, status, created_at, updated_at')
      .neq('status', 'archived')
      .order('updated_at', { ascending: false })
      .limit(limit),
  );
}

/**
 * ─── כל הספרייה, בשביל הבוחר — ובלי גוף הפוסטים ─────────────────────────
 *
 *   "שכאן יופיעו על כל הפוסטים שיש ומתוכם אני בוחר"        03.12.2026
 *
 * The posts sheet offered listRecentPosts(), which is twelve. Twelve is right
 * for a shortcut above a form — you glance at it and get on with typing — and
 * wrong for the only way in: the thirteenth post was unreachable from the
 * screen that is now supposed to offer all of them.
 *
 * SO: EVERY NON-ARCHIVED POST, AND FOUR COLUMNS. The picker draws a cover and
 * a name and hands back an id; `base_text` is what made listPosts() expensive
 * on this screen in the first place and performance.test.ts holds the
 * campaigns screen to that line by name.
 *
 * AND A CEILING OF OUR OWN, SAID OUT LOUD. Without `.limit()` PostgREST
 * applies its own and says nothing — "a capped number presented as a total"
 * is the fault this codebase has a field for on every other read. This one is
 * high enough that no real library reaches it, and when one does the caller
 * is told rather than quietly shown a shorter library.
 */
export const LIBRARY_COVER_LIMIT = 500;

export interface LibraryCover {
  id: string;
  title: string;
  media: MediaItem[];
  updated_at: string;
}

export async function listLibraryCovers(): Promise<{ posts: LibraryCover[]; truncated: boolean }> {
  const rows = unwrap<LibraryCover[]>(
    await db()
      .from('social_posts')
      .select('id, title, media, updated_at')
      .neq('status', 'archived')
      .order('updated_at', { ascending: false })
      .limit(LIBRARY_COVER_LIMIT + 1),
  );
  const truncated = rows.length > LIBRARY_COVER_LIMIT;
  return { posts: truncated ? rows.slice(0, LIBRARY_COVER_LIMIT) : rows, truncated };
}

export async function listPostsForCampaign(campaignId: string): Promise<Post[]> {
  return unwrap<Post[]>(
    await db().from('social_posts').select('*').eq('campaign_id', campaignId).neq('status', 'archived').order('updated_at', { ascending: false }),
  );
}

export async function getPost(id: string): Promise<Post | null> {
  return unwrap<Post | null>(await db().from('social_posts').select('*').eq('id', id).maybeSingle());
}

export type PostInput = Omit<Post, 'id' | 'created_at' | 'updated_at'> & { id?: string };

export async function savePost(input: PostInput): Promise<Post> {
  const { id, ...rest } = input;
  if (id) return unwrap<Post>(await db().from('social_posts').update(rest).eq('id', id).select('*').single());
  return unwrap<Post>(await db().from('social_posts').insert(rest).select('*').single());
}

/**
 * ─── EDITING THE TEXT HAS TO REACH THE PUBLICATIONS ALREADY WAITING ──────────
 *
 * "שינויים בהגדרות לא מתעדכנים מיידית" — and this is the version of it that
 * actually publishes the wrong thing.
 *
 * The planner FREEZES the rendered text onto each queue row at the moment it
 * creates it (plan.ts), and the worker publishes that snapshot:
 * `item.rendered_text || renderPostText(...)`. So editing a post changed what
 * FUTURE rows would say and nothing about the 292 already in the queue — while
 * the editor answered "הפוסט נשמר." The owner fixes a phone number, a price, a
 * typo, is told it is saved, and the old text goes out for days.
 *
 * Freezing is right, and it is not the bug: the row has to be able to publish
 * without re-deriving anything, and a row that renders at publish time would
 * change under a round that is already going out. What was missing is that an
 * edit never reached the frozen copies.
 *
 * TWO THINGS MOVE TOGETHER OR NEITHER DOES. `dedupe_hash` is derived from the
 * text, and rules.ts uses it to catch the same content going out twice. A row
 * whose text was updated and whose hash was not is a row the duplicate rule can
 * no longer see — so every update writes both, and a hash that cannot be
 * computed (sha256Hex refuses outside a secure context, deliberately, rather
 * than write an empty one) leaves the row ALONE rather than half-updated.
 *
 * ONLY ROWS THAT HAVE NOT STARTED. 'scheduled' and 'paused' — not
 * 'publishing' or 'awaiting_confirmation', where the Post button may already
 * have been pressed; not 'manual_pending', where a person is posting it by hand
 * and may already have the old text in front of them; not 'needs_attention',
 * which can be a row that is probably already live. The status is re-asserted
 * in the UPDATE itself, so a row that starts publishing between the read and
 * the write is not rewritten under the worker.
 */
export const TEXT_EDITABLE_STATUSES: QueueStatus[] = ['scheduled', 'paused'];

/** How many rows one save re-renders. Beyond this the owner is told the rest were left. */
const TEXT_REFRESH_LIMIT = 500;
/** Same width as writeNewInstants' re-stamp: enough to be quick, few enough not to be a burst. */
const TEXT_REFRESH_LANES = 6;

export async function refreshQueuedText(postId: string): Promise<{ updated: number; unchanged: number; truncated: boolean }> {
  const post = await getPost(postId);
  if (!post) return { updated: 0, unchanged: 0, truncated: false };

  const rows = unwrap<{ id: string; target_id: string; variant_id: string | null; rendered_text: string }[]>(
    await db()
      .from('social_queue')
      .select('id, target_id, variant_id, rendered_text')
      .eq('post_id', postId)
      .in('status', TEXT_EDITABLE_STATUSES)
      .order('scheduled_at')
      .limit(TEXT_REFRESH_LIMIT + 1),
  );
  const truncated = rows.length > TEXT_REFRESH_LIMIT;
  const work = truncated ? rows.slice(0, TEXT_REFRESH_LIMIT) : rows;
  if (!work.length) return { updated: 0, unchanged: 0, truncated: false };

  const variants = await listVariants(postId);
  const variantText = new Map(variants.map((v) => [v.id, v.text]));
  const mediaUrls = ((post.media as MediaItem[] | null) ?? []).map((m) => m.url);

  /* What each row should say now. A variant that has since been deleted falls
     back to the base text, which is what the planner itself would write for a
     row with no variant. */
  const planned = work
    .map((row) => {
      const text = renderPostText(post, row.variant_id ? { text: variantText.get(row.variant_id) ?? '' } : null);
      return { row, text };
    })
    .filter((w) => w.text !== w.row.rendered_text);

  let updated = 0;
  for (let i = 0; i < planned.length; i += TEXT_REFRESH_LANES) {
    const wave = planned.slice(i, i + TEXT_REFRESH_LANES);
    const done = await Promise.all(
      wave.map(async ({ row, text }) => {
        const hash = await sha256Hex(dedupeKey(row.target_id, text, mediaUrls));
        const changed = unwrap<{ id: string }[]>(
          await db()
            .from('social_queue')
            .update({ rendered_text: text, dedupe_hash: hash })
            .eq('id', row.id)
            /* Re-asserted: a row the worker claimed in the meantime is its. */
            .in('status', TEXT_EDITABLE_STATUSES)
            .select('id'),
        );
        return changed.length;
      }),
    );
    updated += done.reduce((n, c) => n + c, 0);
  }

  if (updated) {
    await logClientActivity('info', 'queued_text_refreshed', `${updated} פרסומים שממתינים בתור עודכנו לנוסח החדש של הפוסט`, {
      postId,
      updated,
      examined: work.length,
      truncated,
    });
  }
  return { updated, unchanged: work.length - planned.length, truncated };
}

/**
 * Copies a post with its variants — the fastest way to run last month's
 * campaign again, and what "templates" mostly means in practice here.
 * The copy starts as a draft so nothing goes out until it is scheduled.
 */
export async function duplicatePost(id: string, into?: { campaignId: string }): Promise<Post> {
  const source = await getPost(id);
  if (!source) throw new Error('הפוסט לא נמצא.');
  const { id: _id, created_at: _c, updated_at: _u, ...rest } = source;
  /*
   * ─── 03.12.2026 · AND WHERE THE COPY LANDS, WHEN THE CALLER SAYS ───────
   *
   *   "בפוסט פרסום חדש, שיהיה ניתן לבחור רק פוסט מהספרייה הקיימת"
   *
   * `rest` carries the SOURCE's campaign_id, which is right for the library's
   * own "שכפל" — a copy of a round's post belongs to that round — and wrong
   * for "add this library post to the round I am looking at": the copy would
   * be born under somebody else's run.
   *
   * ON THE INSERT, NOT AS A PATCH AFTER IT. A copy written first and
   * re-pointed second sits under the wrong campaign for one round trip, and
   * the campaigns screen polls — so that window is a thumbnail appearing on
   * the wrong card. One write, one truth.
   *
   * STILL A DRAFT either way. "The copy starts as a draft so nothing goes out
   * until it is scheduled" is the rule this function was written around, and
   * adding a post to a round must not start publishing it: that is what
   * "פרסם את זה" is for, and it is a separate, confirmed decision.
   */
  const copy = unwrap<Post>(
    await db()
      .from('social_posts')
      .insert({
        ...rest,
        ...(into ? { campaign_id: into.campaignId } : {}),
        title: `${source.title || 'פוסט'} — עותק`,
        status: 'draft',
      })
      .select('*')
      .single(),
  );
  const variants = await listVariants(id);
  if (variants.length) {
    unwrap(
      await db()
        .from('social_variants')
        .insert(variants.map(({ id: _vid, post_id: _pid, ...v }) => ({ ...v, post_id: copy.id }))),
    );
  }
  return copy;
}

/**
 * Copies a campaign's settings (not its posts) as a fresh active campaign.
 *
 * המרווח לא מועתק. ה-spread של השורה מכניס את schedule_gap_seconds כערך
 * מפורש בהוספה, ולכן לא ברירת מחדל של עמודה ולא UPDATE חד-פעמי במסד יכולים
 * להגיע אליו אחר כך: שכפול של שורה עם 600 היה מייצר את התקלה מחדש, ועשרים
 * מארבעים ואחת השורות החיות נושאות 600. עותק נולד בקצב החשבון, כמו סבב חדש.
 */
export async function duplicateCampaign(id: string): Promise<Campaign> {
  const source = (await listCampaigns()).find((c) => c.id === id);
  if (!source) throw new Error('הסבב לא נמצא.');
  const born = await bornGapSeconds();
  const { id: _id, created_at: _c, ...rest } = source;
  return unwrap<Campaign>(
    await db()
      .from('social_campaigns')
      .insert({
        ...rest,
        name: `${source.name} — עותק`,
        status: 'active',
        schedule_gap_seconds: born,
        schedule_gap_minutes: gapMinutesFor(born),
      })
      .select('*')
      .single(),
  );
}

/**
 * Archive: the post leaves the library, its schedules stop, and every
 * publication that has not gone out yet is cancelled.
 *
 * "Not gone out yet" is CANCELLABLE_STATUSES, not 'scheduled'. It used to be
 * `.eq('status', 'scheduled')`, so manual_pending, needs_attention,
 * awaiting_confirmation and paused rows all survived the archive — they stayed
 * in "דורשים אתכם" on the dashboard for a post that no longer exists in the
 * library, and tapping "אשר" on one published an archived post to Facebook.
 * The dialog has always said "פרסומים שטרם יצאו ידולגו"; this is the write
 * finally matching the promise.
 */
export async function archivePost(id: string): Promise<void> {
  await retirePost(id, { status: 'archived', reason: 'הפוסט הועבר לארכיון' });
}

/**
 * ─── לעצור פוסט: אותן שלוש כתיבות, שני יעדים ─────────────────────────────
 *
 *   "שיהיה אופציה להפעיל רק פרסומת אחת ולהסיר את כל האופציות (לכבות
 *    להדליק)"                                                 03.12.2026
 *
 * Stopping a post is three writes and they have to agree, because `status`
 * ALONE STOPS NOTHING: rules.ts:502 blocks 'archived' and nothing else, and
 * plan.ts walks `social_schedules WHERE active = true` without looking at the
 * post's status at all. A post left 'draft' with a live schedule goes on
 * publishing — a switch that writes only the status is the decorative control
 * this product has a standing rule against.
 *
 * So: the status, the schedules, and every publication that has not left yet.
 * The MAYBE_LIVE_STEP guard stays — a job that may already be on Facebook is
 * left alone — and no terminal row is touched, so "אסור למחוק מידע" holds:
 * nothing here deletes, everything is marked.
 *
 * TWO CALLERS, ONE BODY. The archive is permanent and hides the post from the
 * library; the switch is not, and leaves it in the round at 'draft' so it can
 * be turned back on. Those differ by one word and one sentence, which is
 * exactly the kind of pair that drifts when it is written twice.
 */
async function retirePost(id: string, how: { status: 'archived' | 'draft'; reason: string }): Promise<number> {
  unwrap(await db().from('social_posts').update({ status: how.status }).eq('id', id));
  unwrap(await db().from('social_schedules').update({ active: false }).eq('post_id', id));
  const cancelled = unwrap<{ id: string }[]>(
    await db()
      .from('social_queue')
      .update({ status: 'skipped', step: '', skip_reason: how.reason })
      .neq('step', MAYBE_LIVE_STEP)
      .eq('post_id', id)
      .in('status', CANCELLABLE)
      .select('id'),
  );
  return cancelled.length;
}

/** What the queue row says when the owner turned its post off in the round. */
const TURNED_OFF_REASON = 'הפוסט כובה בסבב';
/** How many waiting publications one swap re-points. Beyond this the owner is told the rest were left. */
const SWAP_ROW_LIMIT = 1000;

/**
 * ─── מדליקים פרסומת אחת, והשאר נכבות ─────────────────────────────────────
 *
 *   "שיהיה אופציה להפעיל רק פרסומת אחת ולהסיר את כל האופציות (לכבות
 *    להדליק)"
 *
 * מתג אחד לכל פוסט בסבב, ורק אחד יכול להיות דלוק. הדלקה מכבה את כל השאר
 * ולוקחת מהם את מה שהמתין — אותן קבוצות, אותם זמנים, תוכן אחר. כיבוי עוצר
 * את הפוסט ומשאיר אותו ברשימה, כדי שאפשר יהיה להדליק אותו בחזרה.
 *
 * ─── למה "כבוי" הוא 'draft' ולא ארכיון ──────────────────────────────────
 *
 * ארכיון הוא לצמיתות: listCampaignPosts מסננת archived החוצה, והפוסט נעלם
 * מהרשימה — כלומר אין לאן לחזור. מתג שלא ניתן להפוך הוא לא מתג.
 * social_posts.status מחזיק שלושה ערכים בלבד (CHECK, supabase/social-schema
 * .sql:134), ולכן 'draft' הוא המילה היחידה שאומרת "בסבב, לא מפרסם" — וזה
 * בדיוק מה שהיא אומרת בכל שאר המוצר.
 *
 * ─── ולמה זה לא יכול להיות כתיבת סטטוס לבדה ─────────────────────────────
 *
 * rules.ts:502 חוסם 'archived' ותו לא, ו-plan.ts הולך על
 * social_schedules WHERE active = true בלי להסתכל על הסטטוס בכלל. פוסט
 * שנשאר 'draft' עם תזמון חי ממשיך לפרסם. retirePost כותב את שלושתם יחד.
 *
 * ─── מה קורה בהדלקה, לפי הסדר ───────────────────────────────────────────
 *
 *   1. קוראים את הפוסט מהשורה — לא סומכים על ID מהפרונט — ודורשים שיהיה
 *      לו מה לפרסם. שכפול ריק נמצא לחיצה אחת מכאן.
 *   2. אוספים את השורות הממתינות של כל הפוסטים האחרים של הסבב. הן
 *      "אותן הקבוצות ואותם הזמנים", ואחרי הכיבוי כבר אין מה לקרוא.
 *   3. מכבים אותם — כולם, לא רק את הראשון. זה מה ש"רק אחת" אומר, וזה גם
 *      מה שמוציא סבב ששני פוסטים שלו חיים מהמצב ש-addTargetsToQueue
 *      מסרב לו.
 *   4. הפוסט הנבחר משויך לסבב ונעשה 'ready'.
 *   5. השורות נבנות מחדש עבורו, אחת לאחת, באותה קבוצה ובאותו רגע.
 *   6. ואם לסבב היה תזמון חוזר — שבועי או מחזורי — הוא מועתק אליו, אחרת
 *      הכיבוי בסעיף 3 היה הורג את החזרה של מחר.
 *
 * fail-closed: קודם מכבים, אחר כך בונים. ההפוך משאיר שני פוסטים חיים
 * באותו סבב, ואז אותה קבוצה מקבלת שני פרסומים — rules.ts מדדה לפי
 * (post_id, target_id) בלבד. כשל באמצע משאיר סבב שלא מפרסם, וזה נראה
 * ומתוקן בלחיצה נוספת.
 */
export async function setCampaignPostLive(input: {
  campaignId: string;
  postId: string;
  live: boolean;
}): Promise<{
  /** Waiting publications that were cancelled — on the posts turned off. */
  retired: number;
  /** Of those, how many were rebuilt for the post turned on. */
  moved: number;
  /** True when the round held more waiting rows than one switch re-points. */
  truncated: boolean;
  /** How many posts were turned off to make room for this one. */
  turnedOff: number;
  schedulesCopied: number;
  /** Repeating schedules of this post that a previous OFF had switched off. */
  schedulesRevived: number;
  keptOwnSchedule: boolean;
}> {
  const { campaignId, postId, live } = input;
  if (!campaignId || !postId) throw new Error('חסרים פרטים להחלפת הפוסט.');

  /* ── כיבוי: עצירה אחת, והפוסט נשאר ברשימה ──────────────────────────── */
  if (!live) {
    const stopped = await retirePost(postId, { status: 'draft', reason: TURNED_OFF_REASON });
    await logClientActivity(
      'info',
      'campaign_post_swapped',
      stopped
        ? 'פוסט בסבב כובה, והפרסומים שלו שהמתינו בתור בוטלו.'
        : 'פוסט בסבב כובה. שום פרסום שלו לא המתין בתור.',
      { campaignId, postId, live: false, retired: stopped },
    );
    return { retired: stopped, moved: 0, truncated: false, turnedOff: 1, schedulesCopied: 0, schedulesRevived: 0, keptOwnSchedule: false };
  }

  /* ── 1. הפוסט שמדליקים, מהשורה עצמה ────────────────────────────────── */
  /*
   * ─── 12.12.2026 · ארבע שאלות בגל אחד, לא ארבעה הלוך-חזור ─────────────
   *
   *   "שאני מפעיל או מכבה את המתג אני רוצה שזה יגיב ישר."
   *
   * המסד ב-ap-northeast-1 והבעלים בישראל: הלוך-חזור אחד הוא כ-350ms, ולכן
   * כל await סדרתי כאן הוא שליש שנייה מול האצבע שלו. ארבע הקריאות האלה
   * שואלות רק על postId ועל campaignId — שניהם ארגומנטים של הפונקציה —
   * ואף אחת מהן לא כותבת, ולכן אף אחת לא יכולה לראות את התוצאה של אחרת.
   * הכתיבה הראשונה עדיין היא לולאת ה-retire למטה, וכל בדיקה שיכולה לסרב
   * להחלפה עדיין רצה לפניה.
   *
   * heldRes אינה כאן, בכוונה. היא נחתכת עם `waiting` כדי להחליט על הוספת
   * שורות לתור, ושם schedule_id הוא NULL — ההערה למטה אומרת ש"המסד לא
   * יכול לסרב לתאום". היא השומר היחיד מפני אותה קבוצה שמקבלת את אותו פוסט
   * פעמיים באותו רגע, והיא נשארת בדיוק איפה ואחרי מה שהיא היום.
   */
  const [to, assignedRead, roundOthersRes, ownSchedules] = await Promise.all([
    getPost(postId),
    listCampaignPostDays([campaignId]),
    db().from('social_posts').select('id').eq('campaign_id', campaignId).neq('id', postId).neq('status', 'archived'),
    listSchedules(postId),
  ]);
  if (!to) throw new Error('הפוסט שביקשתם להחליף אליו לא נמצא.');
  if (to.status === 'archived') throw new Error('הפוסט הזה בארכיון. שחזרו אותו מהארכיון קודם.');
  if (to.campaign_id && to.campaign_id !== campaignId) {
    throw new Error('הפוסט הזה משויך לסבב אחר. שכפלו אותו לתוך הסבב הזה במקום להעביר אותו.');
  }
  const toText = renderPostText(to, null);
  const toMedia = ((to.media as MediaItem[] | null) ?? []).map((m) => m.url);
  if (!toText.trim() && !toMedia.length) {
    throw new Error('לפוסט הזה אין טקסט ואין תמונה. פתחו אותו, כתבו מה מתפרסם, ואז החליפו.');
  }

  /*
   * ─── 11.12.2026 · הבלעדיות עברה מ"פוסט אחד" ל"יום אחד" ─────────────────
   *
   *   "הוא לא נותן להפעיל את כל הפוסטים בקמפיין במקביל"
   *
   * ONE LIVE POST WAS NEVER THE GOAL — it was the only guard this product
   * had against the real hazard: evaluateQueueItem de-duplicates on
   * (post_id, target_id) alone, so two live posts of one round really can
   * send one group two publications on one day.
   *
   * Day assignment is a stronger guard and a narrower one: two posts that own
   * different weekdays cannot collide, because their weekly plans share no
   * day (weeklyPlanFor, proved in rounds.test.ts). So the rule becomes what
   * the brief asked for — "לא ניתן לשייך יותר מפוסט אחד לאותו יום" — and the
   * switch stops being exclusive THE MOMENT the post being turned on owns a
   * day of its own.
   *
   * A POST WITH NO DAYS STILL CLEARS THE ROUND. Without an assignment there
   * is nothing keeping it apart from the others, and the hazard is exactly
   * what it always was. That is also what keeps every existing campaign
   * behaving as it does today.
   */
  const myDays = assignedRead.days.filter((d) => d.post_id === postId);
  const exclusive = myDays.length === 0;

  /* ── 2. כל שאר הפוסטים של הסבב, ומה שממתין להם ─────────────────────── */
  /*
   * ─── 12.12.2026 · הסבב שאין לו תזמון — רגרסיה שלי ────────────────
   *
   * Measured on the owner's live database: all three posts of a round with a
   * post on each weekday came back with ZERO schedule rows — switched on,
   * status 'ready', and nothing that could ever publish them.
   *
   * TWO LISTS, BECAUSE THEY ANSWER TWO DIFFERENT QUESTIONS, and collapsing
   * them into one is what broke it. `roundOthers` is "the rest of the round",
   * and it is where a post with no schedule of its own takes the round's
   * repeating plan from. `others` is "the posts this switch RETIRES", which
   * the day assignments correctly emptied: a post that owns a weekday clears
   * nobody. Gathering the template inside `if (others.length)` tied the first
   * to the second, so the moment the feature worked the template vanished.
   */
  const roundOthers = unwrap<{ id: string }[]>(roundOthersRes).map((r) => r.id);
  const others = exclusive ? roundOthers : [];

  let waiting: {
    target_id: string;
    scheduled_at: string;
    campaign_id: string | null;
    require_confirmation: boolean | null;
  }[] = [];
  let truncated = false;
  const live_schedules: Schedule[] = [];
  if (others.length) {
    const waitingRes = await db()
      .from('social_queue')
      .select('target_id, scheduled_at, campaign_id, require_confirmation')
      .in('post_id', others)
      .neq('step', MAYBE_LIVE_STEP)
      .in('status', CANCELLABLE)
      .order('scheduled_at')
      .limit(SWAP_ROW_LIMIT + 1);
    if (waitingRes.error) throw friendlyError(waitingRes.error);
    const all = (waitingRes.data ?? []) as typeof waiting;
    truncated = all.length > SWAP_ROW_LIMIT;
    waiting = truncated ? all.slice(0, SWAP_ROW_LIMIT) : all;
  }

  /* התזמון החוזר של הסבב, לפני שהכיבוי מכבה אותו. רק weekly/interval
     שורדים עד כאן — plan.ts מכבה now/once/drip ברגע שתכננו.
     מ-roundOthers ולא מ-others: ראה ההערה למעלה. */
  /* גל אחד במקום פנייה לכל פוסט. Promise.all שומר על סדר המערך, ולכן
     live_schedules נבנה באותו סדר בדיוק שהלולאה הסדרתית בנתה אותו. */
  for (const scs of await Promise.all(roundOthers.map((other) => listSchedules(other)))) {
    for (const sc of scs) if (sc.active) live_schedules.push(sc);
  }

  /* משבצות שהפוסט הנדלק כבר תופס — אותה שאלה ש-occupiedSlots שואל
     ב-plan.ts. המפתח הייחודי הוא (schedule_id, target_id, scheduled_at)
     ו-schedule_id כאן NULL, ולכן המסד לא יכול לסרב לתאום. */
  const heldRes = await db()
    .from('social_queue')
    .select('target_id, scheduled_at')
    .eq('post_id', postId)
    .in('status', ['published', ...OPEN_STATUSES] as unknown as string[]);
  if (heldRes.error) throw friendlyError(heldRes.error);
  const slot = (t: string, at: string) => `${t}|${new Date(at).toISOString()}`;
  const held = new Set(((heldRes.data ?? []) as { target_id: string; scheduled_at: string }[]).map((r) => slot(r.target_id, r.scheduled_at)));

  /*
   * ─── וההדלקה חייבת להחזיר את מה שהכיבוי כיבה ───────────────────────────
   *
   *   "מתג כיבוי הדלקה לא עובד."
   *
   * retirePost deactivates EVERY schedule of the post it turns off. Nothing
   * here ever wrote `active: true` back, and the copy below only takes
   * schedules that are still live on the OTHER posts — which, once they have
   * been turned off too, is none. So off-then-on left the round with a post
   * marked 'ready', no schedule and no queue: a switch that moved and a round
   * that published nothing.
   *
   * ONLY THE REPEATING KINDS COME BACK. plan.ts retires 'now', 'once' and
   * 'drip' the moment it has planned them (plan.ts:651-653, plan.ts:1403) —
   * they are spent, and switching one back on would re-plan a round that
   * already went out, at new instants, to the same groups. 'weekly' and
   * 'interval' are the two that are inactive ONLY because the switch turned
   * them off, and they are exactly what "tomorrow" depends on.
   */
  const revivable = ownSchedules.filter((sc) => !sc.active && (sc.mode === 'weekly' || sc.mode === 'interval'));
  const keptOwnSchedule = ownSchedules.some((sc) => sc.active) || revivable.length > 0;

  /* ── 3. מכבים את כל האחרים ──────────────────────────────────────────── */
  let retired = 0;
  let turnedOff = 0;
  for (const other of others) {
    retired += await retirePost(other, { status: 'draft', reason: TURNED_OFF_REASON });
    turnedOff += 1;
  }

  /* ── 4. הפוסט הנבחר שייך לסבב, והוא דלוק ────────────────────────────── */
  unwrap(await db().from('social_posts').update({ campaign_id: campaignId, status: 'ready' }).eq('id', postId));

  /* ── 5. אותן קבוצות, אותם רגעים, תוכן אחר ───────────────────────────── */
  let moved = 0;
  const fresh = waiting.filter((r) => {
    const key = slot(r.target_id, r.scheduled_at);
    if (held.has(key)) return false;
    held.add(key);
    return true;
  });
  if (fresh.length) {
    const rows = await Promise.all(
      fresh.map(async (r) => ({
        schedule_id: null,
        post_id: postId,
        campaign_id: r.campaign_id ?? campaignId,
        variant_id: null,
        target_id: r.target_id,
        scheduled_at: r.scheduled_at,
        status: 'scheduled' as const,
        step: 'pending',
        require_confirmation: Boolean(r.require_confirmation),
        rendered_text: toText,
        dedupe_hash: await sha256Hex(dedupeKey(r.target_id, toText, toMedia)),
      })),
    );
    moved = unwrap<{ id: string }[]>(await db().from('social_queue').insert(rows).select('id')).length;
  }

  /* ── 6. והחזרה של הסבב, אם הייתה ──────────────────────────────────────
     קודם שלו, אם כובתה; ורק אם אין לו — של מי שכובה עכשיו. */
  /*
   * הימים של הפוסט הזה, השעות של הסבב.
   *
   * A schedule revived or copied here used to carry the map it happened to
   * have: the post's own stale one, or — worse — another post's, whose days
   * are by construction NOT this post's. Either way the round could publish
   * the wrong post on a day it does not own, which is the rule the owner set
   * ("כל יום יכול להיות משויך רק לפוסט אחד בסבב") written the only
   * place the planner can read it.
   *
   * THE HOURS COME FROM THE ROUND'S OWN LIVE PLANS and not from the campaign
   * columns, deliberately. `schedule_days` is INERT on a round that publishes
   * every day — shownSchedule() resolves it and weeklyPlanFor() does not — so
   * deriving days from that column is the half-substitution that has already
   * cost this feature twice. What the other posts of the round are actually
   * planned at needs no resolving: it is what the engine will do.
   *
   * AND A POST WITH NO ASSIGNED DAY IS UNTOUCHED. It keeps the map it had,
   * which is every campaign that existed before the day chips.
   */
  const myWeekdays = myDays.map((d) => d.weekday);
  const roundHours = (() => {
    const hours = new Set<string>();
    for (const sc of live_schedules) {
      for (const list of Object.values((sc.weekly ?? {}) as WeeklyPlan)) for (const hm of list ?? []) hours.add(hm);
    }
    return [...hours].sort();
  })();
  const planForMe = (fallback: WeeklyPlan | null | undefined): WeeklyPlan => {
    const was = (fallback ?? {}) as WeeklyPlan;
    if (!myWeekdays.length) return was;
    const hours = roundHours.length ? roundHours : [...new Set(Object.values(was).flat())].sort();
    /* No hour to be had anywhere means there is nothing to narrow, and an
       empty map would sit active planning nothing. Leave it as it was. */
    if (!hours.length) return was;
    const out: WeeklyPlan = {};
    for (const day of myWeekdays) out[String(day)] = [...hours];
    return out;
  };

  let schedulesRevived = 0;
  for (const sc of revivable) {
    const weekly = sc.mode === 'weekly' ? planForMe(sc.weekly) : null;
    unwrap(
      await db()
        .from('social_schedules')
        .update(weekly ? { active: true, weekly } : { active: true })
        .eq('id', sc.id),
    );
    schedulesRevived += 1;
  }
  let schedulesCopied = 0;
  if (!keptOwnSchedule) {
    for (const sc of live_schedules) {
      await createSchedule({
        post_id: postId,
        mode: sc.mode,
        timezone: sc.timezone,
        run_at: sc.run_at,
        weekly: sc.mode === 'weekly' ? planForMe(sc.weekly) : sc.weekly,
        interval_days: sc.interval_days,
        interval_time: sc.interval_time,
        drip_per_day: sc.drip_per_day,
        drip_gap_minutes: sc.drip_gap_minutes,
        drip_gap_seconds: sc.drip_gap_seconds,
        drip_window_start: sc.drip_window_start,
        drip_window_end: sc.drip_window_end,
        target_ids: sc.target_ids,
        variant_strategy: sc.variant_strategy,
        /* מפת הווריאנטים מצביעה על הווריאנטים של הפוסט שכובה, שאינם של זה. */
        variant_map: {},
        require_confirmation: sc.require_confirmation,
      });
      schedulesCopied += 1;
    }
  }

  await logClientActivity(
    'info',
    'campaign_post_swapped',
    swapLogText({ retired, moved, truncated, keptOwnSchedule, schedulesCopied }),
    { campaignId, postId, live: true, retired, moved, truncated, turnedOff, schedulesCopied, schedulesRevived, keptOwnSchedule },
  );

  return { retired, moved, truncated, turnedOff, schedulesCopied, schedulesRevived, keptOwnSchedule };
}

/**
 * The one line the activity feed keeps about a swap.
 *
 * WHOLE SENTENCES, PICKED — not one skeleton with slots in it. The dictionary
 * answers a sentence; a two-slot shape like `§ §` matches almost anything and
 * is the thing that produced "126 Группы ожидают к комментарию" on the
 * dashboard. See the note on the thin shapes in i18n.ts. The numbers travel in
 * `meta`, which the detail sheet shows and nobody translates.
 *
 * ─── AND EVERY ONE OF THEM IS UNDER NINETY CHARACTERS ────────────────────
 *
 * plainMessage() (activity-text.ts:257-261) is what the feed CARD shows, and
 * over 90 characters it cuts the message at its first sentence-ending period.
 * So a long line never reaches the dictionary whole: what the owner sees is
 * the opening sentence alone, and unless THAT exact string is in RU the card
 * stays Hebrew under a translated headline. One of these was 107 characters
 * and did precisely that. The short opening is in the dictionary too, as the
 * belt to this brace, and campaign-posts.test.ts walks all six.
 *
 * EXPORTED for that walk. It is the only way a test can enumerate every
 * sentence this function can produce rather than guess at them.
 */
export function swapLogText(r: {
  retired: number;
  moved: number;
  truncated: boolean;
  keptOwnSchedule: boolean;
  schedulesCopied: number;
}): string {
  if (r.truncated) return 'הסבב מפרסם מעכשיו פוסט אחר. חלק מהפרסומים שהמתינו לא נבנו מחדש — בדקו את התור.';
  if (r.moved && r.keptOwnSchedule) return 'הסבב מפרסם מעכשיו פוסט אחר, באותן הקבוצות ובאותם הזמנים. לפוסט החדש נשמר התזמון שלו.';
  if (r.moved && r.schedulesCopied) return 'הסבב מפרסם מעכשיו פוסט אחר, באותן הקבוצות ובאותם הזמנים, והחזרה של הסבב הועתקה אליו.';
  if (r.moved) return 'הסבב מפרסם מעכשיו פוסט אחר, באותן הקבוצות ובאותם הזמנים.';
  if (r.retired) return 'הסבב מפרסם מעכשיו פוסט אחר. הפרסומים שהמתינו כבר היו שייכים לפוסט החדש, ולכן לא נבנו שוב.';
  return 'הסבב מפרסם מעכשיו פוסט אחר. שום פרסום לא המתין בתור, ולכן לא היה מה להעביר.';
}

export async function listVariants(postId: string): Promise<Variant[]> {
  return unwrap<Variant[]>(await db().from('social_variants').select('*').eq('post_id', postId).order('sort').order('created_at'));
}

export async function saveVariants(postId: string, variants: Partial<Variant>[]): Promise<Variant[]> {
  const client = db();
  const existing = unwrap<{ id: string }[]>(await client.from('social_variants').select('id').eq('post_id', postId));
  const keep = new Set(variants.map((v) => v.id).filter(Boolean));
  const remove = existing.map((v) => v.id).filter((id) => !keep.has(id));
  if (remove.length) unwrap(await client.from('social_variants').delete().in('id', remove));

  // PostgREST needs every row of a bulk write to carry the same keys, so
  // updates (with id) and inserts (without) go in separate statements.
  const rows = variants.map((v, i) => ({
    post_id: postId,
    label: v.label ?? String.fromCharCode(65 + i),
    text: v.text ?? '',
    language: v.language ?? 'he',
    approval: v.approval ?? 'pending',
    sort: i,
    id: v.id,
  }));
  const updates = rows.filter((r) => r.id).map((r) => ({ ...r, id: r.id as string }));
  const inserts = rows.filter((r) => !r.id).map(({ id: _id, ...r }) => r);
  if (updates.length) unwrap(await client.from('social_variants').upsert(updates, { onConflict: 'id' }));
  if (inserts.length) unwrap(await client.from('social_variants').insert(inserts));
  return listVariants(postId);
}

/* ---------------------------------------------------------------- media */

/**
 * What the social-media bucket is allowed to serve, and under which name.
 *
 * The bucket is PUBLIC by design — Meta fetches photos and videos by URL
 * (supabase/social-schema.sql) — so whatever Content-Type is stored is what
 * *.supabase.co serves to anyone with the link. The upload used to pass
 * `file.type` and an extension taken from `file.name`, both of which the caller
 * chooses freely: a programmatic File could store arbitrary bytes as
 * `text/html` under the business's own storage domain, i.e. host a page there.
 *
 * So the type is resolved against this table instead of trusted, and the
 * extension is derived from the resolved type rather than from the file name,
 * which keeps the two agreeing.
 */
const MEDIA_TYPES: Record<string, { ext: string; kind: MediaItem['kind'] }> = {
  'image/jpeg': { ext: 'jpg', kind: 'image' },
  'image/png': { ext: 'png', kind: 'image' },
  'image/gif': { ext: 'gif', kind: 'image' },
  'image/webp': { ext: 'webp', kind: 'image' },
  'image/avif': { ext: 'avif', kind: 'image' },
  'image/bmp': { ext: 'bmp', kind: 'image' },
  'image/tiff': { ext: 'tiff', kind: 'image' },
  'image/heic': { ext: 'heic', kind: 'image' },
  'image/heif': { ext: 'heif', kind: 'image' },
  'video/mp4': { ext: 'mp4', kind: 'video' },
  'video/quicktime': { ext: 'mov', kind: 'video' },
  'video/webm': { ext: 'webm', kind: 'video' },
};

/** Same table, keyed by the extension an iPhone or a camera actually hands us. */
const MEDIA_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

export async function uploadMedia(file: File): Promise<MediaItem> {
  const client = db();
  const declared = (file.type || '').toLowerCase().split(';')[0].trim();
  const nameExt = (file.name.split('.').pop() ?? '').toLowerCase();
  // The browser's own type first, then the file name, and only then a refusal —
  // iOS sometimes hands over an empty type for a photo picked from the library.
  const contentType = MEDIA_TYPES[declared] ? declared : MEDIA_BY_EXT[nameExt];
  const resolved = contentType ? MEDIA_TYPES[contentType] : undefined;
  if (!resolved) {
    // SVG is deliberately absent: it is a document that can carry script, and
    // this bucket is served publicly.
    throw new Error('אפשר להעלות תמונות (JPG, PNG, GIF, WEBP, HEIC) או סרטונים (MP4, MOV, WEBM) בלבד.');
  }
  const path = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.${resolved.ext}`;
  /* A year's cache: the path carries a random UUID, so the bytes at it never
     change — a new image is a new path. Supabase's default is one hour, which
     re-serves every image from storage hourly per viewer; immutable caching
     turns a group avatar or a post cover into a single download that the
     dashboard's pollers then read from cache instead of re-fetching. */
  const { error } = await client.storage
    .from('social-media')
    .upload(path, file, { contentType, upsert: false, cacheControl: '31536000' });
  if (error) throw friendlyError(error);
  const { data } = client.storage.from('social-media').getPublicUrl(path);
  return { kind: resolved.kind, url: data.publicUrl, path, name: file.name };
}

export async function removeMedia(item: MediaItem): Promise<void> {
  if (!item.path) return;
  await db().storage.from('social-media').remove([item.path]);
}

/* ------------------------------------------------------------ schedules */

export type ScheduleInput = Omit<Schedule, 'id' | 'created_at' | 'planned_until' | 'active'>;

/**
 * CHZARA — arm or disarm a round's daily repeat, and the schedule row behind it.
 *
 * "הקמפיין פעיל, אמור לצאת כל יום מ-8 בבוקר עד 22 בלילה כל דקה."
 *
 * TWO WRITES, AND THE SECOND ONE IS THE FEATURE. The two columns on the
 * campaign only tell rules.ts that a repeat is PERMITTED; by themselves they
 * publish nothing, exactly like the window columns beside them. What actually
 * makes a round happen again is a schedule row, and the shape that recurs
 * already exists and is already planned by planQueue(): mode 'weekly' is read
 * on every pass (it is `active = true` and, unlike 'now'/'once'/'drip', never
 * retires itself), slotsFor() produces one occasion per chosen weekday, and
 * plan.ts staggers that occasion's targets apart. Nothing new had to be built
 * for the recurrence; it had to be ASKED FOR.
 *
 * THE DAYS AND THE HOUR ARE HIS, NOT A SECOND SETTING. The weekly plan is built
 * out of the campaign's own `schedule_days` and `schedule_start` — the chips
 * and the hour already on the card. A separate "which days does it repeat on"
 * control would be a second scheduling mechanism, which this product has a
 * standing rule against and has been bitten by once already.
 *
 * THE TARGETS ARE THE ROUND'S OWN, carried from the schedule that launched it.
 * A repeat that quietly published somewhere the round never did would be the
 * worst possible shape for this feature.
 *
 * TURNING IT OFF STOPS THE NEXT ROUND AND NOTHING ELSE. The weekly row is
 * deactivated, so no further occasions are planned; rows already in the queue
 * keep their instants, because "אין לאפס את התור" and because a publication the
 * owner has already been promised is not something a settings change may
 * cancel.
 */
/**
 * WHAT THE SWITCH ACTUALLY MANAGED TO DO.
 *
 * It used to return nothing, and that is how it came to lie. A round that has
 * never been launched has no group list to repeat — the list lives on the
 * schedule row that launched it (social_schedules.target_ids) and nowhere
 * else, because no table links a campaign to its groups. So the loop below
 * skipped it with `continue`... and then wrote "יחזור על עצמו בכל יום פרסום"
 * to the activity log anyway, unconditionally, at the end.
 *
 * The owner turned the switch on, the card drew the full paragraph promising a
 * daily repeat at 19:00, the log confirmed it, and nothing had been armed. He
 * found out by watching a Saturday evening go by with an empty queue.
 *
 * So the caller is told. `armed` is how many posts now have a live weekly row;
 * `needsLaunch` is how many could not be armed because the round has never
 * gone out and therefore has no groups to repeat to.
 */
export interface RepeatResult {
  armed: number;
  needsLaunch: number;
  /**
   * SET WHEN NOTHING WAS ARMED BECAUSE NOTHING COULD BE — see
   * setCampaignRepeat(). 'archived': the round is finished, and arming it
   * would only manufacture publications the engine refuses. 'unknown': we
   * could not read whether it is finished, and guessing wrong in that
   * direction costs a thousand skipped rows.
   *
   * It exists so the toast can stop saying "יחזור על עצמו בכל יום פרסום"
   * over a round that will do no such thing. `armed === 0` alone cannot tell
   * these apart from "never launched", and the screen said the wrong one.
   */
  refused?: 'archived' | 'unknown';
}

/**
 * WHAT TO SAY WHEN THE REPEAT ARMED NOTHING.
 *
 * `armed === 0` had one sentence — "עוד לא יצא אף פעם" — and it is now one of
 * three different facts. Saying the wrong one is not a cosmetic slip: it sends
 * the owner to launch a round that is already launched, or leaves him
 * believing a finished round will publish tomorrow. setCampaignRepeat() tells
 * them apart; this turns that into his words.
 */
export function repeatRefusedText(name: string, refused?: 'archived' | 'unknown'): string | null {
  if (refused === 'archived') {
    return `"${name}" הסתיים, ולכן החזרה היומית לא הופעלה. סבב שהסתיים יכול רק לייצר פרסומים שהמנוע ידלג עליהם — השיקו את הפוסט מחדש כדי לפרסם שוב.`;
  }
  if (refused === 'unknown') {
    return `לא הצלחנו לבדוק אם "${name}" עדיין פעיל, ולכן לא הפעלנו את החזרה היומית. נסו שוב בעוד רגע.`;
  }
  return null;
}

/**
 * ─── THE HOUR HE JUST SET HAS TO REACH THE ROW THAT PUBLISHES ────────────────
 *
 * "אחרי שאני מחזיר לפעילות קמפיין — אם שעה שנקבעה לו בתוך הקמפיין, ואז אני
 *  רוצה לשנות את השעה ב'ערוך מועד' מהדף הראשי, הוא לא מחליף לי את השעה
 *  לתזמון שקבעתי — הוא משאיר את אותו השעה שהיה רשום בקמפיין."
 *
 * TWO RECORDS FOR ONE THING, and the same shape as the groups that reverted
 * overnight. The campaign row holds `schedule_start`; the row the PLANNER
 * actually works from is a social_schedules row with its own `weekly` plan. The
 * hour editor wrote the first and re-armed the second only `if (repeat.enabled)`
 * — the CHZARA switch.
 *
 * But an ACTIVE weekly row can exist with that switch OFF: SchedulePicker's
 * scheduleDraftToInput builds `mode: 'weekly'` straight from the launch, and
 * createSchedule makes it active without touching the campaign's repeat
 * columns. In that state the campaign's hour is a second, ignored record: the
 * planner keeps producing rows at the weekly row's own hour, for ever, and
 * every screen that reads the campaign row shows the hour he chose while the
 * engine uses the one he replaced.
 *
 * SO THE SYNC IS NARROW ON PURPOSE. It re-arms the HOURS of rows that are
 * already active and already weekly. It does not create a row, does not
 * activate one, and does not touch the repeat switch — turning a change of
 * hours into a recurrence nobody asked for is the fault the `if (repeat.enabled)`
 * guard was written to prevent, and it stays prevented.
 *
 * AND IT REFUSES TO WRITE AN EMPTY PLAN. `weekly` is built as one occasion per
 * CHOSEN day, so with no day chosen it is `{}` — an active row with no occasion,
 * which plans nothing for ever. Writing that would silently disarm a round in
 * the middle of a change of hours, so a dayless schedule is reported instead.
 */
export async function syncWeeklyHours(
  campaignId: string,
  /*
   * THE ROUNDS ARGUMENT IS GONE, AND ITS WARNING WITH IT.
   *
   * It used to be required and deliberately not defaulted to [], because a
   * caller that forgot it would silently delete every extra occasion the
   * owner had set. There are no extra occasions any more — סבבים ביום was
   * removed — so the plan is the schedule's own hour and nothing else, and
   * there is no longer anything a caller can forget.
   */
  schedule: CampaignSchedule,
): Promise<{ rearmed: number; skippedNoDay: boolean }> {
  if (!schedule.days.length) return { rearmed: 0, skippedNoDay: true };

  const posts = unwrap<{ id: string }[]>(await db().from('social_posts').select('id').eq('campaign_id', campaignId));
  const postIds = posts.map((p) => p.id);
  if (!postIds.length) return { rearmed: 0, skippedNoDay: false };

  /* ACTIVE and WEEKLY only. A retired row is the record of what was sent, and
     a 'now'/'once'/'drip' row the owner set up himself is not this switch's. */
  const rows = unwrap<{ id: string; post_id: string; weekly: WeeklyPlan | null }[]>(
    await db().from('social_schedules').select('id, post_id, weekly').in('post_id', postIds).eq('mode', 'weekly').eq('active', true),
  );
  if (!rows.length) return { rearmed: 0, skippedNoDay: false };

  /*
   * ─── 11.12.2026 · לכל פוסט הימים שלו ───────────────────────────────────
   *
   *   "מנגנון הפרסום יבחר אוטומטית את הפוסט המשויך ליום הנוכחי... אם לא
   *    משויך פוסט פעיל ליום הנוכחי, לא יתבצע פרסום."
   *
   * THIS LINE IS THE WHOLE OF THAT SENTENCE, and it is why the planner, the
   * queue, the gaps, the ceilings and the pauses are untouched by this
   * feature: social_schedules.weekly is already a PER-POST weekday map and
   * slots.ts already loops over it per post. Until today both writers of that
   * map forced the identical campaign-wide plan onto every post, which is
   * exactly what made the round publish the same post on every day.
   *
   * NO ASSIGNMENTS AT ALL → the campaign-wide plan, unchanged. A round that
   * is publishing right now does not change behaviour the moment v52 lands;
   * it changes when its owner gives a day to a post, and not before.
   */
  const assigned = (await listCampaignPostDays([campaignId])).days;
  const daysOf = new Map<string, number[]>();
  for (const a of assigned) {
    const list = daysOf.get(a.post_id) ?? [];
    list.push(a.weekday);
    daysOf.set(a.post_id, list);
  }
  const byDay = assigned.length > 0;

  /* ONE builder, shared with setCampaignRepeat — see weeklyPlanFor(). The two
     used to hold a copy each, four lines apart, with a comment claiming they
     could not drift; the moment a campaign has more than one occasion a day,
     whichever of them ran last decided how many it had. */
  const planFor = (postId: string) => weeklyPlanFor(schedule, byDay ? (daysOf.get(postId) ?? []) : undefined) as WeeklyPlan;

  const stale = rows.filter((r) => JSON.stringify(r.weekly ?? {}) !== JSON.stringify(planFor(r.post_id)));
  if (!stale.length) return { rearmed: 0, skippedNoDay: false };

  /* ONE UPDATE PER PLAN rather than one per row: a campaign whose posts share
     a plan — which is every campaign with no assignments — is still a single
     write, and the assigned case is at most one write per distinct day set. */
  const groups = new Map<string, string[]>();
  for (const r of stale) {
    const key = JSON.stringify(planFor(r.post_id));
    const ids = groups.get(key) ?? [];
    ids.push(r.id);
    groups.set(key, ids);
  }
  for (const [key, ids] of groups) {
    unwrap(await db().from('social_schedules').update({ weekly: JSON.parse(key) as WeeklyPlan }).in('id', ids));
  }
  await logClientActivity('info', 'weekly_hours_synced', `השעות של ${stale.length} תזמונים פעילים עודכנו לשעה שנקבעה בסבב`, {
    campaignId,
    rearmed: stale.length,
    start: schedule.start,
    byDay,
  });
  return { rearmed: stale.length, skippedNoDay: false };
}

/*
 * ─── סבבים ביום (ריצות) — THE WRITER IS GONE WITH THE CONTROL ────────────
 *
 * "למחוק גם את הסבבים זה מסוכן."
 *
 * saveCampaignRounds() and RoundsColumnMissing lived here. They wrote
 * `schedule_rounds` and rebuilt the weekly plan from it, which is how one
 * campaign came to publish more than once a day. The owner removed the
 * feature after Facebook rate-limited the account, and a writer nothing calls
 * is how a removed feature comes back: the column is still there, so anything
 * that could still fill it is a loaded gun.
 *
 * The COLUMN and every value in it are untouched — "אסור למחוק מידע". They
 * are simply never read and never written again, exactly like `schedule_end`
 * since the closing hour was removed.
 */

export async function setCampaignRepeat(
  /* `schedule_rounds` is in the parameter rather than read back here: arming
     the repeat rebuilds `weekly`, and rebuilding it without the campaign's
     extra occasions would delete them. The callers already hold the whole
     campaign row, so the type simply asks for the field. */
  campaign: Pick<Campaign, 'id' | 'name'> & RoundFields,
  repeat: CampaignRepeat,
  schedule: CampaignSchedule,
  /*
   * ─── THE ACCOUNT'S FLOOR, OR THIS WRITE UNDOES THE SETTING ──────────────
   *
   * repeatColumns() clamps `repeat_min_hours` UP to its floor argument, whose
   * default is the hard-coded twelve. So every caller that omitted this
   * quietly rewrote a two-hour window back to twelve on its way to the
   * database — the owner's "שיניתי לפחות מ-12 שעות ועדין לא נותן לפרסם" in
   * its purest form: the setting was accepted by the screen, accepted by
   * Settings, and then raised back by the one function that saves it.
   *
   * Defaulted, so a caller that genuinely has no settings row behaves exactly
   * as it always has rather than writing an unprotected number.
   */
  floorHours: number = MIN_REPEAT_HOURS,
): Promise<RepeatResult> {
  /*
   * ─── A FINISHED ROUND MAY NOT BE RE-ARMED ────────────────────────────────
   *
   *   "תבדוק אם ה supbase למה הכל דולג עכשיו"
   *
   * 1,085 publications skipped with "הסבב נעצר", and his own database named
   * the cause: the queue row AND the post both point at a campaign whose
   * status is 'archived'. Three minutes before, the bell showed
   * "חזרה יומית הופעלה" several times over.
   *
   * THE LOOP, IN THREE STEPS, ALL OF THEM THIS FILE'S:
   *
   *   1. stopCampaign() archives the run and switches its posts' schedules
   *      off. It deliberately leaves post.campaign_id pointing at the
   *      archived run — that is the run's history and must not be rewritten.
   *   2. THIS function then looked up those same posts BY that campaign_id
   *      and wrote `active: true` back onto their weekly schedules, with no
   *      look at the campaign's status at all. A dead round, publishing again.
   *   3. planQueue stamps each new row with the POST's campaign_id — still
   *      the archived one — and rules.ts correctly refuses every single one:
   *      "הסבב נעצר". The card reads פעיל, because it is drawing a DIFFERENT
   *      campaign row with the same name.
   *
   * So the engine was right all night and the data was wrong, and this is the
   * line that made it wrong. Arming an archived round cannot produce a
   * publication — only rows that are skipped the moment they are looked at.
   *
   * AND IT FAILS CLOSED. A read that could not answer is not permission: the
   * cost of guessing "active" is the thousand rows above, and the cost of
   * guessing "archived" is one toast asking him to press again.
   */
  const status = await db().from('social_campaigns').select('status').eq('id', campaign.id).maybeSingle();
  if (status.error) return { armed: 0, needsLaunch: 0, refused: 'unknown' };
  if ((status.data as { status?: string } | null)?.status === 'archived') {
    await logClientActivity(
      'warn',
      'campaign_repeat_refused',
      `"${campaign.name}" הסתיים, ולכן החזרה היומית לא הופעלה — סבב שהסתיים יכול רק לייצר פרסומים שהמנוע ידלג עליהם`,
      { campaignId: campaign.id },
    );
    return { armed: 0, needsLaunch: 0, refused: 'archived' };
  }

  unwrap(await db().from('social_campaigns').update(repeatColumns(repeat, floorHours)).eq('id', campaign.id));

  /*
   * ─── 03.12.2026 · ורק הפוסטים שדלוקים ─────────────────────────────────
   *
   *   "שיהיה אופציה להפעיל רק פרסומת אחת ולהסיר את כל האופציות."
   *
   * This read took EVERY post of the round and the writes below arm each of
   * them — `active: true` on the weekly rows, and an inserted weekly row for
   * any post that has none. Since the posts sheet gained an on/off switch,
   * 'draft' means "the owner turned this one off", so arming it undoes the
   * switch from a different screen: he leaves one advert on, later changes
   * the round's days or hours, and both posts publish to the same groups
   * again. rules.ts de-duplicates on (post_id, target_id) and would not stop
   * it — a second post has no history of its own.
   *
   * SO: the repeat arms what the round PUBLISHES, which is the 'ready' ones.
   *
   * AND THE OLD BEHAVIOUR IS KEPT WHERE IT WAS THE ONLY BEHAVIOUR. A round
   * whose posts are all 'draft' never had a switch flipped — it was simply
   * never launched — and arming it is what this function has always done for
   * that case. Narrowing that too would be a second change wearing this
   * one's clothes.
   */
  const all = unwrap<{ id: string; status: string }[]>(
    await db().from('social_posts').select('id, status').eq('campaign_id', campaign.id).neq('status', 'archived'),
  );
  const ready = all.filter((p) => p.status === 'ready');
  const posts = ready.length ? ready : all;
  const postIds = posts.map((p) => p.id);
  if (!postIds.length) return { armed: 0, needsLaunch: 0 };

  /* Every weekly row this function has ever armed for this round. Matched on
     the mode as well as the post, so a one-off or a drip the owner set up
     himself is never touched by this switch. */
  const existing = unwrap<{ id: string; post_id: string; target_ids: string[] }[]>(
    await db().from('social_schedules').select('id, post_id, target_ids').in('post_id', postIds).eq('mode', 'weekly'),
  );

  if (!repeat.enabled) {
    if (existing.length) unwrap(await db().from('social_schedules').update({ active: false }).in('id', existing.map((r) => r.id)));
    await logClientActivity('info', 'campaign_repeat_off', `החזרה היומית של "${campaign.name}" כובתה`, { campaignId: campaign.id });
    return { armed: 0, needsLaunch: 0 };
  }

  /*
   * ONE OCCASION PER CHOSEN DAY, AT THE WINDOW'S OPENING HOUR.
   *
   * Not at "now", and not at the hour the owner happened to press the switch:
   * the round is supposed to start when his publishing day starts, and
   * `schedule_start` is where he already said that is. A repeat that began at
   * 21:50 because that is when he turned it on would publish four groups and
   * then defer two hundred to tomorrow.
   */
  /* The same builder syncWeeklyHours uses, and the rounds come off the campaign
     row this function was already handed — so arming the repeat cannot quietly
     flatten a campaign's second round. */
  /*
   * ─── 11.12.2026 · וגם כאן, לכל פוסט הימים שלו ──────────────────────────
   * The second writer of the weekly map. syncWeeklyHours carries the same
   * three lines and the same reasoning; if only one of the two knew about
   * assignments, re-arming the daily repeat would hand every post the whole
   * week back and quietly undo every assignment the owner made.
   */
  const assignedRepeat = (await listCampaignPostDays([campaign.id])).days;
  const repeatDaysOf = new Map<string, number[]>();
  for (const a of assignedRepeat) {
    const list = repeatDaysOf.get(a.post_id) ?? [];
    list.push(a.weekday);
    repeatDaysOf.set(a.post_id, list);
  }
  const repeatByDay = assignedRepeat.length > 0;
  const weeklyFor = (postId: string) =>
    weeklyPlanFor(schedule, repeatByDay ? (repeatDaysOf.get(postId) ?? []) : undefined) as WeeklyPlan;

  let armed = 0;
  let needsLaunch = 0;
  for (const postId of postIds) {
    const weekly = weeklyFor(postId);
    const mine = existing.filter((r) => r.post_id === postId);
    if (mine.length) {
      unwrap(await db().from('social_schedules').update({ mode: 'weekly', weekly, active: true }).in('id', mine.map((r) => r.id)));
      armed += 1;
      continue;
    }
    /*
     * NO WEEKLY ROW YET, so this round was launched once and the targets have
     * to come from the row that launched it. Newest first: a round relaunched
     * to a different list repeats the list it last went out to, which is the
     * one the owner is looking at on the card.
     */
    const source = unwrap<{ target_ids: string[] }[]>(
      await db().from('social_schedules').select('target_ids').eq('post_id', postId).order('created_at', { ascending: false }).limit(1),
    );
    const targetIds = source[0]?.target_ids ?? [];
    /* A round with no targets to repeat is not armed at all. An empty weekly
       row would sit there active for ever, planning nothing, and the card would
       promise a round that could never produce a publication. */
    if (!targetIds.length) {
      needsLaunch += 1;
      continue;
    }
    unwrap(
      await db()
        .from('social_schedules')
        .insert({ post_id: postId, mode: 'weekly', timezone: TIMEZONE, run_at: null, weekly, interval_days: null, interval_time: null, target_ids: targetIds, active: true }),
    );
    armed += 1;
  }

  /*
   * ─── AND THE LOG SAYS WHICH OF THE TWO HAPPENED ─────────────────────────
   *
   * The success line used to be written here unconditionally, below a loop
   * whose every iteration may have skipped. A log that reports an arming that
   * did not happen is worse than no log: it is the one record the owner would
   * check to find out why nothing went out, and it told him everything was
   * fine.
   */
  if (!armed) {
    await logClientActivity(
      'warn',
      'campaign_repeat_needs_launch',
      `החזרה היומית של "${campaign.name}" לא הופעלה — הסבב עוד לא יצא אף פעם, ואין ממה להעתיק את רשימת הקבוצות. השיקו אותו פעם אחת וזה יתחיל לעבוד מעצמו.`,
      { campaignId: campaign.id, needsLaunch },
    );
    return { armed, needsLaunch };
  }
  await logClientActivity(
    'warn',
    'campaign_repeat_on',
    `"${campaign.name}" יחזור על עצמו בכל יום פרסום — אותו פוסט לאותן קבוצות, ${repeatWindowSentence(repeat.minHours)}`,
    { campaignId: campaign.id, minHours: repeat.minHours, armed, needsLaunch },
  );
  return { armed, needsLaunch };
}

/**
 * THE COLUMNS THIS INSERT MAY LOSE AND STILL BE CORRECT.
 *
 * `drip_gap_seconds` is the sub-minute precision added on 12.10.2026, and
 * slots.ts (:35-39) already treats it as optional: absent, the drip falls back
 * to `drip_gap_minutes`, which scheduleInputFor() writes beside it rounded UP.
 * So a launch without it is SLOWER than asked for, never faster — the safe
 * direction for the one number that paces an account.
 */
const OPTIONAL_SCHEDULE_COLUMNS = ['drip_gap_seconds'] as const;

/**
 * A LAUNCH MUST NOT DIE ON A COLUMN THE DATABASE HAS NOT GOT.
 *
 * It did, for eleven days. library.ts has written `drip_gap_seconds` on every
 * launch to more than one group since 12.10.2026, and no .sql file in this
 * repository ever created it — so PostgREST answered PGRST204 ("Could not
 * find the 'drip_gap_seconds' column… in the schema cache"), unwrap() threw,
 * and the launch ended with nothing queued. A round already running kept
 * publishing, because the daily repeat writes no drip_* fields at all, which
 * is exactly why it went unnoticed: the dashboard looked alive and the
 * library filled up with posts that said "טרם פורסם".
 *
 * The column is added by the one file the owner ever runs,
 * supabase/social-latest.sql (and by the numbered migration beside it). This
 * makes the database that has NOT run it work anyway, which is what
 * types.ts:208 has claimed all along. One retry, only for a column on the list above, and only on the
 * errors that mean "that column is not here" — never on a refused write, a
 * dropped connection or an expired token, which are different answers and
 * must keep failing loudly.
 *
 * It says so in the activity log, once per launch, so the owner is told to
 * run the update rather than left on the slower path for ever.
 */
export async function createSchedule(input: ScheduleInput): Promise<Schedule> {
  const first = await db().from('social_schedules').insert({ ...input, active: true }).select('*').single();
  if (!first.error) return first.data as Schedule;

  const missing = OPTIONAL_SCHEDULE_COLUMNS.filter((c) =>
    isMissingColumnNamed(first.error as { code?: string; message?: string }, c),
  );
  if (!missing.length) return unwrap<Schedule>(first);

  const rest = { ...(input as Record<string, unknown>) };
  for (const c of missing) delete rest[c];
  const second = unwrap<Schedule>(
    await db().from('social_schedules').insert({ ...rest, active: true }).select('*').single(),
  );
  await logClientActivity(
    'warn',
    'schedule_column_missing',
    `הפרסום יצא לדרך, אבל בבסיס הנתונים חסרה העמודה ${missing.join(', ')} — ההפרש בין פרסומים יעוגל לדקות שלמות. כדאי להריץ את supabase/social-latest.sql.`,
    { columns: missing },
  );
  return second;
}

/**
 * "That exact column is not here" — as opposed to every other reason a write
 * can fail.
 *
 * Postgres reports an unknown column as 42703 and PostgREST as PGRST204, and
 * both put the column's NAME in the message. Matching the name as well as the
 * code is what stops this retry from quietly dropping a field over an error
 * that was about something else entirely.
 */
function isMissingColumnNamed(error: { code?: string; message?: string } | null, column: string): boolean {
  if (!error) return false;
  const message = error.message ?? '';
  if (!message.includes(column)) return false;
  if (error.code === '42703' || error.code === 'PGRST204') return true;
  return /column .* does not exist|could not find the .* column|schema cache/i.test(message);
}

/**
 * How much of this post is already on its way out.
 *
 * Counts queue rows AND schedules that have not finished planning yet. A
 * schedule is created first and materialised into the queue moments later by
 * the planner, so counting only rows leaves a window where a second launch
 * looks like a first one — and two schedules for one post plan the same
 * targets at the same instants, which is how every group ended up in the queue
 * twice.
 */
export async function hasPendingQueue(postId: string): Promise<number> {
  const [rows, schedules] = await Promise.all([
    // Every row that has not finished, from the single classification — the
    // same set plannedTargets() (plan.ts) treats as blocking. A hand-written
    // ['scheduled','publishing','awaiting_confirmation'] left out
    // manual_pending, needs_attention and paused, so a post whose rows were all
    // parked after a worker hiccup counted as 0 pending: the owner got no
    // "already on its way out" prompt, relaunched, and the planner then skipped
    // every target — a launch that reported success and queued nothing.
    db().from('social_queue').select('id', { count: 'exact', head: true }).eq('post_id', postId).in('status', OPEN_STATUSES),
    // `planned_until is null` is the point: a schedule that has never been
    // materialised is a launch still in flight. A recurring weekly or daily
    // schedule stays active for good — counting those would make every launch
    // of the post look like a repeat and block it behind a prompt.
    db()
      .from('social_schedules')
      .select('id', { count: 'exact', head: true })
      .eq('post_id', postId)
      .eq('active', true)
      .is('planned_until', null),
  ]);
  if (rows.error) throw friendlyError(rows.error);
  if (schedules.error) throw friendlyError(schedules.error);
  return (rows.count ?? 0) || (schedules.count ?? 0);
}

export async function listSchedules(postId?: string): Promise<Schedule[]> {
  let q = db().from('social_schedules').select('*').order('created_at', { ascending: false });
  if (postId) q = q.eq('post_id', postId);
  return unwrap<Schedule[]>(await q);
}

export async function setScheduleActive(id: string, active: boolean): Promise<void> {
  unwrap(await db().from('social_schedules').update({ active }).eq('id', id));
  if (!active) {
    // Same list as every other cancel in this file — see archivePost(). A row
    // parked on manual_pending / needs_attention / awaiting_confirmation has
    // not gone out either, and leaving it behind kept an owner being asked to
    // finish publications for a schedule they had just switched off.
    unwrap(
      await db()
        .from('social_queue')
        .update({ status: 'skipped', step: '', skip_reason: 'התזמון בוטל' })
        .neq('step', MAYBE_LIVE_STEP)
        .eq('schedule_id', id)
        .in('status', CANCELLABLE),
    );
  }
}

/* ---------------------------------------------------------------- queue */

export interface QueueRow extends QueueItem {
  target: Pick<SocialTarget, 'id' | 'name' | 'channel' | 'url' | 'image_url'> | null;
  post: Pick<Post, 'id' | 'title' | 'media' | 'link_url'> | null;
  variant: Pick<Variant, 'id' | 'label'> | null;
}

const QUEUE_SELECT =
  '*, target:social_targets(id,name,channel,url,image_url), post:social_posts(id,title,media,link_url), variant:social_variants(id,label)';

/*
 * THE SAME ROW WITHOUT `rendered_text` — and that one column is why this
 * exists.
 *
 * rendered_text is the ENTIRE published post, stored per queue row. `*` carries
 * it, and the live board polls `*` every four seconds for up to two hundred
 * rows, on a phone, while the only place the text is ever shown is one row a
 * person has tapped open (PublicationItem, behind `open`). So every tick shipped
 * two hundred full post bodies to draw a list that shows a name, a time and a
 * status — the single biggest source of Supabase egress in this app, and the
 * thing that put a free project over its 5GB cap with two users.
 *
 * Columns are listed explicitly (PostgREST has no "all but one") straight off
 * QueueItem, minus rendered_text. The three joins are identical to QUEUE_SELECT,
 * so every consumer that reads a joined target/post/variant is unaffected; only
 * the body is gone, and PublicationItem fetches it on demand when a row opens.
 */
const QUEUE_SELECT_LITE =
  'id, schedule_id, post_id, variant_id, target_id, scheduled_at, status, attempts, dedupe_hash, external_post_id, permalink, error, skip_reason, claimed_at, published_at, updated_at, step, step_at, worker_id, screenshot_path, require_confirmation, confirmed_at, campaign_id, method, metrics_seen, metrics_views, metrics_reactions, target:social_targets(id,name,channel,url,image_url), post:social_posts(id,title,media,link_url), variant:social_variants(id,label)';

/**
 * `order` matters more than it looks: the limit is applied AFTER the sort, so
 * a descending read with a limit returns the FURTHEST-OUT rows. The dashboard
 * asked for 40 rows to show "the next publications" and got the last 40 in the
 * queue — the soonest ones were not in the array at all. Callers that want
 * what happens next pass 'asc'; the history, which wants the newest first,
 * keeps the default.
 */
/**
 * A queue row with only what a TIMELINE ROW DRAWS — and it is a fraction of
 * one.
 *
 * QUEUE_SELECT is `*` plus three joins, and `*` on social_queue carries
 * rendered_text: the entire published post, per row. On a day of two hundred
 * publications that is two hundred copies of the post body, plus every
 * error, skip_reason, screenshot path, comment note and metrics column, plus
 * the joined post's whole media array — fetched every thirty seconds, on a
 * metered Israeli mobile plan, to draw a name, a time and a coloured dot.
 *
 * That cost is why the dashboard's strip was capped at six and why raising
 * the cap looked expensive. It was expensive because of what each row
 * weighed, not because of how many there were.
 */
/*
 * ─── 13.12.2026 · AND THE ADDRESS OF THE POST ITSELF ──────────────────────
 *
 *   "ובתור פרסומים של הקבוצה שכבר התפרסם שאני לוחץ שיביא אותי לפוסט שפירסם
 *    בפייסבוק"
 *
 * `permalink` is the one column that answers that, and it is a short URL —
 * roughly 60 bytes on a row this select was deliberately keeping light. The
 * paragraph above is about `*` dragging rendered_text, every error and the
 * joined post's whole media array behind it; one varchar is not that, and
 * without it the dashboard's finished rows can only ever lead back to a list
 * of themselves.
 *
 * It is null on a row that failed, on one that was skipped, and on a
 * publication old enough to predate the column — so every reader of it has to
 * have a fallback, and LiveFlow's is the history screen these rows already
 * opened.
 */
const TIMELINE_SELECT =
  'id, status, scheduled_at, published_at, updated_at, skip_reason, permalink, target:social_targets(id,name,channel,image_url)';

export type TimelineRow = Pick<QueueRow, 'id' | 'status' | 'scheduled_at' | 'published_at' | 'updated_at' | 'skip_reason' | 'permalink' | 'target'>;

/**
 * Today's finished publications, for the dashboard's rail.
 *
 * ─── מתי זה קרה, ולא מתי זה היה אמור לקרות ──────────────────────────────
 *
 *   "הוא מדלג ורושם הסבב נעצר למרות שלא עשיתי כלום"
 *
 * This read was bounded and ordered by `scheduled_at`, and that is the whole
 * of why he spent a day believing something was still cancelling his queue.
 *
 * One press of "סיים ואפס" cancels every not-yet-started row of the round in
 * a single UPDATE, and the planner's horizon is 48 hours (HORIZON_HOURS), so
 * at a 30-second gap that one press marks rows whose `scheduled_at` runs two
 * at a minute across the next two days. Nothing records WHEN they were
 * cancelled on any column this read selected: `published_at` stays null on a
 * skipped row, and `scheduled_at` still says tomorrow.
 *
 * So the rail HID each of those rows until the clock reached its planned
 * minute — `.lte('scheduled_at', now)` — and then showed it, stamped at that
 * minute, as if it had just been skipped. One every thirty seconds, through
 * the night and through the next day, each reading "הסבב נעצר", from an
 * action he took hours earlier and had every reason to consider finished.
 *
 * `updated_at` is the honest instant and it already exists: the trigger
 * social_queue_set_updated_at has maintained it since the beginning (see
 * failuresSince, which has read it for exactly this reason — "a row records
 * WHEN it failed only through the trigger that stamps every update"). Bounded
 * and ordered by it, the past-bound stops being a workaround for the wrong
 * column: a row cannot have FINISHED in the future, so "today, up to now" is
 * simply true of it.
 *
 * `skip_reason` rides along because the rail has the reason in hand and was
 * printing a bare "דולג" over rows whose reason was the answer to his
 * question.
 *
 * Ordered DESCENDING and bounded to the past for the reason listQueue's
 * caller was: unbounded, those future slots sort to the top and take every
 * place. The component turns the result round to run forwards in time.
 */
export async function listTimelineDone(opts: { since: string; until: string; limit?: number }): Promise<TimelineRow[]> {
  const res = await db()
    .from('social_queue')
    .select(TIMELINE_SELECT)
    .in('status', TERMINAL_STATUSES)
    .gte('updated_at', opts.since)
    .lte('updated_at', opts.until)
    .order('updated_at', { ascending: false })
    .limit(opts.limit ?? 500);
  if (res.error) throw friendlyError(res.error);
  return (res.data ?? []) as unknown as TimelineRow[];
}

export async function listQueue(
  opts: {
    status?: QueueItem['status'][];
    since?: string;
    until?: string;
    limit?: number;
    order?: 'asc' | 'desc';
    withText?: boolean;
    /**
     * ONE ROUND'S ROWS, for the badge that now leads here.
     *
     * "בריבוע של דורש טיפול / הסתיים עם כשלים... זה יביא אותי לעמוד של
     *  הכשלים." The history screen could narrow by outcome, by window and by
     *  method, but never by RUN — so a badge counting eleven failures on one
     *  round could only open every round's failures at once, and the owner
     *  was left matching names by eye.
     */
    campaignId?: string;
  } = {},
): Promise<QueueRow[]> {
  /* Lean by default: only the history screen, which SEARCHES the body text
     client-side, asks for it (withText). Everyone else draws collapsed rows
     and fetches a body only when one is opened. */
  let q = db()
    .from('social_queue')
    .select(opts.withText ? QUEUE_SELECT : QUEUE_SELECT_LITE)
    .order('scheduled_at', { ascending: opts.order === 'asc' })
    .limit(opts.limit ?? 200);
  if (opts.status?.length) q = q.in('status', opts.status);
  if (opts.campaignId) q = q.eq('campaign_id', opts.campaignId);
  if (opts.since) q = q.gte('scheduled_at', opts.since);
  if (opts.until) q = q.lte('scheduled_at', opts.until);
  return unwrap<QueueRow[]>(await q);
}


export async function getQueueItem(id: string): Promise<QueueRow | null> {
  return unwrap<QueueRow | null>(await db().from('social_queue').select(QUEUE_SELECT).eq('id', id).maybeSingle());
}

export async function nextScheduled(): Promise<QueueRow | null> {
  return unwrap<QueueRow | null>(
    await db().from('social_queue').select(QUEUE_SELECT).eq('status', 'scheduled').order('scheduled_at').limit(1).maybeSingle(),
  );
}

export async function updateQueueItem(id: string, patch: Partial<QueueItem>): Promise<void> {
  unwrap(await db().from('social_queue').update(patch).eq('id', id));
}

/**
 * Retry and cancel both name the statuses they are allowed to act on, so a
 * stale screen (or a second tap while the first request is in flight) can
 * never move a row that has since started publishing or already published.
 * The write simply matches nothing and the caller reloads the real state.
 */
const RETRYABLE: QueueItem['status'][] = ['failed', 'skipped', 'needs_attention', 'scheduled', 'paused'];
/**
 * One list for one row and for the whole queue, straight from status.ts, so
 * the number in a confirmation dialog is the number the write delivers. It
 * used to differ in both directions at once: the dialog counted manual_pending
 * (which the write could not touch) and the write cancelled awaiting_confirmation
 * and paused (which the dialog never counted).
 */
const CANCELLABLE: QueueItem['status'][] = CANCELLABLE_STATUSES;

async function guardedUpdate(id: string, allowed: QueueItem['status'][], patch: Partial<QueueItem>): Promise<boolean> {
  const rows = unwrap<{ id: string }[]>(await db().from('social_queue').update(patch).eq('id', id).in('status', allowed).select('id'));
  return rows.length > 0;
}

/**
 * "נסה שוב": the row goes back to the front of the queue as if it had never
 * run.
 *
 * `attempts: 0` and `confirmed_at: null` are part of that, and both were
 * missing:
 *
 *   • attempts — rules.ts skips permanently once `attempts > 40` ("נדחה יותר
 *     מדי פעמים בגלל מרווח הזמן בין פרסומים"), and the local worker stops
 *     retrying a pre-submit failure at 3. A row retried by hand carried its old
 *     counter, so the very next claim skipped or failed it again with the same
 *     sentence, and there was no way to recover it from the screen at all.
 *   • confirmed_at — the worker's confirmation gate polls this column, so a
 *     stale stamp from a PREVIOUS round made the next "stop and ask me before
 *     the Post click" return 'confirmed' on its first poll, without asking.
 *
 * Both are per-attempt state; a retry is a new attempt.
 */
export async function retryQueueItem(id: string): Promise<boolean> {
  return guardedUpdate(id, RETRYABLE, {
    status: 'scheduled',
    step: 'pending',
    scheduled_at: new Date().toISOString(),
    error: null,
    skip_reason: null,
    attempts: 0,
    confirmed_at: null,
  });
}

export async function cancelQueueItem(id: string): Promise<boolean> {
  return guardedUpdate(id, CANCELLABLE, { status: 'skipped', step: '', skip_reason: 'בוטל ידנית' });
}

/**
 * Releases a publication the worker has parked at "ready to publish".
 *
 * Guarded like retry and cancel, and for the same reason: this button sits in a
 * list the dashboard refreshes every four seconds, so by the time it is tapped
 * the row may already be publishing, published or cancelled — and this was the
 * one queue write in the file that went through updateQueueItem() with no
 * status filter, so a second tap (or a tap on a stale row) stamped confirmed_at
 * onto whatever was there. Returns false when the row was no longer waiting for
 * an answer, so the screen can reload instead of reporting an approval that
 * approved nothing.
 */
export async function confirmQueueItem(id: string): Promise<boolean> {
  return guardedUpdate(id, ['awaiting_confirmation'], { confirmed_at: new Date().toISOString() });
}

/** Rows a browser worker parked because Facebook asked for a human. */
export async function resumeNeedsAttention(postId?: string): Promise<number> {
  // attempts and confirmed_at are cleared for the same reason retryQueueItem()
  // clears them — this is a fresh attempt, and a confirmation stamp left over
  // from the previous one would let the worker skip asking.
  let q = db()
    .from('social_queue')
    .update({ status: 'scheduled', step: 'pending', error: null, scheduled_at: new Date().toISOString(), attempts: 0, confirmed_at: null })
    .eq('status', 'needs_attention')
    /*
     * EXCEPT THE ROWS WHOSE POST MAY ALREADY BE ON FACEBOOK.
     *
     * The worker writes `step: 'submitted'` when it parks a row at or past
     * the final click — see the note in worker/social-worker.ts. Those rows
     * are the one case where re-running is not a retry but a second post to
     * the same group, and rules.ts cannot catch it: both of its duplicate
     * guards count rows with `status = 'published'`, and a parked row is
     * `needs_attention`. The publication happened; nothing in the database
     * says so.
     *
     * This button is "המשך סבב" — a secondary control with no confirmation
     * and no count, pressed after clearing a Facebook checkpoint. It must not
     * be able to repost. The owner's way back for these rows is the per-row
     * "נסה שוב", pressed while looking at that row and its screenshot.
     *
     * THROUGH THE CONSTANT, not the literal it used to be. This exclusion
     * lived here alone and the seven bulk cancels did not have it — so the
     * step's meaning was written down in one function and ignored in seven,
     * and the drift was towards double-posting. MAYBE_LIVE_STEP (./status) is
     * now the one place that says which step means "may already be live", and
     * worker/test/maybe-live.test.ts refuses a literal here for exactly that
     * reason: a literal is how a rule gets fixed in one place and left broken
     * everywhere else.
     */
    .neq('step', MAYBE_LIVE_STEP);
  if (postId) q = q.eq('post_id', postId);
  const rows = unwrap<{ id: string }[]>(await q.select('id'));
  return rows.length;
}

/** Live view: everything that is in flight or finished recently, for the progress board. */
export async function listLiveQueue(): Promise<QueueRow[]> {
  const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
  return unwrap<QueueRow[]>(
    await db()
      .from('social_queue')
      .select(QUEUE_SELECT_LITE)
      // Every open row (status.ts), not a hand-written subset: manual_pending
      // was missing, so the board's "דורשים אתכם" section — whose whole point
      // is "nothing moves until you act" — could never show one.
      .or(`status.in.(${OPEN_STATUSES.join(',')}),and(status.in.(published,failed),updated_at.gte.${since})`)
      .order('scheduled_at', { ascending: true })
      .limit(200),
  );
}

/**
 * Pause leaves the queue exactly as it is — the rules engine returns
 * "wait" for a paused campaign, so every scheduled row keeps its slot and
 * resume picks up from the same place. Nothing is deleted either way.
 */
export async function pauseCampaign(id: string, paused: boolean): Promise<void> {
  const { data: campaign } = await db().from('social_campaigns').select('name').eq('id', id).maybeSingle();
  unwrap(await db().from('social_campaigns').update({ status: paused ? 'paused' : 'active', archived_at: null }).eq('id', id));
  await logClientActivity(
    'info',
    paused ? 'campaign_paused' : 'campaign_resumed',
    `הסבב "${campaign?.name ?? ''}" ${paused ? 'הושהה' : 'חזר לפעול'}`,
    { campaignId: id },
  );
}

/**
 * Stop: nothing new starts, every row that has not begun is cancelled, and a
 * job already running is left to finish safely. Publications that already
 * happened stay in the history — stop never rewrites the past.
 */
export async function stopCampaign(id: string): Promise<number> {
  const { data: campaign } = await db().from('social_campaigns').select('name').eq('id', id).maybeSingle();
  unwrap(await db().from('social_campaigns').update({ status: 'archived', archived_at: new Date().toISOString() }).eq('id', id));
  const posts = unwrap<{ id: string }[]>(await db().from('social_posts').select('id').eq('campaign_id', id));
  const postIds = posts.map((p) => p.id);
  if (postIds.length) unwrap(await db().from('social_schedules').update({ active: false }).in('post_id', postIds));
  const rows = unwrap<{ id: string }[]>(
    await db()
      .from('social_queue')
      .update({ status: 'skipped', step: '', skip_reason: 'הסבב נעצר' })
      .neq('step', MAYBE_LIVE_STEP)
      .eq('campaign_id', id)
      .in('status', CANCELLABLE)
      .select('id'),
  );
  await logClientActivity('warn', 'campaign_stopped', `הסבב "${campaign?.name ?? ''}" נעצר — ${rows.length} פרסומים שטרם התחילו בוטלו`, {
    campaignId: id,
    cancelled: rows.length,
  });
  return rows.length;
}

/** Re-opens a stopped campaign for editing; it does not resurrect cancelled rows. */
export async function reopenCampaign(id: string): Promise<void> {
  unwrap(await db().from('social_campaigns').update({ status: 'active', archived_at: null }).eq('id', id));
}

/**
 * ─── WHICH PUBLICATIONS A COMMENT IS ABOUT ───────────────────────────────
 *
 * "שאני רוצה להוסיף תגובה מהירה הוא לא נותן להוסיף תגובה לא רק לפוסט שבחרתי
 *  אלא ל-224 פרסומים."
 *
 * He is right, and it was not a bug — it was the design, and the design was
 * wrong. This write matched `campaign_id = X and status = 'published'` with no
 * date bound and no round bound, so pressing it put a comment under every post
 * the round had published SINCE THE DAY IT WAS CREATED. On his account that is
 * 224 posts, the oldest of them weeks old, each comment going out under his own
 * name into a real group with no way to take it back.
 *
 * The card he pressed it from says "132 קבוצות", which is a third number again
 * — distinct groups, not publications — so nothing on screen ever named the
 * set the button would touch.
 *
 * SO THE SCOPE IS RESOLVED FIRST, SHOWN, AND THEN HANDED TO THE WRITE. The
 * screen reads this, prints its `count`, and passes the same object back; the
 * write touches exactly the rows the number described. Resolving it inside the
 * write instead would have been shorter and would have let a run that started
 * while the sheet was open silently move the target.
 *
 * WHAT A RUN IS. The round's own 'HH:MM' (social_queue.round_at, written by
 * plan.ts when the row was created) together with the local day that row was
 * SCHEDULED for. Scheduled and not published, because a run that starts at
 * 23:50 and finishes after midnight is one run, and the day it went out in is
 * an accident of pacing.
 *
 * ROWS WITH NO ROUND ARE THE WHOLE DAY. That is every row created before v30
 * and every row on a database that has not run social-latest.sql — and it is
 * right, because a campaign with one occasion a day has only ever had one run
 * a day. progressByRound() folds the same '' key into round one for the same
 * reason.
 */
export interface LastRunScope {
  campaignId: string;
  /** The run's own 'HH:MM', or '' when the rows predate `round_at`. */
  roundAt: string;
  /** The run's local day, as UTC instants — only for the label on the sheet. */
  fromISO: string;
  toISO: string;
  /**
   * THE ROWS THEMSELVES, and this is what the write is given.
   *
   * It was a `scheduled_at` window plus `.eq('round_at', …)` on the update,
   * and worker/test/performance.test.ts was right to refuse it: PostgREST
   * refuses a whole statement that names a column the database does not have,
   * so on any database that has not run social-latest.sql the comment button
   * would have died with an error about relations. The read below can fall
   * back; an update cannot be made to.
   *
   * Ids have no such problem, and they buy something better as well — the
   * rows counted and the rows written are now literally the same rows, so the
   * number on the sheet cannot describe a different set from the one the
   * press touches.
   */
  ids: string[];
  /** How many posts the run holds. `ids.length`, named for the screens. */
  count: number;
  /**
   * The run was longer than this reader is willing to walk, so `ids` is a
   * FLOOR and not the whole of it.
   *
   * Disclosed rather than assumed away, like todayIsWhole and the rollup's own
   * flag: a number that is really a ceiling, printed as a fact, is the shape
   * of bug this whole function exists to end.
   */
  truncated: boolean;
  /** The run's newest publication, for the sentence above the number. */
  lastPublishedAt: string | null;
}

/*
 * `round_at` IS READ, NEVER NAMED IN A STATEMENT THE DATABASE MUST ACCEPT.
 *
 * The column arrives with supabase/social-latest.sql, and PostgREST refuses
 * the WHOLE request when a named column is absent — which blanked every
 * screen of an un-migrated database once, at 05:45, on the owner's phone.
 * performance.test.ts holds the line that came out of that.
 *
 * So the two reads below ask for it and are ALLOWED TO FAIL: on the one error
 * that means "no such column" they are run again without it, and every row
 * then has no round, which folds the whole day into one run. That is the
 * right answer on exactly those rows — they predate the column, from a time
 * when a campaign had one occasion a day — and it is the same fold
 * progressByRound() performs under the '' key.
 */
const ROUND_COLUMN_MISSING = /round_at|column|does not exist/i;

/*
 * ONE PAGE OF THE RUN, at the server's own ceiling and not above it.
 *
 * "1000 AND NOT 5000 — ABOVE THE SERVER'S OWN CEILING THE GUARD IS DEAD":
 * PostgREST's db-max-rows is 1000 on Supabase, so a limit of 5000 returns
 * 1000 and a `length >= limit` test can never fire. The first version of this
 * asked for 5000 and derived the sheet's number from what came back, which
 * would have printed a truncated count as a fact and commented on a run's
 * first thousand posts while reporting all of them.
 *
 * So the run is PAGED at exactly the ceiling, and the ceiling below is the
 * only thing that can cut it short — disclosed, never assumed away.
 */
const RUN_PAGE = 1000;
const RUN_MAX_PAGES = 20;

/**
 * The most recent run of a round: which posts it put out, and which ones.
 *
 * `null` when the round has never published: there is nothing to comment on,
 * which is a different answer from "a run of zero" and the sheet says so.
 */
export async function lastRunScope(campaignId: string): Promise<LastRunScope | null> {
  /*
   * NEWEST BY `published_at`, which is the only column that says what actually
   * went out last. Ordering by scheduled_at would pick a row that is due later
   * today and has not published at all.
   */
  const newestOf = (withRound: boolean) =>
    db()
      .from('social_queue')
      .select(withRound ? 'id, round_at, published_at' : 'id, published_at')
      .eq('campaign_id', campaignId)
      .eq('status', 'published')
      .order('published_at', { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle();

  type Row = { id: string; round_at?: string | null; published_at: string | null };
  let newest = await newestOf(true);
  if (newest.error && ROUND_COLUMN_MISSING.test(newest.error.message)) newest = await newestOf(false);
  if (newest.error) throw friendlyError(newest.error);
  const row = newest.data as unknown as Row | null;
  if (!row?.published_at) return null;

  /*
   * ─── THE DAY IS `published_at`'s, AND THAT IS THE SECOND ANSWER ─────────
   *
   * The first version keyed the run on the local day of `scheduled_at`, on
   * the reasoning that a run starting at 23:50 and finishing after midnight
   * is one run and which side of midnight each row landed on is an accident
   * of pacing. The reasoning is fine and the column is not: `scheduled_at` is
   * REWRITTEN after planning. The worker stamps `scheduled_at: decision.until`
   * on every deferral, and rules.ts parks a row at the start of the next day
   * when a daily cap is reached — so a row of this run that was deferred has
   * moved OUT of its own run's window, and a row deferred INTO today from
   * yesterday's run has moved in. campaign.ts says the same thing about
   * guessing a round from the clock: "a deferred row has moved".
   *
   * `published_at` is written once, when the post actually goes out, and
   * never again. It is also the unit the card the owner presses already uses
   * — QuickCommentsCard keeps a round only when its LAST PUBLICATION is
   * today — so the sheet and the card now measure the same thing, which is
   * the whole of what he reported.
   *
   * WHAT IT COSTS, said plainly: a run that straddles midnight is read as the
   * part that published on the newest row's day. That is rarer than a
   * deferral, and it errs by commenting on fewer posts rather than more.
   */
  const dayISO = zonedDateISO(new Date(row.published_at));
  const fromISO = zonedToUtc(dayISO, '00:00').toISOString();
  const toISO = zonedToUtc(addDaysISO(dayISO, 1), '00:00').toISOString();
  const roundAt = typeof row.round_at === 'string' ? row.round_at : '';

  /* Every published row of that day, so the run can be picked out of them in
     JS rather than by a filter the database might refuse. One campaign, one
     day — this is the size of a round, not of the table. Ordered by id so the
     pages below cannot overlap or skip. */
  const pageOf = (withRound: boolean, at: number) =>
    db()
      .from('social_queue')
      .select(withRound ? 'id, round_at' : 'id')
      .eq('campaign_id', campaignId)
      .eq('status', 'published')
      .gte('published_at', fromISO)
      .lt('published_at', toISO)
      .order('id', { ascending: true })
      .range(at, at + RUN_PAGE - 1);

  let withRound = true;
  const ids: string[] = [];
  let truncated = false;
  for (let page = 0; ; page += 1) {
    if (page >= RUN_MAX_PAGES) {
      truncated = true;
      break;
    }
    let got = await pageOf(withRound, page * RUN_PAGE);
    if (got.error && withRound && ROUND_COLUMN_MISSING.test(got.error.message)) {
      withRound = false;
      got = await pageOf(false, page * RUN_PAGE);
    }
    if (got.error) throw friendlyError(got.error);
    const rows = (got.data ?? []) as unknown as { id: string; round_at?: string | null }[];
    /*
     * A ROW WITH NO OCCASION BELONGS TO THE DAY, NOT TO A RUN OF ITS OWN.
     *
     * `round_at` is written by plan.ts and by nothing else. The other path
     * that inserts into social_queue — appending groups to a round that is
     * already running — leaves it null, as does every row created before v30.
     * Matching those against a real 'HH:MM' put them in neither run: press the
     * button after an appended group published and the scope was the handful
     * of appended rows; press it after a planned one and the appended rows of
     * the same round were left out.
     *
     * So an unlabelled row is claimed by the day's run, which is where it
     * published — it went out alongside it, in the same stretch of minutes —
     * and an unlabelled NEWEST row takes the whole day, because there is
     * nothing to tell the day's runs apart by. It errs toward including a post
     * that went out beside the ones he watched, rather than dropping one of
     * them, and it is the same fold progressByRound() performs under ''.
     */
    for (const r of rows) {
      const own = typeof r.round_at === 'string' ? r.round_at : '';
      if (!roundAt || !own || own === roundAt) ids.push(r.id);
    }
    if (rows.length < RUN_PAGE) break;
  }

  return { campaignId, roundAt, fromISO, toISO, ids, count: ids.length, truncated, lastPublishedAt: row.published_at };
}

/**
 * ─── A WRITE THAT SURVIVES A DATABASE ONE MIGRATION BEHIND ────────────────
 *
 *   "למה כל פעם צריך להריץ את זה לכל פוסט, תסדר את זה מעכשיו"
 *   — 18.11.2026, after a third red wall in one night
 *
 * THE FAULT THIS REPLACES. A screen that writes five columns and meets a
 * database missing one of them gets nothing written and a wall of red. The
 * four columns it could have saved are refused with the fifth, and the owner —
 * who only wanted to type a sentence — is sent to the SQL editor.
 *
 * Postgres refuses the whole statement when a column is named that does not
 * exist, and it is right to. What was wrong was asking for all five in one
 * breath and treating the refusal as fatal.
 *
 * SO THIS DROPS THE COLUMN THE DATABASE NAMED AND TRIES AGAIN. PostgREST says
 * which one, in one of two shapes depending on where it noticed:
 *
 *     Could not find the 'comment_auto_since' column of 'social_campaigns'
 *     column "comment_auto_since" of relation "social_campaigns" does not exist
 *
 * Both carry the name in quotes, and both are matched below. A column name
 * that cannot be read out of the message ends the loop rather than starting a
 * guessing game — an unexplained refusal is still a refusal.
 *
 * IT REPORTS WHAT IT DROPPED, and the caller is expected to say so. A write
 * that quietly saves four of five fields is a different lie from the one this
 * fixes, and not a smaller one: the owner has to be able to see that one
 * setting did not take, even while the other four did.
 *
 * BOUNDED. At most four retries — a database missing five columns of one
 * write is not one migration behind, it is a different database, and the
 * right answer there is the refusal.
 */
export async function updateTolerant(
  table: string,
  match: { column: string; value: string },
  payload: Record<string, unknown>,
): Promise<{ dropped: string[] }> {
  const value = { ...payload };
  const dropped: string[] = [];
  for (let attempt = 0; attempt <= 4; attempt += 1) {
    const res = await db().from(table).update(value).eq(match.column, match.value);
    if (!res.error) return { dropped };
    const missing = /(?:Could not find the|column) ["']([a-z0-9_]+)["']/i.exec(res.error.message)?.[1];
    /* Only a column this write actually asked for. A message naming something
       else is not ours to interpret, and stripping a key we never sent would
       loop for ever on the same error. */
    if (!missing || !(missing in value)) throw new Error(res.error.message);
    delete value[missing];
    dropped.push(missing);
    /* Nothing left to write: the database has none of these columns, which is
       a real refusal and not a partial save. */
    if (!Object.keys(value).length) throw new Error(res.error.message);
  }
  throw new Error('השמירה נכשלה: המסד חסר יותר מדי עמודות שהמסך הזה כותב.');
}

/**
 * ─── TURN THE AUTOMATIC COMMENT ON, AND SAY WHAT IT WILL SAY ──────────────
 *
 *   "הפעלה/כיבוי של תגובה אוטומטית · הקלדה ושמירה של טקסט התגובה · בחירת
 *    עיכוב תגובה · לאחר פרסום מוצלח, המערכת מנסה להוסיף את התגובה לפוסט
 *    המתאים." — 18.11.2026
 *
 * THREE COLUMNS ON THE ROUND, AND NOT ONE ROW OF THE QUEUE.
 *
 * This writes the owner's INTENT — the switch, the words, and how old a post
 * must be before it is commented. It marks no publication: the arming is the
 * worker's, in runCampaignComments, where it can see which posts have actually
 * gone out and how long ago. That split is the whole safety of the feature:
 *
 *   · a screen cannot arm a row that has not published, so a failed comment
 *     can never reach the publish path — "כישלון תגובה לא יגרום לפרסום חוזר
 *     של הפוסט". Nothing here touches `status` at all;
 *   · the worker arms only rows whose comment_status is still '' — never a
 *     'done', a 'failed' or an 'unverified' one — so one publication receives
 *     at most one automatic comment, keyed on its own queue id, which is the
 *     "מזהה פרסום ייחודי" the brief asks for;
 *   · and nothing is reported as a success before Facebook confirms it: the
 *     verification that already exists (the comment box emptying, with
 *     'unverified' when Enter was pressed and nothing came back) is untouched.
 *
 * `comment_text` IS THE SAME COLUMN THE SHEET WRITES, deliberately. A second
 * place to keep the sentence would be a second answer to "what does this round
 * say", and the one thing v14 was built to prevent is the round's words living
 * in two columns. The consequence is worth knowing and is on the card: the
 * worker reads the words at the moment it comments, so editing them changes
 * what later comments say.
 *
 * `comment_delay_seconds` IS NOT `comment_gap_seconds`. The gap is the pause
 * between one comment and the NEXT; this is how old the POST must be. They are
 * two different clocks and the schema says so — a card that wrote the gap here
 * would re-pace every round that already has comments and still delay nothing.
 *
 * ─── AND THE FLOOR IS NOT A COLUMN — 18.11.2026 ──────────────────────────
 *
 *   "למה כל פעם צריך להריץ את זה... תסדר את זה מעכשיו"
 *
 * "When was this switched on" was a column for one day, and that day cost the
 * owner a third trip to the SQL editor. It needs no column: it is one instant
 * per round, read once per arming pass by a loop that already holds ten rows
 * in memory, and never filtered or sorted on. social_settings is a key/value
 * store both the browser and the arm on the PC already read, and it needs no
 * migration — now or for the next thing this feature needs.
 *
 * KEYED BY ROUND INSIDE ONE ROW rather than a row per round: the whole map is
 * what the arm wants, in one read, and a round that no longer exists leaves a
 * key nobody looks at rather than a row somebody has to clean up.
 */
/**
 * The settings row the floor lives in — one map, round id to the instant its
 * switch was last turned on. Named once, here, because the arm on the owner's
 * PC reads the same key and a second spelling is a feature that silently does
 * nothing.
 */
export const COMMENT_AUTO_SINCE_KEY = 'comment-auto-since';

export async function setCampaignAutoComment(
  campaignId: string,
  next: { auto: boolean; text: string; delaySeconds: number },
): Promise<{ auto: boolean; text: string; delaySeconds: number; dropped: string[] }> {
  /* CLAMPED HERE AS WELL AS IN THE INPUT, because this is the last place
     before the database: the range is the one the column itself CHECKs (v45,
     one hour to twelve), read from rules.ts so the picker, this write and the
     arm on the PC cannot drift apart; 500 characters is the ceiling the brief
     sets on the text. A value out of range would otherwise be a statement the
     database rejects with an English sentence nobody can act on. */
  /* The three stored values, typed — so the return below is the real thing
     written and not an `unknown` cast back into shape. The floor is added to
     the PAYLOAD rather than to this object, because it is written and never
     read back by the caller. */
  /*
   * READ BEFORE WRITE, and the order is the whole of the fix below: the floor
   * moves on a TRANSITION, and after the update there is no previous state
   * left to compare against — `comment_auto` would already be what we just
   * wrote. The first version of this fix read it afterwards and would have
   * stamped on every save exactly as before, while looking correct.
   */
  const before = unwrap<{ comment_auto: boolean | null }[]>(
    await db().from('social_campaigns').select('comment_auto').eq('id', campaignId).limit(1),
  );
  const wasOn = before[0]?.comment_auto === true;

  const value = {
    comment_auto: next.auto,
    comment_text: next.text.slice(0, 500),
    comment_delay_seconds: clampCommentDelay(next.delaySeconds),
  };
  /*
   * ─── AND THE FLOOR, STAMPED ON THE WAY ON ────────────────────────────────
   *
   * Turning the switch on starts the feature HERE, not at the beginning of the
   * round's history. Without this the arm reached back over everything already
   * published — the owner watched his queue go from 25 to 166 in half an hour,
   * on posts from previous days, which is not what "אחרי פוסט" means.
   *
   * ONLY ON THE WAY ON. Turning it off leaves the stamp where it is, so a
   * round switched off and on again starts from the SECOND moment and not the
   * first; and a save that only changes the text or the delay does not quietly
   * move the floor under a queue that is already building.
   */
  /*
   * TOLERANT, so a database one migration behind saves what it can rather than
   * refusing the sentence the owner just typed. What could not be saved is
   * reported back and said on the card — a quiet partial save is its own lie.
   */
  let dropped: string[] = [];
  try {
    ({ dropped } = await updateTolerant('social_campaigns', { column: 'id', value: campaignId }, { ...value }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    /* THE MISSING MIGRATION SAYS SO, IN HEBREW, NAMING THE FILE — reached only
       when NOTHING could be written, which means the comment columns
       themselves are absent and the feature has no home at all. */
    if (/column|comment_auto|comment_delay_seconds|comment_text/i.test(message)) {
      throw new Error('צריך להריץ את social-latest.sql ב-Supabase לפני שאפשר להפעיל תגובה אוטומטית. אפשר להריץ אותו שוב גם אם כבר הרצתם.');
    }
    throw new Error(message);
  }

  /*
   * ─── AND THE FLOOR, ON THE WAY ON AND ONLY ON THE WAY ON ────────────────
   *
   * THIS WAS WRONG FOR AN HOUR AND THE COMMENT ABOVE IT CLAIMED OTHERWISE.
   * The condition was `if (next.auto)` — the value being SAVED — so every
   * save while the switch was on re-stamped the floor. Fixing a typo in the
   * comment text at 14:00, on a round switched on at 09:00 with a twelve-hour
   * delay, moved the floor to 14:00 and dropped every publication from 09:00
   * to 14:00 below it. Those rows are still comment_status '' and the floor
   * only ever moves forward, so they could never become candidates again:
   * five hours of group posts silently losing the comment he asked for, with
   * nothing logged and no row showing a failure.
   *
   * An adversarial review found it, and found that the test meant to pin it
   * was vacuous — it matched the switch-OFF branch while its message claimed
   * the text-only one. Both are fixed; see auto-comment.test.ts.
   *
   * SO THE QUESTION IS NOW A TRANSITION, not a value. The floor moves when a
   * round that was OFF is turned on, or when one is on and has no floor at
   * all (the state every round was in the moment this feature shipped). A
   * save that only changes the words or the delay leaves it exactly where it
   * is — which is what the sentence above always promised.
   *
   * The previous state is READ rather than taken from the screen: a card that
   * has been open for a minute does not know what another tab did in between,
   * and the cost of being wrong here is a whole delay window of lost comments.
   * It is read at the TOP of this function, before the update — see there.
   */
  if (next.auto) {
    const since = await getSetting<Record<string, string>>(COMMENT_AUTO_SINCE_KEY, {});
    const floored = typeof since[campaignId] === 'string' && since[campaignId].length > 0;
    if (!wasOn || !floored) {
      await saveSetting(COMMENT_AUTO_SINCE_KEY, { ...since, [campaignId]: new Date().toISOString() });
    }
  }
  return { auto: value.comment_auto, text: value.comment_text, delaySeconds: value.comment_delay_seconds, dropped };
}

/**
 * ─── EMPTY THE COMMENT QUEUE — "תוסיף לי כפתור איפוס" ─────────────────────
 *
 *   18.11.2026, after the automatic arm reached back over a round's whole
 *   history and put 166 publications in line for a comment.
 *
 * WHAT IT CLEARS AND WHAT IT MAY NOT TOUCH. Only rows that are WAITING —
 * comment_status 'pending'. Never 'done', 'failed' or 'unverified', which are
 * the record of comments that really happened or really did not; and never
 * 'commenting', which a worker is holding this second — clearing that one
 * would let a second comment land under a post that is already getting one.
 *
 * IT DELETES NOTHING. The publications themselves are untouched, every past
 * outcome keeps its state and its note, and a row that leaves the queue simply
 * goes back to "nobody asked for a comment here" — which is what it was before
 * something asked.
 *
 * AND IT RAISES THE FLOOR, which is the half that makes it stick. Emptying the
 * queue while the switch is on and the floor is behind the round's history
 * means the arm refills it on the next pass, seconds later. So every round
 * whose switch is on gets comment_auto_since moved to now: the queue empties
 * AND stays empty, and the feature goes on working for whatever publishes from
 * here.
 *
 * IN BATCHES OF A HUNDRED, by explicit id, for the same reason every other
 * bulk write in this file is: an in(...) list is a URL, and PostgREST stops
 * returning rows at a thousand however many it changed.
 */
export async function clearPendingComments(): Promise<number> {
  let cleared = 0;
  /* Paged rather than one statement, so the count is what really changed
     rather than what PostgREST was willing to hand back. */
  for (let guard = 0; guard < 200; guard += 1) {
    const page = unwrap<{ id: string }[]>(
      await db().from('social_queue').select('id').eq('comment_status', 'pending').limit(100),
    );
    if (!page.length) break;
    const wrote = unwrap<{ id: string }[]>(
      await db()
        .from('social_queue')
        .update({ comment_status: '', comment_at: null, comment_note: '' })
        .in('id', page.map((r) => r.id))
        /* The condition repeated, so a row a worker claimed between the read
           and the write is left to it rather than pulled out from under it. */
        .eq('comment_status', 'pending')
        .select('id'),
    );
    cleared += wrote.length;
    if (!wrote.length) break;
  }

  /*
   * THE FLOOR, FOR EVERY ROUND THAT IS STILL ARMED. Without it this function
   * is a button that empties a bucket with the tap running: the arm refills
   * the queue on its next pass, seconds later.
   *
   * In the settings row, like the switch itself — so this needs no migration
   * and cannot fail on a database one version behind.
   */
  const armed = unwrap<{ id: string }[]>(
    await db().from('social_campaigns').select('id').eq('comment_auto', true).neq('status', 'archived'),
  );
  if (armed.length) {
    const now = new Date().toISOString();
    const since = await getSetting<Record<string, string>>(COMMENT_AUTO_SINCE_KEY, {});
    for (const row of armed) since[row.id] = now;
    await saveSetting(COMMENT_AUTO_SINCE_KEY, since);
  }
  return cleared;
}

/**
 * Ask for a comment on the posts of ONE RUN of this round.
 *
 * THE OWNER DECIDES WHEN, which is the whole point: a price list is worth
 * adding once the post has had a few hours to be seen, and the first version
 * of this commented in the same second the post went up. Pressing this is that
 * decision, and it can be pressed again later with different words.
 *
 * Only rows that are PUBLISHED are marked — a row still waiting to go out has
 * nothing to comment on yet.
 *
 * It used to require a permalink too, and that was a bug with a very visible
 * face: publishing to a group never captures one, so nothing ever matched, the
 * button stayed dead, and the screen told the owner their round had published
 * nothing to comment on while a hundred and twenty-two posts sat above it. The
 * worker finds the post by its own text on the group's page, which is the only
 * handle a group post gives.
 *
 * Already-done rows are marked again on purpose: pressing this a second time
 * means "say this too", not "skip the ones that worked".
 */
export async function queueCampaignComment(
  scope: LastRunScope,
  text: string,
  media: MediaItem[],
  gapSeconds: number,
): Promise<number> {
  const campaignId = scope.campaignId;
  const saved = await db()
    .from('social_campaigns')
    /* Clamped here as well as in the input, because this is the last place
       before the database and a value out of range would be a worker pacing
       itself by a number nobody meant. */
    .update({ comment_text: text, comment_media: media, comment_gap_seconds: Math.max(5, Math.min(600, Math.round(gapSeconds))) })
    .eq('id', campaignId);
  /*
   * THE MISSING MIGRATION SAYS SO, IN HEBREW, NAMING THE FILE.
   *
   * Without this the button read as dead: Postgres answers a missing column
   * with an English sentence about relations, friendlyMessage has nothing to
   * map it to, and the owner is left pressing a button that does nothing and
   * says nothing they can act on. It is the single likeliest reason this write
   * fails, and it takes a minute to fix once somebody knows.
   */
  if (saved.error) {
    if (/column|comment_text|comment_media|comment_gap_seconds/i.test(saved.error.message)) {
      throw new Error('צריך להריץ את social-latest.sql ב-Supabase לפני שאפשר להוסיף תגובות. אפשר להריץ אותו שוב גם אם כבר הרצתם.');
    }
    throw new Error(saved.error.message);
  }
  if (!scope.ids.length) return 0;

  /*
   * BY ID, WHICH IS THE WHOLE OF THE RUN AND NOTHING ELSE.
   *
   * The scope resolved these rows and the sheet printed their number; writing
   * to the same list is what makes the two the same set rather than two
   * queries that agree today. It also keeps `round_at` out of a statement the
   * database must accept — see the note above LastRunScope for the morning
   * that cost.
   *
   * In batches of a hundred: this is an in(...) list in a URL, and a round of
   * this owner's reaches several hundred groups.
   */
  let n = 0;
  for (let at = 0; at < scope.ids.length; at += 100) {
    const wrote = await db()
      .from('social_queue')
      /* The old reason is cleared with the state it explained. A row that says
         "ממתין" under last week's "הפוסט נמחק" is a screen contradicting
         itself. */
      .update({ comment_status: 'pending', comment_at: null, comment_note: '' })
      .in('id', scope.ids.slice(at, at + 100))
      /* Still only rows that actually went out. The ids were resolved from
         published rows, and this is the floor under that rather than a repeat
         of it: a row can fail and be retried between the two. */
      .eq('status', 'published')
      /*
       * EXCEPT THE ONE THE WORKER IS HOLDING RIGHT NOW.
       *
       * 'commenting' is a claim: the browser is open on that post and a comment
       * is being typed into it. Pushing it back to 'pending' from here takes it
       * out of the claim it is standing in, and if the worker's write of the
       * outcome then fails for any reason, the next tick picks the row up and
       * comments on the same live post a second time — under the owner's name,
       * permanently. Exactly the thing the claim was added to prevent, arriving
       * through the screen instead of through a crash.
       *
       * One post out of the round misses this particular re-queue. It gets the
       * comment it was already being given.
       */
      .neq('comment_status', 'commenting')
      .select('id');
    if (wrote.error) {
      if (/column|comment_status|comment_note/i.test(wrote.error.message)) {
        throw new Error('צריך להריץ את social-latest.sql ב-Supabase לפני שאפשר להוסיף תגובות. אפשר להריץ אותו שוב גם אם כבר הרצתם.');
      }
      throw new Error(wrote.error.message);
    }
    n += wrote.data?.length ?? 0;
  }
  return n;
}

/**
 * Every publication with a comment asked for on it, across all rounds.
 *
 * The round's own screen shows its own list; this is what the main screen
 * needs, because the owner asked to see which groups are being commented on
 * without first remembering which round they belong to. Pending first — that
 * is the part still moving.
 */
export interface CommentTotals {
  pending: number;
  done: number;
  failed: number;
  /* Sent, and never confirmed. Apart from `failed` because the retry acts on
     failed and must not touch this one — the comment may already be live. */
  unverified: number;
}

/**
 * The REAL totals, counted in the database rather than in the list.
 *
 * The card counted the rows it had loaded, so a task of a hundred and
 * seventeen posts reported itself as fifty-nine — the page size, presented as
 * a fact about the work. Counting where the rows are costs three head requests
 * and cannot drift from the list it sits above.
 */
export async function commentTotals(): Promise<CommentTotals> {
  const count = async (status: string) => {
    const res = await db()
      .from('social_queue')
      .select('id', { count: 'exact', head: true })
      .eq('comment_status', status);
    return res.error ? 0 : (res.count ?? 0);
  };
  const [pending, claimed, done, failed, unverified] = await Promise.all([
    count('pending'),
    /* Held by the worker at this instant. Still waiting, from the owner's
       side, so it is added to that number rather than shown as its own. */
    count('commenting'),
    count('done'),
    count('failed'),
    count('unverified'),
  ]);
  return { pending: pending + claimed, done, failed, unverified };
}

/**
 * The same counts, but only for comments that FINISHED since an instant.
 *
 * The card's headline used to read "231 הצליחו מתוך 356" for ever: three
 * numbers with no date filter, sitting under a row of tiles that had just been
 * taught to describe one day. The owner asked the obvious question — why did
 * this one not reset too.
 *
 * `comment_at` is the stamp the worker writes with every outcome
 * (worker/social-worker.ts, saveCommentOutcome), so this is "finished today",
 * which is the fact the headline claims to state.
 *
 * NOT `pending`. A comment still waiting has no outcome and therefore no day —
 * it is queued work, and scoping it to today would make the number shrink at
 * midnight while the queue behind it had not moved at all.
 */
export async function commentTotalsSince(sinceISO: string): Promise<{ done: number; failed: number; unverified: number }> {
  const count = async (status: string) => {
    const res = await db()
      .from('social_queue')
      .select('id', { count: 'exact', head: true })
      .eq('comment_status', status)
      .gte('comment_at', sinceISO);
    return res.error ? 0 : (res.count ?? 0);
  };
  const [done, failed, unverified] = await Promise.all([count('done'), count('failed'), count('unverified')]);
  return { done, failed, unverified };
}

/**
 * Comments that went up since an instant — one count, for the week line.
 *
 * Narrower than commentTotalsSince() on purpose: that one runs three head
 * requests to work out a success rate, and the tile's second line needs one
 * number. This screen already polls every thirty seconds on a metered phone
 * plan, and two more counts a minute for a figure nobody divides by is how a
 * dashboard becomes expensive without becoming more useful.
 */
export async function countCommentsDoneSince(sinceISO: string): Promise<number> {
  const res = await db()
    .from('social_queue')
    .select('id', { count: 'exact', head: true })
    .eq('comment_status', 'done')
    .gte('comment_at', sinceISO);
  return res.error ? 0 : (res.count ?? 0);
}

/**
 * The comments that went up, newest first — the list behind the green tile.
 *
 * Its own read rather than a filter over listCommentQueue(), because that one
 * is ordered `published_at` ASCENDING and capped: it holds the OLDEST rows
 * with a comment on them, which is right for chasing failures and exactly
 * wrong for "show me what just went out". Asked for by the owner, who wanted
 * to click the success count and see which groups it actually meant.
 *
 * `permalink` is the POST's address. There is no column anywhere for a link to
 * a comment itself — Facebook gives a group post one handle and the comment
 * lives under it — so the link opens the post, with the comment beneath it.
 */
export async function listCommentsDone(limit = 40): Promise<QueueRow[]> {
  const res = await db()
    .from('social_queue')
    .select(COMMENT_ATTENTION_SELECT)
    .eq('comment_status', 'done')
    .order('comment_at', { ascending: false })
    .limit(limit);
  if (res.error) return [];
  return (res.data ?? []) as unknown as QueueRow[];
}

/**
 * The comments that STOPPED and need a person, newest outcome first.
 *
 * ITS OWN READ, for precisely the reason listCommentsWaiting below has one.
 * The card counts these in the database and prints "12 דורשות טיפול היום",
 * and then every list it could draw them from excludes them:
 * listCommentQueue() is published_at ASCENDING capped at sixty, so it holds
 * the sixty OLDEST things ever published and today's failures are the newest;
 * listCommentsDone() filters comment_status = 'done'. So the card named twelve
 * rows above a rail that contained none of them — and the one place the worker
 * had already written down WHY each one stopped (comment_note, with
 * comment_shot beside it) was unreachable from the screen he was looking at.
 * Twelve answers, nobody could read them.
 *
 * Ordered by comment_at DESCENDING because an outcome has a time and this list
 * is about what just happened, not about publication order.
 */
/*
 * ─── AND THE TWO DASHBOARD COMMENT LISTS USE IT TOO ───────────────────────
 *
 * listCommentsDone() and listCommentQueue() asked for QUEUE_SELECT — `*` plus
 * three joins — so the dashboard re-downloaded up to a hundred whole post
 * bodies every thirty seconds to draw a rail of names, times and coloured
 * dots. Same column, same cost, same reason as QUEUE_SELECT_LITE above.
 *
 * VERIFIED BEFORE NARROWING, because these rows arrive through a cast and a
 * missing column cannot fail a typecheck or a test. Every property read on
 * both paths was traced — through page.tsx's DashboardData (which also
 * round-trips the rows through localStorage via writeSnapshot/readSnapshot),
 * into CommentTimeline, and on into TargetAvatar, CommentShot, comments.ts
 * and time.ts. The whole set read is id, status, comment_status, comment_at,
 * comment_note, comment_shot, published_at, scheduled_at, permalink,
 * campaign_id and target.{id,name,channel,url,image_url} — which is exactly
 * this list. Nothing reads rendered_text, error, skip_reason, step, step_at,
 * method, attempts, worker_id, dedupe_hash, external_post_id, claimed_at,
 * require_confirmation, confirmed_at, screenshot_path, schedule_id, post_id,
 * variant_id, target_id or any metrics_* column on either path.
 *
 * TWO THINGS THAT MAKE THE COVERAGE GUARD IN performance.test.ts MATTER MORE
 * than "a section draws nothing", both found during that trace:
 *   · CommentTimeline:200 sorts on `(a.published_at ?? a.scheduled_at)
 *     .localeCompare(...)` with no guard — a row missing BOTH columns would
 *     THROW, not blank. Both are selected here, so it cannot happen today.
 *   · CommentTimeline:523 falls back `row.permalink || row.target?.url` — so a
 *     missing permalink would not blank the link, it would quietly point it at
 *     the group instead of at the comment.
 */
const COMMENT_ATTENTION_SELECT =
  'id, status, comment_status, comment_at, comment_note, comment_shot, published_at, scheduled_at, permalink, campaign_id, target:social_targets(id,name,channel,url,image_url)';

export async function listCommentsNeedingHuman(limit = 30, campaignId?: string): Promise<QueueRow[]> {
  /*
   * ─── 26.11.2026 · AND THE SAME READ, NARROWED TO ONE ROUND ─────────────
   *
   * "למחוק את ההתראות האדומות האלה שלא יופיעו ככה פעם הבאה, שיהיה בכל
   *  לשונית שזה נכשל שיהיה אפשר להכנס ולראות."
   *
   * The dashboard printed all of them as three long paragraphs, which is the
   * second time the owner has asked for this off his main screen — see the
   * note in unit.test.ts about CommentQueueCard being parked for exactly the
   * same reason. The failures themselves are not noise; the place was wrong.
   * They belong to the ROUND they happened in, so the campaigns screen asks
   * the same question about one campaign and the dashboard keeps a line.
   *
   * The filter is applied before the limit, which is the whole point: thirty
   * failures across every campaign could hold none of the campaign the owner
   * is looking at.
   */
  let q = db()
    .from('social_queue')
    .select(COMMENT_ATTENTION_SELECT)
    .in('comment_status', ['failed', 'unverified']);
  if (campaignId) q = q.eq('campaign_id', campaignId);
  const res = await q
    .order('comment_at', { ascending: false, nullsFirst: false })
    .limit(limit);
  /* Same silence as the reads around it, for the same reason: this runs on the
     dashboard's poll, and the screen that can explain a missing column is the
     one with the button. */
  if (res.error) return [];
  return (res.data ?? []) as unknown as QueueRow[];
}

/**
 * The comments that have NOT been written yet, in the order the worker will
 * take them.
 *
 * WHY THIS EXISTS AND listCommentQueue() COULD NOT DO IT. That read asks for
 * every row carrying any comment state, oldest publication first, capped at
 * sixty. On a fresh account the cap never bites and the pending rows are in
 * there. On the owner's account there are 482 such rows, so the sixty oldest
 * are the earliest things they ever published — all of them long since
 * commented on. The 75 still waiting were outside the window every single
 * time, and the dashboard's rail showed a queue of nothing while the card
 * above it counted 75 in the queue. "לא מראה", and it was right.
 *
 * Narrowed to the two live states rather than re-ordered, because the order
 * is the one thing that must not change: the worker claims the oldest
 * publication first, so this is also the order they will go out in, which is
 * what lets the screen number them.
 *
 * A LEAN SELECT, not QUEUE_SELECT. That one is `*` plus three joins, and `*`
 * on social_queue carries rendered_text — the entire published post — per
 * row. This list draws a name, a state and a link.
 */
/**
 * A round id, as the one thing it is allowed to be.
 *
 * listCommentsArming() interpolates these into a PostgREST `or=` filter, and
 * `since` is a settings row — data the client reads back, not a literal. A key
 * carrying a comma, a bracket or a dot would not be rejected by the server; it
 * would be PARSED, as a different question, and the only symptom would be an
 * empty rail. Anchored at both ends, lower case only, so nothing but the id of
 * a row this app wrote can reach the string.
 */
const UUID_ONLY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * How many rounds go into one arming read.
 *
 * Each round costs one `and(campaign_id.eq.…,published_at.gte.…)` clause of
 * about eighty-five characters, and the filter travels in the query string. A
 * cap would silently drop rounds off the rail, so the rounds are CHUNKED at
 * this width and the chunks are read together — forty clauses is roughly 3.4 KB
 * of URL, well inside what every proxy between here and PostgREST accepts,
 * and the worker's own ceiling of 200 rounds fits in five reads. Every real
 * account has a handful of rounds and spends exactly one.
 */
const ARMING_ROUNDS_PER_READ = 40;

const COMMENT_WAIT_SELECT =
  'id, status, comment_status, comment_at, published_at, scheduled_at, permalink, campaign_id, target:social_targets(id,name,channel,url,image_url)';

export async function listCommentsWaiting(limit = 60): Promise<QueueRow[]> {
  const res = await db()
    .from('social_queue')
    .select(COMMENT_WAIT_SELECT)
    .in('comment_status', ['pending', 'commenting'])
    .order('published_at', { ascending: true })
    .limit(limit);
  /* Same silence as listCommentQueue, for the same reason: this runs on the
     dashboard's poll, and the screen that can explain a missing column is the
     one with the button. */
  if (res.error) return [];
  return (res.data ?? []) as unknown as QueueRow[];
}

/**
 * ─── 26.11.2026 · "יש תגובה אוטומטית שצריכה לצאת עוד 10 שעות, למה הוא לא
 *     מראה אותה בתור?" ─────────────────────────────────────────────────────
 *
 * Because until this read there was no list she could be in.
 *
 * An automatic comment is not queued when the round is switched on and it is
 * not queued when the post goes up. The worker arms it later, and only when
 * the post is already OLD enough: armAutoComments() in worker/social-worker.ts
 * selects status='published' AND comment_status='' AND published_at <= now −
 * the round's delay, and only then writes comment_status='pending'. The delay
 * is clamped to 1–12 hours, so for up to twelve hours after a post goes out
 * its comment exists only as an arithmetic fact — a row whose comment_status
 * is still the empty string.
 *
 * And the empty string is exactly what every other comment read excludes:
 * listCommentQueue is .neq('comment_status',''), listCommentsWaiting is
 * .in(['pending','commenting']), listCommentsDone is 'done',
 * listCommentsNeedingHuman is ['failed','unverified']. The card's one
 * forward-looking rail is built from `upcoming`, which is
 * listQueue({ status: ['scheduled','paused'] }) — and a post that has already
 * gone out is in neither list. It had no lane at all, so the rail was empty
 * and the card printed "עוד לא ביקשתם תגובות" over a comment that was really
 * coming in ten hours.
 *
 * NEWEST FIRST, which is the opposite of the two reads above it and is
 * deliberate: this is the only comment list whose rows are NOT all real work.
 * Every post ever published that never carried a comment also has
 * comment_status='' for ever, so the oldest end of this query is the whole
 * history of the account. The rows that can still be armed are the recent
 * ones — at most the delay's twelve hours back — and reading oldest-first
 * would spend the entire limit on rows from a year ago, which is the exact
 * failure listCommentsWaiting above was written to undo. It is also the order
 * the arm itself reads in (worker/social-worker.ts, .order('published_at',
 * { ascending: false, nullsFirst: false })).
 *
 * The caller still has to apply the two tests this query cannot: the round's
 * switch must be on with words to say, and the post must be newer than the
 * instant that switch was last turned on — commentAutoSince() below. Both are
 * the arm's own conditions, and without them the rail would promise comments
 * that are never coming.
 */
export async function listCommentsArming(
  since: Record<string, string>,
  limit = 40,
): Promise<QueueRow[]> {
  /*
   * ─── 14.12.2026 · "לאן נעלם התור של התגובות" ────────────────────────────
   *
   * THIS READ TOOK THE 40 NEWEST PUBLISHED ROWS OF THE WHOLE ACCOUNT and left
   * the screen to throw away the ones whose round has no automatic comment.
   * On an account that publishes a few hundred rows a day across several
   * rounds that is not a window on the rail — it is a lottery. The morning
   * round of 57 groups with the switch ON was pushed out of it by an evening
   * round of 131 with the switch off, and the card printed "עוד לא ביקשתם
   * תגובות" over comments that were genuinely on their way. Every row of a
   * round that will never be commented stays comment_status = '' FOR EVER,
   * so the eviction is permanent, not a moment's race.
   *
   * So the tests that decide whether a row can appear are asked of the
   * database instead, and the window is spent only on rows that can:
   *
   *   - the round's switch is on, and it has words to say. Both are the arm's
   *     own conditions (armAutoComments), not an approximation of them: a
   *     round with the switch on and an empty text arms nothing, so its rows
   *     would otherwise fill this window and be discarded again.
   *   - the row is newer than the instant THAT round's switch was turned on.
   *
   * ─── AND THE FLOOR IS PER ROUND, WHICH IS THE SAME BUG AGAIN ────────────
   *
   *   "לאן נעלם התור של התגובות" — 14.12.2026, measured the same evening
   *
   * THE FIRST VERSION OF THIS FIX USED Math.min OF EVERY FLOOR as one global
   * lower bound and left the per-round floor to the screen. That is the
   * lottery over again with a different ticket. Measured against the owner's
   * own database an hour after it shipped: all forty rows came back from ONE
   * round, published 22.11, every one of them BEFORE that round's own floor
   * of 26.11 — so CommentTimeline dropped all forty and the rail printed the
   * very empty state this read was written to end. A row published before its
   * round's floor is not merely out of scope, it is DEAD: the arm will never
   * look at it again, and on an account that switched a round on late there
   * are hundreds of them, all older than everything real, all first in an
   * oldest-first window.
   *
   * It IS expressible as one condition — an earlier note here claimed it was
   * not, and that claim is what cost the hour:
   *
   *     or=(and(campaign_id.eq.<round>,published_at.gte.<floor>),…)
   *
   * one clause per round, ANDed with the filters above. The rounds are
   * chunked rather than capped, so no account silently loses a round: the
   * chunks run together and each returns its own oldest `limit`, which is a
   * superset of the global oldest `limit`. An account with a handful of
   * rounds — every real one — still costs exactly one request.
   *
   * THE KEYS ARE VALIDATED AS UUIDs BEFORE THEY REACH THE FILTER STRING, and
   * that is not ceremony. `since` is a settings row: data, not code. A key
   * carrying a comma or a bracket would not corrupt a `.eq()` — it would
   * rewrite this `or` into a different question, and the failure mode of a
   * malformed filter here is res.error, a silent [], and a rail that is empty
   * for a reason no screen can show.
   *
   * AND THE ORDER IS OLDEST FIRST, which it was not. A comment is written
   * when its post's delay runs out, so the next one to go out is the EARLIEST
   * published row — exactly the end `ascending: false` cut off.
   */
  const rounds = Object.entries(since)
    .filter(([id, at]) => UUID_ONLY.test(id) && Number.isFinite(Date.parse(at)))
    .map(([id, at]) => [id, new Date(Date.parse(at)).toISOString()] as const);
  if (!rounds.length) return [];
  const chunks: (readonly [string, string])[][] = [];
  for (let i = 0; i < rounds.length; i += ARMING_ROUNDS_PER_READ) {
    chunks.push(rounds.slice(i, i + ARMING_ROUNDS_PER_READ));
  }
  const reads = await Promise.all(
    chunks.map((chunk) =>
      db()
        .from('social_queue')
        .select(`${COMMENT_WAIT_SELECT}, campaign:social_campaigns!inner(comment_auto, comment_text, status)`)
        .eq('status', 'published')
        .eq('comment_status', '')
        .eq('campaign.comment_auto', true)
        /* THE ARM'S THIRD CONDITION, and it was missing. armAutoComments reads
           its rounds with `.neq('status', 'archived')`, and stopCampaign()
           archives a round without clearing comment_auto, without clearing
           comment_text and without touching its floor — and published rows are
           not cancellable, so they stay comment_status='' for ever. Being
           older than anything a live round publishes afterwards, they are rows
           1..40 of this oldest-first window on every poll: the very eviction
           this read was rewritten to end, through a different door. Found by
           review and confirmed on the owner's own account, where one archived
           round still carries the switch. */
        .neq('campaign.status', 'archived')
        /* AND THE ARM'S SECOND CONDITION AS THE ARM ACTUALLY ASKS IT. It is
           `!round.comment_text.trim()`, not `<> ''`: SQL says '   ' <> '' is
           true, so a round whose text is only spaces passed this filter, filled
           the window, and was then dropped by the screen — Stage 1 again.
           Measured against the real database, this regex and JS .trim() agree
           on all six classes: 'תודה!' and ' א ' pass; '', '  ', E'\n\t' and
           NULL are refused (NOT over a NULL is NULL, which excludes the row,
           exactly as `!round.comment_text` does). */
        .not('campaign.comment_text', 'imatch', '^[[:space:]]*$')
        .or(chunk.map(([id, at]) => `and(campaign_id.eq.${id},published_at.gte.${at})`).join(','))
        .order('published_at', { ascending: true, nullsFirst: false })
        .limit(limit),
    ),
  );
  /* Same silence as the two reads above, for the same reason. One chunk that
     failed must not pass the others off as the whole answer, though: a rail
     missing a round reads as "no comment is coming" for that round. */
  if (reads.some((r) => r.error)) return [];
  const rows = reads.flatMap((r) => (r.data ?? []) as unknown as QueueRow[]);
  /*
   * AN ORDINAL COMPARE, NOT localeCompare. Postgres renders a whole second as
   * "…T10:00:00+00:00" and a fractional one as "…T10:00:00.607+00:00", and a
   * locale collation does not order '.' and '+' the way a byte comparison
   * does — so the row that published first could sort second and be the one
   * `slice` throws away. The window must be cut on the real order.
   */
  return rows
    .sort((a, b) => {
      const x = String(a.published_at ?? '');
      const y = String(b.published_at ?? '');
      return x < y ? -1 : x > y ? 1 : 0;
    })
    .slice(0, limit);
}

/**
 * When each round's automatic-comment switch was last turned ON.
 *
 * The arm refuses to comment on anything published before that instant
 * (`.gte('published_at', floor)`), and a round with no stamp arms nothing at
 * all. The rail has to apply the same floor or it would offer a comment on
 * every post the account made before the switch existed.
 *
 * One settings row, read with the rest of the dashboard's batch. It is stored
 * as a map rather than a column on social_campaigns on purpose — see the note
 * on COMMENT_AUTO_SINCE_KEY and types.ts.
 */
export async function commentAutoSince(): Promise<Record<string, string>> {
  return getSetting<Record<string, string>>(COMMENT_AUTO_SINCE_KEY, {});
}

export async function listCommentQueue(limit = 60): Promise<QueueRow[]> {
  const res = await db()
    .from('social_queue')
    .select(COMMENT_ATTENTION_SELECT)
    .neq('comment_status', '')
    .order('published_at', { ascending: true })
    .limit(limit);
  /* A missing column is not an error worth showing here: this runs on the
     dashboard's poll, and the screen that can actually explain it is the one
     with the button. */
  if (res.error) return [];
  return (res.data ?? []) as unknown as QueueRow[];
}

/**
 * Put the round's failed comments back in the queue, and only those.
 *
 * Pressing "add a comment" again would re-mark every published row, including
 * the ones that already have a comment under them — the owner would be asking
 * for a second comment on those without meaning to. A failure is the one thing
 * worth retrying on its own, and after a fix to how posts are found there is
 * every reason to.
 */
/**
 * Put ONE failed comment back in the queue.
 *
 * The same write as retryFailedComments() below, narrowed to a row, because
 * the card now offers the retry beside the group it failed on and a button
 * under one name must not quietly act on the other twenty-six. The alternative
 * was a per-row control that secretly retried the whole round, which is a
 * button that lies about what it does.
 *
 * It carries the same refusal, and that refusal is the reason this is a
 * separate function rather than a filter on the caller: it will only move a
 * row that is 'failed'. 'unverified' means Enter was pressed and Facebook
 * never confirmed — the comment may be under the post right now, and a retry
 * would put a second one there, under the owner's name, permanently.
 *
 * Returns whether anything moved, so a row that was already retried elsewhere
 * reports honestly instead of flashing success.
 */
export async function retryComment(id: string): Promise<boolean> {
  const res = await db()
    .from('social_queue')
    .update({ comment_status: 'pending', comment_at: null, comment_note: '' })
    .eq('id', id)
    .eq('comment_status', 'failed')
    .select('id');
  if (res.error) throw new Error(res.error.message);
  return (res.data?.length ?? 0) > 0;
}

export async function retryFailedComments(campaignId: string): Promise<number> {
  const res = await db()
    .from('social_queue')
    .update({ comment_status: 'pending', comment_at: null, comment_note: '' })
    .eq('campaign_id', campaignId)
    /*
     * AND NEVER ON 'unverified'. That state means Enter was pressed and
     * Facebook did not confirm — the comment may be under the post right now,
     * and this button would put a second one there, under the owner's name,
     * permanently. Those rows say "צריך לבדוק" and wait for a person to look.
     */
    .eq('comment_status', 'failed')
    .select('id');
  if (res.error) throw new Error(res.error.message);
  return res.data?.length ?? 0;
}

/** How the round's comment task is going, for the screen that asked for it. */
export function commentProgress(rows: Pick<QueueRow, 'status' | 'comment_status'>[]): {
  pending: number;
  done: number;
  failed: number;
  unverified: number;
} {
  let pending = 0;
  let done = 0;
  let failed = 0;
  let unverified = 0;
  for (const r of rows) {
    /* 'commenting' is a row the worker is holding right now. It counts as
       waiting, not as a fourth number on the screen: from the owner's side it
       is still "this one has not got its comment yet". */
    if (r.comment_status === 'pending' || r.comment_status === 'commenting') pending += 1;
    else if (r.comment_status === 'done') done += 1;
    else if (r.comment_status === 'failed') failed += 1;
    /* Counted apart from 'failed' because the button below acts on 'failed'
       and must not act on this one — the comment may already be live. */
    else if (r.comment_status === 'unverified') unverified += 1;
  }
  return { pending, done, failed, unverified };
}

export async function screenshotUrl(path: string): Promise<string | null> {
  const { data, error } = await db().storage.from('social-debug').createSignedUrl(path, 600);
  if (error) return null;
  return data.signedUrl;
}

/* ------------------------------------------------------------ campaigns */

/** Ceiling for the cross-campaign rollup read. */
/*
 * 1000 AND NOT 5000 — ABOVE THE SERVER'S OWN CEILING THE GUARD IS DEAD.
 *
 * PostgREST's `db-max-rows` is 1000 by default on Supabase; countByStatus's
 * comment in this same file says so, and every other limit here sits at or
 * under it (CAMPAIGN_QUEUE_LIMIT 1000, LIVE_QUEUE_LIMIT 500, CAP_SCAN_LIMIT
 * 500). This one asked for 5000, so the server
 * returned 1000, `rows.length >= 5000` was false, and `truncated` could never
 * become true.
 *
 * That is not a wasted flag. It is the flag CampaignCard's `finishedClean`
 * depends on: this read is ordered by scheduled_at ascending, so what falls
 * past the cut is the furthest-out SCHEDULED rows — a run whose pending rows
 * are dropped reports published === total, resolves to 'completed', and the
 * card draws a green "הקמפיין הסתיים בהצלחה" over publications that are still
 * waiting to go out. The `!state.truncated` clause exists to block exactly
 * that, and it has been unreachable.
 *
 * At the ceiling, `rows.length >= LIMIT` is true exactly when the server
 * truncated — which is the shape CAMPAIGN_QUEUE_LIMIT already has.
 */
const CAMPAIGN_ROLLUP_LIMIT = 1000;

/**
 * How many FINISHED rows the rollup reads back, across every campaign in ONE
 * shared budget — which is the whole of why this number needs a comment.
 *
 * The done list is a preview, and WITHOUT v27's views it is also where the
 * numbers come from. A cut preview can still only ever UNDERSTATE a round:
 * dropping k finished rows removes one from `finished` and one from `total`
 * together, and (f-k)/(t-k) <= f/t for every f <= t. So this ceiling cannot
 * make a round look more finished than it is, and it is NOT the 28/28 guard —
 * that guard is `openTruncated`, because resolveState() ends a round exactly
 * when openRows(progress) is zero and that figure is built from the open read
 * alone.
 *
 * What this ceiling CAN do is leave a headline short, so it still sets
 * `truncated` for a round counted over its LIFE. A round counted for TODAY is
 * cleared by its own read instead (see the today-scoped read in
 * campaignStates), because this one is lifetime-scoped and cannot answer a
 * question about today.
 *
 * Ordered by published_at DESCENDING, nulls last, so what falls off the end is
 * the oldest history — and also every failed or skipped row, which has no
 * published_at at all. That second half is exactly why the today read is
 * filtered on scheduled_at and not on this column.
 */
const ROLLUP_DONE_LIMIT = 500;

/**
 * ───────── EXACT COUNTS PER ROUND, FROM THE ONE PLACE THAT KNOWS ─────────
 *
 * "28/28, 100%, הסתיים — ובפועל המערכת מפרסמת בהרבה יותר קבוצות."
 *
 * campaignStates() used to derive every number from ONE account-wide read of
 * the 1,000 earliest queue rows, grouped by campaign_id in JavaScript. Three
 * faults compounded in it, and all three were on the owner's screen at once:
 *
 *   1. THE CEILING WAS SHARED. One big round filled the window and a small one
 *      was counted from the crumbs left over.
 *   2. THE ORDER WAS ASCENDING, so what fell off the end was the furthest-out
 *      rows — exactly the ones still waiting. A round whose pending rows are
 *      dropped reports published === total, resolves to 'completed', and draws
 *      a green 100%.
 *   3. A REPEATING ROUND WAS THEN FILTERED TO TODAY, in JavaScript, AFTER the
 *      cut. The window was full of old rows, so "today's round" was counted
 *      from whatever handful of today happened to fit — and because the cut
 *      favours the earliest, those were the ones that had already published.
 *
 * 28 of 28 handled, 27 published, one skipped, 100%, "הסתיים — חלק דולגו".
 * Every figure true about the slice and false about the round.
 *
 * A count is a question only the database can answer, so it is asked there.
 * social_campaign_counts — added in v27, and social-latest.sql is the one file
 * anyone is ever told to run — is a grouped view:
 * one row per (campaign, status) carrying the lifetime count and today's,
 * with `today` computed as a FILTER inside the aggregate — so the scoping
 * that made this worse is now part of the exact answer instead of a filter
 * over a capped array. One request, at most campaigns × 9 rows, no queue row
 * crossing the wire: cheaper than what it replaces, which matters on a
 * metered Israeli mobile plan.
 *
 * NULL WHEN THE VIEW IS NOT THERE. A database that has not run v27 yet is not
 * a database that should stop working — it falls back to counting the rows it
 * can see, exactly as before, and every surface is told the counts are not
 * exact so that none of them claims a round is complete.
 */
/**
 * The ceiling on the counts read. See campaignCounts().
 *
 * Under PostgREST's db-max-rows (1,000) so the server cannot truncate the
 * result without this number noticing first.
 */
const COUNTS_LIMIT = 900;

export interface CampaignCountRow {
  campaign_id: string;
  status: QueueStatus;
  total: number;
  today: number;
}

export interface CampaignTargetRow {
  campaign_id: string;
  targets: number;
  targets_today: number;
  /** v38. Absent on a database that has not run social-latest.sql since. */
  targets_published?: number | null;
  targets_published_today?: number | null;
  first_published_at: string | null;
  last_published_at: string | null;
}

export interface CampaignExactCounts {
  lifetime: Record<string, number>;
  today: Record<string, number>;
  /** DISTINCT groups this round reaches — not its row count. */
  targets: number;
  targetsToday: number;
  /**
   * DISTINCT groups that already have the post — v38's two columns.
   *
   * NULL, not 0, when this database cannot answer: zero is a claim ("no group
   * got it"), null is the absence of one, and the state layer falls through to
   * the rows and marks the figure a floor. A database that has v27's views but
   * not v38's columns is every database until social-latest.sql is run again.
   */
  publishedTargets: number | null;
  publishedTargetsToday: number | null;
  /** The round's FIRST publication, over every row it has ever had. */
  firstPublishedAt: string | null;
  lastPublishedAt: string | null;
}

export type CampaignCountMap = Record<string, CampaignExactCounts>;

/**
 * WHY A COUNT IS NOT EXACT, because the screen has to say something different
 * for each reason and used to say the worst one for all of them.
 *
 * A bare `null` collapsed "this database has not had social-latest.sql run on
 * it yet" — a one-off the owner can fix in half a minute — into the same
 * silence as "this round is genuinely larger than one request can count", and
 * the card then printed the second sentence over the first situation.
 */
export type CountsRead =
  | { kind: 'exact'; map: CampaignCountMap }
  /** The v27 views are not in this database — social-latest.sql has not run. */
  | { kind: 'db-outdated' }
  /** The counts read reached COUNTS_LIMIT: more rounds than one request counts. */
  | { kind: 'too-many-rounds' }
  /** The read itself failed. Only a caller that catches produces this. */
  | { kind: 'read-failed' };

export async function campaignCounts(campaignIds?: string[]): Promise<CountsRead> {
  /*
   * AN EXPLICIT CEILING, because leaning on PostgREST's default is how a
   * count becomes a ceiling again.
   *
   * Unscoped (the campaigns list asks for every campaign), this read has no
   * `.in()` — and a select with no limit is served under db-max-rows, which
   * is 1,000 on this project and is the exact mechanism the 28/28 fault ran
   * on. The view returns one row per (campaign, status), so 1,000 rows is
   * about 110 campaigns; asking for one more than the ceiling is what lets
   * the code below TELL whether it hit it instead of guessing.
   */
  let counts = db().from('social_campaign_counts').select('campaign_id, status, total, today').limit(COUNTS_LIMIT);
  /*
   * `*` HERE, AND ONLY HERE, AND IT IS THE CAREFUL CHOICE.
   *
   * Every other select in this file names its columns, because `*` on
   * social_queue drags rendered_text — the whole published post, per row —
   * across a metered mobile connection, and that is on record as the single
   * biggest source of egress this app ever had.
   *
   * This is not social_queue. It is an aggregate view: ONE row per campaign,
   * a handful of ints and two timestamps, no text column at all. And naming
   * the columns has a cost the queue reads do not have — asking for a column
   * a database does not have yet makes PostgREST fail the WHOLE request, so
   * adding v38's two columns to the list would have taken `targets`,
   * `targets_today` and `first_published_at` down with them on every database
   * that has not run the migration. The group count would then be re-derived
   * from a capped preview with nothing saying so, which is the exact fault
   * this view was added to end. `*` returns what the database actually has,
   * and the parser below treats a missing column as "cannot answer".
   */
  let targets = db().from('social_campaign_targets').select('*').limit(COUNTS_LIMIT);
  if (campaignIds) {
    counts = counts.in('campaign_id', campaignIds);
    targets = targets.in('campaign_id', campaignIds);
  }
  const [countRes, targetRes] = await Promise.all([counts, targets]);
  /*
   * A MISSING VIEW IS NOT AN ERROR ON SCREEN — but it is also NOT the only
   * thing that can fail here, and treating the two alike was a way to put the
   * 28/28 card back on the screen.
   *
   * PostgREST answers PGRST205 / 42P01 for a relation it does not know, which
   * is the honest state of a database whose owner has not run
   * social-latest.sql yet: count the rows instead, and say the numbers are
   * partial. An expired token, an RLS refusal or a dropped mobile connection
   * is a DIFFERENT answer — the view is there and we simply did not reach it
   * — and the caller must not quietly fall back to a preview and present it as
   * a total. Both still return null; the difference is that the caller is told
   * to distrust the rows, which is what `truncated` is for.
   *
   * THROWN, not swallowed: the dashboard's own read already handles a failed
   * request, and a count that silently becomes a smaller number is the exact
   * shape of fault this whole change is about.
   */
  if (countRes.error && !isMissingRelation(countRes.error)) throw friendlyError(countRes.error);
  if (countRes.error) return { kind: 'db-outdated' };
  /*
   * AT THE CEILING, THE ANSWER IS NOT EXACT — and an inexact exact-count is
   * worse than no exact-count, because every surface trusts this one. A
   * partial read drops whole campaigns (the rows come back grouped, so the
   * last campaign in the result may also be missing statuses), and the
   * caller's fallback — count the rows, say they are partial — is the honest
   * answer in that case.
   */
  if ((countRes.data ?? []).length >= COUNTS_LIMIT) return { kind: 'too-many-rounds' };

  const out: CampaignCountMap = {};
  const entry = (id: string) =>
    (out[id] ??= {
      lifetime: {},
      today: {},
      targets: 0,
      targetsToday: 0,
      publishedTargets: null,
      publishedTargetsToday: null,
      firstPublishedAt: null,
      lastPublishedAt: null,
    });
  for (const row of (countRes.data ?? []) as CampaignCountRow[]) {
    const e = entry(row.campaign_id);
    e.lifetime[row.status] = (e.lifetime[row.status] ?? 0) + (row.total ?? 0);
    e.today[row.status] = (e.today[row.status] ?? 0) + (row.today ?? 0);
  }
  /*
   * The groups view is a SEPARATE grouping (per campaign, not per status), so
   * a database that has one and not the other still gets exact counts — the
   * group total simply falls back to the rows, which is what it was.
   *
   * BUT ONLY FOR A MISSING VIEW. `if (!targetRes.error)` swallowed every other
   * failure too: a 401 after a token-refresh race, an RLS refusal, a dropped
   * mobile connection. The counts request beside it succeeds, so this returned
   * kind 'exact' with `targets: 0` — and `truncated` is false on an exact
   * answer, so the card dropped the group pair and the group pill without one
   * word saying a read had failed. The same distinction isMissingRelation()
   * already draws for the counts read above, drawn here too.
   */
  if (targetRes.error && !isMissingRelation(targetRes.error)) return { kind: 'read-failed' };
  if (!targetRes.error) {
    for (const row of (targetRes.data ?? []) as CampaignTargetRow[]) {
      const e = entry(row.campaign_id);
      e.targets = row.targets ?? 0;
      e.targetsToday = row.targets_today ?? 0;
      /* `?? null` and NOT `?? 0`: on a pre-v38 database the key is absent, and
         a 0 here would print "פורסם ל-0 מתוך 252 קבוצות" over a round that has
         published two hundred times. Null routes it to the rows. */
      e.publishedTargets = row.targets_published ?? null;
      e.publishedTargetsToday = row.targets_published_today ?? null;
      e.firstPublishedAt = row.first_published_at ?? null;
      e.lastPublishedAt = row.last_published_at ?? null;
    }
  }
  return { kind: 'exact', map: out };
}

/**
 * "This relation does not exist" — a database that has not run the migration —
 * as opposed to every other reason a read can fail.
 *
 * PostgREST reports an unknown table as PGRST205 (and 42P01 straight from
 * Postgres). Everything else — 401, 403, a dropped connection — means the
 * thing is there and we did not reach it, which is a different answer and must
 * not be mistaken for "count the rows instead".
 */
function isMissingRelation(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  if (error.code === 'PGRST205' || error.code === 'PGRST202' || error.code === '42P01') return true;
  return /does not exist|could not find the table|schema cache/i.test(error.message ?? '');
}

/**
 * One full control-centre state per campaign.
 *
 * THREE READS, AND EACH ANSWERS THE QUESTION IT CAN ANSWER:
 *
 *   • the COUNTS come from social_campaign_counts — exact, per campaign, with
 *     no ceiling anywhere near them (see campaignCounts above);
 *   • the OPEN rows come from one read of everything not yet finished. That
 *     read is effectively complete rather than capped, and not by luck:
 *     social_queue_one_open_per_target_idx allows at most ONE open row per
 *     group, so the whole account's open set is bounded by its number of
 *     groups. These are what the timeline, "הבא בתור" and the projected
 *     instants are built from, and they must not be a sample;
 *   • the DONE rows come from one read of the most recent finished ones,
 *     newest first — a preview, and now only a preview.
 *
 * It was one read, and the one read had to be both a complete answer about
 * what is waiting and a bounded answer about what is over. It could not be
 * both, so it was neither.
 */
const ROLLUP_SELECT = 'id, status, scheduled_at, published_at, target_id, post_id, campaign_id, target:social_targets(id,name,channel,image_url)';

export async function campaignStates(campaignIds?: string[]): Promise<Record<string, CampaignState>> {
  if (campaignIds && campaignIds.length === 0) return {};

  /*
   * OPEN ROWS: everything not yet finished, soonest first.
   *
   * NOT A SAMPLE, and the reason is a database rule rather than a hope:
   * social_queue_one_open_per_target_idx (v20) is a unique index on target_id
   * over the open statuses, so the whole ACCOUNT can hold at most one open row
   * per group. The ceiling below is therefore above the real maximum for any
   * account with fewer than a thousand groups, and `openTruncated` says so
   * honestly for one that is bigger.
   *
   * These rows decide "הבא בתור", the projected instants and the timeline, so
   * a cut here would be a cut in the answers — which is exactly what the old
   * single read did.
   */
  let openQuery = db()
    .from('social_queue')
    .select(ROLLUP_SELECT)
    .not('campaign_id', 'is', null)
    .in('status', OPEN_STATUSES as unknown as string[])
    .order('scheduled_at')
    .limit(CAMPAIGN_ROLLUP_LIMIT);
  if (campaignIds) openQuery = openQuery.in('campaign_id', campaignIds);

  /*
   * DONE ROWS: the most recent finished ones, newest first — a preview.
   *
   * Ordered DESCENDING on purpose: what falls off the end is the oldest
   * history, never anything still ahead. No number is derived from this array
   * any more, so its ceiling cannot make a round look finished.
   *
   * `published_at` nulls last — a failed or skipped row has no instant, and
   * ordering it as if it were the oldest would push real publications out of
   * the preview.
   */
  let doneQuery = db()
    .from('social_queue')
    .select(ROLLUP_SELECT)
    .not('campaign_id', 'is', null)
    .in('status', TERMINAL_STATUSES as unknown as string[])
    .order('published_at', { ascending: false, nullsFirst: false })
    .limit(ROLLUP_DONE_LIMIT);
  if (campaignIds) doneQuery = doneQuery.in('campaign_id', campaignIds);

  /*
   * ───────── WHICH ROUNDS HAVE BEEN LAUNCHED, AND WHEN ─────────────────
   *
   * "אני מפעיל קמפיין מהספריה לתזמון מיידי, ולמעלה לוקח לו זמן... וזה נראה
   *  כמו באג."
   *
   * The launch and the first queue row are not the same instant: sending
   * writes an ACTIVE schedule row, and the rows themselves are written by the
   * planner — which, for groups, is the program on the owner's PC running on
   * its own cadence. In the gap between the two the card had no way to tell a
   * round that was never launched from one launched forty seconds ago, so it
   * said "הסבב עוד לא הושק. הוסיפו פוסט, בחרו קבוצות ושלחו" — the one thing
   * he had just done.
   *
   * An active schedule row IS the launch. One read, two columns, keyed to the
   * campaign through the post it belongs to.
   */
  let armedQuery = db()
    .from('social_schedules')
    .select('created_at, post:social_posts!inner(campaign_id)')
    .eq('active', true)
    .order('created_at', { ascending: false })
    .limit(500);
  if (campaignIds) armedQuery = armedQuery.in('post.campaign_id', campaignIds);

  const [openRes, doneRes, countsRead, campaigns, armedRes] = await Promise.all([
    openQuery,
    doneQuery,
    campaignCounts(campaignIds),
    listCampaigns(),
    /* Never fatal, and it does not need a catch: supabase-js resolves with
       { data, error } rather than rejecting, and a round whose launch instant
       could not be read keeps the wording it had before this existed — the
       honest fallback. */
    armedQuery,
  ]);
  /* Newest first from the query, so the first write per campaign wins. */
  const armedAt = new Map<string, string>();
  const armedRows = (armedRes.error ? [] : ((armedRes.data ?? []) as unknown)) as {
    created_at: string;
    post: { campaign_id: string | null } | { campaign_id: string | null }[] | null;
  }[];
  for (const row of armedRows) {
    const post = Array.isArray(row.post) ? row.post[0] : row.post;
    const id = post?.campaign_id;
    if (id && !armedAt.has(id)) armedAt.set(id, row.created_at);
  }
  /* One name for "do we have exact counts", so every line below — the
     `!counts` gate on the today read, `Object.keys(counts ?? {})` and
     `counts?.[id]` — reads exactly as it did before the reason was carried. */
  const counts = countsRead.kind === 'exact' ? countsRead.map : null;
  const openRows = unwrap<(CampaignQueueRow & { campaign_id: string })[]>(openRes);
  const doneRows = unwrap<(CampaignQueueRow & { campaign_id: string })[]>(doneRes);
  /*
   * WHETHER THE ROWS ALONE COULD ANSWER — which is the question the fallback
   * path rests on, and getting it wrong puts the 28/28 card straight back.
   *
   * Without the view the numbers come from these two arrays, so they are the
   * round's totals only if NEITHER read hit its ceiling. The open read is
   * bounded by one row per group (v20's unique index); the done read is a
   * preview of recent history and on an account with any real past it WILL be
   * full. A transient failure of the counts read lands here too, and it must
   * not look like a small account.
   */
  const openTruncated = openRows.length >= CAMPAIGN_ROLLUP_LIMIT;
  const doneTruncated = doneRows.length >= ROLLUP_DONE_LIMIT;
  const rowsAreWhole = !openTruncated && !doneTruncated;

  const byId = new Map(campaigns.map((c) => [c.id, c]));
  const grouped = new Map<string, CampaignQueueRow[]>();
  /* Row ids already grouped, so the today read below cannot add a row twice —
     a row counted twice is a total that is too BIG, the mirror image of the
     fault this whole function guards. */
  const seen = new Set<string>();
  for (const row of [...openRows, ...doneRows]) {
    seen.add(row.id);
    const list = grouped.get(row.campaign_id);
    if (list) list.push(row);
    else grouped.set(row.campaign_id, [row]);
  }

  /*
   * ───────── TODAY'S FINISHED ROWS, WHEN TODAY IS WHAT IS BEING COUNTED ────
   *
   * `doneTruncated` answers "could we read all of HISTORY". A repeating round
   * is counted for TODAY. Those are different questions, and feeding the first
   * into the answer to the second is why a 39-row round was told it is "too
   * big to count": one shared 500-row preview of lifetime history is full on
   * any account with a few days of past, so every campaign in the call
   * inherited the flag.
   *
   * This read asks the question that is actually being answered: every
   * TERMINAL row whose scheduled_at falls inside today. Filtered on
   * scheduled_at (NOT NULL) rather than published_at, so a failed or skipped
   * row — which has no published_at and sorts last out of the preview above —
   * cannot be missing from it. Union it with the open rows, which v20's
   * one-open-row-per-target index already bounds, and today's slice is
   * PROVABLY whole rather than hopefully whole.
   *
   * ONE EXTRA REQUEST, AND ONLY WHEN IT CHANGES AN ANSWER: skipped when the
   * v27 views are there (the counts are exact, nothing is derived from rows),
   * skipped when the preview was not cut at all (nothing was dropped to begin
   * with), skipped when no campaign in the call repeats (nothing is counted
   * for today). On a migrated database it never runs.
   */
  const now = new Date();
  const dayStart = startOfZonedDay(now);
  const dayEnd = zonedToUtc(addDaysISO(zonedDateISO(now), 1), '00:00');
  /* STARTED HERE, READ IN THE LOOP BELOW. It overlaps the today read rather
     than adding a round trip to a poll, and it runs on EVERY path — migrated
     or not — because the fact it carries is missing from both. */
  const outsidePlanRead = countPublishedOutsidePlanToday({
    sinceISO: dayStart.toISOString(),
    untilISO: dayEnd.toISOString(),
    todayISO: zonedDateISO(now),
    campaignIds,
  });
  const anyRepeats = (campaignIds ?? campaigns.map((c) => c.id)).some((id) => readRepeat(byId.get(id) ?? null).enabled);
  /* Unknown means HEDGE. Every path that skips the read leaves this true only
     because that path has already proved today's rows are all present. */
  let todayIsWhole = true;
  if (!counts && doneTruncated && anyRepeats) {
    let todayQuery = db()
      .from('social_queue')
      .select(ROLLUP_SELECT)
      .not('campaign_id', 'is', null)
      .in('status', TERMINAL_STATUSES as unknown as string[])
      .gte('scheduled_at', dayStart.toISOString())
      .lt('scheduled_at', dayEnd.toISOString())
      .order('scheduled_at', { ascending: false })
      .limit(CAMPAIGN_ROLLUP_LIMIT);
    if (campaignIds) todayQuery = todayQuery.in('campaign_id', campaignIds);
    try {
      const todayRows = unwrap<(CampaignQueueRow & { campaign_id: string })[]>(await todayQuery);
      /* At PostgREST's own ceiling the server may have cut it, so today is NOT
         proved and the hedge stays — which is the conservative direction. */
      todayIsWhole = todayRows.length < CAMPAIGN_ROLLUP_LIMIT;
      for (const row of todayRows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        const list = grouped.get(row.campaign_id);
        if (list) list.push(row);
        else grouped.set(row.campaign_id, [row]);
      }
    } catch {
      /* A read added to REMOVE a false warning must not be able to blank a
         dashboard that worked before it existed. Unproved means hedged. */
      todayIsWhole = false;
    }
  }

  /*
   * WHOLENESS IS PER CAMPAIGN BECAUSE IT IS PER SCOPE, and `openTruncated` is
   * the first term unconditionally — it is the 28/28 guard. resolveState()
   * ends a round exactly when openRows(progress) is zero, and that figure is
   * built from the open read alone, so a cut OPEN read must always flag.
   *
   *   • a REPEATING round is counted for TODAY, and today is whole when the
   *     read above says so;
   *   • a ONE-OFF round is counted over its LIFE, and the lifetime preview is
   *     shared, so it stays exactly as conservative as it was.
   */
  const sliceIsWhole = (todayOnly: boolean): boolean => !openTruncated && (todayOnly ? todayIsWhole : !doneTruncated);
  /* A campaign the counts know about but that has no row in either preview —
     a round whose every publication is older than the done preview — must
     still get a state, or it would vanish from the dashboard exactly as the
     never-launched ones used to. */
  for (const id of Object.keys(counts ?? {})) if (!grouped.has(id)) grouped.set(id, []);
  if (campaignIds) for (const id of campaignIds) if (!grouped.has(id)) grouped.set(id, []);

  const todayISO = zonedDateISO(now);
  const outsidePlan = await outsidePlanRead;
  const out: Record<string, CampaignState> = {};
  for (const [id, all] of grouped) {
    const campaign = byId.get(id) ?? null;
    /*
     * A REPEATING ROUND IS COUNTED FOR TODAY. "מה זה ה-497 הזה?"
     *
     * 219 groups and 497 rows, because the round had been planned more than
     * once into the same campaign — deliberate, and readable while a round was
     * a one-off. With CHZARA on it is not: the total grows by a round a day for
     * ever, and a percentage of a number that never ends is not a percentage
     * of anything. So a repeating round is counted for today and resets by
     * construction rather than by a job.
     *
     * THE SCOPING NOW HAPPENS IN THE AGGREGATE, NOT OVER A CAPPED ARRAY. That
     * ordering was the third half of the 28/28 fault: filtering today out of a
     * window that had already been cut to the thousand OLDEST rows left a
     * handful of this morning's publications standing in for the whole round.
     * `counts[id].today` is computed by the database over every row.
     */
    const todayOnly = readRepeat(campaign).enabled;
    const list = todayOnly ? all.filter((r) => zonedDateISO(new Date(r.scheduled_at)) === todayISO) : all;
    const exact = counts?.[id];
    const state = campaignState(list, campaign, {
      /*
       * `truncated` KEEPS ITS MEANING FOR EVERY READER: the numbers on this
       * state are not the round's totals. With the view present they ARE the
       * totals however the previews were cut, so it is false; without it the
       * question is asked of the SLICE these numbers actually came from — see
       * sliceIsWhole above, and the read that lets it answer "today".
       */
      truncated: exact ? false : !sliceIsWhole(todayOnly),
      todayOnly,
      /* Carried, never folded into `progress`: see the field on CampaignState.
         Zero for a lifetime-scoped card, where those rows are already inside
         its own total. */
      publishedOutsidePlanToday: todayOnly ? outsidePlan.map[id] ?? 0 : 0,
      outsidePlanIsWhole: outsidePlan.whole,
      /*
       * WHY the numbers are not exact, because "too big" and "the database
       * needs a one-off update" are not the same sentence and only one of
       * them is something he can act on. A genuinely cut read wins: that is
       * the 28/28 shape and the strongest claim of the four.
       */
      countsNote: exact
        ? null
        : openTruncated || (todayOnly && !todayIsWhole)
          ? 'too-big'
          : countsRead.kind === 'db-outdated'
            ? 'db-outdated'
            : countsRead.kind === 'too-many-rounds'
              ? 'too-many-rounds'
              : countsRead.kind === 'read-failed'
                ? 'read-failed'
                : 'too-big',
      /* `lifetime: all` — the slice above is today's, and "has this round ever
         published" must not be answered from it. See CampaignState.everPublished. */
      lifetime: all,
      counts: exact
        ? {
            progress: todayOnly ? exact.today : exact.lifetime,
            everPublished: exact.lifetime.published ?? 0,
            targetCount: todayOnly ? exact.targetsToday : exact.targets,
            /* The SAME scope as the line above, or the card would read
               "today's published groups out of the round's whole life". */
            publishedTargetCount: todayOnly ? exact.publishedTargetsToday : exact.publishedTargets,
            /*
             * THE ROUND'S FIRST PUBLICATION, from the database.
             *
             * campaignState() reads it off the rows otherwise, and the rows
             * are now a NEWEST-FIRST preview — so "התחיל לפני 6 שעות" would be
             * the age of the oldest row that survived the cut, drifting later
             * every time the account publishes anything at all.
             */
            startedAt: exact.firstPublishedAt,
            lastPublishedAt: exact.lastPublishedAt,
          }
        : undefined,
    });
    out[id] = { ...state, armedAt: armedAt.get(id) ?? null };
    if (!state.truncated) {
      await reportViolations(checkCampaignInvariants(state, { campaignId: id, campaignName: campaign?.name ?? null }), `campaign:${id}`);
    }
  }
  return out;
}

/** Backwards-compatible slice of the above, for callers that only draw a bar. */
export async function campaignProgress(): Promise<Record<string, CampaignProgress>> {
  const states = await campaignStates();
  return Object.fromEntries(Object.entries(states).map(([id, s]) => [id, s.progress]));
}

export async function getCampaign(id: string): Promise<Campaign | null> {
  return unwrap<Campaign | null>(await db().from('social_campaigns').select('*').eq('id', id).maybeSingle());
}

/** Ceiling for one campaign's own feed. Exported so the screen can disclose it. */
export const CAMPAIGN_QUEUE_LIMIT = 1000;

/*
 * THE ROUND SCREEN'S OWN SELECT — the lite row plus the six columns this one
 * screen draws that the lite read does not carry.
 *
 * campaignQueueWithStats asked for `*` plus three joins, up to
 * CAMPAIGN_QUEUE_LIMIT rows, every five seconds — and `*` on social_queue
 * carries rendered_text, the ENTIRE published post, per row. That column is
 * already on record here as "the single biggest source of Supabase egress in
 * this app, and the thing that put a free project over its 5GB cap with two
 * users" (see QUEUE_SELECT_LITE above). The live board and the day rail were
 * both narrowed for it; this screen — the one he leaves open to WATCH a round
 * run — was not, and it is the heaviest read of the three: a thousand rows
 * rather than two hundred, every five seconds rather than thirty.
 *
 * Nothing in this list draws the body. PublicationItem fetches one row's text
 * on demand when it is opened (`row.rendered_text ?? fetchedText`), which is
 * the whole reason the lite select exists.
 *
 * WHY NOT QUEUE_SELECT_LITE ITSELF. Lite drops six more columns that this
 * screen does read, and losing them would not blank a row — two whole
 * sections would vanish in silence, because these rows arrive through a CAST
 * (unwrap<QueueRow[]>) and a missing column is `undefined` at runtime with
 * nothing red anywhere. comment_status feeds commentProgress() and the
 * `known > 0` guard above the "which groups commented" list; comment_note and
 * comment_shot are the only explanation of a comment that failed; and
 * CampaignReach sums metrics_comments and metrics_shares and stamps them with
 * metrics_at. Those six are listed back in.
 *
 * Columns are listed explicitly off QueueItem, the same way lite is, because
 * PostgREST has no "all but one". comment_at is the only other field gone, and
 * the one consumer that reads it (CommentTimeline) is on the dashboard and is
 * fed by its own reads, not by this one.
 */
const CAMPAIGN_FEED_SELECT =
  'id, schedule_id, post_id, variant_id, target_id, scheduled_at, status, attempts, dedupe_hash, external_post_id, permalink, error, skip_reason, claimed_at, published_at, updated_at, step, step_at, worker_id, screenshot_path, require_confirmation, confirmed_at, campaign_id, method, metrics_seen, metrics_views, metrics_reactions, metrics_comments, metrics_shares, metrics_at, comment_status, comment_note, comment_shot, target:social_targets(id,name,channel,url,image_url), post:social_posts(id,title,media,link_url), variant:social_variants(id,label)';

/**
 * Every queue row of one campaign, with its target — the control centre's feed,
 * plus whether the read hit its ceiling. Same reason postUsage() and
 * liveQueuePlan() report truncation: past the limit the rows dropped are the
 * furthest-out ones, so the numbers would read as a finished run.
 */
export async function campaignQueueWithStats(campaignId: string): Promise<{ rows: QueueRow[]; truncated: boolean }> {
  const rows = unwrap<QueueRow[]>(
    await db().from('social_queue').select(CAMPAIGN_FEED_SELECT).eq('campaign_id', campaignId).order('scheduled_at').limit(CAMPAIGN_QUEUE_LIMIT),
  );
  return { rows, truncated: rows.length >= CAMPAIGN_QUEUE_LIMIT };
}

/**
 * The media of the post a run publishes — one row, for the run card's cover.
 *
 * The dashboard used to take this from the upcoming queue rows, which carry
 * their post already. That works only while something is still scheduled: a
 * run whose rows have all finished lost its picture at exactly the moment the
 * owner looks to see what went out. Joining media into campaignStates() would
 * have fixed it by attaching a jsonb column to as many as 5000 rows to read
 * one; this reads the one.
 */
export async function runCoverMedia(campaignId: string): Promise<MediaItem[] | null> {
  const { data } = await db()
    .from('social_posts')
    .select('media')
    .eq('campaign_id', campaignId)
    .neq('status', 'archived')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  const media = (data as { media?: MediaItem[] } | null)?.media;
  return media && media.length ? media : null;
}

/**
 * The same cover, for several runs, in ONE request.
 *
 * The dashboard used to feature exactly one run and read its cover on its own.
 * It now shows every live run in a swipe strip, and the obvious way to fill
 * that strip — runCoverMedia() per card — is N requests on the screen whose
 * speed the owner complained about by name. This is one.
 *
 * SAME RULE PER CAMPAIGN as runCoverMedia(): the most recently updated
 * non-archived post wins, and if that post has no media the answer is nothing
 * rather than an older post's picture. Rows arrive newest-first, so the first
 * one seen for a campaign is that post; `seen` is what keeps a later row from
 * standing in for it.
 *
 * The ceiling is high enough to be irrelevant for a strip of a handful of runs
 * and low enough that this can never pull a whole table: it is PostgREST's own
 * cap, which is the only number here that is not ours to choose.
 */
export async function runCovers(campaignIds: string[]): Promise<Record<string, MediaItem[]>> {
  if (!campaignIds.length) return {};

  /*
   * ─── 11.12.2026 · התמונה היא של הפוסט הבא, לא של האחרון שנערך ──────────
   *
   *   "בעמוד הראשי איפה שהתמונה של הקמפיין — שתמיד יראה לי את התמונה של
   *    הפוסט הקרוב שאמור לצאת."
   *
   * This read used to be `order('updated_at')` over the round's posts and
   * take the first — "whichever post was edited last". On a round with one
   * post that is the right answer by accident. On a round with five, and
   * since 11.12 with a different post on each weekday, it is a picture of
   * whatever the owner happened to open last, over a card that says what is
   * about to go out.
   *
   * THE QUEUE IS THE ANSWER, because the queue IS the plan: the earliest row
   * that has not gone out yet carries the post that is next. Nothing is
   * derived, guessed or re-planned here — it is read off the same rows the
   * worker will claim.
   *
   * THE OLD READ STAYS AS THE FALLBACK, for the round between its rounds:
   * nothing is waiting, so there is no "next" to show, and the post last
   * worked on is the best picture available.
   */
  const out: Record<string, MediaItem[]> = {};

  /*
   * ─── 12.12.2026 · התמונה היא של השבב של היום ──────────────────
   *
   *   "בקמפיין יש 3 פוסטים, כל פוסט מתוזמן ליום אחר כמו שתכננתי, אני
   *    רוצה שכל פוסט שמתוזמן לאותו היום יראה לי את התמונה שלו בעמוד הראשי."
   *
   * THE CHIPS DECIDE, AND THEY DECIDE FIRST. Two earlier passes at this put
   * the queue ahead of the assignment and reasoned that a picture must match
   * what the worker will actually claim. The owner's answer is that the
   * picture is a label for the DAY, not a receipt for the queue: he assigned
   * ש׳ to a post, so on ש׳ the card wears that post's picture. A queue that
   * holds another post's rows is a fault to fix in the queue — and it is
   * fixed, in setCampaignPostLive and weeklyPlanFor — not a reason for the
   * card to report the fault back to him as a changed picture.
   *
   * FROM TODAY, for the same reason. The earlier pass started at tomorrow
   * because today's occasion had already gone out; that mattered when the
   * picture answered "what will the worker claim next". It answers "whose day
   * is it" now, and today is today until midnight in Asia/Jerusalem.
   *
   * Only a round that uses the chips is touched. With no assignment the two
   * layers below answer exactly as they always have.
   */
  let assignedFor: { days: CampaignPostDay[]; installed: boolean };
  try {
    assignedFor = await listCampaignPostDays(campaignIds);
  } catch {
    /* A READ THAT FAILS MUST NOT TAKE THE PICTURES THAT WOULD HAVE SUCCEEDED.
       The sole caller catches and drops the whole map, so a throw here would
       blank every tile on the strip. Same resolution as campaignWindows():
       no assignments, which is what a database without the chips has. */
    assignedFor = { days: [], installed: false };
  }
  if (assignedFor.installed && assignedFor.days.length) {
    const withDays = campaignIds.filter((id) => assignedFor.days.some((d) => d.campaign_id === id));
    const schedules = await campaignWindows(withDays);
    const owner = new Map<string, Map<number, string>>();
    for (const a of assignedFor.days) {
      let byDay = owner.get(a.campaign_id);
      if (!byDay) owner.set(a.campaign_id, (byDay = new Map<number, string>()));
      byDay.set(a.weekday, a.post_id);
    }

    /* postOfDay() IS THE ANSWER, and it is the campaigns screen's answer too.
       The scan used to be written out here, and the card on /social/campaigns
       asked a different question entirely ("which post is the queue waiting
       on"), so the two screens disagreed on the same Saturday. */
    const now = new Date();
    const wanted = new Map<string, string>();
    for (const campaignId of withDays) {
      const schedule = schedules[campaignId];
      if (!schedule) continue;
      const postId = postOfDay(schedule, owner.get(campaignId) ?? new Map(), now);
      if (postId) wanted.set(campaignId, postId);
    }

    if (wanted.size) {
      const mediaRes = await db().from('social_posts').select('id, media').in('id', [...new Set(wanted.values())]).neq('status', 'archived');
      /* Degrades like every other read here rather than throwing — see the
         catch above for why a throw out of this function is not an option. */
      const media = (mediaRes.error ? [] : (mediaRes.data ?? [])) as { id: string; media?: MediaItem[] }[];
      const byPost = new Map(media.map((m) => [m.id, m.media]));
      for (const [campaignId, postId] of wanted) {
        const m = byPost.get(postId);
        if (m?.length) out[campaignId] = m;
      }
    }
  }

  /* ומה שהשבבים לא ענו עליו — מהתור. */
  const unassigned = campaignIds.filter((id) => !out[id]);
  if (!unassigned.length) return out;

  const next = await db()
    .from('social_queue')
    .select('campaign_id, scheduled_at, post:social_posts(media)')
    .in('campaign_id', unassigned)
    .in('status', OPEN_STATUSES)
    .order('scheduled_at', { ascending: true })
    .limit(CAMPAIGN_ROLLUP_LIMIT);

  /* ONE ANSWER PER ROUND, the earliest row's. Ordered by scheduled_at, so the
     first row seen for a round is its next publication and a later one must
     not overwrite it — which `out` alone cannot express, because a post with
     no media leaves no mark there. */
  const answered = new Set<string>();
  if (!next.error) {
    for (const row of (next.data ?? []) as { campaign_id: string | null; post?: { media?: MediaItem[] } | null }[]) {
      const id = row.campaign_id;
      /* Ordered by scheduled_at, so the FIRST row seen for a campaign is its
         next publication. A later one must not overwrite it. */
      if (!id || answered.has(id)) continue;
      answered.add(id);
      if (row.post?.media?.length) out[id] = row.post.media;
    }
  }

  const stillMissing = campaignIds.filter((id) => !out[id]);
  if (!stillMissing.length) return out;

  const { data } = await db()
    .from('social_posts')
    .select('campaign_id, media, status')
    .in('campaign_id', stillMissing)
    .neq('status', 'archived')
    /* THE LIVE POST FIRST. With nothing in the queue, "what goes out next" is
       the post that is switched on; `updated_at` only decides between two
       that are equally on. DESCENDING, because the three values sort
       archived < draft < ready and it is `ready` that has to come first. */
    .order('status', { ascending: false })
    .order('updated_at', { ascending: false })
    .limit(CAMPAIGN_ROLLUP_LIMIT);
  const seen = new Set<string>();
  for (const row of (data ?? []) as { campaign_id: string | null; media?: MediaItem[] }[]) {
    const id = row.campaign_id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (row.media?.length) out[id] = row.media;
  }
  return out;
}

export async function campaignQueue(campaignId: string): Promise<QueueRow[]> {
  return (await campaignQueueWithStats(campaignId)).rows;
}

/**
 * One post's publication history, with the group on every row — what the
 * content library shows under "where has this been?". Same shape and same
 * ceiling as targetQueue() below; only the column it filters on differs.
 */
export async function postQueue(postId: string, limit = 100): Promise<QueueRow[]> {
  return unwrap<QueueRow[]>(
    await db().from('social_queue').select(QUEUE_SELECT).eq('post_id', postId).order('scheduled_at', { ascending: false }).limit(limit),
  );
}

/** One group's publication history, for its profile screen. */
export async function targetQueue(targetId: string, limit = 100): Promise<QueueRow[]> {
  return unwrap<QueueRow[]>(
    await db().from('social_queue').select(QUEUE_SELECT).eq('target_id', targetId).order('scheduled_at', { ascending: false }).limit(limit),
  );
}

export async function getTarget(id: string): Promise<SocialTarget | null> {
  return unwrap<SocialTarget | null>(await db().from('social_targets').select('*').eq('id', id).maybeSingle());
}

/**
 * Writes one line into the shared activity log so a campaign action taken on
 * the phone shows up in the notification bell and the feed, exactly like the
 * lines the two workers write. Never throws: a missing log line must not fail
 * the action the person actually asked for.
 */
export async function logClientActivity(
  level: ActivityEntry['level'],
  event: string,
  message: string,
  meta: Record<string, unknown> = {},
): Promise<void> {
  try {
    await db().from('social_activity_log').insert({ level, event, message, meta });
  } catch {
    /* logging is best-effort */
  }
}

/* --------------------------------------------------- manual publish queue */

/**
 * Every publication waiting for the owner to post it by hand, oldest first.
 * The manual assistant walks this list so it can say "group 7 of 32" and
 * jump straight to the next one.
 */
export async function manualQueue(): Promise<QueueRow[]> {
  return unwrap<QueueRow[]>(
    await db().from('social_queue').select(QUEUE_SELECT).eq('status', 'manual_pending').order('scheduled_at').limit(200),
  );
}

/* -------------------------------------------------------------- workers */

/**
 * THE COMPUTER'S OWN LAST WORD COUNTS, not only how recently it spoke.
 *
 * `online` was computed from last_seen_at alone, so a worker that had just
 * reported status 'offline' — the user closed the window, the program
 * self-updated — was still drawn as a healthy green computer for the whole
 * ninety-second cutoff. That is the same fault as "מראה שהמחשב מנותק למרות
 * שהוא מחובר" pointing the other way, and it is the more expensive direction:
 * a round launched inside that window shows a connected PC and then nothing
 * moves, with no explanation anywhere.
 *
 * Both halves are required. A fresh stamp with status 'offline' is a clean
 * shutdown; a stale stamp with status 'online' is a machine that stopped
 * answering mid-sentence. Only "spoke recently AND did not say goodbye" is
 * connected.
 */
export async function listWorkers(): Promise<(SocialWorker & { online: boolean })[]> {
  const rows = unwrap<SocialWorker[]>(await db().from('social_workers').select('*').order('created_at'));
  const cutoff = Date.now() - WORKER_OFFLINE_AFTER_SECONDS * 1000;
  return rows.map((w) => ({
    ...w,
    online: Boolean(w.last_seen_at && new Date(w.last_seen_at).getTime() > cutoff) && w.status !== 'offline',
  }));
}

/**
 * ─── THE OWNER'S PANEL: WHO IS CONNECTED, AND UNDER WHICH USER ──────────────
 *
 * "ותוסיף רק אצלי, לא אצל הלקוחות."
 *
 * ASKED OF THE SERVER, NOT OF THE DATABASE, and that is the whole point. Every
 * other read in this file goes straight to Supabase with the signed-in
 * person's own token, where RLS decides what they may see — which is exactly
 * why this question cannot be asked that way: the answer spans every business,
 * and the owner's token can see his own. So it is a route, the allowlist lives
 * in the server's environment, and the browser is told nothing it has not
 * earned.
 *
 * A CUSTOMER GETS `admin: false` AND NOT AN ERROR. The screen then draws no
 * panel, nothing is logged in their console, and the payload carries no hint
 * that anyone else exists. Only a transport or server failure throws.
 */
export const loadAdminPresence = () => callSocialApi<AdminPresence>('/api/social/admin/presence', { method: 'GET' });

/**
 * Queue one instruction for the local worker.
 *
 * `payload` is a ONE-TIME envelope, not a field. A login can carry the
 * Facebook sign-in details the owner typed on this screen, because the
 * product is meant to be sold — a customer enters their own details on their
 * own phone instead of walking to the machine that publishes. The worker
 * empties the column in the same statement that claims the command, before it
 * opens a browser, so nothing here becomes a stored secret.
 *
 * It is never read back: the row is inserted and only its id is returned, and
 * listRecentCommands names its columns rather than asking for all of them.
 */
export async function sendWorkerCommand(
  workerId: string | null,
  command: WorkerCommandName,
  /* A list of addresses is a legitimate payload now (see startJoinGroups), so
     this is no longer a map of strings. Still JSON and still one-time: the
     worker empties the column in the same update that claims the command. */
  payload?: Record<string, string | string[]>,
): Promise<{ id: string }> {
  return unwrap<{ id: string }>(
    await db()
      .from('social_worker_commands')
      .insert({ worker_id: workerId, command, ...(payload ? { payload } : {}) })
      .select('id')
      .single(),
  );
}

const COMMAND_COLUMNS = 'id, worker_id, command, status, result, created_at, finished_at';

/**
 * One command, by the id its insert returned.
 *
 * It exists so a screen can WAIT for an answer instead of guessing at how long
 * the machine takes. The profile switcher is the case that needed it: pressing
 * a name queues a command, the computer then spends half a minute inside
 * Facebook, and until this existed the app learned the outcome only from the
 * next sixty-second read of the worker row — so a switch that had already
 * failed still looked like it was in progress, and one that had succeeded took
 * a minute to show.
 *
 * Named columns, not '*', for the reason listRecentCommands gives: `payload`
 * may hold a password for the second before the worker claims the row.
 */
export async function getWorkerCommand(id: string): Promise<WorkerCommand | null> {
  const { data, error } = await db().from('social_worker_commands').select(COMMAND_COLUMNS).eq('id', id).maybeSingle();
  if (error) throw error;
  return (data as WorkerCommand | null) ?? null;
}

/*
 * HOW LONG A SCREEN WILL WAIT FOR THE MACHINE, and how often it asks.
 *
 * The computer picks a command up within five seconds (SOCIAL_WORKER_POLL_MS)
 * and then spends the rest of the time inside Facebook — for a profile switch
 * that is a page load, the account menu, the row, Facebook's own reload,
 * sometimes a confirmation, then re-reading who it has become. Twenty to forty
 * seconds is ordinary and a slow machine on a slow line is worse, so the
 * ceiling is generous: it exists to stop a screen waiting forever on a computer
 * that was switched off mid-command, not to judge how long Facebook may take.
 *
 * ONE SECOND between asks — one row, by its primary key, and only while
 * something is actually in flight. It was two and a half, which on a switch that
 * now takes five or six seconds was up to half of the remaining wait spent
 * looking at a finished answer nobody had fetched yet.
 */
export const COMMAND_POLL_MS = 1_000;
export const COMMAND_WAIT_MS = 150_000;

/**
 * Wait for one command to finish, and hand back how it went.
 *
 * `null` means it has not finished — not that it failed. The command is still
 * in the queue and the machine will run it when it gets to it, so a screen that
 * gets null must say exactly that rather than reporting a failure that has not
 * happened.
 *
 * A read that throws (a phone that lost signal for a moment) is not an answer
 * either and simply costs one tick.
 */
export async function waitForWorkerCommand(id: string, waitMs = COMMAND_WAIT_MS): Promise<WorkerCommand | null> {
  /* The default suits a command that answers in seconds. A join run is paced
     on purpose — a minute or two between groups — so its caller passes its own
     ceiling rather than being told after thirty seconds that the machine is
     slow, which it is not: it is being careful. */
  for (let waited = 0; waited < waitMs; waited += COMMAND_POLL_MS) {
    await new Promise((done) => setTimeout(done, COMMAND_POLL_MS));
    const cmd = await getWorkerCommand(id).catch(() => null);
    if (cmd?.status === 'done' || cmd?.status === 'failed') return cmd;
  }
  return null;
}

/*
 * ─── WHERE A JOIN RUN IS, READ BY THE SCREEN THAT STARTED IT ─────────────
 *
 * `progress` is DELIBERATELY NOT IN COMMAND_COLUMNS, and that is the single
 * most important line in this block. Eight consumers share that constant —
 * the login flow, the profile switcher, discovery, the scan, leave, and both
 * recent-command lists that the PC-status card renders on every /social
 * screen. On a database that has not run social-latest.sql, naming an
 * unknown column there would make EVERY one of those selects fail: commands
 * would run to their full timeout because waitForWorkerCommand swallows a
 * failed poll, and the status card would throw on every screen. One unrun
 * migration would take the product out. So this reader names its own columns
 * and degrades by itself.
 */
let joinProgressColumnMissing = false;

export interface JoinRunRow {
  id: string;
  status: WorkerCommand['status'];
  result: string | null;
  progress: JoinProgress | null;
}

/**
 * The command row, with the live position when the database has it.
 *
 * Returns `progress: null` — never throws — when the column is not there, and
 * remembers that for the rest of the session so the second poll does not pay
 * for the same refusal. The screen then draws what it can read from the
 * activity log instead, which is the outcomes and the count.
 */
export async function readJoinRun(id: string): Promise<JoinRunRow | null> {
  const columns = joinProgressColumnMissing ? 'id, status, result' : 'id, status, result, progress';
  const { data, error } = await db().from('social_worker_commands').select(columns).eq('id', id).maybeSingle();
  if (error) {
    if (!joinProgressColumnMissing && /progress/i.test(error.message)) {
      joinProgressColumnMissing = true;
      return readJoinRun(id);
    }
    throw error;
  }
  const row = data as unknown as { id: string; status: WorkerCommand['status']; result: string | null; progress?: unknown } | null;
  if (!row) return null;
  return { id: row.id, status: row.status, result: row.result, progress: (row.progress as JoinProgress | null) ?? null };
}

/**
 * Every group this run has finished, from the rows the worker has always
 * written — one per group, the moment its outcome is known.
 *
 * THIS IS THE FLOOR UNDER THE WHOLE FEATURE, and it needs no migration and no
 * worker update. Correlating by time is sound here rather than lucky: all 88
 * group_join rows in this account's history fall inside a join command's own
 * window, with no orphans, because nothing else writes that event.
 */
export async function listJoinOutcomes(sinceIso: string): Promise<ActivityEntry[]> {
  return unwrap<ActivityEntry[]>(
    await db()
      .from('social_activity_log')
      .select('id, at, level, event, message, meta')
      .eq('event', 'group_join')
      .gte('at', sinceIso)
      .order('at', { ascending: true })
      .limit(200),
  );
}

export async function listRecentCommands(limit = 5): Promise<WorkerCommand[]> {
  /* Named columns, not '*': `payload` may hold a password for the second or
     two before the worker claims it, and this list is rendered on screen. */
  return unwrap<WorkerCommand[]>(await db().from('social_worker_commands').select(COMMAND_COLUMNS).order('created_at', { ascending: false }).limit(limit));
}

export async function markManualPublished(id: string, permalink: string): Promise<void> {
  await updateQueueItem(id, {
    status: 'published',
    published_at: new Date().toISOString(),
    permalink: permalink || null,
    error: null,
    method: 'manual',
  });
  /*
   * AND IT COUNTS TOWARD THE 100, which is the owner's own decision on 11.11:
   * "פרסומים שסומנו ידנית — כן, נספר". It is the same account and the same
   * quota, and Facebook has no idea which of our two hands posted it. A
   * mechanism that only counted the engine's publications would quietly let
   * the day's real total run past the ceiling it exists to hold.
   *
   * AFTER THE WRITE, NEVER BEFORE — updateQueueItem throws when the row did
   * not save, so a failed mark cannot advance the cursor. And the tick is
   * allowed to fail silently: it returns null rather than throwing, so a
   * database without v41, or one blink of a phone's signal, costs the count
   * and never the mark the owner just made.
   */
  await cycleTick(db(), true);
}

export async function cancelAllScheduled(opts: { onlyToday?: boolean } = {}): Promise<number> {
  /*
   * ─── 12.12.2026 · "שאפס הכל יהיה רק ליום פרסום הנוכחי" ──────
   *
   * The chip sits beside a tile that says היום and used to cancel every
   * waiting row in every campaign for every future day — 304 against a tile
   * reading 97, which is the question the owner asked. Now the chip passes
   * `onlyToday` and the panic button at the foot of the screen does not, so
   * clearing the future is still possible and is no longer something that can
   * happen by pressing the wrong word.
   *
   * UP TO THE END OF TODAY, not "between midnight and midnight". A row whose
   * hour has passed and which has not gone out is the queue of right now, not
   * a future plan, and a person emptying "today" means it. So the bound is one
   * end only: everything before tomorrow begins, in Asia/Jerusalem.
   */
  const until = opts.onlyToday ? zonedToUtc(addDaysISO(zonedDateISO(new Date()), 1), '00:00').toISOString() : null;
  const inDay = <T extends { lt: (col: string, v: string) => T }>(q: T): T => (until ? q.lt('scheduled_at', until) : q);
  /*
   * ─── 12.12.2026 · והאיפוס חייב לשכוח גם את התוכנית ──────────
   *
   *   "עשיתי איפוס למעלה איפה שמראה 0, אחרי זה החזרתי שוב את הקמפיין,
   *    אמורים לצאת 40 פוסטים — למה בממתינים הוא מראה 0?"
   *
   * Because this function wrote to ONE table. The rows went to 'skipped' and
   * `social_schedules.planned_until` — the stamp that says "this schedule is
   * already laid out to here" — was left exactly as the last successful pass
   * wrote it: the end of today, in Asia/Jerusalem.
   *
   * plan.ts then does what it is supposed to do:
   *     const plannedAhead = Boolean(schedule.planned_until)
   *                       && new Date(schedule.planned_until) > now;
   * — true, so the occasion is already planned, so nothing is written. The
   * queue the owner just emptied cannot refill until tomorrow, and nothing on
   * any screen says why. Switching the campaign off and on does not help:
   * nothing on that path clears the stamp either, and the one function that
   * does clear it (revivePlanFailures, plan.ts) is deliberately narrow — it
   * wants a RETIRED schedule that failed to plan in the last week.
   *
   * So the stamp is cleared here, for the schedules whose rows this call just
   * cancelled. "אפס הכל" now means what it says: forget today's plan, not
   * delete today's rows and go on pretending they exist.
   *
   * BEFORE THE CANCEL, NOT AFTER. If this write fails, nothing has been
   * destroyed and the owner gets an honest error; the other order would
   * cancel his queue and then leave it unable to refill, with the screen
   * reporting success.
   *
   * ACTIVE SCHEDULES ONLY. A 'now', 'once' or 'drip' schedule is retired the
   * moment plan.ts has laid it out, and it carries a `planned_until` for that
   * reason — clearing it would re-plan a round that has already gone out, at
   * new instants, to the same groups. plan.ts's own revive carries that
   * warning in its docstring; this is the same rule.
   *
   * AND IT CANNOT DOUBLE-POST. occupiedSlots() counts 'published' rows as
   * holding their slot, and the repeat guard in rules.ts refuses the same
   * post to the same group inside the account's floor. Re-planning offers
   * the round again; it does not re-publish what already went out.
   */
  const waiting = unwrap<{ schedule_id: string | null }[]>(
    await inDay(
      db()
        .from('social_queue')
        .select('schedule_id')
        .neq('step', MAYBE_LIVE_STEP)
        .in('status', CANCELLABLE),
    ),
  );
  const schedules = [...new Set(waiting.map((r) => r.schedule_id).filter((id): id is string => Boolean(id)))];
  if (schedules.length) {
    unwrap(await db().from('social_schedules').update({ planned_until: null }).in('id', schedules).eq('active', true));
  }

  const rows = unwrap<{ id: string }[]>(
    await inDay(
      db()
        .from('social_queue')
        .update({ status: 'skipped', step: '', skip_reason: 'בוטל — עצירת כל התורים' })
        .neq('step', MAYBE_LIVE_STEP)
        .in('status', CANCELLABLE),
    ).select('id'),
  );
  return rows.length;
}

/**
 * Failures and skips since an instant — the dashboard's "נכשלו היום" tile.
 *
 * IT USED TO BE AN ALL-TIME HEAD COUNT, and the owner asked for this after
 * looking at a "38 נכשלו" that had been accumulating since the product's
 * first week, beside a "0 פורסמו היום" that was about today. One tile
 * describing this morning and the tile next to it describing the whole of
 * recorded history, in the same row, in the same size.
 *
 * `updated_at`, not a column named for the failure, because there is no such
 * column: a row records WHEN it failed only through the trigger that stamps
 * every update (social-schema.sql, social_queue_set_updated_at). That makes
 * this "reached a terminal state today" rather than "failed today", and the
 * two differ only if something touches a finished row later — which nothing
 * does. It is the same instant listLiveQueue() already treats as the moment a
 * publication finished, so both screens agree about which day a failure
 * belongs to.
 */
export async function countFailuresSince(sinceISO: string): Promise<{ failed: number; skipped: number }> {
  const count = async (status: QueueStatus) => {
    const res = await db().from('social_queue').select('id', { count: 'exact', head: true }).eq('status', status).gte('updated_at', sinceISO);
    if (res.error) throw friendlyError(res.error);
    return res.count ?? 0;
  };
  const [failed, skipped] = await Promise.all([count('failed'), count('skipped')]);
  return { failed, skipped };
}

/**
 * WHEN THIS ACCOUNT LAST PUBLISHED ANYTHING — the instant rules.ts measures its
 * spacing rule from, read the same way rules.ts reads it.
 *
 * "הפרש בין פוסטים: כל דקה" is the campaign's own gap, and the engine enforces
 * a second one on top: limits.minGapMinutes, plus browser.groupMinGapMinutes
 * for a group, counted from the most recent publication of the WHOLE account.
 * Without this instant a card can only ever know half the answer, and the half
 * it knew was the smaller one — so it printed a minute the engine would not
 * honour, and a worker holding for that gap claims nothing, writes no
 * deferral, and leaves the wrong minute on screen for the whole wait.
 *
 * NOT SCOPED BY CAMPAIGN, and not by account either — deliberately the same
 * unscoped read as rules.ts and the worker's spacingGate, whose own comment
 * explains why ("DELIBERATELY NOT SCOPED BY ACCOUNT"). A narrower read here
 * would answer a different question from the one being enforced, which is how
 * the two drifted apart in the first place.
 *
 * One row, one column. Null on a database that has never published.
 */
export async function lastPublishedAt(): Promise<string | null> {
  const res = await db()
    .from('social_queue')
    .select('published_at')
    .eq('status', 'published')
    .not('published_at', 'is', null)
    .order('published_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (res.error) throw friendlyError(res.error);
  return (res.data as { published_at: string } | null)?.published_at ?? null;
}

export async function countPublishedSince(sinceISO: string): Promise<number> {
  const res = await db().from('social_queue').select('id', { count: 'exact', head: true }).eq('status', 'published').gte('published_at', sinceISO);
  if (res.error) throw friendlyError(res.error);
  return res.count ?? 0;
}

/** What the account has published and failed since its very first day. */
export type LifetimeStats = {
  published: number;
  failed: number;
  /** published / (published + failed), or null before anything has finished. */
  successRate: number | null;
  /** The first publication on record, ISO, or null if there has never been one. */
  firstAt: string | null;
  /**
   * How many of `published` came from rows the queue no longer holds — and,
   * separately, how many of `failed` did.
   *
   * ─── 14.12.2026 · WHY THIS IS TWO FIELDS AND NOT ONE ────────────────────
   *
   * It was a single `recovered: archPub + archFail`, and the card drew it
   * under the headline as "מתוכם N שוחזרו" — "of them". The "them" is the
   * PUBLISHED total, which contains archPub and not archFail, so the figure
   * was overstated by every recovered failure: on the live account it said
   * 990 where the true answer was 265. On an account whose queue has been
   * cleared it could exceed the headline it claimed to be part of.
   *
   * A number that is a subset of something must be counted over that
   * something. Two fields, so neither caller can pick the wrong one.
   */
  recoveredPublished: number;
  recoveredFailed: number;
};

/**
 * ─── 13.12.2026 · THE LIFETIME COUNTER, AND WHY IT IS NOT ONE COUNT ───────
 *
 *   "יש לוודא שמונה סה״כ הפרסומים מציג את כלל הפרסומים שבוצעו מאז היום
 *    הראשון שבו המשתמש התחיל להשתמש במערכת, ולא ממועד הוספת הרכיב החדש."
 *
 * SELECTING count(*) FROM social_queue WOULD NOT ANSWER THAT, and the reason
 * is in the schema rather than in this file: social_queue.post_id and
 * .target_id are both ON DELETE CASCADE, so deleting one post erases every
 * publication it ever produced and deleting a group erases every publication
 * ever made to it. A count over that table is a count of what has not yet
 * been deleted — which on the live database on 13.12.2026 was 992 rows short
 * of what had really happened.
 *
 * So the total is read from TWO places and they cannot overlap:
 *   · social_queue — the rows that still exist;
 *   · social_publication_archive — the rows that do not (v53). A row arrives
 *     there only as it is being deleted, or from the activity log for the
 *     ones already gone, and its PRIMARY KEY is the publication's own id, so
 *     the database itself refuses to hold the same publication twice.
 *
 * FOUR HEAD COUNTS, NOT A TABLE SCAN: every one of these is `head: true` with
 * `count: 'exact'`, so nothing is transferred but the number. The archive is
 * indexed on (tenant_id, outcome) for exactly these two.
 *
 * Both reads are RLS-scoped to the account, in the same way, so the number is
 * this customer's own and never the installation's.
 */
export async function lifetimeStats(): Promise<LifetimeStats> {
  const head = () => ({ count: 'exact' as const, head: true });
  const [livePub, liveFail, archPub, archFail, firstLive, firstArch] = await Promise.all([
    db().from('social_queue').select('id', head()).eq('status', 'published'),
    db().from('social_queue').select('id', head()).eq('status', 'failed'),
    db().from('social_publication_archive').select('queue_id', head()).eq('outcome', 'published'),
    db().from('social_publication_archive').select('queue_id', head()).eq('outcome', 'failed'),
    /* The first publication on record, which is the "since when" the card
       claims. One row from each side; the earlier of the two wins. */
    db().from('social_queue').select('published_at').eq('status', 'published')
      .not('published_at', 'is', null).order('published_at', { ascending: true }).limit(1),
    db().from('social_publication_archive').select('at').eq('outcome', 'published')
      .not('at', 'is', null).order('at', { ascending: true }).limit(1),
  ]);
  for (const res of [livePub, liveFail, archPub, archFail, firstLive, firstArch]) {
    if (res.error) throw friendlyError(res.error);
  }
  const published = (livePub.count ?? 0) + (archPub.count ?? 0);
  const failed = (liveFail.count ?? 0) + (archFail.count ?? 0);
  const finished = published + failed;
  const stamps = [
    (firstLive.data as { published_at: string | null }[] | null)?.[0]?.published_at ?? null,
    (firstArch.data as { at: string | null }[] | null)?.[0]?.at ?? null,
  ].filter((s): s is string => Boolean(s));
  return {
    published,
    failed,
    /* null, not 0 and not 100: an account that has never finished a
       publication has no success rate, and printing either number as one is
       the invented figure this module keeps being rebuilt to refuse. */
    successRate: finished > 0 ? (published / finished) * 100 : null,
    firstAt: stamps.length ? stamps.sort()[0] : null,
    recoveredPublished: archPub.count ?? 0,
    recoveredFailed: archFail.count ?? 0,
  };
}

/**
 * PUBLICATIONS THAT WENT OUT TODAY BUT ARE NOT PART OF TODAY'S PLAN, per round.
 *
 * "הפוסטים יוצאים עכשיו יותר מהר, אבל לא סופר לי את הפוסטים בקמפיין עמוד ראשי."
 *
 * The header counts by WHEN A ROW PUBLISHED and is account-wide; a campaign
 * card counts by WHEN A ROW WAS DUE and is one round. Both are right about
 * their own question, and "31" beside "0 / 207" is what that costs when
 * neither says which question it answered.
 *
 * This is the missing third number, and it is NOT a re-keying of either of
 * them. The card's total stays the PLAN — the 207 groups he set up — because a
 * denominator that grows through the day with yesterday's tail is "מה זה
 * ה-497 הזה?" pointing the other way. A fact that is missing gets a sentence,
 * not a bigger denominator.
 *
 * ONE PREDICATE, NOT A SUBTRACTION. "published today minus progress.published"
 * is two differently-sourced aggregates and can go negative or double-count —
 * markManualPublished() stamps published_at without touching scheduled_at, so
 * the two sets are not nested. Counting the rows the predicate selects cannot.
 *
 * NO MIGRATION, deliberately. A new column on social_campaign_counts would
 * answer "column does not exist" on every database that has v27 and not this,
 * isMissingRelation() would match it, and EVERY card would silently drop to
 * the row-counting path until the owner ran SQL. This answers the same either
 * way — which matters, because the un-migrated path is also where the card
 * denies the publication it is being asked about.
 *
 * `whole` is the ceiling, disclosed rather than trusted, like todayIsWhole: a
 * day past the limit reports a FLOOR and the card says "לפחות".
 */
export async function countPublishedOutsidePlanToday(opts: {
  sinceISO: string;
  untilISO: string;
  todayISO: string;
  campaignIds?: string[];
}): Promise<{ map: Record<string, number>; whole: boolean }> {
  let q = db()
    .from('social_queue')
    .select('campaign_id, scheduled_at')
    .not('campaign_id', 'is', null)
    .eq('status', 'published')
    .gte('published_at', opts.sinceISO)
    .lt('published_at', opts.untilISO)
    .order('published_at', { ascending: false })
    .limit(CAMPAIGN_ROLLUP_LIMIT);
  if (opts.campaignIds) q = q.in('campaign_id', opts.campaignIds);
  try {
    const rows = unwrap<{ campaign_id: string; scheduled_at: string }[]>(await q);
    const map: Record<string, number> = {};
    for (const r of rows) {
      if (zonedDateISO(new Date(r.scheduled_at)) === opts.todayISO) continue;
      map[r.campaign_id] = (map[r.campaign_id] ?? 0) + 1;
    }
    return { map, whole: rows.length < CAMPAIGN_ROLLUP_LIMIT };
  } catch {
    /* A read added to EXPLAIN a number must not be able to break the card it
       explains. Nothing known means nothing claimed. */
    return { map: {}, whole: false };
  }
}

/**
 * The four dashboard tiles, exactly.
 *
 * This used to be `select('status')` with no limit and no order: it pulled
 * every row in the table onto a phone to count nine integers, and PostgREST's
 * own `db-max-rows` (1000 by default on Supabase) silently capped it — so past
 * a thousand rows the largest numbers on the screen were a ceiling printed as
 * a fact, with no way to tell. Nine `head: true, count: 'exact'` queries
 * return the real totals and transfer no rows at all.
 */
export async function countByStatus(): Promise<Record<QueueStatus, number>> {
  const results = await Promise.all(
    ALL_QUEUE_STATUSES.map(async (status) => {
      const res = await db().from('social_queue').select('id', { count: 'exact', head: true }).eq('status', status);
      if (res.error) throw friendlyError(res.error);
      return [status, res.count ?? 0] as const;
    }),
  );
  return Object.fromEntries(results) as Record<QueueStatus, number>;
}

/**
 * HOW MANY WAITING PUBLICATIONS FALL INSIDE A WINDOW — an exact head count,
 * no rows transferred.
 *
 * "כאן הפרסומים הקרובים להראות רק את מה שעומד להתפרסם בתווך זמן של 24 שעות."
 *
 * The dashboard's upcoming list is a capped read (UPCOMING_LIMIT rows, soonest
 * first), so counting the window by filtering that array in JavaScript would
 * print the CEILING as the total the moment more than forty rows were due —
 * the exact fault this file's own comments keep naming. This asks the
 * database, which is the only thing that knows.
 *
 * Same statuses as the list it describes (AUTOMATIC_WAITING_STATUSES), so the
 * number under the card and the rows inside it count the same set.
 */
export async function countWaitingWithin(untilISO: string): Promise<number> {
  const res = await db()
    .from('social_queue')
    .select('id', { count: 'exact', head: true })
    .in('status', AUTOMATIC_WAITING_STATUSES as unknown as string[])
    .lte('scheduled_at', untilISO);
  if (res.error) throw friendlyError(res.error);
  return res.count ?? 0;
}

/**
 * ─── 12.12.2026 · כמה דורשים טיפול מאותו יום פרסום ──────────────────────
 *
 *   "יש 208 שדורש טיפול .. שיקרה נתונים רק של מה שדורש טיפול שלי מאותו יום
 *    פרסום ולא כמו שיש מלפני חודש חודשיים."
 *
 * countByStatus() לא מסנן תאריך בכלל, ולכן האריח "N דורשים אתכם" הדפיס
 * ספירה של כל הזמנים. על המסד החי זה היה 396 שורות needs_attention, הישנה
 * מ-30.09, מתוכן אחת בלבד מהיום — מספר שאי אפשר לעשות איתו כלום.
 *
 * הגבול הוא תחילת היום הקלנדרי באזור הזמן, ולא "לפני 24 שעות": זו אותה
 * הגדרה שבה מסך ההיסטוריה פותח range=1, ולכן המספר כאן והשורות שהוא פותח
 * הם אותה קבוצה בדיוק. בלי זה האריח היה סופר אחד והרשימה מציגה אחר —
 * התקלה שהקובץ הזה כבר תיקן פעם עבור "נכשלו".
 *
 * countByStatus לא נגעה: כל שאר האריחים וחלונות האישור קוראים ממנה, והם
 * אמורים להישאר ספירות של כל הזמנים.
 */
export async function countNeedsHumanSince(fromISO: string): Promise<number> {
  const res = await db()
    .from('social_queue')
    .select('id', { count: 'exact', head: true })
    .in('status', NEEDS_HUMAN_STATUSES as unknown as string[])
    .gte('scheduled_at', fromISO);
  if (res.error) throw friendlyError(res.error);
  return res.count ?? 0;
}

/**
 * The same counts, rolled up through the single classification, plus the
 * invariant check on them. Every tile and every confirmation dialog on the
 * dashboard reads from this, so they cannot drift apart again.
 */
export async function queueSummary(): Promise<{ counts: Record<QueueStatus, number>; summary: QueueSummary }> {
  const counts = await countByStatus();
  const summary = summarizeQueue(counts);
  await reportViolations(checkQueueInvariants(counts, summary), 'queue');
  return { counts, summary };
}

/**
 * Invariant violations reach the owner the way everything else does — as a
 * Hebrew line in the activity log, never as an error on screen. Best-effort:
 * a log that cannot be written must not break the screen it was describing.
 */
async function reportViolations(violations: InvariantViolation[], subject: string): Promise<void> {
  const fresh = takeUnreported(violations, subject);
  for (const v of fresh) {
    await logClientActivity('warn', `invariant_${v.code}`, `אי-התאמה בספירת הפרסומים — ${v.message}`, v.meta);
  }
}

/* ------------------------------------------------------------------ log */

/** Publications in a window, for the dashboard's "today"/"this week" tiles. */
export async function countPublishedBetween(sinceISO: string, untilISO?: string): Promise<number> {
  let q = db().from('social_queue').select('id', { count: 'exact', head: true }).eq('status', 'published').gte('published_at', sinceISO);
  if (untilISO) q = q.lte('published_at', untilISO);
  const res = await q;
  if (res.error) throw friendlyError(res.error);
  return res.count ?? 0;
}

/**
 * The activity log, newest first.
 *
 * `before` and `since` both filter on `at`, which is the one indexed column on
 * this table (social_activity_log_at_idx). That is not a detail: filtering by
 * `event` or `level` server-side would be a sequential scan of every row the
 * product has ever written, so the surfaces that need those narrow the rows
 * they already hold (see filterActivity() in activity.ts) rather than asking
 * the database for them.
 *
 * `before` is a cursor, not a page number: it takes the `at` of the last row
 * already on screen, so a row written while the owner is reading cannot shift
 * the window and make a row appear twice or not at all.
 */
export async function listActivity(limit = 40, opts: { before?: string; since?: string } = {}): Promise<ActivityEntry[]> {
  let q = db().from('social_activity_log').select('*').order('at', { ascending: false }).limit(limit);
  if (opts.before) q = q.lt('at', opts.before);
  if (opts.since) q = q.gte('at', opts.since);
  return unwrap<ActivityEntry[]>(await q);
}

/**
 * ─── THE LOG LINES THAT BELONG TO ONE PUBLICATION ─────────────────────────
 *
 *   "יומן פעילות (3)… יש להציג רק אירועים אמיתיים שנשמרו במערכת."
 *
 * Every publish-path writer stamps `meta.queueId` (see queueIdOf in
 * activity.ts), so the rows exist. Reading them is the problem.
 *
 * THE OBVIOUS QUERY DOES NOT WORK, and this is measured rather than feared:
 * `social_activity_log?meta->>queueId=eq.<id>` answered 57014 — "canceling statement
 * due to statement timeout" — against the live table on 09.11.2026. There is
 * no index on that JSON path and the table is ~24,000 rows, so PostgREST has
 * to deserialise every one of them. A window that hangs for ten seconds and
 * then shows nothing is worse than a window with no log at all.
 *
 * So the filter is the column that IS indexed — `at`, which every other read
 * of this table sorts on — bounded to the publication's own lifetime with a
 * margin either side, and the exact match on queueId happens here, over the
 * handful of rows that came back. Measured on the same data: 1.1s, 17 rows
 * crossing the wire, 1 of them this publication's.
 *
 * READ-ONLY. Nothing here writes, retries, or changes a status; it is the
 * window's own display and nothing in the publishing path can tell it ran.
 */
export async function listQueueActivity(row: Pick<QueueRow, 'id' | 'claimed_at' | 'scheduled_at' | 'published_at' | 'updated_at'>): Promise<ActivityEntry[]> {
  /* The margin is generous on purpose: a row can be logged a little before it
     is claimed (the planner's own line) and a little after it is updated (a
     verification that lands late). Ten minutes of a sorted index is cheap. */
  const MARGIN_MS = 10 * 60 * 1000;
  const stamps = [row.claimed_at, row.scheduled_at, row.published_at, row.updated_at]
    .filter((x): x is string => Boolean(x))
    .map((x) => Date.parse(x))
    .filter((n) => Number.isFinite(n));
  if (!stamps.length) return [];
  const from = new Date(Math.min(...stamps) - MARGIN_MS).toISOString();
  const to = new Date(Math.max(...stamps) + MARGIN_MS).toISOString();
  const rows = unwrap<ActivityEntry[]>(
    await db()
      .from('social_activity_log')
      .select('*')
      .gte('at', from)
      .lte('at', to)
      .order('at', { ascending: true })
      .limit(400),
  );
  return rows.filter((e) => queueIdOf(e) === row.id);
}

/** Creates a "publish now" schedule and kicks the worker immediately. */
export async function publishNow(postId: string, targetIds: string[]): Promise<void> {
  await createSchedule({
    post_id: postId,
    mode: 'now',
    timezone: 'Asia/Jerusalem',
    run_at: new Date().toISOString(),
    weekly: {},
    interval_days: null,
    interval_time: null,
    target_ids: targetIds,
  });
  await callSocialApi('/api/social/run');
}

/* ------------------------------------------------- live queue tuning */

/**
 * Everything the "הפרסום הבא" tuner needs about the queue that is still
 * waiting, in one read.
 *
 * "Pending" here means a row that has not started yet — 'scheduled' or
 * 'paused'. A 'publishing' / 'awaiting_confirmation' row is already mid-flight
 * and its instant is no longer ours to move, so it is deliberately out.
 *
 * Read it from the database rather than from whatever the dashboard happens to
 * be holding: src/app/social/page.tsx loads the queue newest-first with a limit
 * of 40, so with a long queue that array holds the FURTHEST-OUT rows, not the
 * next ones. A tuner that respaced that array would respace the wrong rows.
 */
export interface LiveQueueTarget {
  target: SocialTarget;
  /** Rows still waiting for this group. */
  pending: number;
  /** ISO of its soonest pending row. */
  nextAt: string | null;
}

export interface LiveQueuePlan {
  /** Pending rows, soonest first. */
  rows: QueueRow[];
  /** The gap actually between consecutive rows now (median), IN SECONDS. null if < 2 rows. */
  gapSeconds: number | null;
  /** The floor rules.ts enforces for a GROUP target right now, IN SECONDS. */
  effectiveGapSeconds: number;
  targets: LiveQueueTarget[];
  /** The post the pending rows belong to; null if they are mixed. */
  postId: string | null;
  campaignId: string | null;
  /**
   * The read hit LIVE_QUEUE_LIMIT, so `rows` is the soonest 500 and not the
   * whole queue. Additive to the agreed contract, and the screen needs it:
   * without it "ממתינים בתור: 500" is presented as a total when it is a cap,
   * and respaceQueue — which reads under the same limit — would leave the rows
   * beyond it sitting on instants the respaced ones now overlap.
   */
  truncated: boolean;
}

/**
 * Re-timeable rows: waiting on the clock rather than on a worker or a person.
 * From the single classification, so "pending" here means what it means
 * everywhere else in the module.
 */
const PENDING: QueueItem['status'][] = AUTOMATIC_WAITING_STATUSES;

/** A hard ceiling so one screen can never pull an unbounded table. */
const LIVE_QUEUE_LIMIT = 500;

/**
 * How many re-stamps may be in flight at once.
 *
 * Every row is its own request — PostgREST has no per-row UPDATE ... FROM —
 * and one at a time meant one mobile round trip per publication.
 *
 * SIX WAS TOO FEW, AND THE OWNER FOUND THE EDGE OF IT. A 218-row queue is
 * ceil(218/6) = 37 waves, and respaceQueue spends about six more round trips
 * on the settings, the window read, the row read and the activity line — some
 * forty-three in all, strictly one after another. On a phone on 4G that is
 * past the sheet's ninety-second deadline, and what he got was "השינוי נשלח,
 * אבל לא קיבלנו אישור בזמן" over a queue that had in fact been re-spaced
 * correctly. The arithmetic was right and the report timed out.
 *
 * TWENTY-FOUR brings the same queue to ten waves and the whole mutation to
 * about sixteen round trips. The ceiling on usefulness is the transport, not
 * this number: Supabase is HTTP/2, so the requests multiplex over one
 * connection, and a browser still on HTTP/1.1 serialises them six at a time by
 * itself — no worse than today.
 *
 * WHY NOT MORE: the wave is also what keeps the direction of travel between
 * waves, which is where the slot collisions are. A queue moving uniformly one
 * way has none by construction; a mixed one hands its collisions to the retry
 * pass below, and that pass is deliberately one row at a time. Widening the
 * wave moves work INTO that serial pass, so a number large enough to make the
 * whole queue one wave would be slower, not faster, on exactly the mixed
 * queues that need the retry.
 */
const RESTAMP_LANES = 24;

/**
 * NOTHING THE OWNER PRESSES MAY WAIT FOR EVER.
 *
 * supabase-js sets no timeout at all, so a request whose connection dies
 * mid-flight — an ordinary event on a phone moving between cells — never
 * settles, and a button that awaits it spins until the app is closed. Twenty-
 * five seconds is far longer than any query here legitimately takes and far
 * shorter than "for ever".
 *
 * Undefined where AbortSignal.timeout is missing, which is only very old
 * browsers: the previous, unbounded behaviour, rather than a crash.
 */
const STALL_MS = 25_000;
function stallSignal(): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(STALL_MS) : undefined;
}

/**
 * Same shape as QUEUE_SELECT, but the whole target row — the tuner lists the
 * groups themselves (picture, name, channel), not just the name on a row.
 */
const LIVE_QUEUE_SELECT =
  '*, target:social_targets(*), post:social_posts(id,title,media,link_url), variant:social_variants(id,label)';

/**
 * The median gap, not the mean: one row that somebody dragged a day out would
 * pull an average far away from the spacing every other row actually has, and
 * the owner would be shown a number that matches nothing on their screen.
 *
 * SECONDS, and the unit is the whole point. `Math.round(30_000 / 60_000)` is 1
 * and `Math.round(20_000 / 60_000)` is ZERO, so a queue genuinely spaced at
 * thirty seconds was measured as a minute — or as nothing at all — and
 * addTargetsToQueue then CONTINUED that queue at sixty. The owner's own
 * spacing was rounded away by the function whose job was to report it.
 */
function medianGapSeconds(sortedISO: string[]): number | null {
  if (sortedISO.length < 2) return null;
  const gaps: number[] = [];
  for (let i = 1; i < sortedISO.length; i += 1) {
    const ms = new Date(sortedISO[i]).getTime() - new Date(sortedISO[i - 1]).getTime();
    if (Number.isFinite(ms)) gaps.push(Math.round(ms / 1000));
  }
  if (!gaps.length) return null;
  gaps.sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  return gaps.length % 2 ? gaps[mid] : Math.round((gaps[mid - 1] + gaps[mid]) / 2);
}

/**
 * What rules.ts will actually demand between two GROUP publications, IN SECONDS.
 *
 * It ASKS accountGapSeconds() rather than adding the two MINUTE columns up,
 * because the `*Seconds` half out-votes them inside the engine. With a
 * thirty-second floor live, the old sum returned 1 — and that 1 was the
 * tuner's loaded value, the quick-publish default, the sentence on both
 * sheets, and (through addTargetsToQueue) the real spacing written into
 * scheduled_at. Three screens printed "1 דק׳" over an engine running at
 * thirty seconds, and then one of them made it true.
 */
export function effectiveGroupGapSeconds(limits: LimitsSettings, browser: BrowserSettings): number {
  return accountGapSeconds(limits, browser, true);
}

/**
 * ─── PICK A PUBLISHING MODE — the one write behind מצב פרסום חכם ──────────
 *
 * TWO STORED THINGS, AND THEY ARE NOT THE SAME KIND OF THING.
 *
 * The mode's GAP goes through applyGapFloor(), the writer every screen that
 * changes the gap already used: it re-reads both rows, splits the one number
 * into limits.minGapSeconds and browser.groupMinGapSeconds through
 * splitAccountGap(), and writes both units with the minutes rounded UP, so a
 * worker that has not updated yet is SLOWER than asked rather than faster.
 * Nothing new had to learn about modes — the planner, the projection, both
 * spacing gates and every screen that prints a gap read the pair they always
 * read, and no screen can disagree with the engine about the gap.
 *
 * `limits.pace` stores WHICH mode is lit on the card. Since the rest was
 * removed (08.11.2026 — see PACE_PROFILES in rules.ts) it governs no
 * behaviour of its own, so the gap write below is the whole of what picking a
 * mode does. It is still written onto a FRESH read of the row, never onto a
 * copy a screen loaded at mount: saveSetting() replaces the whole jsonb, and
 * a stale spread is how this product has twice reverted settings somebody had
 * just changed on another screen.
 *
 * ORDER MATTERS. applyGapFloor() re-reads `limits` itself, so it runs FIRST
 * and the pace is written onto the row it leaves behind. Doing it the other
 * way round would have applyGapFloor read the row before the pace landed and
 * write it back without it — the pace silently lost, one call later.
 */
export async function applyPace(id: PaceId): Promise<{ pace: PaceProfile; gap: GapFloor; campaigns: number }> {
  const pace = paceProfile(id);
  if (!pace) throw new Error('מצב פרסום לא מוכר.');
  const gap = await applyGapFloor(pace.gapSeconds);
  const limits = await getLimits();
  await saveSetting('limits', { ...limits, pace: id });

  /*
   * ─── וְהַסְּבָבִים, שֶׁנִּשְׁאֲרוּ עַל עֶשֶׂר דַּקּוֹת ──────────────────────────
   *
   *   "לא אמור ליהנות גם 600 שניות, הפרסום צריך לצאת אחד אחרי השני"
   *
   * עד כאן נכתב קצב החשבון, וזה המספר שהמנוע באמת מציית לו. אבל שני המסכים
   * שמפעילים מצב פרסום כותבים את המרווח לסבב אחד — זה שכרטיסו נלחץ — ולכן
   * סבב שנפתח אחר כך נשאר עם 600 ומנצח את המצב שנבחר, כי plan.ts ו-rules.ts
   * לוקחים max(קצב החשבון, מרווח הסבב). ככה סבב של 90 קבוצות נמתח על
   * ארבעה ימים אחרי שנבחר "מהיר".
   *
   * לכן בחירת מצב מסנכרנת את כל הסבבים של החשבון, לא רק את הכרטיס שנלחץ.
   *
   * ושלוש החלטות שחייבות להישאר כתובות:
   *
   * 1. רשימת מזהים מפורשת, ולא סינון עירום ולא הסתמכות על RLS. המדיניות
   *    היא `tenant_id in (select unnest(social_tenant_ids()))` — מערך, שמתיר
   *    כתיבה לכל עסק שהמשתמש חבר בו, וה-schema עצמו מתאר את המקרה הזה
   *    ("בעל המוצר מסתכל על הלקוח"). חד-עסקיות היום היא תכונה של הנתונים,
   *    לא של המדיניות. הסירוב על יותר מעסק אחד הוא מה שהופך אותה לכתובה
   *    בקוד, באותה צורה כמו moreThanOneBusiness() ב-server/worker.ts.
   *
   * 2. עמודות בלבד. הסנכרון לא מזיז שום פרסום. הפונקציה שמרווחת מחדש את כל
   *    התור של החשבון לא מרווחת באמת אלא מעגנת מחדש — היא מתחילה מ-now()
   *    ופורשת את כל התור משם — ולכן לחיצה אחת הייתה גוררת שורות של סבב אחר
   *    אל היום, כולל שורות שעבר זמנן. כתיבת עמודה
   *    מסירה בלם; היא לא מקדימה אף פרסום. החתימה מחדש נשארת היכן שהיא
   *    היום: הסבב שנלחץ, דרך changeSchedule, עם כל השערים שלו.
   *
   * 3. try/catch וממשיכים. קצב החשבון — המספר שהמנוע מציית לו — כבר נשמר,
   *    ולכן כישלון של הסנכרון אסור שיפיל את בחירת המצב.
   */
  let campaigns = 0;
  try {
    const rows = unwrap<{ id: string; tenant_id: string; schedule_gap_seconds: number | null }[]>(
      await db()
        .from('social_campaigns')
        .select('id, tenant_id, schedule_gap_seconds')
        .neq('status', 'archived'),
    );
    const tenants = new Set(rows.map((r) => r.tenant_id));
    if (tenants.size > 1) throw new Error('יותר מעסק אחד נראה מכאן — מצב הפרסום לא נכתב לסבבים.');
    const ids = rows.filter((r) => r.schedule_gap_seconds !== pace.gapSeconds).map((r) => r.id);
    if (ids.length) {
      unwrap(
        await db()
          .from('social_campaigns')
          .update({
            schedule_gap_seconds: pace.gapSeconds,
            schedule_gap_minutes: gapMinutesFor(pace.gapSeconds),
          })
          .in('id', ids),
      );
      campaigns = ids.length;
    }
  } catch (err) {
    await logClientActivity(
      'warn',
      'campaign_column_missing',
      `מצב הפרסום "${pace.label}" נשמר לחשבון, אבל לא הצלחתי לסנכרן אותו לסבבים עצמם — סבב עם מרווח איטי יותר ימשיך לפרסם בקצב שלו עד שתיגעו בכרטיס שלו. ${friendlyMessage(err)}`,
      { paceId: id, gapSeconds: pace.gapSeconds },
    );
  }

  return { pace, gap, campaigns };
}

export async function liveQueuePlan(opts: { campaignId?: string } = {}): Promise<LiveQueuePlan> {
  let query = db()
    .from('social_queue')
    .select(LIVE_QUEUE_SELECT)
    .in('status', PENDING)
    .order('scheduled_at', { ascending: true })
    .limit(LIVE_QUEUE_LIMIT);
  if (opts.campaignId) query = query.eq('campaign_id', opts.campaignId);

  // One queue read; the two settings rows are the only other traffic, and they
  // are what decides whether the spacing on screen is even legal. All three go
  // out together — `await query` inside the array would have run first and made
  // this three round trips on a phone instead of one.
  const [rowsRes, limits, browser] = await Promise.all([query, getLimits(), getBrowserSettings()]);
  const rows = unwrap<QueueRow[]>(rowsRes);

  const targets: LiveQueueTarget[] = [];
  const byTarget = new Map<string, LiveQueueTarget>();
  for (const row of rows) {
    if (!row.target) continue;
    const seen = byTarget.get(row.target_id);
    if (seen) {
      seen.pending += 1;
      // Rows arrive ascending, so the first one seen is already the soonest.
      continue;
    }
    const entry: LiveQueueTarget = { target: row.target as SocialTarget, pending: 1, nextAt: row.scheduled_at };
    byTarget.set(row.target_id, entry);
    targets.push(entry);
  }

  const postIds = new Set(rows.map((r) => r.post_id));
  const campaignIds = new Set(rows.map((r) => r.campaign_id ?? null));

  return {
    rows,
    gapSeconds: medianGapSeconds(rows.map((r) => r.scheduled_at)),
    effectiveGapSeconds: effectiveGroupGapSeconds(limits, browser),
    targets,
    // Only a queue that is one post's can be added to — see addTargetsToQueue.
    postId: postIds.size === 1 ? [...postIds][0] : null,
    campaignId: opts.campaignId ?? (campaignIds.size === 1 ? ([...campaignIds][0] ?? null) : null),
    truncated: rows.length >= LIVE_QUEUE_LIMIT,
  };
}

/** The owner's own number, guarded. Not a Facebook limit and not a promise about one. */
/**
 * LONG ENOUGH THAT THE WORKER CANNOT CLAIM A ROW BEFORE THE WRITE THAT MOVED
 * IT HAS LANDED, AND NO LONGER.
 *
 * It was a hard minute in three places — one slot when a minute was the
 * fastest this product went, TWO slots at thirty seconds, paid at the head of
 * every re-timed round. Sized off the batch rather than off one round trip,
 * because writeNewInstants is a strictly sequential per-row UPDATE loop over
 * up to LIVE_QUEUE_LIMIT rows and a real 217-row respace is cited in this
 * file's own comments: ten seconds can be shorter than that pass. The worker
 * polls every five seconds, so two polls is the floor.
 */
export const writeSettleMs = (rows: number): number => Math.min(60_000, Math.max(10_000, rows * 40));
export const WRITE_SETTLE_MS = 10_000;

export const MIN_GAP_MINUTES = 1;
export const MAX_GAP_MINUTES = 720;

/**
 * Postgres 23505 — the unique index (schedule_id, target_id, scheduled_at).
 * Recognised by code rather than by message text, because the message is
 * English, it names the constraint, and it is never shown to anyone.
 */
function isDuplicateSlot(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === '23505';
}

export interface GapSplit {
  /** What was asked for — the number the owner typed. */
  gapMinutes: number;
  /** What was written to limits.minGapMinutes. */
  minGapMinutes: number;
  /** What was written to (or left in) browser.groupMinGapMinutes. */
  groupMinGapMinutes: number;
  /** True when the owner's group surcharge had to move; the screen must SAY so. */
  surchargeChanged: boolean;
}

/**
 * Makes rules.ts demand exactly `gapMinutes` between two GROUP publications,
 * and returns what it wrote.
 *
 * This is the half of respaceQueue() that actually makes a spacing real, lifted
 * out so that anything which CREATES a queue (quick publish) can reuse it
 * instead of copying it. Re-stamping rows is a different job and stays below.
 *
 * WHY IT IS NEEDED AT ALL: src/lib/social/rules.ts defers a group publication
 * whenever now - lastPublishedAt < (limits.minGapMinutes +
 * browser.groupMinGapMinutes) * 60_000, and re-times the deferred row off the
 * LAST PUBLICATION rather than off its own scheduled_at. So scheduling rows 12
 * minutes apart while the engine still wants 65 does nothing at all: every row
 * is pushed back again on every claim, each claim burns one of the 40 attempts
 * the engine allows, and then the row is skipped. That is exactly how a campaign
 * on this deployment ended 112 skipped, 0 published.
 *
 * THE SPLIT, and why this one: groupMinGapMinutes is the owner's "groups need
 * more air than pages" surcharge; it is a deliberate setting and not ours to
 * reinterpret. So it stays put and the difference comes out of the global gap:
 *     limits.minGapMinutes = gapMinutes - browser.groupMinGapMinutes
 * If that would be negative — a gap smaller than the surcharge alone — the
 * global gap goes to 0 and the surcharge itself becomes the whole number. That
 * is the only way to honour the request, and `surchargeChanged` comes back true
 * so the caller can say it in words. Silently rewriting a setting the owner
 * chose is exactly the kind of thing they would never find out about.
 *
 * Both objects are written WHOLE. getSetting() spreads the defaults UNDER the
 * stored value, but saveSetting() replaces the entire jsonb — writing
 * { minGapMinutes } alone would wipe maxPerDay, maxPerTargetPerDay and dedupeDays.
 *
 * Global by nature: rules.ts has one spacing setting for the whole account, not
 * one per campaign. There is no scoped version of this and pretending otherwise
 * would be worse than saying so.
 */
/**
 * THE ACCOUNT-WIDE FLOOR FOLLOWS THE CAMPAIGN, when the campaign asks for less.
 *
 * "תשנה גם את המרווח המינימלי הגלובלי ברגע שמשנים את הזמנים בקמפיין."
 *
 * Two gates pace this product and the LATER instant wins, so a campaign set
 * to thirty seconds under an account floor of 45 + 20 minutes publishes every
 * sixty-five minutes and nothing on any screen says why. The owner changed
 * one number and the product quietly ignored it.
 *
 * SO IT LOWERS, AND ONLY LOWERS. Raising the floor from here would let one
 * campaign slow every other campaign in the account — a side effect nobody
 * asked for, arrived at by editing something else. If the floor is already at
 * or below what the campaign wants, this does nothing and says so.
 *
 * WHAT IT COSTS, because this is not free: the floor is ACCOUNT-WIDE. Lowering
 * it for one campaign lowers it for all of them. That is what was asked for,
 * it is the only way the campaign's own gap can be honoured, and the caller
 * tells the owner in words — see CampaignSchedulePanel.
 *
 * The split follows applyGapSettings: the group surcharge is kept where it
 * fits and absorbed into the whole number where it does not, so the two
 * halves still add up to exactly what was asked for.
 */
export async function matchAccountGapTo(
  gapSeconds: number,
): Promise<{ changed: boolean; wasSeconds: number; nowSeconds: number }> {
  const want = Math.max(0, Math.round(gapSeconds));
  const [limits, browser] = await Promise.all([getLimits(), getBrowserSettings()]);
  const wasSeconds = accountGapSeconds(limits, browser, true);
  if (wasSeconds <= want) return { changed: false, wasSeconds, nowSeconds: wasSeconds };

  /* Through splitAccountGap, which is the one place that arithmetic lives —
     see the long note on it. The surcharge keeps its share while it fits
     inside the new total and is absorbed by it when it does not, and the two
     halves always add up to exactly what was asked for. */
  const { baseSeconds: base, surchargeSeconds: surcharge } = splitAccountGap(
    want,
    Number.isFinite(browser.groupMinGapSeconds) ? (browser.groupMinGapSeconds as number) : Math.max(0, browser.groupMinGapMinutes) * 60,
  );

  /* Written WHOLE: saveSetting replaces the entire jsonb, so a partial object
     would wipe maxPerDay and the rest. And the minutes are written beside the
     seconds, rounded UP, so a worker that has not been updated is SLOWER than
     asked rather than faster. */
  await saveSetting('limits', { ...limits, minGapSeconds: base, minGapMinutes: Math.ceil(base / 60) });
  await saveSetting('browser', {
    ...browser,
    groupMinGapSeconds: surcharge,
    groupMinGapMinutes: Math.ceil(surcharge / 60),
  });
  await logClientActivity('info', 'limits_changed', `המרווח הכללי בין פרסומים ירד מ-${accountGapLabel(wasSeconds)} ל-${accountGapLabel(want)} כדי שההפרש שנבחר בקמפיין יוכל לצאת לפועל`, {
    wasSeconds,
    nowSeconds: want,
  });
  return { changed: true, wasSeconds, nowSeconds: want };
}

export async function applyGapSettings(gapMinutes: number): Promise<GapSplit> {
  if (!Number.isInteger(gapMinutes) || gapMinutes < MIN_GAP_MINUTES || gapMinutes > MAX_GAP_MINUTES) {
    throw new Error(`המרווח צריך להיות מספר שלם של דקות, בין ${MIN_GAP_MINUTES} ל-${MAX_GAP_MINUTES}.`);
  }

  const [limits, browser] = await Promise.all([getLimits(), getBrowserSettings()]);
  const surcharge = Math.max(0, Math.round(browser.groupMinGapMinutes));
  const globalGap = gapMinutes >= surcharge ? gapMinutes - surcharge : 0;
  const newSurcharge = gapMinutes >= surcharge ? surcharge : gapMinutes;
  const surchargeChanged = newSurcharge !== browser.groupMinGapMinutes;

  /*
   * ─── AND THE SECONDS ARE REWRITTEN, NOT LEFT BEHIND ─────────────────────
   *
   * THIS IS A SILENT NO-OP WAITING TO HAPPEN, and it is the dangerous shape:
   * accountGapSeconds() prefers the `*Seconds` fields over the minutes when
   * they are present, so once matchAccountGapTo has written a thirty-second
   * floor, a write of the MINUTES ALONE changes nothing the engine reads. The
   * tuner would move its slider, say "המרווח עודכן", move every row in the
   * queue — and the gate would still be thirty seconds. Nothing on any screen
   * would disagree with anything else; it would simply not be true.
   *
   * So whichever control writes this pair writes BOTH units of it. Derived
   * from the minutes the owner chose here, because minutes are what this
   * control offers — the seconds are the same number said precisely, never a
   * second opinion about it.
   */
  const seconds = splitAccountGap(gapMinutes * 60, newSurcharge * 60);

  // Settings first, always. The worker re-reads 'limits' and 'browser' on every
  // tick (worker/social-worker.ts), so from this moment the new spacing is the
  // one being enforced — and a row created (or moved) a second later is measured
  // against the number the owner just chose, not the old one.
  await saveSetting('limits', { ...limits, minGapMinutes: globalGap, minGapSeconds: seconds.baseSeconds });
  /*
   * WRITTEN WHETHER OR NOT THE MINUTES CHANGED, unlike the line above it.
   * `surchargeChanged` compares MINUTES, so a surcharge going from 30 seconds
   * back up to a whole minute reads as "1 → 1, unchanged" and the stale 30
   * would survive to out-vote it. The guard stays for the activity the caller
   * reports; the write no longer depends on it.
   */
  await saveSetting('browser', { ...browser, groupMinGapMinutes: newSurcharge, groupMinGapSeconds: seconds.surchargeSeconds });

  return { gapMinutes, minGapMinutes: globalGap, groupMinGapMinutes: newSurcharge, surchargeChanged };
}

/** What applyGapFloor() wrote, in both units, so a caller can say it in words. */
export interface GapFloor {
  /** What was asked for, in seconds. */
  gapSeconds: number;
  minGapSeconds: number;
  groupMinGapSeconds: number;
  /** Mirrors, rounded UP, for a reader that predates the seconds pair. */
  minGapMinutes: number;
  groupMinGapMinutes: number;
  /** True when the owner's group surcharge had to move; the screen must SAY so. */
  surchargeChanged: boolean;
}

/**
 * THE ACCOUNT FLOOR, IN SECONDS, FROM ANY SCREEN — the symmetric writer.
 *
 * applyGapSettings() above is whole minutes and throws below one, so the queue
 * tuner and quick publish — its only two callers — could not express thirty
 * seconds at all. And "could not" is the kinder half: because
 * accountGapSeconds() PREFERS the `*Seconds` pair, every call rewrote BOTH
 * units, so one quick publish on any post silently raised an account-wide
 * thirty-second floor back to sixty for every campaign. matchAccountGapTo()
 * only ever LOWERS and is reachable only from the two campaign panels, so
 * nothing undid it: the owner set thirty seconds on the campaign, used the
 * queue tuner once, and the engine went back to a minute without a word.
 *
 * Both units are written, WHOLE (saveSetting replaces the entire jsonb, so a
 * partial object would wipe maxPerDay), with the minutes rounded UP — a worker
 * that has not been updated is then SLOWER than asked, never faster.
 */
export async function applyGapFloor(gapSeconds: number, opts: { lowerOnly?: boolean } = {}): Promise<GapFloor> {
  const want = Math.round(gapSeconds);
  if (!Number.isFinite(want) || want < MIN_GAP_SECONDS || want > MAX_GAP_MINUTES * 60) {
    throw new Error(`המרווח צריך להיות בין ${MIN_GAP_SECONDS} שניות ל-${MAX_GAP_MINUTES} דקות.`);
  }
  const [limits, browser] = await Promise.all([getLimits(), getBrowserSettings()]);
  const curSurcharge = Number.isFinite(browser.groupMinGapSeconds)
    ? (browser.groupMinGapSeconds as number)
    : Math.max(0, browser.groupMinGapMinutes) * 60;

  /*
   * ─── LOWER ONLY, WHEN THE CALLER SPEAKS FOR ONE CAMPAIGN ─────────────────
   *
   * "קמפיינים מתבלבלים עם תורים של קמפיינים אחרים."
   *
   * The floor is ACCOUNT-WIDE and this function wrote it in both directions,
   * unconditionally. So widening ONE campaign in the queue tuner — 30 seconds
   * to 10 minutes — set the floor for the whole account to 10 minutes, and a
   * different campaign still set to 30 seconds started publishing once every
   * ten, while its own panel and its own stored instants all still said 30.
   *
   * matchAccountGapTo() three lines up the same handler already refuses to
   * raise, and says exactly why: "raising the floor from here would let one
   * campaign slow every other campaign in the account — a side effect nobody
   * asked for". This had the authority to undo that refusal and used it.
   *
   * AND THE HALF THAT REFUSING ALONE DOES NOT FIX, which is why respaceQueue
   * reports it in words now: when the floor is ABOVE what the campaign asked
   * for, the campaign does not get what it asked for. Two gates pace this
   * product and the later instant wins, so a campaign on 30 seconds under a
   * 65-minute floor publishes every 65 minutes. The old behaviour hid that by
   * quietly dragging the floor to match; refusing to raise it hides it the
   * other way unless somebody says so out loud.
   */
  if (opts.lowerOnly) {
    const wasSeconds = accountGapSeconds(limits, browser, true);
    if (wasSeconds <= want) {
      return {
        gapSeconds: want,
        minGapSeconds: Number.isFinite(limits.minGapSeconds) ? (limits.minGapSeconds as number) : Math.max(0, limits.minGapMinutes) * 60,
        groupMinGapSeconds: curSurcharge,
        minGapMinutes: limits.minGapMinutes,
        groupMinGapMinutes: browser.groupMinGapMinutes,
        surchargeChanged: false,
      };
    }
  }

  const { baseSeconds, surchargeSeconds } = splitAccountGap(want, curSurcharge);
  await saveSetting('limits', { ...limits, minGapMinutes: Math.ceil(baseSeconds / 60), minGapSeconds: baseSeconds });
  await saveSetting('browser', { ...browser, groupMinGapMinutes: Math.ceil(surchargeSeconds / 60), groupMinGapSeconds: surchargeSeconds });
  return {
    gapSeconds: want,
    minGapSeconds: baseSeconds,
    groupMinGapSeconds: surchargeSeconds,
    minGapMinutes: Math.ceil(baseSeconds / 60),
    groupMinGapMinutes: Math.ceil(surchargeSeconds / 60),
    surchargeChanged: surchargeSeconds !== curSurcharge,
  };
}

/**
 * The publishing window of each of these campaigns, by id.
 *
 * ONE READ FOR THE WHOLE RESPACE, rather than one per row: a 250-row queue over
 * three campaigns is three entries, and asking per row would be 250 requests
 * from a phone on a metered Israeli plan to learn three facts.
 *
 * A failed read, a missing campaign or a database that has not run
 * social-latest.sql all resolve the same way — no entry, which windowedCascade()
 * treats as "no window". A respace must not stop working because a column is
 * absent; it must simply respace the way it did before windows existed.
 */
async function campaignWindows(ids: string[]): Promise<Record<string, CampaignSchedule>> {
  if (!ids.length) return {};
  const res = await db()
    .from('social_campaigns')
    .select('id, schedule_enabled, schedule_days, schedule_start, schedule_gap_minutes, schedule_gap_seconds')
    .in('id', ids);
  if (res.error) return {};
  const out: Record<string, CampaignSchedule> = {};
  for (const row of (res.data ?? []) as ({ id: string } & Parameters<typeof readSchedule>[0])[]) {
    out[row.id] = readSchedule(row);
  }
  return out;
}

/**
 * EVERYTHING A SCREEN NEEDS TO SAY WHEN A ROW WILL GO OUT — in one call.
 *
 * projectQueue() composes the four publish gates, and it needs two things a
 * list of rows does not carry: each campaign's window, gap and own last
 * publication, and the account-wide floor. Every screen that draws waiting
 * rows was assembling that by hand, or — the history list, a group's page,
 * the post editor's board — not at all, which is why they printed the stored
 * column while the dashboard beside them printed the real instant.
 *
 * FOUR SMALL READS. Three are settings rows the owner changes by opening a
 * panel; the fourth is one head row. Every one of them fails soft, because a
 * screen that cannot reach the settings should draw the stored instants it
 * always drew rather than nothing at all.
 *
 * `campaignIds` narrows the campaign read when the caller knows its scope.
 * Absent, every campaign is fetched — a few dozen rows, and the alternative
 * on a list spanning campaigns is no projection at all.
 */
export async function queueGates(
  campaignIds?: string[],
): Promise<{ gates: Record<string, CampaignGate>; spacing: AccountSpacing | undefined }> {
  const [campaigns, limits, browser, lastPublished] = await Promise.all([
    (campaignIds && campaignIds.length === 0 ? Promise.resolve([] as Campaign[]) : listCampaigns()).catch(() => [] as Campaign[]),
    getLimits().catch(() => null),
    getBrowserSettings().catch(() => null),
    lastPublishedAt().catch(() => null),
  ]);
  const wanted = campaignIds ? new Set(campaignIds) : null;
  const gates: Record<string, CampaignGate> = {};
  for (const c of campaigns) {
    if (wanted && !wanted.has(c.id)) continue;
    /* `lastPublishedAt: null` — the campaign's OWN last publication is not in
       this read, and guessing it from the account's would make a round wait
       out an interval that belongs to somebody else. Absent, the campaign gap
       simply does not apply to the first row, which is the honest reading for
       a screen that has not been told. */
    gates[c.id] = { schedule: readSchedule(c), lastPublishedAt: null };
  }
  return { gates, spacing: limits ? spacingFrom(limits, browser, lastPublished) : undefined };
}

/**
 * HAS THIS CAMPAIGN PUBLISHED ANYTHING TODAY — asked the other way round,
 * because the answer roundAnchor() needs is "may the round still come back to
 * this day".
 *
 * "אני מפעיל את הקמפיין גם ביום שבת בשעה 18:45" · "תתקן את זה שלא
 *  יחזור." — 07.11.2026.
 *
 * SPENT MEANS A PUBLICATION REALLY LEFT, so the window is 'published' and the
 * in-flight statuses, on the calendar day `at` falls in, in the zone. Three
 * things are deliberately NOT spent:
 *
 *   • a SKIPPED row — his Saturday carried seven of them, all reading
 *     "הסבב נעצר" and all marked two days before the day itself. A day
 *     whose only publications were cancelled is a day on which nothing
 *     published, and refusing to use it would be the bug wearing a new coat;
 *   • a FAILED row — nothing reached the group, and the owner re-timing his
 *     round is entitled to today;
 *   • a row still WAITING today — that is the round this function is being
 *     asked about, and counting it would make every pull-back impossible.
 *
 * THE SAME ROW SET THE RE-STAMP ITSELF MOVES, by the same two-part match:
 * rules.ts resolves a row's campaign as `item.campaign_id ?? post.campaign_id`,
 * so a row stamped before its post joined this campaign carries a null id and
 * still belongs to this round. Counting only the id column would read a day
 * as free that this campaign had in fact already published on.
 *
 * FAIL CLOSED: an error, or any doubt, returns false — "today is not free" —
 * which leaves the re-stamp behaving exactly as it did before the pull-back
 * existed. The opposite default would turn one dropped read into the same
 * post going out to the same groups twice in a day.
 */
async function dayIsUnspent(campaignId: string, postIds: string[], at: Date): Promise<boolean> {
  const dayStart = startOfZonedDay(at, TIMEZONE).toISOString();
  const dayEnd = zonedToUtc(addDaysISO(zonedDateISO(at, TIMEZONE), 1), '00:00', TIMEZONE).toISOString();
  try {
    /*
     * scheduled_at, AND NOT published_at — AND THIS WAS WRITTEN THE OTHER WAY
     * ROUND FIRST, SO HERE IS THE ROW THAT SETTLED IT.
     *
     * The question is not "did anything publish between midnight and
     * midnight". It is "has THIS DAY'S ROUND already gone out", and a row's
     * scheduled_at is which day's round it belongs to. The rest of this file
     * counts "today" with published_at (rules.ts's quotas, the account
     * ceiling, the history reads) and that is right for those: they are
     * rate limits, and a rate limit cares when a thing happened. This is not
     * a rate limit.
     *
     * On his own database, 07.11.2026, one row of this very campaign:
     *
     *     scheduled_at  06.11 22:02:36   published_at  07.11 00:00:10
     *
     * Friday's round, delivered ten seconds past midnight. Counted by
     * published_at it makes Saturday "spent" and refuses to bring the round
     * back to the Saturday he was asking about — the bug, reintroduced by the
     * fix. Counted by scheduled_at it is what it is: Friday's.
     *
     * SAFE TO READ, because a published row's scheduled_at never moves again:
     * writeNewInstants() filters on PENDING, so only 'scheduled' and 'paused'
     * rows are ever re-stamped. The instant on a finished row is the instant
     * its round was planned for.
     *
     * AND IT CARRIES ITS OWN FILTER FOR THE OPPOSITE CASE: a row stamped for
     * TODAY that has not gone yet is 'scheduled', not 'published', so it does
     * not spend the day it is waiting on — which is the round this function
     * is being asked about, and counting it would make every pull-back
     * impossible.
     *
     * IN FLIGHT COUNTS TOO, under the same day filter: a publication the
     * worker is holding has written no published_at yet, and today's round
     * having STARTED is as much a reason not to pull another one onto today
     * as today's round having finished. A row in flight from yesterday's
     * round is yesterday's, by the same reading as above.
     *
     * THREE THINGS ARE DELIBERATELY NOT SPENT:
     *   • a SKIPPED row — his Saturday carried seven, all reading
     *     "הסבב נעצר" and all marked two days before the day itself. A
     *     day whose only publications were cancelled is a day on which
     *     nothing published, and refusing to use it would be this bug
     *     wearing a new coat;
     *   • a FAILED row — nothing reached the group;
     *   • a row still waiting, as above.
     *
     * THE SAME TWO-PART MATCH THE RE-STAMP USES: rules.ts resolves a row's
     * campaign as `item.campaign_id ?? post.campaign_id`, so a row stamped
     * before its post joined this campaign carries a null id and still
     * belongs to this round. The id column alone would read a day as free
     * that this campaign had in fact already published on.
     *
     * FAIL CLOSED: an error, or a count that cannot be read, returns false —
     * "today is not free" — which leaves the re-stamp behaving exactly as it
     * did before the pull-back existed. The opposite default would turn one
     * dropped read into the same post going out to the same groups twice in
     * one day.
     */
    let q = db()
      .from('social_queue')
      .select('id', { count: 'exact', head: true })
      .in('status', ['published', ...IN_FLIGHT_STATUSES])
      .gte('scheduled_at', dayStart)
      .lt('scheduled_at', dayEnd);
    q = postIds.length ? q.or(`campaign_id.eq.${campaignId},post_id.in.(${postIds.join(',')})`) : q.eq('campaign_id', campaignId);
    const { count, error } = await q;
    if (error) return false;
    return (count ?? 1) === 0;
  } catch {
    return false;
  }
}

/**
 * ───────── THE HOURS CHANGED, SO THE QUEUE MOVES WITH THEM ─────────
 *
 * "שיניתי את תחילת הפרסום ל-10:00, אבל התור ממשיך להציג שעות ישנות."
 *
 * THE FAULT. changeSchedule() did three things and none of them was this: it
 * wrote the campaign's five columns, re-armed the daily repeat's weekly row,
 * and lowered the account floor. The rows ALREADY IN THE QUEUE were never
 * touched. So after moving the window from 08:00 to 10:00 the owner still had
 * 12.10 08:00, 08:01, 08:02 … sitting in his queue, and every screen that
 * reads that column — the history list, the group cards, the activity sheet —
 * showed him the hours he had just replaced.
 *
 * THE ENGINE WAS NEVER CONFUSED. rules.ts re-reads social_campaigns on every
 * single claim, so from the moment the save landed it was already holding
 * those rows until 10:00; it just rewrote `scheduled_at` one row at a time, as
 * each one was claimed and deferred. The queue would have corrected itself
 * eventually and silently, over hours, which is indistinguishable from broken.
 *
 * WHAT THIS DOES. Every waiting row of this campaign is moved to the first
 * instant the NEW schedule permits, in its existing order, cascading by the
 * campaign's own gap — through windowedCascade(), which is the same function
 * respaceQueue() writes with and projectQueue() draws with, so the queue, the
 * screens and the engine cannot disagree about the result.
 *
 * EACH ROW KEEPS ITS DAY. The base is the row's OWN stamp, not a fresh
 * sequence from now: a round planned for tomorrow morning stays tomorrow
 * morning and starts at 10:00 instead of 08:00. Re-sequencing from now would
 * drag tomorrow's round into tonight, which is not what moving an hour means.
 * The one exception is a stamp already in the past, which is floored to a
 * minute from now — the same cushion respaceQueue uses, so the worker cannot
 * claim a row before the write that moved it has landed.
 *
 * WHAT IT WILL NOT TOUCH:
 *   • anything already published, failed or skipped — history is not rewritten;
 *   • a row a worker is holding RIGHT NOW (`publishing` is not in PENDING), so
 *     a publication in flight is never re-timed underneath itself;
 *   • a row waiting on a PERSON (manual_pending, needs_attention,
 *     awaiting_confirmation) — those move when he moves them, and an hour is
 *     not what they are waiting for;
 *   • any other campaign (.eq('campaign_id', …)).
 *
 * It only ever UPDATEs `scheduled_at`. Nothing is inserted, nothing is
 * deleted, no other column changes, and a row already on its new instant is
 * skipped so the count reported is the number that really moved.
 */
export async function rescheduleCampaignQueue(
  campaignId: string,
  schedule: CampaignSchedule,
): Promise<{ moved: number; waiting: number; capped: boolean; movedTo?: string }> {
  /*
   * NOTHING MOVES WHEN THE WINDOW IS SWITCHED OFF.
   *
   * "אין לשנות הגדרות שלא ביקשתי." With the schedule disabled there is no
   * window to move rows into, so the only thing a re-stamp could do is
   * re-space them by the campaign's gap — which is a change to a queue the
   * owner did not ask to re-space, triggered by him turning a switch OFF.
   * The rows are already on instants the engine permits; they stay there.
   */
  if (!schedule.enabled) return { moved: 0, waiting: 0, capped: false };

  /*
   * THE ROWS THIS CAMPAIGN GOVERNS — which is not only the rows that carry its
   * id.
   *
   * rules.ts resolves the campaign as `item.campaign_id ?? post.campaign_id`,
   * so a row stamped before its post was moved into this campaign carries a
   * null id and is STILL gated by this window at claim time. Matching on the
   * column alone would move its siblings and leave it on the old hours — one
   * row publishing by a schedule the owner has replaced, which is the whole
   * complaint in miniature.
   *
   * The post list is small (a campaign has a handful) and the failure is soft:
   * if it cannot be read, the id match alone is used, which is what this
   * function did before.
   */
  const postRes = await db().from('social_posts').select('id').eq('campaign_id', campaignId);
  const postIds = postRes.error ? [] : ((postRes.data ?? []) as { id: string }[]).map((x) => x.id);

  let rowQuery = db()
    .from('social_queue')
    .select('id, scheduled_at')
    .in('status', PENDING)
    .order('scheduled_at', { ascending: true })
    .limit(LIVE_QUEUE_LIMIT);
  rowQuery = postIds.length
    ? rowQuery.or(`campaign_id.eq.${campaignId},post_id.in.(${postIds.join(',')})`)
    : rowQuery.eq('campaign_id', campaignId);
  const pending = unwrap<{ id: string; scheduled_at: string }[]>(await rowQuery);
  if (!pending.length) return { moved: 0, waiting: 0, capped: false };

  /*
   * THE ROUND STARTS AT THE WINDOW'S OPENING, and everything after it is that
   * instant plus the gap.
   *
   * It was each row's OWN stamp rolled forward, and that is only half a fix:
   * nextAllowedAt() moves an instant FORWARD and never back, so 08:00 → 10:00
   * worked and 10:00 → 08:00 did nothing at all. Nor did a gap going from
   * five minutes back down to one — every row was already past its new floor.
   * Anchoring on the window makes the re-stamp symmetric: earlier, later,
   * tighter and wider are one piece of arithmetic. See roundAnchor().
   *
   * A minute from now is the floor, so the worker cannot claim a row before
   * the write that moved it has landed — the same cushion respaceQueue uses.
   */
  const floor = new Date(Date.now() + writeSettleMs(pending.length));
  const head = new Date(Date.parse(pending[0].scheduled_at) || floor.getTime());

  /*
   * ───── AND WHETHER TODAY IS STILL THE ROUND'S TO TAKE ──────────────────
   *
   * "אני מפעיל את הקמפיין גם ביום שבת בשעה 18:45, למה הוא מתכוון לפרסם רק
   *  מחרתיים?" — the one fact roundAnchor() cannot work out for itself, and
   * the only thing standing between pulling a misplaced round back to today
   * and publishing today's round a second time.
   *
   * SPENT MEANS SOMETHING LEFT THE BUILDING: a row of this campaign that
   * PUBLISHED on `floor`'s calendar day, or one in flight on it right now.
   * Skipped and failed rows are not spent — his Saturday held seven rows
   * marked "הסבב נעצר" from two days earlier, and a day whose only
   * publications were cancelled is a day on which nothing was published.
   *
   * FAIL CLOSED. A read that errors leaves `todayIsFree` false, which only
   * ever means "do not pull the round back" — the queue then behaves exactly
   * as it did before this was written. The opposite default would turn a
   * dropped read into a second round in one day.
   */
  const todayIsFree = await dayIsUnspent(campaignId, postIds, floor);

  const anchor = roundAnchor(schedule, head, floor, todayIsFree);
  const gapMs = Math.max(0, Math.round(schedule.gapSeconds)) * 1000;
  const bases = pending.map((_, i) => new Date(anchor.getTime() + i * gapMs));
  const rolled = windowedCascade(bases, schedule.gapSeconds, schedule);

  const work = pending
    .map((row, i) => ({ id: row.id, next: rolled[i].toISOString(), was: row.scheduled_at }))
    .filter((w) => w.next !== w.was);
  if (!work.length) return { moved: 0, waiting: pending.length, capped: pending.length >= LIVE_QUEUE_LIMIT };

  const { moved, failed, firstError } = await writeNewInstants(work);

  const capped = pending.length >= LIVE_QUEUE_LIMIT;
  /*
   * WHERE THE ROUND WENT, IN WORDS — "היום (שבת) בשעה 18:45", not "משעה 18:45".
   *
   * The entry he had to diagnose from read "שעות הפרסום של הסבב השתנו
   * (משעה 11:00) — 231 פרסומים הוזזו לשעות החדשות" — and the round had
   * just left Saturday for Sunday. An hour with no day beside it cannot say
   * the one thing that mattered.
   *
   * THE ANCHOR'S OWN HOUR, NOT schedule.start — and this read `schedule.start`
   * first, which an adversarial review caught as the same class of lie one
   * field along. The two differ precisely in the case the pull-back exists
   * for: a day whose opening has already gone by starts the round NOW, so a
   * round re-timed at 19:00 under an 18:45 window would have announced
   * "בשעה 18:45" over rows stamped 19:00. zonedHM() reads the instant that
   * was actually written.
   *
   * AND THE DAY IS NAMED AGAINST THE READER'S CLOCK, not against `floor`.
   * `floor` is a settle's worth in the future, so between 23:59:00 and
   * midnight it belongs to tomorrow — and "היום" would then mean the day
   * after the one on his screen.
   */
  const roundMovedTo = `${dayRelativeHe(anchor, new Date(), TIMEZONE)} בשעה ${zonedHM(anchor, TIMEZONE)}`;
  await logClientActivity(
    failed ? 'warn' : 'info',
    'queue_rescheduled',
    `שעות הפרסום של הסבב השתנו — ${counted(moved, 'פרסום אחד הוזז', 'פרסומים הוזזו', 'שני פרסומים הוזזו')} ל${roundMovedTo}${
      capped ? ` (רק ${LIVE_QUEUE_LIMIT} הפרסומים הקרובים בתור)` : ''
    }`,
    {
      campaignId,
      start: schedule.start,
      gapSeconds: schedule.gapSeconds,
      days: schedule.days,
      moved,
      failed,
      /* THE DAY, IN THE LOG, BECAUSE ITS ABSENCE IS HALF THE BUG. His 06:14
         entry read "שעות הפרסום של הסבב השתנו (משעה 11:00) — 231 פרסומים הוזזו"
         and said nothing about the round having left Saturday altogether, so
         the only way to find out was to notice an empty day four hours later. */
      from: head.toISOString(),
      to: anchor.toISOString(),
      dayChanged: zonedDateISO(anchor, TIMEZONE) !== zonedDateISO(head, TIMEZONE),
      todayIsFree,
    },
  );

  /* Half-applied is a real outcome and the owner is told the real numbers,
     through the same classifier every other failure here goes through. */
  if (failed) {
    throw new Error(`${moved} פרסומים הוזזו ל${roundMovedTo}, אבל ${failed} לא זזו: ${friendlyMessage(firstError)}`);
  }
  return { moved, waiting: pending.length, capped, movedTo: roundMovedTo };
}

/** One row's move: where it is, and where it is going. */
interface Restamp {
  id: string;
  next: string;
  was: string;
}

/**
 * WRITES A BLOCK OF NEW INSTANTS WITHOUT TRIPPING THE UNIQUE INDEX.
 *
 * social_queue has a UNIQUE index on (schedule_id, target_id, scheduled_at).
 * Two rows of one schedule for one group can therefore collide mid-write if one
 * lands on an instant a row behind it has not vacated yet. Writing in the
 * DIRECTION OF TRAVEL — last-first when the queue is moving later, first-first
 * when it is moving earlier — frees each instant before it is claimed, and is
 * enough for every queue that moves the same way all the way down.
 *
 * A queue can also move BOTH ways at once — a longer gap starting earlier pulls
 * the head back while it pushes the tail out — and then no single direction is
 * collision-free. Rather than reason about which row crosses which, a row that
 * hits the index is set aside and written again once every other row has
 * vacated. One retry pass is all it can ever need: after the first pass nothing
 * of ours is left on an old instant.
 *
 * IN SMALL WAVES, NOT ONE ROW AT A TIME — and this is a fix, not a tidy-up.
 * Supabase has no per-row UPDATE ... FROM, so every row is its own request;
 * awaiting them one after another made the owner's phone pay a full round
 * trip per publication. Forty-two rows over 4G is about fifteen seconds of a
 * spinner with nothing moving on it, and a long queue is minutes — "הוא משנה
 * אבל נתקע". A wave of RESTAMP_LANES keeps the direction of travel between
 * waves, where the collisions are, and spends one round trip for every six
 * rows instead of one for every row.
 *
 * Inside a wave two rows can still swap instants, which the retry pass above
 * already exists to absorb; it is the same answer as before, reached a few
 * milliseconds sooner.
 *
 * AND NO SINGLE WRITE MAY HANG FOR EVER. supabase-js sets no timeout, so one
 * request stalled on a dropped mobile connection used to hold the whole sheet
 * open with no way out but closing the app. A stalled write is counted as a
 * failure like any other and respaceQueue reports the real numbers.
 *
 * ONE COPY, TWO CALLERS. respaceQueue() re-stamps for a new GAP and
 * rescheduleCampaignQueue() for new HOURS; they differ only in the instants
 * they compute, and a second hand-rolled copy of this loop is the kind of
 * difference that shows up as a queue half-moved.
 */
async function writeNewInstants(
  work: Restamp[],
  onProgress?: (done: number, total: number) => void,
): Promise<{ moved: number; failed: number; firstError: unknown }> {
  const movingLater = work.length > 0 && new Date(work[0].next).getTime() >= new Date(work[0].was).getTime();
  const ordered = movingLater ? [...work].reverse() : work;

  let moved = 0;
  let done = 0;
  const step = () => {
    done += 1;
    onProgress?.(done, work.length);
  };
  const writeRow = async (item: Restamp) => {
    /* Named statuses: a stale screen must never move a row that has meanwhile
       started publishing, and `publishing` is deliberately not in PENDING. */
    const query = db()
      .from('social_queue')
      .update({ scheduled_at: item.next })
      .eq('id', item.id)
      .in('status', PENDING)
      .select('id');
    const stall = stallSignal();
    const res = await (stall ? query.abortSignal(stall) : query);
    if (res.error) return res.error;
    moved += (res.data as { id: string }[] | null)?.length ?? 0;
    return null;
  };

  const blocked: Restamp[] = [];
  let failed = 0;
  let firstError: unknown = null;
  for (let at = 0; at < ordered.length; at += RESTAMP_LANES) {
    const wave = ordered.slice(at, at + RESTAMP_LANES);
    const errors = await Promise.all(
      wave.map((item) =>
        writeRow(item)
          /* A thrown abort is this row's failure, not the run's: the rows
             behind it still have somewhere to be. */
          .catch((err: unknown) => err ?? new Error('write failed'))
          .finally(step),
      ),
    );
    errors.forEach((err, n) => {
      if (!err) return;
      if (isDuplicateSlot(err)) {
        blocked.push(wave[n]);
        return;
      }
      failed += 1;
      firstError ??= err;
    });
  }
  /* The retry pass stays one at a time: it is the collision resolver, it is
     never more than a handful of rows, and ordering is the whole point of it. */
  for (const item of blocked) {
    const err = await writeRow(item).catch((e: unknown) => e ?? new Error('write failed'));
    if (!err) continue;
    /* Still taken — by a row outside this block (another campaign's, or one
       already publishing). Counted and reported, never swallowed. */
    failed += 1;
    firstError ??= err;
  }
  return { moved, failed, firstError };
}

/**
 * Re-spaces the waiting queue to one publication every `gapSeconds`, and — the
 * part that actually makes it work — moves the settings so that the engine
 * agrees with the new spacing.
 *
 * WHY THE SETTINGS WRITE IS THE POINT, AND THE ROWS ARE NOT: moving the rows
 * without moving the settings is not a smaller version of this feature — it is a
 * queue that quietly dies, because rules.ts re-times every "too soon" row off the
 * last publication and skips it after 40 attempts. The write, the split and the
 * reason for the split now live in applyGapSettings() above, which quick publish
 * reuses; this function is the half that re-stamps the rows.
 *
 * Returns the number of rows that actually moved.
 */
export async function respaceQueue(
  gapSeconds: number,
  opts: { campaignId?: string; startAt?: string; onProgress?: (done: number, total: number) => void } = {},
): Promise<number> {
  if (!Number.isFinite(gapSeconds) || gapSeconds < MIN_GAP_SECONDS) {
    /* LOUD, because the UNIT changed. A caller still passing minutes would
       respace a 217-row queue to one-second spacing in silence. */
    throw new Error(`respaceQueue takes SECONDS; got ${gapSeconds}.`);
  }
  const startMs = opts.startAt ? new Date(opts.startAt).getTime() : NaN;
  // A cushion from now by default: "now" would hand the worker a row it can
  // claim before the settings write below has landed. See writeSettleMs.
  const start = Number.isFinite(startMs) ? startMs : Date.now() + WRITE_SETTLE_MS;

  /*
   * Validates the number, splits it and writes both settings — see above.
   *
   * THE SETTINGS WRITE NOW FOLLOWS THE SCOPE. It used to be deliberately
   * asymmetric — "campaignId narrows which ROWS are re-stamped, but the
   * settings it writes are global" — and that asymmetry is the whole of
   * "קמפיינים מתבלבלים עם תורים של קמפיינים אחרים" for this control: widening
   * one round set the floor for every round in the account.
   *
   * Scoped to a round it may only LOWER, which is the same rule
   * matchAccountGapTo() follows for the same reason. Unscoped — the account's
   * own queue tuner — it still writes the floor in both directions, because
   * there the floor IS what the owner is editing.
   */
  const floor = await applyGapFloor(gapSeconds, { lowerOnly: Boolean(opts.campaignId) });
  const { minGapMinutes: globalGap, groupMinGapMinutes: newSurcharge, surchargeChanged } = floor;

  let query = db()
    .from('social_queue')
    .select('id, scheduled_at, status, campaign_id')
    .in('status', PENDING)
    .order('scheduled_at', { ascending: true })
    .limit(LIVE_QUEUE_LIMIT);
  if (opts.campaignId) query = query.eq('campaign_id', opts.campaignId);
  const pending = unwrap<{ id: string; scheduled_at: string; status: QueueItem['status']; campaign_id: string | null }[]>(await query);

  /*
   * ───────── AND THE ROWS LAND INSIDE THEIR CAMPAIGN'S OWN WINDOW ─────────
   *
   * "למה יש כל פעם את האיחור הזה" — because of this function, and the two
   * lines it used to be.
   *
   * It laid the queue out as `start + i × gap`, a flat arithmetic sequence
   * that had never heard of the days and hours set on the campaign. Re-spaced
   * at 06:24 — which is what the owner did, at one minute — it stamped 217
   * rows from 06:25 onwards on a campaign that publishes from 08:00. Every one
   * of them was then at an instant its own campaign forbids: rules.ts deferred
   * them correctly and dropped nothing, but the COLUMN said 06:25, and every
   * screen, countdown and "הבא בתור" in this product reads that column. The
   * dashboard duly reported 217 publications "באיחור · לפני שעתיים" that were
   * not late at all — they were waiting for a window that had not opened.
   *
   * So the sequence above is still the spacing the owner chose, and it is now
   * the BASE rather than the answer: each row is moved forward to the first
   * instant its campaign actually permits. windowedCascade() does the roll, in
   * the same module the cards and the queue list read, and it cascades — a
   * block of rolled rows lands at 08:00, 08:01, 08:02 … instead of all on the
   * opening minute, which the unique (schedule, target, scheduled_at) index
   * would reject.
   *
   * PER CAMPAIGN, because a window is a campaign's setting: the global
   * sequence keeps the cross-campaign order and spacing it always had, and
   * each campaign's own rows are rolled against its own days and hours.
   *
   * AND IT IS THE IDENTITY FOR A CAMPAIGN WITH THE PANEL SWITCHED OFF, which
   * is every campaign that has never used it — readSchedule() reads
   * `enabled: false` and windowedCascade() hands the base straight back. An
   * owner who has not set a window sees exactly the queue this function has
   * always produced.
   */
  const bases = pending.map((_, i) => new Date(start + i * gapSeconds * 1000));
  const windows = await campaignWindows([...new Set(pending.map((r) => r.campaign_id).filter((id): id is string => Boolean(id)))]);
  const rolled = new Array<Date>(pending.length);
  const byCampaign = new Map<string, number[]>();
  pending.forEach((row, i) => {
    const key = row.campaign_id ?? '';
    const list = byCampaign.get(key);
    if (list) list.push(i);
    else byCampaign.set(key, [i]);
  });
  for (const [key, indexes] of byCampaign) {
    const own = key ? windows[key] ?? null : null;
    /*
     * EACH CAMPAIGN'S OWN GAP, max()-ed with the global one — the same
     * composition planQueue uses (`stampGapSeconds = Math.max(spacing,
     * schedule.enabled ? schedule.gapSeconds : 0)`).
     *
     * This passed the GLOBAL gap as the cascade's spacing while passing the
     * campaign's WINDOW as its gate: half of each campaign's schedule
     * applied, half ignored. So a re-space run from the dashboard (where the
     * sheet opens unscoped whenever the head row has no campaign) re-stamped
     * a ten-minute campaign's sixty rows thirty seconds apart, inside the
     * right hours. rules.ts then deferred every one of them back out, and the
     * queue showed times that would never be kept.
     *
     * The BASES stay on the global ladder on purpose: that ladder is the
     * account-wide spacing ACROSS campaigns, and windowedCascade only ever
     * pushes an instant later, so the campaign's own gap is applied on top of
     * it rather than instead of it.
     */
    const ownGapSeconds = Math.max(gapSeconds, own?.enabled ? own.gapSeconds : 0);
    const out = windowedCascade(
      indexes.map((i) => bases[i]),
      ownGapSeconds,
      own,
    );
    indexes.forEach((i, n) => {
      rolled[i] = out[n];
    });
  }

  const work = pending
    .map((row, i) => ({ id: row.id, next: rolled[i].toISOString(), was: row.scheduled_at }))
    // A row already sitting on its new instant needs no write, and skipping it
    // keeps the count we report equal to the number of rows that really moved.
    .filter((w) => w.next !== w.was);

  const { moved, failed, firstError } = await writeNewInstants(work, opts.onProgress);

  const cappedNote = pending.length >= LIVE_QUEUE_LIMIT ? ` (רק ${LIVE_QUEUE_LIMIT} הפרסומים הקרובים בתור תוזמנו מחדש)` : '';
  /*
   * AND IF THE WINDOW MOVED ANY OF THEM, THE LINE SAYS SO.
   *
   * Without this the history reads "המרווח נקבע ל-1 דק׳" over a queue whose
   * rows are an hour and a half later than the arithmetic implies, and the
   * owner has no way to know the window did it. A number he can check against
   * the panel is the difference between a setting and a surprise.
   */
  const rolledCount = pending.reduce((n, _row, i) => (rolled[i].getTime() > bases[i].getTime() ? n + 1 : n), 0);
  const windowNote = rolledCount
    ? ` (${counted(rolledCount, 'פרסום אחד הוזז', 'פרסומים הוזזו', 'שני פרסומים הוזזו')} לשעות הפרסום של הסבב)`
    : '';
  const surchargeNote = surchargeChanged
    ? ` (המרווח הנוסף לקבוצות עודכן ל-${newSurcharge} דק׳ והמרווח הכללי ל-${globalGap} דק׳)`
    : '';
  /*
   * AND WHEN THE ACCOUNT FLOOR IS HIGHER THAN WHAT THIS ROUND ASKED FOR, SAY
   * SO. The rows are stamped at the gap the owner chose, but the engine
   * releases them no faster than the floor — two gates, later instant wins. It
   * is the one case where the number on the panel and the pace on Facebook
   * honestly differ, and it was invisible from every screen.
   */
  const floorSeconds = floor.minGapSeconds + floor.groupMinGapSeconds;
  const floorNote =
    floorSeconds > gapSeconds
      ? ` — שימו לב: המרווח הכללי של החשבון הוא ${accountGapLabel(floorSeconds)}, ולכן הסבב הזה ייצא בקצב הזה ולא ב-${gapChoiceLabel(gapSeconds)}. כדי להאיץ אותו יש להוריד את המרווח הכללי בהגדרות.`
      : '';
  await logClientActivity(
    failed ? 'warn' : 'info',
    'queue_respaced',
    `המרווח בין פרסומים נקבע ל-${gapChoiceLabel(gapSeconds)} — ${moved} פרסומים תוזמנו מחדש${cappedNote}${windowNote}${surchargeNote}${floorNote}`,
    {
      gapSeconds,
      minGapMinutes: globalGap,
      groupMinGapMinutes: newSurcharge,
      accountFloorSeconds: floorSeconds,
      scopedToCampaign: Boolean(opts.campaignId),
      moved,
      failed,
      rolledIntoWindow: rolledCount,
      campaignId: opts.campaignId ?? null,
    },
  );

  // Half-applied is a real outcome and the owner is told the real numbers,
  // through the same classifier every other failure here goes through.
  if (failed) {
    throw new Error(`${moved} פרסומים תוזמנו מחדש, אבל ${failed} לא זזו: ${friendlyMessage(firstError)}`);
  }
  return moved;
}

/**
 * Takes one group out of the waiting queue. Cancels exactly the way the rest of
 * this file cancels a row — status 'skipped' with a reason the owner can read in
 * the history — and names the statuses it is allowed to touch, so a publication
 * that already happened, or one that is running right now, is never rewritten.
 *
 * AND stops it being planned again, which is the half that makes the button
 * real. Cancelling the rows alone is undone within a minute: src/lib/social/plan.ts
 * runs every 60 seconds, occupiedSlots() deliberately ignores 'skipped' rows so
 * that a skipped publication may be re-planned, and the group is still listed in
 * schedule.target_ids — so a weekly or interval campaign puts every row straight
 * back, at the same instants, and the owner watches a group they removed reappear.
 * So the target is taken off the schedules that queued those rows too. A schedule
 * left with no targets at all can never produce anything again, so it is retired
 * rather than left ticking.
 *
 * Scope: only the schedules that actually put the cancelled rows there. A schedule
 * that has never been materialised holds no rows to cancel, so there is nothing
 * here to undo — it is still the scheduler screen's job to edit it.
 *
 * Returns how many rows were cancelled.
 */
export async function removeTargetFromQueue(targetId: string, opts: { campaignId?: string } = {}): Promise<number> {
  const { data: target } = await db().from('social_targets').select('name').eq('id', targetId).maybeSingle();
  const name = (target as { name?: string } | null)?.name ?? '';

  let query = db()
    .from('social_queue')
    .update({ status: 'skipped', step: '', skip_reason: name ? `הקבוצה "${name}" הוסרה מהתור` : 'הקבוצה הוסרה מהתור' })
    .neq('step', MAYBE_LIVE_STEP)
    .eq('target_id', targetId)
    .in('status', CANCELLABLE);
  if (opts.campaignId) query = query.eq('campaign_id', opts.campaignId);
  const rows = unwrap<{ id: string; schedule_id: string | null }[]>(await query.select('id, schedule_id'));

  const unplanned = await unplanTarget(targetId, [...new Set(rows.map((r) => r.schedule_id).filter((id): id is string => Boolean(id)))]);

  await logClientActivity(
    'info',
    'queue_target_removed',
    `${name ? `הקבוצה "${name}"` : 'קבוצה'} הוסרה מהתור — ${rows.length} פרסומים בוטלו${unplanned ? `, והקבוצה הוסרה מ-${unplanned} תזמונים פעילים` : ''}`,
    { targetId, cancelled: rows.length, unplannedSchedules: unplanned, campaignId: opts.campaignId ?? null },
  );
  return rows.length;
}

/**
 * Takes a target off the given schedules so the planner stops re-creating rows
 * for it. Returns how many ACTIVE schedules were actually changed — an inactive
 * one ('now', 'once' and 'drip' retire themselves the moment they are planned)
 * can no longer produce anything, so it is left exactly as it is, as the record
 * of what was sent.
 */
async function unplanTarget(targetId: string, scheduleIds: string[]): Promise<number> {
  if (!scheduleIds.length) return 0;
  const schedules = unwrap<Pick<Schedule, 'id' | 'target_ids'>[]>(
    await db().from('social_schedules').select('id, target_ids').in('id', scheduleIds).eq('active', true),
  );
  let changed = 0;
  for (const schedule of schedules) {
    const remaining = (schedule.target_ids ?? []).filter((id) => id !== targetId);
    if (remaining.length === (schedule.target_ids ?? []).length) continue;
    // A schedule with no targets left has nothing to publish to; leaving it
    // active would only keep an empty plan alive in every future planner run.
    const patch = remaining.length ? { target_ids: remaining } : { target_ids: remaining, active: false };
    unwrap(await db().from('social_schedules').update(patch).eq('id', schedule.id));
    changed += 1;
  }
  return changed;
}

/**
 * ─── THE OTHER HALF OF unplanTarget, WHICH WAS NEVER WRITTEN ────────────────
 *
 * "פוסטים לא מתפרסמים בשעות שהגדרתי" — on groups the owner is certain he added.
 *
 * Removing a group from a running round takes it off the round's active
 * schedules (unplanTarget, directly above), so the planner stops re-creating
 * rows for it. ADDING one did not: addTargetsToQueue inserted queue rows and
 * stopped, and setCampaignRepeat re-arms the weekly row with
 * `{ mode, weekly, active }` and never touches `target_ids`.
 *
 * So the group publishes TODAY, from the rows that were just inserted, and
 * from tomorrow the round silently reverts to the list it had before — because
 * tomorrow's rows come from the schedule, and the schedule never heard about
 * the group. Nothing says so on any screen, and the group is visibly in the
 * round's list, so there is nothing to see.
 *
 * ONLY ACTIVE SCHEDULES, for exactly the reason unplanTarget gives: 'now',
 * 'once' and 'drip' retire themselves the moment they are planned, and an
 * inactive row is the record of what was sent. Rewriting it would be editing
 * history rather than the plan.
 */
async function planTargets(postId: string, targetIds: string[]): Promise<number> {
  if (!targetIds.length) return 0;
  const schedules = unwrap<Pick<Schedule, 'id' | 'target_ids'>[]>(
    await db().from('social_schedules').select('id, target_ids').eq('post_id', postId).eq('active', true),
  );
  let changed = 0;
  for (const schedule of schedules) {
    const had = schedule.target_ids ?? [];
    const have = new Set(had);
    const next = [...had, ...targetIds.filter((id) => !have.has(id))];
    if (next.length === had.length) continue;
    unwrap(await db().from('social_schedules').update({ target_ids: next }).eq('id', schedule.id));
    changed += 1;
  }
  return changed;
}

/**
 * The browser's half of plan.ts's dedupe hash.
 *
 * rules.ts looks a publication up by dedupe_hash to catch the same content going
 * out twice, and every hash already in the table was written by node's
 * createHash('sha256')...digest('hex') (src/lib/social/plan.ts, and sha256() in
 * server/crypto.ts). Both of those are server-only imports by design, so a row
 * created here has to reproduce that digest exactly — lowercase hex, two
 * characters per byte, zero-padded. Get it wrong and nothing breaks loudly: the
 * duplicate check simply stops matching, which is the worst kind of bug to ship
 * into a rule whose whole job is to be invisible when it works.
 */
async function sha256Hex(value: string): Promise<string> {
  // crypto.subtle exists only in a secure context (https, or localhost). On a
  // plain-http LAN address it is undefined, and an empty dedupe_hash would make
  // rules.ts skip the duplicate check entirely — so we refuse instead.
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('אי אפשר להוסיף קבוצות מהכתובת הזו. פתחו את המערכת בכתובת מאובטחת (https) ונסו שוב.');
  const buf = await subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Adds groups to the queue that is already running: one row each, appended after
 * the last waiting row, one gap apart.
 *
 * The text and the variant are COPIED from a row that is already waiting for this
 * post rather than re-derived. Re-rendering here would mean re-running
 * pickVariant()'s rotation out of context and could hand the new group a variant
 * the owner never approved — rules.ts would then skip the row and the owner would
 * be left with a group in the list that never publishes.
 *
 * schedule_id stays null: the unique index (schedule_id, target_id, scheduled_at)
 * treats NULLs as distinct, so a hand-made row can never collide with a planned
 * one. The cost is that setScheduleActive(false) will not reach these rows — they
 * are cancelled by removeTargetFromQueue or by stopping the campaign.
 *
 * Returns how many rows were created.
 */
export async function addTargetsToQueue(targetIds: string[], opts: { campaignId?: string } = {}): Promise<number> {
  const wanted = [...new Set(targetIds.filter(Boolean))];
  if (!wanted.length) return 0;

  const plan = await liveQueuePlan(opts);
  if (!plan.rows.length) throw new Error('אין כרגע תור פעיל להוסיף אליו קבוצות.');
  // Honest refusal: with rows from more than one post there is no single text to
  // copy, and guessing which post the owner meant is worse than saying so.
  if (!plan.postId) throw new Error('בתור ממתינים פוסטים שונים, ולכן אי אפשר להוסיף קבוצות מכאן. הוסיפו אותן מתוך הפוסט עצמו.');

  // Prefer a row that actually carries text. The workers fall back to
  // renderPostText() when rendered_text is empty, so copying an empty one would
  // publish fine but store a dedupe_hash of the empty string — a hash that
  // matches nothing the worker ever publishes, quietly disabling the
  // duplicate-content rule for the new row.
  const withText = plan.rows.find((r) => r.post_id === plan.postId && r.rendered_text);
  const template = withText ?? plan.rows.find((r) => r.post_id === plan.postId);
  if (!template) throw new Error('לא נמצא פרסום קיים להעתיק ממנו את התוכן.');

  const already = new Set(plan.rows.filter((r) => r.post_id === plan.postId).map((r) => r.target_id));
  /*
   * The plan above was read before the gap and the template were worked out, so
   * it is already a little old. This second, narrow read is taken as late as
   * possible and covers every unfinished status rather than only the two the
   * tuner re-times — a row that moved to manual_pending or needs_attention in
   * the meantime is still this post waiting for this group.
   *
   * It narrows the double-tap window; it does not close it. These rows carry
   * schedule_id null, and the unique index is (schedule_id, target_id,
   * scheduled_at) with NULLs distinct, so the database cannot refuse a twin —
   * two calls that both read before either insert lands would still compute the
   * same instant for the same group. Closing it properly needs a partial unique
   * index on (post_id, target_id) for open rows, which is a migration, not a
   * change here. Publishing is not at risk either way: the workers run one job
   * at a time and rules.ts refuses a post that has already gone to a target.
   */
  /*
   * AND A FAILED READ IS NOT "NO GROUP IS SPOKEN FOR".
   *
   * The error was discarded, so one dropped request turned this into an empty
   * list and every group looked free. That is not a cosmetic miscount: the
   * `already` set built above comes from liveQueuePlan, which reads only
   * AUTOMATIC_WAITING_STATUSES ('scheduled', 'paused'). A group whose row is
   * 'publishing', 'needs_attention', 'manual_pending' or
   * 'awaiting_confirmation' is caught HERE and nowhere else — so a failure
   * here adds a second row for a group that already has one in flight.
   *
   * Refusing is the right direction: the owner can press again, and the sheet
   * reports its count from the insert's own .select('id'), so nothing
   * downstream invents a number from this.
   */
  const openRes = await db()
    .from('social_queue')
    .select('target_id')
    .eq('post_id', plan.postId)
    .in('target_id', wanted)
    .in('status', OPEN_STATUSES);
  if (openRes.error) throw friendlyError(openRes.error);
  for (const row of (openRes.data ?? []) as { target_id: string }[]) already.add(row.target_id);
  const fresh = wanted.filter((id) => !already.has(id));
  // Skipping instead of double-booking: a second row for the same group and the
  // same post would be skipped by rules.ts anyway ("הפוסט הזה כבר פורסם ל-…").
  if (!fresh.length) return 0;

  /*
   * SECONDS, and all three terms were a sixty-second floor on their own:
   * MIN_GAP_MINUTES = 1, a median rounded to whole minutes, and an effective
   * gap read off the two minute columns. Fixing any one of them changed
   * nothing here. rescheduleCampaignQueue one screen up has been
   * seconds-correct since schedule_gap_seconds shipped; this is the OTHER
   * writer of scheduled_at, and it disagreed with it.
   */
  const gapSeconds = Math.max(MIN_GAP_SECONDS, plan.gapSeconds ?? plan.effectiveGapSeconds);
  const last = plan.rows[plan.rows.length - 1];
  const lastMs = new Date(last.scheduled_at).getTime();
  /* And never already-due: this path had no cushion at all, unlike its two
     siblings, so at a thirty-second gap the first appended row could be
     claimable before the insert had landed. */
  const from = Math.max(Number.isFinite(lastMs) ? lastMs : Date.now(), Date.now() + WRITE_SETTLE_MS);
  const mediaUrls = (template.post?.media ?? []).map((m: MediaItem) => m.url);

  /*
   * ─── AND THEY LAND INSIDE THE CAMPAIGN'S WINDOW ────────────────────────
   *
   * This was the fourth writer of scheduled_at and the only one never taught
   * the window. It wrote `from + (i+1) * gap` and stopped, so adding five
   * groups at 23:00 on a Thursday to a campaign that publishes Sunday to
   * Thursday produced five instants on Friday — a day that campaign forbids.
   * rules.ts then correctly deferred every one of them to Sunday 08:00 and
   * the owner watched five publications sit in the queue showing Friday
   * times that never arrived.
   *
   * windowedCascade is the same function planQueue, respaceQueue and
   * rescheduleCampaignQueue roll their stamps through. A campaign with no
   * window, or one whose gate is off, gets `null` and the plain arithmetic
   * below — which is exactly what this path did before.
   *
   * THE CAMPAIGN'S OWN GAP JOINS THE ACCOUNT'S, max() as everywhere else:
   * the planner stamps at max(account floor, campaign gap) and this used to
   * stamp at the account's alone, so rows appended to a ten-minute campaign
   * on a thirty-second account came out ten minutes too close together.
   */
  const ownId = template.campaign_id ?? opts.campaignId ?? null;
  const ownWindow = ownId ? (await campaignWindows([ownId]))[ownId] ?? null : null;
  const stampGapSeconds = Math.max(gapSeconds, ownWindow?.enabled ? ownWindow.gapSeconds : 0);
  const stamps = windowedCascade(
    fresh.map((_, i) => new Date(from + (i + 1) * stampGapSeconds * 1000)),
    stampGapSeconds,
    ownWindow,
  );

  const rows = await Promise.all(
    fresh.map(async (targetId, i) => ({
      schedule_id: null,
      post_id: plan.postId as string,
      // plan.ts reads campaign_id off the POST, and the template row was planned
      // from that same post, so it already carries the right value.
      campaign_id: template.campaign_id ?? null,
      variant_id: template.variant_id,
      target_id: targetId,
      scheduled_at: (stamps[i] ?? new Date(from + (i + 1) * stampGapSeconds * 1000)).toISOString(),
      status: 'scheduled' as const,
      // '' means "terminal" elsewhere in this codebase; the planner sets 'pending'.
      step: 'pending',
      require_confirmation: Boolean(template.require_confirmation),
      // Both of these default to '' in the schema, and both defaults are traps:
      // an empty rendered_text publishes an empty post, and an empty dedupe_hash
      // turns the duplicate-content rule off for this row.
      rendered_text: template.rendered_text,
      dedupe_hash: await sha256Hex(dedupeKey(targetId, template.rendered_text, mediaUrls)),
    })),
  );

  const inserted = unwrap<{ id: string }[]>(await db().from('social_queue').insert(rows).select('id'));

  /*
   * AND THE REPEAT LEARNS ABOUT THEM, which is the half that was missing.
   *
   * Without this the groups publish today — from the rows just inserted — and
   * from tomorrow the round reverts to the list the schedule still holds. The
   * rows are already in, so a failure here is reported rather than thrown: the
   * owner's groups ARE queued, and what he needs to know is that tomorrow is
   * not covered yet.
   */
  let repeated = 0;
  let repeatProblem = '';
  try {
    repeated = await planTargets(plan.postId as string, fresh);
  } catch (err) {
    repeatProblem = friendlyMessage(err, 'הקבוצות נוספו לתור, אבל לא נוספו לחזרה היומית של הסבב.');
  }

  await logClientActivity(
    repeatProblem ? 'warn' : 'info',
    'queue_targets_added',
    `${inserted.length} קבוצות נוספו לתור, כל אחת ${gapChoiceLabel(stampGapSeconds)} אחרי הקודמת${
      repeatProblem
        ? ` — אבל הן לא נוספו לחזרה של הסבב, ולכן מחר הוא יחזור לרשימה הקודמת: ${repeatProblem}`
        : repeated
          ? ' ונוספו גם לחזרה של הסבב, כך שהן ייצאו גם בפעמים הבאות'
          : ''
    }`,
    {
      targetIds: fresh,
      added: inserted.length,
      gapSeconds,
      postId: plan.postId,
      schedulesUpdated: repeated,
      campaignId: opts.campaignId ?? null,
    },
  );
  return inserted.length;
}

/* ═══════════════ ביצועי הקמפיין — הקריאה ═══════════════════════════════
 *
 * "שדרוג עמוד ביצועי הקמפיין · שימוש בנתוני אמת בלבד מתוך מסד הנתונים
 *  הקיים · אין לספור פרסומים שממתינים לאישור · מניעת ספירה כפולה בעקבות
 *  ניסיונות חוזרים."                                        10.12.2026
 *
 * ─── שעון אחד לשני הפסים, וזה ההחלטה היחידה שיש כאן ─────────────────────
 *
 * הצלחה היא status='published' וכישלון הוא status='failed' — שתי העובדות
 * האלה כתובות ב-status.ts ונקראות ממנו, לא מוכרעות כאן (QUEUE_LIFECYCLE).
 * אבל לכישלון אין חותמת זמן משלו: ל-social_queue יש published_at ואין
 * failed_at, ואין finished_at ואין terminal_at. מה שיש הוא step_at
 * ו-updated_at, ושניהם "הכתיבה האחרונה" — כלומר כל נגיעה מאוחרת בשורה
 * מזיזה אותם.
 *
 * לכן שני הפסים נספרים לפי scheduled_at: העמודה היחידה ששתי התוצאות תמיד
 * מחזיקות, שאף כתיבה מאוחרת אינה מזיזה, ושהמוצר כבר סופר לפיה — התצוגה
 * social_campaign_counts סופרת את "היום" בדיוק כך
 * (supabase/social-latest.sql:1785). פס ירוק ופס אדום שנמדדים בשני שעונים
 * שונים הם שני גרפים זה על זה: שורה שנכשלה ב-00:10 על משבצת של 23:50
 * הייתה נופלת ליום אחר מזו שהצליחה לידה. יום אחד, שאלה אחת: "מתוך מה
 * שתוכנן ליום הזה — מה יצא ומה לא".
 *
 * ─── מה לא נספר, ולמה זה בא כמעט בחינם ─────────────────────────────────
 *
 * שורה שממתינה לאישור (awaiting_confirmation, manual_pending,
 * needs_attention, scheduled, paused) ושורה שעובד מחזיק עכשיו (publishing)
 * אינן הצלחה ואינן כישלון — הן פשוט לא נופלות לאף אחד משני הדליים.
 * ו'skipped' גם לא: שם נוחתת מניעת הכפילויות, וקריאה לזה "נכשל" הייתה
 * הופכת הגנה שעבדה לתקלה. היא נספרת בנפרד ומוצגת בחלונית של היום.
 *
 * וספירה כפולה אינה אפשרית כאן: ניסיון חוזר אינו יוצר שורה חדשה אלא מעלה
 * attempts על אותה שורה (worker/social-worker.ts:3757), ושורה אחת מחזיקה
 * סטטוס אחד. ספירת שורות היא לכן ספירת פרסומים, פעם אחת כל אחד. המשמעות
 * השנייה: שורה שנכשלה והושקה מחדש חוזרת ל-'scheduled' ו-error מתאפס
 * (client.ts:3283) — כלומר האדום הוא "מה שנכשל ולא תוקן", מצב נוכחי ולא
 * היסטוריית ניסיונות. זאת גם התשובה הנכונה לשאלה "כמה נכשלו".
 *
 * ─── התקרה של PostgREST, שהמוצר כבר נכווה ממנה פעמיים ───────────────────
 *
 * קריאה מחזירה 1000 שורות לכל היותר, וחודש של הבעלים הוא יותר מזה. לכן
 * הקריאה מדפדפת, ושואלת count מדויק בבקשה הראשונה כדי לדעת אם היא ראתה
 * הכל. אם לא — שלוש ספירות head מדויקות (שאינן כפופות לתקרה) מתקנות את
 * המספרים הגדולים, ו-truncated נדלק כדי שהמסך יאמר שהגרף חלקי במקום
 * להציג חלק ולקרוא לו הכל. "28/28" היה בדיוק זה.
 */
export interface PerformanceDay {
  /** היום בלוח השנה המקומי, YYYY-MM-DD. */
  date: string;
  published: number;
  failed: number;
  skipped: number;
}

export interface CampaignPerformance {
  published: number;
  failed: number;
  skipped: number;
  /** ממתינות לאישור, בתור, או שעובד מחזיק אותן עכשיו — לא הצלחה ולא כישלון. */
  waiting: number;
  /** ניסיונות שהוכרעו: הצלחות ועוד כישלונות. הוא המכנה של אחוז ההצלחה. */
  attempts: number;
  /** אחוז ההצלחה, או null כשעוד לא הוכרע דבר — אפס מתוך אפס אינו 0%. */
  rate: number | null;
  days: PerformanceDay[];
  /** נקראו פחות שורות ממה שיש: הגרף חלקי והמסך חייב לומר זאת. */
  truncated: boolean;
}

const PERF_PAGE = 1000;
/** 12,000 שורות הן כחמישה חודשים של הסבב הגדול ביותר שלו. */
const PERF_MAX_PAGES = 12;

export async function readCampaignPerformance(
  campaignId: string,
  fromISO: string,
  toISO: string,
): Promise<CampaignPerformance> {
  const days = new Map<string, PerformanceDay>();
  const bump = (iso: string, key: 'published' | 'failed' | 'skipped') => {
    const date = zonedDateISO(new Date(iso));
    const day = days.get(date) ?? { date, published: 0, failed: 0, skipped: 0 };
    day[key] += 1;
    days.set(date, day);
  };

  let published = 0;
  let failed = 0;
  let skipped = 0;
  let waiting = 0;
  let seen = 0;
  let total: number | null = null;

  for (let page = 0; page < PERF_MAX_PAGES; page += 1) {
    const at = page * PERF_PAGE;
    const res = await db()
      .from('social_queue')
      .select('status, scheduled_at', page === 0 ? { count: 'exact' } : undefined)
      .eq('campaign_id', campaignId)
      .gte('scheduled_at', fromISO)
      .lt('scheduled_at', toISO)
      .order('scheduled_at', { ascending: true })
      .range(at, at + PERF_PAGE - 1);
    if (res.error) throw friendlyError(res.error);
    const rows = (res.data ?? []) as { status: QueueStatus; scheduled_at: string }[];
    if (page === 0) total = res.count ?? null;
    for (const row of rows) {
      seen += 1;
      if (row.status === 'published') {
        published += 1;
        bump(row.scheduled_at, 'published');
      } else if (row.status === 'failed') {
        failed += 1;
        bump(row.scheduled_at, 'failed');
      } else if (row.status === 'skipped') {
        skipped += 1;
        bump(row.scheduled_at, 'skipped');
      } else {
        /* כל השאר — ממתין או בטיפול עכשיו. QUEUE_LIFECYCLE הוא הסמכות,
           ולכן גם ערך שיתווסף למסד מחר ייפול לכאן ולא לאחד הדליים. */
        waiting += 1;
      }
    }
    if (rows.length < PERF_PAGE) break;
  }

  const truncated = total !== null && seen < total;
  if (truncated) {
    /* הספירות הגדולות מדויקות גם כשהגרף חלקי: head לא מחזיר שורות ואינו
       כפוף לתקרה. הגרף עצמו נשאר מה שנקרא, והמסך אומר זאת. */
    const exact = async (status: QueueStatus): Promise<number> => {
      const res = await db()
        .from('social_queue')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_id', campaignId)
        .eq('status', status)
        .gte('scheduled_at', fromISO)
        .lt('scheduled_at', toISO);
      if (res.error) throw friendlyError(res.error);
      return res.count ?? 0;
    };
    published = await exact('published');
    failed = await exact('failed');
    skipped = await exact('skipped');
    /* AND THE WAITING COUNT WITH THEM, FROM THE TOTAL — otherwise it alone
       stays the partial number the pages happened to see, printed beside
       three exact ones. It costs no request: `total` is the exact count the
       first page already asked for. */
    waiting = Math.max(0, (total ?? 0) - published - failed - skipped);
  }

  const attempts = published + failed;
  return {
    published,
    failed,
    skipped,
    waiting,
    attempts,
    rate: attempts > 0 ? (published / attempts) * 100 : null,
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
    truncated,
  };
}
