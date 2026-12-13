import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { statusLine } from '../../src/components/social/PublicationItem';
import {
  accountFloorMs,
  projectOne,
  roundAnchor,
  projectQueue,
  spacingFrom,
  windowedCascade,
  windowedStagger,
  type AccountSpacing,
  type CampaignGate,
  type ProjectableRow,
} from '../../src/lib/social/projection';
import { scheduleReadout } from '../../src/lib/social/schedule-readout';
import { DEFAULT_CAMPAIGN_SCHEDULE, DAY_OPENS, readSchedule, type CampaignSchedule } from '../../src/lib/social/campaign-schedule';
import type { CampaignState } from '../../src/lib/social/campaign';

/**
 * WHEN EACH WAITING ROW WILL ACTUALLY GO OUT — the one answer, proved once.
 *
 * "למה יש כל פעם את האיחור הזה" · "מקור אמת אחד לזמני הפרסום — הכרטיס והרשימה
 *  חייבים להסכים" · "אני רוצה שהפרסום בפועל יקרה בזמן הנכון."
 *
 * THE FAULT. A queue row carries one instant, `scheduled_at`, and four gates
 * stand between it and a publication: the account-wide floor, the campaign's
 * own gap, its chosen days and its daily window. The campaign card composed
 * all four (scheduleReadout). The dashboard's "הפרסומים הקרובים" list rendered
 * the raw column. So with 217 rows re-spaced at 06:25 under a window that opens
 * at 08:00, the card said 08:00 and the list said "באיחור · לפני שעתיים" about
 * every single row — and neither number came from bad data. There were two
 * answers because there were two places working them out.
 *
 * AND THE STAMPS THEMSELVES WERE WRONG. respaceQueue() laid rows out as
 * `start + i × gap` and planQueue() as `slot + i × gap`, neither of which had
 * ever heard of the window. Nothing was lost — rules.ts defers — but the
 * column said something the machine would not do, and every screen in the
 * product reads the column.
 *
 * WHAT THIS FILE HOLDS. That the composition is one function; that the card and
 * the list call it and therefore agree to the millisecond; that a cascade is
 * what makes a deep queue honest rather than two hundred rows all "now"; that a
 * campaign's gates govern ITS rows and no one else's; and that the writers'
 * roll is deterministic, strictly increasing, and the identity for an owner who
 * has never opened the panel.
 *
 * NO BROWSER AND NO DATABASE, on purpose: it is pure arithmetic over dates, so
 * every scenario is a millisecond here. swiper.test.ts and dashboard-hero.test.ts
 * then check that the cards DRAW what this file proves they are told.
 *
 *   npx tsx worker/test/projection.test.ts
 */

let checks = 0;
const eq = (a: unknown, b: unknown, msg: string) => {
  checks += 1;
  assert.deepEqual(a, b, msg);
};
const is = (c: unknown, msg: string) => {
  checks += 1;
  assert.ok(c, msg);
};

/* Israel ran on +03:00 from 02:00 on 27.03.2026 until 02:00 on 25.10.2026. The
   offset is written out rather than computed, so a helper cannot agree with a
   bug in the module it is testing. */
const at = (s: string): Date => new Date(`${s}${s >= '2026-03-27T02:00' && s < '2026-10-25T02:00' ? '+03:00' : '+02:00'}`);
const iso = (s: string): string => at(s).toISOString();

/** HIS OWN SETTING, off the screenshot: Sunday–Thursday, 08:00–22:00. */
const ref: CampaignSchedule = { enabled: true, days: [0, 1, 2, 3, 4], start: '08:00', gapSeconds: 60 };
const off: CampaignSchedule = { ...ref, enabled: false };
const noDays: CampaignSchedule = { ...ref, days: [] };

const NO_FLOOR: AccountSpacing = { minGapMinutes: 0, groupMinGapMinutes: 0, lastPublishedAt: null };

const row = (id: string, scheduledAt: string, extra: Partial<ProjectableRow> = {}): ProjectableRow => ({
  id,
  scheduled_at: scheduledAt,
  status: 'scheduled',
  campaign_id: 'c1',
  target: { channel: 'facebook_group' },
  ...extra,
});

/* ───────────── 1. HIS SCREEN. The 217 rows that were not late. ─────────── */
{
  /*
   * Tuesday 06.10.2026. He re-spaced the queue to one minute at 06:24, so
   * respaceQueue() stamped 217 rows at 06:25, 06:26, 06:27 … under a campaign
   * that publishes 08:00–22:00. At 07:00 the dashboard called every one of them
   * "באיחור" and the card above it said 08:00.
   */
  const now = at('2026-10-06T07:00');
  const rows = Array.from({ length: 217 }, (_, i) => row(`r${i}`, new Date(at('2026-10-06T06:25').getTime() + i * 60_000).toISOString()));
  const projected = projectQueue(rows, { now, gates: { c1: { schedule: ref, lastPublishedAt: null } }, spacing: NO_FLOOR });

  eq(projected.size, 217, 'every waiting row is answered for');
  eq(projected.get('r0'), iso('2026-10-06T08:00'), 'the first row goes out when the window opens, not at the minute it was stamped');
  eq(projected.get('r1'), iso('2026-10-06T08:01'), 'and the second a campaign gap later');
  eq(projected.get('r216'), iso('2026-10-06T11:36'), 'and the last one 216 minutes after the first');

  /*
   * THE WHOLE POINT, STATED AS ONE ASSERTION: not one of the 217 is reported in
   * the past. "באיחור" over a queue that is simply being worked through is the
   * false alarm he reported, and it cannot be drawn from these numbers.
   */
  const instants = [...projected.values()];
  is(instants.every((v) => v !== null && new Date(v).getTime() >= now.getTime()), 'no row is projected into the past');
  /* Nor outside the window on the wrong side. */
  is(instants.every((v) => v !== null && new Date(v).getTime() <= at('2026-10-06T22:00').getTime()), 'and none past the hour the campaign stops');
  /* STRICTLY INCREASING. A list whose rows do not run forwards in time is the
     strip telling the afternoon out of order. */
  is(
    instants.every((v, i) => i === 0 || new Date(v as string).getTime() > new Date(instants[i - 1] as string).getTime()),
    'the queue runs forwards, one gap at a time',
  );
}

/* ───────── 2. THE CARD AND THE LIST, ON THE SAME ROW, TO THE ms ───────── */
{
  /*
   * The requirement in his own words: "הכרטיס והרשימה חייבים להסכים". They are
   * two readers now, so this compares them on the same row, the same schedule,
   * the same account floor and the same minute — and it compares the VALUES,
   * not the two implementations, because there is only one implementation left.
   */
  const now = at('2026-10-06T07:00');
  const spacing: AccountSpacing = { minGapMinutes: 45, groupMinGapMinutes: 20, lastPublishedAt: iso('2026-10-06T06:50') };
  const head = row('head', iso('2026-10-06T06:25'));
  const list = projectQueue([head], { now, gates: { c1: { schedule: ref, lastPublishedAt: iso('2026-10-05T21:00') } }, spacing });

  const state = {
    state: 'running',
    nextAt: head.scheduled_at,
    nextChannel: 'facebook_group',
    truncated: false,
    progress: { total: 10, published: 1, failed: 0, skipped: 0, scheduled: 9, running: 0, manual: 0, finished: 1 },
    done: [{ published_at: iso('2026-10-05T21:00') }],
  } as unknown as Pick<CampaignState, 'state' | 'nextAt' | 'done' | 'progress'> & { truncated?: boolean; nextChannel?: string | null };
  const card = scheduleReadout(ref, state, now, undefined, spacing);

  is(card.kind === 'due', 'the card names an instant for a queued row');
  eq(card.kind === 'due' ? card.at : null, list.get('head'), 'the card and the list name the SAME instant');
  /* And it is the one the engine will use: the account floor (45+20 = 65 min
     after 06:50 is 07:55) rolled into the window, which opens at 08:00. */
  eq(list.get('head'), iso('2026-10-06T08:00'), 'and that instant is the engine’s own: account floor, then window');
}

/* ───────── 3. ATTRIBUTION — a campaign's gates govern ITS rows ───────── */
{
  /*
   * "כל שורה חייבת להיות משויכת לקמפיין הנכון."
   *
   * Two campaigns, two different windows, their rows interleaved in the queue
   * exactly as the dashboard reads them. A single shared clock — which a flat
   * sequence is — would push one campaign's rows out by the other's interval.
   */
  const now = at('2026-10-06T07:00');
  const morning: CampaignSchedule = { enabled: true, days: [0, 1, 2, 3, 4], start: '08:00', gapSeconds: 60 };
  const evening: CampaignSchedule = { enabled: true, days: [0, 1, 2, 3, 4], start: '18:00', gapSeconds: 600 };
  const rows = [
    row('a1', iso('2026-10-06T07:10'), { campaign_id: 'A' }),
    row('b1', iso('2026-10-06T07:11'), { campaign_id: 'B' }),
    row('a2', iso('2026-10-06T07:12'), { campaign_id: 'A' }),
    row('b2', iso('2026-10-06T07:13'), { campaign_id: 'B' }),
  ];
  const projected = projectQueue(rows, {
    now,
    gates: { A: { schedule: morning, lastPublishedAt: null }, B: { schedule: evening, lastPublishedAt: null } },
    spacing: NO_FLOOR,
  });

  eq(projected.get('a1'), iso('2026-10-06T08:00'), "A's first row opens at A's window");
  eq(projected.get('b1'), iso('2026-10-06T18:00'), "B's first row opens at B's window, not at A's");
  eq(projected.get('a2'), iso('2026-10-06T08:01'), "A's second row waits out A's own one-minute gap");
  eq(projected.get('b2'), iso('2026-10-06T18:10'), "and B's second waits out B's ten-minute gap, not A's minute");
}

/* ───────── 4. THE ACCOUNT FLOOR, which is not a campaign's ───────── */
{
  const now = at('2026-10-06T10:00');
  const spacing: AccountSpacing = { minGapMinutes: 45, groupMinGapMinutes: 20, lastPublishedAt: iso('2026-10-06T09:30') };
  /* 45 + 20 = 65 minutes after 09:30 is 10:35, which is later than both the
     stored instant and now, and inside the window. */
  eq(
    projectOne({ scheduledAt: iso('2026-10-06T10:05'), channel: 'facebook_group', gate: { schedule: ref }, spacing, now })?.toISOString(),
    iso('2026-10-06T10:35'),
    'a group publication waits out the account floor plus the group surcharge',
  );
  /* A PAGE DOES NOT PAY THE GROUP SURCHARGE — rules.ts applies it per channel,
     so 45 minutes after 09:30 is 10:15. */
  eq(
    projectOne({ scheduledAt: iso('2026-10-06T10:05'), channel: 'facebook_page', gate: { schedule: ref }, spacing, now })?.toISOString(),
    iso('2026-10-06T10:15'),
    'a page waits out the plain floor, without the group surcharge',
  );
  /* THE SECONDS OUT-VOTE THE MINUTES WHEN THEY ARE THERE, which is the whole
     of the sub-minute spacing feature: 30 seconds, not a rounded-up minute. */
  const fast: AccountSpacing = { minGapMinutes: 1, groupMinGapMinutes: 1, minGapSeconds: 30, groupMinGapSeconds: 0, lastPublishedAt: iso('2026-10-06T10:00') };
  eq(accountFloorMs(fast, 'facebook_group'), at('2026-10-06T10:00:30').getTime(), 'thirty seconds means thirty seconds, not a minute');
  /* An account that has never published has no floor at all. */
  eq(accountFloorMs({ ...fast, lastPublishedAt: null }, 'facebook_group'), 0, 'an account that never published imposes no floor');

  /*
   * ─── IT RETURNS AN INSTANT. IT IS NOT A DURATION. ────────────────────
   *
   * The queue tuner read it as one and wrote `since + accountFloorMs(...)`,
   * which adds the account's last publication to a number that already
   * contains it: two epochs, and every figure in that sheet — the "before"
   * column, the per-group chips, "האחרון בתור" — read 14.08.2083. It shipped,
   * on the one control whose job is to re-time the queue.
   *
   * The unit is the fault, so the unit is what is pinned: the answer is the
   * last publication plus the gap, and anything that has added an epoch to it
   * lands centuries out. Both halves are asserted, because "equals last + gap"
   * alone is satisfied by a caller that then doubles it.
   */
  const floorNow = accountFloorMs(fast, 'facebook_group');
  eq(floorNow, at('2026-10-06T10:00').getTime() + 30_000, 'the floor is not "the last publication plus the gap"');
  is(
    floorNow < at('2036-01-01T00:00').getTime(),
    `accountFloorMs returned ${new Date(floorNow).toISOString()} — a caller treating it as a duration lands here`,
  );
  /* And the one caller outside projection.ts hands it straight to Math.max,
     with nothing added. A source guard, because the arithmetic lives inside a
     component this suite does not mount. */
  const tuner = readFileSync(new URL('../../src/components/social/QueueTunerSheet.tsx', import.meta.url), 'utf8');
  is(
    !/[+]\s*accountFloorMs\(|accountFloorMs\([^)]*\)\s*[+]/.test(tuner),
    'something is being added to accountFloorMs() again — it is already an instant',
  );
}

/* ───────── 4b. AND WHAT THE LIST DOES WITH "HELD" ───────── */
/*
 * projectQueue() answers `null` for exactly one state — the schedule is on
 * and no day is lit — and its header forbids printing the stored instant over
 * it. Three screens pass that answer to statusLine(), which read it with
 * `projectedAt ?? row.scheduled_at`: `??` takes null and undefined as one
 * thing, so the raw stamp came back with a live countdown attached, on a row
 * rules.ts defers a day at a time for ever.
 *
 * The distinction is the test: null is "held", undefined is "no forecast was
 * supplied, the stamp stands".
 */
{
  const base = {
    id: 'q1',
    post_id: 'p1',
    target_id: 't1',
    status: 'scheduled',
    scheduled_at: iso('2026-10-06T08:01'),
    step: 'pending',
    attempts: 0,
    published_at: null,
    skip_reason: null,
  } as never;

  const heldLine = statusLine(base, null);
  is(heldLine.text.includes('מוחזק'), `a held row reads "${heldLine.text}" instead of saying it is held`);
  is(!/\d{1,2}:\d{2}/.test(heldLine.text), `a held row printed a clock: "${heldLine.text}"`);
  is(!heldLine.text.includes('בעוד'), 'a held row printed a countdown to a minute that will not arrive');

  /* undefined is the caller that has no account settings — the stamp stands,
     exactly as it did before projection.ts existed. */
  const plain = statusLine(base, undefined);
  is(/\d{1,2}:\d{2}/.test(plain.text), `a row with no forecast lost its time: "${plain.text}"`);

  /* And a real forecast is printed in place of the stamp. */
  const moved = statusLine(base, iso('2026-10-06T11:30'));
  is(moved.text.includes('11:30'), `a projected row printed "${moved.text}" rather than its projected time`);

  /* A row that has already published is about its own past and is untouched
     by any of this. */
  const done = statusLine({ ...(base as object), status: 'published', published_at: iso('2026-10-06T09:00') } as never, null);
  is(done.text.includes('פורסם'), `a published row reads "${done.text}"`);
}

/* ───────── 5. HELD, WITH NO INSTANT — and it pushes nothing ───────── */
{
  const now = at('2026-10-06T10:00');
  const rows = [row('held', iso('2026-10-06T10:05')), row('after', iso('2026-10-06T10:06'), { campaign_id: 'c2' })];
  const projected = projectQueue(rows, {
    now,
    gates: { c1: { schedule: noDays }, c2: { schedule: ref } },
    spacing: NO_FLOOR,
  });
  eq(projected.get('held'), null, 'a schedule with no day names no instant, as rules.ts holds the row for ever');
  /*
   * AND THE ROW BEHIND IT IS NOT PUSHED BY IT. Nothing publishes at an instant
   * that does not exist, so a held row may not consume the account's clock —
   * otherwise one campaign with no day chosen would silently delay every other
   * campaign's queue.
   */
  eq(projected.get('after'), iso('2026-10-06T10:06'), 'a held row does not advance the clock for the row behind it');
}

/* ───────── 6. OFF, ABSENT, AND WAITING ON A PERSON ───────── */
{
  const now = at('2026-10-06T10:00');
  /* Switched off: the stored instant is the truth, because off means the window
     is not enforced at all. */
  eq(
    projectOne({ scheduledAt: iso('2026-10-06T23:40'), gate: { schedule: off }, now })?.toISOString(),
    iso('2026-10-06T23:40'),
    'with the schedule off the stored instant stands',
  );
  /* No gate at all reads the same way. */
  eq(projectOne({ scheduledAt: iso('2026-10-06T23:40'), now })?.toISOString(), iso('2026-10-06T23:40'), 'and so does no schedule at all');
  /* NEVER THE PAST, whatever the gate: "name an instant only when something
     will happen at it", and nothing happens at a minute that has gone. */
  eq(projectOne({ scheduledAt: iso('2026-10-06T06:00'), gate: { schedule: off }, now })?.toISOString(), now.toISOString(), 'a stamp that has gone is reported from now');

  /*
   * A ROW WAITING FOR A PERSON IS NOT FORECAST AT ALL — absent from the map,
   * which is how the list tells "no forecast" from "held". A minute printed
   * over a publication that moves only when he moves it would be an invented
   * promise, which is the fault this module exists to remove.
   */
  const projected = projectQueue(
    [row('manual', iso('2026-10-06T10:05'), { status: 'manual_pending' }), row('wait', iso('2026-10-06T10:06'), { status: 'awaiting_confirmation' }), row('auto', iso('2026-10-06T10:07'))],
    { now, gates: { c1: { schedule: ref } }, spacing: NO_FLOOR },
  );
  is(!projected.has('manual'), 'a row waiting for a person carries no forecast');
  is(!projected.has('wait'), 'and neither does one waiting for a confirmation');
  is(projected.has('auto'), 'while the row the engine will take on its own does');
  /* AND A ROW WAITING ON A PERSON DOES NOT MOVE THE CLOCK EITHER: it may never
     publish, so assuming it will would delay every row behind it. */
  eq(projected.get('auto'), iso('2026-10-06T10:07'), 'a row waiting for a person does not push the automatic row behind it');

  /*
   * A ROW THAT IS PUBLISHING RIGHT NOW IS THE OPPOSITE CASE: no forecast —
   * "מפרסם עכשיו" is what the list says over it — but it IS about to become the
   * account's most recent publication, so the row behind it waits out the
   * account floor from it. Leaving it out of the cascade projected the next row
   * 65 minutes early with the shipped defaults.
   */
  const spacing: AccountSpacing = { minGapMinutes: 45, groupMinGapMinutes: 20, lastPublishedAt: iso('2026-10-06T08:00') };
  const live = projectQueue(
    [row('live', iso('2026-10-06T09:59'), { status: 'publishing' }), row('next', iso('2026-10-06T10:01'))],
    { now, gates: { c1: { schedule: ref } }, spacing },
  );
  is(!live.has('live'), 'the row the worker is holding carries no forecast');
  eq(live.get('next'), iso('2026-10-06T11:05'), 'and the row behind it waits out the account floor from THAT publication, not from the last finished one');
}

/* ───────── 7. ACROSS THE WINDOW'S EDGE, AND ONTO THE NEXT DAY ───────── */
{
  const now = at('2026-10-06T23:50');
  /*
   * THE EDGE IS MIDNIGHT NOW, not an hour the owner set: the closing time was
   * removed from the product ("יש להסיר לחלוטין את אפשרות שעת הסיום"), so a
   * chosen day runs to its own end. Four rows a minute apart across it: three
   * fit, the fourth rolls to Wednesday's opening hour.
   */
  const rows = [row('x1', iso('2026-10-06T23:58')), row('x2', iso('2026-10-06T23:59')), row('x3', iso('2026-10-07T00:00')), row('x4', iso('2026-10-07T00:01'))];
  const projected = projectQueue(rows, { now, gates: { c1: { schedule: ref } }, spacing: NO_FLOOR });
  eq(projected.get('x1'), iso('2026-10-06T23:58'), 'a row inside the day keeps its minute');
  eq(projected.get('x2'), iso('2026-10-06T23:59'), 'and so does the last minute of it');
  eq(projected.get('x3'), iso('2026-10-07T08:00'), 'MIDNIGHT BELONGS TO THE NEXT DAY, and waits for its opening hour');
  /* One minute LATER than x3, not the same minute: the projection is strictly
     increasing by the campaign's gap, or a roll would pile every held row onto
     the opening minute — which the unique index would then reject all but one
     of. */
  eq(projected.get('x4'), iso('2026-10-07T08:01'), 'and so does the minute after it, one gap behind the row in front rather than going out at 00:01');

  /* And the evening that used to roll now does not — this is the behaviour
     the owner bought by removing the closing hour. */
  const evening = projectQueue([row('e1', iso('2026-10-06T22:01'))], { now: at('2026-10-06T21:50'), gates: { c1: { schedule: ref } }, spacing: NO_FLOOR });
  eq(evening.get('e1'), iso('2026-10-06T22:01'), 'a minute past ten at night keeps its own minute');

  /* THURSDAY NIGHT ROLLS TO SUNDAY, because Friday and Saturday are not his
     days. A queue that pretends otherwise is a weekend of "באיחור". */
  const thu = at('2026-10-08T23:59');
  const weekend = projectQueue([row('w1', iso('2026-10-09T01:00'))], { now: thu, gates: { c1: { schedule: ref } }, spacing: NO_FLOOR });
  eq(weekend.get('w1'), iso('2026-10-11T08:00'), 'past Thursday the next instant is Sunday morning');
}

/* ───────── 8. THE WRITERS' ROLL: deterministic, increasing, identity ───── */
{
  /*
   * planQueue() and respaceQueue() stamp the column, and a stamp has three
   * obligations the read side does not have.
   */

  /* (a) NO CLOCK IN IT. Re-planning has to reproduce the same instants or the
         unique (schedule, target, scheduled_at) index stops protecting the
         queue and the round is written twice. */
  const a = windowedStagger(at('2026-10-06T19:00'), 40, 60, ref).map((d) => d.toISOString());
  const b = windowedStagger(at('2026-10-06T19:00'), 40, 60, ref).map((d) => d.toISOString());
  eq(a, b, 'the same occasion stamps the same instants every time it is planned');

  /* (b) STRICTLY INCREASING, which is what stops a rolled block collapsing
         onto the window's opening minute. 100 rows stamped 08:00 would be 99
         unique-index rejections and a round silently a hundredth of its size. */
  const rolled = windowedStagger(at('2026-10-06T06:00'), 100, 60, ref);
  eq(rolled[0].toISOString(), iso('2026-10-06T08:00'), 'a block stamped before the window opens starts when it opens');
  eq(rolled[1].toISOString(), iso('2026-10-06T08:01'), 'and the next is a gap later, not the same minute');
  eq(new Set(rolled.map((d) => d.toISOString())).size, 100, 'every one of the hundred lands on its own instant');
  is(rolled.every((d, i) => i === 0 || d.getTime() > rolled[i - 1].getTime()), 'and they run forwards');
  is(
    rolled.every((d) => {
      const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', hour12: false }).format(d));
      return h >= 8 && h <= 22;
    }),
    'not one of the hundred is stamped outside the hours the campaign publishes in',
  );

  /* (c) THE IDENTITY FOR A CAMPAIGN THAT HAS NEVER USED THE PANEL. Every
         existing owner is in this case, and their queues must not move. */
  const flat = windowedStagger(at('2026-10-06T02:00'), 5, 65 * 60, off).map((d) => d.toISOString());
  eq(
    flat,
    [0, 1, 2, 3, 4].map((i) => new Date(at('2026-10-06T02:00').getTime() + i * 65 * 60_000).toISOString()),
    'with the schedule off the planner stamps exactly the flat sequence it always did',
  );
  eq(windowedStagger(at('2026-10-06T02:00'), 5, 65 * 60, null).map((d) => d.toISOString()), flat, 'and a campaign with no schedule row reads the same');

  /* (d) A SCHEDULE WITH NO DAY STILL HAS TO BE WRITTEN SOMEWHERE. Inventing a
         date out of an impossible schedule would be worse than leaving the row
         where the arithmetic put it; the engine holds it and says which setting
         is doing so. */
  eq(
    windowedStagger(at('2026-10-06T02:00'), 2, 60, noDays).map((d) => d.toISOString()),
    [iso('2026-10-06T02:00'), iso('2026-10-06T02:01')],
    'a schedule with no day leaves the arithmetic instants alone',
  );

  /* (e) THE CASCADE IS WHAT respaceQueue() USES, over the bases it computes. */
  const bases = [0, 1, 2].map((i) => new Date(at('2026-10-06T06:25').getTime() + i * 60_000));
  eq(
    windowedCascade(bases, 60, ref).map((d) => d.toISOString()),
    [iso('2026-10-06T08:00'), iso('2026-10-06T08:01'), iso('2026-10-06T08:02')],
    'a respace at 06:25 lands the queue at the window, one gap apart',
  );
}

/* ───────── 9. THE TWO DAYS A YEAR THE CLOCK MOVES ───────── */
{
  /*
   * Calendar dates resolved in the zone, never a 24-hour addition: on
   * 25.10.2026 Israel went back to +02:00, so "tomorrow 08:00" is 25 hours
   * after today's, and a window edge computed by arithmetic lands an hour out.
   */
  const now = at('2026-10-24T23:00');
  const projected = projectQueue([row('d1', iso('2026-10-24T23:30'))], { now, gates: { c1: { schedule: ref } }, spacing: NO_FLOOR });
  /* Saturday night → Sunday 08:00 local, which that day is 06:00Z. */
  eq(projected.get('d1'), iso('2026-10-25T08:00'), 'the window opens at 08:00 local on the morning the clock goes back');
  is(projected.get('d1') === '2026-10-25T06:00:00.000Z', 'and 08:00 local that day is 06:00Z, which is the hour the clock moved');
}

/* ───────── 10. spacingFrom(), as the dashboard hands it over ───────── */
{
  const spacing = spacingFrom(
    { minGapMinutes: 45, minGapSeconds: 30 },
    { groupMinGapMinutes: 20, groupMinGapSeconds: 0 },
    iso('2026-10-06T10:00'),
  );
  eq(spacing.minGapSeconds, 30, 'the seconds travel with the minutes');
  eq(spacing.groupMinGapSeconds, 0, 'and so does a surcharge of zero, which is not the same as absent');
  eq(spacing.lastPublishedAt, iso('2026-10-06T10:00'), 'and the account’s own last publication');
  /* A missing browser row must not invent a surcharge. */
  eq(spacingFrom({ minGapMinutes: 45 }, null, null).groupMinGapMinutes, 0, 'no browser settings means no group surcharge, not a default one');
}

/* ───────── 11. THE SOURCE: no second answer anywhere ───────── */
{
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  /*
   * FAULT 1 — the dashboard's run strip featured campaigns by ROW COUNT, so a
   * campaign that had not been launched yet was not on the screen at all and
   * a single survivor left nothing to swipe.
   */
  const dash = strip(readFileSync('src/app/social/page.tsx', 'utf8'));
  is(!/progress\.total\)\)/.test(dash.split('const FEATURED_LIMIT')[1].slice(0, 900)), 'the run strip no longer filters campaigns by how many queue rows they have');
  is(/filter\(\(x\): x is \{ campaign: Campaign; state: CampaignState \} => Boolean\(x\.state\)\)/.test(dash), 'it features every live campaign it has a state for');
  /*
   * RE-POINTED 09.11.2026, AND AGAIN 12.11.2026.
   *
   * The rule is "one clock, never two answers". In November it was asserted
   * as its NEGATIVE — the dashboard projects nothing at all — on the
   * reasoning that the card needing a projection had been deleted and the
   * queue card could simply draw each row's stored stamp.
   *
   * THAT WAS ALREADY TWO ANSWERS, quietly. The stamp is when a row was
   * PLANNED for; the engine publishes it when its gates let it. The two
   * agree on an idle queue and part company the moment anything holds —
   * which on 12.11 was the hundred-publication pause, and the owner was
   * shown five rows reading 14:29, 14:30, 14:31 at 17:15.
   *
   * So the rule is asserted as what it actually means: ONE projection on
   * this screen, from the one module, and no second instant computed beside
   * it. The negative that remains is the one that matters — nothing here
   * does its own date arithmetic on a row.
   */
  is((dash.match(/projectQueue\(/g) ?? []).length === 1, 'the dashboard builds exactly one projection, from the one module');
  is(/at: forecastText\(queueForecast\.get\(r\.id\) \?\? r\.scheduled_at\)/.test(dash), 'and the queue card draws the instant the engine will use, not the stamp it was planned for');
  is(!/scheduled_at\)\.getTime\(\) \+|new Date\(r\.scheduled_at\)\.setMinutes/.test(dash), 'and no surface on it re-derives an instant of its own');

  /*
   * FAULT 2 — the countdown in the list read `row.scheduled_at`. It must read
   * the forecast the card reads, and there must be exactly one module that
   * works that forecast out.
   */
  const timeline = strip(readFileSync('src/components/social/Timeline.tsx', 'utf8'));
  is(!/<Countdown at=\{row\.scheduled_at\}/.test(timeline), 'the countdown no longer reads the raw column');
  is(/<Countdown at=\{at\}/.test(timeline), 'it reads the instant decided for the stop');

  /* scheduleReadout must not keep a second copy of the composition. */
  const readout = strip(readFileSync('src/lib/social/schedule-readout.ts', 'utf8'));
  is(/projectOne\(\{/.test(readout), 'the card asks projectOne for its instant');
  is(!/nextPublishAt\(/.test(readout), 'and no longer composes the gates itself');

  /* And the two writers must go through the roll. */
  const plan = strip(readFileSync('src/lib/social/plan.ts', 'utf8'));
  is(/windowedStagger\(/.test(plan), 'the planner stamps inside the campaign window');
  is(!/staggerAt\(/.test(plan), 'and no longer stamps the bare arithmetic instant');
  const client = strip(readFileSync('src/lib/social/client.ts', 'utf8'));
  is(/windowedCascade\(/.test(client), 'and so does a respace');
}

/* ───────── 12. readSchedule round-trip, as the writers read it ───────── */
{
  /* A campaign row the planner reads: the columns may be absent entirely on a
     database that has not run social-latest.sql, and that must read as "no
     window" rather than as a default one that stops the queue. */
  eq(readSchedule({}).enabled, false, 'a campaign row with no schedule columns is not gated');
  eq(readSchedule(null).enabled, false, 'and neither is no row at all');
  eq(readSchedule({ schedule_enabled: true, schedule_days: [6], schedule_start: '19:00', schedule_gap_seconds: 30 }).days, [6], 'Saturday alone is a legal week');
  /* HIS SATURDAY. "הפעלתי שיעבוד גם ביום שבת היום ב-7 בערב" — a row stamped
     Saturday 19:00 under a Saturday-only window is left exactly where it is. */
  const sat: CampaignSchedule = { enabled: true, days: [6], start: '19:00', gapSeconds: 30 };
  eq(
    projectOne({ scheduledAt: iso('2026-10-10T19:00'), gate: { schedule: sat }, now: at('2026-10-10T18:00') })?.toISOString(),
    iso('2026-10-10T19:00'),
    'a Saturday evening row on a Saturday schedule goes out on Saturday evening',
  );
}

/* ───────── 13. EVERY SURFACE THAT NAMES A TIME ASKS THE ONE MODULE ────── */
{
  /*
   * "כל המסכים חייבים לקבל את זמן הפרסום הבא מאותו מקור נתונים מוסמך. אין
   *  לבצע חישובים עצמאיים וסותרים בכל קומפוננטה."
   *
   * The projection was wired into the dashboard's timeline and the campaign
   * card first, and the owner still reported 06:25 — because the surface he
   * actually opens is the campaign screen's DEFAULT tab, which renders every
   * row through PublicationItem and printed the stored column. These pins are
   * per surface, because "one source of truth" is a claim about all of them.
   */
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const read = (f: string) => strip(readFileSync(f, 'utf8'));

  const item = read('src/components/social/PublicationItem.tsx');
  is(/projectedAt\?: string \| null;/.test(item), 'the row renderer takes the projected instant');
  /* SPELLED OUT, NOT `??`. The two pins below used to match the nullish
     form, which is how they kept passing over the bug in section 4b: `??`
     folds projectQueue()'s deliberate `null` ("held, print no instant") into
     `undefined` ("no forecast supplied"). The behaviour is asserted up there;
     these stay as the structural pin that the projected value is what the
     line is built from at all. */
  is(/projectedAt === undefined \|\| projectedAt === null \? row\.scheduled_at : projectedAt/.test(item), 'and its status line is built from it');
  /*
   * הוצבע מחדש: השורה הזאת מחשבת עכשיו `terminalAt ?? (projectedAt === …)`,
   * כש-terminalAt הוא `published_at ?? updated_at`. הכוונה כאן לא השתנתה —
   * שהתחזית היא מה שבונה את השעון של שורה שעוד ממתינה — אבל שורה שהסתיימה
   * חייבת להופיע ברגע שהסתיימה ולא בשעה שתוכננה לה: בלי updated_at, ביטול
   * מלפני שעות נקרא כאילו קרה בדקה הזאת. ראו worker/test/done-at.test.ts.
   */
  is(/const at = terminalAt \?\? \(projectedAt === undefined/.test(item), 'and so is the collapsed row\u2019s own clock, for a row that is still WAITING');
  is(/const terminalAt = row\.published_at \?\? row\.updated_at \?\? null;/.test(item), 'while a row that has FINISHED is placed at the moment it finished, ahead of any forecast');
  is(/const held = projectedAt === null/.test(item), 'and a held row is told apart from a row with no forecast');
  is(!/formatTimeHe\(row\.scheduled_at\)/.test(item), 'the raw column is no longer formatted as a publication time');
  is(/new Date\(projectedAt \?\? row\.scheduled_at\)\.getTime\(\) > Date\.now\(\) \+ 60_000/.test(item), '"הרץ עכשיו" is offered on the instant the row will really go out');

  const sections = read('src/components/social/QueueSections.tsx');
  is(/projected\?: Map<string, string \| null>;/.test(sections), 'the queue list threads it to every row');
  is(/const when = \(r: QueueRow\) => projected\?\.get\(r\.id\) \?\? r\.scheduled_at;/.test(sections), 'and ORDERS by it — a list sorted on one instant and printed with another is in the wrong order');

  const runPage = read('src/app/social/campaigns/[id]/page.tsx');
  is(/projectQueue\(rows \?\? \[\]/.test(runPage), 'the campaign screen projects its WHOLE feed, not only the timeline tab');
  is(/<QueueSections rows=\{rows\} actions=\{queueActions\} projected=\{projected\} \/>/.test(runPage), 'and hands it to the default tab');
  is(/const finishAtShown =/.test(runPage), 'and "סיום משוער" is the LAST projected instant, not the last stored one');
  is(!/state\?\.estimatedCompletionAt \? when\(state\.estimatedCompletionAt\)/.test(runPage), 'the raw estimate is no longer printed under "לפי התזמון שהוגדר"');

  const tuner = read('src/components/social/QueueTunerSheet.tsx');
  /* SECONDS on both sides now. The sheet held whole minutes and multiplied by
     60 here; respaceQueue takes seconds, so the preview and the write only
     agreed while every gap happened to be a whole minute. */
  is(/windowedCascade\(bases, gap, snap\?\.window \?\? null\)/.test(tuner), 'the respace preview runs the same cascade respaceQueue writes, in the same unit');
  is(/const MIN_GAP = MIN_GAP_SECONDS;/.test(tuner), 'and the sheet floors at the engine\u2019s own minimum rather than at one minute');
  is(/const currentProjected =/.test(tuner), 'and the "before" half is projected too, so both halves are in the same units');
  is(!/<Clock iso=\{rows\[0\]\.scheduled_at\} \/>/.test(tuner), 'the sheet opened to FIX the times no longer opens on the raw column');

  const dash = read('src/app/social/page.tsx');
  /* RE-POINTED 09.11.2026: the 24-hour card is gone (see §11 above), and with
     it the membership test that had to agree with what each row printed. The
     queue card that replaced it has no window to be a member of — it draws a
     fixed five — so the failure mode this guarded against cannot arise. What
     remains is that nothing on the screen computes a second instant. */
  is(!/projectedAll/.test(dash), 'the dashboard holds no projection of its own any more');

  /* AND THE TWO TIMEZONE RULES time.ts EXISTS TO ENFORCE. */
  const quick = read('src/components/social/QuickCommentsCard.tsx');
  is(!/d\.getHours\(\)|d\.getDate\(\)|d\.getMonth\(\)/.test(quick), 'no stamp is formatted from the host timezone');
  is(/formatDayMonthHe\(d\)/.test(quick) && /formatTimeHe\(d\)/.test(quick), 'they go through time.ts like every other stamp');
  /* RE-POINTED 13.12.2026: the activity screen's body moved into
     ActivityLogView so that /social/history can render it as its second view
     ("את ההיסטוריה … ואת הפעילות האחרונה … תחת השם היסטוריה"). The route is
     still there and still renders this component; the date arithmetic this
     rule is about went with the body. */
  const activity = read('src/components/social/ActivityLogView.tsx');
  is(!/from\.setDate\(/.test(activity), 'a date range is not stepped with setDate on a zoned instant');
  is(/zonedToUtc\(addDaysISO\(zonedDateISO\(new Date\(\)\), -\(days - 1\)\), '00:00'\)/.test(activity), 'it steps calendar days in the zone, which is what survives both clock changes');
}

/* ───── 13b. ONE "LAST PUBLICATION" PER ROUND, ON EVERY SCREEN ───────── */
{
  /*
   * The campaign's own gap is measured from its most recent publication, so
   * two screens that disagree about THAT instant promise two different next
   * publications for the same row.
   *
   * Both screens ran the same expression — `state.done.find(r => r.published_at)`
   * — over two differently-scoped arrays: the dashboard's `done` is the 500
   * newest finished rows ACCOUNT-WIDE, then filtered to today for a repeating
   * round; the round page's is that campaign's own feed. One expression, two
   * answers.
   */
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const camp = strip(readFileSync('src/lib/social/campaign.ts', 'utf8'));
  is(/opts\.counts\?\.lastPublishedAt !== undefined/.test(camp), 'the round\u2019s last publication is exact when the caller has it');
  const dash = strip(readFileSync('src/app/social/page.tsx', 'utf8'));
  const run = strip(readFileSync('src/app/social/campaigns/[id]/page.tsx', 'utf8'));
  /*
   * RE-POINTED 09.11.2026. The dashboard's half of this lived inside the
   * projection gates, and the projection went with "הפרסומים הקרובים" — the
   * card it existed for, deleted as a duplicate of "תור פרסומים" above it.
   * Two screens cannot disagree about an instant only one of them computes,
   * so the dashboard's claim becomes the stronger negative: it derives no
   * "next publication" at all. The round page keeps the positive.
   */
  is(
    !/data\.states\[c\.id\]\?\.lastPublishedAt/.test(dash),
    'the dashboard derives no PER-ROUND next-publication instant any more — it draws each row\'s stored stamp. (The account-wide one still reaches the round card\'s own countdown, which is a different number and asserted with that card.)',
  );
  is(/lastPublishedAt: state\?\.lastPublishedAt \?\? null/.test(run), 'and the round page still reads it off the state, from the one place the database computes it');
  for (const [what, src] of [['the dashboard', dash], ['the round page', run]] as const) {
    is(!/done\.find\(\(r\) => r\.published_at\)/.test(src), `${what} no longer digs the instant out of a preview array`);
  }
  /* The view is where it comes from: max() over every row, not the first of
     whatever the preview happened to carry. */
  const v27 = strip(readFileSync('supabase/social-schema-v27.sql', 'utf8'));
  is(/max\(q\.published_at\) filter \(where q\.status = 'published'\) as last_published_at/.test(v27), 'and the database computes it over every row');
  is(/min\(q\.published_at\) filter \(where q\.status = 'published'\) as first_published_at/.test(v27), 'with the round\u2019s FIRST publication beside it, for "התחיל"');
}

/* ───────── 14. THE RUN STRIP KEEPS EACH CARD'S IDENTITY ───────────────── */
{
  /*
   * "שכל כרטיס מציג רק את הנתונים שלו … שהמעבר בין קמפיינים אינו משנה את
   *  התזמון או מצב הפרסום."
   *
   * The slides were keyed by POSITION while the dashboard re-sorts the strip
   * on every poll, and the sort's tiebreak moves whenever a row finishes. The
   * strip's own position is a scroll offset, so slide 2 stayed slide 2 and
   * became a different campaign under the owner's thumb — with the dots and
   * the "2 / 2" never moving to say so.
   */
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const swiper = strip(readFileSync('src/components/social/CardSwiper.tsx', 'utf8'));
  is(/keys\?: string\[\];/.test(swiper), 'the strip takes a stable identity per slide');
  is(/key=\{keys\?\.\[i\] \?\? i\}/.test(swiper), 'and React keys the slides by it rather than by position');
  is(/const to = keys\.indexOf\(held\.current\);/.test(swiper), 'and the scroll follows the CARD when the order changes, not the slot');
  const dash = strip(readFileSync('src/app/social/page.tsx', 'utf8'));
  is(/keys=\{runs\.map\(\(r\) => r\.campaign\.id\)\}/.test(dash), 'the dashboard supplies the campaign ids');

  /* AND A WAY THROUGH THAT IS NOT A GESTURE — "שקיימים חצים או מנגנון מעבר
     חלופי". */
  /* Same as above: the arrows' names are translated at render time. */
  is(/label=\{?t?\(?'?"?הסבב הקודם/.test(swiper), 'there is a previous arrow');
  is(/label=\{?t?\(?'?"?הסבב הבא/.test(swiper), 'and a next arrow');
  is(/disabled=\{index === 0\}/.test(swiper) && /disabled=\{index === count - 1\}/.test(swiper), 'disabled at the ends rather than hidden, so the row beside them does not jump');
  is(!/focus-visible:outline-none/.test(swiper), 'and nothing cancels the focus ring — the dots were invisible to a keyboard');
}

/* ───── 15. THE HOURS CHANGE, AND THE QUEUE MOVES WITH THEM ──────────── */
{
  /*
   * "שיניתי את תחילת הפרסום ל-10:00, אבל התור ממשיך להציג שעות ישנות."
   *
   * HIS EXACT SCREEN, as arithmetic. Ten rows stamped 12.10 at 08:00–08:09
   * under a window that was 08:00–23:30, and one at 12.10 00:01 (a row a
   * daily ceiling deferred to the next local midnight). He moves the window
   * to 10:00–23:30 at 18:53 on 11.10.
   *
   * rescheduleCampaignQueue() uses each row's OWN stamp as the base, so the
   * round stays on the day it was planned for and only its hours move — a
   * fresh sequence from `now` would drag tomorrow's round into tonight, which
   * is not what moving an hour means.
   */
  const from = [iso('2026-10-12T00:01'), ...Array.from({ length: 10 }, (_, i) => iso(`2026-10-12T08:0${i}`))];
  const window10: CampaignSchedule = { enabled: true, days: [0, 1, 2, 3, 4, 6], start: '10:00', gapSeconds: 60 };
  const floor = new Date(at('2026-10-11T18:53').getTime() + 60_000);
  /* Exactly what rescheduleCampaignQueue computes: the window's opening on the
     day the round is set for, then that instant plus the gap, then the roll. */
  const restamp = (rows: string[], sched: CampaignSchedule): string[] => {
    const anchor = roundAnchor(sched, new Date(rows[0]), floor);
    const gapMs = sched.gapSeconds * 1000;
    return windowedCascade(rows.map((_, i) => new Date(anchor.getTime() + i * gapMs)), sched.gapSeconds, sched).map((d) => d.toISOString());
  };
  const rolled = restamp(from, window10);

  eq(rolled[0], iso('2026-10-12T10:00'), 'the 00:01 row — the earliest — becomes the first publication of the new window');
  eq(rolled[1], iso('2026-10-12T10:01'), 'and 08:00 follows it a gap later');
  eq(rolled[10], iso('2026-10-12T10:10'), 'and 08:09, the last of them, lands at 10:10');
  is(rolled.every((x) => x >= iso('2026-10-12T10:00')), 'NOT ONE of them is left before the hour he chose');
  is(rolled.every((x) => x <= iso('2026-10-12T23:30')), 'and none past the hour he chose to stop');
  is(rolled.every((x, i) => i === 0 || x > rolled[i - 1]), 'the round keeps its order — group N still follows group N-1');
  is(new Set(rolled).size === rolled.length, 'and no two rows land on one instant, which the unique index would reject');
  /* THE DAY IS NOT TOUCHED. A round planned for tomorrow is still tomorrow. */
  is(rolled.every((x) => x.slice(0, 10) === iso('2026-10-12T10:00').slice(0, 10)), 'every row keeps the day it was planned for');

  /* ── his test 2: 10:00 → 12:00, over the queue the first change produced ── */
  const again = restamp(rolled, { ...window10, start: '12:00' });
  eq(again[0], iso('2026-10-12T12:00'), 'moving the window again moves the queue again');
  eq(again[10], iso('2026-10-12T12:10'), 'all of it, in order');

  /*
   * ── AND BACK AGAIN, which is the half that did not work ──
   *
   * nextAllowedAt() only ever moves an instant FORWARD, so re-stamping each
   * row from its own current stamp corrected 08:00 to 10:00 and did NOTHING
   * for 12:00 back to 08:00 — every row was already inside the wider window.
   * The owner's tests are bidirectional; half of them would have passed for
   * the wrong reason. The anchor is the window's opening, so it is symmetric.
   */
  const back = restamp(again, { ...window10, start: '08:00' });
  eq(back[0], iso('2026-10-12T08:00'), 'widening the window EARLIER pulls the round back to the new opening');
  eq(back[10], iso('2026-10-12T08:10'), 'all of it, not just the first row');

  /* ── his test 3: the gap goes from a minute to five, and back ── */
  const slower = restamp(rolled, { ...window10, gapSeconds: 300 });
  eq(slower[0], iso('2026-10-12T10:00'), 'a wider gap starts in the same place');
  eq(slower[1], iso('2026-10-12T10:05'), 'and spaces by the number he chose');
  eq(slower[10], iso('2026-10-12T10:50'), 'all the way down');
  const tighter = restamp(slower, window10);
  eq(tighter[1], iso('2026-10-12T10:01'), 'and narrowing it again TIGHTENS the queue, which rolling forward could never do');
  eq(tighter[10], iso('2026-10-12T10:10'), 'closing the whole round back up');

  /* ── his test 4: the days change, and Monday is no longer a publishing day ── */
  const moved = restamp(rolled, { ...window10, days: [0, 2, 3, 4] });
  /* 12.10.2026 is a Monday; the next chosen day is Tuesday the 13th. */
  eq(moved[0], iso('2026-10-13T10:00'), 'a round on a day he just un-chose moves to the next day he did choose');
  is(moved.every((x) => x.slice(0, 10) === '2026-10-13'), 'and all of it moves together, not half of it');

  /* ── A STAMP IN THE PAST IS NOT RE-STAMPED INTO THE PAST ── */
  const stale = restamp([iso('2026-10-11T06:00')], window10);
  is(stale[0] >= floor.toISOString(), 'a row whose stamp has gone is floored to a minute from now, never re-stamped backwards');
  /* Today is Sunday 11.10 and the window is open until 23:30, so "as soon as
     allowed" is a minute from now rather than tomorrow morning. */
  eq(stale[0], new Date(floor).toISOString(), 'and goes out as soon as the window allows, which today is right now');
}

/* ───── 16. THE WRITE PATH, AND WHAT IT REFUSES TO TOUCH ─────────────── */
{
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const client = strip(readFileSync('src/lib/social/client.ts', 'utf8'));

  is(/export async function rescheduleCampaignQueue\(/.test(client), 'changing the hours re-stamps the queue — the function the write path was missing');
  /*
   * SCOPED TO THE CAMPAIGN — and to every row the ENGINE gates by it, which is
   * not the same set. rules.ts resolves `item.campaign_id ?? post.campaign_id`,
   * so a row stamped before its post joined this campaign carries a null id and
   * is still held by this window. Matching the column alone would move its
   * siblings and leave it behind on the old hours.
   */
  is(/campaign_id\.eq\.\$\{campaignId\},post_id\.in\./.test(client), 'scoped to every row this campaign governs, including one whose post joined it later');
  is(/rowQuery\.eq\('campaign_id', campaignId\)/.test(client), 'and to the id alone when the post list cannot be read');
  is(/item\.campaign_id \?\? post\.campaign_id/.test(readFileSync('src/lib/social/rules.ts', 'utf8')), 'which is exactly how the engine resolves it');
  is(/\.in\('status', PENDING\)/.test(client), 'and to the rows that move on their own');
  /*
   * PENDING is AUTOMATIC_WAITING_STATUSES — 'scheduled' and 'paused'. The four
   * statuses it excludes are excluded for four different reasons: 'publishing'
   * is a publication in flight and must never be re-timed underneath itself;
   * the three human-waiting ones move when he moves them; and the terminal
   * ones are history.
   */
  is(/const PENDING: QueueItem\['status'\]\[\] = AUTOMATIC_WAITING_STATUSES;/.test(client), 'and PENDING is still the automatic-waiting set, which excludes a row in flight');
  is(/windowedCascade\(bases, schedule\.gapSeconds, schedule\)/.test(client), 'the new instants come from the same roll the screens and the planner use');
  /*
   * RE-POINTED, NOT WEAKENED — roundAnchor() takes a fourth argument now and
   * the old pattern would have gone green on a call that passed nothing,
   * which is exactly the call that loses a day. What it protected (the anchor
   * comes from the WINDOW, not from the rows) is still protected; what it now
   * also protects is that the pull-back is actually asked for. Section 18
   * proves what the argument does.
   */
  is(/const anchor = roundAnchor\(schedule, head, floor, todayIsFree\);/.test(client), 'anchored on the WINDOW, so the re-stamp works in both directions — and told whether today is still free');
  /* The cushion is sized off the BATCH now, not fixed at a minute: a minute
     was one slot when a minute was the fastest this product went, and is two
     slots of dead air at the head of a thirty-second round. */
  is(/const floor = new Date\(Date\.now\(\) \+ writeSettleMs\(pending\.length\)\);/.test(client), 'with enough cushion that the worker cannot claim a row before the write lands');
  is(/export const writeSettleMs = \(rows: number\): number => Math\.min\(60_000, Math\.max\(10_000, rows \* 40\)\);/.test(client), 'and the cushion is at least two worker polls, however small the batch');
  is(/if \(!schedule\.enabled\) return \{ moved: 0/.test(client), 'and switching the window OFF moves nothing — that is not a re-space he asked for');
  is(/\.filter\(\(w\) => w\.next !== w\.was\)/.test(client), 'a row already on its new instant is not written, so the count reported is the count that moved');
  /* ONE COPY of the collision-safe write, not two. */
  is(/async function writeNewInstants\(/.test(client), 'the unique-index dance is one function');
  is((client.match(/const movingLater = /g) ?? []).length === 1, 'and there is exactly one copy of it');
  is(!/\.delete\(\)/.test(client.slice(client.indexOf('rescheduleCampaignQueue'), client.indexOf('rescheduleCampaignQueue') + 3000)), 'nothing is deleted to re-time a queue');
  is(!/\.insert\(/.test(client.slice(client.indexOf('rescheduleCampaignQueue'), client.indexOf('rescheduleCampaignQueue') + 3000)), 'and nothing is inserted, so a re-time cannot duplicate a publication');

  /* AND BOTH SCREENS THAT SAVE A SCHEDULE CALL IT. */
  for (const [what, file] of [['the dashboard', 'src/app/social/page.tsx'], ['the campaigns list', 'src/app/social/campaigns/page.tsx']] as const) {
    const src = strip(readFileSync(file, 'utf8'));
    is(/await rescheduleCampaignQueue\(campaign\.id, next\);/.test(src), `${what} re-stamps the queue when the hours change`);
    /* AFTER the campaign write: a queue re-timed to a schedule that was never
       saved is worse than one that is merely stale. */
    is(src.indexOf('saveCampaign(') < src.indexOf('rescheduleCampaignQueue('), `${what} does it only after the campaign itself was saved`);
  }
}

/* ───── 17. AND EVERY LIST OF WAITING ROWS NOW PROJECTS ─────────────── */
{
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  /*
   * The screen he photographed was /social/history. Every caller of
   * PublicationItem and QueueSections is pinned here, because "one source of
   * truth" is a claim about all of them and this is the second time a screen
   * was found still reading the column after the others were fixed.
   */
  for (const [what, file, needle] of [
    ['the history list', 'src/app/social/history/page.tsx', 'projectedAt={projected.get(r.id)}'],
    ['a group\u2019s own page', 'src/app/social/groups/[id]/page.tsx', 'projectedAt={projected.get(r.id)}'],
    ['the post editor\u2019s board', 'src/components/social/LiveBoard.tsx', 'projected={projected}'],
    ['the campaign screen', 'src/app/social/campaigns/[id]/page.tsx', 'projected={projected}'],
    /*
     * 12.11.2026 — AND THE DASHBOARD'S OWN QUEUE, which was never on this
     * list and was therefore the one screen still reading the column while
     * this section claimed "every list". It is the list the owner actually
     * watches, and on 12.11 it told him five publications were three hours
     * overdue when they were minutes away.
     */
    ['the dashboard queue', 'src/app/social/page.tsx', 'queueForecast.get(r.id)'],
  ] as const) {
    const src = strip(readFileSync(file, 'utf8'));
    is(src.includes(needle), `${what} draws the instant the engine will use`);
    is(/projectQueue\(/.test(src), `${what} builds it from the one module`);
  }
  /* The gates are loaded once, from one place, rather than assembled by hand
     on each screen — which is how two screens come to project differently. */
  const client = strip(readFileSync('src/lib/social/client.ts', 'utf8'));
  is(/export async function queueGates\(/.test(client), 'and the gates come from one loader');
  const board = strip(readFileSync('src/components/social/LiveBoard.tsx', 'utf8'));
  is(/useEffect\(\(\) => \{[\s\S]{0,200}queueGates\(\)/.test(board), 'which the 4-second board reads ONCE, not on its beat');
}

/* ───── 17b. THE QUEUE THE HUNDRED-PUBLICATION PAUSE HELD ───────────── */

/*
 * HIS SCREEN, 12.11.2026, 17:15 — five rows reading 14:29, 14:30, 14:31.
 *
 * "רק לעדכן את השעות יציאת פרסום בהתאם לשעה שאני מחזיר, איפה שרשום 14.29"
 *
 * Nothing was wrong with the stamps: the pause held the queue from 14:46, so
 * every row behind it still carried the minute it was PLANNED for. What was
 * wrong was printing that column — five publications minutes away, drawn as
 * three hours overdue.
 *
 * NO CAMPAIGN WINDOW HERE ON PURPOSE. The case above (section 2) proves the
 * window keeps rows out of the past; this one proves the same thing with no
 * window at all, because his account has none on this round and the only
 * floor is `now` plus the account gap. That is the shape the dashboard
 * actually hands projectQueue.
 */
{
  const now = at('2026-11-12T17:15');
  const held = ['14:29', '14:29', '14:30', '14:31', '14:31'].map((t, i) =>
    row(`h${i}`, iso(`2026-11-12T${t}`), { campaign_id: 'c1' }),
  );
  /* One minute between publications, which is his floor, and the account's
     last publication is the one that went out at 17:14 just before this. */
  const spacing: AccountSpacing = { minGapMinutes: 1, groupMinGapMinutes: 0, lastPublishedAt: iso('2026-11-12T17:14') };
  const projected = projectQueue(held, { now, spacing });

  eq(projected.size, 5, 'every held row is answered for');
  const instants = [...projected.values()];
  is(
    instants.every((v) => v !== null && new Date(v).getTime() >= now.getTime()),
    'not one of them is reported in the past — which is the whole of what he photographed',
  );
  eq(projected.get('h0'), iso('2026-11-12T17:15'), 'the first goes out a gap after the publication that just finished, not at 14:29');
  eq(projected.get('h1'), iso('2026-11-12T17:16'), 'and the rest cascade a gap apart');
  eq(projected.get('h4'), iso('2026-11-12T17:19'), 'so five held rows span five minutes, not three hours of lateness');

  /*
   * AND THE STAMPS THEMSELVES ARE UNTOUCHED. The fix is a read: the engine
   * still claims these rows on the column it always did, and the queue's
   * order does not move. A projection that wrote would be a re-timing of his
   * publishing, which is the one thing he has asked over and over not to
   * touch.
   */
  eq(held[0].scheduled_at, iso('2026-11-12T14:29'), 'the row still carries the instant it was planned for');
  eq(held[4].scheduled_at, iso('2026-11-12T14:31'), 'and so does the last of them');
}

/* ───── 18. ONE RECORD OWNS THE CAMPAIGN'S GAP ──────────────────────── */
{
  /*
   * "האם קיימים שני מנגנוני תזמון שונים?" — for the gap, there were two, and
   * each silently undid the other.
   *
   * The panel writes `schedule_gap_seconds` on the campaign row and lowers the
   * account floor to match. The queue tuner wrote ONLY the account floor
   * (applyGapSettings) and never touched the campaign column — while seeding
   * its own control from the ACCOUNT value, with no campaign input at all.
   *
   * So: set five minutes in the tuner, and the panel still reads "דקה" over an
   * engine spacing five. Then touch one day chip on that panel and
   * matchAccountGapTo fires with the panel's stale sixty seconds, dropping the
   * floor back to one — the tuner's setting undone by a control nobody would
   * connect to it.
   */
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const tuner = strip(readFileSync('src/components/social/QueueTunerSheet.tsx', 'utf8'));
  const client = strip(readFileSync('src/lib/social/client.ts', 'utf8'));

  /* And it opens on the round's gap EXACTLY, not rounded into whole minutes:
     a thirty-second round used to load as "1 דק׳" and one save doubled it. */
  is(/setGap\(own\?\.enabled \? own\.gapSeconds : plan\.effectiveGapSeconds\)/.test(tuner),
    'the tuner opens on the ROUND\u2019s own gap when it is about a round, not on the account floor, and does not round it');
  /*
   * IT STILL WRITES THE ROUND'S OWN COLUMN — that is the invariant here and it
   * has not changed. What changed is the WIDTH of the write: it used to send
   * `scheduleColumns({ ...snap.window, gapSeconds: kept })`, the whole window
   * rebuilt from a snapshot taken when the sheet opened, plus that snapshot's
   * name. So choosing a gap also rolled back the start hour, the chosen days,
   * the on/off switch and the name to their open-time values, and then
   * re-spaced the queue to the restored window. The narrow writer sends the two
   * gap columns and leaves everything else exactly as stored.
   */
  is(/await saveCampaignSchedule\(snap\.campaign\.id, \{[\s\S]{0,400}schedule_gap_seconds: kept,/.test(tuner),
    'and writes that round\u2019s own column, so the panel beside it cannot disagree');
  is(/schedule_gap_minutes: gapMinutesFor\(kept\),/.test(tuner),
    'with the rounded-up minutes beside the seconds, so a worker that has not updated is slower than asked rather than faster');
  is(!/scheduleColumns\(\{ \.\.\.snap\.window/.test(tuner),
    'and it must NOT rebuild the whole window from the open-time snapshot — that silently restored the hours, the days and the name');
  is(/await matchAccountGapTo\(kept\);/.test(tuner), 'with the account floor following the same number the panel would follow');
  /*
   * AND THE RATCHET IS GONE BECAUSE ITS CAUSE IS.
   *
   * The control used to be whole minutes, so a round on thirty seconds loaded
   * as "1" and one save wrote sixty — doubling the floor without the owner
   * touching the number. The guard that defended against it needed a
   * round trip to defend against; a seconds control has none, so the written
   * value IS the value on screen.
   */
  is(/const kept = gap;/.test(tuner), 'the sheet writes the gap it is showing, with no minutes round trip to lose it in');
  is(!/Math\.round\(snap\.window\.gapSeconds \/ 60\)/.test(tuner), 'and nothing on this sheet rounds a stored gap into whole minutes any more');
  /* The account-wide path is untouched: with no campaign in scope the sheet
     still writes the account settings and nothing else. */
  is(/if \(campaignId && snap\?\.campaign && snap\.window\) \{/.test(tuner), 'the account-wide tuner is unchanged — this only applies when a round is in scope');
  /*
   * ─── RE-POINTED 09.11.2026 ───────────────────────────────────────────────
   *
   *   "לא אמור ליהנות גם 600 שניות, הפרסום צריך לצאת אחד אחרי השני לפי קצב
   *    מהיר בינוני או בטוח לפי מה שבחרתי"
   *
   * This read `!/schedule_gap_seconds:/` over client.ts — "scheduleColumns()
   * is their one writer". That rule was protecting the right thing by the
   * wrong measure, and the measure is what let the bug through: because no
   * code path in client.ts was allowed to write the gap, a NEW ROUND was born
   * with whatever Postgres supplied, and Postgres supplied `default 600`.
   * Twenty of forty-one live rows carried ten minutes nobody chose, and one of
   * them stretched a round of 90 groups across four days while the card said
   * "מהיר".
   *
   * The rule worth keeping is the one the tuner note above actually states:
   * nothing may rebuild the WHOLE WINDOW in order to change a gap (that is
   * what silently restored the hours, the days and the name), and the two gap
   * columns are never written apart — seconds, with the rounded-up minutes
   * beside them, so a worker that has not updated is slower than asked rather
   * than faster. That is now asserted per write site, which is strictly more
   * than the old line checked.
   */
  const gapWrites = [...client.matchAll(/schedule_gap_seconds: (?!number)([A-Za-z.]+),/g)];
  is(gapWrites.length === 3, `client.ts has exactly three gap writers — a round's birth, a duplicate, and the publishing mode (found ${gapWrites.length})`);
  for (const m of gapWrites) {
    const after = client.slice((m.index ?? 0), (m.index ?? 0) + 220);
    is(
      new RegExp(`schedule_gap_minutes: gapMinutesFor\\(${m[1].replace('.', '\\.')}\\)`).test(after),
      `the gap write of \`${m[1]}\` carries the rounded-up minutes beside it — an un-updated worker reading only the minutes must err slow, never fast`,
    );
  }
  is(
    !/scheduleColumns\(\{ \.\.\./.test(client),
    'and no writer in client.ts rebuilds a whole window in order to change a gap — that is what restored the hours, the days and the name behind the owner',
  );
}

/* ───── 18. THE DAY HE RE-CHOSE, AND THE ROUND THAT WOULD NOT COME BACK ── */
{
  /*
   * "אני מפעיל את הקמפיין גם ביום שבת בשעה 18:45, למה הוא מתכוון לפרסם רק
   *  מחרתיים? תבדוק לי את זה לפי נתוני סאפ בייס בלי לנחש" · "תתקן את זה שלא
   *  יחזור." — 07.11.2026.
   *
   * THE CHAIN, READ OFF social_activity_log AND social_queue, not guessed. The
   * campaign is "סבב פרסום", 231 waiting rows, every day chosen, 18:45, 40s.
   *
   *   06:14  a re-stamp runs with days [0–5] — Saturday NOT chosen. Correct,
   *          and the round leaves Saturday for Sunday 11:00.
   *   10:18  Saturday back on, days [0–6]. 231 rows re-stamped … onto Sunday.
   *   10:19  the hour becomes 18:45. 231 rows re-stamped … onto Sunday 18:45.
   *   10:37  the switch off and on again. 231 rows … Sunday 18:45.
   *   10:58  the repeat window changes. 231 rows … Sunday 18:45.
   *
   * Four re-stamps, 231 rows each, and not one of them could reach a Saturday
   * whose 18:45 was still eight hours away: `headAt` was a Sunday row, so the
   * window was built from Sunday's date, and nextAllowedAt() cannot move an
   * instant backwards. The queue held 231 rows for Sunday and ZERO for today
   * — the whole account held seven rows for that Saturday, all 'skipped',
   * all reading "הסבב נעצר" and all marked two days earlier.
   */
  const satMorning = at('2026-11-07T10:38');
  const satFloor = new Date(satMorning.getTime() + 10_000);
  const everyDay: CampaignSchedule = { enabled: true, days: [0, 1, 2, 3, 4, 5, 6], start: '18:45', gapSeconds: 40 };

  /* ── 06:14, the push. This was never the bug and must not change. ──────── */
  const noSaturday: CampaignSchedule = { ...everyDay, days: [0, 1, 2, 3, 4, 5], start: '11:00' };
  const pushFloor = new Date(at('2026-11-07T06:14').getTime() + 10_000);
  eq(
    roundAnchor(noSaturday, at('2026-11-07T11:00'), pushFloor, true).toISOString(),
    iso('2026-11-08T11:00'),
    'a round on a day he has un-chosen still leaves for the next day he did choose',
  );

  /* ── 10:18, the pull-back. THIS is the bug, and this is the fix. ───────── */
  const head = at('2026-11-08T18:45');
  eq(
    roundAnchor(everyDay, head, satFloor, true).toISOString(),
    iso('2026-11-07T18:45'),
    'and re-choosing the day brings it BACK — to today\u2019s opening, which has not happened yet',
  );

  /* The whole round, not its head: 231 rows at 40s from 18:45 is 2h33m, so
     every one of them lands on the Saturday he asked for. */
  {
    const anchor = roundAnchor(everyDay, head, satFloor, true);
    const rows = Array.from({ length: 231 }, (_, i) => new Date(anchor.getTime() + i * 40_000));
    const rolled = windowedCascade(rows, 40, everyDay).map((d) => d.toISOString());
    eq(rolled[0], iso('2026-11-07T18:45'), 'the first of the 231 goes out at the hour on the panel');
    eq(rolled[230], iso('2026-11-07T21:18:20'), 'and the last of them 2h33m later, still on the same day');
    is(rolled.every((x) => x.slice(0, 10) === iso('2026-11-07T18:45').slice(0, 10)), 'not one row is left on the day the round had been pushed to');
    is(rolled.every((x, i) => i === 0 || x > rolled[i - 1]), 'in order, as the groups were queued');
    is(new Set(rolled).size === rolled.length, 'and no two on one instant, which the unique index would reject');
  }

  /*
   * ── AND THE GUARD, which is the whole reason the caller has to read the
   * queue rather than the clock.
   *
   * THE DANGEROUS SHAPE IS THE MIRROR IMAGE OF HIS: today's round has already
   * published, tomorrow's is waiting, and he nudges the gap. Pulling to "the
   * soonest opening" there would put the same post into the same 231 groups
   * twice in one day.
   */
  eq(
    roundAnchor(everyDay, head, satFloor, false).toISOString(),
    iso('2026-11-08T18:45'),
    'a day this campaign has ALREADY published on is not taken a second time',
  );
  eq(
    roundAnchor(everyDay, head, satFloor).toISOString(),
    iso('2026-11-08T18:45'),
    'and a caller that has not read the queue gets that same conservative answer',
  );

  /*
   * ── A DAY IS PUBLISHABLE UNTIL MIDNIGHT, NOT UNTIL ITS START HOUR ─────
   *
   * Every case below went the wrong way when the pull-back was expressed as
   * "the first OPENING at or after now", which is how it was written first.
   * An adversarial review broke that by running it, and his own incident was
   * only repaired by the coincidence that his start is 18:45 and he edited at
   * 10:18 — eight hours before the opening.
   */
  /* His hour, but edited AFTER it: five free Saturday hours were going unused
     and the round still left for Sunday. */
  eq(
    roundAnchor(everyDay, head, new Date(at('2026-11-07T19:00').getTime() + 10_000), true).toISOString(),
    new Date(at('2026-11-07T19:00').getTime() + 10_000).toISOString(),
    'a day already open and still free takes the round NOW, not tomorrow',
  );
  /* THE PRODUCT'S OWN DEFAULT HOUR, which made this a cliff at 08:00: an edit
     at 07:59 kept the day and an edit at 08:00 lost it. */
  {
    const eight: CampaignSchedule = { ...everyDay, start: DEFAULT_CAMPAIGN_SCHEDULE.start };
    eq(DEFAULT_CAMPAIGN_SCHEDULE.start, '08:00', 'the default hour is still the one that made this a cliff');
    const before = new Date(at('2026-11-07T07:59').getTime() + 10_000);
    const after = new Date(at('2026-11-07T10:38').getTime() + 10_000);
    eq(roundAnchor(eight, at('2026-11-08T08:00'), before, true).toISOString(), iso('2026-11-07T08:00'), 'edited before the opening, the round comes back to today');
    eq(roundAnchor(eight, at('2026-11-08T08:00'), after, true).toISOString(), after.toISOString(), 'and edited two hours AFTER it, it still comes back to today — which is the half that was broken');
  }
  /* A SINGLE CHOSEN DAY lost a whole WEEK, not a day. */
  eq(
    roundAnchor({ ...everyDay, days: [6], start: '08:00' }, at('2026-11-08T08:00'), new Date(at('2026-11-07T10:38').getTime() + 10_000), true).toISOString(),
    new Date(at('2026-11-07T10:38').getTime() + 10_000).toISOString(),
    'a round whose only chosen day is today comes back to today, not to that weekday next week',
  );
  /* '00:00' IS NOT EXOTIC — it is DAY_OPENS, what "no hour limit" stores, and
     it made the whole pull-back dead code for all but one second of the day. */
  {
    const midnight: CampaignSchedule = { ...everyDay, days: [0, 1, 2, 3, 4, 6], start: DAY_OPENS };
    eq(DAY_OPENS, '00:00', 'DAY_OPENS is still midnight');
    const noon = new Date(at('2026-11-07T12:00').getTime() + 10_000);
    eq(roundAnchor(midnight, at('2026-11-08T00:00'), noon, true).toISOString(), noon.toISOString(), 'a window that opened at midnight is open all day, and the round comes back into it');
  }
  /* AND THE TWO THINGS THAT STILL MAY NOT HAPPEN. */
  const thu = new Date(at('2026-11-05T14:00').getTime() + 10_000);
  const tenAM: CampaignSchedule = { enabled: true, days: [0, 1, 2, 3, 4, 5, 6], start: '10:00', gapSeconds: 60 };
  /* An overdue round is late, not misplaced — it goes as soon as it may, and
     is never sent forward to an opening it has already passed. */
  eq(
    roundAnchor(tenAM, at('2026-11-05T06:00'), thu, true).toISOString(),
    thu.toISOString(),
    'a round whose stamp has gone goes out as soon as the window allows',
  );
  /* And a day this campaign has used is not taken a second time, however open
     it is — which is the whole weight the caller's read carries. */
  eq(
    roundAnchor(tenAM, at('2026-11-06T10:00'), thu, false).toISOString(),
    iso('2026-11-06T10:00'),
    'and a day already spent keeps the round on its own day, open or not',
  );
  /*
   * THE COST THIS BUYS, PINNED SO IT IS A DECISION AND NOT A SURPRISE.
   *
   * The assertion that stood here read "a round planned for tomorrow whose
   * HOUR moved stays tomorrow, even with today free", and the review showed
   * that it encodes the loss: "today's opening is behind us" is also true of
   * every day the owner re-chooses after breakfast, so the test and the bug
   * were the same sentence. A round on a later day IS now pulled to today
   * when today is chosen, open and unspent — for a one-off round that is a
   * day earlier than it was placed, which the toast names and un-choosing
   * today undoes.
   */
  eq(
    roundAnchor(tenAM, at('2026-11-06T10:00'), thu, true).toISOString(),
    thu.toISOString(),
    'a round on a later day comes to today when today is chosen, open and unspent — deliberately, and this replaces the assertion that encoded the loss',
  );

  /*
   * ── AND THE TWO LIMITS, WHICH MUTATION TESTING CAUGHT UNPINNED ─────────
   *
   * Dropping either condition left the whole suite green, which means neither
   * was tested at all. The first is the one that matters: without the day
   * check, "the first instant the window permits from now" is an INTERMEDIATE
   * day whenever today is not a publishing day, and the round would be pulled
   * onto a day the owner never chose to move it to.
   */
  eq(
    roundAnchor({ ...everyDay, days: [0, 1, 2, 3, 4] }, at('2026-11-09T18:45'), satFloor, true).toISOString(),
    iso('2026-11-09T18:45'),
    'today is not a publishing day, so the round keeps its own day — it is NOT pulled onto the Sunday in between',
  );
  eq(
    roundAnchor({ ...everyDay, enabled: false }, at('2026-11-09T18:45'), satFloor, true).toISOString(),
    iso('2026-11-09T18:45'),
    'and a window switched off moves nothing at all',
  );
  /* NEVER LATER, AND NEVER OFF TODAY: with the round already on today, the
     pull-back has nothing earlier to offer and must return the day's own
     answer rather than recomputing one. */
  eq(
    roundAnchor(everyDay, at('2026-11-07T18:45'), satFloor, true).toISOString(),
    iso('2026-11-07T18:45'),
    'a round already on today is left exactly where it is',
  );
  eq(
    roundAnchor(everyDay, at('2026-11-07T23:00'), satFloor, true).toISOString(),
    iso('2026-11-07T18:45'),
    'and one later in today is pulled to today\u2019s opening, not past it',
  );

  /* ── THE CALLER'S SIDE: the one fact roundAnchor cannot work out alone ── */
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const client = strip(readFileSync('src/lib/social/client.ts', 'utf8'));
  is(/const todayIsFree = await dayIsUnspent\(campaignId, postIds, floor\);/.test(client), 'the re-stamp asks the queue whether today has been used');
  is(/async function dayIsUnspent\(campaignId: string, postIds: string\[\], at: Date\): Promise<boolean>/.test(client), 'and that question has one function');
  /*
   * WHICH DAY'S ROUND A ROW BELONGS TO IS scheduled_at, NOT published_at —
   * and this is pinned because the fix was first written the other way round.
   *
   * The rest of the product counts "today" with published_at, correctly: those
   * are rate limits, and a rate limit cares when a thing happened. This is not
   * a rate limit, it asks whether THIS DAY'S round has gone out. One row of
   * his own campaign settles it:
   *
   *     scheduled_at  06.11 22:02:36    published_at  07.11 00:00:10
   *
   * Friday's round, ten seconds past midnight. By published_at it makes
   * Saturday spent and refuses the Saturday he was asking about — the bug,
   * reintroduced by the fix.
   */
  /* BOUNDED TO THE FUNCTION, not sliced to the end of the file: dayIsUnspent
     sits immediately above rescheduleCampaignQueue, whose own two-part match
     is spelled the same way — an open-ended slice let the id-column pin below
     pass on a dayIsUnspent that had lost it. */
  const unspentFrom = client.indexOf('async function dayIsUnspent');
  const unspent = client.slice(unspentFrom, client.indexOf('\n}\n', unspentFrom));
  is(unspent.length > 200 && !unspent.includes('rescheduleCampaignQueue'), 'the slice these pins read is dayIsUnspent alone');
  is(/\.gte\('scheduled_at', dayStart\)\s*\.lt\('scheduled_at', dayEnd\)/.test(unspent), 'a day is spent by the round STAMPED for it, which is what scheduled_at says');
  is(!/published_at/.test(unspent), 'and never by published_at — a row that crossed midnight belongs to the day it was planned for');
  /* PUBLISHED OR IN FLIGHT, and nothing else: 'skipped' and 'failed' never
     spent a day, and a row still WAITING is the round being asked about. */
  is(/\.in\('status', \['published', \.\.\.IN_FLIGHT_STATUSES\]\)/.test(unspent), "counted over what left or is leaving — 'skipped' and 'failed' do not spend a day, and nor does one still waiting");
  is(/campaign_id\.eq\.\$\{campaignId\},post_id\.in\./.test(unspent), 'over the same rows the re-stamp moves, including one whose post joined the campaign later');
  /* FAIL CLOSED, in both directions a read can fail. */
  is(/if \(error\) return false;/.test(unspent), 'a failed read says "not free", which is the answer that changes nothing');
  is(/\} catch \{\s*return false;\s*\}/.test(unspent), 'and so does a thrown one');
  is(/return \(count \?\? 1\) === 0;/.test(unspent), 'and a count that cannot be read counts as "something", never as an empty day');

  /*
   * ── AND THE OTHER RE-STAMP PATH NEEDS NONE OF THIS, WHICH IS WHY ──────
   *
   * A review of this change reported respaceQueue() as 'the second re-stamp
   * path, left behind — no roundAnchor, no todayIsFree'. It was not left
   * behind: it never had the bug. It lays its bases out from NOW
   * (`Date.now() + WRITE_SETTLE_MS`) and rolls them through the same
   * windowedCascade, so its head already lands on the first instant the
   * window permits from now — it cannot strand a round on a later day, and
   * there is nothing for a pull-back to pull.
   *
   * Giving it `todayIsFree` would not be a fix either: it would be a NEW
   * restriction on behaviour the gap tuner has always had and that the owner
   * reaches deliberately. Pinned here so the next reader does not 'repair'
   * the asymmetry in the wrong direction.
   */
  is(/const start = Number\.isFinite\(startMs\) \? startMs : Date\.now\(\) \+ WRITE_SETTLE_MS;/.test(client), 'respaceQueue sequences from NOW, so it can never leave a round on a day it has passed');
  is(!/roundAnchor/.test(client.slice(client.indexOf('export async function respaceQueue'))), 'and it needs no anchor of its own');

  /* ── AND THE DAY IS SAID OUT LOUD, which is the other half of the bug ── */
  is(/dayChanged: zonedDateISO\(anchor, TIMEZONE\) !== zonedDateISO\(head, TIMEZONE\),/.test(client), 'the activity entry records whether the round changed DAY');
  /* THE ANCHOR'S OWN HOUR, not schedule.start — they differ in exactly the
     case the pull-back exists for: a day whose opening has gone by starts the
     round NOW, and announcing the start hour over rows stamped later is the
     same class of lie one field along. And the day is named against the
     reader's clock, because `floor` is a settle in the future and belongs to
     tomorrow for the last minute of every day. */
  is(/const roundMovedTo = `\$\{dayRelativeHe\(anchor, new Date\(\), TIMEZONE\)\} בשעה \$\{zonedHM\(anchor, TIMEZONE\)\}`;/.test(client), 'and names the day AND the instant actually written, not the hour on the panel');
  is(!/dayRelativeHe\(anchor, floor/.test(client), 'the day is not named against the write cushion, which is tomorrow for the last minute of every day');
  is(!/לשעות החדשות`/.test(client), 'the old hour-only sentence is gone from the log line — it is what he had to diagnose from');
  for (const [what, file] of [['the dashboard', 'src/app/social/page.tsx'], ['the campaigns list', 'src/app/social/campaigns/page.tsx']] as const) {
    const src = strip(readFileSync(file, 'utf8'));
    is(/\$\{queue\.movedTo \?\? 'שעות החדשות'\}/.test(src), `${what} tells him which DAY the round moved to`);
  }
}

console.log(`projection OK — ${checks} assertions over the four gates, the cascade, the writers’ roll and both clock changes`);
