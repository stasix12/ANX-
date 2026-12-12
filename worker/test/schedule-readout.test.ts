import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scheduleReadout } from '../../src/lib/social/schedule-readout';
import { projectQueue, type AccountSpacing } from '../../src/lib/social/projection';
import { DEFAULT_CAMPAIGN_REPEAT, REPEAT_WHEN_UNKNOWN, readRepeat, repeatColumns, MIN_REPEAT_HOURS, MAX_REPEAT_HOURS, type CampaignRepeat, type CampaignSchedule } from '../../src/lib/social/campaign-schedule';
import { campaignState, neverLaunched, type CampaignState } from '../../src/lib/social/campaign';

/**
 * WHAT A CARD MAY SAY ABOUT TIME — every state, decided without a browser.
 *
 * "הקמפיין פעיל, אמור לצאת כל יום מ-8 בבוקר עד 22 בלילה כל דקה. למה זה מראה לי
 *  שסבב פרסום מתחיל ב-22:00? מה זה כל הבאגים האלה של התזמונים! תעבור על הכל...
 *  ותסדר את הבעית שורש הזאת פעם אחת ולתמיד ובכל הקמפיינים שיש וגם בקמפיינים
 *  העתידים."
 *
 * THE ROOT CAUSE, AND WHY IT KEPT COMING BACK. Everything this product knows
 * about scheduling answers one question — "when would a row be allowed out" —
 * and two cards asked it independently about campaigns that had no rows. The
 * schedule cannot know the queue is empty, so it answered anyway: the dashboard
 * printed the window's closing time as the card's only number, over a round
 * with 219 of 219 handled, and the campaigns list printed "אין פרסום ממתין"
 * over publications that were waiting for a person.
 *
 * Neither was an arithmetic mistake, which is why three rounds of fixes to the
 * arithmetic did not stop it. The missing thing was a place where the question
 * BEFORE the arithmetic gets asked: is there anything to publish at all. That
 * place is schedule-readout.ts, and this file is the whole of its behaviour.
 *
 * NO BROWSER, ON PURPOSE. dashboard-hero.test.ts measures the drawing and it
 * costs a build and three viewports; the decision is a pure function over a
 * date, so every state and both clock changes are a millisecond each here. The
 * browser then checks that the card DRAWS what this file proves it is told.
 *
 *   npx tsx worker/test/schedule-readout.test.ts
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

/** HIS OWN SETTING, off the screenshot: Sunday–Thursday, 08:00–22:00. */
const ref: CampaignSchedule = { enabled: true, days: [0, 1, 2, 3, 4], start: '08:00', gapSeconds: 60 };
const off: CampaignSchedule = { ...ref, enabled: false };
const noDays: CampaignSchedule = { ...ref, days: [] };

const prog = (o: Record<string, number> = {}) =>
  ({ total: 0, published: 0, failed: 0, skipped: 0, scheduled: 0, running: 0, manual: 0, finished: 0, ...o }) as never;

/** The slice of CampaignState the readout is allowed to see. */
const st = (
  state: CampaignState['state'],
  nextAt: string | null,
  extra: { manual?: number; published?: number; lastPublished?: string; truncated?: boolean; channel?: string } = {},
) =>
  ({
    state,
    nextAt,
    nextChannel: extra.channel ?? 'facebook_group',
    truncated: extra.truncated ?? false,
    progress: prog({ manual: extra.manual ?? 0, published: extra.published ?? 0 }),
    done: extra.lastPublished ? [{ published_at: extra.lastPublished }] : [],
  }) as never;

/* ──────────── 1. HIS SCREEN. The one this whole file exists for. ───────── */
{
  /*
   * Tuesday 06.10.2026 at 10:12, inside 08:00–22:00, schedule ON, 219 of 219
   * handled. The card printed "חלון הפרסום פתוח עד: 22:00" and he read it as a
   * round starting at 22:00 — which is the only way to read a time on a card
   * about a campaign.
   *
   * THE WINDOW IS NOT WRONG. It is not an answer: nothing will publish at
   * 22:00, or at any other instant, because a finished round does not restart
   * itself. The readout must therefore name NO instant at all.
   */
  const now = at('2026-10-06T10:12');
  const r = scheduleReadout(ref, st('completed', null), now);
  eq(r, { kind: 'ended', stopped: false, repeats: false, opens: null, openNow: false }, 'a finished round inside an open window must name no instant');

  /*
   * AND THE PROOF THAT IT IS THE ROUND, NOT THE CLOCK, THAT DECIDES. Same
   * schedule, same minute, same empty queue — only the run differs, and only
   * one of the two may print 22:00.
   */
  const live = scheduleReadout(ref, st('not_started', null), now);
  eq(live, { kind: 'window-open', until: at('2026-10-07T00:00').toISOString() }, 'a campaign that has not run yet may still be told when the day shuts');
  is(JSON.stringify(r) !== JSON.stringify(live), 'the run state is what separates them, and it does');
}

/* ──────────── 2. A queued publication is the only real instant ─────────── */
{
  const now = at('2026-10-06T10:12');
  /* Inside the window: the stored instant stands. */
  eq(
    scheduleReadout(ref, st('running', at('2026-10-06T10:20').toISOString()), now),
    { kind: 'due', at: at('2026-10-06T10:20').toISOString() },
    'a row due inside the window goes out when it says',
  );
  /*
   * OUTSIDE IT, THE CARD PRINTS WHAT THE ENGINE WILL DO, NOT WHAT THE ROW
   * SAYS. The edge is midnight now rather than an hour the owner set, so the
   * row that proves it is one stamped at 02:00: rules.ts defers it to 08:00 on
   * that same chosen day, and a card printing 02:00 is the screen
   * contradicting the machine.
   */
  eq(
    scheduleReadout(ref, st('running', at('2026-10-07T02:00').toISOString()), now),
    { kind: 'due', at: at('2026-10-07T08:00').toISOString() },
    'a row stamped before the day opens is reported at the next legal moment',
  );
  /* And 23:40 — which used to be deferred to the next morning — is now simply
     when it goes out. This is the evening the owner bought by removing the
     closing hour, stated where a screen can be checked against the engine. */
  eq(
    scheduleReadout(ref, st('running', at('2026-10-06T23:40').toISOString()), now),
    { kind: 'due', at: at('2026-10-06T23:40').toISOString() },
    'twenty to midnight on a chosen day is its own minute — there is no closing hour left to defer it past',
  );
  /* A row whose instant has already passed publishes from NOW, not from the
     moment it missed. */
  eq(
    scheduleReadout(ref, st('running', at('2026-10-06T09:00').toISOString()), now),
    { kind: 'due', at: now.toISOString() },
    'a row that is overdue is reported as due now',
  );
  /* WITH THE SWITCH OFF THIS IS THE STORED INSTANT, UNCHANGED — off means the
     window is not enforced at all, so the queue really will do that. */
  eq(
    scheduleReadout(off, st('running', at('2026-10-06T23:40').toISOString()), now),
    { kind: 'due', at: at('2026-10-06T23:40').toISOString() },
    'with the schedule off, the stored instant is the truth',
  );
  /* And with no schedule at all. */
  eq(
    scheduleReadout(null, st('running', at('2026-10-06T23:40').toISOString()), now),
    { kind: 'due', at: at('2026-10-06T23:40').toISOString() },
    'a campaign with no schedule prints its queue as it stands',
  );
}

/* ──────────── 3. The gap between publications is the engine's ──────────── */
{
  /*
   * ONE MINUTE MEANS THE NEXT MINUTE. His setting is "כל דקה", and a row due
   * now, 20 seconds after the last publication, goes out when the gap closes —
   * the same arithmetic rules.ts applies before it releases the row.
   */
  const now = at('2026-10-06T10:12');
  const r = scheduleReadout(ref, st('running', now.toISOString(), { lastPublished: at('2026-10-06T10:11:40').toISOString() }), now);
  is(r.kind === 'due' && r.at === at('2026-10-06T10:12:40').toISOString(), 'the card waits out the gap the campaign is set to');
}

/* ──────────── 4. Held, ended, waiting — the states with no instant ─────── */
{
  const now = at('2026-10-06T10:12');
  /*
   * NO DAY CHOSEN. A row is queued and the schedule permits no day at all, so
   * it is held indefinitely — by design, since rules.ts defers and never
   * drops. The stored instant may NOT be printed over it.
   */
  eq(scheduleReadout(noDays, st('running', at('2026-10-06T10:20').toISOString()), now), { kind: 'no-day' }, 'a schedule with no day names no instant');
  /* Stopped by hand reads differently from finished, because it is. */
  eq(scheduleReadout(ref, st('stopped', null), now), { kind: 'ended', stopped: true, repeats: false, opens: null, openNow: false }, 'a round he stopped says it was stopped');
  /*
   * ─── WAITING ON A PERSON IS NOT AN ANSWER TO "WHEN" ──────────────────────
   *
   * "איפה שרשום הפרסום הבא ויש שגיאה שיש פרסומים שמחכים לי, לדלג עליהם תמיד,
   *  מה שלא הצליח לפרסם לא להתעסב, ולהראות את השעה והיום שהפרסום אמור לצאת
   *  בהם."
   *
   * This used to return `{ kind: 'manual', waiting: 7 }`, and a kind is a
   * HEADLINE: seven frozen rows took the card over and the publishing day
   * underneath them was never printed. On his account that was 347 rows, the
   * oldest from 2 November, and the card led with them for ten days.
   *
   * The rows have not moved and nothing about them is hidden — they are still
   * in the queue, still on the history screen, still counted by the
   * dashboard's own bar. What changed is that they no longer answer a question
   * they were never about. The window is open at 10:12, so that is the answer.
   */
  eq(
    scheduleReadout(ref, st('needs_attention', null, { manual: 7 }), now),
    { kind: 'window-open', until: at('2026-10-07T00:00').toISOString() },
    'rows waiting for a person do not become the headline — the clock still answers',
  );
  /* AND NO KIND MAY CARRY THEM BACK IN. A sweep is the only way to hold this:
     seven waiting rows must not change the answer for ANY state. */
  for (const state of ['not_started', 'running', 'completed', 'paused', 'stopped', 'needs_attention'] as const)
    eq(
      scheduleReadout(ref, st(state, null, { manual: 7 }), now),
      scheduleReadout(ref, st(state, null, { manual: 0 }), now),
      `${state}: a row waiting on a person may not change what the card says about the clock`,
    );
  /* Nothing queued, no schedule to describe: nothing is all there is to say. */
  eq(scheduleReadout(off, st('not_started', null), now), { kind: 'none' }, 'no queue and no schedule is "nothing"');
  eq(scheduleReadout(null, st('not_started', null), now), { kind: 'none' }, 'and so is no schedule at all');
}

/* ──────────── 5. The window's two edges, and which one is ahead ────────── */
{
  /* Friday is not one of his days, so the next window is Sunday's start. */
  eq(
    scheduleReadout(ref, st('not_started', null), at('2026-10-02T12:00')),
    { kind: 'window-next', opens: at('2026-10-04T08:00').toISOString() },
    'outside the window, the edge that matters is when it opens',
  );
  /*
   * AND INSIDE IT, THE EDGE AHEAD IS THE CLOSE. nextAllowedAt() answers "the
   * first permitted instant at or after now", and when now is permitted that
   * answer is NOW — which this card printed as "חלון הפרסום הבא: 17:12" at
   * 17:13, a minute that had gone.
   */
  const r = scheduleReadout(ref, st('not_started', null), at('2026-10-06T17:13'));
  eq(r, { kind: 'window-open', until: at('2026-10-07T00:00').toISOString() }, 'inside the window, the edge that matters is when it shuts — midnight, now that the closing hour is gone');
  is(r.kind === 'window-open' && new Date(r.until) > at('2026-10-06T17:13'), 'and it is ahead of now, never the present minute');

  /* Both edges of the day: the minute it opens and the minute it closes are
     inside, so neither blanks the card for a minute. */
  is(scheduleReadout(ref, st('not_started', null), at('2026-10-06T08:00')).kind === 'window-open', 'the opening minute is inside the window');
  is(scheduleReadout(ref, st('not_started', null), at('2026-10-06T23:59')).kind === 'window-open', 'and so is the last minute of the day');
  is(scheduleReadout(ref, st('not_started', null), at('2026-10-07T00:01')).kind === 'window-next', 'a minute past midnight it is the next window');
}

/* ──────────── 6. The two days a year the clock moves ───────────────────── */
{
  /* 25.10.2026 is the Sunday Israel goes back to +02:00 at 02:00, so that
     calendar day is 25 hours long. The window's edges are WALL CLOCK times
     resolved against the date in the zone, so they are 08:00 and 22:00 local
     on both sides of the change — which an offset in milliseconds gets wrong by
     an hour, once a year, on a day as likely as any other. */
  const r = scheduleReadout(ref, st('not_started', null), at('2026-10-25T10:00'));
  eq(r, { kind: 'window-open', until: at('2026-10-26T00:00').toISOString() }, 'the window closes at local midnight on the day the clock goes back — a 25-hour day, and still one day');
  const spring = scheduleReadout(ref, st('not_started', null), at('2026-03-29T10:00'));
  eq(spring, { kind: 'window-open', until: at('2026-03-30T00:00').toISOString() }, 'and on a summer-time Sunday too');
}

/* ──────────── 7. THE RULE ITSELF, over every state at once ─────────────── */
{
  /*
   * NAME AN INSTANT ONLY WHEN SOMETHING WILL HAPPEN AT IT.
   *
   * Written as a sweep rather than as seven separate assertions, so a state
   * added to the union later is covered by it without anyone remembering to.
   * The three kinds that carry a time are the three in which something is
   * genuinely ahead; every other kind must carry none, and the type is what
   * makes "carry none" checkable — a shape with no instant field cannot print
   * one by accident.
   */
  const states: CampaignState['state'][] = ['not_started', 'running', 'paused', 'completed', 'stopped', 'needs_attention'];
  const schedules = [ref, off, noDays, null];
  const queues = [null, at('2026-10-06T10:20').toISOString(), at('2026-10-06T23:40').toISOString()];
  const clocks = ['2026-10-06T10:12', '2026-10-02T12:00', '2026-10-06T23:30', '2026-10-25T10:00'];
  /* Truncation is a dimension of the sweep and not a case beside it: the rule
     "no instant unless something happens at it" has to hold over a capped read
     as well, and that is exactly where the counts stop being trustworthy. */
  const caps = [false, true];
  let seen = 0;
  const kinds = new Set<string>();
  for (const s of states)
    for (const sc of schedules)
      for (const q of queues)
        for (const c of clocks)
        for (const cap of caps) {
          const r = scheduleReadout(sc, st(s, q, { manual: s === 'needs_attention' ? 3 : 0, truncated: cap }), at(c));
          seen += 1;
          kinds.add(r.kind);
          const carries = 'at' in r ? r.at : 'until' in r ? r.until : 'opens' in r ? r.opens : null;
          if (carries === null) continue;
          /* Every instant that IS printed must be a real one, and — for the two
             window kinds, which describe something still ahead — in the future.
             A 'due' row may be due now, which is the engine saying "go". */
          is(!Number.isNaN(new Date(carries).getTime()), `${s}/${c}: a printed instant must be a real date`);
          if (r.kind !== 'due' && r.kind !== 'paused') is(new Date(carries) > at(c), `${s}/${c}: ${r.kind} named ${carries}, which is not ahead of now`);
          /*
           * AND A ROUND THAT IS OVER MAY NEVER REACH THIS LINE — with two
           * exceptions, and both are the same sentence: A ROW WE CAN SEE IS A
           * FACT.
           *
           *   • a CAPPED read, where "over" is precisely the claim that cannot
           *     be trusted;
           *   • a 'completed' round that still has a QUEUED row. That state
           *     used to be unbuildable — campaign.ts called a round completed
           *     exactly when nothing was open — and a repeating round builds
           *     it every day: its counts are TODAY'S, so a day with nothing
           *     scheduled reads as finished while the queue holds tomorrow's
           *     rows. The instant is the row's, and the row is real.
           *
           * 'stopped' has no exception. Its rows are real too and rules.ts
           * hands every one of them straight back, so naming their instant
           * would be the one thing this module forbids.
           */
          if (!cap && !(s === 'completed' && q)) is(s !== 'completed' && s !== 'stopped', `${s}: a round that has ended printed ${r.kind} = ${carries}`);
          /*
           * A PAUSED ROUND MAY NAME THE MINUTE IT IS PLANNED FOR, and only
           * that: "אם הקמפיין מושהה, יש להציג את המועד המתוכנן לצד סטטוס
           * מושהה, בלי להציג אותו כפרסום שעומד להתבצע." The card draws it
           * under the word "מושהה" with no countdown over it, which is what
           * makes it a plan rather than a promise — and it is still forbidden
           * from reaching any OTHER shape.
           */
          is(s !== 'paused' || r.kind === 'paused', `${s}: a paused round printed ${r.kind} = ${carries}`);
          /* A capped read may name an instant only when it is a row it can
             actually see — never one derived from a count it does not have. */
          if (cap) is(r.kind === 'due' || r.kind === 'paused', `truncated/${s}: a capped read printed ${r.kind} = ${carries}`);
        }
  is(seen === states.length * schedules.length * queues.length * clocks.length * caps.length, 'the sweep covered every combination');
  is(kinds.size >= 6, `the sweep reached ${kinds.size} of the readout's shapes`);
}

/* ──────────── 8. CHZARA — a round that comes back on its own ───────────── */
{
  /*
   * "אותו פוסט לאותן קבוצות כל יום."
   *
   * With the repeat armed, "אין פרסום מתוזמן" becomes the wrong answer in the
   * other direction: another round IS coming, tomorrow morning, and a card
   * that said nothing was scheduled would be understating what his account is
   * about to do. The readout carries it so the card can say so in amber.
   */
  const now = at('2026-10-06T10:12');
  const on: CampaignRepeat = { enabled: true, minHours: 20 };
  /*
   * ─── AND IT SAYS WHEN — BUT NEVER "NOW" ─────────────────────────────────
   *
   * "למה הוא לא מראה מתי אמור לצאת הפרסום הבא" was asked of exactly this
   * state: the card knew another round was coming and could not name an hour
   * for it. `opens` is nextAllowedAt() — the first minute the window permits,
   * which is the earliest the repeat can act.
   *
   * THIS ASSERTION USED TO READ `opens: now.toISOString()`, AND THAT WAS THE
   * BUG WRITTEN DOWN. nextAllowedAt() returns `from` unchanged whenever `from`
   * is already inside the window (campaign-schedule.ts:1066-1067), so at 10:12
   * on a Tuesday the "appointment" it handed the card was 10:12 — the minute he
   * was standing in, printed as the hour the next round would open, changing
   * every time the card re-rendered. campaign-schedule.ts's own comment calls
   * that fault out in so many words, four lines below the return.
   *
   * So `opens` is future-only and `openNow` carries the rest: the window IS
   * open, the repeat IS armed, and the honest sentence is "any minute now"
   * rather than a clock reading.
   */
  eq(
    scheduleReadout(ref, st('completed', null), now, on),
    { kind: 'ended', stopped: false, repeats: true, opens: null, openNow: true },
    'inside the window the next round is "about to open", never the current minute',
  );
  /*
   * AND ONCE TODAY HAS ALREADY RUN, THE HOUR IS TOMORROW'S.
   *
   * The repeat is daily, so a round that has published today and finished will
   * not reopen today — asking nextAllowedAt() from `now` would answer "now"
   * for the rest of the day. Asked from tomorrow it answers the real hour:
   * Wednesday's opening, which is a minute he can plan around.
   */
  eq(
    scheduleReadout(ref, st('completed', null, { published: 219 }), now, on),
    { kind: 'ended', stopped: false, repeats: true, opens: at('2026-10-07T08:00').toISOString(), openNow: false },
    'a round that already published today names tomorrow\u2019s opening hour, not this minute',
  );
  /* The same round at 23:30, after the window has shut: the day is over either
     way, and the answer is the same real hour. */
  eq(
    scheduleReadout(ref, st('completed', null, { published: 219 }), at('2026-10-06T23:30'), on),
    { kind: 'ended', stopped: false, repeats: true, opens: at('2026-10-07T08:00').toISOString(), openNow: false },
    'and so does the same round after the window has shut',
  );
  /*
   * ─── AND "TOMORROW" SURVIVES A 25-HOUR DAY ──────────────────────────────
   *
   * Sunday 25.10.2026 is the day Israel goes back to +02:00 at 02:00, so the
   * local day is 25 hours long — and it is a publishing day on this schedule.
   * This branch asked for "tomorrow" as local midnight PLUS 86,400,000ms,
   * which on that day is 23:00 of the SAME Sunday. nextAllowedAt() answers
   * that minute (it is inside the window), `opens` accepts it as future, and
   * the card prints a same-day appointment — the exact fault this branch
   * exists to remove, returning twice a year.
   *
   * Read at 10:00, with the round finished and today already published, the
   * honest answer is MONDAY's opening hour.
   */
  eq(
    scheduleReadout(ref, st('completed', null, { published: 219 }), at('2026-10-25T10:00'), on),
    { kind: 'ended', stopped: false, repeats: true, opens: at('2026-10-26T08:00').toISOString(), openNow: false },
    'on the 25-hour day, tomorrow is still the next CALENDAR day and not 23:00 tonight',
  );
  /* And the spring change, where the day is 23 hours: adding 24 would overshoot
     into the day after next if the hour mattered. It does not here — the
     answer is the next calendar day either way, which is the point. */
  eq(
    scheduleReadout(ref, st('completed', null, { published: 219 }), at('2026-03-29T10:00'), on),
    { kind: 'ended', stopped: false, repeats: true, opens: at('2026-03-30T08:00').toISOString(), openNow: false },
    'and on the 23-hour day it is the next calendar day too',
  );
  /* Outside the window it is the next chosen day's opening hour, never a
     minute that has gone. Friday noon against a Sunday-to-Thursday schedule. */
  eq(
    scheduleReadout(ref, st('completed', null), at('2026-10-02T12:00'), on),
    { kind: 'ended', stopped: false, repeats: true, opens: at('2026-10-04T08:00').toISOString(), openNow: false },
    'and on a day the schedule does not permit, the hour is the next day it does',
  );
  /* No day chosen: the repeat is armed and there is no minute it can act in.
     An hour invented here would be the card promising a round that is held
     indefinitely, by design. */
  eq(
    scheduleReadout({ ...ref, days: [] }, st('completed', null), now, on),
    { kind: 'ended', stopped: false, repeats: true, opens: null, openNow: false },
    'with no day chosen there is no minute to name, and none is named',
  );
  /* The window off is not a window: the repeat still reopens the round, and
     the hour it would open at is not a fact this module has. */
  eq(
    scheduleReadout(off, st('completed', null), now, on),
    { kind: 'ended', stopped: false, repeats: true, opens: null, openNow: false },
    'and a switched-off window names no hour either',
  );
  eq(
    scheduleReadout(ref, st('completed', null), now, REPEAT_WHEN_UNKNOWN),
    { kind: 'ended', stopped: false, repeats: false, opens: null, openNow: false },
    'and one that does not, does not — an unknown repeat names no hour either',
  );
  /*
   * A ROUND HE STOPPED DOES NOT COME BACK, whatever the switch says. Stopping
   * is him saying "not this"; a card answering "it runs again tomorrow" would
   * be the screen overruling the owner, which is worse than any wrong time.
   */
  eq(
    scheduleReadout(ref, st('stopped', null), now, on),
    { kind: 'ended', stopped: true, repeats: false, opens: null, openNow: false },
    'a round he STOPPED does not repeat, even with the switch on — and is promised no hour',
  );
  /* And the switch changes nothing about any other state's answer. */
  for (const s of ['not_started', 'running'] as const) {
    eq(
      scheduleReadout(ref, st(s, null), now, on),
      scheduleReadout(ref, st(s, null), now, REPEAT_WHEN_UNKNOWN),
      `the repeat switch does not change what a ${s} round says`,
    );
  }
}

/* ──────────── 9. reading and writing the two columns ───────────────────── */
{
  /* A DATABASE THAT HAS NOT RUN v25 READS "OFF", exactly like a campaign whose
     owner never pressed the switch. That equivalence is the whole backward-
     compatibility story: nothing an existing round does changes. */
  eq(readRepeat(null), REPEAT_WHEN_UNKNOWN, 'no row at all reads as off');
  eq(readRepeat({}), REPEAT_WHEN_UNKNOWN, 'a row without the columns reads as off');
  /* ONLY `true` IS ON. A string, a 1, a null — anything a loose read could
     turn into "yes" — must not switch on a feature that republishes. */
  for (const v of [1, 'true', 'yes', {}, [], null, undefined]) {
    is(readRepeat({ repeat_enabled: v } as never).enabled === false, `repeat_enabled = ${JSON.stringify(v)} is not "on"`);
  }
  is(readRepeat({ repeat_enabled: true } as never).enabled === true, 'and true is');

  /*
   * ─── TWO CONSTANTS, AND THEY MUST NOT BECOME ONE AGAIN ──────────────────
   *
   * "חזרה יומית תשאיר כברירת מחדל תמיד עובדת." — the owner, 02.11.2026. So a
   * NEW campaign repeats by default, and DEFAULT_CAMPAIGN_REPEAT says so.
   *
   * THESE WERE THE SAME CONSTANT FOR ABOUT AN HOUR. rules.ts held it as the
   * value a queue row publishes under when there is no campaign to read —
   * `let repeat = DEFAULT_CAMPAIGN_REPEAT`, chosen precisely because it was
   * OFF. Flipping it for the owner's request turned every orphan row, every
   * failed campaign read and every pre-v25 database in the engine into a
   * permission to publish the same post to the same group again. It typechecked
   * and no test in this suite failed.
   *
   * So: what a new campaign STARTS AS, and what to assume when we COULD NOT
   * FIND OUT, are different questions with opposite safe answers. These four
   * assertions are what makes merging them red instead of silent.
   */
  is(DEFAULT_CAMPAIGN_REPEAT.enabled === true, 'a new campaign must repeat by default — the owner asked for it in those words');
  is(REPEAT_WHEN_UNKNOWN.enabled === false, 'and not knowing must still mean "never twice", whatever that default becomes');
  is(
    DEFAULT_CAMPAIGN_REPEAT.enabled !== REPEAT_WHEN_UNKNOWN.enabled,
    'the owner\u2019s default and the engine\u2019s fallback must not be the same value: one constant for both is how a UI default becomes a publishing permission',
  );
  eq(REPEAT_WHEN_UNKNOWN.minHours, DEFAULT_CAMPAIGN_REPEAT.minHours, 'the WINDOW is the same either way — only whether a repeat happens at all differs');

  /*
   * AND THE DATABASE MUST AGREE, or the owner's default is a label on a screen.
   *
   * readRepeat() is strict: only a stored `true` is on. That is deliberate —
   * see the comment on it — and it means the owner's default has to be carried
   * by the DATA, not by a loose read. v31 is where that happens: the column's
   * default becomes true, and every ACTIVE campaign still on the old false is
   * switched on. Without the migration the constant above is a promise nothing
   * keeps; without this check the two can drift and nobody finds out.
   */
  const v31 = readFileSync(new URL('../../supabase/social-schema-v31.sql', import.meta.url), 'utf8');
  const latestSql = readFileSync(new URL('../../supabase/social-latest.sql', import.meta.url), 'utf8');
  for (const [where, sql] of [['v31', v31], ['social-latest.sql', latestSql]] as const) {
    is(
      /alter column repeat_enabled set default true/.test(sql),
      `${where} must set the column default to true, or a new campaign is created off while DEFAULT_CAMPAIGN_REPEAT says on`,
    );
    is(
      /set repeat_enabled = true[\s\S]{0,80}where repeat_enabled = false[\s\S]{0,60}and status = 'active'/.test(sql),
      `${where} must switch the ACTIVE campaigns on — before v31 a stored false meant either "he pressed the switch" or "nobody ever chose", and only the data can tell them apart`,
    );
    is(
      !/set repeat_enabled = false/.test(sql),
      `${where} must not switch anything OFF — no migration may undo the owner's own choice`,
    );
  }
  /* And paused or archived campaigns are deliberately NOT touched: a round he
     stopped keeps the fact that it was not repeating. */
  is(
    /status = 'active'/.test(v31) && !/status in \(/.test(v31),
    'v31 must touch active campaigns only, so a paused round keeps what the owner left it as',
  );

  /*
   * THE FLOOR IS ENFORCED ON THE WAY IN AND ON THE WAY OUT.
   *
   * Under twelve hours is not "daily": it is the same advertisement reaching
   * the same group twice in one publishing morning, which is the shape that
   * gets an account restricted fastest. The database has the same check — this
   * is the half that keeps a bad value from ever being sent.
   */
  /* With the default floor now 0 — the owner removed it, four times, in
     writing — a stored hour reads back as the hour. An account that sets a
     floor still has it respected, which is the line below. */
  eq(readRepeat({ repeat_min_hours: 1 } as never).minHours, 1, 'with no floor, a stored hour reads back as it was stored');
  eq(readRepeat({ repeat_min_hours: 1 } as never, 12).minHours, 12, 'and an account that keeps a floor of twelve still raises it');
  eq(readRepeat({ repeat_min_hours: 0 } as never).minHours, MIN_REPEAT_HOURS, 'and so is zero');
  eq(readRepeat({ repeat_min_hours: -5 } as never).minHours, MIN_REPEAT_HOURS, 'and a negative cannot go below the floor, whatever the floor is');
  eq(readRepeat({ repeat_min_hours: 9999 } as never).minHours, MAX_REPEAT_HOURS, 'and a week is the ceiling');
  eq(readRepeat({ repeat_min_hours: 'x' } as never).minHours, DEFAULT_CAMPAIGN_REPEAT.minHours, 'and nonsense falls back to the default');
  eq(repeatColumns({ enabled: true, minHours: 2 }).repeat_min_hours, 2, 'with no floor a write stores what was asked for');
  eq(repeatColumns({ enabled: true, minHours: 2 }, 12).repeat_min_hours, 12, 'and a write is clamped to the floor too, not only a read, when there is one');
  eq(repeatColumns({ enabled: true, minHours: 20 }), { repeat_enabled: true, repeat_min_hours: 20 }, 'a legal value survives the round trip');
  /*
   * 20 AND NOT 24, and this is the arithmetic behind that choice: a round that
   * opens at 08:00 and takes four hours ends at 12:00, so a 24-hour rule holds
   * tomorrow's 08:00 row until noon, and the day after until 16:00 — walking
   * the round later every day until it falls out of the window and stops.
   */
  is(DEFAULT_CAMPAIGN_REPEAT.minHours < 24, 'the default interval is under a day, so a daily round keeps its hour');
  is(DEFAULT_CAMPAIGN_REPEAT.minHours >= MIN_REPEAT_HOURS, 'and is not under the floor');
}

/* ──────────── 10. a capped read, and the owner's own pause ─────────────── */
{
  const now = at('2026-10-06T10:12');
  /*
   * A CAPPED READ MAKES A ROUND LOOK MORE FINISHED THAN IT IS, in client.ts's
   * own words: campaignStates() reads ordered by scheduled_at ascending and
   * cuts at the ceiling, so what it drops is the rows that have not happened.
   * Every answer below 'due' is derived from that count, and all of them lean
   * the same way — so on a big enough round the card would announce "הסבב
   * הסתיים · אין פרסום מתוזמן" over a round still publishing.
   */
  eq(scheduleReadout(ref, st('completed', null, { truncated: true }), now), { kind: 'partial' }, 'a capped read may NOT claim the round ended');
  eq(scheduleReadout(ref, st('not_started', null, { truncated: true }), now), { kind: 'partial' }, 'nor may it answer from a count it does not have');
  /*
   * AND A ROW WAITING ON A PERSON DOES NOT RESCUE IT.
   *
   * This used to return `{ kind: 'manual', waiting: 7 }` — the argument being
   * that p.manual counts rows we can SEE, so a cap can only make it smaller
   * and naming them was a safe under-promise. The flaw was in the question:
   * this module answers WHEN THE NEXT PUBLICATION GOES OUT, and a frozen row
   * is not an answer to it at any count. With the read capped, the honest
   * answer about the clock is that there is none. The rows themselves are
   * still drawn — as a dim line beside this answer, from the count the card
   * is handed directly (NextPublication's `waiting` prop).
   */
  eq(
    scheduleReadout(ref, st('needs_attention', null, { truncated: true, manual: 7 }), now),
    { kind: 'partial' },
    'a capped read says it cannot answer — the waiting rows were never the answer',
  );
  /*
   * AND THE REORDER STOPS THERE. With nothing waiting on a person, a capped
   * read still may not fall through to a window answer — those genuinely
   * depend on "is anything left", which is the count the cap destroyed.
   */
  eq(
    scheduleReadout(ref, st('completed', null, { truncated: true, manual: 0 }), now),
    { kind: 'partial' },
    'with nobody waiting, a capped read still answers nothing rather than a window',
  );
  /*
   * BUT A ROW IT CAN SEE IS A FACT, and nothing a cap drops makes it false.
   * Disabling the whole function on a capped read would throw away the one
   * answer that survives it.
   */
  const due = scheduleReadout(ref, st('running', at('2026-10-06T10:20').toISOString(), { truncated: true }), now);
  eq(due, { kind: 'due', at: at('2026-10-06T10:20').toISOString() }, 'a queued row survives a capped read');

  /*
   * AND THE OWNER'S OWN PAUSE. rules.ts hands every row of a paused round
   * straight back and pushes it forward again on each poll, so the stored
   * instant is not when it publishes — nothing publishes until he resumes. The
   * card printing it was a countdown to a moment that arrives and passes with
   * the queue untouched: the same fault as the 22:00, and harder to see,
   * because the time it shows is real and merely never happens.
   */
  /*
   * IT NAMES THE PLANNED MINUTE AND NOTHING ELSE. The brief asks for it by
   * name — "יש להציג את המועד המתוכנן לצד סטטוס מושהה, בלי להציג אותו כפרסום
   * שעומד להתבצע" — and the kind is what keeps the two apart: <NextPublication>
   * draws no countdown and no "הפרסום הבא" framing over a 'paused'.
   */
  eq(
    scheduleReadout(ref, st('paused', at('2026-10-06T10:20').toISOString()), now),
    { kind: 'paused', at: at('2026-10-06T10:20').toISOString() },
    'a paused round names the minute it is PLANNED for, never a minute it will publish at',
  );
  eq(
    scheduleReadout(off, st('paused', at('2026-10-06T10:20').toISOString()), now),
    { kind: 'paused', at: at('2026-10-06T10:20').toISOString() },
    'with the schedule off too — the pause is what holds it',
  );
  eq(scheduleReadout(ref, st('paused', null, { truncated: true }), now), { kind: 'paused', at: null }, 'and a capped read with nothing queued has no plan to name');
}

/* ──────────── 11. THE OTHER GAP — the account-wide one ─────────────────── */
{
  /*
   * "הפרש בין פוסטים: כל דקה · הבא בתור: היום, 10:13" — over an engine that
   * would not publish before 11:17.
   *
   * The campaign's gap is not the only floor. rules.ts:410-412 measures a
   * SECOND interval against the most recent publication of the WHOLE ACCOUNT —
   * limits.minGapMinutes, plus browser.groupMinGapMinutes for a group, 45 + 20
   * by default — and holds the row for whichever of the two is later. Nothing
   * in campaign-schedule.ts has ever heard of it, so the card printed the
   * smaller one.
   *
   * AND IT DOES NOT CORRECT ITSELF. worker/social-worker.ts:738-745: when that
   * gate is shut and the wait is longer than PREP_LEAD_MS the tick claims
   * nothing at all — rules.ts never runs, no deferral is written, and the
   * stored instant stays put. So the wrong minute is not on screen for one
   * poll; it is there for the whole gap.
   */
  const now = at('2026-10-07T10:12');
  const minute: CampaignSchedule = { ...ref, gapSeconds: 60 };
  const defaults = { minGapMinutes: 45, groupMinGapMinutes: 20, lastPublishedAt: at('2026-10-07T10:12').toISOString() };

  /* What the card said before: the campaign's minute, and nothing else. */
  eq(
    scheduleReadout(minute, st('running', at('2026-10-07T10:13').toISOString()), now, REPEAT_WHEN_UNKNOWN),
    { kind: 'due', at: at('2026-10-07T10:13').toISOString() },
    'without the account rule the card prints the campaign gap alone — the old answer',
  );
  /* What the engine will actually do: 10:12 + 65 minutes. */
  eq(
    scheduleReadout(minute, st('running', at('2026-10-07T10:13').toISOString()), now, REPEAT_WHEN_UNKNOWN, defaults),
    { kind: 'due', at: at('2026-10-07T11:17').toISOString() },
    'THE OWNER\'S "כל דקה": the account-wide floor is 65 minutes and the card must say so',
  );

  /* A PAGE IS NOT A GROUP. The surcharge is applied exactly where rules.ts
     applies it, so a page waits 45 minutes and not 65. */
  eq(
    scheduleReadout(minute, st('running', at('2026-10-07T10:13').toISOString(), { channel: 'facebook_page' }), now, REPEAT_WHEN_UNKNOWN, defaults),
    { kind: 'due', at: at('2026-10-07T10:57').toISOString() },
    'a page target carries limits.minGapMinutes without the group surcharge',
  );
  /* An unknown channel takes the plain floor rather than the larger one:
     guessing upwards would hold a publication behind a rule that may not
     govern it. */
  eq(
    scheduleReadout(minute, st('running', at('2026-10-07T10:13').toISOString(), { channel: '' }), now, REPEAT_WHEN_UNKNOWN, defaults),
    { kind: 'due', at: at('2026-10-07T10:57').toISOString() },
    'an unknown channel is not assumed to be a group',
  );

  /* THE LATER OF THE TWO, NOT THE ACCOUNT ONE. A campaign gap of three hours
     outranks a 65-minute account floor — the engine takes the max and so must
     the card. */
  const slow: CampaignSchedule = { ...ref, gapSeconds: 1800 };
  const r = scheduleReadout(slow, st('running', at('2026-10-07T13:00').toISOString()), now, REPEAT_WHEN_UNKNOWN, defaults);
  eq(r, { kind: 'due', at: at('2026-10-07T13:00').toISOString() }, 'a stored instant beyond both floors is left alone');

  /*
   * AND THE WINDOW STILL APPLIES TO IT. An instant pushed past the day's end
   * by the account gap has to roll to the next chosen day, exactly as it would
   * for any other reason — which is why the floor is folded into `from` rather
   * than maxed in afterwards. The edge is midnight now, so the publication
   * that proves it is one at twenty to midnight with 65 minutes to wait.
   */
  const late = {
    minGapMinutes: 45,
    groupMinGapMinutes: 20,
    lastPublishedAt: at('2026-10-07T23:30').toISOString(),
  };
  eq(
    scheduleReadout(minute, st('running', at('2026-10-07T23:35').toISOString()), at('2026-10-07T23:35'), REPEAT_WHEN_UNKNOWN, late),
    { kind: 'due', at: at('2026-10-08T08:00').toISOString() },
    'an account floor past the end of the day rolls to the next chosen day, it does not land at 00:35',
  );

  /* NOTHING PUBLISHED YET — no floor at all, and certainly not one invented
     out of an epoch. A database that has never published must not have every
     card's instant pushed forward by an hour. */
  eq(
    scheduleReadout(minute, st('running', at('2026-10-07T10:13').toISOString()), now, REPEAT_WHEN_UNKNOWN, { ...defaults, lastPublishedAt: null }),
    { kind: 'due', at: at('2026-10-07T10:13').toISOString() },
    'an account that has never published imposes no floor');
  eq(
    scheduleReadout(minute, st('running', at('2026-10-07T10:13').toISOString()), now, REPEAT_WHEN_UNKNOWN, { ...defaults, minGapMinutes: 0, groupMinGapMinutes: 0 }),
    { kind: 'due', at: at('2026-10-07T10:13').toISOString() },
    'and neither does a gap of zero');

  /*
   * AND A LAST-PUBLISHED THAT CANNOT BE PARSED MUST NOT POISON THE ANSWER.
   * `Math.max(anything, NaN)` is NaN, and a NaN milliseconds reaches the card
   * as "Invalid Date" — a strip that has spent three versions learning not to
   * print a wrong time would print no time at all, which is worse. The column
   * is a timestamp and should never be garbage; "should never" is exactly the
   * assumption this file exists to stop relying on.
   */
  eq(
    scheduleReadout(minute, st('running', at('2026-10-07T10:13').toISOString()), now, REPEAT_WHEN_UNKNOWN, { ...defaults, lastPublishedAt: 'not-a-date' }),
    { kind: 'due', at: at('2026-10-07T10:13').toISOString() },
    'an unparseable last-publication imposes no floor rather than an invalid one',
  );

  /* WITH THE CAMPAIGN SCHEDULE OFF IT STILL APPLIES. The window is what the
     switch turns off; the account rule is a different rule and the engine
     enforces it either way. */
  eq(
    scheduleReadout(off, st('running', at('2026-10-07T10:13').toISOString()), now, REPEAT_WHEN_UNKNOWN, defaults),
    { kind: 'due', at: at('2026-10-07T11:17').toISOString() },
    'the account floor is not the campaign window and does not switch off with it',
  );
  /* And with no schedule at all. */
  eq(
    scheduleReadout(null, st('running', at('2026-10-07T10:13').toISOString()), now, REPEAT_WHEN_UNKNOWN, defaults),
    { kind: 'due', at: at('2026-10-07T11:17').toISOString() },
    'nor with a campaign that has no schedule',
  );
}

/* ──────────── 12. CHZARA stays in step with the hours on the card ──────── */
{
  /*
   * THE WEEKLY ROW IS BUILT FROM THE DAYS AND THE START HOUR, at the moment
   * the switch is flipped — so changing the window afterwards has to re-arm it.
   *
   * Without that, the card reads "08:00 – 22:00" while the round it opens by
   * itself still fires at 13:30: the engine doing one thing and the screen
   * saying another, which is this file's whole subject wearing a different hat.
   * It is a wiring claim rather than an arithmetic one, so it is pinned on the
   * two screens that own the wiring — on comment-stripped source, so the
   * paragraph above cannot satisfy it.
   */
  const code = (f: string) =>
    readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:])\/\/.*$/gm, '$1 ');
  for (const f of ['src/app/social/page.tsx', 'src/app/social/campaigns/page.tsx']) {
    const src = code(f);
    /* Matched on the CLAIM, not on one statement's shape. This used to pin the
       exact one-liner `if (repeat.enabled) await setCampaignRepeat(...)`, and
       it broke the day the call grew a body — the re-arm now reads its result
       so the screen can say when it armed nothing. The claim is unchanged: the
       re-arm happens on a schedule change, and only when the repeat is on. */
    is(
      /if \(repeat\.enabled\)[\s\S]{0,200}setCampaignRepeat\(campaign, repeat, next[^)]*\)/.test(src),
      `${f} re-arms the daily repeat when the hours change`,
    );
    /* AND IT SAYS SO WHEN IT COULD NOT. A round that has never gone out has no
       group list to repeat, so the re-arm does nothing — silently, until this.
       That silence is what cost him a Saturday evening. */
    is(/if \(!armedNow\.armed\)/.test(src), `${f} tells him on the spot when the re-arm armed nothing`);
    /* ONLY when it is on. Arming a weekly row from a change of hours would
       turn an edit into a recurrence he never asked for. */
    is(/const repeat = readRepeat\(campaign/.test(src), `${f} reads the repeat before deciding to, rather than assuming`);
  }
  /*
   * AND "סיים את הסבב ואפס את המונה" SAYS THAT IT ALSO SWITCHES OFF THE REPEAT.
   *
   * stopCampaign() deactivates every schedule row of the round's posts, and
   * CHZARA's recurrence is one of those rows — rightly, because a round that
   * reopened itself tomorrow would mean "stop" did not stop. But the button is
   * labelled as a counter reset, so an owner reaching for a tidier number would
   * have switched off the feature he had just turned on and found out the next
   * morning, when nothing published. The behaviour is right; the words were
   * missing.
   */
  const dash = code('src/app/social/page.tsx');
  is(/גם החזרה היומית תכבה/.test(dash), 'ending a round warns that the daily repeat goes with it');
  is(/repeats \? ' שימו לב/.test(dash), 'and only when there is a repeat to lose — a warning about a feature he is not using is noise');
  is(/readRepeat\(run\.campaign\)\.enabled/.test(dash), 'and the warning is driven by the campaign row, not by a guess');
  const client2 = code('src/lib/social/client.ts');
  is(/from\('social_schedules'\)\.update\(\{ active: false \}\)\.in\('post_id', postIds\)/.test(client2), 'because stopping a round really does deactivate its schedules');

  /* And the one place that builds the weekly plan still builds it from both. */
  const client = code('src/lib/social/client.ts');
  /*
   * THE PLAN IS NO LONGER ONE OCCASION PER DAY, and that is the סבבים ביום
   * feature rather than a regression: weekly[day] is now the window's opening
   * hour PLUS whatever extra rounds the campaign carries. The intent of this
   * assertion is unchanged — the plan is built from the campaign's own hours
   * and from nothing else — so it is pinned on the shared builder, and
   * worker/test/rounds.test.ts owns what the builder produces, including the
   * case this line used to cover: no extra rounds, exactly one occasion.
   */
  /* Two arguments since 11.12.2026 — the schedule, and the days ONE post of
     the round was assigned. The claim is unchanged: one builder, never an
     inline copy of the arithmetic. */
  is(/weeklyPlanFor\(schedule,/.test(client), 'the weekly plan must be built from the campaign’s own hours through the one shared builder');
  /* ── 12.12.2026 ── and the list it walks is the one the SCREEN shows, but only
     where a post narrows it. Reading the stored list raw is how a ש׳ ticked on a
     round that publishes every day armed a post for no day at all; resolving it
     unconditionally would hand every existing round new days by deployment. */
  is(
    /const days = allowed \? shownSchedule\(schedule\)\.days : schedule\.days;/.test(code('src/lib/social/campaign-schedule.ts')),
    'the days are resolved through shownSchedule() when a post narrows them, and left exactly as stored when none does',
  );
  /* THE HOUR IS NOT RESOLVED WITH THEM. shownSchedule() answers midnight for an
     unlimited round, and that hour is the only one the plan has. */
  is(
    /const starts = roundStarts\(schedule, \[\]\);/.test(code('src/lib/social/campaign-schedule.ts')),
    'and the hour still comes from the schedule as stored — resolving it would move every such post to midnight',
  );
  is(
    /for \(const day of days\) \{\s*\n\s*if \(allowed && !allowed\.has\(day\)\) continue;\s*\n\s*weekly\[String\(day\)\] = \[\.\.\.starts\];/.test(code('src/lib/social/campaign-schedule.ts')),
    'and that builder still writes one entry per CHOSEN day — a plan for a day the owner did not pick is a publication he did not ask for',
  );
}

/* ──────────── 13. and no component may do this arithmetic itself ───────── */
{
  /*
   * THE INVARIANT THAT KEEPS IT FIXED. Two cards each held a copy of the
   * derivation and drifted apart; the module is only a cure if it is the ONLY
   * caller. Checked on comment-stripped source, so the prose above cannot
   * satisfy it.
   */
  const code = (f: string) =>
    readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/(^|[^:])\/\/.*$/gm, '$1 ');
  for (const f of [
    'src/components/social/LiveCampaignHero.tsx',
    'src/components/social/CampaignScheduleBoard.tsx',
    'src/components/social/CampaignCard.tsx',
    'src/components/social/NextPublication.tsx',
  ]) {
    is(!/nextPublishAt\(|nextAllowedAt\(|windowClosesAt\(/.test(code(f)), `${f} computes no publishing instant of its own`);
    /* The board takes the decision as a prop rather than making the call, so
       the shared claim is the IMPORT: every one of the four speaks this
       module's language and none of them invents its own. */
    is(/from '@\/lib\/social\/schedule-readout'/.test(code(f)), `${f} speaks the one module that does`);
  }

  /*
   * AND THERE IS NOW ONE BLOCK, NOT TWO VERSIONS OF ONE.
   *
   * "בעבר היו פערים בין השעות שהוצגו בכרטיס הקמפיין לבין השעות שהופיעו במסך
   *  ממתינים. אסור שהתקלה הזאת תחזור."
   *
   * The INSTANT was already shared — both cards read a ScheduleReadout — but
   * the sentences around it were not, so a state added to one of them reached
   * the other only when somebody remembered. Both now render the same
   * component, and neither spells its own copy of its sentences.
   */
  const nextPub = code('src/components/social/NextPublication.tsx');
  for (const [f, src] of [
    ['src/components/social/CampaignScheduleBoard.tsx', code('src/components/social/CampaignScheduleBoard.tsx')],
    ['src/components/social/CampaignSchedulePanel.tsx', code('src/components/social/CampaignSchedulePanel.tsx')],
  ] as const) {
    is(/<NextPublication/.test(src), `${f} draws the shared block`);
    for (const sentence of ['אין פרסומים מתוזמנים', 'לא נבחר יום פרסום', 'הסבב הסתיים']) {
      is(!src.includes(sentence), `${f} spells "${sentence}" itself instead of letting the shared block say it`);
    }
  }
  for (const sentence of ['אין פרסומים מתוזמנים', 'לא נבחר יום פרסום', 'הסבב הסתיים']) {
    is(nextPub.includes(sentence), `the shared block is where "${sentence}" lives`);
  }
}

/* ──────── 14. THE CARD AND THE "ממתינים" LIST, ON ONE ROW ───────────────
 *
 * "הפרסום הבא זהה לזה שמופיע במסך ממתינים."
 *
 * Both are now asked, for the same row, under the same gates, and the two
 * answers are compared rather than argued about. This is the test that would
 * have caught the fault the owner reported: the card said 08:00 while the list
 * said "באיחור" about every one of 217 rows, because one read the schedule and
 * the other rendered `scheduled_at` out of the column.
 * ------------------------------------------------------------------------ */
{
  const spacing: AccountSpacing = { minGapMinutes: 45, groupMinGapMinutes: 20, lastPublishedAt: at('2026-10-06T09:40').toISOString() };
  /* Four instants that each take a different path through the gates: inside
     the window, before it opens, after the day ends, and one already past. */
  for (const stamp of ['2026-10-06T10:20', '2026-10-06T07:30', '2026-10-07T02:00', '2026-10-06T09:00']) {
    const now = at('2026-10-06T10:12');
    const iso = at(stamp).toISOString();
    /* What the CARD prints. */
    const card = scheduleReadout(ref, st('running', iso), now, REPEAT_WHEN_UNKNOWN, spacing);
    /* What the "ממתינים" LIST prints for the same row — projectQueue, which
       is what src/app/social/page.tsx hands to <Timeline projected=…>. */
    const list = projectQueue(
      /* A GROUP ROW, because that is what the card's state says it is
         (`nextChannel: 'facebook_group'`) — and the account floor carries a
         surcharge for groups and not for anything else. Handing the list a
         channel-less row would compare 45 minutes against 65 and call the
         difference a bug in the code rather than in the fixture. */
      [{ id: 'r1', status: 'scheduled', scheduled_at: iso, campaign_id: 'c1', post_id: null, target_id: 't1', published_at: null, target: { channel: 'facebook_group' } } as never],
      { now, gates: { c1: { schedule: ref, lastPublishedAt: null } }, spacing },
    );
    eq(
      card.kind === 'due' ? card.at : null,
      list.get('r1') ?? null,
      `${stamp}: the card and the waiting list name different instants for ONE row`,
    );
  }

  /*
   * AND THE CAMPAIGN'S OWN GAP IS MEASURED FROM THE SAME PUBLICATION.
   *
   * The dashboard builds the list's gates from `state.lastPublishedAt` — the
   * v27 view's lifetime max() — and this card used to read `state.done`, a
   * capped and TODAY-SCOPED preview. A row stamped yesterday and published
   * today is in one and not the other, and then the two screens promise two
   * different minutes for one row. `done` is deliberately left EMPTY here, so
   * a readout that ignored `lastPublishedAt` would answer 10:20 and fail.
   */
  const slow: CampaignSchedule = { ...ref, gapSeconds: 1800 };
  const lastPublished = at('2026-10-06T10:05').toISOString();
  const now = at('2026-10-06T10:12');
  const iso = at('2026-10-06T10:20').toISOString();
  const card = scheduleReadout(
    slow,
    { ...(st('running', iso) as object), lastPublishedAt: lastPublished } as never,
    now,
    REPEAT_WHEN_UNKNOWN,
    { minGapMinutes: 0, groupMinGapMinutes: 0, lastPublishedAt: null },
  );
  const list = projectQueue(
    [{ id: 'r1', status: 'scheduled', scheduled_at: iso, campaign_id: 'c1', post_id: null, target_id: 't1', published_at: null, target: { channel: 'facebook_group' } } as never],
    { now, gates: { c1: { schedule: slow, lastPublishedAt: lastPublished } }, spacing: { minGapMinutes: 0, groupMinGapMinutes: 0, lastPublishedAt: null } },
  );
  eq(card.kind === 'due' ? card.at : null, at('2026-10-06T10:35').toISOString(), 'the card waits out the campaign gap from the round’s own last publication');
  eq(card.kind === 'due' ? card.at : null, list.get('r1') ?? null, 'AND THE WAITING LIST AGREES — one row, one gap, one instant');
}

/* ──────── 15. HIS SCREEN AT 03:10 ON A SATURDAY ────────────────────────
 *
 * "למה הוא לא מראה מתי אמור לצאת הפרסום הבא ורושם הסבב לא הושק"
 *
 * One card, three sentences, two of them false:
 *
 *     סבב פרסום            טרם התחיל        ← the badge
 *     התחיל לפני 12 ימים                    ← directly under it
 *     0 / 0 טופלו היום · אין פרסומים מתוכננים
 *     הפרסום הבא: הסבב עוד לא הושק
 *                 הוסיפו פוסט, בחרו קבוצות ושלחו
 *
 * THE ROUND WAS TWELVE DAYS INTO PUBLISHING. It repeats daily on
 * Sunday–Thursday from 11:00, and the day he was looking at was a SATURDAY —
 * a day the schedule does not permit, so nothing was scheduled for it. Every
 * number on the card is today's (CampaignState.todayOnly), so today's total
 * was 0, and three separate readers turned that into "this round has never
 * been launched":
 *
 *   resolveState()  `!total` → 'not_started'  → the badge
 *   neverLaunched   state + total             → the block's sentence
 *   the block       no instant to name        → no hour anywhere
 *
 * Built here through campaignState() from the counts, exactly as
 * campaignStates() builds it, so the whole chain is under test and not just
 * its last link.
 * --------------------------------------------------------------------- */
{
  /* Sunday–Thursday from 11:00 — the schedule in his screenshot. */
  const his: CampaignSchedule = { enabled: true, days: [0, 1, 2, 3, 4], start: '11:00', gapSeconds: 30 };
  const saturday = at('2026-10-17T03:10');
  const state = campaignState([], { id: 'c1', status: 'active' } as never, {
    todayOnly: true,
    counts: {
      /* Nothing scheduled today: it is a Saturday. */
      progress: {},
      everPublished: 7522,
      startedAt: at('2026-10-05T11:00').toISOString(),
      lastPublishedAt: at('2026-10-15T23:00').toISOString(),
    },
  });

  eq(state.progress.total, 0, 'today holds no rows at all — the day is not a publishing day');
  is(!neverLaunched(state), 'A ROUND TWELVE DAYS INTO PUBLISHING HAS BEEN LAUNCHED, whatever today\u2019s counter says');
  eq(state.state, 'completed', 'and its badge is not "טרם התחיל" over a line reading "התחיל לפני 12 ימים"');

  const r = scheduleReadout(his, state, saturday, { enabled: true, minHours: 20 });
  eq(r.kind, 'ended', 'the round has nothing left today');
  is(r.kind === 'ended' && r.repeats, 'the daily repeat will open the next one');
  eq(
    r.kind === 'ended' ? r.opens : null,
    at('2026-10-18T11:00').toISOString(),
    'AND THE CARD CAN NOW NAME THE HOUR — Sunday at 11:00, which is what he was asking for',
  );

  /*
   * ─── AND THE SAME SATURDAY WITH THE QUEUE ALREADY FULL ────────────────
   *
   * The dangerous half of this fix. His dashboard banner read "209 פרסומים
   * ממתינים בתור" over a card that said nothing was planned — because a
   * repeating round's counts are TODAY'S and the rows were stamped for Sunday.
   * Teaching resolveState() to call that empty day 'completed' would, on its
   * own, have put "הסבב הסתיים" on a card with two hundred rows waiting: a
   * worse sentence than the one being fixed.
   *
   * So a row we can SEE outranks a count that is scoped to one day. `nextAt`
   * reads the open rows, which carry no date filter.
   */
  const queued = campaignState([], { id: 'c3', status: 'active' } as never, {
    todayOnly: true,
    counts: {
      progress: {},
      everPublished: 7522,
      startedAt: at('2026-10-05T11:00').toISOString(),
      lastPublishedAt: at('2026-10-15T23:00').toISOString(),
    },
  });
  /* The 209 rows are stamped for Sunday morning; `nextAt` is the soonest. */
  const withRow = { ...queued, nextAt: at('2026-10-18T11:00').toISOString() } as CampaignState;
  const q = scheduleReadout(his, withRow, saturday, { enabled: true, minHours: 20 });
  eq(q.kind, 'due', 'A QUEUED ROW OUTRANKS A DAY THAT HAPPENS TO BE EMPTY — "הסבב הסתיים" over 209 waiting rows is not an under-promise');
  eq(q.kind === 'due' ? q.at : null, at('2026-10-18T11:00').toISOString(), 'and the instant is the row\u2019s own');

  /*
   * A ROUND HE STOPPED KEEPS THE OLD ORDER, and must. rules.ts hands every row
   * of a stopped round straight back, so its queued rows are real rows that
   * will not go out — the one case where naming their instant is the promise
   * this module exists to prevent.
   */
  const halted = scheduleReadout(his, { ...withRow, state: 'stopped' } as CampaignState, saturday, { enabled: true, minHours: 20 });
  eq(halted.kind, 'ended', 'a stopped round with rows in its queue still says it was stopped');
  is(halted.kind === 'ended' && halted.stopped, 'and says which of the two endings it was');

  /* The same round with no history is still the round the sentence is for. */
  const fresh = campaignState([], { id: 'c2', status: 'active' } as never, {
    todayOnly: true,
    counts: { progress: {}, everPublished: 0, startedAt: null, lastPublishedAt: null },
  });
  is(neverLaunched(fresh), 'while a round that really has never gone out is still told so');
  eq(fresh.state, 'not_started', 'and still reads "טרם התחיל"');
}

console.log(`schedule readout OK — ${checks} assertions over every state, both clock changes, and the no-second-mechanism rule`);
