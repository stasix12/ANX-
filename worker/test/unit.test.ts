import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { staggeredSlots } from '../../src/lib/social/slots';
import { NO_ACCOUNT, queueScope } from '@/lib/social/account-scope';
import { dripSlots, slotsFor } from '@/lib/social/slots';
import { zonedToUtc } from '@/lib/social/time';
import { DEFAULT_BUSINESS, isPendingShare, parseGroupShareUrl, parseGroupUrl, type Variant } from '@/lib/social/types';
import { pickVariant, previewAssignment } from '@/lib/social/variants';
import { detectCity, sortCities } from '@/lib/social/cities';
import {
  campaignHeadline,
  campaignState,
  openRows,
  percentFinished,
  percentPublished,
  unpublishedNote,
  RUN_STATE_LABEL,
  type CampaignQueueRow,
  type CampaignState,
} from '@/lib/social/campaign';
import { checkCampaignInvariants, checkQueueInvariants, resetInvariantReports, takeUnreported } from '@/lib/social/invariants';
import {
  ALL_QUEUE_STATUSES,
  AUTOMATIC_WAITING_STATUSES,
  CANCELLABLE_STATUSES,
  IN_FLIGHT_STATUSES,
  NEEDS_HUMAN_STATUSES,
  OPEN_STATUSES,
  QUEUE_LIFECYCLE,
  TERMINAL_STATUSES,
  WAITING_STATUSES as WAITING_LIST,
  isOpen,
  isTerminal,
  summarizeQueue,
} from '@/lib/social/status';
import type { QueueStatus } from '@/lib/social/types';
import { countdownTo, longWaitHe, OVERDUE_AFTER_SECONDS } from '@/lib/social/countdown';
import { friendlyMessage, GENERIC_ERROR, LATEST_SCHEMA_FILE } from '@/lib/social/errors';
import { renderPostText } from '@/lib/social/compose';
import { safeError } from '../db';
import { PublishError, lookupPages, pageProbe, searchWords } from '../facebook/composer';
import { matchPosts, normalizeForMatch } from '../facebook/postIndex';

/*
 * THE WHOLE busy={...} BLOCK, READ BY COUNTING BRACES AND NOT BY A REGEX.
 *
 * The prop is multi-line and carries `${c.id}` inside it, so a pattern for it
 * needs both a newline and nested braces — and package.test.ts refuses a bare
 * \n in a test regex, because the Windows runner that builds the installer
 * sees \r\n and the pattern silently stops matching. Counting braces has no
 * such edge, and it cannot stop early on the first `}` of `${c.id}`.
 */
function busyBlockAfter(src: string, from: number): string {
  const at = src.indexOf('busy={', from);
  if (at < 0) return '';
  let depth = 0;
  for (let i = at + 'busy='.length; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(at, i + 1);
    }
  }
  return '';
}


/** Pure helpers shared by the dashboard, the server worker and the local worker. */

// --- group URL parsing
assert.deepEqual(parseGroupUrl('https://www.facebook.com/groups/beersheva.together/?ref=share'), { url: 'https://www.facebook.com/groups/beersheva.together', externalId: 'beersheva.together' });

/*
 * A SHARE LINK IS ACCEPTED, BUT NEVER AS A GROUP.
 *
 * Facebook's app puts https://www.facebook.com/share/g/<token> on the
 * clipboard, so refusing it means refusing the link most people actually have
 * — which is what the owner hit: a pasted link and a dead button.
 *
 * parseGroupUrl still refuses it, and that is deliberate. It is the guard that
 * keeps an arbitrary facebook.com path away from a browser carrying a live
 * session, and a share link is exactly such a path until somebody follows it.
 * The share form goes through its own reader and is marked pending, so no code
 * and no query can mistake it for a group.
 */
assert.equal(parseGroupUrl('https://www.facebook.com/share/g/1CJvFd2bF'), null, 'a share link is not a group address');
assert.deepEqual(parseGroupShareUrl('https://www.facebook.com/share/g/1CJvFd2bF'), {
  url: 'https://www.facebook.com/share/g/1CJvFd2bF',
  externalId: 'share:1CJvFd2bF',
});
assert.equal(parseGroupShareUrl('https://www.facebook.com/groups/beersheva.together'), null, 'and a real group is not a share link');
assert.equal(parseGroupShareUrl('https://evil.example/share/g/1'), null, 'and neither is anything off facebook.com');
assert.ok(isPendingShare('share:1CJvFd2bF') && !isPendingShare('beersheva.together'), 'pending is readable straight off the id');
{
  /* The worker follows it, and only a resolved /groups/ address is written
     back. Anything else leaves the row pending rather than publishable. */
  const w = readFileSync(new URL('../social-worker.ts', import.meta.url), 'utf8');
  assert.ok(/async function resolveShareLinks/.test(w), 'the worker is what follows a share link');
  assert.ok(/const resolved = parseGroupUrl\(page\.url\(\)\);/.test(w), 'and writes back only what parseGroupUrl accepts');
  assert.ok(/if \(!resolved\) \{[\s\S]{0,160}continue;/.test(w), 'a link that did not resolve stays pending, never half-written');
  /* Two rows for one group would publish to it twice. */
  assert.ok(/\.eq\('external_id', resolved\.externalId\)[\s\S]{0,120}\.neq\('id', target\.id\)/.test(w), 'and a group already on the list is not added a second time');
}
assert.deepEqual(parseGroupUrl('facebook.com/groups/123456789012345/permalink/1/'), { url: 'https://www.facebook.com/groups/123456789012345', externalId: '123456789012345' });
assert.equal(parseGroupUrl('https://www.facebook.com/hapitaron'), null);
assert.equal(parseGroupUrl('https://example.com/groups/x'), null);
assert.equal(parseGroupUrl(''), null);

// --- variant assignment
const v = (id: string): Variant => ({ id, post_id: 'p', label: id, text: id, language: 'he', approval: 'approved', sort: 0 });
const approved = [v('A'), v('B'), v('C')];
assert.equal(pickVariant(approved, { variant_strategy: 'rotate', variant_map: {} }, 't1', 0, 0)?.id, 'A');
assert.equal(pickVariant(approved, { variant_strategy: 'rotate', variant_map: {} }, 't1', 0, 1)?.id, 'B');
assert.equal(pickVariant(approved, { variant_strategy: 'rotate', variant_map: {} }, 't2', 1, 0)?.id, 'A');
assert.deepEqual(
  Object.fromEntries(Object.entries(previewAssignment(approved, { variant_strategy: 'distribute', variant_map: {} }, ['t1', 't2', 't3', 't4'])).map(([k, x]) => [k, x?.id])),
  { t1: 'A', t2: 'B', t3: 'C', t4: 'A' },
);
assert.equal(pickVariant(approved, { variant_strategy: 'fixed', variant_map: { t2: 'C' } }, 't2', 1, 0)?.id, 'C');
assert.equal(pickVariant(approved, { variant_strategy: 'fixed', variant_map: {} }, 't1', 0, 0), null);
assert.equal(pickVariant(approved, { variant_strategy: 'distribute', variant_map: { t1: 'B' } }, 't1', 0, 0)?.id, 'B');

// --- schedule slots still behave (Asia/Jerusalem, DST-aware)
const from = new Date('2026-09-18T05:00:00Z');
const until = new Date('2026-09-20T05:00:00Z');
assert.deepEqual(
  slotsFor({ mode: 'weekly', timezone: 'Asia/Jerusalem', run_at: null, weekly: { '5': ['09:00'], '0': ['07:30'] }, interval_days: null, interval_time: null }, from, until).map((d) => d.toISOString()),
  ['2026-09-18T06:00:00.000Z', '2026-09-20T04:30:00.000Z'],
);
assert.equal(zonedToUtc('2026-01-15', '09:00').toISOString(), '2026-01-15T07:00:00.000Z');

// --- drip: 5 targets, every 30 min from 10:00 local, window 09:00–11:00 → 3 today, 2 tomorrow (UTC+3)
const targets = Array.from({ length: 5 }, (_, i) => `t${i}`);
const drip = dripSlots({ timezone: 'Asia/Jerusalem', run_at: '2026-09-20T07:00:00Z', drip_per_day: 0, drip_gap_minutes: 30, drip_window_start: '09:00', drip_window_end: '11:00', target_ids: targets }, new Date('2026-09-19T12:00:00Z'));
assert.deepEqual(drip.map((d) => d.toISOString()), [
  '2026-09-20T07:00:00.000Z',
  '2026-09-20T07:30:00.000Z',
  '2026-09-20T08:00:00.000Z',
  '2026-09-21T06:00:00.000Z',
  '2026-09-21T06:30:00.000Z',
]);
// per-day cap wins over the window
const capped = dripSlots({ timezone: 'Asia/Jerusalem', run_at: '2026-09-20T06:00:00Z', drip_per_day: 2, drip_gap_minutes: 10, drip_window_start: '09:00', drip_window_end: '20:00', target_ids: targets }, new Date('2026-09-19T12:00:00Z'));
assert.deepEqual(capped.map((d) => d.toISOString().slice(0, 16)), ['2026-09-20T06:00', '2026-09-20T06:10', '2026-09-21T06:00', '2026-09-21T06:10', '2026-09-22T06:00']);
// past slots are bumped just after "now", still `gap` apart
const late = dripSlots({ timezone: 'Asia/Jerusalem', run_at: '2026-09-20T05:00:00Z', drip_per_day: 0, drip_gap_minutes: 10, drip_window_start: '08:00', drip_window_end: '08:15', target_ids: ['a', 'b', 'c'] }, new Date('2026-09-20T08:00:00Z'));
assert.ok(late[0] > new Date('2026-09-20T08:00:00Z') && late[1].getTime() - late[0].getTime() === 10 * 60_000);
assert.equal(late[2].toISOString(), '2026-09-21T05:00:00.000Z');

/*
 * A drip plan must always read forwards. Before the running floor, a start
 * time already in the past made the first target jump to now+gap while the
 * second kept its earlier (still future) slot — an out-of-order plan that put
 * two posts four minutes apart under a ten-minute setting.
 */
const nowMid = new Date('2026-09-18T19:04:00Z'); // 22:04 Asia/Jerusalem
const dripOrder = dripSlots(
  {
    timezone: 'Asia/Jerusalem',
    run_at: '2026-09-18T19:00:00Z', // 22:00 local — already past
    drip_per_day: 0,
    drip_gap_minutes: 10,
    drip_window_start: '22:00',
    drip_window_end: '23:59',
    target_ids: ['a', 'b', 'c', 'd', 'e'],
  },
  nowMid,
);
for (let i = 0; i < dripOrder.length; i += 1) {
  assert.ok(dripOrder[i].getTime() >= nowMid.getTime(), `slot ${i} must not be in the past`);
  if (i > 0) {
    const apart = (dripOrder[i].getTime() - dripOrder[i - 1].getTime()) / 60_000;
    assert.ok(apart >= 10, `slots ${i - 1}->${i} were ${apart} minutes apart, below the 10 requested`);
  }
}
assert.deepEqual([...dripOrder].sort((a, b) => a.getTime() - b.getTime()), dripOrder, 'drip plan must be ascending');

// --- campaign state: every field must come from the rows, never be invented
const row = (over: Partial<CampaignQueueRow> & { id: string }): CampaignQueueRow => ({
  status: 'scheduled',
  scheduled_at: '2026-09-20T15:00:00.000Z',
  published_at: null,
  target_id: `t-${over.id}`,
  post_id: 'p1',
  target: { id: `t-${over.id}`, name: `קבוצה ${over.id}` },
  ...over,
});

// An empty campaign has no progress and, crucially, no fabricated times.
const blank = campaignState([], { status: 'active' });
assert.equal(blank.state, 'not_started');
assert.equal(blank.startedAt, null);
assert.equal(blank.estimatedCompletionAt, null);
assert.equal(blank.nextAt, null);
assert.equal(percentPublished(blank.progress), 0);
assert.equal(percentFinished(blank.progress), 0);

const rows: CampaignQueueRow[] = [
  row({ id: '1', status: 'published', published_at: '2026-09-20T15:05:00.000Z', scheduled_at: '2026-09-20T15:00:00.000Z' }),
  row({ id: '2', status: 'published', published_at: '2026-09-20T15:25:00.000Z', scheduled_at: '2026-09-20T15:20:00.000Z' }),
  row({ id: '3', status: 'failed', scheduled_at: '2026-09-20T15:40:00.000Z' }),
  row({ id: '4', status: 'publishing', scheduled_at: '2026-09-20T16:00:00.000Z' }),
  row({ id: '5', status: 'scheduled', scheduled_at: '2026-09-20T16:20:00.000Z' }),
  row({ id: '6', status: 'scheduled', scheduled_at: '2026-09-20T16:40:00.000Z' }),
];
const live = campaignState(rows, { status: 'active' });
assert.equal(live.state, 'running');
assert.equal(live.progress.total, 6);
assert.equal(live.progress.published, 2);
assert.equal(live.progress.failed, 1);
assert.equal(live.progress.running, 1);
assert.equal(live.progress.scheduled, 2);
// `finished` is what will not change again; `published` is what succeeded.
// They are two numbers and the screens print two different sentences.
assert.equal(live.progress.finished, 3);
assert.equal(percentFinished(live.progress), 50);
assert.equal(percentPublished(live.progress), 33);
// started = the FIRST real publication, not the first scheduled slot
assert.equal(live.startedAt, '2026-09-20T15:05:00.000Z');
// next / last come from the remaining scheduled rows only
assert.equal(live.nextAt, '2026-09-20T16:20:00.000Z');
assert.equal(live.nextTargetName, 'קבוצה 5');
assert.equal(live.estimatedCompletionAt, '2026-09-20T16:40:00.000Z');
assert.deepEqual(live.now.map((r) => r.id), ['4']);
assert.deepEqual(live.upcoming.map((r) => r.id), ['4', '5', '6']);
// Newest first. A failed row has no published_at, so its scheduled slot is
// the timestamp that places it — 15:40 is later than row 2's 15:25.
assert.deepEqual(live.done.map((r) => r.id), ['3', '2', '1']);

// Pause is a campaign-level flag; it must not rewrite the rows' own counts.
const paused = campaignState(rows, { status: 'paused' });
assert.equal(paused.state, 'paused');
assert.deepEqual(paused.progress, live.progress);

// Stopped campaigns read as stopped even though rows remain.
assert.equal(campaignState(rows, { status: 'archived' }).state, 'stopped');

// Everything finished → completed, and no estimate is offered any more.
const finished = campaignState(
  rows.map((r) => ({ ...r, status: 'published' as const, published_at: r.scheduled_at })),
  { status: 'active' },
);
assert.equal(finished.state, 'completed');
assert.equal(finished.estimatedCompletionAt, null);
assert.equal(percentPublished(finished.progress), 100);
assert.equal(percentFinished(finished.progress), 100);

console.log('unit tests OK');

/* ------------------------------------------------ friendly error messages */
{
  // Raw backend text never survives to the screen.
  const raw = [
    'new row violates row-level security policy for table "social_targets"',
    'duplicate key value violates unique constraint "social_targets_url_key"',
    'TypeError: Failed to fetch',
    'JWT expired',
    'relation "social_queue" does not exist',
    'Error: connect ETIMEDOUT 10.0.0.1:5432\n    at TCPConnectWrap.afterConnect',
  ];
  /*
   * The ONE piece of Latin text a classified message may carry, and it is not
   * backend text: the name of the migration file the owner has to run, plus
   * where to run it. Seven of the eight screens used to say "the database
   * update file" with fourteen .sql files in supabase/ and no way to tell
   * which, so errors.ts now names it — from a constant, which is what this
   * allowlist is pinned to, so the exception cannot be widened into a licence
   * for arbitrary English.
   */
  const ALLOWED_LATIN = [LATEST_SCHEMA_FILE, 'SQL Editor', 'Supabase'];
  const withoutAllowed = (text: string) => ALLOWED_LATIN.reduce((acc, allowed) => acc.split(allowed).join(''), text);
  for (const r of raw) {
    const out = friendlyMessage(new Error(r));
    assert.ok(
      !/[A-Za-z]{4,}/.test(withoutAllowed(out).replace(/[֐-׿\s.,—–…!?()״׳]/g, '')),
      `leaked English/raw text: ${out}`,
    );
    assert.ok(!out.includes('at '), `leaked a stack frame: ${out}`);
    assert.ok(/[֐-׿]/.test(out), `not Hebrew: ${out}`);
  }

  // ...and the schema message really does name the file, on every screen that
  // shows it, not only the content library.
  const schemaMessage = friendlyMessage(new Error('relation "social_queue" does not exist'));
  assert.ok(schemaMessage.includes(LATEST_SCHEMA_FILE), `the schema error must name the file to run: ${schemaMessage}`);

  // Each known shape gets its own sentence, not the catch-all.
  assert.notEqual(friendlyMessage(new Error('Failed to fetch')), GENERIC_ERROR);
  assert.notEqual(friendlyMessage(new Error('duplicate key value')), GENERIC_ERROR);
  assert.notEqual(friendlyMessage(new Error('row-level security')), GENERIC_ERROR);

  // Copy we wrote ourselves is already for the owner — passed through intact.
  assert.equal(friendlyMessage(new Error('הקבוצה הזו כבר קיימת ברשימה.')), 'הקבוצה הזו כבר קיימת ברשימה.');

  // Anything unrecognised, and anything that is not an Error at all.
  assert.equal(friendlyMessage(new Error('qwerty zxcvbn')), GENERIC_ERROR);
  assert.equal(friendlyMessage(undefined), GENERIC_ERROR);
  assert.equal(friendlyMessage(null), GENERIC_ERROR);
  assert.equal(friendlyMessage({}), GENERIC_ERROR);
  // Supabase hands back a plain object, not an Error.
  assert.notEqual(friendlyMessage({ message: 'duplicate key value violates unique constraint' }), GENERIC_ERROR);

  console.log('friendly-error tests OK');
}

/* ------------------------------------------- locked browser profile guard */
{
  const src = readFileSync(new URL('../facebook/session.ts', import.meta.url), 'utf8');

  // The lock is left by a Chrome the worker itself opened, so the worker
  // clears it and retries — it does not ask the owner to paste a kill command.
  assert.ok(src.includes('releaseProfile'), 'a locked profile must be recovered automatically');
  assert.ok(/await releaseProfile\(\)/.test(src), 'recovery must be awaited before the retry');
  assert.ok(!/Get-CimInstance[\s\S]{0,400}הריצו שוב/.test(src), 'the owner must not be handed a PowerShell kill command as the fix');

  // Whatever we end must be scoped to our own profile directory. The owner's
  // everyday Chrome runs on a different user-data-dir and is never touched.
  const kill = src.slice(src.indexOf('async function releaseProfile'), src.indexOf('export class BrowserSession'));
  assert.ok(kill.includes("Name='chrome.exe'"), 'the Windows sweep must be limited to chrome.exe');
  assert.ok(kill.includes('env.profileDir') || kill.includes('const dir = env.profileDir'), 'the sweep must be scoped to the profile directory');
  assert.ok(kill.includes('--user-data-dir=${dir}'), 'the POSIX sweep must match the launch flag, not a bare path');
  assert.ok(!/pkill', \['-f', 'chrome'\]/.test(kill), 'never end every Chrome on the machine');

  // Stale singleton files block a relaunch even with no process alive.
  for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    assert.ok(kill.includes(f), `stale ${f} must be cleared`);
  }

  // One retry, then a plain sentence — never an endless kill/relaunch loop.
  assert.equal((src.match(/await releaseProfile\(\)/g) ?? []).length, 1, 'exactly one recovery attempt');

  console.log('profile-lock recovery tests OK');
}

/* ------------------------------------------------------------- countdown */
{
  const t0 = Date.parse('2026-09-19T18:00:00Z');

  assert.equal(countdownTo(null, t0), null, 'nothing scheduled means no clock at all');
  assert.equal(countdownTo(undefined, t0), null);
  assert.equal(countdownTo('not-a-date', t0), null, 'an unparseable instant must not render NaN');

  const in402 = countdownTo(new Date(t0 + 402_000).toISOString(), t0);
  assert.equal(in402?.label, '06:42', 'under an hour shows mm:ss');
  assert.equal(in402?.due, false);

  const inHours = countdownTo(new Date(t0 + 3600_000 + 125_000).toISOString(), t0);
  assert.equal(inHours?.label, '1:02:05', 'an hour or more gains the hours field');

  // A row whose time has passed is due, not negative.
  const past = countdownTo(new Date(t0 - 90_000).toISOString(), t0);
  assert.equal(past?.seconds, 0);
  assert.equal(past?.label, '00:00');
  assert.equal(past?.due, true, 'a passed instant reads as due, never as a negative clock');

  /*
   * ...but "its moment has just come" and "its moment was six hours ago" are
   * not the same fact, and Math.max(0, …) flattened them into one. A dashboard
   * reading `due` as "publishing right now" therefore said exactly that about a
   * queue whose PC had been off all weekend — automation presented as happening
   * that was not happening. `late` is the real distance; `overdue` is it being
   * far enough past that nothing is plausibly mid-flight.
   */
  assert.equal(past?.late, 90, 'a passed instant knows how far past it is');
  assert.equal(past?.overdue, false, `90s late is inside the ${OVERDUE_AFTER_SECONDS}s grace — polls and rules.ts's one-minute park live in there`);

  const ahead = countdownTo(new Date(t0 + 60_000).toISOString(), t0);
  assert.equal(ahead?.late, 0, 'an instant still ahead is not late at all');
  assert.equal(ahead?.overdue, false);

  const stale = countdownTo(new Date(t0 - 6 * 3600_000).toISOString(), t0);
  assert.equal(stale?.due, true);
  assert.equal(stale?.late, 6 * 3600, 'six hours late is six hours late');
  assert.equal(stale?.overdue, true, 'the PC-is-switched-off state must be distinguishable from "publishing now"');

  /*
   * ─── THE WAIT IN WORDS, AND THE HYPHEN THAT DOES NOT BELONG TO IT ──────
   *
   * "ומתחתיו: בעוד 8 שעות ו־2 דקות." The campaign card's "הפרסום הבא" block
   * prints this under the instant; a mm:ss clock is right for minutes and
   * wrong for hours, where "8:02:00" reads as a time of day.
   *
   * EVERY CASE HERE IS A SENTENCE A CUSTOMER WOULD READ. counted() returns a
   * bare word for one and for two — "דקה", "שתי דקות" — and a digit-led
   * phrase for everything else, so a fixed "ו-" produced "שעה ו-דקה" and
   * "שעתיים ו-שתי דקות". The hyphen separates the letter from a NUMERAL and
   * from nothing else, which is what the first four lines below pin.
   */
  const wait = (sec: number): string | null => longWaitHe(countdownTo(new Date(t0 + sec * 1000).toISOString(), t0)!);
  assert.equal(wait(3600 + 60), 'שעה ודקה', 'one and one join with a bare ו — "שעה ו-דקה" is not Hebrew');
  assert.equal(wait(2 * 3600 + 120), 'שעתיים ושתי דקות', 'and so do two and two');
  assert.equal(wait(8 * 3600 + 3 * 60), '8 שעות ו-3 דקות', 'THE HYPHEN IS THE NUMERAL\u2019S — the brief\u2019s own example');
  assert.equal(wait(3 * 3600 + 60), '3 שעות ודקה', 'a digit on one side and a word on the other takes the word\u2019s form');
  /* On the hour, the hours are the whole answer: "8 שעות ו-0 דקות" is a
     number printed for the sake of the sentence's shape. */
  assert.equal(wait(8 * 3600), '8 שעות', 'no minutes, no minutes clause');
  assert.equal(wait(3600), 'שעה', 'and one hour is a word, not "1 שעות"');
  assert.equal(wait(2 * 3600), 'שעתיים', 'two hours has its own word in Hebrew');
  /* PAST TWO DAYS IT COUNTS DAYS. "בעוד 430 שעות" is arithmetic the owner
     would have to do; the date on the line above it is what this has to be
     checkable against. */
  assert.equal(wait(50 * 3600), 'יומיים ושעתיים', 'fifty hours is two days and two hours');
  assert.equal(wait(49 * 3600), 'יומיים ושעה', 'and forty-nine is two days and one');
  assert.equal(wait(26 * 3600), '26 שעות', 'while twenty-six is still a number anyone reads at a glance');
  assert.equal(wait(3 * 86_400), '3 ימים', 'a whole number of days carries no hours clause');
  /* UNDER AN HOUR IT RETURNS NULL, which is the whole interface: the caller
     prints `label` — mm:ss, live to the second — so a short wait keeps its
     seconds and a long one loses digits nobody reads. */
  assert.equal(wait(3599), null, 'under an hour there are no words, and the caller prints mm:ss');
  assert.equal(wait(0), null, 'and an instant that has arrived has no wait at all');

  console.log('countdown tests OK');
}

/* --------------------------------------------- duplicate-launch protection */
{
  const planner = readFileSync(new URL('../../src/lib/social/plan.ts', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../../src/lib/social/client.ts', import.meta.url), 'utf8');

  /*
   * The queue's unique key is (schedule_id, target_id, scheduled_at), which
   * cannot see across schedules. Two schedules for one post plan the same
   * targets at the same instants, so every group landed in the queue twice.
   * Both halves of the fix are asserted here: the planner refuses an instant
   * this post already occupies, and the launch guard counts an active schedule
   * that has not been materialised yet.
   */
  assert.ok(planner.includes('async function occupiedSlots'), 'the planner must know which instants a post already occupies');
  assert.ok(planner.includes(".eq('post_id', postId)"), 'the occupancy lookup must be by post, not by schedule');

  // Both planning paths — the drip and the fixed-slot one — must consult it.
  assert.equal(
    (planner.match(/await occupiedSlots\(db, post\.id\)/g) ?? []).length,
    2,
    'both planner branches must check occupancy',
  );
  assert.equal(
    (planner.match(/if \(taken\.has\(slotKey\(targetId, \w+\)\)\) \{/g) ?? []).length,
    2,
    'both planner branches must skip an occupied instant',
  );
  /*
   * ─── AND SAY SO, WHICH IT DID NOT ───────────────────────────────────────
   *
   * "יש 252 קבוצות של הקמפיין שאמור לפרסם אבל בפועל הוא ספג רק 210 בממתינים
   *  תבדוק למה." — 02.11.2026.
   *
   * Four things drop a group between selected and queued. Three pushed onto
   * `dropped` and reached the activity log by name; this one was a bare
   * `continue`. Skipping is usually correct — the instant is taken because a
   * row for it already exists — but the owner had to subtract two numbers on
   * two screens to find out that forty-two groups were missing, and nothing
   * anywhere would ever have told him.
   */
  assert.equal(
    (planner.match(/occupied\.push\(targetId\);/g) ?? []).length,
    2,
    'both planner branches must record the group whose instant was already taken',
  );
  assert.ok(planner.includes('async function noteOccupied'), 'and there must be something that writes it to the activity log');
  assert.equal(
    (planner.match(/await noteOccupied\(/g) ?? []).length,
    2,
    'called from both branches, or a manual launch stays silent — "פרסם עכשיו" with several targets is the drip one',
  );
  /*
   * And must record what they just planned, or a run plans the same slot twice.
   *
   * THIS WAS PINNED AT 2 — one per planner branch — and the pin broke the
   * moment each branch grew a SECOND way to place a row: recycling a slot a
   * cancelled publication had tombstoned (recycleTombstonedSlot in plan.ts).
   * Four is not a regression, it is the same rule applied to twice as many
   * paths, and a recycled slot needs recording for exactly the reason an
   * inserted one does.
   *
   * So the requirement is asserted as a RELATION rather than a count: every
   * place that puts a row in the queue increments `created`, and every one of
   * them must also record the slot. That survives the next branch without
   * having to be re-counted, and it still fails the way it is meant to — a
   * path that creates a row and forgets the slot makes the two numbers
   * disagree.
   */
  const placed = (planner.match(/created \+= 1;/g) ?? []).length;
  const recorded = (planner.match(/taken\.add\(slotKey\(/g) ?? []).length;
  assert.ok(placed >= 2, `the planner still has at least one row-placing path per branch — found ${placed}`);
  assert.equal(recorded, placed, 'every path that places a row records the slot it took, or a run plans the same slot twice');

  /*
   * Terminal rows are excluded on purpose: a skipped or failed row may replan.
   * The planner now names the shared lists instead of repeating a literal
   * array, so the assertion is on the lists themselves — which is the stronger
   * test, because it is what the query actually sends.
   */
  const occ = planner.slice(planner.indexOf('async function occupiedSlots'), planner.indexOf('const slotKey'));
  assert.ok(occ.includes("'published', ...OPEN_STATUSES"), 'occupancy must be built from the shared classification');
  for (const status of ['scheduled', 'publishing', 'awaiting_confirmation'] as QueueStatus[]) {
    assert.ok(OPEN_STATUSES.includes(status), `occupancy must count ${status}`);
  }
  assert.ok(!OPEN_STATUSES.includes('skipped'), 'a skipped row must not block replanning');
  assert.ok(!OPEN_STATUSES.includes('failed'), 'a failed row must not block replanning');

  // The launch guard has to see a schedule that exists but has not planned yet.
  const guard = client.slice(client.indexOf('export async function hasPendingQueue'), client.indexOf('export async function listSchedules'));
  assert.ok(guard.includes('social_schedules'), 'the launch guard must count active schedules too');
  assert.ok(guard.includes("eq('active', true)"), 'only schedules still active count as pending');
  /*
   * ...and only ones never materialised. A weekly or daily schedule stays
   * active for good by design, so counting those made every launch of that
   * post look like a repeat: the owner got a "already on its way" prompt every
   * time, and declining it scheduled nothing at all.
   */
  assert.ok(guard.includes("is('planned_until', null)"), 'an already-planned recurring schedule must not count as a launch in flight');

  console.log('duplicate-launch tests OK');
}

/* ------------------------------------------- a schedule always reaches the queue */
{
  const serverWorker = readFileSync(new URL('../../src/lib/social/server/worker.ts', import.meta.url), 'utf8');
  const localWorker = readFileSync(new URL('../social-worker.ts', import.meta.url), 'utf8');
  const plan = readFileSync(new URL('../../src/lib/social/plan.ts', import.meta.url), 'utf8');
  const serverPlanner = readFileSync(new URL('../../src/lib/social/server/planner.ts', import.meta.url), 'utf8');

  /*
   * Launching a campaign wrote a row to social_schedules and then showed
   * "מתוזמנים 0 / אין קמפיין פעיל", because nothing turned that schedule into
   * queue rows. Two separate causes, one invariant: planning must not depend
   * on anything that can be switched off.
   */

  // 1. Planning is bookkeeping, so it runs before the controls are consulted.
  const planAt = serverWorker.indexOf('report.planned = await planQueue()');
  const pauseAt = serverWorker.indexOf('if (control.paused)');
  assert.ok(planAt > 0 && pauseAt > 0, 'the server worker must both plan and honour the pause switch');
  assert.ok(planAt < pauseAt, 'a paused queue must still be planned — pausing holds publishing, not bookkeeping');

  /*
   * ─── 1b. AND "NO" IS NOT ONE ANSWER ────────────────────────────────────
   *
   * He launched 218 groups and the screen told him "הפרסום עצמו מושהה … לחצו
   * המשך בראש הדף כדי לשחרר את התור". There was nothing to press. This route
   * can decline for FOUR reasons and that remedy is right for exactly one of
   * them (control.paused); for the other three it sends him to a dead button:
   *
   *   multi-tenant  — the route cannot tell whose account it acts for, and
   *                   groups were never affected anyway (SERVER_CHANNELS is
   *                   page + manual only; facebook_group publishes from the PC)
   *   run lock      — a previous run is in flight; waiting is the remedy
   *   rate limited  — Meta decides when
   *
   * So the route says WHICH KIND of no, and the screen may not guess from
   * `ran: false` alone.
   */
  assert.ok(/resumable\?: boolean;/.test(serverWorker), 'the route reports whether a button would change the outcome');
  const resumableAt = serverWorker.indexOf('report.resumable = true;');
  assert.ok(resumableAt > 0, 'and it sets it somewhere');
  assert.ok(
    resumableAt > pauseAt && resumableAt < serverWorker.indexOf('rateLimitedUntil && new Date'),
    'ONLY on the paused branch — it is the one reason pressing המשך fixes',
  );
  assert.equal(
    (serverWorker.match(/report\.resumable = true;/g) ?? []).length,
    1,
    'and only there: a second one would put the dead button back on a reason it cannot fix',
  );
  /* The two reasons that return ABOVE the planner must not be described as
     having planned anything — the old comment in PostEditor claimed they did. */
  const tenantAt = serverWorker.indexOf('moreThanOneBusiness(db)');
  const lockAt = serverWorker.indexOf("report.reason = 'ריצה קודמת עדיין פועלת'");
  assert.ok(tenantAt > 0 && lockAt > 0, 'both pre-planning refusals exist');
  assert.ok(tenantAt < planAt && lockAt < planAt, 'and both really do return before the planner runs');

  /* COMMENT-STRIPPED, the way schedule-readout.test.ts reads its two screens:
     the note explaining this fix quotes the very sentence being counted, and a
     test that cannot tell code from the prose about it is counting prose. */
  const editor = readFileSync(new URL('../../src/components/social/PostEditor.tsx', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1 ');
  assert.ok(/const remedy = r\.resumable$/m.test(editor) || /const remedy = r\.resumable\s/.test(editor), 'the launch screen branches its advice on that flag');
  /* Counted rather than sliced. The slice this used to take was anchored on a
     literal \n, which never matches on the Windows runner that builds the
     installer — package.test.ts's own meta-guard caught it. The claim is
     simpler stated as a count anyway: the sentence exists once, on the
     resumable arm, and nowhere else. */
  assert.equal(
    (editor.match(/לחצו "המשך" בראש הדף/g) ?? []).length,
    1,
    'the "press המשך" sentence appears exactly once — a second copy would be the dead button back on a reason it cannot fix',
  );
  assert.ok(
    /r\.resumable\s*\?\s*'לחצו "המשך" בראש הדף/.test(editor),
    'and that one copy is on the resumable arm',
  );
  /*
   * ─── 18.12.2026 · THE SAME CLAIM, ON A SHARPER SPLIT ────────────────
   *
   *   "כל פעם שאני מפרסם פוסט זה שולח לי את ההתראה הירוקה למרות שהפוסט
   *    יוצא."
   *
   * The sentence this used to pin — "הסבב נשמר. הקבוצות נכנסות לתור…" —
   * was true and it was shaped like a fault, because it was printed with
   * the ROUTE'S OWN REASON beside it over a round already on its way out.
   * `resumable` was the wrong flag to branch the HEADLINE on: it answers
   * "would a button help", and two of the three non-resumable reasons do
   * not hold the groups at all.
   *
   * So the split moved to holdsGroups, and the claim moved with it. It is
   * the same claim: where the PC is still publishing, the screen says so
   * and does not print the route's internals; where it is NOT — paused, or
   * Meta's freeze — the reason is still the message.
   */
  assert.ok(/if \(!r\.holdsGroups\)/.test(editor), 'the launch screen branches its HEADLINE on whether the groups are actually held');
  assert.ok(
    /הסבב יצא לדרך\. הקבוצות מתפרסמות מהמחשב\./.test(editor),
    'the reasons that do not hold the groups say what is actually true: the round is on its way and the PC takes it from here',
  );
  assert.ok(
    !/'success'[\s\S]{0,120}r\.reason/.test(editor),
    'and the route\u2019s internal reason is NOT printed on that arm \u2014 it is unactionable to an owner and reads as a fault',
  );
  assert.ok(
    !/פורסם בהצלחה/.test(editor),
    'nor does it claim a publication: at this moment createSchedule has written the round and nothing has gone out yet',
  );

  // 2. The planner takes its client, so the process that is actually running
  //    (the owner's PC worker) can do the planning. GitHub registers a
  //    `schedule:` workflow only from the default branch, so the 5-minute tick
  //    in .github/workflows/social-cron.yml never fires on this deployment.
  assert.ok(!plan.includes('server-only'), 'the planner must be usable outside the Next.js server');
  assert.ok(!plan.includes('serviceDb'), 'the planner must not reach for the service-role client itself');
  assert.ok(serverPlanner.includes('serviceDb()'), 'the server still plans with the service-role client');
  assert.ok(localWorker.includes("from '@/lib/social/plan'"), 'the local worker must run the same planner');
  const planFn = localWorker.slice(localWorker.indexOf('async function plan('), localWorker.indexOf('function idle('));
  assert.ok(planFn.includes('await planQueue('), 'the local worker must actually call the planner');
  assert.ok(planFn.includes('catch'), 'a failed plan must never take the publishing loop down');

  // 3. ...and it plans before its own pause check, for the same reason.
  const tick = localWorker.slice(localWorker.indexOf('async function tick('), localWorker.indexOf('async function plan('));
  const localPlanAt = tick.indexOf('await plan(state)');
  const localPauseAt = tick.indexOf('if (control.paused)');
  assert.ok(localPlanAt > 0 && localPauseAt > 0, 'the local worker must both plan and honour the pause switch');
  assert.ok(localPlanAt < localPauseAt, 'the local worker must plan even while the queue is paused');

  // 4. ...and a stopped campaign stays stopped. The two writes race: "עצור"
  //    cancels what is waiting while a planner run that already read the
  //    schedules is still inserting, and the campaign comes back with a queue
  //    and a countdown to a publication that would only be skipped.
  assert.ok(plan.includes('async function stoppedCampaigns'), 'planning must know which campaigns were stopped');
  assert.ok(plan.includes("eq('status', 'archived')"), 'a stopped campaign is an archived one');
  assert.equal(
    (plan.match(/stopped\.has\(post\.campaign_id\)/g) ?? []).length,
    2,
    'both planner branches must refuse to plan for a stopped campaign',
  );
  const sweep = plan.slice(plan.indexOf('async function stoppedCampaigns'), plan.indexOf('async function planDrip'));
  assert.ok(sweep.includes("'skipped'"), 'rows that slipped through must be cancelled, not left counting down');
  assert.ok(!sweep.includes("'published'"), 'the sweep must never touch what already went out');
  assert.ok(!sweep.includes("'paused',\n") || sweep.includes("'paused'"), 'sweep status list is explicit');

  /*
   * A ROUND THAT COULD NOT BE WRITTEN IS NOT A ROUND THAT WAS PLANNED.
   *
   * "למה הסבב לא יצא? תזמנתי לפרסום." His round was planned at 04:51 while the
   * machine briefly could not reach the database. Every insert came back
   * `TypeError: fetch failed`, nothing reached the queue — and the planner then
   * stamped the schedule `planned_until` and switched it off exactly as if it
   * had succeeded. planQueue reads `active = true` only, so the round was
   * unreachable from that moment: it would never publish, never retry, and the
   * only trace was one red line in a log he had to go looking for.
   *
   * Both planner branches have to survive this, because both retire a schedule
   * and a drip retires it permanently on its first pass.
   */
  assert.equal(
    (plan.match(/let failed = 0;/g) ?? []).length,
    2,
    'both planner branches count the slots they could not write — the recurring one and the drip',
  );
  /*
   * PINNED AT 2 UNTIL EACH BRANCH GREW A SECOND WRITE — recycling a slot a
   * cancelled publication had tombstoned (recycleTombstonedSlot in plan.ts).
   * That write can fail for the same reasons the insert can, and it counts for
   * the same reason: a schedule must not be retired as if it had succeeded.
   *
   * So the rule is asserted as a RELATION, which is what it always was in
   * words: every increment of `failed` sits beside a plan_failed line, and
   * every plan_failed line increments `failed`. A count would have to be
   * re-counted on the next branch; this does not, and it still fails on the
   * thing it is guarding — a write whose failure is logged but not counted,
   * or counted but not logged.
   */
  const counted = (plan.match(/failed \+= 1;/g) ?? []).length;
  const logged = (plan.match(/await note\('error', 'plan_failed'/g) ?? []).length;
  assert.ok(counted >= 2, `each planner branch still counts what it could not write — found ${counted}`);
  assert.equal(logged, counted, 'and every increment sits beside a plan_failed line, with none of either on its own');
  assert.equal(
    (plan.match(/if \(failed\) \{/g) ?? []).length,
    2,
    'THE FIX: each branch bails out before retiring the schedule when anything failed',
  );

  /* The retirement in each branch must sit AFTER that bail-out. A guard that
     runs after the stamp is a guard that does nothing. */
  /*
   * Anchored on the call, which now carries the per-schedule count it needs to
   * stay quiet — first on a pass that planned nothing (noteDropped's own
   * guard), and now on a pass that only REFILLED one, which is what a repeating
   * round does every minute. The claim below is unchanged: the bail-out must
   * sit before the stamp.
   *
   * RE-POINTED, NOT DELETED, for the third time in this suite. The anchor is a
   * literal, so it goes stale whenever that line is edited — and an anchor that
   * misses makes `slice(-1)` of the file, which fails this assertion for a
   * reason that has nothing to do with what it checks. The indexOf is asserted
   * below so the next miss says so plainly instead.
   */
  const repeatAnchor = 'await noteDropped(db, note, schedule.id, dropped, plannedAhead ? 0 : made);';
  assert.ok(plan.includes(repeatAnchor), 'the noteDropped anchor still exists — a missed anchor fails the NEXT assertion for the wrong reason');
  const repeatTail = plan.slice(plan.indexOf(repeatAnchor));
  const repeatGuard = repeatTail.indexOf('if (failed) {');
  const repeatStamp = repeatTail.indexOf("update({ planned_until: until.toISOString() })");
  assert.ok(repeatGuard >= 0 && repeatStamp >= 0 && repeatGuard < repeatStamp, 'the recurring branch checks before it stamps');

  const dripTail = plan.slice(plan.indexOf('async function planDrip'));
  const dripGuard = dripTail.indexOf('if (failed) {');
  const dripStamp = dripTail.indexOf("update({ planned_until: last.toISOString(), active: false })");
  assert.ok(dripGuard >= 0 && dripStamp >= 0 && dripGuard < dripStamp, 'and so does the drip, which retires for good');

  /*
   * AND THE ROUNDS IT ALREADY BURIED. The fix above is forward-only; his was
   * already off. The revival is deliberately narrow — see its own comment —
   * and the two conditions that stop it looping are the ones worth pinning.
   */
  const revive = plan.slice(plan.indexOf('async function revivePlanFailures'), plan.indexOf('export async function planQueue'));
  assert.ok(plan.includes('await revivePlanFailures(db, note);'), 'the planner revives buried rounds before it reads the list');
  assert.ok(revive.includes("eq('event', 'plan_failed')"), 'only a round a FAILURE switched off is revived');
  /*
   * `at`, AND THE PIN ITSELF IS WHY THIS SURVIVED. It read created_at — the
   * column social_activity_log does not have (it is the one table in the
   * schema whose timestamp is `at`). So the query returned 42703, the caller
   * destructured only `data`, and the whole revive returned before touching a
   * schedule: the self-healing never ran once, and this assertion passed on
   * every run because it was pinning the typo.
   */
  assert.ok(revive.includes("gte('at', week)"), 'and only a recent one, so this cannot run for ever');
  /* Comments stripped: the fix carries a note naming the old column, and a
     raw search matched its own explanation. */
  assert.ok(!revive.replace(/\/\*[\s\S]*?\*\//g, '').includes('created_at'), 'against the column that table actually has');
  assert.ok(revive.includes('if (count) continue;'), 'a round that managed to queue anything is left alone — which is what stops it looping');
  assert.ok(revive.includes("update({ active: true, planned_until: null })"), 'and reviving means both: back on the list, and not already planned');
  assert.ok(!revive.includes('.delete()'), 'nothing is deleted to revive a round');

  console.log('planner-reachability tests OK');
}

/* ------------------------------- a weekly occasion is spread, not stacked */
{
  const planSrc = readFileSync(new URL('../../src/lib/social/plan.ts', import.meta.url), 'utf8');
  const pickerSrc = readFileSync(new URL('../../src/components/social/SchedulePicker.tsx', import.meta.url), 'utf8');

  /*
   * slotsFor() returns OCCASIONS — "Sunday 09:00" — and the planner used to
   * stamp every target with that one instant. rules.ts then held each group
   * publication until minGap + groupMinGap had passed, so of 28 rows one went
   * out and 27 were deferred until MAX_DEFERRALS skipped them. A weekly
   * campaign was built to lose almost everything it scheduled.
   */
  /*
   * AND THAT INSTANT MUST BE INSIDE THE CAMPAIGN'S OWN WINDOW.
   *
   * It was `staggerAt(rawSlot, targetIndex, spacingSeconds)` — the occasion
   * plus the spacing, and nothing more. On a 218-group round at 65 minutes
   * that walks nine days straight through every night, so rows were stamped
   * 02:40, 03:45, 04:50 on a campaign that publishes 08:00–22:00. rules.ts
   * deferred them correctly and dropped nothing, but the COLUMN then said
   * something the machine would not do — and every screen, countdown and
   * "הבא בתור" in this product reads that column. The owner's dashboard duly
   * reported 217 publications "באיחור" that were not late at all.
   *
   * windowedStagger() is the same interval, rolled onto the first instant the
   * campaign permits and cascading so a rolled block lands 08:00, 08:01,
   * 08:02 … rather than all on the opening minute (which the unique
   * (schedule, target, scheduled_at) index would reject, silently shrinking
   * the round). Proved as arithmetic in worker/test/projection.test.ts.
   */
  /*
   * RE-POINTED, AND THE RULE GOT STRONGER RATHER THAN WEAKER.
   *
   * The needle held `schedule.target_ids.length` — the list AS STORED. A
   * schedule's target_ids is a plain uuid[] with no foreign key, so it keeps
   * every group the owner has ever deleted; social_queue.target_id has one,
   * so each of those is refused by the database when the planner tries to
   * write it. Measured on the owner's live database on 05/11: seven deleted
   * groups in a round of 252 meant 252 slots planned and seven publications
   * lost to a foreign-key error once a minute, for ever.
   *
   * Counting off the groups that still exist is the same rule applied to the
   * right set — "silently shrinking the round", in the words of the comment
   * above, is precisely what the stored list was causing. The instants are
   * still one per target, still cascaded, still inside the campaign window.
   * worker/test/deleted-groups.test.ts holds the filtering itself, and the
   * negative that no loop may walk the stored list again.
   */
  assert.ok(
    planSrc.includes('windowedStagger(slot, targetIds.length, stampGapSeconds, campaignSchedule)'),
    'the planner must give each target its own instant inside an occasion, and inside the campaign window',
  );
  assert.ok(
    planSrc.includes('const presentTargets = listedTargets.filter((id) => live.has(id));'),
    'and those targets are the ones that still exist — a deleted group cannot be given an instant the database will refuse',
  );
  /*
   * AND IT STAMPS AT THE LATER OF THE TWO GATES.
   *
   * `spacingSeconds` is the ACCOUNT floor alone. Once that floor comes down to
   * thirty seconds, a campaign still asking for ten minutes had its rows
   * stamped thirty seconds apart and then every one of them deferred by
   * rules.ts — the column promising an instant the queue would never use.
   */
  assert.ok(
    planSrc.includes('const stampGapSeconds = Math.max('),
    'and it stamps at the later of the account floor and the campaign\u2019s own gap',
  );
  /* Comments stripped: the fix carries a note naming the call it replaced, and
     a raw search matched its own explanation. */
  const planCode = planSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/staggerAt\(/.test(planCode), 'and it must not keep the window-blind stagger beside it — two stampers is how the column drifts');
  assert.ok(planSrc.includes('async function campaignWindow'), 'the window must be read from the campaign row rules.ts reads, not invented');
  assert.ok(planSrc.includes('async function enforcedSpacing'), 'the spacing must be read from the settings rules.ts enforces, not invented');
  /*
   * AND IT MUST ASK THE ONE FUNCTION, not add the columns up again.
   *
   * This used to require the literal `minGapMinutes … groupMinGapMinutes` sum
   * in plan.ts, which is what the planner did — and that hand-rolled copy of
   * the rule is exactly what broke when seconds arrived: rules.ts read a
   * thirty-second floor while the planner, knowing only about minutes,
   * rounded it to sixty and wrote every row a full minute apart. The engine
   * was then never even asked to publish faster than one a minute. One
   * function decides what the pair means; everyone else calls it.
   */
  assert.ok(planSrc.includes('accountGapSeconds(limits, browser, true)'), 'the planner must take the floor from accountGapSeconds, not add the two columns up itself');
  assert.ok(!/minGapMinutes[\s\S]{0,120}groupMinGapMinutes/.test(planSrc), 'and it must NOT keep its own copy of that sum — two copies is how the unit drifted');

  // And the preview must do the same arithmetic, or it shows a schedule the
  // planner will not write — the lie this codebase keeps having to re-close.
  // THE WINDOW IS PART OF THAT ARITHMETIC NOW, which is the second time this
  // has had to be said: teaching the planner about the window and not the
  // preview re-opens the identical fault one layer along, with the sheet
  // promising 19:00–20:49 for a Saturday round whose rows land on Sunday.
  assert.ok(pickerSrc.includes('windowedSlots(slots, count, spacingSeconds, publishWindow)'), 'the schedule preview must stagger the way the planner does, window included');
  const pickerCode = pickerSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/staggeredSlots\(/.test(pickerCode), 'and must not keep the window-blind version beside it');
  assert.ok(pickerSrc.includes('spacingSeconds?: number'), 'the picker must be told the real spacing, in the unit the planner uses');
  assert.ok(pickerSrc.includes('publishWindow?: CampaignSchedule | null;'), 'and the window it has to respect');
  const editorWindow = readFileSync(new URL('../../src/components/social/PostEditor.tsx', import.meta.url), 'utf8');
  assert.ok(/publishWindow = useMemo\(\(\) => \(campaign \? readSchedule\(campaign\) : null\)/.test(editorWindow), 'the pre-launch sheet reads the window off the campaign it is launching');
  assert.ok(editorWindow.includes('publishWindow={publishWindow}'), 'and hands the picker the same one it built its own plan with');

  // The arithmetic itself, executed — in SECONDS now.
  const base = new Date('2026-09-20T06:00:00Z');
  const spread = staggeredSlots([base], 28, 65 * 60);
  assert.equal(spread.length, 28, '28 targets produce 28 publications');
  assert.equal(spread[0].getTime(), base.getTime(), 'the first keeps the chosen time');
  for (let i = 1; i < spread.length; i += 1) {
    assert.equal(spread[i].getTime() - spread[i - 1].getTime(), 65 * 60_000, `row ${i} must sit exactly one gap after the one before it`);
  }

  /*
   * THE THIRTY-SECOND CASE, which is the whole reason the unit changed.
   *
   * "בהפרש פרסום בין פוסט לפוסט תעשה אופציה של 30 40 50 שניות." Under the old
   * minutes this was unrepresentable: 30 rounded to 0 (no stagger at all, the
   * whole campaign on one instant) or to 1 (sixty seconds apart, twice the
   * gap he chose). Both are wrong and neither could be fixed in the engine,
   * because the ROWS were already in the wrong places.
   */
  const fast = staggeredSlots([base], 4, 30);
  assert.equal(fast[1].getTime() - fast[0].getTime(), 30_000, 'a thirty-second floor puts the rows thirty seconds apart');
  assert.equal(fast[3].getTime() - fast[0].getTime(), 90_000, 'and four of them span a minute and a half, not four minutes');
  // Zero spacing must stay stacked rather than silently inventing a gap.
  assert.equal(staggeredSlots([base], 3, 0).every((d) => d.getTime() === base.getTime()), true, 'no spacing means no stagger');

  // And the preview the owner confirms on must carry the same spacing. The
  // pre-launch sheet renders the SAME SchedulePlanPreview as the picker, so a
  // plan built without it shows 28 publications at 09:00 for a schedule the
  // planner spreads across a day and a half — the lie at the last moment
  // before they commit.
  const editorSrc = readFileSync(new URL('../../src/components/social/PostEditor.tsx', import.meta.url), 'utf8');
  assert.ok(/planFor\(schedule, selectedObjects\.length, new Date\(\), spacingSeconds, publishWindow\)/.test(editorSrc),
    'the pre-launch plan must be built with the real spacing and the real window');
  assert.ok(editorSrc.includes('spacingSeconds={spacingSeconds}'), 'the picker and the review must share one spacing value');
  assert.ok(editorSrc.includes('accountGapSeconds(limits, browser, true)'), 'and it must come from the one function, not be added up here as well');

  console.log('weekly-stagger tests OK');
}

/* ------------------------------ every launch belongs to a run */
{
  const clientSrc = readFileSync(new URL('../../src/lib/social/client.ts', import.meta.url), 'utf8');
  const editorSrc = readFileSync(new URL('../../src/components/social/PostEditor.tsx', import.meta.url), 'utf8');
  const librarySrc = readFileSync(new URL('../../src/lib/social/library.ts', import.meta.url), 'utf8');

  /*
   * A run is what "pause this" and "stop this" act on and what the dashboard's
   * progress card is scoped by. Quick publish opened one; scheduling from the
   * editor did not, so a weekly schedule set up there queued rows with
   * campaign_id null and the owner found "סבבי פרסום" empty while the
   * publications were real. Both paths go through one helper now.
   */
  assert.ok(clientSrc.includes('export async function ensureRunForPost'), 'there must be one place a run is opened');
  assert.ok(editorSrc.includes('await ensureRunForPost('), 'scheduling from the editor must attach its launch to a run');
  assert.ok(librarySrc.includes('await ensureRunForPost('), 'quick publish must use the same helper, not its own copy');

  // A stopped run is finished: the next launch opens a fresh one, so the
  // counter starts at zero instead of carrying a closed round's totals.
  const helper = clientSrc.slice(clientSrc.indexOf('export async function ensureRunForPost'), clientSrc.indexOf('export async function deleteCampaign'));
  assert.ok(helper.includes("status !== 'archived'"), 'a stopped run must not be reused');
  assert.ok(helper.includes("update({ campaign_id:"), 'the post must be attached to the run it just opened');

  /*
   * plan.ts stamps campaign_id from the post when a row is CREATED, so rows
   * queued before the post had a run keep null for ever — they publish on time
   * and stay invisible on the screen built to watch them. Opening a run adopts
   * them. Only orphans, and only unfinished ones: a row from an earlier run is
   * that run's history.
   */
  assert.ok(helper.includes("is('campaign_id', null)"), 'only orphaned rows may be adopted, never another run\'s');
  assert.ok(helper.includes('OPEN_STATUSES'), 'only unfinished rows may be adopted — published history does not move');
  assert.ok(!/\.in\('status', TERMINAL/.test(helper), 'a terminal row is never re-homed');

  console.log('run-attachment tests OK');
}

/* --------------------------------------- the PC worker cannot go stale quietly */
{
  const launcher = readFileSync(new URL('../../start-worker.cmd', import.meta.url), 'utf8');
  const localWorker = readFileSync(new URL('../social-worker.ts', import.meta.url), 'utf8');
  const card = readFileSync(new URL('../../src/components/social/BrowserStatusCard.tsx', import.meta.url), 'utf8');

  /*
   * A worker on an older build heartbeats, shows a green light and publishes —
   * just without whatever was fixed. It happened: the launcher was started
   * without running update-social.cmd first, and the only evidence was a
   * version number in a line of terminal output.
   */

  // 1. Starting the worker updates it, so there is no second step to forget.
  const update = launcher.slice(launcher.indexOf(':update'), launcher.indexOf(':deps'));
  assert.ok(update.includes('git pull --ff-only'), 'the launcher must pull before it starts the worker');
  assert.ok(update.includes('git stash push'), 'a tracked file the dev server rewrote must not block the pull');
  assert.ok(update.includes('goto updatefailed'), 'a failed update must be handled, not ignored');
  assert.ok(
    /:updatefailed[\s\S]*?goto version/.test(launcher),
    'a failed update must fall through to starting the worker — stale code beats no publishing',
  );
  assert.ok(!/:updatefailed[\s\S]*?exit \/b 1/.test(launcher.slice(launcher.indexOf(':updatefailed'), launcher.indexOf(':version'))),
    'a failed update must never abort the launcher');

  // 2. Both sides read one version, so the comparison cannot drift.
  assert.ok(localWorker.includes("from '@/lib/social/worker-version'"), 'the worker must report the shared version');
  assert.ok(localWorker.includes('const VERSION = WORKER_VERSION'), 'the worker must not keep its own copy of the number');
  assert.ok(card.includes("from '@/lib/social/worker-version'"), 'the dashboard must compare against the same constant');
  assert.ok(card.includes('worker.version !== WORKER_VERSION'), 'the dashboard must notice an out-of-date worker');

  // 3. One worker per name. Two windows share the social_workers row (the upsert
  //    is by name, so both get the same id), the heartbeat and the Chrome
  //    profile: the second one's releaseProfile() kills a Chrome that is
  //    mid-publish, and the crash sweep then moves that job to needs_attention.
  const guard = localWorker.slice(localWorker.indexOf('async function main('), localWorker.indexOf('.upsert('));
  assert.ok(guard.includes("eq('name', env.workerName)"), 'startup must look for a worker already running under this name');
  assert.ok(guard.includes('LIVE_WORKER_MS'), 'liveness must be judged by how recently it heartbeat, not by status alone');
  assert.ok(guard.includes('EXIT_ALREADY_RUNNING'), 'a second instance must stand down with its own exit code');
  assert.ok(
    localWorker.indexOf('process.exit(EXIT_ALREADY_RUNNING)') < localWorker.indexOf('.upsert('),
    'it must stand down BEFORE claiming the row, the profile or the in-flight job',
  );
  // The launcher must not restart it: nothing is broken, and a restart loop
  // would only fight the window that is publishing.
  assert.ok(/if "%EXITCODE%"=="3" goto alreadyrunning/.test(launcher), 'the launcher must recognise the stand-down exit code');
  assert.ok(/set EXITCODE=%errorlevel%/.test(launcher), 'errorlevel must be captured before any for /f resets it');
  // ...and its restart delay must outlast the liveness window, or a worker that
  // really did crash gets mistaken for the window that is still open.
  const liveMs = Number(/const LIVE_WORKER_MS = ([\d_]+)/.exec(localWorker)?.[1].replace(/_/g, '') ?? 0);
  /* Matched on the wait itself rather than on what follows it: the crash
     restart now goes through :update rather than straight to :run, and the
     rule being protected is about the DELAY, not about where it lands. */
  const restartSec = Number(/timeout \/t (\d+) >nul/.exec(launcher)?.[1] ?? 0);
  assert.ok(liveMs > 0 && restartSec > 0, 'both the liveness window and the restart delay must be readable');
  assert.ok(restartSec * 1000 > liveMs, `restart delay (${restartSec}s) must outlast the liveness window (${liveMs}ms)`);

  /*
   * THE MACHINE UPDATES ITSELF, because the owner is not standing next to it.
   *
   * Every fix that lives in worker/ has to reach the machine that publishes,
   * and reaching it meant a person walking over, closing a window and opening
   * it again. This was asked for from a phone, away from the computer, which
   * is exactly the case it has to survive: the fix pushed, the machine
   * running, and no way for the two to meet.
   *
   * start-worker.cmd already pulled and installed on every start. The only
   * missing piece was a reason to start — so the worker stands down with an
   * exit code and the launcher does what it already knew how to do.
   */
  assert.ok(/const EXIT_UPDATE = 4;/.test(localWorker), 'a newer version is a reason to exit, with its own code');
  assert.ok(/if "%EXITCODE%"=="4" goto updaterestart/.test(launcher), 'and the launcher catches exactly that code');
  /* Back to the update step, never to :run — :run would start the SAME code,
     which would stand down again, forever. */
  assert.ok(/:updaterestart[\s\S]{0,200}goto update/.test(launcher), 'a restart for an update goes through the pull, not around it');
  assert.ok(/:updaterestart[\s\S]{0,200}set FAILS=0/.test(launcher), 'and a planned restart is not counted as a crash');
  /*
   * AND EVERY OTHER RESTART PULLS TOO.
   *
   * The worker only checks for a newer version from 3.12 onward, so a machine
   * running anything older has no way to ever get it — the code that does the
   * updating is the code that is missing. That dead end is reachable only by
   * walking to the machine, which is the thing this whole mechanism exists to
   * avoid. Pulling on every exit — a crash, a timeout, a reboot — closes it.
   */
  /* The DELAY itself is not this claim's business — it is asserted a few lines
     above, against LIVE_WORKER_MS, and it moved to 60s on 30.12.2026 when the
     pulse slowed. Pinning the number here made an unrelated change look like a
     broken ordering rule. The order is what matters: wait, THEN pull. */
  assert.ok(/timeout \/t \d+ >nul[\s\S]{0,900}goto update/.test(launcher), 'a crash restart pulls before it starts again');
  /* But a restart must not pass through :ready, which zeroes the failure
     counter — :giveup could then never be reached and a worker crashing in a
     loop would restart for ever instead of saying what is wrong. */
  assert.ok(/if "%RESTART%"=="1" goto run/.test(launcher), 'and a restart skips the step that resets the crash counter');
  /*
   * NEVER MID-PUBLISH. Called from the idle branch, after the queue came back
   * empty, and currentJob is checked again anyway — the cost of being wrong is
   * a post that exists on Facebook with no record of it here.
   */
  /*
   * A SET AND A LANE LIST, because there can now be more than one lane — and
   * then the DATABASE, because the cost of being wrong is a post that exists
   * on Facebook with no record of it here, and that is too expensive to rest
   * on in-memory state surviving correctly.
   */
  assert.ok(
    /if \(state\.currentJobs\.size \|\| state\.lanes\.some\(\(l\) => !l\.done\)\) return;/.test(localWorker),
    'it never restarts while a post is going out',
  );
  assert.ok(
    /\.in\('status', \['publishing', 'awaiting_confirmation'\]\);[\s\S]{0,120}?if \(\(count \?\? 0\) > 0\) return;/.test(localWorker),
    'and it asks the queue too, not only its own memory',
  );
  /* The slot is released on every exit path, including the ones that throw: a
     row never deleted from the SET pins updates off for the life of the
     process, which a single overwritable slot used to hide. */
  assert.ok(
    /\} finally \{[\s\S]{0,400}?state\.currentJobs\.delete\(item\.id\);/.test(localWorker),
    'and a lane always releases its row, however it leaves',
  );
  /* …and the admission mutex with it. A lane that threw between the claim and
     the browser would otherwise wedge every other lane behind it for the life
     of the process, which is worse than the bug this whole change fixes. */
  assert.ok(
    /\} finally \{[\s\S]{0,400}?release\(\);/.test(localWorker),
    'and it always releases the admission section too',
  );
  /*
   * THE IDLE BRANCH, AND WHAT MAY RUN INSIDE IT.
   *
   * It is entered two ways — the queue came back empty, or a row is due but
   * the spacing gap is still far off — and both are windows in which the one
   * browser is free. What goes in them has to be bounded, because these chores
   * hold that browser for tens of seconds each and a publication cannot wait.
   *
   * THE GUARD USED TO BE `anyDue`: "is a row due at this instant". It is gone,
   * and it must stay gone. Ten seconds after a post goes out, with the next
   * scheduled for the top of the minute, nothing is due at this instant — so a
   * chore started, ran for minutes, and the next post's turn passed underneath
   * it. On the owner's queue, set to one post a minute, that was every slot:
   *
   *   "אני בא לפרסם סבב פוסטים, במקום זה הוא מפרסם תגובה על הפוסט שכבר פירסמתי"
   *
   * The question is now how long until the next publication, and each chore
   * must fit inside the answer. worker/test/chore-window.test.ts runs that
   * arithmetic case by case; these assertions are about the loop using it.
   */
  assert.ok(
    !/\banyDue\b/.test(localWorker.replace(/\/\*[\s\S]*?\*\//g, '')),
    'the "is anything due right now" guard must not come back — it cannot see a post that is ten seconds away',
  );
  const idleAt = localWorker.indexOf('const chores: {');
  const restartAt = localWorker.indexOf('await restartIfUpdated(state);');
  assert.ok(idleAt > 0, 'the idle chores are a list with a declared cost each');
  assert.ok(restartAt > idleAt, 'and the update check is the last of them');
  assert.ok(
    /const room = await roomForChores\(db, state, gate\);[\s\S]{0,600}?if \(!choreFits\(room, chore\.needs\)\)/.test(localWorker),
    'the room is measured fresh before every chore — the one before it may have taken the whole window',
  );
  assert.ok(
    /if \(room <= 0\) return;/.test(localWorker),
    'and once a publication is at the door the loop stops looking at chores entirely',
  );
  assert.ok(
    /choreFits\(await roomForChores\(db, state, gate\), CHORE_NEEDS_MS\.restart\)/.test(localWorker),
    'the update check carries its own budget — stopping and restarting the program must never land on a publication',
  );
  /*
   * THE COMMENTS GO FIRST among them, and that ordering is load-bearing.
   *
   * resolveAddresses opens a group page and scrolls it ten times. Standing in
   * front of the comments it took every window there was: the loop then found
   * the next row due, returned, and the comments were never reached. The owner
   * pressed the button and watched nothing happen for hours.
   */
  assert.ok(
    localWorker.indexOf('{ run: runCampaignComments') > 0 &&
      localWorker.indexOf('{ run: runCampaignComments') < localWorker.indexOf('{ run: resolveAddresses'),
    'the thing the owner asked for goes before the housekeeping',
  );
  /*
   * AND THE EXPENSIVE HALF OF IT WAITS FOR A BIGGER WINDOW. A comment on a
   * post whose address is stored is a page load; one on a post whose address
   * is not has to hunt three pages of a group. Budgeting them the same would
   * let one old row take four minutes out of a queue running at one a minute.
   */
  assert.ok(
    /choreFits\(roomMs, CHORE_NEEDS_MS\.commentHunt\)/.test(localWorker),
    'a comment that has to hunt for its post only starts when there is room for minutes of it',
  );
  /* Behind, not merely different: a checkout that has drifted ahead would
     otherwise restart in a loop it could never get out of. */
  const selfUpdate = readFileSync(new URL('../self-update.ts', import.meta.url), 'utf8');
  assert.ok(/merge-base', '--is-ancestor'/.test(selfUpdate), 'only a checkout that is BEHIND restarts');
  /* No internet still means carry on publishing — every failure path returns
     ready:false rather than throwing, because not publishing is worse than
     publishing yesterday's build. */
  assert.ok(!/throw /.test(selfUpdate), 'a failed check never takes the worker down with it');
  for (const path of selfUpdate.split('return {').slice(1)) {
    assert.ok(/ready: (true|false)/.test(path.slice(0, 120)), 'every exit says plainly whether to restart');
  }
  /*
   * AND IT SAYS WHY IT COULD NOT TELL.
   *
   * A boolean made "the check failed" and "nothing to install" the same
   * answer, so a machine whose GitHub access had expired ran old code for as
   * long as nobody compared two version numbers by hand. The owner paid for
   * that twice: the screen said "גרסה ישנה" and the reason existed nowhere.
   */
  assert.ok(/problem: string;/.test(selfUpdate), 'a check that cannot run says so');
  for (const stop of ['לא מחוברת לענף מרוחק', 'לא הצליח להתחבר ל-GitHub', 'שונתה ידנית']) {
    assert.ok(selfUpdate.includes(stop), `${stop} is a different thing to do next, and says which`);
  }
  assert.ok(/'worker_update_blocked'/.test(localWorker), 'and it reaches the dashboard, not only the terminal');
  /* Once per reason, never once per tick: this runs every ten minutes for as
     long as the machine is on. */
  assert.ok(/if \(state\.updateProblem !== check\.problem\)/.test(localWorker), 'said once per reason, not once per check');
  /*
   * The screen no longer tells them to go and do it by hand as the first move
   * — AND IT NO LONGER NAMES A FILE AT ALL.
   *
   * This used to match the literal phrase "מתקינה אותה בעצמה", which pinned
   * the wording rather than the promise. The notice has since had to change,
   * because it was describing only the GIT-CHECKOUT path to everybody: a
   * ten-minute check that on a packaged copy is an hour, and a fallback that
   * named start-worker.cmd — a file a customer's machine does not contain.
   * So the claim is now the invariant instead of the sentence: it says the
   * program handles it, and it asks nothing of the reader.
   */
  {
    const notice = card.slice(card.indexOf('{stale && ('), card.indexOf('{needsHuman && ('));
    assert.ok(notice.length > 100, 'the stale-version notice was located');
    assert.ok(/בעצמה/.test(notice), 'the stale-version notice describes a wait, not a chore');
    assert.ok(/אין צורך לגעת במחשב/.test(notice), 'and says so in as many words');
    assert.ok(!/start-worker\.cmd/.test(notice), 'and names no file — on a customer\u2019s machine there is none');
    assert.ok(!/עשר דקות/.test(notice), 'and promises no ten-minute check, which was never the packaged path\u2019s figure');
  }

  console.log('worker-freshness tests OK');
}

/* ------------------------------- the queue tuner is reachable from both screens */
{
  /*
   * "תוסיף כאן הגדרות תור מתקדם כמו בעמוד ראשי שעישנו."
   *
   * respaceQueue is the ONLY thing in the product that re-times rows already
   * sitting in the queue, and it had exactly one way in: the dashboard's run
   * card. The campaigns screen is where a round is actually looked after, and
   * the evening this was asked for was an evening that needed precisely it —
   * 264 rows dated days ahead, holding every group through the database's
   * one-open-row-per-target index, with the only visible remedy on screen
   * being a red "אפס" that deletes them.
   */
  const card = readFileSync(new URL('../../src/components/social/CampaignCard.tsx', import.meta.url), 'utf8');
  const hero = readFileSync(new URL('../../src/components/social/LiveCampaignHero.tsx', import.meta.url), 'utf8');
  const campaignsPage = readFileSync(new URL('../../src/app/social/campaigns/page.tsx', import.meta.url), 'utf8');
  const dash = readFileSync(new URL('../../src/app/social/page.tsx', import.meta.url), 'utf8');

  /*
   * ─── AND THEN HE ASKED FOR THE BUTTON BACK OFF BOTH CARDS ───────────────
   *
   * "תמחק את הגדרות התור המתקדמות" — 02.11.2026, with his own mockup of the
   * run card attached. The paragraph above is the EARLIER instruction, kept
   * because it is why the tool is reachable from the campaigns screen at all;
   * this is the later one, and the later one wins.
   *
   * WHAT HE ASKED TO BE RID OF IS THE ROW, NOT THE TOOL, and the distinction
   * is load-bearing. respaceQueue is still the only thing in the product that
   * re-times rows already sitting in the queue — the evening it was asked for
   * was an evening with 264 rows dated days ahead, holding every group through
   * the one-open-row-per-target index, with the only other visible remedy
   * being a red "אפס" that DELETES them. Deleting the way in would answer a
   * request about a button by removing a capability.
   *
   * So: no full-width row on either card, and a working ⋯ entry on the
   * campaigns card. Both halves are asserted, because either one alone is a
   * half-done job that looks finished.
   */
  /*
   * COMMENTS STRIPPED FIRST, AND THAT IS NOT A DETAIL. The hero keeps a
   * comment saying the row was removed and why — which contains the very words
   * this check forbids, so a raw read fails on the explanation for the fix.
   * It is the fourth guard in this suite to be fooled by a sentence quoting
   * code; the others now do the same thing.
   */
  const noComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\{\/\*[\s\S]*?\*\/\}/g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1 ');
  const heroCode = noComments(hero);
  const cardCode = noComments(card);
  assert.ok(!/הגדרות תור מתקדמות/.test(heroCode), 'the dashboard run card must no longer draw the advanced-queue row — the owner asked for it gone by name');
  assert.ok(/הגדרות תור מתקדמות/.test(hero), 'and the comment explaining why it went must stay, or the next reader puts it back');
  assert.ok(
    !/\{onTune && \([\s\S]{0,400}הגדרות תור מתקדמות[\s\S]{0,200}<\/Button>/.test(cardCode),
    'nor may the campaign card draw it as a full-width button',
  );
  assert.ok(/onTune\?: \(\) => void;/.test(card), 'but the campaign card still TAKES the handler — the tool is not deleted');
  assert.ok(
    /\.\.\.\(onTune \? \[\{ label: 'הגדרות תור מתקדמות'[\s\S]{0,160}onSelect: onTune \}\] : \[\]\)/.test(cardCode),
    'and offers it as a working ⋯ entry: respaceQueue is the only thing that can re-time rows already in the queue, and a request about a button is not a request to lose that',
  );
  /* UNCONDITIONAL NOW. It used to appear only when the button did not —
     `onTune && !(schedule && onScheduleChange)` — which was right while the
     button existed and silently removes the only way in now that it does not. */
  assert.ok(
    !/onTune && !\(schedule && onScheduleChange\) \?/.test(cardCode),
    'the ⋯ entry must no longer be conditional on the button it used to replace — with the button gone that condition hides the tuner on exactly the cards that have a schedule',
  );

  /*
   * ─── AND A WAY TO DELETE A CAMPAIGN THAT HE CAN SEE ──────────────────────
   *
   * "תוסיף אופציה למחוק קמפיין מהעמוד הזה." — the owner, with a screenshot of
   * the campaigns screen and twenty-five finished campaigns on it.
   *
   * IT WAS ALREADY THERE. 'מחק קמפיין' has been the last entry of the ⋯ sheet
   * for a long time and campaigns/page.tsx hands every card an onDelete, so
   * the honest reading of his message is not "build a delete" but "I cannot
   * find the one you built". That is the second time in an hour — סבבים ביום
   * was reported missing while it sat behind "ערוך מועד" — and the fix is the
   * same shape: put the control where he is looking.
   *
   * SO BOTH MUST EXIST, and these assertions are a pair on purpose. The menu
   * entry is where every other action on this card lives and other screens
   * rely on it; the visible button is the one he will actually find. Losing
   * either is a regression, and only the first of them has ever had a test.
   */
  assert.ok(
    /\.\.\.\(onDelete \? \[\{ label: 'מחק קמפיין'[\s\S]{0,120}danger: true \}\] : \[\]\)/.test(cardCode),
    "the ⋯ sheet must keep its 'מחק קמפיין' entry — it is where the rest of this card's actions live",
  );
  /*
   * keep() AROUND IT IS NOT A LOOSENING, it is the rest of the same idea.
   * The label is one string built from our words and the customer's, so the
   * Russian dictionary answered the whole thing and a campaign he called
   * "קיץ" was announced under a translated name. keep() marks his part as
   * his; what this line still insists on is that the campaign's OWN name is
   * what gets announced. See the note on keep() in src/lib/social/i18n.ts.
   */
  assert.ok(
    /aria-label=\{`מחק את הקמפיין "\$\{keep\(campaign\.name\)\}"`\}/.test(cardCode),
    'the campaign card must draw a VISIBLE delete control, named after the campaign it would delete — twenty-six buttons all called "מחק" tell a screen reader nothing about which one it is on',
  );
  /*
   * campaign.name AND NOT `name`, which is the bug this line exists for.
   *
   * I wrote the bare `name` first and it TYPECHECKED: in a .tsx with the DOM
   * lib in scope that resolves to window.name — a string — so every card would
   * have announced 'מחק את הקמפיין ""' and tsc would never have mentioned it.
   * Nothing else in this suite can see that; it is not a type error, not a
   * render error, and not visible on screen.
   */
  assert.ok(
    !/aria-label=\{`מחק את הקמפיין "\$\{name\}"`\}/.test(cardCode),
    'the delete button is labelled with the GLOBAL `name` (window.name), not the campaign — it typechecks and announces an empty name on every card',
  );
  /*
   * AND IT COSTS NO HEIGHT. He asked for a full-width row to come OFF these
   * cards an hour ago; answering this request by putting one back would undo
   * that one. The trash shares the row the card already ends with — the
   * editor grows into what is left — so the card is exactly as tall as it
   * was. campaign-card.test.ts measures the height; this pins the shape that
   * makes the height possible, because a future edit could satisfy the
   * measurement by shrinking something else.
   */
  assert.ok(
    /<div className="mt-2\.5 flex items-stretch gap-2">[\s\S]{0,900}<ButtonLink[\s\S]{0,600}onDelete && \(/.test(cardCode),
    'the delete button must share the footer row with the editor rather than taking a row of its own — a card that grows a row here is the row the owner just asked to be rid of',
  );
  /*
   * `grow` IS THE RULE; 48px WAS A NUMBER.
   *
   * This pinned `h-12 … !min-h-12` literally, and the card's own compaction
   * brief ("לצמצם רווחים אנכיים מיותרים", 09.11.2026) took the foot to 44.
   * The thing worth protecting is that the editor STRETCHES — a fixed-width
   * button beside the trash leaves a gap at the foot — and that it still
   * clears the product's 40px tap floor. Both are asserted; the exact step on
   * the scale is not, so the next compaction does not have to come back here.
   */
  assert.ok(
    /className="h-1[012] grow !min-h-1[012]/.test(cardCode),
    'and the editor must GROW into the space the trash leaves, at h-10 or taller, or the foot of the card is a short button and a gap',
  );
  /* A SQUARE, AND OVER THE FLOOR — the two things that matter, and not the
     exact step. It was pinned at h-12 w-12 and the compaction brief took the
     foot to 44; h-11 w-11 is still square and still clears 40 in both
     directions, which is what the measured suite enforces for every control
     on this card. The regex keeps "same number twice" so a 44×36 button
     cannot slip through calling itself square. */
  assert.ok(
    /grid h-1([012]) w-1\1 shrink-0 place-items-center/.test(cardCode),
    'the trash must stay a SQUARE of at least 40px — the floor for anything a thumb presses here',
  );
  /* It opens the CONFIRMATION, never the delete. The page owns that: the card
     is handed onDelete and calls it, and removeCampaign() is what counts the
     unsent publications and asks. */
  assert.ok(
    /onClick=\{onDelete\}/.test(cardCode),
    'the trash must call the handler the page gave it — a card that deleted anything itself would bypass the confirmation that counts what is about to be cancelled',
  );
  assert.ok(
    /confirm\.ask\(\{[\s\S]{0,200}למחוק את הקמפיין\?/.test(campaignsPage),
    'and the page must still ask before deleting — the visible button makes that confirmation the only thing between a stray tap and a deleted campaign',
  );
  /*
   * AND THE CARD GOES BUSY WHILE THE DELETE RUNS.
   *
   * removeCampaign() runs under act(`del-${c.id}`): a stopCampaign, a
   * deleteCampaign and a full eight-query reload. The card's `busy` prop
   * listed pause-, resume-, dup- and open- and NOT del-, so the one control
   * that is now visible on the card stayed live through the slowest write on
   * the screen — a second tap re-opens the confirmation for a campaign that
   * is already being deleted. Every key an action on this card can start must
   * be in that list, which is what this checks rather than naming one.
   *
   * ─── 10.12.2026 · THE CARD IT ANCHORS ON IS THE TILE NOW ──────────────
   *
   *   "במסך קמפיינים תמחק את 2 הקוביות האלה אין בהם שימוש."
   *
   * The two view squares went and the expanded card with them, so this
   * sliced from `indexOf('<CampaignCard')` — which is -1 on a page that no
   * longer draws one. `slice(-1)` is the page's LAST CHARACTER, the busy
   * line came back empty, and every key failed at once: the check did not
   * find a regression, it found its own anchor missing. The rule is
   * unchanged and the card it is about is the one the screen actually
   * draws; delete is a row of its ⋯ rather than a button in its foot, and a
   * menu row that stays live through its own write is the same bug.
   */
  {
    const started = [...campaignsPage.matchAll(/act\(\s*`([a-z]+)-\$\{c\.id\}`/g)].map((m) => m[1]);
    assert.ok(started.length >= 4, `only ${started.length} per-card act() keys found — the check below would be vacuous`);
    const drawn = campaignsPage.indexOf('<CampaignTile');
    assert.ok(drawn > -1, 'the campaigns screen draws a per-campaign card to anchor this check on');
    const busyLine = busyBlockAfter(campaignsPage, drawn);
    for (const key of new Set(started)) {
      assert.ok(
        busyLine.includes(`${key}-\${c.id}`),
        `the card's busy prop does not cover act('${key}-…') — a control stays live through its own write, and delete is one tap inside that card's ⋯`,
      );
    }
  }

  for (const [where, src] of [['the dashboard', dash], ['the campaigns screen', campaignsPage]] as const) {
    /* The string alone is not a mount — a `{false && <QueueTunerSheet …>}`
       satisfies it while rendering nothing. What proves it is the sheet being
       driven by the state: open when a round is chosen, closed when not. */
    assert.ok(
      /<QueueTunerSheet\s+open=\{tuner !== null\}/.test(src),
      `${where} mounts the sheet and drives it from the chosen round, rather than merely naming it`,
    );
    assert.ok(/setTuner\(\{ campaignId/.test(src), `${where} opens it scoped to one round, not to the whole queue`);
    assert.ok(/onChanged=\{load\}/.test(src), `${where} re-reads after a re-space, or the card keeps showing the instant the tuner just replaced`);
  }

  console.log('queue-tuner reachability tests OK');
}

/* --------------------------------- turning a campaign back on is a BUTTON, and it works */
{
  /*
   * "למה במסך קמפיינים אין כפתור להדלקת קמפיינים."
   *
   * Two separate claims, and the second is the one that matters.
   *
   * (1) THE CONTROL IS ON THE CARD. 'המשך קמפיין' and 'החזר לפעילות' were
   *     rows in the ⋯ menu — which renders nothing at all until it is opened,
   *     so no measured test in this suite had ever seen them. campaign-card
   *     .test.ts hit-tests the button now; this pins that the menu does not
   *     also carry it, the way the queue tuner's row is pinned above.
   *
   * (2) THE BUTTON DOES WHAT IT SAYS. stopCampaign() writes three things —
   *     status 'archived', social_schedules.active = false for every post of
   *     the round, and every cancellable queue row swept to 'skipped'. And
   *     reopenCampaign() undoes exactly one of them; its own docstring says
   *     "it does not resurrect cancelled rows". planQueue() reads schedules
   *     WHERE active = true, so a bare status flip hands back a campaign that
   *     is live on every list and invisible to the planner for ever.
   *
   *     setCampaignRepeat() is the only thing in the product that sets
   *     social_schedules.active = true, and plan.ts retires the schedules of
   *     any campaign still marked 'archived' on its next pass. So the order
   *     is load-bearing: the status flip first, the re-arm second, or the
   *     re-arm is undone inside a minute with nothing on screen to explain
   *     it.
   */
  const card = readFileSync(new URL('../../src/components/social/CampaignCard.tsx', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../../src/app/social/campaigns/page.tsx', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../../src/lib/social/client.ts', import.meta.url), 'utf8');

  /* ---- (1) one control per view ---- */
  assert.ok(
    /\{turnOn && \([\s\S]{0,1400}turnOn\.label[\s\S]{0,120}<\/Button>/.test(card),
    'the campaign card draws the turn-it-back-on control as a button, not only as a menu row',
  );
  for (const label of ['המשך קמפיין', 'החזר לפעילות']) {
    assert.ok(card.includes(label), `the card still names "${label}" — the button reuses the menu's own words`);
    /* The menu row for the same action must be gated on the button NOT being
       drawn. Written as "the words appear after a !turnOn gate" rather than
       as a line-exact regex, so re-ordering the menu cannot silently pass. */
    /* SEARCHED INSIDE THE MENU ARRAY, not in the whole file: the same two
       words appear a few lines above in the derivation that decides which
       button to draw, and that occurrence has no gate in front of it and
       should not. */
    const menuAt = card.indexOf('const menu: MenuAction[]');
    assert.ok(menuAt > -1, 'the card no longer builds its overflow menu as one array');
    const menu = card.slice(menuAt);
    const row = menu.indexOf(`label: '${label}'`);
    assert.ok(row > -1, `the menu still declares "${label}"`);
    const before = menu.slice(Math.max(0, row - 160), row);
    assert.ok(before.includes('!turnOn'), `"${label}" is offered in the menu as well as on the card — one control per view`);
  }

  /* ---- (2) the write behind it ---- */
  assert.ok(/does not resurrect cancelled rows/.test(client), 'reopenCampaign no longer documents what it does not do');
  /* SCOPED TO stopCampaign'S OWN BODY. That exact statement appears four
     times in client.ts — deleteCampaign, archivePost, setCampaignRepeat's
     own off-branch and this one — so a whole-file search proves nothing
     about the function this guard is named after. */
  const stopAt = client.indexOf('export async function stopCampaign');
  assert.ok(stopAt > -1, 'client.ts no longer exports stopCampaign');
  const stopBody = client.slice(stopAt, client.indexOf('export async function reopenCampaign'));
  assert.ok(
    /from\('social_schedules'\)\.update\(\{ active: false \}\)/.test(stopBody),
    'stopCampaign no longer retires the schedules — the re-arm below would be pointless',
  );
  const reopenAt = page.indexOf('await reopenCampaign(');
  const rearmAt = page.indexOf('await setCampaignRepeat(campaign, repeat, schedule');
  assert.ok(reopenAt > -1, 'the campaigns page no longer re-opens a stopped campaign');
  assert.ok(rearmAt > -1, 'the campaigns page re-opens a stopped campaign without re-arming its schedule — the planner will never see it again');
  assert.ok(
    reopenAt < rearmAt,
    'the re-arm runs BEFORE the status flip — plan.ts retires the schedule of a campaign still marked archived, so it would be undone within the minute',
  );
  /* And a round that has never gone out owns no group list to copy, so the
     re-arm comes back empty and he is told to launch it rather than left
     waiting. The same answer the schedule panel already gives. */
  assert.ok(/armed\.needsLaunch > 0[\s\S]{0,400}השיקו אותו פעם אחת/.test(page), 'a reopen that could not arm anything says so, and names what to do instead');
  /* AND THE THREE WAYS IT CAN FAIL TO ARM ARE THREE DIFFERENT SENTENCES.
     setCampaignRepeat answers {armed, needsLaunch}: armed with no day chosen
     is a row that will plan nothing, needsLaunch is a round with no group
     list to copy, and 0/0 is a campaign with no post. One sentence for the
     three told the owner to launch a post he had not written. */
  for (const [what, words] of [
    ['no publishing day is chosen', 'לא נבחר אף יום פרסום'],
    ['the campaign has no post at all', 'אין בו פוסט'],
    ['the cancelled publications do not come back', 'לא חוזרים'],
  ] as const) {
    assert.ok(page.includes(words), `the reopen says nothing about ${what}`);
  }
  /* The first write lands before the second can fail, so a failure is not
     "the operation failed" and the screen may not keep the old state. */
  assert.ok(/reopened[\s\S]{0,200}החזרה היומית לא הופעלה מחדש/.test(page), 'a reopen whose re-arm threw reports total failure over a campaign that IS open');
  assert.ok(/await load\(\)\.catch\(/.test(page), 'a failed reopen leaves the card showing a state the database no longer has');

  console.log('campaign turn-on tests OK');
}

/* ------------------------------------ the queue tuner actually changes the queue */
{
  const client = readFileSync(new URL('../../src/lib/social/client.ts', import.meta.url), 'utf8');
  const sheet = readFileSync(new URL('../../src/components/social/QueueTunerSheet.tsx', import.meta.url), 'utf8');
  const hero = readFileSync(new URL('../../src/components/social/LiveCampaignHero.tsx', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../../src/app/social/page.tsx', import.meta.url), 'utf8');
  const rules = readFileSync(new URL('../../src/lib/social/rules.ts', import.meta.url), 'utf8');
  const planner = readFileSync(new URL('../../src/lib/social/plan.ts', import.meta.url), 'utf8');

  /*
   * "HOW MANY PEOPLE SAW IT" — AND THE NUMBER THAT MUST NOT BE INVENTED.
   *
   * This is the question a round is run to answer and the easiest place in the
   * product to state something untrue. Facebook publishes no reach figure for
   * a GROUP post and Meta closed the Groups API in April 2024, so the only way
   * to produce one is to add up the member counts of the groups posted to and
   * call that an audience — wrong by an order of magnitude, and precisely the
   * number a paying customer would act on.
   *
   * So the rule is: only what Facebook itself wrote on the post.
   */
  const reachCard = readFileSync(new URL('../../src/components/social/CampaignReach.tsx', import.meta.url), 'utf8');
  const metricsSrc = readFileSync(new URL('../facebook/metrics.ts', import.meta.url), 'utf8');
  const workerSrc = readFileSync(new URL('../social-worker.ts', import.meta.url), 'utf8');
  const selectorsSrc = readFileSync(new URL('../facebook/selectors.ts', import.meta.url), 'utf8');
  const reachCode = reachCard.replace(/\/\*[\s\S]*?\*\//g, '');
  const metricsCode = metricsSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(
    !/member|members|חברים|memberCount/i.test(reachCode) && !/member|חברים/i.test(metricsCode),
    'a group\'s size is not an audience and may never be presented as one',
  );
  /* The component's own name is not a claim; a figure would be. */
  assert.ok(
    !/reach|impressions|חשיפה משוערת|חשיפה פוטנציאלית/i.test(reachCode.replace(/CampaignReach/g, '')),
    'and no reach or impressions figure may appear, because none exists',
  );
  assert.ok(/פייסבוק לא מפרסמת מספר חשיפה/.test(reachCard), 'the screen says so itself, rather than leaving the gap unexplained');

  /*
   * NULL IS NOT ZERO, and this is the half that decides whether the card lies.
   * A post not read yet, a post Facebook showed no "seen by" on, and a post
   * nobody engaged with are three different facts; a 0 reports the first two
   * as the third. Sums therefore run only over rows carrying a number, and the
   * card states how many posts each total covers.
   */
  assert.ok(/typeof v === 'number'/.test(reachCard), 'a total counts only the posts that actually carry a number');
  assert.ok(/value === null \? <span/.test(reachCard), 'and an unread figure shows a dash, never a zero');
  assert.ok(/מתוך \$\{posts\}/.test(reachCard), 'saying how many publications the total is over');
  assert.ok(/seen: number \| null/.test(metricsSrc), 'the reader returns null where Facebook stated nothing');
  /*
   * A VIDEO SAYS "צפיות", NOT "נצפה על ידי" — found on the owner's own post.
   * Everything they publish is video, so matching "seen by" alone would have
   * collected nothing from their entire library while looking like it worked.
   * Kept as its own count because a play is somebody who watched and an
   * impression is a post that crossed a screen; one column for both would let
   * the card label the first as the second.
   */
  assert.ok(/viewCount:/.test(selectorsSrc) && /צפיות/.test(selectorsSrc), 'a video post reports plays, and they are read too');
  assert.ok(/views: number \| null/.test(metricsSrc), 'and kept apart from the impressions figure');
  /* The label is wrapped for translation now (`label={t('…')}`), so this
     matches the sentence rather than one spelling of the attribute. */
  assert.ok(/label=\{?t?\(?'?"?צפיות בסרטון/.test(reachCard), 'so the tile can say which of the two it is showing');
  assert.ok(
    /if \(kind !== 'ok'\) return null;/.test(metricsSrc),
    'and a login wall returns nothing at all rather than recording zeros for somebody else\'s page',
  );
  /*
   * NOTHING COLLECTS THESE ANY MORE — the owner's decision, and the right one:
   * "לא צריך לבדוק צפיות .. גם ככה לא רואים את זה בפייסבוק".
   *
   * The assertions that used to stand here pinned the COLLECTION: that it ran
   * only when nothing was due, that it went last of the chores, that it asked
   * for the biggest free window. Each was true and none of it was enough.
   * Collecting one reading meant opening a group and scrolling to find our
   * post, and repeating that across a month of publications every six hours
   * came to ~920 group page loads a day against the owner's account. They
   * filmed their monitor three times to report it.
   *
   * The reader above (worker/facebook/metrics.ts) is left exactly as it is,
   * still tested, still correct — it simply has no caller. Every number
   * already collected is still in the database and still on the screen. What
   * is asserted now is that nothing starts filling them again by accident.
   */
  assert.ok(!/syncPostMetrics/.test(workerSrc), 'no chore collects view counts');
  assert.ok(!/readPostMetrics/.test(workerSrc), 'and the reader has no caller in the worker');
  /* The card must not promise numbers that can no longer arrive. */
  assert.ok(/if \(!readAt\) return null;/.test(reachCard), 'a campaign with no readings shows no reach card at all');
  /*
   * COMMENTS STRIPPED FIRST. The card explains, in a comment, the very
   * sentence it no longer shows — so a bare search finds the explanation and
   * fails on nothing. That is the third time in this project a guard has been
   * anchored on a string that only ever appeared in prose.
   */
  const reachDrawn = reachCard.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(
    !/יופיעו כאן בקרוב/.test(reachDrawn),
    'and above all does not say more are coming — that sentence was true only while something was collecting',
  );

  /*
   * A FULL DAILY QUOTA IS "NOT TODAY". IT USED TO BE "NEVER".
   *
   * All three daily ceilings returned {action:'skip'}, and a skip FINISHES the
   * row — the publication is destroyed, not postponed. Seen on the owner's
   * machine as six identical lines in the activity log inside sixteen minutes:
   * six publications of a 28-group round deleted, one per poll, while the
   * screen said the system was running and the daily tile showed room.
   *
   * It also contradicted the product's own promise. The scheduling screen has
   * always said "מה שלא נכנס היום ממשיך מחר", so the rule was changed to match
   * the promise rather than the promise softened to match the rule.
   */
  assert.ok(
    /todayAll >= limits\.maxPerDay\)\s*\n\s*return \{ action: 'defer'/.test(rules),
    'a full global quota postpones the publication, it does not destroy it',
  );
  assert.ok(
    /todayTarget >= limits\.maxPerTargetPerDay\)\s*\n\s*return \{\s*\n?\s*action: 'defer'/.test(rules),
    'and so does a group that has had its share today',
  );
  assert.ok(
    /todayCampaign >= ctx\.browser\.maxPerCampaignPerDay\)\s*\n\s*return \{\s*\n?\s*action: 'defer'/.test(rules),
    "and so does a round that has filled its own — the one the owner's queue was dying on",
  );
  /* Tomorrow is asked for as "what day is it in 24 hours", so the clock change
     in March and October cannot land it on the wrong side of midnight, and a
     result already past steps a further day rather than being due at once. */
  assert.ok(/function startOfNextZonedDay/.test(rules), 'the day it waits for is computed, not assumed');
  assert.ok(/48 \* 60 \* 60_000/.test(rules), 'and a DST hour cannot make it due in the past');
  /*
   * And no screen may still promise the old behaviour. Four of them did, in
   * the owner's own words on the button they press.
   */
  for (const [name, src] of [
    ['QueueTunerSheet', sheet],
    ['LiveCampaignHero', hero],
    ['PostEditor', readFileSync(new URL('../../src/components/social/PostEditor.tsx', import.meta.url), 'utf8')],
    ['QuickPublishSheet', readFileSync(new URL('../../src/components/social/QuickPublishSheet.tsx', import.meta.url), 'utf8')],
    ['PreLaunchReview', readFileSync(new URL('../../src/components/social/PreLaunchReview.tsx', import.meta.url), 'utf8')],
  ] as const) {
    const visible = src.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(
      !/לא נדחה למחר|לא יידחו למחר|לא נדחית למחר/.test(visible),
      `${name} must not tell the owner a capped publication is lost`,
    );
  }

  /*
   * A live campaign on this deployment finished 112 skipped, 0 published. The
   * rows were minutes apart while rules.ts wanted 65, so every claim deferred
   * the row and burned one of its 40 attempts until the engine gave up on it
   * with "נדחה יותר מדי פעמים בגלל מרווח הזמן בין פרסומים".
   *
   * That is the shape of the bug this whole panel exists to end, and it has an
   * exact re-entry: re-spacing the ROWS without moving the SETTINGS looks like a
   * working feature — the times on screen change, the owner is satisfied, and
   * the queue dies again overnight. So the settings write is asserted here, not
   * remembered.
   */
  /*
   * The slice starts at GapSplit, not at respaceQueue: the settings write is now
   * applyGapSettings(), extracted so that quick publish (src/lib/social/library.ts)
   * reuses the split instead of owning a second copy of it that can drift. Both
   * functions are in the window, so every assertion below still asks the same
   * question — does the spacing the owner chose actually reach the engine.
   */
  const respace = client.slice(
    client.indexOf('export interface GapSplit'),
    client.indexOf('export async function removeTargetFromQueue'),
  );
  assert.ok(respace.length > 500, 'respaceQueue must exist in client.ts');
  assert.ok(
    /export async function respaceQueue[\s\S]*?await applyGapFloor\(/.test(respace),
    'respaceQueue must still write the settings — moving the rows without moving the floor is the queue that quietly dies',
  );
  /*
   * AND THROUGH THE SECONDS WRITER, not the minutes one. applyGapSettings
   * rewrites BOTH units off a whole-minute input, so routing a thirty-second
   * respace through it would raise the account floor to sixty — the ratchet
   * that silently undid every sub-minute campaign.
   */
  assert.ok(
    /* `\s*` because the signature wraps: it grew an onProgress callback when
       the re-space learned to count itself on the button. */
    /export async function respaceQueue\(\s*gapSeconds: number/.test(respace),
    'and respaceQueue takes SECONDS',
  );
  assert.ok(
    /throw new Error\(`respaceQueue takes SECONDS; got \$\{gapSeconds\}\.`\)/.test(respace),
    'and says so loudly to a caller still passing minutes, rather than respacing a queue to one-second spacing in silence',
  );
  assert.ok(respace.includes("saveSetting('limits'"), 'respaceQueue must write the spacing setting, not only the queue rows');
  assert.ok(respace.includes("saveSetting('browser'"), 'respaceQueue must be able to move the group surcharge too');
  // Whole objects: saveSetting replaces the entire jsonb, so a partial write
  // silently wipes maxPerDay / maxPerTargetPerDay / dedupeDays.
  assert.ok(respace.includes('{ ...limits, minGapMinutes:'), 'the limits write must carry the whole object, or the daily ceilings are erased');
  assert.ok(respace.includes('{ ...browser, groupMinGapMinutes:'), 'the browser write must carry the whole object');
  // ...and before the rows, so a row claimed a second after it moves is judged
  // by the number the owner just chose rather than the one they replaced.
  assert.ok(
    respace.indexOf("saveSetting('limits'") < respace.indexOf(".from('social_queue')"),
    'the settings must be written before the rows move, or the first row out is still measured against the old gap',
  );

  /*
   * The arithmetic itself. rules.ts adds the group surcharge on top of the
   * global gap, so the ONE number the owner edits is the sum — and the split
   * has to reproduce that sum exactly, or a row placed N minutes after the last
   * publication is deferred by the very setting that was supposed to allow it.
   */
  /*
   * RE-POINTED AT THE FUNCTION THAT NOW OWNS THE SUM. This used to require the
   * literal `limits.minGapMinutes + extra` inside rules.ts, which is where the
   * arithmetic lived; it moved into accountGapSeconds() when the floor learned
   * to speak seconds, and it had to move, because FOUR readers were adding the
   * same two columns up themselves (rules.ts, the worker's own gate, plan.ts
   * and the pre-launch preview) and they drifted the moment a sub-minute floor
   * was expressible. The claim is unchanged — the sum must still be what the
   * engine compares against — and so is the executed arithmetic below it.
   */
  assert.ok(
    /export function accountGapSeconds\([\s\S]*?base \+ extra/.test(rules),
    'accountGapSeconds must still be the sum of the global gap and the group surcharge — the tuner splits one number into these two',
  );
  assert.ok(
    /const gapSeconds = accountGapSeconds\(limits, ctx\.browser, target\.channel === 'facebook_group'\)/.test(rules),
    "and the per-row gate must take its floor from it, applying the group surcharge only to a group",
  );
  const split = (n: number, surcharge: number) =>
    n >= surcharge ? { minGap: n - surcharge, group: surcharge } : { minGap: 0, group: n };
  for (const surcharge of [0, 5, 20, 45]) {
    for (const n of [1, 5, 19, 20, 21, 30, 45, 65, 90, 720]) {
      const { minGap, group } = split(n, surcharge);
      assert.ok(minGap >= 0 && group >= 0, `the split must never store a negative gap (N=${n}, surcharge=${surcharge})`);
      assert.equal(minGap + group, n, `the split must leave minGapMinutes + groupMinGapMinutes === ${n}`);
      // ...which is exactly the comparison rules.ts makes for a facebook_group.
      const gapMs = (minGap + group) * 60_000;
      assert.equal(n * 60_000 < gapMs, false, `a row exactly ${n} min after the last publication must NOT be deferred`);
      assert.equal((n - 1) * 60_000 < gapMs, true, `a row ${n - 1} min after the last publication must still be deferred`);
    }
  }
  // And the number on screen is read from the stored settings, never assumed.
  /*
   * SECONDS, and it ASKS rules.ts rather than adding the two MINUTE columns.
   *
   * accountGapSeconds prefers the `*Seconds` pair, so with a thirty-second
   * floor live the old sum returned 1 — and that 1 was the tuner's loaded
   * value, the quick-publish default and, through addTargetsToQueue, the real
   * spacing written into scheduled_at. Three screens printed "1 דק׳" over an
   * engine running at thirty seconds, and then one of them made it true.
   */
  assert.ok(
    client.includes('return accountGapSeconds(limits, browser, true);'),
    'the effective gap must be the one rules.ts enforces, read from the saved settings in the unit the engine uses',
  );

  /*
   * Removing a group has to stick. plan.ts runs every 60 seconds, occupiedSlots()
   * deliberately ignores 'skipped' rows so a cancelled publication may be planned
   * again, and the group is still listed in schedule.target_ids — so cancelling
   * the rows alone means the owner watches the group they just removed walk back
   * into the queue. Removing it from the queue and stopping it being planned are
   * two acts, and the button has to do both or it does nothing.
   */
  // The body only — unplanTarget is defined just below it, and a slice that
  // swallowed the definition would pass on the definition alone.
  const remove = client.slice(client.indexOf('export async function removeTargetFromQueue'), client.indexOf('async function unplanTarget'));
  assert.ok(remove.includes('await unplanTarget('), 'removing a group from the queue must also stop it being planned again');
  const unplan = client.slice(client.indexOf('async function unplanTarget'), client.indexOf('async function sha256Hex'));
  assert.ok(unplan.includes("from('social_schedules')"), 'unplanning happens on the schedule, which is what the planner reads');
  assert.ok(unplan.includes('target_ids'), 'the group must come off the schedule target list');
  assert.ok(unplan.includes("eq('active', true)"), 'only a schedule that can still fire is worth editing');

  /*
   * ─── THE PLANNER NO LONGER PRE-REFUSES A GROUP — v33, AND IT IS HIS CALL ──
   *
   * This file used to assert the opposite, in his own words. v20 made the rule
   * one waiting publication per GROUP, account-wide, because he said
   * "לא רוצה בכלל שתיהיה אופציה לפרסם פעמיים לאותן קבוצה" after watching every
   * group queue twice in one minute and every duplicate read דולג.
   *
   * On 02.11.2026 he replaced that instruction. His Russian-language round
   * carries fifty groups; another campaign of his held an open row for every
   * one, so the planner dropped all fifty every pass — "אף קבוצה לא נכנסה
   * לתור", night after night. Asked directly which of the two sentences stands,
   * because they contradict each other and the contradiction was recorded here,
   * he chose: "לפתוח הכל, גם אותו פוסט".
   *
   * So the pre-read is gone — not narrowed to the post, which is what his first
   * sentence alone would have bought him. Both sentences are his; this comment
   * is the record of which is in force and when it changed, so nobody later
   * reads the removal as drift.
   *
   * WHAT DID NOT CHANGE, and it is the part worth being precise about: nothing
   * here ever decided what PUBLISHES. rules.ts still holds each group's daily
   * quota, the account ceiling, the gap between any two publications, and the
   * repeat window — which still defers a second row for the same post and group
   * instead of publishing it beside the first.
   */
  /*
   * ─── AND IT IS PER POST, WHICH IS THE CORRECTION TO THE CORRECTION ───────
   *
   * This file asserted, for about forty minutes, that the pre-read was GONE
   * entirely. It was, and his dashboard measured the consequence: 255 waiting
   * at 18:51, 317 at 19:00, published frozen at 190. Sixty-two rows in nine
   * minutes and not one publication — "אין שום קמפיין דולק ברקע... וזה רק
   * עולה."
   *
   * The planner re-plans every active schedule every sixty seconds.
   * `plannedAhead` only decides what is written to the log, and occupiedSlots
   * only refuses the same instant — so with both this read and the unique
   * index removed, nothing at all stopped a schedule queueing the same group
   * again on every tick.
   *
   * It is scoped to the POST, which is not what he objected to: a different
   * campaign is still never blocked, and the account-wide index stays
   * dropped. Only "this post already has this group waiting" comes back.
   */
  assert.ok(
    planner.includes('async function targetsAlreadyWaiting'),
    'the planner must refuse to queue a group this post is already waiting for, or every tick adds another row for it',
  );
  assert.ok(
    /\.eq\('post_id', postId\)/.test(
      planner.slice(planner.indexOf('async function targetsAlreadyWaiting'), planner.indexOf('async function targetsAlreadyWaiting') + 400),
    ),
    'scoped to the post — account-wide is what stopped a second campaign taking a group the first was holding',
  );
  assert.equal(
    (planner.match(/await targetsAlreadyWaiting\(db, post\.id\)/g) ?? []).length,
    2,
    'both planner branches ask it, and both pass their own post',
  );
  /*
   * AND THE RUNAWAY IS THE THING THIS GUARD IS ABOUT, so it is stated: a
   * planner that starts each pass with an empty set has no memory of what is
   * already queued, and `plannedAhead` will not save it.
   */
  assert.ok(
    !/const waiting = new Set<string>\(\);/.test(planner),
    'neither branch may start from an empty set — that is the shape that grew his queue by 62 rows in nine minutes',
  );
  /*
   * AND IT IS STILL FILLED, which is what keeps a database that has NOT run v33
   * graceful. The v20 index is still standing there, the insert is refused, and
   * the handler puts the group into `waiting` so the rest of the pass leaves it
   * alone and noteDropped names it. Deleting this would turn an un-migrated
   * database from "reports which groups it could not take" into a pass that
   * retries the same refusal for every slot.
   */
  assert.ok(
    /if \(takenByAnotherPlanner\(insErr\)\) \{[\s\S]{0,120}waiting\.add\(targetId\)/.test(planner),
    'a refusal from the database must still be remembered for the rest of the pass',
  );
  assert.ok(
    /takenByAnotherPlanner/.test(planner) && /social_queue_one_open_per_target\(_post\)\?_idx/.test(planner),
    'and the refusal is recognised by either index name, so an un-migrated database is handled rather than crashed',
  );
  /*
   * Updated with the fix that made the skip audible: the shape this pinned was
   * a bare `if (waiting.has(targetId)) continue;`, which was correct and
   * completely silent. Relaunching a post to 28 groups while one of them still
   * sat in needs_attention from the previous round produced 27 rows, never a
   * 28th, and nothing anywhere named the group that had been left out — and for
   * a 'now'/'once' schedule the schedule then retired itself, so it never would.
   * The skip itself is unchanged and still pinned; what is pinned in addition is
   * that the group is collected and reported.
   */
  assert.equal(
    (planner.match(/if \(waiting\.has\(targetId\)\) \{\s*dropped\.push\(targetId\);\s*continue;\s*\}/g) ?? []).length,
    2,
    'both branches must skip a group already waiting — and remember which one',
  );
  assert.equal((planner.match(/await noteDropped\(/g) ?? []).length, 2, 'both branches must report the groups they left out');
  const dropNote = planner.slice(planner.indexOf('async function noteDropped'), planner.indexOf('async function stoppedCampaigns'));
  assert.ok(dropNote.includes("from('social_targets')"), 'the report must name the groups, not count them');
  /*
   * FOUR, NOT TWO, SINCE v20. Each branch records the group two ways: after its
   * own insert succeeds, and after the DATABASE refuses the insert because
   * another planner got there first. The second is not a failure — the PC
   * worker's tick and the server's /api/social/run ("פרסם עכשיו") run at once
   * all the time, and no check before a write can close the gap between the
   * check and the write. Only the write can, which is social-schema-v20.sql.
   */
  /*
   * FOUR SINCE v20, SIX SINCE THE SLOT RECYCLE — and the number is the wrong
   * thing to pin, which is why this is now a relation.
   *
   * A group is recorded as waiting on exactly two kinds of path: one that PUT
   * A ROW IN THE QUEUE (`created += 1` — the insert, and since
   * recycleTombstonedSlot, the recycle of a slot a cancelled publication had
   * tombstoned), and one where THE DATABASE SAID IT IS ALREADY TAKEN
   * (`takenByAnotherPlanner`, which is not a failure: the PC worker's tick and
   * /api/social/run run at once all the time, and no check before a write can
   * close the gap between the check and the write — only the write can, which
   * is social-schema-v20.sql).
   *
   * So the invariant is: one `waiting.add` per row placed, plus one per
   * refusal. Pinned as a count it had to be re-counted every time a branch
   * grew a path, and the re-count is indistinguishable from accepting a
   * regression. As a relation it fails on the real mistake — a path that
   * places a row, or hears the row exists, and does not mark the group.
   */
  const placedRows = (planner.match(/created \+= 1;/g) ?? []).length;
  const refusals = (planner.match(/if \(takenByAnotherPlanner\(/g) ?? []).length;
  const marked = (planner.match(/waiting\.add\(targetId\);/g) ?? []).length;
  assert.ok(placedRows >= 2 && refusals >= 2, `both branches still place rows and still handle the refusal — placed ${placedRows}, refusals ${refusals}`);
  assert.equal(
    marked,
    placedRows + refusals,
    'every row placed and every "another planner got there first" marks the group as waiting — no path does one without the other',
  );
  assert.ok(planner.includes('function takenByAnotherPlanner'), 'a race with another planner is recognised as such');
  assert.equal(
    (planner.match(/if \(takenByAnotherPlanner\(/g) ?? []).length,
    2,
    'in both branches — and it must never be written to the log as plan_failed, which is an error line for the system working correctly',
  );
  /* A fixed window rather than the next doc comment: the block this used to
     stop at belonged to targetsAlreadyWaiting(), which v33 removed, and
     indexOf returned -1 — slicing to -1 quietly handed the assertion the whole
     file minus one character, so it would have passed on a mention anywhere. */
  const raceStart = planner.indexOf('function takenByAnotherPlanner');
  const raceFn = planner.slice(raceStart, raceStart + 600);
  assert.ok(raceStart > -1, 'takenByAnotherPlanner is found');
  assert.ok(
    /social_queue_one_open_per_target\(_post\)\?_idx/.test(raceFn),
    'matched on the index name — 23505 alone would also swallow the slot index, which means something else entirely',
  );
  /*
   * BOTH NAMES, because v33 may not have been applied yet. A database still on
   * v20 raises the account-wide name; one that was briefly on the narrowed form
   * raises the (target, post) name. Recognising only one of them turns the
   * other into a plan_failed error line for the system working correctly.
   */
  assert.ok(
    /\(_post\)\?/.test(raceFn),
    'and it recognises the narrowed name too, so no database raises an error line for a refusal this code understands',
  );
  /*
   * THE DATABASE'S RULE AND THE CODE'S MUST BE THE SAME RULE.
   *
   * v20's index predicate has to be an immutable expression, so the statuses
   * are written out as literals instead of referencing OPEN_STATUSES. Two
   * copies of a list is two lists: add a status to status.ts, forget the SQL,
   * and a group with a row in the new status is free to be queued again —
   * exactly the bug v20 exists to prevent, back through the gap between the
   * two files. So they are compared here, as sets.
   */
  {
    const v20 = readFileSync(new URL('../../supabase/social-schema-v20.sql', import.meta.url), 'utf8');
    const predicate = v20.match(/create unique index[\s\S]*?where status in \(([^)]*)\)/);
    assert.ok(predicate, 'v20 must create the one-open-row-per-group index');
    const inSql = new Set((predicate![1].match(/'([a-z_]+)'/g) ?? []).map((q) => q.slice(1, -1)));
    assert.deepEqual(
      [...inSql].sort(),
      [...OPEN_STATUSES].sort(),
      'the statuses v20 constrains must be exactly OPEN_STATUSES — a status in one list and not the other is a hole',
    );
    /* Partial on purpose: a group that has published is free again at once,
       which is the only thing that makes a second round possible at all. */
    assert.ok(!inSql.has('published') && !inSql.has('skipped') && !inSql.has('failed'), 'a finished row must never hold a group hostage');
    assert.ok(/on public\.social_queue \(target_id\)/.test(v20), 'and the rule is one row per GROUP');
    /* It must not delete. The owner's standing rule, and the duplicates are
       their record of what was attempted. */
    assert.ok(!/\bdelete\s+from\b/i.test(v20), 'v20 must not delete anything — duplicates are marked, never removed');
  }

  /*
   * SCOPED TO ITS OWN BODY, not "everything between here and
   * stoppedCampaigns". That slice spanned several unrelated functions, so the
   * check could be satisfied — or broken — by code that has nothing to do with
   * targetsAlreadyWaiting; recycleTombstonedSlot landed inside it and must
   * mention 'skipped', because freeing a cancelled row is its entire job. This
   * is the third guard in this project to be re-scoped for exactly that reason
   * (see cadence-30s.test.ts, where a file-wide grep passed a tree whose
   * scoping had been removed).
   */
  const plannedStart = planner.indexOf('async function targetsAlreadyWaiting');
  assert.ok(plannedStart > -1, 'targetsAlreadyWaiting is still there — re-point this rather than deleting it');
  const plannedEnd = planner.indexOf('\nasync function ', plannedStart + 10);
  const planned = planner.slice(plannedStart, plannedEnd === -1 ? planner.length : plannedEnd);
  assert.ok(!planned.includes("'skipped'"), 'a cancelled row must not block replanning');
  /*
   * AND EXCLUDING IT FROM THE READ WAS ONLY HALF THE RULE — the half that was
   * true, beside a database that made the other half false.
   *
   * social_queue_slot_idx is unique on (schedule_id, target_id, scheduled_at)
   * and is deliberately non-partial, so it counts a 'skipped' row. So this
   * assertion passed, occupiedSlots' docstring promised that terminal rows may
   * be planned again, and the write was refused anyway — silently, because the
   * upsert is ON CONFLICT DO NOTHING and returns no error and no row. One
   * "סיים ואפס" therefore tombstoned 48 hours of occasions and the relaunch
   * could not place a single publication:
   *
   *   "עדיין לא מפרסם כלום" · "הוא מדלג ורושם הסבב נעצר למרות שלא עשיתי כלום"
   *
   * The write half lives in worker/test/tombstoned-slot.test.ts, with its
   * nine mutations. This line is the cross-reference, so the next person to
   * read this assertion does not conclude, as it reads, that the question is
   * settled.
   */
  assert.ok(
    /* The PAREN matters: `recycleTombstonedSlotDisabled` contains
       `recycleTombstonedSlot`, so a rename that switches the repair off passed
       this check until a mutation proved it. */
    planner.includes('async function recycleTombstonedSlot('),
    'and the planner can actually FREE such a slot — excluding it from the read is not enough while the unique index still counts it',
  );
  assert.ok(!planned.includes("'failed'"), 'a failed row must not block replanning');
  assert.ok(!planned.includes("'published'"), 'a finished publication must not block a later one');

  /*
   * The browser writes dedupe_hash for a hand-added row, and every hash already
   * in the table came from node's createHash('sha256').digest('hex') in plan.ts.
   * Get the encoding wrong and nothing breaks loudly — rules.ts simply stops
   * matching duplicates, which is the worst way for a rule to fail.
   */
  const hashFn = client.slice(client.indexOf('async function sha256Hex'), client.indexOf('export async function addTargetsToQueue'));
  assert.ok(hashFn.includes('new TextEncoder().encode('), 'the browser digest must hash UTF-8 bytes, like node does for a string');
  assert.ok(hashFn.includes("toString(16).padStart(2, '0')"), 'the browser digest must be zero-padded lowercase hex, like digest(hex)');
  assert.ok(hashFn.includes('crypto?.subtle'), 'a missing SubtleCrypto must be noticed, not turned into an empty hash');
  /*
   * Proven rather than pattern-matched. The browser path can only diverge from
   * node's in two places, and both are checked here on real group names — the
   * Cyrillic ones are not decoration, a third of this owner's groups are Russian:
   *
   *   input  — crypto.subtle is handed TextEncoder bytes; createHash('sha256')
   *            .update(string) defaults to utf8. Same bytes, or every non-ASCII
   *            name hashes differently.
   *   output — digest('hex') is lowercase and zero-padded; the browser rebuilds
   *            that by hand from the digest bytes, and a missing padStart turns
   *            any byte under 0x10 into one character instead of two.
   */
  const toHex = (bytes: Uint8Array) => Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
  for (const sample of ['', 'abc', 'קבוצה של באר שבע', 'Мы вместе — Негев', 'uuid|ניקוי ספות|https://x/a.jpg']) {
    assert.deepEqual(
      Array.from(new TextEncoder().encode(sample)),
      Array.from(Buffer.from(sample, 'utf8')),
      'the browser hashes the same bytes node does — otherwise every Hebrew and Russian group name hashes differently',
    );
    assert.equal(
      toHex(new Uint8Array(createHash('sha256').update(sample).digest())),
      createHash('sha256').update(sample).digest('hex'),
      'the browser hex encoding must be byte-identical to digest(hex), or the duplicate-content rule quietly changes meaning',
    );
  }

  /*
   * Reachability. If nothing calls onTune, everything above is code nobody can
   * run.
   *
   * This used to also require an sr-only name, because the only entry was the
   * countdown box: a button whose entire content was "00:14:32" announces a
   * number and no purpose. The entry is now a button that SAYS what it does,
   * so its visible text is its accessible name and a hidden duplicate would be
   * announced twice. The rule — the way in must be named — is unchanged; what
   * changed is that the name is now on screen, which is strictly better.
   */
  assert.ok(hero.includes('onClick={onTune}'), 'the tuner must be reachable from this card');
  assert.ok(/onClick=\{onTune\}[\s\S]{0,400}ערוך מועד/.test(hero), 'and that control must carry a Hebrew name, not just an icon or a countdown');
  /* The rule — a waiting publication names its group with that group's own
     picture, never a placeholder — moved with the countdown. "הפרסומים
     הקרובים" now shows every waiting row, each with its avatar, so the guard
     follows it there rather than being dropped. */
  const timelineSrc = readFileSync(new URL('../../src/components/social/Timeline.tsx', import.meta.url), 'utf8');
  assert.ok(timelineSrc.includes('<TargetAvatar'), 'each upcoming publication must be shown with its own group picture');
  assert.ok(hero.includes('min-h-11'), 'the run card\'s title link is tapped with a thumb — 44px floor');
  /*
   * ONE countdown, ONE tuner entry point — and this count going from 2 to 1 is
   * the assertion carrying a change of truth rather than being weakened.
   *
   * The two heroes used to be mutually exclusive branches of a ternary, so
   * each could own a countdown and each needed the action passed down. The
   * dashboard now renders the system card AND the run card together, and their
   * "next publication" comes from different rows: the system card from
   * data.upcoming[0] (the whole queue, any campaign or none), the run card
   * from that run's first 'scheduled' row. Two countdowns 200px apart showing
   * two different instants is the contradiction class this module exists to
   * prevent, so the run card no longer has one. The tuner is reachable from
   * the one box that remains.
   *
   * The MECHANISM below changed with this commit, not the rule. It used to
   * count onClick={onTune}, which conflated "one countdown" with "one way into
   * the tuner" — and those are different things. The run card now carries an
   * explicit "ערוך מועד ומרווח" button, because the countdown box is not drawn
   * before a run has started, which is exactly when the owner wants to bring it
   * forward: the only entry point vanished at the moment it was needed. So the
   * assertion counts COUNTDOWN BOXES, which is what the rule was always about.
   */
  /*
   * ZERO countdown boxes on this screen now, and that is the rule holding
   * rather than loosening.
   *
   * The rule was never "there must be a countdown" — it was "two countdowns
   * 200px apart, derived from different rows, may not disagree". The system
   * card's box came from data.upcoming[0] (any run, or none) and the run
   * card's would have come from that run's first scheduled row.
   *
   * "הפרסומים הקרובים" below now lists EVERY waiting row with its own live
   * countdown beside the group it belongs to, which is the same fact told
   * once, in full, and in the place that can show which row it is about. So
   * the box is gone from both cards, and the guard checks that neither grew
   * one back.
   */
  assert.equal((hero.match(/<NextUpBoxes\b/g) ?? []).length, 0, 'neither card may carry a countdown — the upcoming list owns that now, row by row');
  assert.ok(hero.includes('ערוך מועד'), 'the run card needs a tuner entry that does not depend on a countdown being drawn');
  assert.ok(page.includes('<QueueTunerSheet'), 'the dashboard must render the tuner');
  /*
   * TWO doorways, ONE sheet — and each doorway must name its own queue.
   *
   * For one commit the run card was the only way in, and the run card renders
   * only when a run is featured: a queue with no featured run had no way at
   * all to change its interval or bring it forward. A control the owner can
   * use must never depend on another card being on screen.
   *
   * And the scope has to travel with the tap. The sheet used to compute
   * `campaignId` itself from data.upcoming[0], which is the system panel's
   * subject — so opening it from the RUN CARD tuned whatever queue happened
   * to hold the soonest row, which need not be that run at all.
   */
  assert.equal(
    (page.match(/onTune=\{\(\) => setTuner\(\{/g) ?? []).length,
    2,
    'both the system panel and the run card must open the tuner — the run card alone disappears with the run',
  );
  /* `run`, not `featured`: the dashboard now draws EVERY live round in a swipe
     strip and maps over them, so the scope has to come from the card the tap
     was on. The rule is unchanged and is stricter here than it was with one
     card — reading the subject off anything outside the map would tune
     whichever round the strip happened to start on. */
  assert.ok(
    page.includes('onTune={() => setTuner({ campaignId: run.campaign.id })}'),
    'the run card tunes ITS OWN run',
  );
  assert.ok(
    page.includes("onTune={() => setTuner({ campaignId: data.upcoming[0]?.campaign_id ?? undefined })}"),
    'and the system panel tunes the queue it is actually about',
  );
  assert.ok(
    page.includes('campaignId={tuner?.campaignId}'),
    'the sheet takes the scope it was opened with and never re-derives one',
  );
  assert.equal((page.match(/<QueueTunerSheet/g) ?? []).length, 1, 'and there is only ever one tuner to open');
  /*
   * The rule this line used to hold — "the tuner opens on the queue the tap
   * was about" — is now asserted three times just above, once per doorway
   * plus one for the sheet not re-deriving a scope of its own.
   *
   * What it pinned was the IMPLEMENTATION of that rule from when there was a
   * single doorway: the sheet reading data.upcoming[0] for itself. With two
   * doorways that spelling became the bug — tapping the run card tuned
   * whatever queue held the soonest row. So the assertion is replaced by ones
   * that state the rule directly, not relaxed.
   */
  assert.ok(
    !page.includes('campaignId={data?.upcoming[0]?.campaign_id ?? undefined}'),
    'the sheet must not compute its own scope — it belongs to whichever card was tapped',
  );

  /*
   * Honesty, in the two forms this module keeps having to re-learn: no invented
   * audience figures (Meta removed the Groups API — there is no honest source for
   * a member count), and never a number presented as safe with Facebook.
   */
  assert.ok(!/\bחברים\b/.test(sheet), 'no member counts — there is no honest source for one since Meta removed the Groups API');
  for (const at of [...sheet.matchAll(/בטוח/g)].map((m) => m.index ?? 0)) {
    assert.ok(
      sheet.slice(Math.max(0, at - 60), at).includes('לא '),
      'every mention of "safe" must be a denial — the interval is the owner\'s own setting and prevents nothing',
    );
  }
  assert.ok(sheet.includes('לא הופך שום דבר'), 'the gap control must carry its disclaimer, in the owner\'s language');

  /*
   * THE RATE MUST STILL BE REACHABLE — AND IT IS NO LONGER REACHED FROM HERE.
   *
   * What stood here pinned the gap EDITOR on this sheet: a thirty-second
   * stepper, a typed 42px figure and six presets. It was pinned because the
   * stepper used to move in fives and the presets jumped 20 → 30 → 45, so 7
   * or 23 were reachable by no control at all — the owner asked for exactly
   * those two numbers.
   *
   * On 07.11.2026 that editor was deleted, along with every other copy of the
   * old field: "יש להסיר לחלוטין מהממשק את השדה הישן: הפרש בין פרסומים. אין
   * להשאיר אותו במקום אחר ואין ליצור הגדרה כפולה." מצב פרסום חכם owns the
   * number now and it is picked on the campaign card, not here. STEP, PRESETS,
   * the typed figure, setGapTo() and commitDraft() are all gone from
   * QueueTunerSheet.tsx, so the four assertions that named them have nothing
   * left to point at INSIDE this sheet. They are replaced — not relaxed, and
   * not dropped — by the two halves the rule actually had:
   *
   *  (a) THIS SHEET STILL HAS TO NAME THE NUMBER IT WILL RE-SPACE AT. The
   *      button under it moves every waiting row at `gap`, and `gap` is still
   *      seeded from the account's own value and still handed to
   *      respaceQueue() — only the editing of it moved. A sheet that re-lays
   *      200 publications at an interval it does not print is the twenty-fold
   *      speed-up bug with the misleading label removed instead of corrected,
   *      so the section stays, read-only, and it says WHERE the number is
   *      changed: read-only with no doorway is a dead end.
   *
   *  (b) EVERY MODE MUST BE REACHABLE, which is what "every minute must be
   *      reachable" becomes once the gap is a choice of three: all three are
   *      drawn off the engine's own table rather than hand-written, each is
   *      one tap, and not one of them asks for a gap the engine would refuse.
   *      The old rule existed because a control offered a range it could not
   *      cover; this is the same rule over the control that replaced it.
   */
  const tuner = readFileSync(new URL('../../src/components/social/QueueTunerSheet.tsx', import.meta.url), 'utf8');
  const paceCard = readFileSync(new URL('../../src/components/social/SmartPaceCard.tsx', import.meta.url), 'utf8');
  const scheduleSrc = readFileSync(new URL('../../src/lib/social/campaign-schedule.ts', import.meta.url), 'utf8');
  /* The pins below are about CODE, and this file's own history is quoted in
     the comments around that code — "600" over the words "דקות בין פרסום
     לפרסום" is written out in QueueTunerSheet.tsx as the bug it describes. A
     pin that reads the comments would pass on the retelling of the bug. */
  const tunerCode = tuner.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');

  /* (a) — the figure, read-only, and the doorway out of it. */
  assert.ok(/aria-label="קצב הפרסום הנוכחי"/.test(tunerCode), 'the sheet keeps a section about the rate it will re-space at');
  assert.ok(/<h3[^>]*>קצב הפרסום הנוכחי<\/h3>/.test(tunerCode), 'and names it, so the read-only block is not an unlabelled number');
  assert.ok(
    /\{gapChoiceLabel\(gap\)\}<\/p>[\s\S]{0,200}בין פרסום לפרסום/.test(tunerCode),
    'the interval the button will use is printed, through the product\u2019s one spelling of this value',
  );
  /*
   * "שניות", not "דקות" — the lesson of the twenty-fold speed-up, kept in its
   * strictest form now that the figure is not typed. The unit used to be a
   * caption the value could disagree with: `gap` was seconds and the words
   * under it said "דקות", so the shipped ten-minute gap read "600 דקות" and
   * correcting it to "10" re-spaced the queue at thirty seconds. The unit now
   * travels INSIDE gapChoiceLabel() ("30 שניות", "דקה", "10 דק׳"), and no
   * caption may spell a second one over it.
   */
  assert.ok(
    !/(שניות|דקות) בין פרסום לפרסום/.test(tunerCode),
    'and no caption carries a unit of its own above it — that is how "600" came to sit over the word "דקות"',
  );
  /* RE-POINTED 18.11.2026: the speed picker moved to הגדרות, so the doorway
     out of this read-only figure points there — "יש להעביר את בחירת מהירות
     הפרסום מלוח הבקרה אל מסך ההגדרות". A sentence naming a control that is no
     longer on a campaign card would be an instruction that cannot be followed,
     which is worse than none. */
  assert.ok(tunerCode.includes('מהירות פרסום'), 'the read-only block says where the number IS changed now');
  assert.ok(!tunerCode.includes('מצב פרסום חכם'), 'and does not send him to a card that no longer carries the control');
  /* And the editor must not grow back here, in any of its three shapes — that
     is the "אין להשאיר אותו במקום אחר ואין ליצור הגדרה כפולה" half. */
  assert.ok(!/inputMode=/.test(tunerCode), 'no typed gap field returns to this sheet');
  assert.ok(
    !/setGapTo|commitDraft|gapDirty/.test(tunerCode),
    'and no stepper, preset or blur writes the account gap from here — one control owns that number',
  );

  /* (b) — the three modes, every one of them reachable in one tap. */
  /* A mode is a GAP and nothing else since 08.11.2026 — the rest after ten
     publications was removed, so this pattern no longer looks for one. */
  const paceRows = [...rules.matchAll(/\{ id: '(\w+)', label: '([^']+)', tone: '\w+', gapSeconds: (\d+) \}/g)];
  assert.equal(paceRows.length, 3, 'three modes, which is the whole of the choice now — fast, medium, slow');
  /* RE-POINTED 18.11.2026. The card is four cards now and is built from
     paceCards(), which carries the three real rows of THIS table plus the
     fourth the reference draws and the product has no gap for. The claim is
     unchanged and is stronger: a hand-written row is how a mode becomes
     unreachable, and an invented gap is how one becomes a lie. */
  assert.ok(/paceCards\(\)/.test(paceCard), 'the picker draws them off the engine\u2019s own table — a hand-written row is how a mode becomes unreachable');
  assert.ok(!/PACE_PROFILES\.map\(/.test(paceCard), 'and not from a second list beside it');
  assert.ok(
    /role="radio"/.test(paceCard) && /onClick=\{\(\) => card\.profile && onChange\(card\.profile\.id\)\}/.test(paceCard),
    'each one is a single tap that names its own id — and a card with no profile sends nothing, which is how "בטוח" ships unavailable rather than inventing a gap',
  );
  /*
   * THE FLOOR THE STEPPER USED TO RESPECT. `const STEP = 30` was there because
   * thirty seconds is the engine's own minimum — MIN_GAP_SECONDS, the value
   * respaceQueue() clamps to and throws under. A stepper that could walk below
   * it offered a gap the engine refuses; so does a MODE that asks for one, and
   * a mode is picked in one tap with no clamp in front of it.
   */
  const minGapSeconds = Number(/export const MIN_GAP_SECONDS = (\d+);/.exec(scheduleSrc)?.[1]);
  assert.equal(minGapSeconds, 30, 'the engine\u2019s own minimum is still thirty seconds');
  for (const [, id, label, gapSeconds] of paceRows) {
    assert.ok(
      Number(gapSeconds) >= minGapSeconds,
      `מצב ${label} (${id}) must not ask for a gap the engine refuses — ${gapSeconds}s is under the ${minGapSeconds}s floor`,
    );
  }

  console.log('queue-tuner tests OK');
}

/* ------------------------------ the content library reuses, it does not rebuild */
{
  const library = readFileSync(new URL('../../src/lib/social/library.ts', import.meta.url), 'utf8');
  const sheet = readFileSync(new URL('../../src/components/social/QuickPublishSheet.tsx', import.meta.url), 'utf8');
  const shell = readFileSync(new URL('../../src/components/social/SocialShell.tsx', import.meta.url), 'utf8');
  const v8 = readFileSync(new URL('../../supabase/social-schema-v8.sql', import.meta.url), 'utf8');

  /*
   * THE PUBLISH PATH. The library adds a second way to reach the queue, and the
   * only reason that is safe is that it is not a second implementation: it walks
   * PostEditor.onSchedule()'s steps, in its order, through its functions. Each
   * one of these is a bug this deployment has already paid for once.
   */
  const quick = library.slice(
    library.indexOf('export async function quickPublish('),
    library.indexOf('export function seedTargetsFromSchedules'),
  );
  assert.ok(quick.length > 1000, 'quickPublish must exist in library.ts');

  assert.ok(quick.includes('await createSchedule('), 'quick publish must go through createSchedule() — there is one scheduler');
  assert.ok(
    !/\.from\('social_schedules'\)|\.from\('social_queue'\)\s*\.\s*(insert|upsert)/.test(quick),
    'quick publish must never write social_schedules or insert queue rows itself — that is the planner\'s job',
  );
  assert.ok(quick.includes("status: 'ready'"), 'quick publish must flip the post to ready, or the library keeps calling it a draft while it goes out');
  assert.ok(quick.includes('hasPendingQueue('), 'quick publish must run the double-launch guard — two taps on a slow phone otherwise queue every group twice');
  assert.ok(quick.includes("callSocialApi"), 'quick publish must release the queue: the GitHub cron never ticks on this deployment (plan.ts)');
  assert.ok(quick.includes("'/api/social/run'"), 'quick publish must call the run route by name');
  assert.ok(
    /require_confirmation:\s*ctx\.browser\.requireConfirmation \|\| ctx\.browser\.testMode/.test(quick),
    'quick publish must carry the editor\'s OR — dropping it makes TEST MODE stop forcing a confirmation',
  );

  /*
   * ...and the settings BEFORE the rows. rules.ts re-times a "too soon" row off
   * the last publication and skips it after 40 attempts, so writing rows 12
   * minutes apart while the engine still wants 65 is the 112-skipped campaign
   * again, with a nicer preview on top of it.
   */
  /*
   * THE SECONDS WRITER, and the unit is load-bearing.
   *
   * applyGapSettings rewrites BOTH units off a whole-minute input, and
   * accountGapSeconds prefers the seconds — so one quick publish on any post
   * silently raised an account-wide thirty-second floor back to sixty for
   * every campaign, and nothing undid it.
   */
  assert.ok(quick.includes('applyGapFloor('), 'quick publish must write the gap settings, not only the schedule');
  assert.ok(!quick.includes('applyGapSettings('), 'and in SECONDS — the minutes writer ratchets a sub-minute floor back up');
  assert.ok(
    quick.indexOf('applyGapSettings(') < quick.indexOf('await createSchedule('),
    'the gap settings must be written before the schedule, so rows planned from it are measured against the number the owner chose',
  );
  assert.ok(
    !/\brespaceQueue\(/.test(library),
    'quick publish creates a queue; respaceQueue moves an existing one, and calling it before the rows exist logs a misleading "0 פרסומים תוזמנו מחדש"',
  );

  /*
   * THE PREVIEW IS THE TRUTH. It must come out of slots.ts — the planner's own
   * arithmetic — and out of the SAME draft the write is built from. Two
   * implementations of "every N minutes" is a preview with a countdown on it.
   */
  assert.ok(/import \{ dripSlots, slotsFor \} from '\.\/slots'/.test(library), 'the preview must import the planner\'s slot functions');
  assert.ok(/function slotsForDraft\(draft: QuickPublishDraft/.test(library), 'the preview must be computed from the draft');
  assert.ok(/function scheduleInputFor\(draft: QuickPublishDraft/.test(library), 'the write must be built from the same draft');
  const slotsFn = library.slice(library.indexOf('function slotsForDraft('), library.indexOf('function scheduleInputFor('));
  assert.ok(slotsFn.includes('dripSlots('), 'the staggered preview must come from dripSlots() — slotsFor() fires every target at once and cannot stagger');
  assert.ok(
    /drip_gap_seconds: draft\.gapSeconds/.test(slotsFn),
    'the preview must read the gap off the draft, not off a second number',
  );
  /* And the legacy minutes column travels beside it, rounded UP: a worker that
     predates drip_gap_seconds is then SLOWER than asked, never faster. */
  assert.ok(
    /drip_gap_minutes: Math\.max\(1, Math\.ceil\(draft\.gapSeconds \/ 60\)\)/.test(slotsFn),
    'with the minutes mirror rounded up, so an un-updated reader errs slow',
  );
  const writeFn = library.slice(library.indexOf('function scheduleInputFor('), library.indexOf('export function planQuickPublish'));
  for (const field of ['drip_per_day: draft.perDay', 'drip_gap_seconds: draft.gapSeconds', 'drip_window_start: draft.windowStart', 'drip_window_end: draft.windowEnd']) {
    assert.ok(writeFn.includes(field), `the schedule written must take ${field.split(':')[0]} from the same draft the preview used`);
    assert.ok(slotsFn.includes(field), `the preview must take ${field.split(':')[0]} from the same draft too`);
  }

  /*
   * ONE POST MODEL. The library is a layer over social_posts. A ContentPost
   * table beside it would give the owner two places their posts live, which is
   * the exact confusion this module was built to remove.
   */
  const createdTables = [...v8.matchAll(/create table (?:if not exists )?([\w.]+)/gi)].map((m) => m[1]);
  assert.deepEqual(
    createdTables,
    ['public.social_content_categories'],
    'v8 may add the categories table and nothing else — a second posts table is the defect this architecture exists to prevent',
  );
  assert.ok(
    /alter table public\.social_posts add column if not exists category_id uuid/.test(v8),
    'the category must live as a column on social_posts',
  );
  assert.ok(/on delete set null/.test(v8), 'deleting a category must never delete the owner\'s posts');
  /*
   * ...and no denormalised counter. campaignProgress() and hasPendingQueue() are
   * derived for the same reason: a stored count is wrong the first time a row is
   * cancelled, retried or swept by a stopped campaign — and wrong quietly.
   */
  assert.ok(
    !/alter table public\.social_posts add column[^;]*(publish|count)/i.test(v8),
    'usage stats are aggregated from social_queue, never counted into a column that drifts',
  );
  assert.ok(library.includes("from('social_queue')"), 'the library must read its counts from the queue');

  /*
   * ONE NAV ENTRY. "Two screens for one idea is exactly what confuses them" —
   * so the library REPLACES פוסטים rather than sitting beside it.
   */
  const navBlock = shell.slice(shell.indexOf('const nav = ['), shell.indexOf('];', shell.indexOf('const nav = [')));
  assert.equal(
    (navBlock.match(/\/social\/library/g) ?? []).length,
    1,
    'the library must have exactly one nav entry',
  );
  assert.ok(
    !/href: '\/social\/posts'/.test(navBlock),
    'the old פוסטים entry must be gone — the library replaces it, it does not sit beside it',
  );

  /*
   * HONESTY. The interval is the owner's own setting. Nothing here may present
   * it as protection, and no count may be shown that was not read.
   */
  for (const at of [...sheet.matchAll(/בטוח|מבטיח/g)].map((m) => m.index ?? 0)) {
    assert.ok(
      sheet.slice(Math.max(0, at - 60), at).includes('אין '),
      'every claim about an interval and Facebook must be a denial — there is no number that guarantees anything',
    );
  }
  assert.ok(
    sheet.includes('המרווח הוא הגדרה שלכם בלבד'),
    'the quick-publish sheet must carry the scheduler\'s own disclaimer, word for word',
  );
  /*
   * STILL ACCOUNT-WIDE, AND STILL SAID — in the sentence that replaced the
   * picker. On 07.11.2026 the gap <select> and the six "מרווח מהיר" chips were
   * deleted from this sheet with every other copy of the old field ("אין
   * להשאיר אותו במקום אחר ואין ליצור הגדרה כפולה"), and the paragraph that sat
   * under them was reworded around the mode that owns the number now. The
   * subject of the sentence changed from the SETTING to the INTERVAL, so the
   * verb went from "חלה" to "חל"; the fact being pinned did not change at all,
   * and it is pinned here with the contrast clause that carries the point —
   * the whole bug this line exists for was an owner reading the figure as "the
   * spacing of THIS quick publish" and discovering it had re-paced every
   * campaign on the account.
   */
  assert.ok(
    sheet.includes('חל על כל החשבון — לא על הפרסום הזה בלבד'),
    'the sheet must say the gap is an account-wide setting, not a per-publication one',
  );
  /* And it must name where that number is set, now that it is not set here:
     a figure the owner cannot act on is the half-truth this paragraph used to
     avoid by being a control. */
  assert.ok(
    sheet.includes('מצב פרסום חכם'),
    'and must say where the interval is chosen, since this sheet no longer chooses it',
  );
  assert.ok(
    library.includes('truncated'),
    'the usage read has a ceiling, and a ceiling presented as a total is a made-up number',
  );

  /*
   * THE CEILING IS A DATA FACT, NOT A BANNER. The owner asked for the orange
   * strip at the top of the library to go: it opened the screen on a caveat
   * about counting instead of on his posts, and his customers read it as an
   * error. The flag above stays — listLibraryWithStats still reports a capped
   * read, and anything that wants to reason about it still can. What may not
   * come back is the page-level Notice that spent the first fold of a phone
   * explaining arithmetic.
   *
   * Comments are stripped first: a future note that merely NAMES the constant
   * must not fail this, only code that renders it again.
   */
  const libraryPage = readFileSync(new URL('../../src/app/social/library/page.tsx', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.ok(
    !libraryPage.includes('LIBRARY_USAGE_LIMIT'),
    'the library screen must not print the usage ceiling at the owner again',
  );
  assert.ok(
    !/truncated/.test(libraryPage),
    'and must not keep the state that drove that banner — a dead flag is how a deleted banner grows back',
  );

  console.log('content-library tests OK');
}

/* ==================================================================== */
/* ONE CLASSIFICATION, AND THE COUNTS THAT COME OUT OF IT               */
/*                                                                      */
/* Everything below runs in this process against the real modules. It   */
/* is a SIMULATION: there is no Supabase credential in this checkout,   */
/* so no test here touches a database and no campaign was run. The      */
/* queue is an in-memory table whose claim and status writes mirror the */
/* two workers' (pinned to their source at the end of this file), and   */
/* the view model is computed by the real campaignState().              */
/* ==================================================================== */
{
  // --- every status belongs to exactly one lifecycle, and the sublists agree
  assert.equal(ALL_QUEUE_STATUSES.length, 9, 'the CHECK constraint allows nine statuses');
  assert.equal(new Set(ALL_QUEUE_STATUSES).size, 9, 'no status listed twice');
  for (const s of ALL_QUEUE_STATUSES) {
    const lifecycles = [TERMINAL_STATUSES, WAITING_LIST, IN_FLIGHT_STATUSES].filter((l) => l.includes(s));
    assert.equal(lifecycles.length, 1, `${s} must belong to exactly one lifecycle, not ${lifecycles.length}`);
    assert.ok(QUEUE_LIFECYCLE[s], `${s} must have a lifecycle`);
  }
  assert.deepEqual(TERMINAL_STATUSES, ['published', 'failed', 'skipped']);
  assert.deepEqual(IN_FLIGHT_STATUSES, ['publishing']);
  // A row a person must touch is waiting, not running: calling it "running"
  // is what let a run read "רץ" for ever with a bar that could never fill.
  for (const s of NEEDS_HUMAN_STATUSES) assert.ok(isOpen(s) && !isTerminal(s), `${s} is not finished`);
  assert.ok(!IN_FLIGHT_STATUSES.includes('awaiting_confirmation'), 'awaiting_confirmation waits for a person');
  // Cancel acts on exactly what "waiting" means, so a dialog cannot promise a
  // number the write will not deliver.
  assert.deepEqual([...CANCELLABLE_STATUSES].sort(), [...WAITING_LIST].sort());
  assert.ok(!CANCELLABLE_STATUSES.includes('publishing'), 'a job already running is left to finish');
  for (const s of ['scheduled', 'paused', 'manual_pending', 'needs_attention', 'awaiting_confirmation'] as QueueStatus[]) {
    assert.ok(CANCELLABLE_STATUSES.includes(s), `${s} must be cancellable — manual_pending used to survive every cancel path`);
  }
  assert.deepEqual([...OPEN_STATUSES].sort(), [...WAITING_LIST, ...IN_FLIGHT_STATUSES].sort());

  // --- summarizeQueue partitions the table exactly once
  const counts = Object.fromEntries(ALL_QUEUE_STATUSES.map((s, i) => [s, i + 1])) as Record<QueueStatus, number>;
  const sum = summarizeQueue(counts);
  assert.equal(sum.total, 45);
  assert.equal(sum.terminal + sum.waiting + sum.inFlight, sum.total, 'the three lifecycles must cover every row');
  assert.equal(sum.queued + sum.needsHuman, sum.open, 'the two open tiles must cover every unfinished row');
  assert.equal(sum.cancellable, sum.waiting);
  assert.deepEqual(checkQueueInvariants(counts, sum).map((v) => v.code), ['unclaimable_waiting_rows']);
  const clean = { ...counts, paused: 0 };
  assert.deepEqual(checkQueueInvariants(clean), [], 'a queue with no phantom rows raises nothing');

  console.log('classification tests OK');
}

/* ------------------------------------------------ "הושלמו" vs "פורסמו" */
{
  const at = (m: number) => new Date(Date.UTC(2026, 8, 20, 12, m)).toISOString();
  const make = (statuses: QueueStatus[]): CampaignQueueRow[] =>
    statuses.map((status, i) => ({
      id: `r${i}`,
      status,
      scheduled_at: at(i),
      published_at: status === 'published' ? at(i) : null,
      target_id: `t${i}`,
      post_id: 'p1',
      target: { id: `t${i}`, name: `קבוצה ${i}` },
    }));

  // The owner's evening: 112 claimed, nothing published, everything skipped.
  const skippedOnly = campaignState(make(Array(112).fill('skipped')), { status: 'active' });
  assert.equal(skippedOnly.progress.published, 0);
  assert.equal(skippedOnly.progress.finished, 112);
  assert.equal(percentPublished(skippedOnly.progress), 0, 'a run that published nothing is not 100% anything');
  assert.equal(percentFinished(skippedOnly.progress), 100, 'but it HAS ended — that is a different number');
  assert.equal(campaignHeadline(skippedOnly), '0 מתוך 112 פורסמו · 112 דולגו');
  assert.ok(!campaignHeadline(skippedOnly).includes('הושלמו'), '"הושלמו" must not stand for "skipped"');
  assert.equal(skippedOnly.state, 'completed', 'the run did end — it just published nothing');

  const failedOnly = campaignState(make(Array(40).fill('failed')), { status: 'active' });
  assert.equal(percentPublished(failedOnly.progress), 0);
  assert.equal(campaignHeadline(failedOnly), '0 מתוך 40 פורסמו · 40 נכשלו');

  // Mixed, which is the case every string has to stay true for.
  const mixed = campaignState(
    make([...Array(6).fill('published'), ...Array(3).fill('skipped'), 'failed']),
    { status: 'active' },
  );
  /*
   * RE-POINTED, not weakened. These two pinned "1 נכשלו" — Hebrew puts one in
   * the singular, so that string was the defect ("לפני 1 שעות" is the same
   * bug, and it is the one the owner reported). The assertions still pin the
   * exact sentence, at the grammar campaign.ts now produces; three and above
   * are unchanged, so the plural branch is still covered on the same line.
   */
  assert.equal(campaignHeadline(mixed), '6 מתוך 10 פורסמו · 3 דולגו · פרסום אחד נכשל');
  assert.equal(percentPublished(mixed.progress), 60);
  assert.equal(percentFinished(mixed.progress), 100);
  assert.equal(unpublishedNote(mixed.progress), '3 דולגו · פרסום אחד נכשל');
  // All published: nothing to add, and no invented zero.
  const allGood = campaignState(make(Array(5).fill('published')), { status: 'active' });
  assert.equal(unpublishedNote(allGood.progress), '');
  assert.equal(campaignHeadline(allGood), '5 מתוך 5 פורסמו');

  console.log('headline tests OK');
}

/* --------------------------------------------- resolveState, exhaustively */
{
  const at = (m: number) => new Date(Date.UTC(2026, 8, 20, 12, m)).toISOString();
  const state = (statuses: QueueStatus[], campaign: 'active' | 'paused' | 'archived') =>
    campaignState(
      statuses.map((status, i) => ({
        id: `r${i}`,
        status,
        scheduled_at: at(i),
        published_at: status === 'published' ? at(i) : null,
        target_id: `t${i}`,
        post_id: 'p1',
        target: { id: `t${i}`, name: `קבוצה ${i}` },
      })),
      { status: campaign },
    );

  // Defect (B): every row terminal on a campaign record still marked paused.
  for (const rows of [['published', 'published'], ['skipped', 'skipped'], ['published', 'skipped', 'failed']] as QueueStatus[][]) {
    const s = state(rows, 'paused');
    assert.equal(s.state, 'completed', `nothing is being held back — ${rows.join('+')} must not read "מושהה"`);
    assert.equal(RUN_STATE_LABEL[s.state], 'הושלם');
    assert.equal(openRows(s.progress), 0);
    assert.deepEqual(checkCampaignInvariants(s, { campaignId: 'c1' }), [], 'and the invariants agree');
  }
  // Paused is still paused while rows are genuinely waiting — this is the one
  // honest paused case and the resume button really can act on it.
  const heldBack = state(['published', 'scheduled', 'scheduled'], 'paused');
  assert.equal(heldBack.state, 'paused');
  assert.equal(heldBack.progress.scheduled, 2);
  // A pause cannot hold back a job already in flight, nor a row waiting for a
  // person, so neither puts the card in 'paused' with a dead resume button.
  assert.equal(state(['published', 'publishing'], 'paused').state, 'running');
  assert.equal(state(['published', 'manual_pending'], 'paused').state, 'needs_attention');
  assert.equal(state(['published', 'awaiting_confirmation'], 'paused').state, 'needs_attention');
  // Archived always wins; an empty run has not started.
  assert.equal(state(['scheduled'], 'archived').state, 'stopped');
  assert.equal(campaignState([], { status: 'paused' }).state, 'not_started');
  // In flight is in flight, not finished.
  assert.equal(state(['published', 'publishing'], 'active').state, 'running');
  assert.equal(state(['scheduled', 'scheduled'], 'active').state, 'not_started');

  console.log('run-state tests OK');
}

/* ------------------------------------------------------ invariant checks */
{
  resetInvariantReports();
  const row = (id: string, status: QueueStatus): CampaignQueueRow => ({
    id,
    status,
    scheduled_at: '2026-09-20T12:00:00.000Z',
    published_at: null,
    target_id: `t-${id}`,
    post_id: 'p1',
    target: { id: `t-${id}`, name: id },
  });

  // I1 — a terminal row listed as upcoming.
  const broken = {
    progress: { total: 2, published: 1, failed: 0, skipped: 0, scheduled: 1, running: 0, manual: 0, finished: 1 },
    state: 'running' as const,
    upcoming: [row('q9', 'published')],
  };
  const v1 = checkCampaignInvariants(broken, { campaignId: 'c1' });
  assert.deepEqual(v1.map((v) => v.code), ['terminal_row_listed_as_upcoming']);
  assert.deepEqual(v1[0].meta.rowIds, ['q9'], 'the violation names the row');
  assert.deepEqual(v1[0].meta.statuses, ['published'], 'and the statuses involved');
  assert.equal(v1[0].meta.campaignId, 'c1', 'and the campaign');
  assert.ok(/[֐-׿]/.test(v1[0].message) && !/[A-Za-z]{4,}/.test(v1[0].message), 'Hebrew, never a raw error');

  // I2 — the buckets must add up to the total.
  const notPartitioned = {
    progress: { total: 10, published: 1, failed: 0, skipped: 0, scheduled: 1, running: 0, manual: 0, finished: 1 },
    state: 'running' as const,
    upcoming: [row('q1', 'scheduled')],
  };
  assert.ok(checkCampaignInvariants(notPartitioned).some((v) => v.code === 'counts_do_not_partition_total'));

  // I3 — paused with nothing waiting. I4 — completed with rows still open.
  const pausedEmpty = {
    progress: { total: 3, published: 3, failed: 0, skipped: 0, scheduled: 0, running: 0, manual: 0, finished: 3 },
    state: 'paused' as const,
    upcoming: [],
  };
  assert.deepEqual(checkCampaignInvariants(pausedEmpty).map((v) => v.code), ['paused_with_nothing_waiting']);
  const doneButOpen = {
    progress: { total: 3, published: 2, failed: 0, skipped: 0, scheduled: 1, running: 0, manual: 0, finished: 2 },
    state: 'completed' as const,
    upcoming: [row('q3', 'scheduled')],
  };
  const v4 = checkCampaignInvariants(doneButOpen, { campaignId: 'c9' });
  assert.deepEqual(v4.map((v) => v.code), ['completed_with_open_rows']);
  assert.deepEqual(v4[0].meta.rowIds, ['q3']);

  // I5 — a waiting row no worker can ever claim is named, not counted silently.
  const phantom = {
    progress: { total: 1, published: 0, failed: 0, skipped: 0, scheduled: 1, running: 0, manual: 0, finished: 0 },
    state: 'not_started' as const,
    upcoming: [row('q7', 'paused')],
  };
  assert.deepEqual(checkCampaignInvariants(phantom).map((v) => v.code), ['unclaimable_waiting_rows']);

  /*
   * ─── I6 — "רץ" WITHOUT A MACHINE FACT, AND AT WHICH SCOPE ─────────────
   *
   * THE ONE THE OWNER REPORTED, twice in his activity log at 02:34 in the
   * morning: "אי-התאמה בספירת הפרסומים — הסבב מסומן כרץ, אך אף פרסום לא יצא
   * ואף פרסום לא נמצא כרגע בעבודה."
   *
   * Nothing was wrong with the round. resolveState() decides 'running' from
   * `startedAt !== null || progress.published > 0` — the first of those is the
   * round's FIRST publication EVER — and this check re-read only the second,
   * which is TODAY'S for a repeating round (CampaignState.todayOnly). So the
   * two asked one question at two scopes and disagreed by construction:
   *
   *   • every night, for every repeating round, between midnight and the
   *     day's first publication;
   *   • and all day whenever the PC is off, which is what he was looking at.
   *
   * His round had published 7,522 times. The invariant was comparing that
   * against a counter that resets at midnight.
   */
  const repeatingOvernight = {
    progress: { total: 205, published: 0, failed: 0, skipped: 0, scheduled: 205, running: 0, manual: 0, finished: 0 },
    state: 'running' as const,
    upcoming: [],
    /* Today's slice is empty; the round's life is not. */
    everPublished: 7522,
    startedAt: '2026-10-01T06:00:00.000Z',
    todayOnly: true,
  };
  assert.deepEqual(
    checkCampaignInvariants(repeatingOvernight).map((v) => v.code),
    [],
    'A REPEATING ROUND BETWEEN MIDNIGHT AND ITS FIRST PUBLICATION IS NOT A CONTRADICTION — it is a counter that resets, measured against a history that does not',
  );

  /* And the round this check is actually about is still caught: no row in
     flight, nothing published today, nothing ever published, no first
     publication on record — and still marked running. */
  const runningOnNothing = {
    ...repeatingOvernight,
    everPublished: 0,
    startedAt: null,
  };
  assert.deepEqual(
    checkCampaignInvariants(runningOnNothing).map((v) => v.code),
    ['running_without_a_machine_fact'],
    'while a round marked running with no machine fact at ANY scope is still reported',
  );
  /* A worker holding a row is a machine fact on its own, history or not. */
  assert.deepEqual(
    checkCampaignInvariants({
      ...runningOnNothing,
      progress: { ...runningOnNothing.progress, scheduled: 204, running: 1 },
    }).map((v) => v.code),
    [],
    'and so is a row a worker is holding right now',
  );
  /*
   * A BARE STATE READS AS "NO HISTORY", which is the behaviour this check had
   * before the lifetime fields existed. The fields are optional, and
   * `undefined !== null` is TRUE — so reading `startedAt !== null` would have
   * silenced I6 for every caller that passes neither.
   */
  assert.deepEqual(
    checkCampaignInvariants({ progress: runningOnNothing.progress, state: 'running' as const, upcoming: [] }).map((v) => v.code),
    ['running_without_a_machine_fact'],
    'a caller that makes no claim about the round\u2019s history gets the strict reading',
  );

  // Reported once per subject, so a 5-second poll cannot flood the owner's log.
  resetInvariantReports();
  assert.equal(takeUnreported(checkCampaignInvariants(pausedEmpty), 'campaign:c1').length, 1);
  assert.equal(takeUnreported(checkCampaignInvariants(pausedEmpty), 'campaign:c1').length, 0);
  assert.equal(takeUnreported(checkCampaignInvariants(pausedEmpty), 'campaign:c2').length, 1, 'a different run is a different subject');

  console.log('invariant tests OK');
}

/* ==================================================================== */
/* A 28-PUBLICATION RUN, END TO END                                     */
/*                                                                      */
/* Deterministic and in-process. The queue below is an in-memory table;  */
/* its claim is the same compare-and-set both workers issue             */
/* (UPDATE … SET status='publishing' WHERE id=? AND status='scheduled'),*/
/* and every outcome write is one the real workers make. NOTHING HERE   */
/* TALKS TO A DATABASE — there is no Supabase credential in this        */
/* checkout, so this reproduces the bookkeeping, not a real run. The    */
/* view model on top is the real campaignState(); the tiles are the     */
/* real summarizeQueue().                                               */
/* ==================================================================== */

interface SimRow {
  id: string;
  status: QueueStatus;
  scheduled_at: string;
  published_at: string | null;
  target_id: string;
  post_id: string;
  attempts: number;
  worker_id: string | null;
}

class SimQueue {
  rows: SimRow[] = [];

  constructor(n: number) {
    for (let i = 0; i < n; i += 1) {
      this.rows.push({
        id: `q${String(i + 1).padStart(2, '0')}`,
        status: 'scheduled',
        scheduled_at: new Date(Date.UTC(2026, 8, 20, 9, i * 20)).toISOString(),
        published_at: null,
        target_id: `t${i + 1}`,
        post_id: 'p1',
        attempts: 0,
        worker_id: null,
      });
    }
  }

  get(id: string): SimRow {
    const row = this.rows.find((r) => r.id === id);
    assert.ok(row, `no such row ${id}`);
    return row;
  }

  /** The workers' atomic claim: it moves the row only if it is still scheduled. */
  claim(id: string, workerId: string | null): boolean {
    const row = this.get(id);
    if (row.status !== 'scheduled') return false;
    row.status = 'publishing';
    row.attempts += 1;
    row.worker_id = workerId;
    return true;
  }

  patch(id: string, p: Partial<SimRow>): void {
    Object.assign(this.get(id), p);
  }

  /** worker/social-worker.ts recovers the rows IT left behind, on startup. */
  recover(workerId: string): string[] {
    const hit = this.rows.filter((r) => r.worker_id === workerId && (r.status === 'publishing' || r.status === 'awaiting_confirmation'));
    for (const r of hit) r.status = 'needs_attention';
    return hit.map((r) => r.id);
  }

  /** client.ts retryQueueItem: guarded, and it clears the worker that held it. */
  retry(id: string): boolean {
    const row = this.get(id);
    if (!['failed', 'skipped', 'needs_attention', 'scheduled', 'paused'].includes(row.status)) return false;
    row.status = 'scheduled';
    row.worker_id = null;
    return true;
  }

  /** What campaignStates()/campaignQueue() hand the card. `order` is the read's. */
  read(order: 'asc' | 'desc' = 'asc'): CampaignQueueRow[] {
    const copy = this.rows.map((r) => ({
      id: r.id,
      status: r.status,
      scheduled_at: r.scheduled_at,
      published_at: r.published_at,
      target_id: r.target_id,
      post_id: r.post_id,
      target: { id: r.target_id, name: `קבוצה ${r.target_id}` },
    }));
    copy.sort((a, b) => (order === 'asc' ? 1 : -1) * a.scheduled_at.localeCompare(b.scheduled_at));
    return copy;
  }

  /** countByStatus(), exactly: one number per status, over the whole table. */
  counts(): Record<QueueStatus, number> {
    const out = Object.fromEntries(ALL_QUEUE_STATUSES.map((s) => [s, 0])) as Record<QueueStatus, number>;
    for (const r of this.rows) out[r.status] += 1;
    return out;
  }
}

/** One publication, as the workers write it. */
function simPublish(q: SimQueue, id: string, minute: number): void {
  assert.ok(q.claim(id, 'worker-pc'), `${id} must be claimable`);
  q.patch(id, { status: 'published', published_at: new Date(Date.UTC(2026, 8, 20, 10, minute)).toISOString(), worker_id: null });
}

/** What the run card and the dashboard both say, from one set of rows. */
function screen(q: SimQueue, campaign: 'active' | 'paused' | 'archived' = 'active') {
  const state = campaignState(q.read('asc'), { status: campaign });
  const summary = summarizeQueue(q.counts());
  return {
    headline: campaignHeadline(state),
    percentPublished: percentPublished(state.progress),
    percentFinished: percentFinished(state.progress),
    runState: RUN_STATE_LABEL[state.state],
    cardPublished: state.progress.published,
    cardOpen: openRows(state.progress),
    cardUpcoming: state.upcoming.length,
    tileQueued: summary.queued,
    tileNeedsYou: summary.needsHuman,
    tileFailed: summary.failed,
    state,
    summary,
  };
}

const scenario: { step: string; line: string }[] = [];
{
  resetInvariantReports();
  const q = new SimQueue(28);
  const note = (step: string, s: ReturnType<typeof screen>) => {
    scenario.push({
      step,
      line: `${s.runState.padEnd(10)} | ${s.headline.padEnd(42)} | פורסמו ${String(s.cardPublished).padStart(2)} | ${String(s.percentPublished).padStart(3)}% פורסמו | ${String(s.percentFinished).padStart(3)}% הסתיימו | פתוחים ${String(s.cardOpen).padStart(2)} | קרובים ${String(s.cardUpcoming).padStart(2)} | אריח-בתור ${String(s.tileQueued).padStart(2)} | אריח-דורשים ${s.tileNeedsYou}`,
    });
  };
  /** After every step: the card and the tiles must be describing one queue. */
  const agree = (s: ReturnType<typeof screen>, where: string) => {
    assert.deepEqual(checkCampaignInvariants(s.state, { campaignId: 'c-28' }), [], `${where}: campaign invariants`);
    assert.deepEqual(checkQueueInvariants(q.counts()), [], `${where}: queue invariants`);
    // The card's open rows and the dashboard's two open tiles are the same rows.
    assert.equal(s.cardOpen, s.tileQueued + s.tileNeedsYou, `${where}: the card and the tiles must count the same unfinished rows`);
    assert.equal(s.cardUpcoming, s.cardOpen, `${where}: "upcoming" is exactly what has not finished`);
    // A terminal row is never in a pending or upcoming result.
    for (const r of s.state.upcoming) assert.ok(!isTerminal(r.status), `${where}: ${r.id} is finished and must not be listed as upcoming`);
    // The buckets partition the total, once.
    const p = s.state.progress;
    assert.equal(p.published + p.failed + p.skipped + p.scheduled + p.running + p.manual, p.total, `${where}: partition`);
  };

  // --- 1. before anything runs
  let s = screen(q);
  assert.equal(s.runState, 'טרם התחיל');
  assert.equal(s.percentPublished, 0);
  assert.equal(s.cardOpen, 28);
  assert.equal(s.tileQueued, 28);
  agree(s, 'step 1');
  note('1. לפני ההפעלה', s);

  // --- 2. ten publications go out
  for (let i = 1; i <= 10; i += 1) simPublish(q, `q${String(i).padStart(2, '0')}`, i);
  s = screen(q);
  assert.equal(s.cardPublished, 10);
  assert.equal(s.runState, 'רץ');
  assert.equal(s.percentPublished, 36);
  agree(s, 'step 2');
  note('2. עשרה פורסמו', s);

  // --- 3. three are skipped by the rules engine (already published there)
  for (const id of ['q11', 'q12', 'q13']) {
    assert.ok(q.claim(id, 'worker-pc'));
    q.patch(id, { status: 'skipped', worker_id: null });
  }
  s = screen(q);
  assert.equal(s.state.progress.finished, 13, 'thirteen rows have ended');
  assert.equal(s.cardPublished, 10, 'but only ten published');
  assert.ok(s.headline.startsWith('10 מתוך 28 פורסמו'), `headline must not call a skip a publication: ${s.headline}`);
  assert.ok(s.headline.includes('3 דולגו'));
  assert.equal(s.percentPublished, 36);
  assert.equal(s.percentFinished, 46);
  agree(s, 'step 3');
  note('3. שלושה דולגו', s);

  // --- 4. the PC worker claims a row and dies mid-publication
  assert.ok(q.claim('q14', 'worker-pc'));
  s = screen(q);
  assert.equal(s.state.progress.running, 1, 'the claimed row is in flight');
  assert.equal(s.runState, 'רץ');
  assert.notEqual(s.runState, 'הושלם');
  assert.ok(s.state.upcoming.some((r) => r.id === 'q14'), 'an in-flight row has not finished');
  agree(s, 'step 4 (worker died mid-row)');
  note('4. ה-worker נפל באמצע', s);

  // --- 4b. a second worker cannot take the same row — no double publication
  assert.equal(q.claim('q14', 'worker-vercel'), false, 'a claimed row is not claimable again');
  assert.equal(q.get('q14').status, 'publishing');
  assert.equal(q.get('q14').attempts, 1, 'a refused claim spends no attempt');

  // --- 5. the worker restarts and recovers what IT left behind
  assert.deepEqual(q.recover('worker-pc'), ['q14']);
  s = screen(q);
  assert.equal(q.get('q14').status, 'needs_attention');
  assert.equal(s.state.progress.running, 0);
  assert.equal(s.state.progress.manual, 1);
  assert.equal(s.tileNeedsYou, 1, 'the dashboard shows the recovered row as needing a person');
  assert.notEqual(s.runState, 'הושלם');
  agree(s, 'step 5 (worker restarted)');
  note('5. ה-worker עלה מחדש', s);

  // --- 6. the same rows re-read in the opposite database order: same screen
  const asc = campaignState(q.read('asc'), { status: 'active' });
  const desc = campaignState(q.read('desc'), { status: 'active' });
  assert.deepEqual(desc.progress, asc.progress, 'a page refresh must not change a single number');
  assert.equal(desc.state, asc.state);
  assert.deepEqual(desc.upcoming.map((r) => r.id), asc.upcoming.map((r) => r.id), 'and upcoming stays soonest-first whatever order the read returned');
  assert.equal(desc.nextAt, asc.nextAt);
  note('6. רענון הדף (אותן שורות)', screen(q));

  // --- 7. the owner retries the recovered row; it publishes exactly once
  assert.ok(q.retry('q14'));
  assert.equal(q.get('q14').status, 'scheduled');
  simPublish(q, 'q14', 14);
  assert.equal(q.get('q14').status, 'published');
  assert.equal(q.claim('q14', 'worker-pc'), false, 'a published row can never be claimed again');
  assert.equal(q.rows.filter((r) => r.id === 'q14' && r.status === 'published').length, 1, 'one row, one publication');
  s = screen(q);
  assert.equal(s.cardPublished, 11);
  agree(s, 'step 7 (retry after a crash)');
  note('7. ניסיון חוזר אחרי נפילה', s);

  // --- 8. one row fails for good; one fails and is retried into a publication
  for (const id of ['q15', 'q16']) {
    assert.ok(q.claim(id, 'worker-pc'));
    q.patch(id, { status: 'failed', worker_id: null });
  }
  s = screen(q);
  assert.equal(s.tileFailed, 2);
  assert.ok(s.headline.includes('2 נכשלו'));
  agree(s, 'step 8 (two failures)');
  note('8. שניים נכשלו', s);

  assert.ok(q.retry('q16'));
  simPublish(q, 'q16', 16);
  s = screen(q);
  assert.equal(s.tileFailed, 1, 'a retried failure stops being a failure');
  assert.equal(s.cardPublished, 12);
  agree(s, 'step 9 (retry after failure)');
  note('9. ניסיון חוזר אחרי כישלון', s);

  // --- 9. the rest go out
  for (let i = 17; i <= 28; i += 1) simPublish(q, `q${i}`, i);
  s = screen(q);

  // --- 10. the finished run: nothing may read as pending, anywhere
  assert.equal(s.state.progress.total, 28);
  assert.equal(s.state.progress.published, 24);
  assert.equal(s.state.progress.skipped, 3);
  assert.equal(s.state.progress.failed, 1);
  assert.equal(s.state.progress.finished, 28);
  assert.equal(openRows(s.state.progress), 0);
  assert.equal(s.cardUpcoming, 0, 'a completed run lists nothing as upcoming');
  assert.equal(s.tileQueued, 0, 'and the dashboard counts nothing as queued');
  assert.equal(s.tileNeedsYou, 0);
  assert.equal(s.summary.cancellable, 0, 'and "delete everything waiting" would delete nothing');
  assert.equal(s.runState, 'הושלם');
  assert.equal(s.percentFinished, 100);
  assert.equal(s.percentPublished, 86, 'the bar shows publications, and 4 of 28 never published');
  // RE-POINTED with the two above: one failure is "פרסום אחד נכשל" now.
  assert.equal(s.headline, '24 מתוך 28 פורסמו · 3 דולגו · פרסום אחד נכשל');
  agree(s, 'step 10 (finished)');
  note('10. אחרי השורה האחרונה', s);

  // The same finished run on a campaign record still marked paused — defect (B).
  const stale = screen(q, 'paused');
  assert.equal(stale.runState, 'הושלם', 'a run with nothing waiting is never "מושהה"');
  assert.deepEqual(checkCampaignInvariants(stale.state, { campaignId: 'c-28' }), []);
  // And re-reading it, in either order, says the same thing.
  assert.deepEqual(campaignState(q.read('desc'), { status: 'paused' }).progress, stale.state.progress);

  console.log('28-publication campaign tests OK');
}

/* --------------------------------------------------- truncated reads */
{
  // campaignStates() caps its read and orders by scheduled_at ASC, so what is
  // dropped is the still-scheduled future — a capped read makes a run look
  // MORE finished than it is. It must not be presented as a total.
  const rows: CampaignQueueRow[] = Array.from({ length: 14 }, (_, i) => ({
    id: `q${i}`,
    status: 'published' as QueueStatus,
    scheduled_at: new Date(Date.UTC(2026, 8, 20, 9, i)).toISOString(),
    published_at: new Date(Date.UTC(2026, 8, 20, 9, i)).toISOString(),
    target_id: `t${i}`,
    post_id: 'p1',
    target: { id: `t${i}`, name: `קבוצה ${i}` },
  }));
  const capped = campaignState(rows, { status: 'active' }, { truncated: true });
  assert.equal(capped.truncated, true, 'the state carries the flag the screen renders');
  assert.equal(percentPublished(capped.progress), 100, 'of the rows it read — which is why the screen must say so');
  const whole = campaignState(rows, { status: 'active' });
  assert.equal(whole.truncated, false, 'an untruncated read is not flagged');

  // The screens that draw it must disclose it rather than print a bare total.
  const hero = readFileSync('src/components/social/LiveCampaignHero.tsx', 'utf8');
  assert.ok(hero.includes('state.truncated'), 'the hero must disclose a capped read');
  const runPage = readFileSync('src/app/social/campaigns/[id]/page.tsx', 'utf8');
  assert.ok(runPage.includes('state?.truncated'), 'the run page must disclose a capped read');
  const client = readFileSync('src/lib/social/client.ts', 'utf8');
  /*
   * THE CEILING IS STILL DETECTED — on BOTH reads now, and the flag means what
   * it always meant to its readers: the numbers on this state are not the
   * round's totals.
   *
   * It was one account-wide ascending read, so one `rows.length >= LIMIT`.
   * That read answered two questions it could not both answer — a complete
   * account of what is waiting, and a bounded sample of what is over — and the
   * 28/28 card is what came out. It is two reads now (open rows, which v20's
   * one-open-row-per-group index bounds, and a newest-first preview of
   * finished ones), and the fallback may only trust the rows when NEITHER hit
   * its ceiling. With the v27 view present the counts are exact and the flag
   * is false whatever the previews did.
   */
  assert.ok(client.includes('const openTruncated = openRows.length >= CAMPAIGN_ROLLUP_LIMIT;'), 'campaignStates must detect the open read\u2019s ceiling');
  assert.ok(client.includes('const doneTruncated = doneRows.length >= ROLLUP_DONE_LIMIT;'), 'and the finished preview\u2019s');
  assert.ok(client.includes('const rowsAreWhole = !openTruncated && !doneTruncated;'), 'and may only count rows when neither was cut');
  assert.ok(client.includes('truncated: exact ? false : !sliceIsWhole(todayOnly),'), 'exact counts clear the flag; anything else asks the question of the slice the numbers actually came from');
  /*
   * AND THE OPEN CEILING IS THE FIRST TERM, UNCONDITIONALLY. It is the 28/28
   * guard: resolveState() ends a round exactly when openRows(progress) is
   * zero, and that figure is built from the open read alone, so a cut open
   * read must flag however the round is scoped.
   */
  assert.ok(
    client.includes('const sliceIsWhole = (todayOnly: boolean): boolean => !openTruncated && (todayOnly ? todayIsWhole : !doneTruncated);'),
    'wholeness is per scope, and the open ceiling is never relaxed',
  );
  /* Today is read by when a row was DUE. published_at is null on every failed
     and skipped row, so a published_at window would silently drop them. */
  assert.ok(client.includes(".gte('scheduled_at', dayStart.toISOString())"), 'the today read is bounded by when a row was due');
  assert.ok(client.includes(".lt('scheduled_at', dayEnd.toISOString())"), 'and closed at the next midnight, in the owner\u2019s timezone');
  assert.ok(client.includes('todayIsWhole = todayRows.length < CAMPAIGN_ROLLUP_LIMIT;'), 'and the new read discloses its own ceiling rather than trusting it');
  /* Two reads can return the same row. Counting it twice makes a total too
     BIG — the mirror image of the fault this whole function guards. */
  assert.ok(client.includes('if (seen.has(row.id)) continue;'), 'a row reachable from two reads is counted once');
  /* AND A FAILED READ IS NOT A MISSING VIEW. Swallowing both put the 28/28
     card back on screen the moment the phone lost signal. */
  assert.ok(client.includes('if (countRes.error && !isMissingRelation(countRes.error)) throw friendlyError(countRes.error);'), 'a failed counts read is raised, not mistaken for a database without the view');
  assert.ok(client.includes('truncated: rows.length >= CAMPAIGN_QUEUE_LIMIT'), 'campaignQueue must report its ceiling');
  // countByStatus stopped being truncatable at all: exact head counts, no rows.
  assert.ok(client.includes("select('id', { count: 'exact', head: true }).eq('status', status)"), 'the tiles must use exact counts');
  assert.ok(!/from\('social_queue'\)\.select\('status'\)/.test(client), 'the old unbounded select(status) must be gone');

  console.log('truncation tests OK');
}

/* ------------------------- the app still reads the one classification */
{
  const pin = (what: string, src: string, needle: string) =>
    assert.ok(src.includes(needle), `${what} drifted from the single classification: ${needle}`);

  const dash = readFileSync('src/app/social/page.tsx', 'utf8');
  // The "next publications" list is read ascending: the limit is applied after
  // the sort, so descending returned the FURTHEST-OUT rows.
  pin('dashboard upcoming', dash, "listQueue({ status: AUTOMATIC_WAITING_STATUSES, limit: UPCOMING_LIMIT, order: 'asc' })");
  /*
   * RE-POINTED, AND THE RULE IS UNCHANGED. "ב ממתינים בתור לרשום רק את המספר
   * פוסטים שמתוזמנים עד סוף היום ב 00:00" — the tile shows the rows due before
   * the next LOCAL midnight now, not the whole queue.
   *
   * The rule here was never "the tile must read summary.queued": it is that
   * the dashboard reads the ONE classification in status.ts rather than
   * re-deriving who is waiting. data.waitingToday still does — it is
   * countWaitingWithin(), which filters on AUTOMATIC_WAITING_STATUSES — so the
   * needle moves to the figure and a second pin below holds the classification
   * at its source. A hand-written list of statuses on this screen would still
   * be the drift this block exists to catch.
   */
  /* The four tiles became one panel with four columns — "לא ארבע כרטיסיות
     נפרדות" — so the figure is a field on an item rather than a prop on a
     card. The rule is untouched: the dashboard reads the one classification
     instead of re-deriving who is waiting. */
  pin('dashboard tiles', dash, 'value: data.waitingToday');
  pin('the today figure is the one classification, date-scoped', readFileSync('src/lib/social/client.ts', 'utf8'), ".in('status', AUTOMATIC_WAITING_STATUSES as unknown as string[])");
  /*
   * AND THE REST OF THE QUEUE IS STILL ON SCREEN. A tile scoped to today that
   * silently dropped the other rows would be the honest figure on a dishonest
   * screen: the owner taps it, lands on a list of all of them, and concludes
   * the tile is broken. The sub-line names them, which is also what makes the
   * arithmetic add up against the "הפרסומים הקרובים" card below, which still
   * prints the whole queue.
   */
  pin('dashboard names the rows after midnight', dash, 'summary.automaticWaiting - data.waitingToday} אחרי חצות');
  /*
   * ─── 12.12.2026 · ועכשיו השבב אכן של היום ──────────────────
   *
   *   "למה למחוק 304 שיש רק 97 בתור?"
   *   "שאפס הכל יהיה רק ליום פרסום הנוכחי."
   *
   * The rule here has not changed, it has been met the other way round: the
   * chip must not promise a scope it does not have. It used to say "הכל"
   * because it cleared everything; now it is bounded to today and says so, and
   * the number it carries is the one the tile beside it shows. The full clear
   * lives on the panic button at the foot of the screen, whose own dialog
   * states that it reaches the days ahead.
   */
  pin('the reset chip is today-scoped and says so', dash, "label: 'אפס את היום'");
  pin('and carries the tile\u2019s own number', dash, 'action: data.waitingToday');
  pin('and the write is told the scope', dash, 'discardQueue(false, true)');
  pin('while the panic button still clears everything', dash, 'discardQueue(true)');
  /*
   * ─── 12.12.2026 · והאיפוס שוכח גם את התוכנית ───────────────
   *
   *   "עשיתי איפוס ... החזרתי שוב את הקמפיין, אמורים לצאת 40
   *    פוסטים — למה בממתינים הוא מראה 0?"
   *
   * Because the reset wrote to one table. The rows went to 'skipped' and
   * social_schedules.planned_until — "this schedule is laid out to here" —
   * stayed stamped at the end of today, so plan.ts's `plannedAhead` was true
   * and the emptied queue could not refill until tomorrow. Nothing on the
   * switch-off-and-on path clears it either.
   *
   * The clear comes BEFORE the cancel: a failure then destroys nothing and
   * says so, instead of emptying his queue and leaving it unable to refill
   * while the screen reports success.
   *
   * ACTIVE ONLY — a 'now'/'once'/'drip' schedule is retired the moment it is
   * laid out and carries the stamp for that reason; clearing it would re-plan
   * a round that has already gone out.
   */
  const resetSrc = readFileSync(new URL('../../src/lib/social/client.ts', import.meta.url), 'utf8');
  pin('the reset clears the planner stamp too', resetSrc, "update({ planned_until: null })");
  pin('and only on schedules that are still live', resetSrc, ".in('id', schedules).eq('active', true)");
  {
    const fn = resetSrc.slice(resetSrc.indexOf('export async function cancelAllScheduled'));
    const body = fn.slice(0, fn.indexOf('\n}\n'));
    assert.ok(
      body.indexOf('planned_until') < body.indexOf("skip_reason: 'בוטל"),
      'והוא נמחק לפני הביטול — כשל שם לא משאיר תור מרוקן שלא יכול להתמלא',
    );
  }
  /*
   * RE-POINTED. needsHuman no longer has a tile of its own — it read 0 on
   * every screenshot the owner sent, and a tile that is always zero teaches
   * people to stop reading the row, so its place went to the comments. The
   * rule here was never "there must be a tile": it is that the dashboard reads
   * the ONE classification in status.ts instead of re-deriving who is waiting.
   * So the needle moves to where the figure moved — the queue tile's own
   * sub-line, which is what keeps a publication waiting for a person from
   * disappearing off this row entirely.
   */
  /*
   * RE-POINTED AGAIN, 12.12.2026, AND THE RULE IS STILL UNCHANGED.
   *
   *   "שיקרה נתונים רק של מה שדורש טיפול שלי מאותו יום פרסום ולא כמו שיש
   *    מלפני חודש חודשיים."
   *
   * הספירה צומצמה ליום אחד — 396 שורות על המסד החי, הישנה מ-30.09, ואחת
   * מהיום. מה שלא השתנה הוא מה שנעוץ כאן: הדשבורד עדיין לא גוזר בעצמו מי
   * ממתין לאדם. countNeedsHumanSince קוראת את NEEDS_HUMAN_STATUSES מ-status.ts,
   * אותה רשימה בדיוק שהסיווג בנוי ממנה, ולכן הסיווג נשאר אחד. מה שהוסף הוא
   * חלון זמן, לא רשימת סטטוסים שנייה — והנעיצה השנייה למטה אוכפת את זה.
   */
  pin('dashboard needs-you count', dash, '`${data.needsHumanToday} דורשים אתכם`');
  pin('and the day-scoped count still reads the one classification',
      readFileSync('src/lib/social/client.ts', 'utf8'),
      ".in('status', NEEDS_HUMAN_STATUSES as unknown as string[])");
  /*
   * AND THE TILE IS NOW THE ONLY PLACE IT IS SAID — "תמחק את ההתראות
   * הכתומות האלה זה סתם מלחיץ".
   *
   * There used to be a banner above this row as well, louder than the tile
   * ever was, counting the same rows minus the ones this device had been
   * told about (lib/social/seen.ts) and dismissible for exactly that reason.
   * Rows waiting on a person stop nothing — the banner's own body said so —
   * so it raised an amber system state, an amber dot on every screen and a
   * bar across the dashboard over work that was waiting patiently.
   *
   * The banner, the watermark and the per-poll count that fed it are gone.
   * The sub-line pinned above is what carries the fact now, which is why that
   * pin matters more than it did.
   */
  pin('dashboard needs-you is the tile only', dash, '`${data.needsHumanToday} דורשים אתכם`');
  /*
   * The cap is never printed as a total — and the rule got STRONGER when this
   * card became a window on the next 24 hours rather than the whole queue.
   *
   * Two numbers are on it and each has one honest source: how many are due
   * inside the window (data.upcomingSoon, an exact head count from the
   * database) and how many are waiting TODAY (data.waitingToday, the same
   * figure the "בתור" tile reads). Neither may be `soon.length` or
   * `data.upcoming.length` — both of those are the capped read.
   *
   * RE-POINTED AT THE SECOND FIGURE, and the rule is unchanged while the
   * number it names has moved. It was `summary.queued`, the whole queue on
   * every day it holds, and the owner made that a standing rule rather than a
   * bug: "מהיום כלל ברזל, חישוב של ממתינים בתור זה רק מה שאמור לצאת באותו
   * היום." On his screen the tile said 285 and this card said 560, ten
   * centimetres apart, on a day that was going to publish 285.
   *
   * `summary.queued` is still the right thing to GATE on — a PC that is off
   * while work is queued is a problem whichever day the work belongs to — so
   * the rule is about printing. worker/test/waiting-today.test.ts holds it as
   * a negative across the whole screen, which is what stops a fourth surface
   * being written the old way.
   */
  /*
   * ─── RE-POINTED 09.11.2026 — THE CARD IS GONE, THE RULE IS NOT ──────────
   *
   *   "תמחק את המלבן של הפרסומים הקרובים, יש לי כבר למעלה מלבן עם שורות
   *    של תור פרסומים"
   *
   * Five pins above held the subtitle and footer of "הפרסומים הקרובים" to
   * sources that were not capped arrays. That card was deleted as a duplicate
   * of "תור פרסומים" higher up the same screen, and with it went
   * data.upcomingSoon, the 24-hour window and the extra countWaitingWithin()
   * head count that fed it.
   *
   * What the pins were really protecting outlives the card and is asserted
   * here instead: a capped read's LENGTH may never be printed as a total,
   * anywhere on this screen. `data.upcoming` is still read (capped at
   * UPCOMING_LIMIT) and still feeds the queue card, so the trap is still
   * loaded — it just has no card left to spring on. The one surviving count
   * sentence, "ממתינים בתור להיום", keeps its pin because it is still drawn,
   * on the tile.
   */
  pin('the queue tile still counts TODAY, from the one honest source', dash, 'value: data.waitingToday,');
  pin('and what falls after midnight is named, never dropped', dash, '`ועוד ${summary.automaticWaiting - data.waitingToday} אחרי חצות`');
  assert.ok(!dash.includes('data.upcoming.length} ממתינים'), 'a capped array length must not be printed as the queue');
  assert.ok(!dash.includes('data.upcoming.length}'), 'nor anywhere else: `upcoming` is read with a limit and its length is a ceiling, not a fact');
  assert.ok(!dash.includes('upcomingSoon'), 'the deleted card\'s head count is gone with it — one query fewer on every poll');
  assert.ok(!dash.includes('<Timeline'), 'the duplicate upcoming list is gone; "תור פרסומים" above is the only place this screen answers "what is next"');
  /*
   * THE READ STAYS ASCENDING, AND THAT SURVIVES THE CARD.
   *
   * The 24-hour window and its filter went with "הפרסומים הקרובים" on
   * 09.11.2026 — the queue card above draws a fixed five and has no window of
   * its own. What must not change is the ORDER: the limit is applied after the
   * sort, so a newest-first read would hand those five the FURTHEST-OUT rows
   * in the queue while calling the first of them the next one. That is the
   * trap the read's own comment describes, and it is now the only half left.
   */
  pin('upcoming read stays ascending', dash, "order: 'asc' }");
  assert.ok(!dash.includes('const UPCOMING_WINDOW_HOURS'), 'the deleted card\'s 24-hour window is gone with it — the name survives only in the note that records its removal');
  assert.ok(!dash.includes('soonCutoff ='), 'and so is the cutoff it was computed into');
  /*
   * NO DESTRUCTIVE CONTROL IN THIS CARD'S HEADER. "למעלה תמחק אפס והכל."
   * Both doors to discardQueue() that the owner kept are elsewhere on this
   * screen — the "ממתינים בתור" tile's chip and the button at the foot — so
   * this asserts the count, not its absence: losing them all would be losing
   * the feature.
   */
  assert.equal(
    (dash.match(/discardQueue\(/g) ?? []).length,
    3,
    'the reset lives on the queue tile and at the foot of the page — one definition, two doorways, and not in the upcoming card',
  );
  assert.ok(!/\{busy === 'discard' \? 'מאפס…' : 'אפס'\}/.test(dash), 'the upcoming card\'s own "אפס" button is gone');
  /*
   * AND THE CARD SAYS WHAT IS IN IT.
   *
   * The list under this title is two reads — the rows still waiting, and
   * today's finished ones above them. The title was the constant string
   * "הפרסומים הקרובים", so an empty queue left it heading a list that was
   * ENTIRELY history: at 17:37 the owner was shown six rows from 16:26, all
   * skipped an hour earlier, under a title promising what was next. They
   * restarted the worker, saw the same six lines, and reported that nothing
   * had changed — correctly, about the screen.
   */
  /*
   * ─── RE-POINTED 09.11.2026 — THE CARD WHOSE TITLE THIS WAS IS GONE ──────
   *
   * The self-renaming title ("הפרסומים הקרובים" / "מה קרה היום") existed
   * because one card carried two reads and could not promise the future while
   * drawing the past. The card was deleted as a duplicate of "תור פרסומים"
   * above it, so there is no title left to keep honest.
   *
   * The DISCIPLINE is what survives, and it is asserted where it can still be
   * broken: no heading on this screen may promise what is next over rows that
   * are over. The queue card's own list is explicitly ordered — finished,
   * in-flight, then the next five — and the rail component may not announce
   * itself as "what is next" either.
   */
  assert.ok(!dash.includes("'הפרסומים הקרובים'"), 'no heading on the dashboard promises the future any more — the duplicate card that did is gone');
  const timeline = readFileSync('src/components/social/Timeline.tsx', 'utf8');
  assert.ok(
    !/aria-label="הפרסומים הקרובים/.test(timeline),
    'and neither may the rail announce itself as "what is next" while it is carrying what is over',
  );

  const client = readFileSync('src/lib/social/client.ts', 'utf8');
  pin('cancel lists', client, "const CANCELLABLE: QueueItem['status'][] = CANCELLABLE_STATUSES;");
  /*
   * THE BULK CANCEL STILL READS THE ONE CLASSIFICATION — asserted on the CALL
   * rather than on two adjacent lines.
   *
   * This was pinned to the two lines joined by a literal '\n', and it broke
   * the moment a third filter went between them: `.neq('step',
   * MAYBE_LIVE_STEP)`, which stops the cancel from erasing the only record
   * that a parked row's post may already be on Facebook (see
   * worker/test/maybe-live.test.ts and MAYBE_LIVE_STEP in ./status). The
   * requirement was never "these are neighbours"; it is "this cancel is
   * scoped by CANCELLABLE and not by a list of its own", and a third filter
   * strengthens it rather than drifting from it.
   */
  const allCancelAt = client.indexOf("skip_reason: 'בוטל — עצירת כל התורים'");
  assert.ok(allCancelAt > -1, 'the "אפס הכל" cancel is still there — re-point this rather than deleting it');
  const allCancel = client.slice(allCancelAt, allCancelAt + 420);
  assert.ok(/\.in\('status', CANCELLABLE\)/.test(allCancel), 'bulk cancel is scoped by the one classification, not by a list of its own');
  assert.ok(
    /\.neq\('step', MAYBE_LIVE_STEP\)/.test(allCancel),
    'and it excludes the row whose post may already be live — erasing that step opens both duplicate guards at once',
  );

  const campaign = readFileSync('src/lib/social/campaign.ts', 'utf8');
  pin('progress buckets', campaign, 'progress.finished = progress.published + progress.failed + progress.skipped;');
  pin('terminal before paused', campaign, "if (openRows(p) === 0) return 'completed';");
  assert.ok(!campaign.includes('progress.done'), '"done" meant two things and must not come back');

  const lib = readFileSync('src/lib/social/library.ts', 'utf8');
  pin('library pending', lib, "const USAGE_PENDING: QueueItem['status'][] = OPEN_STATUSES;");
  pin('library counts every row', lib, ".in('status', ALL_QUEUE_STATUSES)");

  // Both workers park a waiting row on a new instant instead of re-reading it
  // every poll with the attempt already spent.
  const pcWorker = readFileSync('worker/social-worker.ts', 'utf8');
  pin('local worker wait', pcWorker, "scheduled_at: decision.until, attempts: item.attempts");
  const srvWorker = readFileSync('src/lib/social/server/worker.ts', 'utf8');
  pin('server worker wait', srvWorker, "scheduled_at: decision.until, attempts: Math.max(0, item.attempts - 1)");

  console.log('source-alignment tests OK');
}

/* ============================================================================
 * Regression guards for the audit fixes. Every one of these is a behaviour a
 * customer could see going wrong, pinned so it cannot come back quietly.
 * ==========================================================================*/
{
  const client = readFileSync('src/lib/social/client.ts', 'utf8');
  const pcWorker = readFileSync('worker/social-worker.ts', 'utf8');
  const server = readFileSync('src/lib/social/server/worker.ts', 'utf8');
  const adapter = readFileSync('worker/adapters/facebookGroupBrowser.ts', 'utf8');
  const types = readFileSync('src/lib/social/types.ts', 'utf8');
  const slice = (src: string, from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to));

  /* --- no business's contact details are invented for another business ----- */
  assert.equal(DEFAULT_BUSINESS.phone, '', 'the fallback phone must be empty — it is appended to every published post');
  assert.equal(DEFAULT_BUSINESS.whatsapp, '', 'the fallback WhatsApp must be empty for the same reason');
  assert.ok(!/05\d-?\d{7}|9725\d{8}/.test(types), 'no real phone number may sit in the shared library as a default');
  const seed = readFileSync('supabase/social-schema.sql', 'utf8');
  assert.ok(!/05\d-?\d{7}|9725\d{8}/.test(seed), 'a fresh install must not be seeded with somebody else\u2019s phone number');
  // ...and an empty one is simply left off the post rather than printed blank.
  assert.equal(renderPostText({ base_text: 'טקסט', phone: '', whatsapp_url: '' }), 'טקסט');
  assert.equal(
    renderPostText({ base_text: 'טקסט', phone: '050-1112222', whatsapp_url: '' }),
    'טקסט\n\n📞 050-1112222',
    'only the fields that were actually filled in go out',
  );

  /* --- cancel means the same set of statuses everywhere ------------------- */
  const archive = slice(client, 'export async function archivePost', 'export async function listVariants');
  assert.ok(archive.includes(".in('status', CANCELLABLE)"), 'archiving a post must cancel every row that has not gone out, not only the scheduled ones');
  assert.ok(!archive.includes("eq('status', 'scheduled')"), 'the inline status list must not come back');
  const deactivate = slice(client, 'export async function setScheduleActive', '/* ---------------------------------------------------------------- queue */');
  assert.ok(deactivate.includes(".in('status', CANCELLABLE)"), 'switching a schedule off must cancel the same set');
  assert.ok(!deactivate.includes("eq('status', 'scheduled')"), 'the inline status list must not come back');

  /* --- deleting a run stops it first -------------------------------------- */
  const del = slice(client, 'export async function deleteCampaign', '/* ---------------------------------------------------------------- posts */');
  assert.ok(del.includes(".in('status', CANCELLABLE)"), 'deleting a run must cancel what it still holds');
  assert.ok(
    del.indexOf(".in('status', CANCELLABLE)") < del.indexOf("from('social_campaigns').delete()"),
    'the rows must be cancelled BEFORE the campaign row goes — campaign_id is ON DELETE SET NULL, and rules.ts only honours pause/stop for a row that still has a campaign',
  );
  assert.ok(del.includes("update({ active: false })"), 'its schedules must stop too, or the planner re-creates the rows');

  /* --- the launch guard sees every unfinished row -------------------------- */
  const guard2 = slice(client, 'export async function hasPendingQueue', 'export async function listSchedules');
  assert.ok(guard2.includes("in('status', OPEN_STATUSES)"), 'the duplicate-launch guard must use the single classification');
  for (const status of ['manual_pending', 'needs_attention', 'paused'] as QueueStatus[]) {
    assert.ok(OPEN_STATUSES.includes(status), `${status} is unfinished and must block a second launch`);
  }

  /* --- "ask me before every Post click" must ask EVERY time ---------------- */
  // confirmed_at is per-attempt state. Every path that puts a row back in the
  // queue clears it, and the gate itself clears it as it parks the row — so a
  // stamp from a previous round can never answer the next question.
  const retry = slice(client, 'export async function retryQueueItem', 'export async function cancelQueueItem');
  assert.ok(retry.includes('confirmed_at: null'), 'retry must clear the confirmation stamp');
  assert.ok(retry.includes('attempts: 0'), 'retry must clear the attempt counter, or rules.ts skips the row again instantly');
  const resume = slice(client, 'export async function resumeNeedsAttention', '/** Live view');
  assert.ok(resume.includes('confirmed_at: null') && resume.includes('attempts: 0'), 'resuming a parked row is a fresh attempt');
  const gate = slice(pcWorker, 'async function waitForConfirmation', '/* ------------------------------------------------------------ helpers */');
  assert.ok(gate.includes('confirmed_at: null'), 'the confirmation gate must clear the stamp when it parks the row');
  assert.ok(
    gate.indexOf('confirmed_at: null') < gate.indexOf('if (data.confirmed_at)'),
    'the stamp has to be cleared before the first poll reads it',
  );
  /* There used to be a fourth path: the worker's own retry ladder, which put a
     failed row back on the queue and had to clear the stamp as it went. It is
     gone — a pre-submit failure is terminal on the first attempt now (see "one
     attempt, then the next group" further down) — so the invariant holds by
     there being nothing left to re-queue. */
  assert.ok(!/scheduled_at: retryAt/.test(pcWorker), 'the retry ladder is back, and with it a path that can carry a stale confirmation stamp into the next attempt');

  /* --- confirm is a guarded write, like retry and cancel ------------------- */
  const confirm = slice(client, 'export async function confirmQueueItem', '/** Rows a browser worker parked');
  assert.ok(confirm.includes("guardedUpdate(id, ['awaiting_confirmation']"), 'confirming must only touch a row that is actually waiting to be confirmed');
  assert.ok(!confirm.includes('updateQueueItem('), 'the unguarded write must not come back');

  /* --- one publication at a time ------------------------------------------ */
  assert.ok(!/Promise\.all\([^)]*runJob/.test(pcWorker), 'jobs must not run concurrently: every limit in rules.ts is a count taken before the batch writes its outcome');
  /*
   * ───── AND NOW: THE DANGEROUS HALF SERIAL, THE SLOW HALF PARALLEL ─────
   *
   * The loop above used to be `for (… of jobs.slice(0, concurrency)) await
   * runJob(…)`, and the twenty-line note beside it was right about why: every
   * limit in rules.ts is a COUNT read before any of the batch writes its
   * outcome. That has not changed — the counts are still evaluated one lane
   * at a time, inside worker/admission.ts's mutex. What moved outside it is
   * the page load, the typing and the upload, which is the 30-60 seconds that
   * was being ADDED to every gap.
   *
   * Four properties, and each one is a way this can go wrong:
   */
  assert.ok(
    /if \(jobEnv\.admission\) void jobEnv\.admission\.run\(\(\) => admitted\);/.test(pcWorker),
    'the claim and the rules run one lane at a time — the counts are read before anything writes',
  );
  assert.ok(
    /jobEnv\.onAdmitted\?\.\(\);[\s\S]{0,200}?result = await adapter\.publish\(\{/.test(pcWorker),
    'and the mutex is released the moment the browser work starts, not when the publication ends',
  );
  assert.ok(
    /const laneLimit = laneCountFor\(\{ want: concurrency, gapMs: gate\.gapMs, holdCapMs: PREP_HOLD_CAP_MS, serial \}\);/.test(pcWorker),
    'the lane count is bounded by the composer\u2019s hold cap — a long gap collapses to one lane with nobody having to remember',
  );
  /*
   * ─── 11.11.2026 · THE REASONS TO HOLD GREW, THE PROPERTY DID NOT ───────
   *
   * This pinned the condition verbatim and failed the moment the
   * 100-publication pause added `holdingForCycle` to it — correctly, because
   * a condition this load-bearing should not change unnoticed. But the
   * property it is here to defend is the RIGHT-hand side: a chore may not
   * take the single browser while a lane is still publishing. The left side
   * is a list of reasons to be idle, and that list is expected to grow.
   *
   * So it is now asserted in two halves: the lane guard exactly, and every
   * known reason present in the same condition. Deleting `state.lanes.every`
   * still fails here, which is the regression this has always been about.
   */
  const choreGate = /if \(\(([^)]*(?:\([^)]*\))?[^)]*)\) && state\.lanes\.every\(\(l\) => l\.done\)\) \{/.exec(pcWorker);
  assert.ok(choreGate, 'and no idle chore may take the one browser while a lane is publishing');
  for (const reason of ['!due?.length', 'holdingForGap', 'holdingForCycle']) {
    assert.ok(
      (choreGate?.[1] ?? '').includes(reason),
      `and the idle branch is reached for ${reason} — a hold that returned above it would switch off verifySubmitted, the sweep that confirms a parked publication`,
    );
  }
  /* The lanes are tracked, never awaited: awaiting them inside the tick would
     re-couple them at the tick boundary, which is requirement 7 undone. */
  assert.ok(!/await Promise\.(all|allSettled)\([^)]*lane/.test(pcWorker), 'the tick must not await the lanes');

  /* --- a publication is never recorded twice, and never published twice ---- */
  const job = slice(pcWorker, 'async function runJob', '/** Three tries with a short backoff');
  /* The catch is found FROM the try, not from the top of runJob: the rules
     check above now has a try/catch of its own (it used to have none, and a
     transient failure there wedged the row on 'publishing' for ever), so a
     search from zero found that one and handed slice() a backwards range. */
  const publishTryAt = job.indexOf('  try {\n    result = await adapter.publish(');
  const publishTry = job.slice(publishTryAt, job.indexOf('  } catch (err) {', publishTryAt));
  assert.ok(publishTry.includes('adapter.publish('), 'sanity: found the publish try block');
  assert.ok(
    !publishTry.includes("status: 'published'"),
    'the outcome write must sit OUTSIDE the try — inside it, a dropped Supabase write after Facebook accepted the post is caught as a failure, rescheduled, and published a second time',
  );
  /* Matched across newlines: the call gained a permalink and is now written
     over several lines. The rule is unchanged — the published write goes
     through persist() and its result is checked. */
  assert.ok(
    job.includes('await persist(() =>') && /finishChecked\(\{\s*status: 'published'/.test(job),
    'the published write is retried, and it can tell that it failed',
  );
  assert.ok(job.includes('if (!recorded)'), 'a publish that could not be recorded leaves the row alone for a person to resolve');

  /* --- nothing raw reaches a column the dashboard prints ------------------- */
  assert.ok(!/last_error: err\.message|error: err\.message/.test(pcWorker), 'a caught exception must not be written to the database unscrubbed');
  assert.ok(job.includes('const message = safeError(err);'), 'failures are stored scrubbed and in Hebrew');
  assert.equal(
    safeError(new Error('TimeoutError: page.waitForSelector: Timeout 30000ms exceeded')),
    'השרת לא הגיב בזמן. נסו שוב בעוד רגע.',
    'a Playwright timeout must not land in English inside an RTL sentence',
  );
  assert.ok(!safeError(new Error('failed for c_user=100001234567890')).includes('100001234567890'), 'a session cookie must never survive into a stored error');
  assert.equal(safeError(new PublishError('composer', 'לא מצאתי את תיבת הכתיבה.')), 'לא מצאתי את תיבת הכתיבה.', 'our own Hebrew is passed through untouched');

  /* --- the browser is never pointed anywhere but a Facebook group --------- */
  assert.ok(adapter.includes('const group = parseGroupUrl(input.target.url);'), 'the address from the database is re-parsed at the boundary');
  assert.ok(adapter.includes('groupUrl: group.url'), 'and the normalised one is what gets opened');
  assert.ok(
    adapter.indexOf('parseGroupUrl(input.target.url)') < adapter.indexOf('this.session.newPage'),
    'the check has to happen before a page carrying the live Facebook session exists',
  );
  for (const hostile of ['file:///C:/Users/x/.env.local', 'https://notfacebook.com/groups/1', 'javascript:alert(1)', 'https://evil.example/groups/1']) {
    assert.equal(parseGroupUrl(hostile), null, `${hostile} must not resolve to a group`);
  }

  /* --- a row nobody is coming back for is released ------------------------ */
  assert.ok(server.includes('await sweepStuck(db);'), 'the stuck-row sweep must run');
  assert.ok(
    server.indexOf('await sweepStuck(db);') < server.indexOf("report.reason = 'התורים מושהים';"),
    'and it must run before the pause check — pausing is what an owner does BECAUSE something looks stuck',
  );
  const sweep = slice(server, 'async function sweepStuck', "type Outcome =");
  assert.ok(sweep.includes("status: 'needs_attention'"), 'an orphan of an offline worker goes to a person, never straight back to the queue: the Post button may already have been clicked');
  assert.ok(sweep.includes("in('worker_id', gone)"), "rows of a worker that stopped reporting are the ones nothing else was ever sweeping");

  /* --- a public bucket only ever serves media ----------------------------- */
  const upload = slice(client, 'const MEDIA_TYPES', 'export async function removeMedia');
  assert.ok(!upload.includes('svg'), 'SVG is a scriptable document and this bucket is world-readable');
  assert.ok(!upload.includes('contentType: file.type'), 'the caller must not choose what *.supabase.co serves');
  assert.ok(upload.includes('MEDIA_TYPES[declared]'), 'the stored type comes from the allowlist');

  /* --- a captive portal is not a successful response ---------------------- */
  const api = slice(client, 'export async function callSocialApi', "/* ------------------------------------------------------------- settings */");
  assert.ok(!/const body = await res\.json\(\)/.test(api), 'a 200 that is not JSON must not become an empty object the caller then dereferences');
  assert.ok(api.includes('JSON.parse(raw)'), 'the body is parsed deliberately, so an unparseable one is visible');
  assert.ok(api.includes('if (!parsed) throw'), 'it fails like any other failure, in one Hebrew sentence');

  console.log('audit-fix regression tests OK');
}

/* ============================================================================
 * THE DASHBOARD'S CROSS-SCOPE INVARIANT
 *
 * The rebuilt screen puts three rollups of DIFFERENT scopes within 400px of
 * each other, and that adjacency is the new contradiction risk:
 *
 *   system card  data.today / limits.maxPerDay   — the whole product, TODAY
 *   KPI row      summary.*                       — the whole queue, ALL TIME
 *   run card     state.progress.*                — ONE run, all time
 *
 * They are not parts of one ratio and must never be rendered as if they were.
 * What DOES hold between them is containment, and that is what is asserted
 * here — against the real pure functions, from an in-memory queue, with no
 * database and no React.
 * ==========================================================================*/
{
  const DAY_START = Date.UTC(2026, 8, 20, 21, 0, 0); // Asia/Jerusalem midnight
  type Row = CampaignQueueRow & { campaign_id: string | null };

  /** A queue spanning two days, three campaigns and every lifecycle. */
  const rows: Row[] = [];
  const push = (status: QueueStatus, campaign_id: string | null, publishedToday: boolean) =>
    rows.push({
      id: `q${rows.length}`,
      status,
      scheduled_at: new Date(DAY_START + rows.length * 60_000).toISOString(),
      published_at: status === 'published' ? new Date(publishedToday ? DAY_START + 3600_000 : DAY_START - 86_400_000).toISOString() : null,
      target_id: `t${rows.length % 7}`,
      post_id: 'p1',
      campaign_id,
    });
  for (let i = 0; i < 9; i += 1) push('published', 'c1', true);
  for (let i = 0; i < 12; i += 1) push('published', 'c1', false); // yesterday's
  for (let i = 0; i < 4; i += 1) push('published', 'c2', true);
  for (let i = 0; i < 5; i += 1) push('scheduled', 'c1', false);
  for (let i = 0; i < 3; i += 1) push('awaiting_confirmation', 'c1', false);
  for (let i = 0; i < 2; i += 1) push('manual_pending', null, false);
  push('needs_attention', 'c2', false);
  push('publishing', 'c1', false);
  push('failed', 'c1', false);
  push('skipped', 'c3', false);
  push('paused', null, false); // the status no worker can claim

  const counts = Object.fromEntries(ALL_QUEUE_STATUSES.map((st) => [st, rows.filter((r) => r.status === st).length])) as Record<QueueStatus, number>;
  const summary = summarizeQueue(counts);
  // The same filter countPublishedSince() applies: status published AND
  // published_at at or after the local day's start.
  const today = rows.filter((r) => r.status === 'published' && r.published_at && new Date(r.published_at).getTime() >= DAY_START).length;
  const run = campaignState(rows.filter((r) => r.campaign_id === 'c1'), { status: 'active' });

  /* --- I-1/I-2: the KPI row covers every open row exactly once ------------ */
  assert.deepEqual(checkQueueInvariants(counts, summary).map((v) => v.code), ['unclaimable_waiting_rows'], 'the only violation in this fixture is the deliberate unclaimable row');
  assert.equal(summary.queued + summary.needsHuman, summary.open, 'tile 2 + tile 3 are every open row, each counted once');
  assert.equal(summary.terminal + summary.waiting + summary.inFlight, summary.total, 'and the three lifecycles partition the queue');
  // The tile is LABELLED "דורשים טיפול", which invites narrowing it to
  // counts.needs_attention. That would hide awaiting_confirmation and
  // manual_pending from the control centre and break the line above.
  assert.equal(summary.needsHuman, counts.awaiting_confirmation + counts.manual_pending + counts.needs_attention);
  assert.notEqual(summary.needsHuman, counts.needs_attention, 'the fixture proves the narrowing would change the number');

  /* --- I-6: containment across the three scopes --------------------------- */
  assert.ok(today <= summary.published, `the day's count is a subset of the queue's publications (${today} <= ${summary.published})`);
  assert.ok(run.progress.published <= summary.published, `one run's publications are a subset of the queue's (${run.progress.published} <= ${summary.published})`);
  assert.ok(run.progress.total <= summary.total, 'one run is a subset of the queue');
  // ...and they are genuinely different numbers here, so a screen that divided
  // one by the other would be caught rather than accidentally agreeing.
  assert.equal(today, 13);
  assert.equal(summary.published, 25);
  assert.equal(run.progress.published, 21);

  /* --- I-3: the bar can never say "complete" beside waiting rows ---------- */
  assert.ok(percentPublished(run.progress) < 100, 'the run has open rows, so its bar cannot be full');
  assert.ok(openRows(run.progress) > 0);
  assert.ok(
    percentPublished(run.progress) !== 100 || openRows(run.progress) === 0,
    'THE REPORTED CONTRADICTION: 100% published implies nothing is open — it follows from the partition',
  );
  /*
   * The bar now draws the HANDLED figure, so the same invariant is asserted
   * over it. It still follows from the I-2 partition (finished === total means
   * scheduled + running + manual === 0), and campaign.ts's ratio() clamp is
   * what keeps rounding from breaking it: 249 of 250 is 99, not 100.
   */
  assert.ok(
    percentFinished(run.progress) !== 100 || openRows(run.progress) === 0,
    '...and 100% handled likewise implies nothing is open',
  );

  /* --- I-7: the daily bar clamps its WIDTH and never its NUMBER ----------- */
  // Exactly what the system card computes: ProgressBar divides by
  // Math.max(1, total), and the card passes Math.min(today, cap) as the fill.
  const barPct = (todayN: number, cap: number) => (Math.min(todayN, cap) / Math.max(1, cap)) * 100;
  assert.equal(barPct(24, 100), 24);
  // Reachable in real data: markManualPublished() and publishNow() go round the
  // rules engine, and the owner can lower maxPerDay in settings after publishing.
  assert.equal(barPct(30, 24), 100, 'the fill is bounded');
  assert.equal(barPct(0, 0), 0, 'a ceiling of 0 must not divide');
  assert.equal(barPct(5, 0), 0);

  /* --- source drift: the screen still reads these fields ------------------ */
  const dash = readFileSync('src/app/social/page.tsx', 'utf8');
  const cards = readFileSync('src/components/social/LiveCampaignHero.tsx', 'utf8');
  const shell = readFileSync('src/components/social/SocialShell.tsx', 'utf8');
  const pin = (what: string, src: string, needle: string) => assert.ok(src.includes(needle), `${what} drifted: ${needle}`);

  pin('the day figure', dash, 'publishedToday={data.today}');
  pin('the ceiling is the owner\'s setting', dash, 'dailyTarget={data.limits.maxPerDay}');
  pin('and the screen says so, beside the bar', cards, 'היא לא מכסה רשמית של פייסבוק');
  /*
   * RE-POINTED, not weakened. The clamp is the same rule — the figure prints
   * the true count while only the FILL is bounded — but it is no longer
   * bounded by the settings ceiling.
   *
   * "אני רוצה שיספור לי כל יום רק את הכמות פוסטים המתוזמנים לאותו היום ואז
   *  יתאפס." maxPerDay is a number he typed once; measuring against it made a
   * day with 48 publications in it read as 7% done at 22. The denominator is
   * now what today actually holds — gone out plus still waiting — and the
   * ceiling says what it is in words beside the bar (pinned above).
   * worker/test/today-count.test.ts drives the rest of it.
   */
  /*
   * RE-POINTED A SECOND TIME, and again not weakened. The daily bar went with
   * the stage: the ANX Live Flow reference replaces "22 out of 48 as a bar"
   * with four counted figures and one bar that is about ONE publication. The
   * rule the pin carries is the same one — A FIGURE IS NEVER CLAMPED, ONLY A
   * FILL IS — so it moves to where the figures and the fill now live.
   */
  /*
   * RE-POINTED A THIRD TIME, and still not weakened. "כאן למחוק את הריבועים
   * מתחת עם המספרים" — the four counted figures came off the ANX card, because
   * the row of stat tiles a little further down this screen already carried
   * the same numbers with more beside them. So the FIGURE half of the rule
   * moves to that row, and the FILL half stays on the card, which is where
   * the only bar left lives.
   */
  const flow = readFileSync('src/components/social/LiveFlow.tsx', 'utf8');
  pin('the day figure is printed whole, never clamped', dash, 'value: data.today');
  /* The ceiling used to be a sub-line under that figure. The panel the four
     cards became has no room for it and no need: the sentence under the
     system card says the same thing in full, and it is pinned above. */
  pin('and the ceiling is a sentence beside the bar, not a cap on the figure', cards, 'היא לא מכסה רשמית של פייסבוק');
  pin('the card itself prints no figures at all', flow, '── 7: THE FOUR FIGURES, AND WHY THEY ARE NOT HERE');
  pin('and the only fill on the card is a stage position', flow, 'style={shown === null ? undefined : { width: `${shown}%` }}');
  pin('which cannot pass a hundred by construction', flow, '((i + 1) / (PIPELINE.length + 1)) * 100');
  pin('and is null, never zero, when the row has no stage', flow, 'if (i < 0) return null;');
  pin("which the dashboard builds from what went out plus what is still to go", dash, 'plannedToday: today + waitingToday');
  pin('the run card counts open rows through campaign.ts', cards, 'openRows(progress)');
  /*
   * RE-POINTED, not weakened. This pinned `percentPublished(progress)` — "the
   * run card bar counts publications" — and that is the rule the owner
   * reported as the defect: a run with one of 29 rows already FAILED drew a
   * 0%-wide bar and printed "0%", because nothing had succeeded although
   * something had certainly happened. The bar is the round's PROGRESS now,
   * through campaign.ts's runProgress(), and the publications figure is still
   * on the card as its own labelled line — which the second pin holds it to,
   * so "the bar moved to handled" cannot become "the successes disappeared".
   * The invariant the old pin protected is unchanged and is asserted above,
   * over both figures.
   */
  /* The claim is unchanged — the bar is the ROUND'S progress, built once in
     campaign.ts — but the call now carries the scope beside the numbers, so a
     repeating round's figures and the "היום" on them cannot come apart. */
  pin('the run card bar counts handled rows through campaign.ts', cards, 'runProgress(progress, state.todayOnly, state.truncated)');
  pin('...and publications stay a separate, labelled figure on the same card', cards, 'view.publishedLabel');
  pin('the system state is decided once, by the page', dash, 'const systemState: SystemState =');
  /*
   * ...and is RENDERED once, now by the identity bar rather than by the card.
   *
   * The rule is unchanged — one decider, everyone else renders — but the
   * renderer moved. The bar sits on all eleven screens and the system card on
   * one, and for two commits both printed the same sentence 300px apart on
   * that one; the owner's words were "it already says at the top that the
   * system is connected, why do I need this as well". So the state is in the
   * bar and the card says what the system is DOING, which is a different
   * fact.
   *
   * Three pins hold that split in place: the page still hands the value to
   * the bar, the bar still renders the label from the shared map, and the
   * card may no longer print the label at all.
   */
  pin('the page hands the state to the bar', dash, 'systemState={data ? systemState : undefined}');
  pin('...and the bar renders it', shell, 'SYSTEM_STATE_LABEL[systemState]');
  assert.ok(
    !cards.includes('SYSTEM_STATE_LABEL'),
    'the system card must not print the state label again — the identity bar above it already does',
  );

  /*
   * NO COMPONENT MAY RE-DECLARE A STATUS LIST. An inline list is how the same
   * rows got counted two ways and "100% complete" appeared beside 28 waiting
   * publications. The cards read summarizeQueue()/campaignState() fields and
   * nothing else.
   */
  for (const status of ['scheduled', 'publishing', 'awaiting_confirmation', 'manual_pending', 'needs_attention'] as QueueStatus[]) {
    assert.ok(!cards.includes(`'${status}'`), `the dashboard cards must not name the queue status '${status}' — read status.ts instead`);
  }

  /*
   * A failed row is TERMINAL, so it must not decide the system state: one
   * failure last March would pin the dot for ever.
   */
  assert.ok(!/systemState[\s\S]{0,400}summary\.failed/.test(dash), 'summary.failed must not appear in the system-state ladder');
  /*
   * RE-POINTED. This pinned the literal `tone={summary.failed ? ...}`, and
   * that expression is gone — the tile counts TODAY now, because an all-time
   * "38 נכשלו" sat in the same row as "0 פורסמו היום" and the owner read both
   * as today's. The rule it was protecting is untouched: failures are reported
   * by their own tile rather than by the state ladder. So the needle moves to
   * the tile, wherever its number comes from.
   */
  /* RE-POINTED AGAIN, same rule. The four tiles are one panel with four
     columns now, so the tile is a column and its props are object fields. */
  assert.ok(/label: 'נכשלו היום',[\s\S]{0,200}value: data\.failedToday,/.test(dash), 'failures are reported by their own column');
  assert.ok(!/value=\{summary\.failed\}/.test(dash), 'and that tile counts one day, not every day since the install');

  console.log('dashboard cross-scope invariant tests OK');
}

/* ----------------------------------------- which Facebook account is signed in */
{
  const account = readFileSync(new URL('../facebook/account.ts', import.meta.url), 'utf8');
  const hero = readFileSync(new URL('../../src/components/social/LiveCampaignHero.tsx', import.meta.url), 'utf8');
  const localWorker = readFileSync(new URL('../social-worker.ts', import.meta.url), 'utf8');

  /*
   * THE ID COMES FROM THE COOKIE, THE LABEL FROM THE PAGE.
   *
   * c_user is authoritative and the same in every language; matching "Your
   * profile" or "הפרופיל שלך" would break for any owner whose Facebook is set
   * to a language nobody here anticipated. The profile link is therefore found
   * by that id, never by a label.
   */
  assert.ok(account.includes("c.name === 'c_user'"), 'the signed-in id must come from the cookie, not the markup');
  assert.ok(/href\.includes\(userId\)/.test(account), 'the profile link is matched by that id');
  /* Comments stripped first: the note above the code explains WHY those
     labels are not matched, and a whole-file search found that explanation
     and failed on it — the same way the overscroll guard did. */
  const accountCode = account.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(
    !/Your profile|הפרופיל שלך|aria-label="Account"/.test(accountCode),
    'no English or Hebrew label matching — the account picks the language, not us',
  );

  /* Best-effort, and it may never fail the login check it rides along with:
     knowing the session works matters more than knowing whose it is. */
  assert.ok(/readAccountProfile\(page\)\.catch\(\(\) => null\)/.test(
    readFileSync(new URL('../facebook/session.ts', import.meta.url), 'utf8'),
  ), 'reading the account must never fail the login check');

  /*
   * A field is written only when it was READ. A layout change that hides the
   * name must leave the last known name standing rather than blanking it —
   * "unreadable this minute" is not "nobody is signed in", and browser_state
   * already carries the second one.
   */
  /* This used to assert the opposite — that the name is written only when
     non-empty — and that rule is exactly what made a wrong value permanent.
     The new rule is asserted a few lines below, where it belongs. */
  assert.ok(/upsert: true/.test(localWorker) && /fb_avatar_url.*publicUrl.*\?v=/.test(localWorker), 'the avatar is copied and cache-busted, never hotlinked');

  /*
   * ON SCREEN — RE-POINTED, NOT DELETED.
   *
   * These two held the rule that the publishing panel must never invent a face
   * or a name when the account is unknown: it rendered `fbAccount ? …` and
   * fell back to the machine's own "מחובר / לא מחובר".
   *
   * The owner asked for the whole chip gone from that card — "הסר מהכרטיסייה
   * את כל המשבצת הירוקה של בחירת המשתמש" — so there is nothing left there that
   * COULD invent one, and an assertion that the chip behaves well is an
   * assertion about a thing that is not there. The rule that replaces it is
   * the stronger one the card now promises, and it is what a regression would
   * break: the panel draws the account NOWHERE.
   *
   * Switching profiles is untouched. /social/account owns it, and it still
   * reads the same fields from the same place — this was a display change.
   */
  assert.ok(!/fbAccount\.(name|avatar)/.test(hero), 'the publishing panel draws no account face and no account name');
  assert.ok(!/'מחובר' : 'לא מחובר'/.test(hero), 'and no chip is left there to fall back to the machine state');
  {
    const accountScreen = readFileSync(new URL('../../src/app/social/account/page.tsx', import.meta.url), 'utf8');
    assert.ok(
      /profiles/.test(accountScreen),
      'and the screen that DOES switch profiles still does — removing the shortcut must not remove the capability',
    );
  }

  /*
   * AND THE CONSEQUENCE OF REMOVING PAGES.
   *
   * `stalledSince` only fires once a publication is actually past due, which
   * was right while Pages existed: the server published those through the
   * Graph API with no PC involved, so a sleeping machine slowed the queue
   * rather than stopping it. Every publication now goes out through that
   * machine's browser, so an offline worker with rows waiting is an
   * intervention on its own — the screen must not read "המערכת פעילה" over a
   * queue that cannot advance.
   */
  const dashSrc = readFileSync(new URL('../../src/app/social/page.tsx', import.meta.url), 'utf8');
  assert.ok(
    /\(!data\.workerOnline && summary\.queued > 0\) \|\|[\s\S]{0,80}stalledSince/.test(dashSrc),
    'an offline PC with rows waiting must be needs_intervention before anything is late',
  );
  assert.ok(dashSrc.includes("title: 'התוכנה במחשב לא פועלת'"), 'and it must say which thing is not running');
  assert.ok(/start-worker\.cmd/.test(dashSrc), 'naming the one action that fixes it');

  /*
   * NO SILENT FAILURE. Three things can stop the name reaching the dashboard —
   * the page not yielding one, the upload failing, and the v9 columns not
   * existing — and from the outside all three looked identical: a chip saying
   * "מחובר" with no name. supabase-js returns errors rather than throwing, so
   * ignoring an update's result is a decision not to know.
   */
  assert.ok(
    /const \{ error \} = await db\.from\('social_workers'\)\.update\(patch\)/.test(localWorker),
    'the account write must check its own result',
  );
  assert.ok(/'account_save_failed'/.test(localWorker), 'and a failed write must reach the activity log, not only a terminal');
  assert.ok(/social-latest\.sql/.test(localWorker), 'naming the fix, since that is the likely cause');

  /* The fallback: /me's title is the signed-in user's name, and it is as
     locale-independent as the cookie. Without it an unreadable home layout
     left the feature silently doing nothing. */
  assert.ok(/facebook\.com\/me/.test(account), 'a name unreadable on the home layout falls back to the profile page');
  /*
   * "Facebook" IS NOT A NAME. The profile page ships a placeholder title and
   * swaps in the person's name once rendered; a fixed pause raced it and this
   * stored the owner's name as "Facebook" on their real machine. A wrong
   * stored answer is worse than none — it is shown with the same confidence.
   */
  /*
   * THE PAGE'S OWN DATA FIRST. Measured on the owner's machine: both DOM reads
   * came back empty on the real home layout while CurrentUserInitialData was
   * sitting in the HTML the whole time. It is structural, not linguistic, so
   * it does not care what language the account is set to — and it must be
   * checked against the cookie's id, or the match is "some NAME near some
   * key", which is a guess wearing the clothes of a fact.
   */
  assert.ok(/CurrentUserInitialData/.test(account), 'the name is read from the page data before any DOM guessing');
  assert.ok(/window\.includes\(id\)/.test(account), 'and only when that blob is about the account the cookie named');
  assert.ok(/JSON\.parse\(`"\$\{named\[1\]\}"`\)/.test(account), 'unescaped properly — Hebrew and Cyrillic arrive as \\uXXXX');
  assert.ok(/waitForFunction/.test(account), 'the fallback waits for the placeholder title to be replaced');
  assert.ok(/\/\^facebook\$\/i\.test\(candidate\)/.test(account), 'and refuses "Facebook" as a name outright');
  assert.ok(
    /patch\.fb_user_name = account\.name;/.test(localWorker),
    'the name is written even when empty, or a wrong value from a past version can never be cleared',
  );

  /*
   * THE FACE, AND WHY THE FIRST VERSION NEVER FOUND ONE.
   *
   * It looked for an `<img>` whose computed border-radius was 50%. Modern
   * Facebook draws avatars as an SVG `<image>` behind a mask, so the element is
   * not an `<img>` and the roundness is not on the picture — two filters, both
   * matching nothing, which is exactly what the dashboard showed: a real name
   * beside the blue initial circle. Shape and ownership replaced them because
   * they belong to the thing itself rather than to this month's CSS.
   */
  assert.ok(/querySelectorAll\('img, image'\)/.test(account), 'the avatar search must include the SVG <image> Facebook masks faces with');
  assert.ok(!/borderRadius/.test(accountCode), 'and must not depend on border-radius, which the mask carries rather than the picture');
  /*
   * AND NO FALLBACK. Fixing the search left a "biggest square-ish picture on
   * the page" last resort, and on the real home feed it photographed a
   * stranger's post and put it on the dashboard as the owner's face. That is
   * the worse failure of the two: a wrong face is a confident lie about whose
   * account is publishing, which is the one fact this feature exists to
   * report. An element is taken only when something PROVES it is theirs.
   */
  assert.ok(/\.filter\(\(c\) => c\.byUrl \|\| c\.byLink \|\| c\.byAlt\)/.test(account), 'an unproven picture must never be taken, however well it fits');
  /*
   * Three proofs, all about identity rather than markup — and the first is the
   * one that survives a layout with no link and no alt at all: Facebook's
   * profile-photo files carry the account's numeric id in the filename.
   */
  assert.ok(/byUrl: userId !== '' && src\.includes\(userId\)/.test(account), "the picture's own address naming the account is a proof");
  assert.ok(/href\.includes\(userId\)/.test(account), 'a link carrying that id is another');
  assert.ok(/byAlt: wanted !== '' && \(alt === wanted \|\| label === wanted\)/.test(account), 'and a label that is exactly the name we already read');
  /* A profile link is usually /the.persons.name, not /<id> — which is why
     matching the id alone found nothing on the owner's machine. /me redirects
     to that address, so Facebook states it rather than us guessing it. */
  assert.ok(
    /const profilePath = profilePathOf\(page\.url\(\)\) \|\| profilePathOf\(landing\?\.url\(\) \?\? ''\)/.test(account),
    'the vanity profile path is learned from where /me lands',
  );
  /* /me and / are rejected: they are where we asked to go, not where Facebook
     took us, and treating the question as the answer is what left the owner's
     own profile links unmatched. */
  assert.ok(/if \(path === '' \|\| path === '\/me'\) return '';/.test(account), 'and the address we asked for is never mistaken for the answer');
  /* Their links were the absolute form, which an equality check misses. */
  assert.ok(/replace\(\/\^https\?:/.test(account), 'a profile link matches whether it is written relative or absolute');
  assert.ok(/captureAvatar\(page, id, name \|\| nameHere, profilePath\)/.test(account), 'and is then accepted as proof of ownership');
  /* Exactly, not "contains": Facebook labels an avatar with the bare name,
     while a photo somebody posted OF them is labelled with a sentence that
     happens to include it — which is how a feed photo becomes a face. */
  assert.ok(!/alt\.includes\(wanted\)/.test(accountCode), 'a name merely mentioned in an alt sentence is not proof');

  /* And a wrong face already stored must be clearable, or the fixed version —
     which correctly finds nothing — leaves the stranger's photo up forever.
     The same correction the name got, for the same reason. */
  assert.ok(/patch\.fb_avatar_url = '';/.test(localWorker), 'a picture that cannot be proven clears the stored one');
  assert.ok(
    /imageNote === 'screenshot-failed'[\s\S]{0,2600}patch\.fb_avatar_url = '';/.test(localWorker),
    'but a failed screenshot keeps it — that is transient, not an answer',
  );

  /*
   * CAPTURED THROUGH THE ELEMENT, NOT A CLIP. page.screenshot({clip}) photographs
   * coordinates measured earlier; anything that grew above them since makes it
   * silently photograph the wrong rectangle. An element handle scrolls the thing
   * into view and reads its real box at the moment of capture.
   */
  /*
   * HOW IT IS CAPTURED — and this rule REPLACES "never off a clip rectangle",
   * which was written when the clip was the only way and is now the last of
   * three. What it was protecting against is still true and still asserted:
   * a clip photographs coordinates measured earlier, so it may not go first.
   *
   * It may not be the ONLY way either. The owner's machine reached this point
   * with a proven avatar and came back "found it but could not photograph it":
   * an element screenshot needs the node to still be attached, to hold still
   * and to scroll into view, and Facebook's top bar re-renders underneath all
   * three. Asking the CDN for the file the element already names needs none of
   * them, so that goes first; the photographs stay as fallbacks for a blob:
   * source, which only the page can resolve.
   */
  const byFile = accountCode.indexOf('api.get(src');
  const byElement = accountCode.indexOf('el.screenshot(');
  const byClip = accountCode.indexOf('page.screenshot({');
  assert.ok(byFile > 0, "the avatar is fetched by the element's own address");
  assert.ok(byElement > byFile, 'photographing the element is the fallback, not the first move');
  assert.ok(byClip > byElement, 'and a clip rectangle is the last resort of all');

  /*
   * ─── AND IT IS FETCHED WITHOUT THE SESSION ──────────────────────────
   *
   * This read used `page.context().request`, which shares the browser's
   * cookie jar in BOTH directions. Measured 12.11: it sends `c_user; xs;
   * datr` to any facebook.com address the PAGE names, Playwright writes the
   * reply's Set-Cookie back into that jar, and addCookies with a past expiry
   * deletes. The byUrl proof above accepts any src carrying the account's
   * numeric id with no restriction on the host — so reading a decoration
   * could sign the owner out of the account he publishes with.
   *
   * worker/test/account.test.ts proves the fix behaviourally, by planting a
   * cookie on the avatar's own host and checking the fetch does not carry
   * it. This is the source half: the shared jar must not come back by an
   * edit, and the redirect that would walk a CDN link home must stay shut.
   */
  assert.ok(
    !/page\.context\(\)\.request/.test(accountCode),
    'the avatar fetch must not use the browser context\'s request — it carries the session out and lets the reply write the jar back',
  );
  const ownJar = accountCode.indexOf('request.newContext(');
  assert.ok(ownJar > 0 && ownJar < byFile, 'it fetches from a context of its own, opened before the fetch');
  assert.ok(/maxRedirects: 0/.test(accountCode), 'and follows no redirect, so a CDN link cannot walk back to the session host');
  assert.ok(/api\.dispose\(\)/.test(accountCode), 'and the context is disposed, so a long run does not leak one per avatar');
  assert.ok(/asElement\(\)/.test(account), 'the chosen element is still carried as a handle for those fallbacks');

  /*
   * And the face is looked for on the page that is ALREADY OPEN. It used to be
   * attempted only behind the /me navigation, which only happened when the rail
   * link was missing — so on the layout where the rail link was found, no
   * picture was ever looked for at all.
   */
  assert.ok(/let shot = await captureAvatar\(page, id, fromBlob, ''\);/.test(account), 'the home page is tried first, before any second page load');

  /* Two faults, one symptom: nothing matched, or the match could not be
     photographed. The terminal must tell them apart — the screen must not,
     it shows a face or an initial, never an explanation. */
  assert.ok(/imageNote === 'screenshot-failed'/.test(localWorker), 'a missing face must say which of the two faults it was');
  assert.ok(!/imageNote/.test(hero), 'and that reason never reaches the screen');

  /*
   * AND IT MUST REPORT WHAT IT REJECTED. Two guesses at this markup have been
   * wrong and each cost a trip to the owner's machine to discover. A search
   * that comes back empty and describes what it saw turns the next attempt
   * into reading rather than guessing — in the terminal, never on screen.
   */
  /* Unconditionally: the first version printed only when it had candidates,
     so "nothing on the page was even the right shape" — the most informative
     outcome of all — came out as silent as the bug it was written to find. */
  assert.ok(/account\.probe\.nodes/.test(localWorker) && /account\.probe\.shaped/.test(localWorker), 'an empty avatar search must report what was on the page');
  assert.ok(!/if \(account\.probe\.sample\.length\)/.test(localWorker), 'and must not fall silent when it has nothing to list');
  /* The name is read from raw HTML, which arrives long before Facebook draws
     anything — so a real name beside an empty search is what an unrendered
     page produces. Wait for the condition, not for a number of seconds. */
  assert.ok(
    /waitForFunction\(\(\) => document\.querySelectorAll\('img, image'\)\.length > 0/.test(account),
    'the avatar search waits for the page to have drawn pictures at all',
  );
  assert.ok(!/probe/.test(hero), 'and that description never reaches the screen');

  /*
   * THE BUG UNDER ALL OF THEM, and the reason this block kept passing while
   * the feature did not: tsx's esbuild rewrites every `const f = () => …` into
   * `__name(() => …, 'f')`, and a function handed to page.evaluate is shipped
   * to the browser as SOURCE — so the call travels and the helper does not.
   * The search died with "ReferenceError: __name is not defined" before its
   * first statement, and every caller's `.catch(() => null)` — correct, since
   * none may fail a login check — made that identical to "the page did not
   * have it".
   *
   * Two independent defences, because this one cost four rounds: the context
   * defines the helper in the page, and account.ts declares no named function
   * inside an evaluate. worker/test/account.test.ts proves the second against
   * a real browser with the first deliberately absent.
   */
  const sessionSrc = readFileSync(new URL('../facebook/session.ts', import.meta.url), 'utf8');
  assert.ok(/addInitScript\(\{[\s\S]{0,120}globalThis\.__name/.test(sessionSrc), 'the page must define the helper esbuild compiles into evaluated code');
  assert.ok(/content: 'globalThis\.__name/.test(sessionSrc), 'passed as a string — a function here would carry the same undefined call in');
  /* The second defence is not checkable by reading source — whether a helper
     is inside an evaluated callback or beside it is a scope question, and a
     regex answering it would fail on the Node-side code it cannot tell apart.
     account.test.ts answers it by running the real thing in a real page. */
  assert.ok(existsSync(new URL('./account.test.ts', import.meta.url)), 'and a real-browser test must exist to prove the second defence');

  /*
   * AND THE LAST WALL: STORAGE COULD CREATE BUT NOT REPLACE.
   *
   * social-schema.sql gave the social-media bucket read, insert and delete —
   * no update. Supabase's upsert becomes an UPDATE once the object exists, and
   * the avatar is written to a STABLE path on purpose, so the dashboard cannot
   * keep showing the previous owner's face. The second write is the normal
   * case here, and it was the one the policies forbade. Group pictures sat
   * behind the same wall, silently: a group that changed its photo could never
   * show the new one.
   */
  const v10 = readFileSync(new URL('../../supabase/social-schema-v10.sql', import.meta.url), 'utf8');
  assert.ok(/for update/.test(v10) && /bucket_id = 'social-media'/.test(v10), 'replacing a stored picture needs an update policy');
  assert.ok(/to authenticated/.test(v10), 'and it stays limited to a signed-in user, like insert and delete');
  assert.ok(/with check \(bucket_id = 'social-media'\)/.test(v10), 'with check as well as using, or the new row is refused');
  assert.ok(/'avatar_upload_blocked'/.test(localWorker), 'a blocked avatar upload must reach the owner, not only the terminal');
  assert.ok(/social-latest\.sql/.test(localWorker), 'naming the fix, since that is the likely cause');

  /*
   * ONE FILE TO RUN, AND IT CANNOT FALL BEHIND.
   *
   * These changes arrived as v10, v11, v12, v13, v14, and every screen that
   * hit a missing column named a different one. The owner of this app does not
   * read SQL and does not always have a computer: being told "run v13" on
   * Tuesday and "run v14" on Thursday is how a database ends up half-migrated,
   * with comments that never go out and counters that never appear and no way
   * to tell which file was missed. It happened — the screen was asking for v13
   * while this conversation was asking for v14.
   *
   * So every message names social-latest.sql, and this checks two things: that
   * no message names a numbered file any more, and that every statement in
   * every numbered file is actually IN social-latest.sql. Without the second
   * check, "run the one file" becomes a lie the first time a v15 is written.
   */
  const latest = readFileSync(new URL('../../supabase/social-latest.sql', import.meta.url), 'utf8');
  const strip = (sql: string) =>
    sql
      .split('\n')
      .filter((l) => !l.trim().startsWith('--') && l.trim())
      .join('\n');
  for (const version of [9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]) {
    const file = readFileSync(new URL(`../../supabase/social-schema-v${version}.sql`, import.meta.url), 'utf8');
    for (const statement of strip(file).split(';').map((x) => x.trim()).filter((x) => x.length > 20)) {
      assert.ok(strip(latest).includes(statement), `social-latest.sql is missing a statement from v${version}: ${statement.slice(0, 60)}…`);
    }
  }
  /* v2 is the exception, and it is not the same kind of message: it CREATES
     the tables, so naming it means "this database was never set up" rather
     than "it is behind". Every other numbered file is now inside the one. */
  const clientForSchema = readFileSync(new URL('../../src/lib/social/client.ts', import.meta.url), 'utf8');
  for (const src of [localWorker, clientForSchema]) {
    const named = (src.match(/social-schema-v\d+\.sql/g) ?? []).filter((n) => n !== 'social-schema-v2.sql');
    assert.deepEqual(named, [], 'no screen may send the owner to a numbered migration — there is one file to run');
  }
  assert.ok(
    /העלאת תמונת הקבוצה[\s\S]{0,60}error\.message/.test(localWorker),
    'and a group picture that cannot be replaced must stop failing silently',
  );

  /*
   * SWITCHING ACCOUNTS — and the one rule that screen exists under.
   *
   * The owner asked to tap the face and land somewhere they can leave this
   * Facebook account and sign in to another "with its username and password".
   * They get exactly that, with the typing done on Facebook's own login page
   * in a Chrome window on the PC — never in a field here. Two reasons, and
   * both are load-bearing: this product holds no Facebook password anywhere,
   * so there is nothing to store or leak; and Facebook answers a login with
   * two-factor codes and device checks that a form on a phone cannot satisfy,
   * so it would collect a password and then fail anyway.
   *
   * A password field is the easiest thing in the world to add back later, in
   * good faith, by somebody who does not know that. So it is asserted.
   */
  /*
   * COMMENTING IS A DECISION, NOT A SETTING — and this rule REPLACES the one
   * that guarded the automatic version.
   *
   * It used to comment in the same second each post went up, configured once
   * in ההגדרות. The owner said plainly that both halves were wrong: WHEN is a
   * judgement (a price list is worth adding after a post has had a few hours
   * to be seen) and the words belong to the ROUND they are about, or last
   * month's offer ends up under this month's posts.
   *
   * What the old guard protected is unchanged and asserted below: a comment is
   * never placed on a post we have not positively identified.
   */
  const composerSrc = readFileSync(new URL('../facebook/composer.ts', import.meta.url), 'utf8');
  const clientForComment = readFileSync(new URL('../../src/lib/social/client.ts', import.meta.url), 'utf8');
  const settingsSrc = readFileSync(new URL('../../src/app/social/settings/page.tsx', import.meta.url), 'utf8');
  assert.ok(/export async function commentOnPost/.test(composerSrc), 'commenting is its own action, callable on its own');
  assert.ok(!/firstComment/.test(composerSrc), 'and publishing no longer carries one along with it');
  assert.ok(!/firstComment/.test(settingsSrc), 'nor does the settings screen own the words any more');
  assert.ok(/comment_text/.test(clientForComment) && /queueCampaignComment/.test(clientForComment), 'the round owns them, and the round is what gets asked');
  /*
   * A GROUP POST HAS NO PERMALINK, and requiring one was a bug with a visible
   * face: nothing in the worker has ever written that column, so the queue
   * matched nothing, the button stayed dead, and the screen told the owner
   * their round had published nothing to comment on while a hundred and
   * twenty-two posts sat above it.
   *
   * The post is found by its own text on the group's page instead — the only
   * handle a group post actually gives — and the same correction applies to
   * the metrics reader, which was collecting nothing for the same reason.
   */
  assert.ok(!/not\('permalink', 'is', null'?\)/.test(clientForComment), 'a permalink may not be required to queue a comment');
  /*
   * PREFERRED, NEVER REQUIRED. A known address makes a comment ten seconds
   * instead of minutes, so those rows go first — but a row without one is
   * still picked up when there is nothing quick left. Requiring it is what
   * made the queue match nothing at all.
   */
  assert.ok(/\(known \? q\.not\('permalink', 'is', null\) : q\.is\('permalink', null\)\)/.test(localWorker), 'an address is preferred for a comment');
  assert.ok(
    /if \(!error && !data\?\.length && choreFits\(roomMs, CHORE_NEEDS_MS\.commentHunt\)\) \{\s*const hunt = await pending\(false, true\);/.test(localWorker),
    'and never required — a post with no address is still commented on, once there is a window long enough to hunt for it',
  );
  /*
   * AND BOTH ENDS OF THE QUEUE, which is the line that produced
   * "0 הגיבו היום · 879 בתור".
   *
   * It was `.order('published_at')` — ascending by default — with a limit of
   * five: the five OLDEST posts still owed a comment. On an 879-deep queue
   * that window never moves off rows from weeks ago, and the posts published
   * TODAY, whose comment was the thing actually asked for, were eight hundred
   * rows behind it and were never candidates at all.
   *
   * The full rule, the de-dupe and the proof that the publishing gate did not
   * move to pay for it are in worker/test/comment-reach.test.ts.
   */
  assert.ok(
    /\.order\('published_at', \{ ascending: !newest, nullsFirst: false \}\)/.test(localWorker),
    'the candidate read can be taken from either end of the queue',
  );
  assert.ok(
    /const fresh = await pending\(true, true\);[\s\S]{0,240}?const oldest = fresh\.error \? fresh : await pending\(true, false\);/.test(localWorker),
    "and is taken from BOTH on every pass, newest first — today's posts are not eight hundred rows behind the window",
  );
  assert.ok(
    /dedupeById\(\[\.\.\.\(fresh\.data \?\? \[\]\), \.\.\.\(oldest\.data \?\? \[\]\)\]\)/.test(localWorker),
    'and no row is offered to the claim twice in one pass',
  );
  /* The throughput fix must not have bought itself room from the publishing
     window — "הפרסום של הפוסטים והתזמון סוף סוף מושלם". */
  assert.ok(
    /\{ run: runCampaignComments, needs: CHORE_NEEDS_MS\.commentKnown \}/.test(localWorker),
    'and the comment chore still asks for the cheap budget, not a wider one',
  );
  assert.ok(/export async function findPostArticle/.test(composerSrc), 'the post is found by its own text');
  /* And scoped to it. Reading the whole page on a GROUP feed reports the
     neighbour's engagement as the owner's, which is the same class of lie as
     an invented reach number and harder to notice. */
  const metricsForComment = readFileSync(new URL('../facebook/metrics.ts', import.meta.url), 'utf8');
  assert.ok(/const article = await findPostArticle\(page, postText\);/.test(metricsForComment), 'counters are read from our own post, not from the page');
  assert.ok(!/document\.body\.innerText/.test(metricsForComment), 'never from the whole feed');
  /*
   * THE PACE IS THE OWNER'S, PER ROUND — and this replaces the fixed 20-40s,
   * which gave them no say. How fast to go is a judgement about their own
   * account: a hundred posts at ten seconds is twenty minutes, at sixty it is
   * an hour and a half, and only they know which they want.
   */
  assert.ok(/comment_gap_seconds/.test(localWorker), 'the worker paces itself by the round, not by a constant');
  assert.ok(/comment_gap_seconds/.test(clientForComment), 'and the screen is what sets it');
  /* Clamped in both places. The column is an integer anybody with database
     access could set to zero, and the worker is the code that would then
     hammer Facebook with it. */
  assert.ok(/Math\.max\(5, Math\.min\(600,/.test(localWorker), 'the worker clamps the pace it was given');
  assert.ok(/Math\.max\(5, Math\.min\(600,/.test(clientForComment), 'and so does the write that sets it');
  /* Jitter ADDS only, so a chosen ten never becomes eight — it is there to
     break the metronome, not to second-guess the number. */
  assert.ok(/1 \+ jitterFor\(row\.id\)/.test(localWorker), 'the gap is never shorter than what was chosen');
  assert.ok(/\(\(h % 1000\) \/ 1000\) \* COMMENT_JITTER/.test(localWorker), 'and the jitter only ever adds');
  /*
   * DRAWN FROM THE ROW, NOT FROM A DIE. The spacing is read back out of the
   * database now — which is what makes it survive a restart and stay separate
   * per round — and that only works if the answer is the same every time it is
   * asked. A fresh Math.random() per tick would let a comment whose draw came
   * up low go early just by being asked again, which is the metronome the
   * jitter exists to break, inside out.
   */
  assert.ok(!/Math\.random\(\) \* COMMENT_JITTER/.test(localWorker), 'and it is the same answer every time it is asked');
  /*
   * THE CLOCK IS THE DATABASE'S, AND IT IS PER ROUND.
   *
   * It used to be two numbers on WorkerState, and each was wrong in a way the
   * owner could feel: memory does not survive the self-update, so the first
   * comment after every version bump went out with no gap at all; one global
   * clock for a queue ordered across every round meant two live rounds each
   * got half their rate and were paced by each other's setting; and it was
   * only written on success, so a failure was followed by an immediate retry —
   * the one moment slowing down matters most.
   */
  assert.ok(/\.eq\('campaign_id', row\.campaign_id\)[\s\S]{0,400}\.order\('comment_at', \{ ascending: false \}\)/.test(localWorker), 'the gap is measured against this round, from the database');
  /*
   * AND THE ROW IS CLAIMED BEFORE THE BROWSER IS TOUCHED, exactly as a
   * publication is. Without it the only thing standing between the owner and
   * two identical comments under one live post was the write that records the
   * outcome: a write that failed, or a machine that died mid-comment, left the
   * row 'pending' and the next tick commented again.
   */
  assert.ok(/comment_status: 'commenting'[\s\S]{0,300}\.eq\('comment_status', 'pending'\)/.test(localWorker), 'a comment is claimed before it is written');
  assert.ok(/\.eq\('comment_status', 'commenting'\)/.test(localWorker), 'and a claim the worker died holding is swept, not retried');
  /* 'unverified' is not 'failed': Enter was pressed, so the comment may be
     live, and the bulk retry must not put a second one under the post. */
  assert.ok(/outcome\.step === 'sent-unsure' \? 'unverified' : 'failed'/.test(localWorker), 'a comment that may be live is never called failed');
  /* Four states, not a boolean: "nobody asked" and "asked and failed" are
     opposite facts about a post that is already live. */
  assert.ok(/'failed'/.test(localWorker) && /comment_status/.test(localWorker), 'a comment that could not be placed is recorded as failed');
  const campaignPage = readFileSync(new URL('../../src/app/social/campaigns/[id]/page.tsx', import.meta.url), 'utf8');
  assert.ok(/לא הצליחו/.test(campaignPage), 'and the round screen names the failures rather than folding them into the total');
  /*
   * WHICH GROUPS, not just how many — on both screens, because the owner looks
   * at both. "3 הגיבו" says nothing about whether the one group that matters
   * has been reached, and a failure is only actionable once it has a name.
   */
  assert.ok(/r\.target\?\.name/.test(campaignPage), 'the round lists the groups it is commenting on');
  /*
   * RE-POINTED at the rail that replaced it. "תגובות לפרסומים" is off the
   * dashboard at the owner's request — its three rollups and two drawers said
   * what the comment rail now says in order, with the bar across the top
   * carrying the counts. The RULE is unchanged and is what these assert: the
   * main screen must name the groups, not only count them, and it must say
   * something rather than draw an empty rail on an account that has never
   * asked for a comment.
   */
  const commentRail = readFileSync(new URL('../../src/components/social/CommentTimeline.tsx', import.meta.url), 'utf8');
  /*
   * PARKED, NOT DELETED. CommentQueueCard is no longer rendered anywhere — the
   * owner asked for it off the dashboard — but the file is left in place and
   * its rules below are left guarding it, because it is one line from coming
   * back and the day it does, it should come back correct rather than as
   * whatever four months of drift made of it.
   */
  const commentCard = readFileSync(new URL('../../src/components/social/CommentQueueCard.tsx', import.meta.url), 'utf8');

  /*
   * ─── 26.11.2026 · AND THE SECOND TIME HE ASKED, IT MOVED RATHER THAN DIED ─
   *
   * "למחוק את ההתראות האדומות האלה שלא יופיעו ככה פעם הבאה, שיהיה בכל לשונית
   *  שזה נכשל שיהיה אפשר להכנס ולראות."
   *
   * CommentQueueCard was parked when he first asked (the note above). A
   * compact version of it then grew back inside CommentTimeline, on the same
   * screen, printing three failures in full. comment-timeline.test.ts now
   * asserts the dashboard does NOT carry the worker's sentence — and an
   * assertion that something is absent is only honest if something else
   * asserts it is present somewhere. This is that somewhere.
   *
   * The round's own comment sheet, reached from the campaign card, carries
   * the note, the screenshot of what the browser had, and the retry.
   */
  const commentSheet = readFileSync(new URL('../../src/components/social/CampaignCommentSheet.tsx', import.meta.url), 'utf8');
  assert.ok(/function RoundCommentFailures/.test(commentSheet), 'the round that failed shows its own stalled comments');
  assert.ok(
    /listCommentsNeedingHuman\(30, campaignId\)/.test(commentSheet),
    'read for THAT campaign — thirty failures across every round could hold none of the one he is looking at',
  );
  assert.ok(/r\.comment_note \|\| commentLabel/.test(commentSheet), 'with the reason the worker wrote down');
  assert.ok(/r\.comment_shot && <CommentShot/.test(commentSheet), 'and the picture its browser had at that moment');
  assert.ok(/retryComment\(r\.id\)/.test(commentSheet) && /retryFailedComments\(/.test(commentSheet), 'and a way to try again, one or all');
  assert.ok(/if \(!rows\.length\) return null;/.test(commentSheet), 'and nothing at all on a round with nothing wrong');
  /* Every screen that opens the sheet passes the campaign, or the failures
     would appear on one of the three and not the others. */
  for (const screen of ['src/app/social/page.tsx', 'src/app/social/campaigns/page.tsx', 'src/app/social/campaigns/[id]/page.tsx']) {
    const src = readFileSync(new URL(`../../${screen}`, import.meta.url), 'utf8');
    assert.ok(/campaignId=\{/.test(src), `${screen} hands the sheet the campaign whose failures to show`);
  }
  const dashSrcComments = readFileSync(new URL('../../src/app/social/page.tsx', import.meta.url), 'utf8');
  assert.ok(/<CommentTimeline\s/.test(dashSrcComments), 'and so does the main screen');
  assert.ok(/row\.target\?\.name/.test(commentRail), 'the rail names the group each comment went to');
  assert.ok(/עוד לא ביקשתם תגובות/.test(commentRail), 'and explains itself rather than drawing an empty rail');
  /* A missing migration is the likeliest reason the button does nothing, and
     Postgres answers it in English about relations. Say it in Hebrew, naming
     the file, or the owner is left pressing a button that says nothing. */
  assert.ok(/social-latest\.sql/.test(clientForComment), 'a missing column names the file that fixes it');

  /*
   * FINDING THE POST AGAIN — the root problem, and what actually failed.
   *
   * A group post had no address anywhere, so commenting on it and reading its
   * counters both came down to scrolling the group's feed looking for the
   * text. That works for a post from minutes ago and stops working for one
   * from this afternoon: three hours of other people's posts sit above it.
   * The owner's first comment failed for exactly that reason.
   *
   * Two fixes, and the first is the root: the permalink is now captured at
   * publish time, while the post is still at the top of the feed. The second
   * is for the hundred and seventeen posts published before it existed —
   * the group's own search, which finds a post by its words however old it is
   * and is a plain URL rather than a button in some language.
   */
  assert.ok(/permalink: string;/.test(composerSrc), 'publishing captures the post\'s own address');
  assert.ok(/result\.permalink \? \{ permalink: result\.permalink \} : \{\}/.test(localWorker), 'and only writes it when the feed actually yielded one');
  assert.ok(/\/search\/\?q=\$\{encodeURIComponent\(words\)\}/.test(composerSrc), "the group's search finds a post the feed has buried");

  /*
   * OUR OWN POSTS IN THE GROUP, FIRST — and this is the fix for what the owner
   * actually saw: "לא מצאנו את הפוסט הזה בקבוצה" about posts that were there.
   *
   * `/groups/<id>/user/<our id>/` is the group filtered to one member. What
   * loads is the three or four things WE put in that group, not an afternoon
   * of everybody else's — so the post is on screen instead of twelve scrolls
   * below the fold, and Facebook's group search (which misses recent posts)
   * stops being the only way to turn words into an address.
   */
  const order = composerSrc.slice(composerSrc.indexOf('function lookupPages'), composerSrc.indexOf('/** The words a post is recognised by'));
  assert.ok(/\$\{groupUrl\}\/user\/\$\{authorId\}\//.test(order), 'the group filtered to our own posts is one of the places looked');
  const byAuthor = order.indexOf('/user/${authorId}/');
  const bySearch = order.indexOf('/search/?q=');
  const byFeed = order.indexOf('out.push(groupUrl)');
  assert.ok(byAuthor > 0 && bySearch > byAuthor, 'and it is tried before the search, which misses recent posts');
  assert.ok(byFeed > bySearch, 'with the feed last — twelve scrolls do not reach this afternoon');
  /*
   * The post's own address still wins over all three when we have one.
   *
   * SCOPED TO commentOnPost. There are two lookupPages() loops in this file
   * now — publishing verifies a post it has just made with the same list —
   * and a bare indexOf over the whole source found the publishing one, which
   * has no permalink to prefer and nothing to do with this rule. The rule is
   * about the comment path, so it is read inside the comment path.
   */
  const commentFn = composerSrc.slice(composerSrc.indexOf('export async function commentOnPost'));
  assert.ok(
    commentFn.indexOf("let permalink = /\\/(posts|permalink)\\//.test(url) ? url : '';") <
      commentFn.indexOf('for (const where of lookupPages('),
    "the post's own address is used before anything is looked up",
  );

  /*
   * THE SEARCH BOX GETS WORDS; THE PAGE MATCH GETS THE TEXT AS WRITTEN.
   *
   * These posts are written with emoji — "ניקוי ספות 🧽" — and a search engine
   * handed one either ignores it or returns nothing. But matching the post in
   * the page wants exactly what Facebook rendered, emoji included, so the two
   * cannot share one string.
   */
  assert.ok(/function searchWords/.test(composerSrc), 'the search query is stripped of decoration');
  /* Run, not only read. The owner's posts open with an emoji, and a search
     query carrying one is how this silently returned nothing. */
  assert.equal(
    searchWords('ניקוי ספות וריפודים בבאר שבע 🧽\nמקצועי, מהיר ובאחריות.'),
    'ניקוי ספות וריפודים בבאר שבע',
    'the emoji is gone and the Hebrew is untouched',
  );
  assert.equal(searchWords('Чистка диванов в Беэр-Шеве 🛋️'), 'Чистка диванов в Беэр-Шеве', 'and the same for Russian');
  assert.equal(searchWords('📞📞📞'), '', 'a line with no words at all yields no search');
  assert.deepEqual(
    lookupPages('https://www.facebook.com/groups/123', 'ניקוי ספות בבאר שבע 🧽', '6100'),
    [
      'https://www.facebook.com/groups/123/user/6100/',
      `https://www.facebook.com/groups/123/search/?q=${encodeURIComponent('ניקוי ספות בבאר שבע')}`,
      'https://www.facebook.com/groups/123',
    ],
    'our own posts, then the search, then the feed',
  );
  assert.deepEqual(
    lookupPages('https://www.facebook.com/groups/123', 'ניקוי ספות בבאר שבע', ''),
    [`https://www.facebook.com/groups/123/search/?q=${encodeURIComponent('ניקוי ספות בבאר שבע')}`, 'https://www.facebook.com/groups/123'],
    'and without a signed-in id it degrades rather than building a broken address',
  );
  assert.ok(/\\p\{Letter\}/.test(composerSrc), 'and it keeps letters of any alphabet, not just ASCII');
  /*
   * AND THE PAGE PROBE IS EMOJI-FREE TOO — which the first version of this got
   * exactly backwards.
   *
   * Facebook swaps emoji in post text for <img> elements, so a post written
   * "ניקוי ספות 🧽" has a hole in its text where the emoji is. Looking for the
   * line as written finds nothing, and nothing is indistinguishable from a
   * deleted post. Every one of the owner's posts opens with an emoji, so every
   * lookup failed and 117 posts that were exactly where they should be were
   * reported missing.
   */
  assert.equal(
    pageProbe('ניקוי ספות וריפודים בבאר שבע 🧽\nמקצועי, מהיר ובאחריות.'),
    'ניקוי ספות וריפודים בבאר שבע',
    'the probe stops at the emoji rather than carrying it into the match',
  );
  assert.ok(!/\p{Extended_Pictographic}/u.test(pageProbe('🧽 ניקוי ספות בבאר שבע 📞 053-5257250')), 'never an emoji, wherever it sits');
  /* A run may never cross a line break: Facebook puts each line in its own
     element, and the text of two elements together has no space between them,
     so a probe spanning both matches nothing. */
  assert.ok(!pageProbe('ניקוי ספות בבאר שבע\nמקצועי ובאחריות').includes('שבעמקצועי'), 'runs stop at the line break');
  assert.ok(!pageProbe('ניקוי ספות בבאר שבע\nמקצועי ובאחריות').includes('\n'), 'and never contain one');
  /* The headline wins over boilerplate repeated on every post, which would
     just as happily match the post beside ours. */
  /*
   * AND IT COMES FROM THE FIRST TWO LINES, because they are the only ones
   * certainly on screen.
   *
   * Facebook shows about three lines and hides the rest behind "עוד…" — often
   * without the hidden part being in the page at all. A probe taken from the
   * middle of a long post is a string the page does not contain: the same
   * failure as the emoji, reached from the other end.
   *
   * This is the owner's real post, as it appears in •Наша Беэр-Шева•.
   */
  const realPost = [
    '📣 ניקוי ספות רק ב299₪',
    '🛋️ הגיע הזמן לשבת על ספה נקייה',
    '🎁 מזמינים ניקוי ספה ומקבלים זרוז ייבוש במקום',
    'הפתרון המבריק — ניקוי ריפודים בטכנולוגיה מתקדמת, באר שבע והסביבה',
    '📞 053-5257250',
  ].join('\n');
  const real = pageProbe(realPost);
  assert.ok(!/\p{Extended_Pictographic}/u.test(real), 'no emoji in the probe for the real post');
  assert.ok(realPost.split('\n').slice(0, 2).some((line) => line.includes(real)), 'and it comes from a line Facebook always shows');
  assert.equal(real, 'הגיע הזמן לשבת על ספה נקייה', 'the longer of the two opening lines');
  assert.equal(pageProbe('שלום 🧽\n📞📞'), '', 'and a post with nothing long enough to be distinctive yields none');
  /* A post whose opening is all emoji still gets a probe — from further down,
     which is better than none at all. */
  assert.equal(pageProbe('🎉🎉\n🧽\nמבצע ניקוי ספות בבאר שבע'), 'מבצע ניקוי ספות בבאר שבע', 'an emoji-only opening falls through to the rest');

  /*
   * THE SCROLL GIVES UP ON POSTS, NOT ON PIXELS.
   *
   * It used to stop when window.scrollY stopped changing — and on a Facebook
   * feed the window frequently does not scroll at all, an inner container
   * does, so scrollY sits at 0. First reading set the baseline, second matched
   * it, and the search ended after TWO passes before reporting a post from
   * this morning as missing.
   */
  assert.ok(!/=> window\.scrollY\)/.test(composerSrc), 'pixels may not decide when to stop looking');
  assert.ok(/const count = await articles\.count\(\)/.test(composerSrc), 'how many posts loaded is what says whether scrolling did anything');
  assert.ok(/if \(count === seen\) break;/.test(composerSrc), 'and it stops only once no more arrive');
  assert.ok(/window\.scrollBy/.test(composerSrc) && /mouse\.wheel/.test(composerSrc), 'scrolled more than one way, since no one way is reliable');

  /*
   * AND THE FAILURE SAYS WHAT IT LOOKED FOR.
   *
   * "לא מצאנו את הפוסט" is true and useless: it cannot tell the owner whether
   * the post is gone or whether we hunted for the wrong string, and rounds
   * were spent guessing between the two. With the line in the sentence they
   * can read their post, read the line, and see in a second which it is.
   */
  assert.ok(/function explain\(step: CommentFailure, postText: string\)/.test(composerSrc), 'the failure carries what was searched for');
  /* There are TWO ways a comment can succeed now — confirmed, and sent with a
     picture we handed over and could not see — so one function turns a step
     into an outcome. Written out at both call sites, the feed path would
     sooner or later recognise one and not the other, and a comment that went
     up would be recorded as a failure. That is how a post gets two. */
  assert.ok(/function done\(step: CommentStep, postText: string, permalink: string, tried: string\[\]\): CommentOutcome/.test(composerSrc), 'one place turns a step into an outcome');
  assert.ok(/חיפשנו את השורה/.test(composerSrc), 'in Hebrew, on the screen the owner reads');

  /*
   * AND A PICTURE OF WHAT THE WORKER SAW.
   *
   * Words were not enough. Rounds went by on "לא מצאנו את הפוסט" while the
   * owner was looking straight at the post on his phone — both sides right,
   * neither able to prove it, because the one thing nobody could see was the
   * page as the WORKER'S browser had it: the group, a login wall, a feed that
   * never loaded. Every fix until then was a guess.
   */
  assert.ok(/await captureScreenshot\(page, row\.id, 'comment'\)/.test(localWorker), 'a failed comment photographs the page it was on');
  assert.ok(/outcome\.ok \? null : await captureScreenshot/.test(localWorker), 'and only when it failed — a success has nothing to explain');
  const shotCard = readFileSync(new URL('../../src/components/social/CommentShot.tsx', import.meta.url), 'utf8');
  assert.ok(/screenshotUrl\(path\)/.test(shotCard), 'the picture is opened through a signed link');
  assert.ok(/onClick=\{async \(\) => \{/.test(shotCard), 'and only when somebody asks to see it, since the link is short-lived');
  /*
   * ONE SCREEN NOW, NOT TWO, and that is a real loss rather than a tidy-up.
   *
   * The dashboard's "תגובות לפרסומים" card was removed at the owner's
   * request, and the worker's screenshot of a failed comment went with it —
   * along with the per-row "נסה שוב". Both still live on the round's own
   * screen, which is where a decision about a round belongs, and retrying a
   * whole round's failures is still one button there.
   *
   * Asserted on the remaining screen rather than deleted, because the rule
   * has not changed: wherever a comment that needs a person is listed, the
   * page the worker actually saw must be one tap away. Words were not enough
   * — rounds went by on "לא מצאנו את הפוסט" while the owner looked straight
   * at the post on his phone.
   */
  for (const screen of [campaignPage]) {
    /* Under every row that needs a person — which is 'failed' and also
       'unverified', where the comment may be live and looking at the page the
       worker saw is the whole way to find out. One predicate, from
       comments.ts, so the two screens cannot drift apart again. */
    assert.ok(/commentNeedsHuman\(r\.comment_status\) && r\.comment_shot/.test(screen), 'both screens offer it under the group that failed');
    /* The note is shown whenever there IS one — a comment can now succeed and
       still have something worth saying: the picture went in and Facebook
       never showed it back. The colour is what separates the two. */
    assert.ok(/\{r\.comment_note && \(/.test(screen), 'and the reason with it');
    assert.ok(/commentNeedsHuman\(r\.comment_status\) \? 'text-warning-400' : 'text-mist-300'/.test(screen), 'a caveat on a success is not painted as a failure');
    /* One label map and one order for both, for the same reason: they had
       already drifted — different sort, different markup, and a state neither
       of them knew about rendered as a blank word beside a grey dot. */
    /*
     * ONE COMPONENT FOR THE STATE, on both screens — and it carries the way
     * to go and look. The owner asked for proof that a comment is really
     * there; a link to the post is better proof than a photograph of it, it
     * costs no storage, and it cannot go stale. The two cards had already
     * drifted into different labels, different sorts and different markup;
     * this is the third thing each would have grown on its own.
     */
    /*
     * ONE VOCABULARY. The round's screen renders <CommentState>, which is the
     * word plus a link to the post; the dashboard card renders the same word
     * inside a status badge, because there the underline read as a door and
     * the door is the button beside it. What must not differ is the WORD, so
     * both go through commentLabel() in comments.ts — the two cards had
     * already drifted into different names for the same state twice.
     */
    assert.ok(/commentLabel\(|<CommentState /.test(screen), 'and both name the state from the one vocabulary');
    assert.ok(/commentRank\(a\.comment_status\) - commentRank\(b\.comment_status\)/.test(screen), 'and sort it the same way');
  }
  /* The proof the owner asked for is a link to the comment, not a picture of
     it. CommentState carries it on the round's screen; on the dashboard card
     the same address is the "פייסבוק" button on the row, and it must stay
     reachable there or the badge is the only thing left and it proves
     nothing. */
  assert.ok(/const href = r\.permalink \|\| r\.target\?\.url \|\| '';/.test(commentCard), 'the parked card still sends you to the post itself');
  assert.ok(/retryComment\(r\.id\)/.test(commentCard), 'and the per-row retry acts on that row, never on its twenty-six neighbours');

  /* A missing column may never cost the status — same rule as the note, and
     for the same reason: a row stuck on 'pending' is commented on forever. */
  assert.ok(/comment_note\|comment_shot/.test(localWorker), 'and a database without the column still records what happened');
  /* And the picture has to reach this machine first: a download that failed
     used to leave null, and null means "no picture asked for" everywhere
     below — so the words went out alone and the screen said "הגיב". */
  assert.ok(/if \(media\.length && !local\?\.images\.length\)/.test(localWorker), 'a picture that would not download stops the comment too');

  /*
   * ===================================================================
   * THE ADDRESS BOOK — find each post's own address once, and keep it.
   * ===================================================================
   *
   * The owner's instruction, and they were right to give it. Everything that
   * touches a published post used to find it by hunting the group for its own
   * words, and that hunt failed a different way every round: text containing
   * an emoji Facebook renders as an image, a scroll that gave up after two
   * passes, a group search that misses recent posts. Each fix bought one
   * round. Searching for a post by its words is a guess; a hundred and
   * seventeen guesses fail a hundred and seventeen ways.
   */
  assert.ok(/async function resolveAddresses/.test(localWorker), 'addresses are resolved as their own pass');
  assert.ok(/\.is\('permalink', null\)/.test(localWorker), 'and only for rows that do not have one yet');
  /*
   * IT USED TO RUN FIRST, ahead of the comment writer, because the comment
   * writer needs an address. That was right until publishing started writing
   * the address down as it published — and then it became the reason the
   * feature did not work: this chore opens a group page and scrolls it ten
   * times, fifteen to thirty seconds, and the whole window between two
   * publications is about twenty. It took the window, the loop found the next
   * row due and returned, and the comments were never reached at all.
   *
   * The comments go first now and prefer rows whose address is already known,
   * which is every row this version published. This chore still fills in the
   * old ones, in the windows the comments do not need.
   */
  const choreList = localWorker.slice(localWorker.indexOf('const chores: {'), localWorker.indexOf('for (const chore of chores)'));
  assert.ok(
    choreList.indexOf('runCampaignComments') >= 0 && choreList.indexOf('runCampaignComments') < choreList.indexOf('resolveAddresses'),
    'the thing the owner is waiting on runs before the housekeeping that feeds it',
  );
  assert.ok(/permalink: result\.permalink/.test(localWorker), 'and publishing writes the address down, so there is usually nothing to resolve');
  /* Same fact, stated once above: the chore list is the order. */
  assert.ok(/\.update\(\{ permalink: url \}\)/.test(localWorker), 'and the address is written down, so nothing searches twice');

  /*
   * A HELPER THAT CANNOT HELP MUST STAND ASIDE.
   *
   * The first version of this pass marked a whole group's rows 'failed' when
   * the author page did not load — one group per tick, an entire round turned
   * to "לא הצליח" over a page that was never essential. It was worse than the
   * problem it was written to solve.
   *
   * The pass is an OPTIMISATION: it saves the address so nothing searches
   * twice. When it cannot, the row is left exactly as it was and the comment
   * does its own lookup, which still has the group's search and the feed.
   */
  const addressPass = localWorker.slice(
    localWorker.indexOf('async function resolveAddresses'),
    localWorker.indexOf('/** Posts commented per idle tick'),
  );
  assert.ok(addressPass.length > 500, 'the address pass was found');
  assert.ok(!/comment_status: 'failed'/.test(addressPass), 'looking up an address may never fail a publication');
  assert.ok(!/comment_note:/.test(addressPass), 'nor write a reason for a failure it did not cause');
  /* And it asks each group once per run, or a group that yields nothing is
     reopened every few seconds and no other group is ever reached. */
  assert.ok(/state\.addressTried = \(state\.addressTried \?\? new Set\(\)\)\.add\(groupUrl\);/.test(addressPass), 'each group is looked up once per run');
  assert.ok(/!state\.addressTried\?\.has\(groupUrl\)/.test(addressPass), 'and the ones already tried are skipped');
  /* Learned from the cookie, remembered from the database. A login check that
     throws would otherwise empty it and send every lookup back to hunting the
     whole group — the behaviour this replaced. */
  assert.ok(/accountId: \(\(worker as \{ fb_user_id\?: string \}\)\.fb_user_id \?\? ''\) \|\| undefined/.test(localWorker), 'the id survives a restart');

  const index = readFileSync(new URL('../facebook/postIndex.ts', import.meta.url), 'utf8');
  assert.ok(/\/user\/\$\{authorId\}\//.test(index), 'the page read is the group filtered to our own posts');
  /* The same __name hazard that has cost rounds: a named helper inside an
     evaluate travels as source while the helper it compiles to does not. */
  assert.ok(!/=> \{[\s\S]{0,400}const \w+ = \(/.test(index.slice(index.indexOf('page\n      .evaluate'))), 'no named helper inside the page evaluate');

  /*
   * MATCHING, tested against the owner's real posts rather than argued about.
   */
  const realA = '📣 ניקוי ספות רק ב299₪\n🛋️ הגיע הזמן לשבת על ספה נקייה\n🎁 מזמינים ניקוי ספה ומקבלים זרוז ייבוש במקום\n📞 053-5257250';
  /* What Facebook's page gives back: emoji gone (they are images), the tail
     truncated at "עוד…", the lines run together. */
  const asRendered = 'ניקוי ספות רק ב299₪הגיע הזמן לשבת על ספה נקייהמזמינים ניקוי ספה ומקבלים זרוז ייבוש במקום… עוד';
  assert.ok(
    normalizeForMatch(asRendered).includes(normalizeForMatch(realA).slice(0, 60)),
    'the page copy and our copy agree once both are stripped to letters and digits',
  );
  assert.deepEqual(
    matchPosts([{ id: 'q1', text: realA }], [{ url: 'https://www.facebook.com/groups/1/posts/9/', text: asRendered }]),
    { q1: 'https://www.facebook.com/groups/1/posts/9/' },
    'so the row gets its address',
  );

  /* THE ORDINARY CASE, and the one that makes this work at all: one post of
     ours in the group, one row wanting an address. Nothing to decide — no
     text matching can fail here, however badly the page mangles the words. */
  assert.deepEqual(
    matchPosts([{ id: 'q1', text: 'טקסט שהעמוד עיוות עד שאי אפשר לזהות' }], [{ url: 'https://www.facebook.com/groups/1/posts/9/', text: '🧽🧽🧽' }]),
    { q1: 'https://www.facebook.com/groups/1/posts/9/' },
    'one of each needs no matching',
  );

  /* AND NEVER A GUESS BEYOND THAT. Two rows and two posts that the text
     cannot tell apart are left alone: a comment under the wrong post of ours
     is still the wrong post. */
  assert.deepEqual(
    matchPosts(
      [{ id: 'q1', text: '🧽' }, { id: 'q2', text: '🎁' }],
      [{ url: 'https://www.facebook.com/groups/1/posts/9/', text: '...' }, { url: 'https://www.facebook.com/groups/1/posts/8/', text: '...' }],
    ),
    {},
    'two of each are left unresolved rather than paired by position',
  );
  /* One post may not be claimed by two rows. */
  const shared = 'מבצע ניקוי ספות בבאר שבע והסביבה בהנחה';
  const twice = matchPosts(
    [{ id: 'q1', text: shared }, { id: 'q2', text: shared }],
    [{ url: 'https://www.facebook.com/groups/1/posts/9/', text: shared }],
  );
  assert.equal(Object.keys(twice).length, 1, 'a single post answers a single row');

  /* The same lookup, for the same reason, when reading how a post did. */
  assert.ok(/function ourPostsIn/.test(localWorker), 'the counters are read off our own posts in the group too');
  assert.ok(/if \(!accountId\) return groupUrl;/.test(localWorker), 'and it degrades to the group when the id is not known yet');
  assert.ok(/state\.accountId = account\.id;/.test(localWorker), 'the signed-in id is kept where both readers can use it');

  /*
   * THE SEARCH TURNS WORDS INTO AN ADDRESS; THE COMMENT HAPPENS ON THE POST.
   *
   * The version before this commented wherever it found the post, search
   * results included — and Facebook renders a post there in a condensed form
   * whose comment control opens a dialog rather than a box. It found the post
   * and then could not comment on it, which reads exactly like not finding it,
   * and that is what the owner was told twice.
   */
  assert.ok(/const at = await commentAt\(page, permalink, postText, comment, image\);/.test(composerSrc), 'the comment is placed on the post\'s own page when there is one');
  /* But never ONLY there. A markup change that hides the permalink must cost
     the better path, not the whole feature — so the feed remains, second. */
  assert.ok(/const inFeed = await commentAt\(page, feed, postText, comment, image\);/.test(composerSrc), 'and the feed still works when no address could be read');
  /* One retry of the feed, and only for "the post was not there". Any other
     stop happened with the post in front of us, and repeating it would risk a
     second comment under a post that already has one. */
  assert.ok(/if \(at !== 'no-post'\)/.test(composerSrc), 'only a post that was not found is looked for again');

  /*
   * THE BOX IS THE PROOF, NEVER THE TEXT.
   *
   * Reading the words back off the page is the obvious check and it is wrong:
   * before the comment is sent those exact words are sitting in the box, so a
   * comment that failed verifies as one that worked — and the owner is told a
   * phone number is under a post where it is not. Facebook empties the box
   * only once it has accepted the comment, which is the one signal that
   * cannot come from our own typing.
   */
  const emptied = composerSrc.indexOf('const emptied = await box');
  const needle = composerSrc.indexOf('const needle = lines.find');
  assert.ok(emptied > 0 && needle > emptied, 'the emptied box is checked before the words are looked for');
  assert.ok(/if \(!stillThere && needle\)/.test(composerSrc), 'and the words only count once they are no longer in a box');

  /*
   * "לא הצליח" IS NOT AN ANSWER — it is what makes a person press the same
   * button again. This feature gave exactly that answer twice in a row.
   *
   * A post the admin deleted, a group that closed comments and a security
   * screen mid-round are three different things to do next, and only one of
   * them is worth a retry. Each stop carries its own Hebrew sentence, the
   * worker writes it beside the row, and both screens show it.
   */
  /*
   * ===================================================================
   * THE PICTURE, OR NOTHING.
   * ===================================================================
   *
   * The owner asks for a comment with a picture. A comment with the words and
   * no picture is not a smaller version of that — it is a different comment,
   * published under their name, on a post that is already live, and it cannot
   * be taken back.
   *
   * Every step of attaching it used to end in `.catch(() => undefined)`, so a
   * camera button that was not found, an input that was not there and an
   * upload that never finished all produced the same thing: the text went out
   * alone and the screen said "הגיב".
   */
  assert.ok(/if \(attached && attached\.result !== 'ok' && !\(attached\.result === 'unconfirmed' && attached\.held\)\) \{[\s\S]{0,1400}return attached\.result === 'unconfirmed' \? 'no-photo-unsure' : 'no-photo';/.test(composerSrc), 'a picture that will not attach stops the comment');
  /*
   * THREE STATES, NOT TWO — and collapsing them is what left the owner with
   * nothing at all, night after night.
   *
   * A file that never entered Facebook, and a file sitting in the very
   * element Facebook reads that we merely could not SEE, are not the same
   * fact. The first is a reason to refuse. The second is a blind spot in our
   * own selector, and a blind spot is not grounds for withholding the
   * owner's comment — it is grounds for telling them to glance at the post.
   */
  assert.ok(/held: boolean;/.test(composerSrc), 'whether the file is in the input is carried, not thrown away');
  assert.ok(/'ok-photo-unsure'/.test(composerSrc), 'a comment can succeed and still have something worth saying');
  const typingAt = composerSrc.indexOf('const lines = comment ? comment.split');
  const photoAt = composerSrc.indexOf("'no-photo-unsure' : 'no-photo';");
  assert.ok(photoAt > 0 && typingAt > photoAt, 'and it gives up before a word is typed, so giving up costs nothing');
  /*
   * AND THE TWO ANSWERS ARE NOT THE SAME ANSWER. "We could not attach it"
   * sends the owner to look at the picture; "we attached it and Facebook did
   * not show it back" sends them to press retry. Nothing is sent either way —
   * the difference is only in what the screen tells them to do next.
   */
  assert.ok(/'no-photo-unsure': 'צירפנו את התמונה/.test(composerSrc), 'a file that went in but could not be seen says so');
  /*
   * THE PROOF IS LOOKED FOR WHERE THE PREVIEW ACTUALLY IS.
   *
   * Facebook renders a group permalink as a modal and mounts the thumbnail
   * BESIDE the comment form, not inside it. The check counted the form, saw
   * nothing change, and refused a picture that had attached — which is the
   * failure the owner was looking at. The dialog is the smallest scope that
   * holds both, and only a blob: preview is trusted at that distance.
   */
  assert.ok(/ancestor::\*\[@role="dialog"\]\[1\]/.test(composerSrc), 'the preview is looked for in the enclosing dialog');
  assert.ok(/fb\.localPreview\(evidence\)/.test(composerSrc), 'and only a local file preview is counted that far out');
  /* Re-taken after the camera click: the camera mounts markup of its own, and
     counting that as the picture is how an attach that never happened passed. */
  assert.ok(/chosen = await waiting;[\s\S]{0,700}before = await mediaBefore\(evidence\);/.test(composerSrc), 'the baseline is taken after the camera opens, not before');
  /* One attachment attempt per comment. Walking on to the next scope with the
     file already in an input hands Facebook the same picture twice. */
  assert.ok(/if \(got\.result === 'unconfirmed'\) return \{ result: 'unconfirmed', evidence, box, before, held: got\.held \};/.test(composerSrc), 'a file that is already in never gets attached a second time');
  /*
   * AND THE PROOF NEEDS TWO SIGNALS WHEN NEITHER IS UNFORGEABLE.
   *
   * "Something new is showing in the composer" is not enough. A composer
   * mounts things of its own — an emoji strip, a sticker tray — a moment
   * AFTER the file is handed over, which is exactly when this is watching.
   * Accept that alone and a file Facebook silently dropped reads as a
   * picture that landed, and the comment goes out with the words and no
   * picture. A blob: cannot be faked that way; a cdn thumbnail can, so it
   * has to come with a way to remove it, or with an upload seen to finish.
   */
  assert.ok(/local > before\.local \|\| \(grew && \(remove > before\.remove \|\| \(sawBusy && !busy\)\)\)/.test(composerSrc), 'one unforgeable signal, or two corroborating ones');
  assert.ok(/removeAttachment:/.test(readFileSync(new URL('../facebook/selectors.ts', import.meta.url), 'utf8')), 'and the ✕ beside an attachment is one of them');
  /* Checked again at the instant of submit: the first check is seconds old by
     then, and Enter over a dropped attachment sends the words alone. */
  /* And only for an attachment that was positively SEEN in the first place: a
     check whose job is "is it still there" has no business answering for
     something it never watched arrive, and letting it would re-refuse every
     comment the decision above just allowed through. */
  assert.ok(/if \(attached && attached\.result === 'ok' && !\(await stillAttached\(attached\)\)\) return 'no-photo-unsure';/.test(composerSrc), 'the picture is confirmed again immediately before Enter');
  /*
   * AND IT ASKS THE SAME QUESTION, against the baseline the attach measured.
   * The first version asked "is anything showing in the composer", and the
   * answer to that is yes in every state Facebook can be in: mediaCount
   * counts <svg>, and the camera button this code has just clicked is an
   * <svg>. It could not return false, so it could not do its job.
   */
  assert.ok(/local > a\.before\.local/.test(composerSrc), 'the check before Enter compares against what was there before');
  /*
   * A NEW progress bar, not any progress bar. The evidence scope is the whole
   * post modal, and a comment thread still rendering or a video buffering puts
   * one in it that has nothing to do with us — which held every comment for
   * the full thirty seconds and then refused it. That is the owner's original
   * symptom, arriving through a wider scope.
   */
  assert.ok(/\)\.count\(\)\.catch\(\(\) => 0\)\) > before\.busy/.test(composerSrc), 'only an upload that started after we handed the file over counts as busy');
  /*
   * And the markup-blind count is dropped entirely when there is no form to
   * scope it to. The article is the post PLUS its comment thread, which
   * lazily renders avatars and reaction icons for seconds — "more than
   * before" would be satisfied whether or not the file ever uploaded, and the
   * comment would go out without the picture while the screen said "הגיב".
   */
  /* The blind count lives in a scope the PAGE defines, so "no form" is no
     longer a build where the only proof is a blob: URL — which is the build
     the owner is on, and the one that refused a picture that was on screen. */
  assert.ok(!/const narrow = hasForm \? form : null;/.test(composerSrc), 'no build is left with only one kind of proof');
  /* A blob: URL exists the instant the file is chosen, before a byte leaves
     the machine, so a preview alone is proof of a SELECTION. */
  assert.ok(/if \(stable >= 3\) return true;/.test(composerSrc), 'and the proof has to hold, not merely appear');
  /* Once setInputFiles has not thrown, the file is in. Saying "not attached"
     sends the loop to the next scope, where the same picture is uploaded a
     second time. */
  /*
   * AND IT IS READ, NEVER A VETO. Zero here means either "Facebook refused
   * the file" or "the input is no longer there to ask", which is what a React
   * composer does once its change handler has taken it — and returning on it
   * skipped the whole confirmation window in precisely the case where the
   * picture is most likely to be on the screen already.
   */
  assert.ok(/held =\s*\(await input/.test(composerSrc), 'a file that went in is never reported as not attached');
  assert.ok(!/if \(!held\) return/.test(composerSrc), 'and a zero read never skips the proof');
  /* The form, not the article: Facebook's comment file input frequently sits
     outside the [role="article"] the post is wrapped in, which is why looking
     for it there found nothing at all. */
  assert.ok(/box\.locator\('xpath=ancestor::form\[1\]'\)/.test(composerSrc), "the input is looked for in the comment's own form");
  /* Proof, not a timer. An upload still in flight is not an attachment, and a
     comment submitted over one goes out without it. */
  assert.ok(/async function photoLanded/.test(composerSrc), 'the attachment is confirmed before anything is sent');
  /*
   * COUNTED, NOT MATCHED.
   *
   * The first version looked for `img[src^="blob:"]` and a few "remove"
   * labels — a guess about markup Facebook is free to change, and does: a
   * preview can be a background-image, an SVG, a canvas, or an <img> with an
   * internal URL. The check said the picture had not arrived when it had, the
   * comment was refused, and the owner watched the worker open each post, do
   * nothing and move on. Anything that was not there before and is there now
   * is the attachment — that cannot be wrong about markup, because it does
   * not know any.
   */
  /*
   * THE COMPOSER IS FOUND FROM THE BOX, IN THE PAGE.
   *
   * Every attempt to name that container from out here has been wrong in
   * production at least once — the form, then the article, then the dialog —
   * and each time the picture was attached, on screen, and reported missing.
   * The smallest ancestor of the box that also holds a file input IS the
   * composer, whatever Facebook wraps it in this week.
   */
  /* A row with no address is plain text, never a link that does nothing: a
     word that looks tappable and is not is worse than one that does not. */
  const stateCard = readFileSync(new URL('../../src/components/social/CommentState.tsx', import.meta.url), 'utf8');
  assert.ok(/if \(!permalink\) return <span/.test(stateCard), 'a comment with no address is not a dead link');
  assert.ok(/target="_blank"[\s\S]{0,60}rel="noreferrer"/.test(stateCard), 'and Facebook opens beside the dashboard, not over it');
  assert.ok(/min-h-11/.test(stateCard), 'and it is a 44px target, like every other control');

  assert.ok(/async function composerMedia/.test(composerSrc), 'what is showing in the composer is counted');
  /*
   * DEFINED BY SUBTRACTION, because naming it positively has been wrong in
   * production three times running: the <form> (there often is none), the
   * article (the box sits beside it), the ancestor holding the file input
   * (the attachment strip is a sibling of that). Facebook renders the post
   * and every comment as an article; everything in the dialog that is NOT in
   * an article is the composer and its furniture — including whatever strip
   * the thumbnail lands in this week.
   */
  assert.ok(/const article = n\.closest\('\[role="article"\]'\);[\s\S]{0,120}return !article \|\| article === root;/.test(composerSrc), 'the composer is everything that is not a post');
  assert.ok(/composer > before\.composer/.test(composerSrc), 'and the proof is that there is more of it than before');
  /* No svg. A composer is made of icons, and counting them is what left the
     check before Enter unable to ever say no. */
  /* And no css background either: Facebook draws emoji and every small icon
     as sprite sheets, so [style*="background-image"] matches hundreds of
     things that are not a photograph. */
  assert.ok(!/\[style\*="background-image"\]/.test(composerSrc), 'css sprites are not pictures');
  /* And the walk is thrown away if it escapes: the dialog holds the whole
     comment thread, which renders avatars of its own. */
  /* The lazily loading avatars that make a wide count untrustworthy are all
     inside articles, and all excluded by the rule above. */
  assert.ok(/querySelectorAll\('img, canvas, video'\)/.test(composerSrc), 'icons and css sprites are not pictures');
  assert.ok(/fb\.uploadProgress\(evidence\)/.test(composerSrc), 'and an upload still running is never an attachment');
  assert.ok(!/locator\('img\[src\^="blob:"\]/.test(composerSrc), 'never a guess at which markup Facebook used this week');
  /* And it is looked for in more than one place, because Facebook does not
     always wrap a comment box in a form. The page itself only on the post's
     own page — on a feed that input belongs to "write a post". */
  assert.ok(/const onPermalink = /.test(composerSrc) && /else if \(onPermalink\) scopes\.push\(page\.locator\('body'\)\);/.test(composerSrc), 'the page is a last resort, and only where it is safe');
  assert.ok(!/await page\.waitForTimeout\(4000\);\s*\n\s*await box\.click/.test(composerSrc), 'never by waiting a fixed four seconds and hoping');

  /*
   * ===================================================================
   * isVisible({ timeout }) READS AS A WAIT AND IS NOT ONE.
   * ===================================================================
   *
   * It answers about the page as it is RIGHT NOW; the timeout bounds the call,
   * not the arrival. Every place that meant "give this a moment" and wrote
   * isVisible was asking one moment too early — the comment box still opening,
   * the picture still uploading, the comment Facebook had not rendered yet —
   * and read the answer as a failure. The picture was the one that showed it:
   * the thumbnail was provably in the form, and the check had already said no.
   */
  assert.ok(/async function appears\(what: Locator, ms: number\)/.test(composerSrc), 'waiting is its own thing, named');
  /*
   * AND THE BOX IS LOOKED FOR BESIDE THE POST, NOT ONLY INSIDE IT.
   *
   * Facebook renders a group permalink as a modal: the post is the article
   * and the composer — "כתיבת תגובה בתור <name>" — sits at the bottom of the
   * DIALOG, beside the article rather than in it. Searching the article alone
   * reported "אין אפשרות להגיב על הפוסט הזה" about a box that was on screen
   * in the worker's own screenshot. mock-post-dialog.html now builds that
   * shape, and the old code fails it with exactly that sentence.
   *
   * And no further than the dialog: on a group feed the first textbox on the
   * page is "write a post", and a comment typed into it becomes a POST.
   */
  assert.ok(/async function findCommentBox/.test(composerSrc), 'the comment box is looked for in more than one place');
  assert.ok(/const scopes: Locator\[\] = \[article\];[\s\S]{0,200}scopes\.push\(dialog\)/.test(composerSrc), 'the post first, then the dialog around it');
  assert.ok(!/findCommentBox[\s\S]{0,1200}page\.locator\('body'\)/.test(composerSrc), 'and never the whole page, where the first textbox writes a POST');
  assert.ok(/waitFor\(\{ state: 'visible', timeout: ms \}\)/.test(composerSrc), 'and it really waits');
  for (const [what, where] of [
    /* The picture has its own waiter — it is proved by what appeared, not by
       one element being visible — so it is checked above, with mediaCount. */
    ['the comment box', 'appears(candidate, wait)'],
    ['the post', 'appears(article, firstWaitMs)'],
  ] as const) {
    assert.ok(composerSrc.includes(where), `${what} is waited for, not glanced at`);
  }
  /*
   * The post's wait became a parameter so the PUBLISH path can ask for one
   * short look — the post it is after went out seconds ago and is at the top
   * of the feed, and the twenty scrolling passes below are for the comment
   * writer, which is hunting a post from hours ago. It is still a real wait;
   * only who decides how long moved. The default is pinned so the callers
   * that did not ask for anything keep exactly the behaviour they had.
   */
  assert.ok(
    /passes = 20,\s*firstWaitMs = 8_000,/.test(composerSrc),
    'the scrolling search keeps its old defaults for the callers that hunt an older post',
  );
  /*
   * AND IT TAKES A DEADLINE, asked fresh each pass.
   *
   * Twenty passes at about a second and a half each is thirty seconds, and the
   * publication tail is on a clock now — so a search that read its remaining
   * time once at the start would already be stale by the second pass. Optional,
   * because the comment writer and the metrics reader run BETWEEN publications
   * and are on no clock at all.
   */
  assert.ok(/left\?: \(\) => number,/.test(composerSrc), 'the search can be told how long it has left');
  assert.ok(/if \(left && left\(\) <= 0\) return null;/.test(composerSrc), 'and it stops when that time is gone');
  assert.ok(
    composerSrc.includes('findPostArticle(page, input.text, 1, floorSlice(6_000))'),
    'and the search after publishing takes one look instead of scrolling away from a post that is already on screen',
  );

  /*
   * ONE SEARCH FOR THE EVIDENCE, AND IT MAY NOT DELAY THE NEXT PUBLICATION.
   *
   * Two things were wrong at once and they compounded.
   *
   * The feed was searched TWICE — once for the text, to say the post was
   * verified, and then again for the article carrying that same text, to read
   * its address — each pass with its own wait and its own reload. And
   * published_at was stamped after all of it, by the caller. The spacing rule
   * measures the next publication's gap from that column, so the time spent
   * checking on a post that had ALREADY gone out was charged to the gap: with
   * the owner's gap at one minute, every single row came round early and was
   * deferred, forever.
   *
   * So the instant is taken where the post actually becomes real — the dialog
   * detached, no error banner — and the evidence is gathered once, after it.
   */
  assert.ok(/publishedAt: string;/.test(composerSrc), 'the composer reports when the post went live');
  /* Both offsets asserted present first: `indexOf` answers -1 for a line that
     is not there at all, and -1 is less than everything — so an ordering check
     on its own passes loudest exactly when the line it is about has been
     renamed or deleted. */
  const atPublished = composerSrc.indexOf('const publishedAt = new Date().toISOString();');
  const atFirstLook = composerSrc.indexOf('findPostArticle(page, input.text, 1');
  const atDeadline = composerSrc.indexOf('const deadline =');
  for (const [what, at] of [['the published instant', atPublished], ['the first look', atFirstLook], ['the budget deadline', atDeadline]] as const) {
    assert.ok(at >= 0, `${what} must be in the composer at all`);
  }
  assert.ok(atPublished < atFirstLook, 'and takes that instant BEFORE it goes looking for the post, not after');
  /*
   * ─── AND THE LOOKING IS ON A CLOCK ──────────────────────────────────────
   *
   * "ותעשה ככה שכל פרסום לא יקח יותר מ 30 שניות." There is one browser and the
   * rows run one after another, so row N's evidence-gathering is time row N+1
   * does not have: a tail that hunts the post across three pages for ninety
   * seconds makes the next click land ninety seconds late however small the
   * gap says it is, and the owner reads that as "נדחה" on a queue he set to
   * thirty seconds.
   *
   * The deadline is installed where the post becomes real and nowhere earlier:
   * everything before that line is the publication itself and may never be cut
   * short, and the budget must not be computed before the click because the
   * click's own round trip would then be spent outside it.
   */
  assert.ok(
    atPublished < atDeadline,
    'the budget starts where the post becomes real — a deadline over the publication itself would abandon a post in flight',
  );
  assert.ok(/budgetMs\?: number;/.test(composerSrc), 'the composer takes a budget for the whole publication');
  assert.ok(
    /const workMs = Date\.now\(\) - startedAt - heldMs \+ CLICK_RESERVE_MS;/.test(composerSrc),
    'and subtracts the work already done — MEASURED, and never the hold, which IS the gap being served',
  );
  assert.ok(
    /const floorSlice = [\s\S]{0,160}Math\.max\(VERIFY_FLOOR_MS, left\(\)\)/.test(composerSrc),
    'the correctness checks — a late refusal, a pending-approval notice — are shortened by the budget but never skipped by it',
  );
  assert.ok(
    /if \(!article && left\(\) < LOOKUP_MIN_MS\) verifyCutShort = true;/.test(composerSrc),
    'and a fresh page load is never STARTED with too little time to answer anything',
  );
  assert.ok(/verifyCutShort\?: boolean;/.test(composerSrc), 'the result says when the hunt was stopped by the clock rather than finished');
  assert.ok(
    localWorker.includes('הפוסט פורסם. לא בדקתי אותו בפיד כדי לא לעכב את הפרסום הבא.'),
    'and the owner is told THAT, not "בדקו בקבוצה" — the post is up and nothing is wrong, so sending him to look would be noise',
  );
  assert.ok(
    /budgetMs: accountGapSeconds\(jobEnv\.limits, jobEnv\.browser, true\) \* 1000 \|\| undefined/.test(localWorker),
    'the budget IS the account gap — and zero (no spacing rule at all) is passed as undefined, which means unbounded, not "no time"',
  );
  assert.ok(
    localWorker.includes('published_at: result.publishedAt || new Date().toISOString()'),
    'and the queue records that instant, or the verification is charged to the gap before the next row',
  );
  assert.ok(!composerSrc.includes('verifyInFeed'), 'there is one search for the post after publishing, not two');
  /* Where the CURRENT state is the question, a glance is right and stays. */
  assert.ok(/const stillThere = await box\.isVisible\(\{ timeout: 1_000 \}\)/.test(composerSrc), '"is the box still there" is a question about now');
  const selectorsSrc = readFileSync(new URL('../facebook/selectors.ts', import.meta.url), 'utf8');
  for (const label of ['צירוף תמונה', 'תמונה או סרטון', 'add (a )?photo']) {
    assert.ok(selectorsSrc.includes(label), `the camera is recognised as "${label}" too`);
  }

  assert.ok(/const COMMENT_REASON: Record<CommentFailure, string>/.test(composerSrc), 'every way this can stop has its own sentence');
  /* Exhaustive over the FAILURES only — the two ways it can succeed are not
     failures and have no place in that map. Record<> keeps it exhaustive, so
     a new way to stop cannot be added without a Hebrew sentence for it. */
  assert.ok(/export type CommentFailure = Exclude<CommentStep, 'ok' \| 'ok-photo-unsure'>;/.test(composerSrc), 'and success is not one of them');
  for (const stop of ['no-post', 'no-box', 'not-sent', 'blocked', 'no-photo']) {
    const line = composerSrc.split('\n').find((l) => l.trim().startsWith(`'${stop}':`) || l.trim().startsWith(`${stop}:`));
    assert.ok(line && /[\u0590-\u05FF]/.test(line), `${stop} must say what happened, in Hebrew`);
  }
  /* Whether it worked or not: a comment can now succeed and still carry
     something worth saying — the picture went in and Facebook never showed it
     back — and blanking the note on success threw that away. It is '' on a
     clean success, so nothing else changes. */
  assert.ok(/comment_note: outcome\.reason/.test(localWorker), 'the worker writes the reason beside the row');
  /* And never lets the reason cost the status. comment_note arrived after
     comment_status did, so a database missing the one column would reject the
     whole write, leave the row 'pending', and have the worker comment again
     next tick — and again, and again. */
  assert.ok(/if \(!\/comment_note\|comment_shot\/\.test\(withNote\.error\.message\)\)/.test(localWorker), 'a missing note column may never block the status');
  assert.ok(/const plain = await db\.from\('social_queue'\)\.update\(base\)\.eq\('id', id\);/.test(localWorker), 'the status is written without it instead');
  /* Shown under every row that needs a person — 'failed' and 'unverified'
     alike — through the one predicate both screens import. Pinned where the
     screenshot is pinned; not repeated here. */
  /* The old reason is cleared with the state it explained: a row reading
     "ממתין" under last week's "הפוסט נמחק" is a screen contradicting itself. */
  assert.ok(/comment_status: 'pending', comment_at: null, comment_note: ''/.test(clientForComment), 'and re-queueing clears it');

  /*
   * THE ADDRESS IS KEPT ONCE IT IS FOUND.
   *
   * Finding a group post by its own words is the slow, fragile part of this —
   * a search, a scroll, and a judgement about which article is ours. Once it
   * has been done the answer is permanent, and a retry should go straight to
   * the post rather than repeat the guess.
   */
  assert.ok(/if \(outcome\.permalink && outcome\.permalink !== known\) base\.permalink = outcome\.permalink;/.test(localWorker), 'a discovered address is written back');

  /* A failure is the one thing worth retrying alone. Pressing "add a comment"
     again would re-mark the posts that already have one and ask for a second
     comment on them without the owner meaning to. */
  assert.ok(/export async function retryFailedComments/.test(clientForComment), 'failed comments can be retried on their own');
  assert.ok(/\.eq\('comment_status', 'failed'\)/.test(clientForComment), 'and only the failed ones are touched');

  /* The counts come from the database, the list from the page. They used to
     both come from the page, so a task of 117 announced itself as 59. */
  assert.ok(/export async function commentTotals/.test(clientForComment), 'the totals are counted where the rows are');
  /*
   * RE-POINTED. This pinned the literal destructuring, and the literal changed
   * when the headline was scoped to today (`done: doneAll`, with the day's own
   * figure beside it). The rule is untouched and is the one worth holding: no
   * number on this card may be the length of a list, because a page size
   * printed as a fact is how a task of 117 announced itself as 59.
   */
  assert.ok(/= totals;/.test(commentCard), 'the card reads the database totals');
  /* The danger is a list length printed as a FACT ABOUT THE WORK. A length
     stated as a length — "showing 4 of the 40 most recent" — is not that, and
     the line that does it names the database total beside it, so the page size
     can never be mistaken for the total again. */
  assert.ok(
    !/\{rows\.length\}|\{stuck\.length\}/.test(commentCard),
    'and no count on this card is a page size presented as a total',
  );
  assert.ok(
    /מוצגות \$\{shownDone\.length\} מתוך \$\{doneRows\.length\} האחרונות/.test(commentCard) &&
      /doneAll > doneRows\.length/.test(commentCard),
    'the successes panel says how many it loaded AND the real total, so neither can be read as the other',
  );
  /*
   * TWO SPANS ON ONE CARD, AND IT HAS TO SAY WHICH IS WHICH. The headline is
   * today (it sits under a row of tiles that all reset at midnight); the
   * failures and the queue below it are live, because a comment waiting has no
   * outcome and therefore no day, and a failure from Tuesday still needs a
   * person on Thursday.
   */
  assert.ok(/export async function commentTotalsSince/.test(clientForComment), "today's comments are counted from an instant");
  assert.ok(/\.gte\('comment_at', sinceISO\)/.test(clientForComment), 'by the stamp the worker writes with every outcome');
  assert.ok(/מתוך \{finishedToday\} היום/.test(commentCard), 'and the headline says the day out loud');
  assert.ok(
    /finishedToday > 0 \?/.test(commentCard),
    'a day with nothing finished shows no rate at all — 0% is a verdict on work that never happened',
  );
  /* Asked for by name: "שיהיה אופציה ללחוץ ולראות באיזה קבוצות זה פורסם". */
  assert.ok(/export async function listCommentsDone/.test(clientForComment), 'the successes can be listed');
  assert.ok(/\.order\('comment_at', \{ ascending: false \}\)/.test(clientForComment), 'newest first — the other list is oldest first, which is wrong for "what just went out"');
  assert.ok(/aria-controls="comment-successes"/.test(commentCard), 'and the green tile is a door, like the orange one');
  assert.ok(/inert=\{!openDone\}/.test(commentCard), 'whose closed panel is out of the tab order, not merely invisible');
  /* 'commenting' is a row the worker is holding at this instant. It is added
     to "waiting" rather than shown as a fourth number, because from the
     owner's side it is still a post that has not got its comment yet — but it
     has to be counted somewhere, or the totals stop adding up mid-round. */
  assert.ok(/count\('commenting'\)/.test(clientForComment), 'a comment in flight is still counted as waiting');
  /*
   * ============================================================
   * THE LIBRARY, INSIDE THE CAMPAIGN FLOW
   * ============================================================
   *
   * "+ קמפיין חדש" opens the post editor, and the editor opens empty — an
   * internal name, an empty text box, an empty media area — in front of an
   * owner whose library is full of posts they have published dozens of times:
   * "בתוך הקמפיינים אני רוצה שיהיה את ספריית התוכן שלי שאני לוחץ וזה ממלא
   * כבר הכל".
   */
  {
    const picker = readFileSync('src/components/social/StartFromLibrary.tsx', 'utf8');
    const editor = readFileSync('src/components/social/PostEditor.tsx', 'utf8');

    /*
     * A COPY, NEVER A LINK, and this is the assertion that matters. Navigating
     * to the old post instead would let a campaign editor quietly rewrite
     * something already scheduled somewhere else — the owner would be editing
     * last month's live post while believing they were writing a new one.
     */
    assert.ok(/function startFrom\(src: Post\)/.test(editor), 'picking a post fills the form from it');
    assert.ok(
      !/startFrom[\s\S]{0,600}(router\.push|savePost|setSavedId)/.test(editor),
      'and it neither navigates to the source post nor saves anything — the original must not change',
    );
    assert.ok(
      !/startFrom[\s\S]{0,600}campaign_id: src\.campaign_id/.test(editor),
      'the source post’s campaign is NOT carried over — this post is about to open one of its own',
    );
    assert.ok(
      /phone: src\.phone \|\| business\.phone/.test(editor) && /whatsapp_url: src\.whatsapp_url \|\| whatsappUrlFor/.test(editor),
      'and the WhatsApp button falls back to the business settings — a copy that dropped it would publish without the thing the post exists to produce',
    );

    /* It removes itself the moment there is work to lose: a strip of
       thumbnails whose job is to overwrite the form is a trap above a form
       somebody has started filling. */
    assert.ok(
      /hidden=\{Boolean\(postId\) \|\| Boolean\(post\.title\.trim\(\) \|\| post\.base_text\.trim\(\) \|\| post\.media\.length\)\}/.test(editor),
      'the picker is hidden on an existing post and once the new one has anything in it',
    );

    /* Its own bounded read. listPosts() fetches every non-archived post with
       base_text and media, has no limit, and is silently capped by PostgREST’s
       row ceiling — a picker needs a dozen covers, not the whole library on a
       metered phone. */
    assert.ok(/export async function listRecentPosts/.test(clientForComment), 'the picker has a bounded read of its own');
    assert.ok(/\.limit\(limit\)/.test(clientForComment.slice(clientForComment.indexOf('listRecentPosts'))), 'which is actually limited');
    assert.ok(/listRecentPosts\(\)/.test(picker) && !/listPosts\(\)/.test(picker), 'and the picker uses it rather than the unbounded one');

    /* A shortcut that cannot load is a shortcut that is missing, not a red
       banner over an editor that works perfectly without it. */
    assert.ok(/\.catch\(\(\) => \{[\s\S]{0,80}setPosts\(\[\]\);/.test(picker), 'a failed load hides the picker instead of breaking the screen');
    assert.ok(/if \(posts\?\.length === 0\) return null;/.test(picker), 'and an empty library draws nothing at all');
  }

  /*
   * ============================================================
   * A GROUP THE OWNER LEFT TURNS ITSELF OFF
   * ============================================================
   *
   * "אם אני יוצא מקבוצה כזאת או אחרת אני רוצה שהוא יצא מייד גם באפליקציה
   * שלנו, יצאתי עכשיו מקבוצה ומראה לי את אותו המספר."
   *
   * There is no API here and Facebook tells us nothing: the app can only learn
   * this the next time the worker opens that group's page. Both roads to it
   * are covered — the profile sync, which already opens every group to read
   * its name, and a publication that Facebook refuses.
   */
  {
    const profile = readFileSync('worker/facebook/profile.ts', 'utf8');

    /* THE POSITIVE SIGNAL. "No composer box" is what leaving a group looks
       like AND what a Facebook redesign looks like; guessing between them
       either strands groups the owner is still in or keeps queueing posts into
       ones they left. patterns.cannotPost is Facebook's own sentence. */
    assert.ok(/fb\.cannotPostText\(page\)/.test(profile), 'the group visit reads Facebook’s own "you cannot post here" line');
    assert.ok(
      /canPost: cannotPost === null \? null : !cannotPost/.test(profile),
      'and a check that could not run answers null — "we do not know" is not "you are not a member"',
    );
    assert.ok(
      /isVisible\(\{ timeout: 1200 \}\)/.test(profile),
      'asked of a page that is already open, so it adds no traffic to the account',
    );

    /*
     * ONLY ON A POSITIVE ANSWER — AND ONLY FROM A PERSONAL PROFILE.
     *
     * The second half is new and is the whole point: "cannot post here" means
     * "you have left the group" for a personal profile, and "this group does
     * not allow Pages" for a Page — which is true of most of them. runJob has
     * guarded this with state.asPage since it was written; this sweep did not,
     * and it walks EVERY enabled group between 02:00 and 04:00, so one night
     * signed in as a Page could retire the whole publishing list and, through
     * rules.ts, destroy every publication queued to it.
     */
    assert.ok(
      /if \(profile\.canPost === false && !state\.asPage\) \{[\s\S]{0,400}patch\.enabled = false;/.test(localWorker),
      'a group Facebook says cannot be posted in is switched off — but never while signed in as a Page',
    );
    assert.ok(
      !/canPost === true[\s\S]{0,200}enabled = true/.test(localWorker),
      'and one that can post is never switched back ON — an owner who paused a group by hand meant it',
    );
    assert.ok(
      /patch\.last_status = 'left'/.test(localWorker),
      'marked as left rather than merely off, so the screen can tell a decision from an event',
    );
    /*
     * The other road: a publication Facebook refuses. It used to write the
     * reason onto the group and leave it switched on, so every later round
     * queued another publication into a group the owner had left.
     *
     * MEASURED ON THE BRANCH, not within N characters of its first line. It
     * was written as a 900-character window and then a second case grew
     * inside that branch — a PAGE being refused, which must NOT switch the
     * group off — and the window expired before reaching the line it was
     * looking for. The test failed on code that was correct, which is the
     * kind of failure that gets a guard deleted rather than read.
     *
     * The Page half is held in worker/test/profiles.test.ts, which owns that
     * distinction; this one still owns the original: for a PERSON, refused
     * means left, and left means off.
     */
    {
      const branch = localWorker.slice(
        localWorker.indexOf("err.kind === 'cannot_post'"),
        localWorker.indexOf('const afterSubmit ='),
      );
      assert.ok(branch.length > 200, 'the cannot_post branch is found');
      assert.ok(
        /enabled: false/.test(branch),
        'a refused publication switches the group off too, instead of skipping one row and queueing the next',
      );
    }

    /*
     * ───── ONE ATTEMPT, AND THEN THE NEXT GROUP ─────────────────────────
     *
     * "אם לא הצליח לפרסם אחרי פעם ראשונה פשוט לדלג, שזה לא יעקב את כל הקמפיין."
     *
     * The ladder this replaces put a pre-submit failure back on the queue at
     * now + 10 minutes and then at now + 20, and only let the third attempt
     * fail for good. The owner photographed the result: three red rows at
     * 10:07, 10:08 and 10:09 whose trouble had started at 09:37, and nothing
     * at all on the screen in between — because the first two attempts write
     * 'scheduled', which is not terminal and so is drawn nowhere.
     *
     * The cost was not only the waiting. An unfinished row is an OPEN row,
     * and one open row per group is the rule, so each of those groups was
     * also barred from the next round for the whole half hour.
     *
     * Every anchor below is asserted unique first: the same slice written
     * against indexOf() once pointed 1,800 lines away from the branch it was
     * supposed to be reading, and passed.
     */
    {
      const only = (needle: string) => {
        assert.equal(localWorker.split(needle).length - 1, 1, `the anchor "${needle}" must appear exactly once`);
        return localWorker.indexOf(needle);
      };
      const catchBlock = localWorker.slice(only('const mayAlreadyBePosted = lastStep ==='), only("logActivity('error', 'publish_failed'"));
      const beforeTheFork = catchBlock.slice(0, catchBlock.indexOf('const afterSubmit ='));
      const localFault = catchBlock.slice(
        catchBlock.indexOf('if (LOCAL_FAULT_RE.test(raw))'),
        catchBlock.indexOf('ONE ATTEMPT. THEN ON TO THE NEXT GROUP'),
      );
      const terminal = catchBlock.slice(catchBlock.indexOf('ONE ATTEMPT. THEN ON TO THE NEXT GROUP'));
      assert.ok(beforeTheFork.length > 200 && localFault.length > 200 && terminal.length > 200, 'the three parts of the failure branch are found');

      /* --- the ladder is gone ------------------------------------------- */
      assert.ok(!/MAX_PRE_SUBMIT_ATTEMPTS/.test(localWorker), 'the attempt ladder is back');
      assert.ok(!/10 \* 60_000 \* attempts/.test(localWorker), 'and with it the ten-minutes-times-attempts stamp');

      /* --- a group's own failure is final, there and then ---------------- */
      assert.ok(
        /finish\(\{ status: 'failed', step: 'failed'/.test(terminal),
        'the first pre-submit failure must be written terminal, there and then',
      );
      assert.ok(
        !/status: 'scheduled'/.test(terminal),
        'and nothing in that branch may put the row back on the queue — a parked row holds its group against the next round',
      );
      assert.ok(!/'retry'/.test(terminal), 'nor promise an automatic retry in the bell that will never come');
      assert.ok(
        TERMINAL_STATUSES.includes('failed') && !OPEN_STATUSES.includes('failed'),
        'terminal is what frees the group the same second — that is the half of this the owner actually asked for',
      );

      /* --- but this computer's own faults are not the group's ------------ */
      assert.ok(/status: 'scheduled'/.test(localFault) && /60_000/.test(localFault), 'a closed window or a dropped line hands the row back, a minute out');
      assert.ok(
        /attempts: item\.attempts/.test(localFault),
        'and hands the attempt back with it — nothing was tried, so nothing may be spent',
      );
      assert.ok(/confirmed_at: null/.test(localFault), 'a re-queued row carries no confirmation stamp into the next attempt');
      assert.ok(
        catchBlock.indexOf('const afterSubmit =') < catchBlock.indexOf('if (LOCAL_FAULT_RE.test(raw))'),
        'the may-already-be-live test must come FIRST: a window closed a second after the Post click may not be re-queued',
      );

      /* --- and the three outcomes that must not reach either one --------- */
      assert.ok(/err instanceof SessionError/.test(beforeTheFork), 'Facebook asking for a human must still park the row, not burn it');
      assert.ok(/err\.kind === 'cannot_post'/.test(beforeTheFork), 'a group that refuses this account is still skipped and switched off, not failed');
      assert.ok(/step: 'submitted'/.test(catchBlock), 'and anything that may already be live still goes to needs_attention, never terminal');
    }

    /*
     * ───── AND THE "OURS, NOT THE GROUP'S" TEST IS NARROW ───────────────
     *
     * This is the one line standing between "a group that cannot be posted
     * in is skipped immediately" and "a dropped Wi-Fi marks the whole day
     * נכשל". Widened by a word it would swallow the composer's own Hebrew
     * diagnoses and re-queue them for ever; narrowed away it burns the queue
     * the first time the owner closes the Chromium window. So it is run, not
     * read: the literal is lifted out of the source and exercised.
     */
    {
      const literal = /const LOCAL_FAULT_RE =\s*(\/[\s\S]*?\/[a-z]*);/.exec(localWorker);
      assert.ok(literal, 'LOCAL_FAULT_RE is declared as a regular-expression literal');
      const cut = (literal as RegExpExecArray)[1].lastIndexOf('/');
      const re = new RegExp((literal as RegExpExecArray)[1].slice(1, cut), (literal as RegExpExecArray)[1].slice(cut + 1));
      for (const ours of [
        'page.goto: Target page, context or browser has been closed',
        'browserContext.newPage: Target page, context or browser has been closed',
        'page.click: Target closed',
        'page.goto: net::ERR_INTERNET_DISCONNECTED at https://www.facebook.com/groups/123',
        'net::ERR_NAME_NOT_RESOLVED',
        'TypeError: fetch failed',
        'getaddrinfo ENOTFOUND fbcdn.net',
      ]) {
        assert.ok(re.test(ours), `this is the computer's fault, not the group's: ${ours}`);
      }
      for (const theirs of [
        'לא מצאתי את תיבת "כתבו משהו…" בקבוצה. ייתכן שאין הרשאת פרסום.',
        'חלון הפוסט נפתח אבל אין בו תיבת טקסט.',
        'ההעלאה לא הסתיימה בזמן (2 קבצים).',
        'Facebook דחה את הפוסט: משהו השתבש',
        'page.waitForSelector: Timeout 60000ms exceeded.',
        'לפי פייסבוק אי אפשר לפרסם בקבוצה הזו מהחשבון הזה',
      ]) {
        assert.ok(!re.test(theirs), `this is about the group and must stay final: ${theirs}`);
      }
    }

    /*
     * AND THE SWEEP HAS TO BE AFFORDABLE, or nobody will run it twice.
     *
     * The membership question is answered on the loaded page immediately;
     * everything after it produces a PICTURE, and the networkidle wait alone
     * is fifteen seconds Facebook rarely satisfies early. About 27 seconds a
     * group with the cover work, about 11 without — over a hundred groups,
     * an hour against twenty minutes, spent re-cropping images the owner is
     * already looking at.
     */
    assert.ok(
      /if \(!needPicture\) return \{ name, image: null/.test(profile),
      'the cover work is skippable, and the membership answer comes before it',
    );
    assert.ok(
      /readGroupProfile\(page, target\.url, !\(\(target as \{ image_url\?: string \}\)\.image_url \?\? ''\)\)/.test(localWorker),
      'and it is skipped for a group that already has a picture',
    );
    /* Nothing is lost: the deliberate one-group refresh still wants a new
       cover, so it clears the stored one and the same rule fetches it. */
    const clientSrc = readFileSync('src/lib/social/client.ts', 'utf8');
    assert.ok(/if \(opts\?\.picture\) patch\.image_url = '';/.test(clientSrc), 'a deliberate refresh clears the picture so a new one is fetched');
    assert.ok(
      /requestGroupRefresh\(\[g\.id\], \{ picture: true \}\)/.test(readFileSync('src/app/social/groups/page.tsx', 'utf8')) &&
        /requestGroupRefresh\(\), '/.test(readFileSync('src/app/social/groups/page.tsx', 'utf8')),
      'one group asks for the picture, the sweep over all of them does not',
    );

    /* rules.ts is what makes "off" mean "not published to" — without it this
       whole change would be a label. */
    const rules = readFileSync('src/lib/social/rules.ts', 'utf8');
    assert.ok(/if \(!target\.enabled\) return \{ action: 'skip'/.test(rules), 'and a target that is off is skipped before it is claimed');

    /* Said out loud, both on the screen and in the log. */
    const groupsPage = readFileSync('src/app/social/groups/page.tsx', 'utf8');
    const groupCard = readFileSync('src/components/social/GroupCard.tsx', 'utf8');
    assert.ok(/כנראה יצאתם ממנה/.test(groupsPage), 'the list row says why the group is off');
    assert.ok(/group\.last_status === 'left' \? 'bg-warning-400'/.test(groupCard), 'and the card marks it apart from a group the owner paused');
    assert.ok(/target_left:/.test(readFileSync('src/lib/social/activity-text.ts', 'utf8')), 'the activity log has a sentence for it');
  }

  /* One per tick. Twenty-eight comments inside a minute is worth nothing to
     anybody reading them and a great deal to whatever watches for bursts. */
  assert.ok(/const COMMENTS_PER_TICK = 1;/.test(localWorker), 'comments go out one at a time, not in a burst');

  /*
   * ============================================================
   * ONE FACEBOOK ACCOUNT IS A ROW, NOT THREE COLUMNS ON A WORKER
   * ============================================================
   *
   * The connected account lived only as fb_user_id / fb_user_name /
   * fb_avatar_url on social_workers, which is exactly one account by
   * construction — a second would have to overwrite the first. social_accounts
   * has been in the schema since the beginning with nothing ever writing to
   * it, and social_targets.account_id already points at it. The shape for more
   * than one account was there all along, unused.
   *
   * Nothing reads this yet: the dashboard still takes the connected account
   * from the worker's own columns and one machine still means one account.
   * It only means the second account will have somewhere to be.
   */
  assert.ok(/\.from\('social_accounts'\)\.upsert\(/.test(localWorker), 'the connected account is recorded as its own row');
  assert.ok(
    /'tenant_id,provider,provider_user_id',\s*\n\s*'provider,provider_user_id',/.test(localWorker),
    'and re-connecting the same account updates it rather than duplicating it — per business once v17 has run, and by the old whole-database key until then',
  );
  /* Reported and then ignored. Bookkeeping nobody reads yet may never stop a
     publication — same rule the avatar upload and the note column follow. */
  assert.ok(/if \(upsert\.error\) console\.error/.test(localWorker), 'and a failure to record it never stops the worker');
  /* Still one account on screen, still one queue. The step is invisible. */
  assert.ok(/fb_user_id: account\.id/.test(localWorker), 'the worker still carries the account it is signed into');

  /*
   * ==========================================================
   * ONE ACCOUNT MEANS NO FILTER — the step must be a PROVABLE no-op
   * ==========================================================
   *
   * This touches the query that finds work, on a machine that self-updates
   * within ten minutes and publishes a post a minute. If it is wrong the
   * symptom is not an error, it is a business that stops and nobody notices.
   * So while there is one account the queue is read exactly as it always was,
   * and "we have not looked yet" must read as one account rather than none.
   */
  const scopeSrc = readFileSync(new URL('../../src/lib/social/account-scope.ts', import.meta.url), 'utf8');
  assert.ok(/if \(\(state\.accountsTotal \?\? 0\) <= 1\) return null;/.test(scopeSrc), 'one account in the system means no filter at all');
  /* The due query and anyDue ask the SAME function. A worker that checks
     wider than it claims reports itself busy over work it will never do, and
     the idle chores — the round's comments among them — never run again. */
  assert.ok((localWorker.match(/queueScope\(state\)/g) ?? []).length >= 2, 'the claim and the busy check ask one function, not two copies of a rule');
  /*
   * A GROUP WITH NO ACCOUNT YET IS STILL OURS. addGroup does not stamp an
   * account (src/lib/social/client.ts), and adoption stops once a second
   * account exists — so without this every group added from then on would be
   * invisible to every worker, for ever, with no error anywhere.
   */
  assert.ok(/account_id\.eq\.\$\{scope\},account_id\.is\.null/.test(localWorker), 'a group nobody has claimed is still publishable');
  /*
   * AND A WORKER THAT HAS NARROWED ITSELF TO NOTHING SAYS SO. Sign the
   * browser into a second Facebook account and every group still belongs to
   * the first: the queue matches nothing, the heartbeat says online, the
   * dashboard is green, and the rows pile up past due. That is the one
   * failure this owner cannot detect for himself.
   *
   * THIS CHECK USED TO READ `state.attention = says`, AND THAT PIN WAS THE
   * BUG — which is worth writing down, because the assertion was right about
   * the requirement and wrong about the mechanism, and it held the mechanism
   * in place for weeks.
   *
   * `attention` is not "a sentence for the card". It is the field the top of
   * tick() RETURNS on: set, the worker publishes nothing, in every campaign,
   * for every group, and every chore stops too. So pinning this sentence
   * there pinned a permanent halt — and an un-clearable one, because the five
   * commands that blank `attention` all run a login check on the way, which
   * calls recordAccount → learnAccountScope → sets it again one tick later.
   * A supported action (adding an account, switching identity) could stop a
   * business publishing for ever, reported as "ממתין לטיפול ידני" — inviting
   * the one manual action that cannot help it.
   *
   * The requirement is unchanged and is asserted below in full: the narrowing
   * reaches the activity log AND the dashboard card. What changed is that it
   * travels as `notice`, which the heartbeat carries into the same column the
   * card has always read, with `status` untouched. worker/test/hold-reason
   * .test.ts holds the rest of this guarantee and proves eight mutations of
   * it caught, the first of them being a revert to the line above.
   */
  assert.ok(/'account_scope_narrowed'/.test(localWorker), 'a worker taking no work writes it in the activity log');
  assert.ok(/state\.notice = says;/.test(localWorker), 'and on the dashboard card, not only in a log nobody has open');
  assert.ok(
    /attention_message: state\.attention \|\| state\.notice,/.test(localWorker),
    'the card reads it off the heartbeat — a notice with nowhere to be drawn is the same as no notice',
  );
  assert.ok(
    !/state\.attention = says;/.test(localWorker),
    'and it is NOT the gate: news about some groups may never stop all of them',
  );
  /* A read that merely came back empty must not un-learn a known account. */
  assert.ok(/if \(mine\.data\) state\.accountRow =/.test(localWorker), 'a transient empty read never blanks the account already identified');
  /* Adoption fills a gap and never moves a group, and stops the moment the
     owner of a group becomes a decision rather than an inference. */
  assert.ok(/\.is\('account_id', null\)/.test(localWorker), 'adoption only claims rows nobody has claimed');
  assert.ok(/state\.accountsTotal === 1 && state\.accountRow/.test(localWorker), 'and only while there is exactly one account');
  /* Known before the loop can publish, not ten minutes later: the self-update
     restarts this process, and an unfiltered restart publishes the wrong
     account's groups under the wrong name. */
  const learnAt = localWorker.indexOf('await learnAccountScope(state, db, state.accountId)');
  const loopAt = localWorker.indexOf('while (!stopping)');
  assert.ok(learnAt > 0 && loopAt > 0 && learnAt < loopAt, 'the worker knows which account it is before the loop is allowed to claim');
  /*
   * THE SPACING GATE READS ONE COLUMN OF ONE TABLE, and it goes back to that.
   *
   * It was scoped by account, which fixed nothing — rules.ts is the authority
   * and is still global, so the gate would open and rules.ts would defer every
   * row anyway: thirteen round trips and a "נדחה" line each, the exact burst
   * the gate exists to prevent. And it meant an inner join in a read whose
   * answer decides when the next post goes out, where a join can only ever
   * REMOVE rows.
   */
  /* Bounded by the function's own closing brace, not by the next banner
     comment: roomForChores now sits between the two and does join, legally. */
  const gateFrom = localWorker.indexOf('async function spacingGate');
  const gateSrc = localWorker.slice(gateFrom, localWorker.indexOf('\n}\n', gateFrom));
  assert.ok(!/!inner/.test(gateSrc), 'the spacing gate joins nothing');
  /* And a spacing read that failed means WAIT, not GO. The error was
     discarded, so a network blip read as "nothing was ever published" and
     every due row went out back to back — which is how an account is flagged. */
  assert.ok(/if \(lastError\) return \{ open: false/.test(localWorker), 'a spacing read that failed holds the gate shut');

  /*
   * THE TRUTH TABLE, RUN RATHER THAN READ.
   *
   * Every other assertion here matches source text, which proves the code
   * says something, not that it does it. This one decision is where being
   * wrong is worst and least visible, so it is exercised: it lives in its own
   * module precisely because the worker starts itself on import and could
   * never be called from a test.
   */
  for (const [label, state, want] of [
    ['nothing known yet — the first tick after an update', {}, null],
    ['one account, not yet identified', { accountsTotal: 1 }, null],
    ['one account, identified', { accountsTotal: 1, accountRow: 'a' }, null],
    ['two accounts, identified — take only mine', { accountsTotal: 2, accountRow: 'a' }, 'a'],
    ['two accounts, NOT identified — take nothing, never everything', { accountsTotal: 2 }, NO_ACCOUNT],
    ['a hundred accounts, identified', { accountsTotal: 100, accountRow: 'z' }, 'z'],
  ] as const) {
    assert.equal(queueScope(state), want, `queueScope: ${label}`);
  }

  const accountPage = readFileSync(new URL('../../src/app/social/account/page.tsx', import.meta.url), 'utf8');
  const clientSrc = readFileSync(new URL('../../src/lib/social/client.ts', import.meta.url), 'utf8');
  /*
   * RE-POINTED WITH ITS SIBLINGS ABOVE. This held that the chip's way out led
   * to a real screen rather than to an anchor on the one it was already on.
   * The chip is gone from the publishing panel by request, so the claim moves
   * to the thing that still has to be true: the account screen is still the
   * place that owns profiles, and it is still reachable from the app.
   */
  assert.ok(!/href="\/social\/account"/.test(hero), 'the publishing panel no longer links out of itself for an account it does not draw');
  {
    const shell = readFileSync(new URL('../../src/components/social/SocialShell.tsx', import.meta.url), 'utf8');
    assert.ok(/\/social\/account/.test(shell), 'and the account screen is still reachable from the app’s own navigation');
  }

  /*
   * THIS RULE REPLACES "no password may be typed into this product", and the
   * replacement is the owner's decision, made twice and for a reason: the
   * product is to be sold, and a customer who has to walk to the machine to
   * sign in is a customer who cannot buy it.
   *
   * What the old rule was protecting is unchanged and asserted below — this
   * must never become a password store. The sign-in details travel as a
   * ONE-TIME command payload and nothing may keep them:
   */
  assert.ok(
    /update\(\{ \.\.\.patch, worker_id: workerId, \.\.\.\(withPayload \? \{ payload: \{\} \} : \{\}\) \}\)/.test(localWorker),
    'claiming a command empties its payload, in the same statement',
  );
  const claimAt = localWorker.indexOf('const claimed = await claimCommand(cmd.id');
  const loginAt = localWorker.indexOf('session.interactiveLogin(');
  assert.ok(claimAt > 0 && loginAt > claimAt, 'wiped BEFORE the browser opens, so a crash mid-login leaves nothing behind');
  assert.ok(!/select\('\*'\)[\s\S]{0,120}social_worker_commands|from\('social_worker_commands'\)\.select\('\*'\)/.test(clientSrc), 'the command list must name its columns, never ask for all of them');
  assert.ok(/const COMMAND_COLUMNS = /.test(clientSrc) && !/COMMAND_COLUMNS = '[^']*payload/.test(clientSrc), 'and that list must not include the payload');
  /* Comments stripped first. The note above that code explains WHY nothing is
     persisted, and a whole-file search found the explanation and failed on it
     — the third time this file has caught itself that way. */
  const accountCodeOnly = accountPage.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/localStorage|sessionStorage/.test(accountCodeOnly), 'nothing typed on this screen may be persisted in the browser');
  assert.ok(/autoComplete="off"/.test(accountPage), 'nor offered to the browser password manager as this site\'s own credential');
  /* Typed into Facebook's own form, by attribute rather than by any word in
     any language — the same discipline the rest of the module keeps. */
  assert.ok(
    /input\[name="email"\]/.test(sessionSrc) && /input\[name="pass"\]/.test(sessionSrc),
    "the worker fills Facebook's own login form, it does not forge a session",
  );
  /*
   * And the screen must say the two things somebody paying for this deserves
   * to hear from it rather than from Facebook: that automated sign-in is
   * against Facebook's terms and can lock an account, and that a code or
   * device approval is normal and is answered on the machine. Without the
   * second, a half-finished login reads as a broken product.
   */
  assert.ok(/תנאי השימוש של פייסבוק/.test(accountPage), 'the screen states that automated sign-in is against Facebook terms');
  assert.ok(/נעיל/.test(accountPage), 'and that an account can be locked over it');
  assert.ok(/קוד אימות/.test(accountPage), 'and that Facebook will often ask for a code');
  /*
   * AND FACEBOOK'S QUESTION IS ANSWERED FROM THE SCREEN.
   *
   * This is the line between a tool its author can use and a product somebody
   * can buy. A login stops dead when Facebook asks for a code, and the old
   * answer — "go to the computer and type it into the window" — is not an
   * instruction a customer can follow when the browser runs on a machine they
   * will never see. The page is photographed as-is, so a challenge in any
   * language of any kind reaches the person who can answer it, and nothing
   * here has to understand a word of it.
   */
  assert.ok(/onChallenge/.test(sessionSrc) && /page\.screenshot/.test(sessionSrc), 'a challenge mid-login is photographed, not interpreted');
  assert.ok(/async function askOnScreen/.test(localWorker), 'and carried to the screen');
  assert.ok(/from\('social-debug'\)/.test(localWorker), 'into the private bucket — it is a photograph of somebody mid-login');
  assert.ok(/screenshotUrl\(shotPath\)/.test(accountPage), 'and read back through a signed URL, never a public one');
  /* Answered once, then taken down: a picture of a question already answered
     is worse than none, because the screen goes on asking it. */
  assert.ok(/async function clearChallenge/.test(localWorker), 'a resolved challenge is taken off the screen');
  assert.ok(
    /interactiveLogin\([\s\S]{0,120}\);\s*await clearChallenge\(state\);/.test(localWorker),
    'on every exit from a login, whatever its outcome',
  );
  /* The answer travels like the password: one-time, wiped as it is claimed. */
  assert.ok(/'verify'/.test(accountPage) && /\{ code: code\.trim\(\) \}/.test(accountPage), 'what was typed goes back as a one-time verify payload');
  assert.ok(
    /const claimed = await claimCommand\(row\.id, state\.id, \{[\s\S]{0,140}status: 'done'/.test(localWorker),
    'and is emptied by the same claim that every other command goes through',
  );
  assert.ok(!/בחלון שעל המחשב|החלון על המחשב נשאר פתוח/.test(accountPage), 'and the screen no longer tells anyone to walk to the machine');

  /*
   * ─── 25.11.2026 · AND NOT ONLY DURING A LOGIN ──────────────────────────
   *
   * "אי אפשר לעשות דפדפן שירוץ על ענן במקום המחשב?"
   *
   * It can — worker/Dockerfile is exactly that — and the relay above is the
   * piece that makes it usable by somebody who will never see the machine.
   * It was wired to ONE caller: the login command. Every other path that met
   * a security check returned "פתחו את הדפדפן וטפלו בה", which in a container
   * is an instruction nobody can follow: the worker drops to needs_auth, the
   * gates below it hold, and one check silently ends the account's publishing
   * until a human reaches a screen that does not exist.
   *
   * So it is wired into the PERIODIC CHECK, which runs before every batch and
   * therefore catches a check raised by any operation within one cycle —
   * without one line changing in the path that publishes his posts.
   */
  assert.ok(
    /async checkLogin\(\s*headless: boolean,\s*hooks\?: \{ onChallenge\?/.test(sessionSrc),
    'the periodic connection check can carry a challenge to the screen too',
  );
  assert.ok(
    /if \(kind === 'checkpoint' && hooks\?\.onChallenge\)/.test(sessionSrc),
    'and photographs the check rather than telling a screenless machine to open a browser',
  );
  assert.ok(
    /await typeChallengeAnswer\(page, answer\);\s*await page\.waitForTimeout\(4000\);\s*kind = await classifyPage/.test(sessionSrc),
    'the answer is typed in and the page READ AGAIN — answering is not passing',
  );
  assert.ok(
    (localWorker.match(/onChallenge: \(shot\) => askOnScreen\(state, shot\)/g) ?? []).length >= 3,
    'and every caller of the check hands the relay over, not just the login command',
  );
  /* The question comes off the screen by itself now, because the login path
     is no longer the only thing that can raise it. */
  assert.ok(
    /console\.log\('\[worker\] ✓ התקבלה תשובת אימות מהמסך\.'\);[\s\S]{0,700}await clearChallenge\(state\);/.test(localWorker),
    'an answered challenge is cleared by the function that raised it',
  );
  assert.ok(
    /console\.log\('\[worker\] ℹ לא התקבלה תשובת אימות בזמן\.'\);[\s\S]{0,120}await clearChallenge\(state\);/.test(localWorker),
    'and so is one that expired — a stale question is worse than none',
  );
  /* And the sentence no longer claims a login is in progress, because it
     may not be. */
  assert.ok(
    !/פייסבוק מבקשת אימות כדי להשלים את ההתחברות/.test(localWorker),
    'the activity line no longer says "to complete the login" for a check that is not one',
  );

  /*
   * ─── 26.11.2026 · ONE FACEBOOK ACCOUNT, ONE WORKER ─────────────────────
   *
   * "שתוכנה והדפדפן ירוצו על ענן גם אצלי וגם אצל הלקוחות."
   *
   * A worker registers on (tenant_id, name), so worker@cloud and
   * worker@DESKTOP-xxxx are two rows and both can be online with the same
   * fb_user_id — because the migration COPIES the profile and
   * desktop/main.ts defaults openAtLogin to true. One Facebook account live
   * from a home connection and a datacenter in the same minute is the
   * literal definition of a stolen session, and both workers show green, so
   * nobody would notice. At ten customers it is systematic.
   */
  assert.ok(/async function twinWorkerHold/.test(localWorker), 'a worker notices a twin on its own Facebook account');
  assert.ok(
    /\.eq\('fb_user_id', mine\)[\s\S]{0,80}\.neq\('id', state\.id\)/.test(localWorker),
    'found by the account they share, not by name — the names are what differ',
  );
  assert.ok(/if \(!mine\) return '';/.test(localWorker), 'and never on an empty account id, which would match every worker that has not logged in');
  assert.ok(
    /\.gt\('last_seen_at'/.test(localWorker),
    'only a twin that is actually alive — a retired row is not a second session',
  );
  /* THE NEWCOMER YIELDS: the real case is a PC waking up into a cloud worker
     that has run for weeks, so the PC must be the one that stands down. */
  assert.ok(
    /const elder = twins\.find\(\(t\) => \(Date\.parse\(t\.created_at\) \|\| 0\) < ours\);/.test(localWorker),
    'the older registration keeps the account and the newcomer stands down',
  );
  /* IT ADDS NO GATE. It feeds the attention mechanism that already stops
     everything, so the publishing path is untouched. */
  assert.ok(
    /const twin = await twinWorkerHold\(state\)[\s\S]{0,260}if \(state\.attention\) return idle/.test(localWorker),
    'and it stops the worker through the attention gate that already exists, not a new one',
  );
  assert.ok(/'worker_twin'/.test(localWorker), 'and it is written to the history, because both workers otherwise show green');
  /* A FAILED READ MUST NOT STOP A QUEUE. The hazard is rare; silence is not
     a reason to hold every publication. */
  assert.ok(
    /if \(error\) return state\.twinHold = '';/.test(localWorker),
    'a read it could not make holds nothing — the cure must not be worse than the hazard',
  );

  /*
   * A MISSING MIGRATION MUST NOT MAKE THE WORKER IGNORE EVERYTHING.
   *
   * Emptying the payload as the command is claimed is right, and on a database
   * where v11 has not been run that column does not exist — so the update
   * failed, the row was never claimed, and supabase-js returned the error
   * rather than throwing it. Discarded, that turned one un-run migration into a
   * command stuck at "pending" forever with nothing written anywhere to say
   * why. Observed on the owner's machine.
   */
  assert.ok(/async function claimCommand/.test(localWorker), 'claiming a command is one place that checks its own result');
  assert.ok(/social-latest\.sql/.test(localWorker), 'and names the migration when that is the cause');
  assert.ok(/'commands_payload_missing'/.test(localWorker), 'where the owner reads, not only in a terminal');
  assert.ok(/attempt\(false\)/.test(localWorker), 'then claims it anyway — a missing column stops tidiness, never the product');
  /* And "pending" is not a word on a phone screen. The one state that needs
     explaining was the one the English hid. */
  assert.ok(/function commandLine/.test(accountPage), 'the last command is a Hebrew sentence, not a column value');
  assert.ok(/ממתינה/.test(accountPage) && /לא פועלת/.test(accountPage), 'and a command nobody picked up says which thing is not running');

  /* Signing in wipes the old session first: typed onto a live session, the new
     details land on a page that is not asking for them. */
  assert.ok(
    /sendWorkerCommand\([^;]*'logout'\);[\s\S]{0,200}sendWorkerCommand\([^;]*'login'/.test(accountPage),
    'signing in disconnects before it connects',
  );
  /*
   * And disconnecting must FORGET. The profile is wiped from the machine, but
   * the name and face live in the database — left there, somebody switching
   * accounts would go on seeing the account they just left, beside a chip
   * saying nothing is connected.
   */
  assert.ok(/async function forgetAccount/.test(localWorker), 'logout clears the stored account');
  assert.ok(
    /fb_user_id: '', fb_user_name: '', fb_avatar_url: ''/.test(localWorker),
    'all three fields, or the dashboard keeps showing the previous person',
  );
  assert.ok(
    /await session\.logout\(\);[\s\S]{0,900}await forgetAccount\(state\);/.test(localWorker),
    'and it happens on the logout command, not somewhere hopeful',
  );

  console.log('signed-in-account tests OK');
}

/* ----------------------------------------- assigning a group to a city */
{
  const groupsPage = readFileSync(new URL('../../src/app/social/groups/page.tsx', import.meta.url), 'utf8');
  const card = readFileSync(new URL('../../src/components/social/GroupCard.tsx', import.meta.url), 'utf8');

  /*
   * detectCity() reads the group's NAME, so a group named something it cannot
   * read lands in "אחר" — 57 of them did — and nothing on the screen could
   * move it out. The sheet is that way out, and it must be reachable BOTH for
   * one group and for a selection, or sorting 57 of them is 57 trips.
   */
  assert.ok(/'שייך לעיר'[\s\S]{0,120}setCityFor\(\[g\.id\]\)/.test(groupsPage), 'a single group must be assignable from its own menu');
  assert.ok(/'שייך לעיר'[\s\S]{0,200}setCityFor\(selected\)/.test(groupsPage), 'and a whole selection at once');
  assert.equal((groupsPage.match(/open=\{cityFor !== null\}/g) ?? []).length, 1, 'one sheet serves both doorways');

  /*
   * It must write `city`, the field cityOf() prefers over the guess — writing
   * anything else would leave the group in "אחר" with a chip claiming
   * otherwise.
   */
  assert.ok(groupsPage.includes("bulkUpdateTargets(ids, { city: c })"), 'the sheet writes the city field itself');
  assert.ok(
    groupsPage.includes("const cityOf = useCallback((g: SocialTarget) => g.city || detectCity(g.name), [])"),
    'and a set city still outranks the guess',
  );
  assert.ok(groupsPage.includes('cityLabel={cityOf(g)}'), 'the card is told the city by the page, so the grid and the chip cannot disagree');

  /*
   * A guess and a fact must not look the same. The chip is brand-coloured
   * when the owner set the city and neutral with a "?" when it was inferred
   * — otherwise the card asserts something the product does not know.
   */
  /* The RULE is unchanged; the mechanism is not. A Badge on an 80px card is
     mostly its own padding, so the chip became a line of text and the
     brand/muted distinction moved from `tone` to the text colour. */
  assert.ok(/group\.city \? 'text-brand-400' : 'text-mist-500'/.test(card), 'a set city and a guessed one must be told apart');
  assert.ok(card.includes('`${cityLabel}?`'), 'and the guess must say it is one');

  /*
   * FOUR ACROSS IS AN ARITHMETIC CONSTRAINT, not a style.
   *
   * ~80px of card at 375px cannot hold two 44px hit boxes pushed into
   * opposite corners — they overlap in the middle and one silently eats the
   * other's taps. So exactly one interactive control may sit on the card
   * face, and the favourite toggle is the one that moved into the menu it was
   * already in. The star that remains is a MARK: aria-hidden and
   * pointer-events-none, so it cannot take a tap from the menu beside it.
   */
  assert.ok(/grid-cols-4 gap-2/.test(groupsPage), 'the phone grid is four across');
  assert.ok(!/<button[\s\S]{0,400}onToggleFavorite/.test(card), 'the favourite toggle must not sit on the card face at this width');
  assert.ok(/'הוסף למועדפות'/.test(groupsPage), 'the capability stays, one tap deeper, in the overflow menu');
  assert.ok(/pointer-events-none[\s\S]{0,160}StarIcon/.test(card), 'the favourite star that remains is a mark, not a target');
  assert.equal(
    (card.match(/grid h-11 w-11|h-11 w-11 place-items-center/g) ?? []).length,
    0,
    'no second 44px corner box on the card face',
  );

  console.log('city-assignment tests OK');
}

/* ----------------------------------------- the upcoming list scrolls */
{
  const timeline = readFileSync(new URL('../../src/components/social/Timeline.tsx', import.meta.url), 'utf8');
  const dash = readFileSync(new URL('../../src/app/social/page.tsx', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../../src/lib/social/client.ts', import.meta.url), 'utf8');

  /*
   * The dashboard must hand the strip every row it READ, not a window onto it.
   *
   * RE-POINTED at the props rather than at one line of JSX: the element grew
   * an onMoreDone and Prettier broke it across lines, which said nothing
   * whatever about the rule. Each prop is checked on its own so the formatting
   * is free to change and the rule is not.
   */
  /*
   * RE-POINTED AT THE WINDOW. The card now shows the next 24 hours rather than
   * the whole queue, so "every row it READ" became "every row it read that is
   * inside the window" — `soon`, which is the ordered-ascending read filtered
   * at its tail and therefore loses nothing the window contains.
   *
   * The rule itself is untouched and is the reason `total` moved with it: the
   * strip must render all of what it was given and scroll, and the footer must
   * count what is BEYOND it from a source that is not a capped array.
   * data.upcomingSoon is a head count; summary.automaticWaiting would now be
   * the wrong set entirely.
   */
  /*
   * ─── RE-POINTED 09.11.2026 ──────────────────────────────────────────────
   *
   * This held four props together on the dashboard's <Timeline> so the strip
   * could not quietly go back to drawing six of twenty-six. The dashboard has
   * no <Timeline> any more — "הפרסומים הקרובים" was deleted as a duplicate of
   * "תור פרסומים" above it.
   *
   * The rule it was standing in for is the one that matters and it moves to
   * the card that inherited the job: the queue card draws a FIXED number of
   * upcoming rows by design, and the number of rows it is handed may not be
   * the capped read's length. And the clock came with the deleted card — a
   * queued row that says only "בתור" cannot answer "when", which was the one
   * thing the deleted card did that this one did not.
   *
   * ─── RE-POINTED 13.11.2026 — THE FIVE BECAME A WINDOW ──────────────────
   *
   *   "תוסיף כאן אופציה של גלילה למעלה למטה בתוך החלון תורים לראות מה כבר
   *    פורסם ומה עומד להתפרסם"
   *
   * The card scrolls now, and holds what has already gone out today above the
   * live row as well as the queue below it. So the constant moved from `5` to
   * a named cap, and the rule did not move at all: it is still a FIXED number
   * and still never `data.upcoming.length`.
   *
   * AND THE FOOTER'S COUNT IS `summary.automaticWaiting` — which the note
   * above warns is "the wrong set entirely". That was true of the DELETED
   * card: its window was the next 24 hours, so a count of every waiting row on
   * every future day did not describe it. This card has no time bound at all —
   * `data.upcoming` is listQueue filtered to AUTOMATIC_WAITING_STATUSES and
   * nothing else — so automaticWaiting is exactly the set it is a window onto,
   * which is what status.ts's own docstring says that figure is for.
   */
  assert.ok(!dash.includes('<Timeline'), 'the dashboard no longer draws a second upcoming list');
  assert.ok(dash.includes('data.upcoming.slice(0, UPCOMING_SHOWN)'), 'the queue card draws a fixed window of the queue');
  assert.ok(/const UPCOMING_SHOWN = \d+;/.test(dash), 'and that window is a constant, not the capped read’s length');
  assert.ok(!dash.includes('data.upcoming.slice(0, data.upcoming.length)'), 'and never the length of the array it came from');
  /*
   * THE OTHER HALF OF THE WINDOW: what has already been published. Same rule
   * from the other end — a fixed cap, and what is beyond it counted off the
   * three exact head counts for today rather than off `doneToday`, which is
   * itself a capped read.
   */
  /* Whitespace-insensitive on purpose: a literal newline inside the needle
     would stop matching the moment the expression is re-indented, and on a
     CRLF checkout it would never match at all. */
  assert.ok(/data\.doneToday\s+\.slice\(0, HISTORY_SHOWN\)/.test(dash), 'and it carries today’s finished rows above the live one');
  assert.ok(
    dash.includes('.sort((a, b) => a.at.localeCompare(b.at))'),
    'sorted by the instant each row PRINTS — the read orders on updated_at while the row draws published_at, and a column of times that does not run forwards cannot be read',
  );
  assert.ok(/const HISTORY_SHOWN = \d+;/.test(dash), 'behind a constant of its own');
  /*
   * AND THE WINDOW SAYS WHAT IT SHOWS — never a remainder.
   *
   * The three "today" figures on this screen are keyed on two different
   * columns (countPublishedSince filters on published_at; countFailuresSince
   * and listTimelineDone both filter on updated_at), so "how many more than
   * this list holds" is a subtraction across sets that do not line up. The
   * line states the constants it drew instead, and only when the array it
   * drew from really was cut.
   */
  assert.ok(dash.includes('const cutBack = data.doneToday.length > HISTORY_SHOWN;'), 'the window line is drawn only when the history really was cut');
  assert.ok(dash.includes('const cutOn = data.upcoming.length > UPCOMING_SHOWN;'), 'and only when the queue really was');
  assert.ok(!/flowWindow=\{[^}]*summary\.|flowWindow=\{[^}]*data\.today/.test(dash), 'and it never subtracts one scope from another to make a remainder');
  /*
   * THE HEADING COUNTS NOTHING. It read `תור פרסומים ({rows.length})` while
   * the list WAS the queue; the list is now a window onto a longer day, and
   * every exact count on this screen is scoped differently from the next —
   * with the owner's iron rule ("חישוב של ממתינים בתור זה רק מה שאמור לצאת
   * באותו היום") printed on a tile a few centimetres below. A second number
   * up here could only disagree with it.
   */
  /*
   * ─── ONE SENTENCE PER BRANCH, NOT A PREFIX PLUS A TAIL ──────────────────
   *
   * The repeat line was built as a fixed prefix — "חזרה יומית פעילה — הסבב
   * הבא ייפתח" — plus a branch, and the open-window branch began "— חלון
   * הפרסום פתוח, הסבב הבא ייפתח בכל רגע". So that state rendered "הסבב הבא
   * ייפתח" twice in one line.
   *
   * Each branch carries its own whole sentence now, which is why the opening
   * words appear once per branch and the promise appears at most once in
   * each. Counted rather than pattern-matched: a fourth branch written the
   * old way puts the count back out of step.
   */
  {
    const next = readFileSync(new URL('../../src/components/social/NextPublication.tsx', import.meta.url), 'utf8');
    const lines = next.split('\n').filter((l) => !l.trimStart().startsWith('*') && !l.trimStart().startsWith('/*'));
    const branches = lines.filter((l) => l.includes('חזרה יומית פעילה'));
    assert.equal(branches.length, 3, `the repeat line has one whole sentence per branch — found ${branches.length}`);
    for (const line of branches) {
      assert.equal(
        (line.match(/הסבב הבא ייפתח/g) ?? []).length <= 1,
        true,
        `a branch may promise the next round once, not twice — "${line.trim().slice(0, 90)}"`,
      );
    }
  }
  {
    const flow = readFileSync(new URL('../../src/components/social/LiveFlow.tsx', import.meta.url), 'utf8');
    /* The heading as JSX: the words alone on their line, with nothing
       interpolated after them. (The rendered version is asserted in a real
       browser by worker/test/live-flow.test.ts — `eq(box.head, 'תור
       פרסומים')` — which is what catches a number arriving from anywhere
       else; this is the source half, so a reader of the file sees the rule.) */
    /* `\s` and not a bare `\n`: the installer is built on a Windows runner
       where every line ends CRLF, and package.test.ts refuses a regex that
       would quietly stop matching there. */
    assert.ok(/\s+תור פרסומים\s+<\/h3>/.test(flow), 'the queue heading names the card and counts nothing');
  }
  /*
   * 12.11.2026 — AND THE INSTANT IT CARRIES IS THE FORECAST.
   *
   * This pinned `formatTimeHe(r.scheduled_at)`, which was the whole point
   * when the clock arrived: a row saying only "בתור" cannot answer "when".
   * It answered with the PLANNED instant, and on a queue held by the
   * hundred-publication pause that read 14:29 at 17:15. The claim it is
   * here to defend — the row says when — is kept; what it says is now the
   * instant the engine will really use.
   */
  assert.ok(dash.includes('at: forecastText(queueForecast.get(r.id) ?? r.scheduled_at),'), 'and each of them carries the instant the engine will use');
  assert.ok(/projectQueue\(/.test(dash), 'built by the one projection module, not by hand on this screen');
  {
    const flow = readFileSync(new URL('../../src/components/social/LiveFlow.tsx', import.meta.url), 'utf8');
    assert.ok(
      /r\.at \? `\$\{r\.at\} · ` : ''/.test(flow),
      'a queued row draws its time before its place in the queue — without it the dashboard cannot say WHEN anything goes out',
    );
    assert.ok(
      /i === firstNext \? 'בתור הבא' : 'בתור'/.test(flow),
      'and only the first waiting row may claim nothing is in front of it',
    );
  }

  /*
   * WHAT ALREADY WENT OUT STAYS ON THE RAIL — as a SECOND read.
   *
   * A row used to leave this list the instant it published: on screen with a
   * countdown at 17:49, gone at 17:50, so the one card that shows the run in
   * order never showed a single thing the run had done. It stays now, with
   * its outcome.
   *
   * It may not be merged into `upcoming`. That array is read with
   * AUTOMATIC_WAITING_STATUSES and BOTH the card's subtitle (summary.queued)
   * and its footer (summary.automaticWaiting) count that same set — a
   * finished row inside it would put the list and every number about it into
   * disagreement, which is the defect this file has the most tests for. So:
   * its own read, its own statuses, from status.ts rather than an inline
   * list, and the waiting read left exactly as it was.
   */
  /*
   * THE FINISHED ROWS, IN THE MODE THAT CLAIMS THEM.
   *
   * This pinned `done={data.doneToday}` — handed over unconditionally. The
   * card renames itself on the same data (`soon.length ? 'הפרסומים הקרובים'
   * : 'מה קרה היום'`), so under the first title the list was mostly rows
   * marked דולג: "בפרסומים הקרובים להראות רק את הפרסומים שצריכים לצאת".
   * The claim is the same — the strip must be handed the finished rows —
   * and it is now asked of the mode where that title is true.
   */
  /*
   * RE-POINTED 09.11.2026. The strip this described was "הפרסומים הקרובים",
   * deleted as a duplicate of "תור פרסומים" above it. The finished rows did
   * not go with it: the queue card draws the last one that FINISHED at the
   * head of its list, which is the same claim — the one screen that shows the
   * run in order must show something it has done — asked of the card that
   * inherited the job. The rest of the day is "פעילות אחרונה" and /social/history.
   *
   * RE-POINTED AGAIN 13.11.2026, and the claim got BIGGER rather than moving:
   * "לראות מה כבר פורסם ומה עומד להתפרסם" — the one finished row became a
   * scrollable window of today's finished rows, oldest first, ending just
   * above the live one. `.reverse()` is part of the pin because without it
   * the list would read backwards through the morning while the queue below
   * it reads forwards, which is the same list disagreeing with itself.
   */
  assert.ok(
    /data\.doneToday\s+\.slice\(0, HISTORY_SHOWN\)/.test(dash),
    'the queue card must still show what has finished, or the one list showing the run in order shows nothing it has done',
  );
  /*
   * AND IT TELLS A CANCELLED ROW FROM A FAILED ONE. This mapped every
   * finished row that was not `published` to 'failed' — a red cross and the
   * word נכשל. One such row was nearly invisible; a window of today's is a
   * wall of red over publications that were stopped on purpose.
   */
  assert.ok(
    dash.includes("r.status === 'published' ? 'done' : r.status === 'skipped' ? 'skipped' : 'failed'"),
    'a skipped publication is drawn as skipped, not as a failure',
  );
  assert.ok(dash.includes("note: r.status === 'skipped' ? r.skip_reason ?? null : null,"), 'and carries the reason the row already holds');
  assert.ok(!dash.includes('done={soon'), 'and the deleted card\'s second mode is gone, not left dangling');
  /*
   * RE-POINTED. The read moved out of listQueue into listTimelineDone(), and
   * that is the whole fix rather than a refactor: QUEUE_SELECT is `*` plus
   * three joins, and `*` on social_queue carries rendered_text — the entire
   * published post, per row — so a day of two hundred publications was two
   * hundred post bodies, every error and screenshot path, and the joined
   * post's media array, re-fetched every thirty seconds to draw a name, a
   * time and a dot. The rule the old assertion protected (its own read, the
   * shared terminal statuses, bounded to today AND to the past) is checked
   * below, where it now lives.
   */
  assert.ok(
    dash.includes("listTimelineDone({ since: startOfZonedDay(now).toISOString(), until: now.toISOString(), limit: DONE_LIMIT })"),
    'today’s finished rows are their own read, bounded to today AND to the past',
  );
  /*
   * LEAN, ASSERTED AS LEANNESS RATHER THAN AS A COLUMN LIST.
   *
   * This pinned the exact five-column prefix, and the rail has since needed
   * two more: `updated_at`, because a cancelled row has no other record of
   * WHEN it was cancelled and was therefore drawn at the minute it had been
   * planned for — one fresh-looking "הסבב נעצר" every thirty seconds for two
   * days, from one press of "סיים ואפס" (see worker/test/done-at.test.ts) —
   * and `skip_reason`, because the rail held the reason and printed a bare
   * "דולג" over it.
   *
   * The rule being protected is that this read is NOT `*` plus three joins:
   * `*` on social_queue carries rendered_text, the entire published post per
   * row, which is what made drawing a name, a time and a dot expensive. A
   * prefix pin cannot tell a column the rail needs from a column nobody
   * needs, so it has to be re-typed every time the rail learns something —
   * and re-typing a pin is indistinguishable from accepting a regression.
   *
   * So: no `*`, no joins but the one target the rail draws, every column named
   * explicitly, and a ceiling on how many there may be. The ceiling is what
   * keeps this a lean read; the exclusions below are what keep the expensive
   * columns out by name.
   */
  const selMatch = client.match(/const TIMELINE_SELECT =\s*\n?\s*'([^']+)'/);
  assert.ok(selMatch, 'TIMELINE_SELECT is still a single named column list');
  const selText = selMatch![1];
  assert.ok(!selText.includes('*'), 'the rail never asks for `*` — that is what carries rendered_text, the whole post body per row');
  const joins = (selText.match(/:[a-z_]+\(/g) ?? []).length;
  assert.equal(joins, 1, 'and exactly one join, the target it draws — three joins is what the old read cost');
  /* ה-join מוסר לפני הספירה: `target:social_targets(id,name,channel,image_url)`
     מכיל פסיקים, ו-split נאיבי ספר את העמודות שלו כעמודות של השורה. */
  const columns = selText.replace(/[a-z_]+:[a-z_]+\([^)]*\)/g, '').split(',').filter((c) => c.trim()).length;
  assert.ok(
    columns <= 8,
    `the rail's read stays lean — ${columns} plain columns; if it genuinely needs more, raise this with the reason, do not delete it`,
  );
  for (const needed of ['id', 'status', 'scheduled_at', 'published_at', 'updated_at', 'skip_reason']) {
    assert.ok(new RegExp(`\\b${needed}\\b`).test(selText), `the rail cannot draw without ${needed}`);
  }
  assert.ok(
    !/const TIMELINE_SELECT[^;]*rendered_text|const TIMELINE_SELECT[^;]*post:social_posts/.test(client),
    'never the post body or its media — that is what made showing the whole day look expensive',
  );
  {
    const fn = client.slice(client.indexOf('export async function listTimelineDone'));
    assert.ok(/\.in\('status', TERMINAL_STATUSES\)/.test(fn.slice(0, 700)), 'the statuses come from status.ts, not an inline list');
    /*
     * THE PAST BOUND SURVIVES — ON THE COLUMN THAT MEANS WHAT IT SAYS.
     *
     * Pinned to `scheduled_at`, and that column was the bug: a row cancelled
     * at 21:00 for 23:47 has `scheduled_at` in the future, so the bound HID it
     * until 23:47 and then showed it as if it had just happened. The bound was
     * never about the slot; it was a workaround for having no column that said
     * when the row finished. `updated_at` is that column (the trigger
     * social_queue_set_updated_at), and a row cannot finish in the future, so
     * the bound is now simply true of it. See worker/test/done-at.test.ts.
     */
    assert.ok(/\.lte\('updated_at', opts\.until\)/.test(fn.slice(0, 700)), 'and the past bound survives the move, on the column that records when the row finished');
    assert.ok(/\.gte\('updated_at', opts\.since\)/.test(fn.slice(0, 700)), 'with its lower bound on the same column — half a move leaves the window straddling two meanings');
    assert.ok(
      !/scheduled_at/.test(fn.slice(0, 700)),
      'and the slot is not asked at all in this read: it is what the rail used to draw instead of the truth',
    );
  }
  /*
   * THE WHOLE DAY, WITH NO TAP. It was six, then twelve behind a "show
   * earlier" button, and the owner was right that a button is not "לפי סדר
   * רץ": a card headed מה קרה היום should simply be the day. The number is a
   * safety bound now — a stopped run can make hundreds of skipped rows in a
   * minute — not a window.
   */
  assert.ok(/const DONE_LIMIT = 500;/.test(dash), 'the day is read whole, with a bound only against a pathological one');
  assert.ok(!/onMoreDone/.test(dash) && !/onMoreDone/.test(timeline), 'and the "show earlier" control is gone rather than left unused');
  /*
   * `until` is not decoration. The read is ordered by scheduled_at descending,
   * and a row can be terminal with its slot still in the future — a duplicate
   * skipped before its turn, a run stopped mid-flight. Unbounded, those future
   * slots sort to the top and take every place: the strip showed four 18:15
   * "דולג" rows above publications waiting at 17:40, and nothing that had
   * actually gone out appeared at all.   *
   * RE-POINTED with the read itself: the statuses moved into listTimelineDone,
   * so `status: TERMINAL_STATUSES` is no longer a string on this page and this
   * anchor silently matched nothing. It anchors on the call now, and the
   * `.lte` that enforces the bound is checked above, in client.ts.
   */
  /* `listTimelineDone({` and not `listTimelineDone(`: the comment above the
     read names the function, and the bare paren matched the prose first. */
  const at = dash.indexOf('listTimelineDone({');
  assert.ok(at > -1, 'the dashboard must still be the thing that asks for the finished rows');
  assert.ok(
    dash.slice(at, at + 200).includes('until: now.toISOString()'),
    'the finished read must be bounded to the past, or a future-slot skip outranks everything that happened',
  );
  assert.ok(
    !/status: \[[^\]]*'published'/.test(dash),
    'no inline status list on the dashboard — TERMINAL_STATUSES is the shared one',
  );
  const strip = readFileSync('src/components/social/Timeline.tsx', 'utf8');
  assert.ok(
    strip.includes('const rest = (total ?? rows.length) - waiting.length;'),
    'the footer still counts the WAITING window only — the finished rows have no remainder to promise',
  );

  /*
   * The footer counts rows that were NEVER READ — past UPCOMING_LIMIT — so it
   * can never be scrolled to. Inside the scrolling box it would be a line the
   * owner has to scroll down to in order to be told that scrolling will not
   * reach what it names.
   */
  const scrollBox = timeline.slice(timeline.indexOf('max-h-[21rem]'));
  assert.ok(scrollBox.includes('{list}'), 'the scroll box wraps the list');
  assert.ok(
    scrollBox.indexOf('</div>') < scrollBox.indexOf('{footer}'),
    'the "ועוד N" footer must sit OUTSIDE the scroll box — it counts rows the scroll can never reach',
  );
  /* On the classNames, not on the file: the comment above the box explains
     why overscroll-contain is absent, and a whole-file search matched that
     explanation and failed on it. */
  assert.ok(
    !/className="[^"]*overscroll-contain/.test(timeline),
    'no overscroll-contain: at the end of the list the gesture should carry on scrolling the page, not stop dead',
  );
  /* Named, and named for what it holds. The label used to be "הפרסומים
     הקרובים", which is only half true: this rail also carries today's finished
     rows, and with an empty queue they are all of it. */
  assert.ok(
    /* The name is wrapped for translation now; match the NAME, not the
       attribute's old spelling — a Russian screen-reader user may not be
       read a Hebrew label. */
    /tabIndex=\{0\}[\s\S]{0,400}aria-label=\{?t?\(?'?"?סדר הפרסומים/.test(timeline),
    'a scrollable region must be focusable and named, or it is unreachable with a keyboard',
  );

  console.log('upcoming-list scroll tests OK');
}

/* ----------------------------------------- the repeat-to-same-group switch */
{
  const rules = readFileSync(new URL('../../src/lib/social/rules.ts', import.meta.url), 'utf8');
  const types = readFileSync(new URL('../../src/lib/social/types.ts', import.meta.url), 'utf8');
  const settings = readFileSync(new URL('../../src/app/social/settings/page.tsx', import.meta.url), 'utf8');
  /* Comments removed, so a pin may forbid a NAME without forbidding the
     page's own explanation of why that name is gone — the trap three pins in
     this change fell into. Same stripper as admin-panel.test.ts. */
  const stripSettings = settings.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const sheet = readFileSync(new URL('../../src/components/social/QuickPublishSheet.tsx', import.meta.url), 'utf8');
  const campaignSrc = readFileSync(new URL('../../src/lib/social/campaign.ts', import.meta.url), 'utf8');

  /*
   * "Never twice to the same group" is the only publishing rule with no time
   * window, and it is now the owner's to switch off. Three things have to stay
   * true together, or the switch is worse than not having one.
   */

  // 1. ON by default, and a settings row written before the key existed keeps
  //    the old behaviour. `!== false` is what makes `undefined` mean "on".
  assert.ok(
    /blockRepeatToSameTarget:\s*true/.test(types),
    'DEFAULT_LIMITS must default blockRepeatToSameTarget to true — the protection is opt-out, never opt-in',
  );
  assert.ok(
    rules.includes('if (limits.blockRepeatToSameTarget !== false) {'),
    'rules.ts must gate the same-post check on `!== false`, so an older settings row without the key still blocks',
  );

  // 2. The rule itself is unchanged inside the gate: same statuses, same
  //    columns. A gate that also loosened the query would be a second change
  //    hiding inside the first.
  const gated = rules.slice(rules.indexOf('if (limits.blockRepeatToSameTarget !== false) {'));
  for (const needle of ["eq('status', 'published')", "eq('post_id', post.id)", "eq('target_id', target.id)"]) {
    assert.ok(gated.includes(needle), `the gated check must still match on ${needle}`);
  }

  /*
   * 3. ——— AND THEN THE SWITCH ITSELF WAS DELETED — 07.11.2026 —————————
   *
   * "תמחק גם את האופציות האלה, סתם מיותר ומבלבל לקוחות." — asked of six
   * settings controls and confirmed for all six, this switch among them.
   *
   * This block used to require the switch on the settings screen, the warning
   * beside it and the info dot that carried the warning. All three are gone
   * with the control. What they were protecting is NOT the control: it is
   * that the rule is on by default, that an older row without the key still
   * blocks, and that nothing ever promises a skip it will not perform. Those
   * are pinned above (1 and 2) and below, and they are untouched.
   *
   * So this asks the opposite of what it used to, in the same shape the
   * safety card's pins take: gone from the screen, still in force underneath.
   */
  /*
   * PINNED ON THE SHAPE THE CONTROL ACTUALLY HAD. The first version of this
   * looked for `value={limits.blockRepeatToSameTarget}` and
   * `on={limits.blockRepeatToSameTarget` — two prop spellings this file has
   * NEVER used, in any revision. It was a tautology: restoring the deleted
   * <Toggle> verbatim left it green, which was tested and confirmed. The real
   * control was `<Toggle checked={limits.blockRepeatToSameTarget !== false}
   * onChange={(v) => setLimits({ ...limits, blockRepeatToSameTarget: v })} />`,
   * so the write is what is pinned: a control that cannot set the field is
   * not a control.
   */
  assert.ok(
    !/setLimits\(\{ \.\.\.limits, blockRepeatToSameTarget/.test(settings),
    'nothing on the settings screen can set blockRepeatToSameTarget any more',
  );
  assert.ok(
    !/checked=\{limits\.blockRepeatToSameTarget/.test(settings),
    'and no toggle reads it to draw itself — the pair is what a switch is',
  );
  /*
   * ─── 18.11.2026 · NARROWED, AND ONLY WHERE IT WAS A PROXY ──────────────
   *
   * This used to read `!/<Toggle/.test(settings)` — "there is no Toggle on
   * the screen at all". That was true when it was written, because the
   * removed control was the only switch the settings screen had, and it is
   * the kind of pin that is easy to keep until the day it is simply wrong:
   * כיסוי ארצי put a switch on this screen that has nothing to do with the
   * publishing limits.
   *
   * What it was really protecting is above and is untouched: nothing can set
   * or read blockRepeatToSameTarget. This keeps the belt-and-braces half in
   * the shape that still means something — NO switch on this screen is wired
   * to `limits` at all, so the deleted control cannot come back under another
   * name, while a switch about something else is allowed to exist.
   */
  for (const at of [...settings.matchAll(/<Toggle\b/g)].map((m) => m.index ?? 0)) {
    const end = settings.indexOf('/>', at);
    const props = settings.slice(at, end > at ? end : at + 400);
    assert.ok(
      !/\blimits\./.test(props),
      `a switch on the settings screen is wired to limits again — ${props.replace(/\s+/g, ' ').slice(0, 90)}`,
    );
  }
  assert.ok(
    !settings.includes('blockRepeatToSameTarget === false'),
    'and nothing on it branches on the off state any more — the warning went with the control it warned about',
  );
  assert.ok(
    !/<InfoDot title="מניעת פרסום חוזר לאותה קבוצה">/.test(settings),
    'nor the info dot that explained it',
  );
  /*
   * AND THE SAVE MUST NOT CARRY IT EITHER WAY. Every one of the eight live
   * accounts has blockRepeatToSameTarget false in its row, so a save from
   * this screen must not reset that to the shipped default and switch a
   * customer's rule back on behind their back.
   *
   * The first version of this pin asked for `{ ...curLimits, ...limits,` and
   * called that the guarantee. It was the opposite: `...limits` is the form
   * state, which now holds a MOUNT-TIME copy of this key — nothing on screen
   * can change it — so spreading it over the fresh re-read writes a stale
   * value back over whatever the row says now. The save was rewritten to name
   * its four fields instead, and the guarantee is that this key is not among
   * them: what the screen never writes, the screen cannot reset.
   */
  /*
   * BOUNDED TO THE SAVE, because a pin on the whole file is how the two
   * versions before this one went wrong: `!/\.\.\.limits,/` matched the input
   * handler `setLimits({ ...limits, [key]: ... })`, which is legitimate and
   * must stay, and `!/blockRepeatToSameTarget:/` matched the page's own
   * explanatory comment. The question is only ever what the SAVE writes.
   */
  const saveBody = (() => {
    const from = settings.indexOf("await saveSetting('limits', {");
    assert.ok(from > 0, 'the save must write the limits row by name, starting from the stored one');
    const to = settings.indexOf('});', from);
    assert.ok(to > from, 'and that object literal must end');
    return settings.slice(from, to);
  })();
  assert.ok(
    !saveBody.includes('...limits'),
    'the limits save no longer spreads the form state, which is where the stale snapshot got in',
  );
  assert.ok(
    saveBody.includes('...curLimits,'),
    'it starts from the row as it is NOW, so a key this screen never mentions survives the write',
  );
  /*
   * minGapMinutes CHANGED SIDES ON 07.11.2026 — it is no longer a box on this
   * screen, so it is no longer written by name, and the list it moved to is
   * the one that was already here for exactly this reason.
   *
   * "יש להסיר לחלוטין מהממשק את השדה הישן: הפרש בין פרסומים. אין להשאיר אותו
   *  במקום אחר ואין ליצור הגדרה כפולה." The box `מרווח מינימלי בין פרסומים
   * (דקות)` was deleted with every other copy of the field, and מצב פרסום חכם
   * writes the gap now, through applyGapFloor().
   *
   * Which makes the ABSENCE the stronger pin, and it is the same guarantee
   * the two keys below it already carry: this screen's copy of the limits is
   * read at MOUNT, so a save ten minutes later writing minGapMinutes back
   * would silently revert a mode the owner picked in between — the stale
   * snapshot defect this whole block exists for, arriving through the one
   * field that paces how fast the account posts to Facebook. What the screen
   * never writes, the screen cannot reset. `minGapSeconds` and `pace` join it
   * because they are the other two halves of the same mechanism.
   */
  for (const key of ['maxPerDay', 'maxPerTargetPerDay', 'dedupeDays']) {
    assert.ok(saveBody.includes(`${key}: limits.${key},`), `${key} is written by name — it is a box on this screen`);
  }
  for (const key of ['blockRepeatToSameTarget', 'repeatFloorHours', 'minGapMinutes', 'minGapSeconds', 'pace']) {
    assert.ok(!saveBody.includes(key), `and ${key} is not written at all, so the save cannot reset it either way`);
  }
  /*
   * AND THE NUMBER IS STILL STATED HERE, which is the half of the deleted box
   * that had nothing to do with editing. This is the screen whose whole job is
   * the truth about these settings; a gap the engine enforces and no screen
   * names is how this product has repeatedly gone wrong (the twenty-fold
   * speed-up, the 11 hard-coded floors). So the box became a read-only line
   * that prints the ENFORCED value through the product's one spelling of it,
   * says where it is changed, and says that saving from here will not touch it.
   */
  assert.ok(
    /accountGapLabel\(accountGapSeconds\(limits, browser, true\)\)/.test(settings),
    'the settings screen still states the gap the engine is actually holding, computed the one way everything computes it',
  );
  /*
   * ─── RE-POINTED 18.11.2026 — THE LEVER CAME HERE ────────────────────────
   *
   *   "יש להעביר את בחירת מהירות הפרסום מלוח הבקרה אל מסך ההגדרות."
   *
   * Two assertions demanded the sentence "שמירה מהמסך הזה לא תיגע בו" and the
   * name "מצב פרסום חכם". Both described a screen that could only REPORT this
   * number. The picker is on this screen now, so the figure sits beside the
   * control that changes it — and the thing the two sentences were protecting
   * is unchanged and is pinned harder: שמור still does not write the gap (the
   * loop above), and the speed is written on the tap instead.
   */
  assert.ok(settings.includes('SmartPaceCard'), 'the control that changes that number is on this screen, beside the figure');
  assert.ok(!settings.includes('מצב פרסום חכם'), 'and the screen no longer sends him to a campaign card for it');
  assert.ok(/async function pickPace/.test(settings), 'it writes on the tap, through its own handler');
  assert.ok(
    settings.includes('שומרים על השעה שנכתבה להם'),
    'and says what a speed change does NOT do: rows already in the queue keep the hour written on them',
  );
  /*
   * AND THE DELETION LEFT ONE THING OPEN, pinned so it cannot be forgotten:
   * with no switch anywhere, DEFAULT_LIMITS decides for every account that
   * has no saved row. It still says true. That is deliberate — flipping it
   * would change what publishes, which the control deletion did not — and it
   * means a brand-new customer gets the rule ON and no way to turn it off.
   * The day that default changes, this pin is the place that says so.
   */
  /*
   * NOT A SECOND COPY OF THE PIN 60 LINES ABOVE. That one already asserts
   * `/blockRepeatToSameTarget:\s*true/` against this same file, and
   * node:assert throws on the first failure — so a duplicate here could never
   * be the assertion that reports the default changing, and the sentence
   * promising it would be was false.
   *
   * What is NOT pinned anywhere else, and is the thing the deletion actually
   * changed, is that DEFAULT_LIMITS is now the ONLY decider: with the switch
   * gone there is no screen in the product that can write this key.
   */
  assert.ok(
    !/blockRepeatToSameTarget/.test(stripSettings),
    'no screen can write blockRepeatToSameTarget any more, so the shipped default decides alone for an account with no saved row',
  );
  assert.ok(
    sheet.includes('ctx.limits.blockRepeatToSameTarget === false'),
    'the quick-publish overlap notice must read the switch — with the rule off, "ידולגו" is a promise it cannot keep',
  );

  /*
   * And the badge this switch makes reachable: a run whose every attempted row
   * was skipped has finished > 0 with nothing published, which resolveState
   * correctly refuses to call 'running'. "טרם התחיל" over a bar reading 18% is
   * the contradiction, so the label carries the truth instead.
   */
  assert.ok(
    /state\.state === 'not_started' && p\.finished > 0/.test(campaignSrc),
    'runBadge must not print "טרם התחיל" for a run that has already handled rows',
  );
  assert.ok(campaignSrc.includes("label: 'התחיל — טרם פורסם'"), 'and the replacement must say what actually happened');

  /*
   * ——— THE STALE-PC WARNING, AFTER THE SWITCH IT BELONGED TO ———————————
   *
   * These three pins required the settings screen to compare the PC's worker
   * version, in an error tone, and to say "הכיבוי עדיין לא תקף לקבוצות".
   * They existed because of ONE control: the switch is enforced in rules.ts,
   * rules.ts runs on the owner's own PC, and a copy that predates the key
   * ignores it and goes on skipping — so a switch that had not reached the
   * machine had to say so rather than appear to have worked.
   *
   * With the switch deleted there is nothing left on that screen whose effect
   * waits on the PC, so the comparison, the state behind it and the
   * listWorkers() read that fed it are all gone with it.
   *
   * WHAT THAT WARNING WAS REALLY FOR IS NOT GONE, and this is now where it is
   * pinned: BrowserStatusCard holds the same comparison and says it in the
   * owner's own terms with both numbers — from the header panel, which
   * settings-tabs.test.ts pins as reachable from every screen in the product
   * via #pc, including this one. A warning on one tab became a warning
   * everywhere.
   */
  const statusCard = readFileSync(new URL('../../src/components/social/BrowserStatusCard.tsx', import.meta.url), 'utf8');
  /* Pinned on the IMPORT and the CALL, not on the word: the page's own comment
     names what was removed on purpose, and a pin that forbade the name would
     forbid the explanation. */
  assert.ok(
    !settings.includes("import { WORKER_VERSION }"),
    'the settings screen no longer even imports the version it used to compare — nothing on it waits for the PC any more',
  );
  assert.ok(
    !/listWorkers\(\)\.catch/.test(settings),
    'and a settings load no longer asks the database a question whose only answer fed the paragraph that went with the switch',
  );
  assert.ok(
    /worker\.version !== WORKER_VERSION/.test(statusCard),
    'BrowserStatusCard still compares the PC version — the product must never stop noticing that the machine is behind',
  );
  assert.ok(
    statusCard.includes('התוכנה במחשב מריצה גרסה ישנה'),
    'and still says so in his own words, with both version numbers, instead of leaving it to be inferred',
  );
  /*
   * READ THE DEFINITION, DO NOT SEARCH THE FILE FOR ITS PARTS.
   *
   * This was `/\{stale && \(/.test(statusCard) && /worker\?\.online/.test(statusCard)`
   * under the message "only while a machine is actually online". The two
   * halves are unrelated whole-file searches: `worker?.online` occurs eight
   * times in that file, including `{!worker?.online && (` — the OPPOSITE
   * condition — so the second half is satisfied no matter how `stale` is
   * defined. A reviewer redefined it without the online requirement and the
   * assertion stayed green, which would print "התוכנה במחשב מריצה
   * גרסה ישנה — היא מורידה את החדשה בעצמה" over a switched-off PC that
   * is downloading nothing, beside the line saying it is disconnected.
   *
   * So the ONE line that defines it is the subject.
   */
  const staleDef = statusCard.slice(statusCard.indexOf('const stale ='), statusCard.indexOf('\n', statusCard.indexOf('const stale =')));
  assert.ok(staleDef.includes('worker?.online'), 'stale itself requires the machine to be online — an offline PC has its own, different sentence');
  assert.ok(staleDef.includes('worker.version !== WORKER_VERSION'), 'and to actually be behind');
  assert.ok(staleDef.includes('worker.version &&'), 'and to have reported a version at all, so an unknown one is not called old');
  assert.ok(/\{stale && \(/.test(statusCard), 'and the notice is what that condition gates');
  const workerVersionSrc = readFileSync(new URL('../../src/lib/social/worker-version.ts', import.meta.url), 'utf8');
  assert.ok(
    !workerVersionSrc.includes("'2.6.0'"),
    'WORKER_VERSION must be bumped past 2.6.0: rules.ts changed, and that change only reaches groups when the PC copy updates',
  );

  console.log('repeat-to-same-group switch tests OK');
}

/* -------------------------------- waiting in line is not failing */
{
  /*
   * A ROW THAT WAITS FOR THE GAP MUST NOT BE CHARGED FOR WAITING.
   *
   * The claim increments `attempts` before the rules are consulted, and
   * `attempts > MAX_DEFERRALS` turns a row into a permanent skip. The 'wait'
   * branch has always handed that attempt back — "nothing was tried, so
   * nothing should be spent" — and the 'defer' branch did not. So with the
   * gap set to one minute and a queue denser than a minute, every row in the
   * tail burned forty attempts inside an hour and was thrown away, under a
   * reason that described nothing that had gone wrong. The queue was
   * destroying its own tail in proportion to how full it was.
   *
   * Pinned in both workers, because groups publish through the copy on the
   * owner's PC and the hosted one runs the same decision.
   */
  const local = readFileSync(new URL('../social-worker.ts', import.meta.url), 'utf8');
  const hosted = readFileSync(new URL('../../src/lib/social/server/worker.ts', import.meta.url), 'utf8');

  const localDefer = local.slice(local.indexOf("decision.action === 'defer'"), local.indexOf("decision.action === 'wait'"));
  assert.ok(
    localDefer.includes('attempts: item.attempts'),
    'the PC worker must hand the attempt back when it defers for the gap — otherwise waiting its turn eventually deletes the row',
  );
  const hostedDefer = hosted.slice(hosted.indexOf("decision.action === 'defer'"), hosted.indexOf("decision.action === 'wait'"));
  assert.ok(
    /attempts: Math\.max\(0, item\.attempts - 1\)/.test(hostedDefer),
    'and so must the hosted worker',
  );

  /*
   * And the cushion on top of the gap must stay small enough that the owner's
   * number means what it says. At thirty seconds a gap of one minute produced
   * a publication every ninety — forty an hour where the setting promised
   * sixty — with nothing on any screen to explain the difference.
   */
  const rulesSrc = readFileSync(new URL('../../src/lib/social/rules.ts', import.meta.url), 'utf8');
  const cushion = /const DEFER_CUSHION_MS = ([0-9_]+);/.exec(rulesSrc);
  assert.ok(cushion, 'the deferral cushion must be a named constant');
  assert.ok(
    Number((cushion as RegExpExecArray)[1].replace(/_/g, '')) <= 10_000,
    'the cushion may not be a meaningful slice of the smallest gap an owner can set',
  );
  assert.ok(
    rulesSrc.includes('gapMs + DEFER_CUSHION_MS'),
    'and it must be what the deferral actually adds',
  );

  console.log('deferral-accounting tests OK');
}

/* ------------------- one publication per gap, not one per gap+publication */
{
  /*
   * THE OWNER ASKED FOR ONE A MINUTE AND GOT ONE EVERY TWO.
   *
   * Four separate things were doing it, and three of them were invisible:
   *
   *  1. The gap was satisfied BEFORE the row was claimed, so the whole
   *     preparation — group page load, typing, upload — was spent on top of a
   *     gap that had already elapsed. The interval was gap + publication,
   *     structurally, and no amount of shaving milliseconds could reach it.
   *  2. Every due row behind a closed gap paid a full claim and rule burst
   *     (~13 round trips) to be told "not yet", and wrote a "נדחה" line for
   *     it. At a gap boundary that is hundreds of round trips and a log the
   *     owner cannot read.
   *  3. Right after each publication the queue is momentarily empty, so the
   *     worker went off and did its idle chores — six of them, holding the
   *     one browser for tens of seconds each, in exactly the window where the
   *     next row was becoming due.
   *  4. A tick that merely DEFERRED counted as work and skipped the loop's
   *     brake, turning each boundary into a burst.
   */
  const worker = readFileSync(new URL('../social-worker.ts', import.meta.url), 'utf8');
  const rules = readFileSync(new URL('../../src/lib/social/rules.ts', import.meta.url), 'utf8');
  const composer = readFileSync(new URL('../facebook/composer.ts', import.meta.url), 'utf8');

  /* 1 — the row is let through early and the CLICK waits, so the gap and the
         preparation overlap instead of following one another. */
  assert.ok(/export const PREP_LEAD_MS = /.test(rules), 'how early a row may start is one named number');
  /*
   * RE-POINTED, NOT RELAXED. This read `if (wait <= PREP_LEAD_MS) return
   * { action: 'publish', notBefore: … }` — the literal line, when the spacing
   * rule was the only gate that could ask a row to wait. A campaign's own
   * publishing interval is a second one now, and whichever of the two
   * returned first threw the other's instant away, so both RAISE a shared
   * `holdUntil` and one return at the end hands over the later of them.
   *
   * The property is the same and is still pinned in three pieces: inside the
   * lead the gap does not defer, it raises; the deferral is the `else`; and
   * the instant reaches the single publish return. campaign-schedule.test.ts
   * holds the other gate to the same three.
   */
  const gapBranch = rules.slice(rules.indexOf('const wait = gapMs - sinceLast;'));
  /*
   * THE INSTANT IS STILL "THE LAST PUBLICATION PLUS THE GAP", spelled off the
   * new read. On 07.11.2026 מצב פרסום חכם gave this block a second job — the
   * rest after a run of ten — and a rest needs the newest `burst` instants,
   * not one row. So `.limit(1).maybeSingle()` became `.limit(burst)` and the
   * rows are parsed once into `stamps`, newest first; `last.published_at`
   * became `stamps[0]`, held in `lastAt`.
   *
   * The pin follows the value and is not loosened: `lastAt` is asserted to BE
   * the newest published instant, and the held instant is asserted to be
   * `lastAt + gapMs` — i.e. measured from the last publication, never from
   * `now`. That distinction is the whole of this assertion. Holding
   * `now + wait` reads identically on a calm queue and collapses the moment
   * two lanes evaluate in the same tick, which is how "one a minute" became
   * "one every minute-and-a-publication" in the first place.
   */
  assert.ok(
    /const lastAt = stamps\[0\];/.test(rules),
    'the gap is measured from the newest published instant, which is the head of the list the rest also reads',
  );
  assert.ok(
    /if \(wait <= PREP_LEAD_MS\) \{[\s\S]{0,400}holdFor\(new Date\(lastAt \+ gapMs\)\);/.test(gapBranch),
    'within that lead the rule lets the row through with the instant attached, instead of deferring it',
  );
  /* The deferral past the lead is measured from the same instant, or the two
     halves of one gate would disagree about when the gap closes. */
  assert.ok(
    /insideWindow\(gate, new Date\(lastAt \+ gapMs \+ DEFER_CUSHION_MS\)\)/.test(gapBranch),
    'and so is the deferral it falls back to',
  );
  assert.ok(
    /\} else \{[\s\S]{0,200}action: 'defer'/.test(gapBranch),
    'and only past the lead does it defer',
  );
  assert.ok(
    /return holdUntil \? \{ action: 'publish', notBefore: \(holdUntil as Date\)\.toISOString\(\) \} : \{ action: 'publish' \};/.test(rules),
    'the one publish return carries whichever gate asked for the latest instant',
  );
  assert.ok(/\{ action: 'publish'; notBefore\?: string \}/.test(rules), 'and the decision type carries it');
  assert.ok(
    composer.indexOf('if (input.notBefore) {') < composer.indexOf("await input.onStep('publishing')"),
    'the composer holds the final click for that instant — after the post is written and the picture is in',
  );
  assert.ok(/notBefore: decision\.notBefore \?\? null/.test(worker), "and the worker passes the rule's own instant, not a second reading of it");

  /* 2 — the gate is asked once per tick, before anything is claimed. */
  assert.ok(/async function spacingGate\(/.test(worker), 'the spacing question is asked once per tick');
  const gateAt = worker.indexOf('const gate = await spacingGate(db');
  const laneAt = worker.indexOf('for (const item of jobs.filter((j) => !held.has(j.id)).slice(0, free))');
  assert.ok(gateAt >= 0 && laneAt >= 0, 'sanity: found both the gate and the lane loop');
  assert.ok(gateAt < laneAt, 'and it is asked BEFORE any row is claimed, or the claim burst is back');
  /* The gate's gap is also what bounds the lane count and paces the commit
     cursor, so one reading of it serves all three — two readings could
     disagree and the lanes would be spaced against a number nothing enforces. */
  assert.ok(
    /gapMs: gate\.gapMs, holdCapMs: PREP_HOLD_CAP_MS/.test(worker) && /admission: state\.admission, gapMs: gate\.gapMs/.test(worker),
    'and one reading of the gap bounds the lanes AND paces them',
  );
  assert.ok(/state\.spacingNoticeAt/.test(worker), 'the waiting line is said once per gap, not once per row per tick');

  /*
   * 3 — the idle chores give way to a publication, and the check they use
   * looks FORWARD.
   *
   * `anyDue` asked "is a row due at this instant" and was replaced, because a
   * post ten seconds away is not due at this instant and a chore started in
   * that moment runs straight over it. The pair pinned above is the
   * replacement: one read of the next scheduled row, and arithmetic in
   * worker/chore-window.ts that is tested on its own.
   */
  assert.ok(/async function roomForChores\(/.test(worker), 'the chores ask how long until the next publication, not whether one is due now');
  assert.ok(/from '\.\/chore-window'/.test(worker), 'and the arithmetic lives where it can be tested without a browser');

  /*
   * 4 — in the PUBLISH path, only a publication counts as work.
   *
   * Read from the defer branch forwards on purpose: the idle chores set the
   * same flag when one of them actually did something (a comment that ran is
   * work, and leaving the loop on its five-second brake after it would mean
   * one comment per five seconds of dead waiting). That line sits earlier in
   * the file, so a bare indexOf finds it and proves nothing about this.
   */
  const deferAt = worker.indexOf("if (decision.action === 'defer')");
  const workedAt = worker.indexOf('state.worked = true;', deferAt);
  assert.ok(deferAt > 0 && workedAt > 0, 'the loop still knows when it worked');
  assert.ok(
    workedAt > deferAt,
    'and a deferral is not work — set before the rules ran, every gap boundary became a burst with no brake',
  );
  assert.ok(/if \(await chore\.run\(state, headless, room\)\) state\.worked = true;/.test(worker), 'an idle chore that did something is work too — and it is handed the window it was granted');

  /* 5 — the upload safety regression, fixed. A blob: preview exists the
         instant the file is chosen; only the progress bar proves an upload. */
  assert.ok(/let sawProgress = false;/.test(composer), 'the upload wait remembers whether it ever saw progress');
  assert.ok(
    /const counted = !busy && previews >= expected && sawProgress;/.test(composer),
    'and only calls the upload certain when it did — a preview alone can be a local blob, and clicking Post on it publishes a broken photo',
  );

  /* 6 — one look means one look. */
  assert.ok(/if \(passes <= 1\) return null;/.test(composer), 'a single-pass search does not scroll and sleep on its way out');

  /* 7 — a rejection that renders late is still caught. */
  assert.ok(
    /if \(!article && \(await fb\.failureText\(page\)\.isVisible/.test(composer),
    'the failure banner is looked for again after the feed search, where there has been time for it to render',
  );

  console.log('publication-cadence tests OK');
}

/* ----------------------------------------- the 28-publication scenario */
console.log('');
console.log('=== 28-publication run, step by step (simulation — no database) ===');
for (const { step, line } of scenario) console.log(`${step.padEnd(26)} ${line}`);
console.log('');
