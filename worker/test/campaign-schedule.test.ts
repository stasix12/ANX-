import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_CAMPAIGN_SCHEDULE,
  GAP_CHOICES,
  MAX_GAP_SECONDS,
  MIN_GAP_SECONDS,
  gapChoiceLabel,
  gapMinutesFor,
  TIME_CHOICES,
  WEEKDAY_SHORT,
  dayRelativeHe,
  daysLabel,
  isAllowedAt,
  nextAllowedAt,
  nextPublishAt,
  readSchedule,
  windowClosesAt,
  scheduleColumns,
  scheduleSummary,
  type CampaignSchedule,
  EVERY_DAY,
  DAY_OPENS,
  shownSchedule,
  fromShown,
  publishesAlways,
  limitsNothing,
} from '../../src/lib/social/campaign-schedule';
import { PACE_PROFILES } from '../../src/lib/social/rules';

/**
 * "תזמון פרסום" — THE ENGINE HALF, which is the half that can lose a
 * publication.
 *
 * The panel on the card is a picture of five values. What those five values DO
 * is decided here and in rules.ts, and there are exactly two ways this feature
 * can go wrong for the owner, both of them silent:
 *
 *   IT PUBLISHES WHEN HE SAID NOT TO. A post lands in forty groups at 02:00
 *   under his own name. There is no undo for that.
 *
 *   IT NEVER PUBLISHES AGAIN. A window the arithmetic can never satisfy — an
 *   end before its start, a day index that is not a day, a gap of zero — and
 *   the queue simply stops, with every card still saying "רץ".
 *
 * So most of what follows is about the edges: the instant the window opens,
 * the instant it closes, the day after the last chosen one, the week after
 * that, and the two days a year the clock moves.
 *
 * AND ONE RULE ABOVE ALL THE OTHERS: "אין לאפס את התור. אין להתחיל את הקמפיין
 * מחדש. יש להמשיך מאותו מקום." A publication outside the window is DEFERRED,
 * never skipped — it keeps its row, its group and its place, and goes out when
 * the window opens. The wiring section at the bottom checks that rules.ts says
 * `defer` and never `skip` on any branch this file reaches.
 *
 *   npx tsx worker/test/campaign-schedule.test.ts
 */

let checks = 0;
const is = (cond: unknown, msg: string) => {
  checks += 1;
  assert.ok(cond, msg);
};
const eq = (a: unknown, b: unknown, msg: string) => {
  checks += 1;
  assert.deepEqual(a, b, msg);
};

/**
 * An instant from an Israeli wall clock, for readable expectations below.
 *
 * THE OFFSET IS WRITTEN OUT, NOT COMPUTED, and that is the point: a helper
 * that asked the module under test where the clock change falls would agree
 * with any bug it had about exactly that. Israel ran on +03:00 (IDT) from
 * 02:00 on Friday 27 March 2026 until 02:00 on Sunday 25 October 2026, and on
 * +02:00 either side of it.
 */
const at = (s: string): Date =>
  new Date(`${s}${s >= '2026-03-27T02:00' && s < '2026-10-25T02:00' ? '+03:00' : '+02:00'}`);
const say = (d: Date | null): string =>
  d === null
    ? 'null'
    : new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

/** The owner's own: Sunday–Thursday, from 08:00, every ten minutes. */
const ref: CampaignSchedule = { enabled: true, days: [0, 1, 2, 3, 4], start: '08:00', gapSeconds: 600 };

/* ------------------------------------------------------------------ *
 * 1. READING A CAMPAIGN ROW. Every value here arrives from Postgres and
 *    three versions of this app may have written it.
 * ------------------------------------------------------------------ */
{
  /*
   * THE ONE THAT MAKES THIS FEATURE SAFE TO SHIP. A campaign that existed
   * before v24, and a database that has not run social-latest.sql, both arrive
   * as a row with none of these columns on it. If that read as "enabled" with
   * default days, every existing round would silently stop publishing outside
   * 08:00–22:00 the moment this deployed — a behaviour change nobody asked for,
   * on rounds that are already running.
   */
  eq(readSchedule({}).enabled, false, 'A CAMPAIGN WITH NO SCHEDULE COLUMNS IS OFF — this is the whole backward-compatibility story');
  eq(readSchedule(null).enabled, false, 'and so is a campaign that could not be read at all');
  eq(readSchedule(undefined).enabled, false, 'and so is one that was never passed');
  eq(readSchedule({ schedule_enabled: undefined }).enabled, false, 'an undefined switch is off, not on');
  eq(readSchedule({ schedule_enabled: 'true' as never }).enabled, false, 'and the string "true" is not a boolean — only true is true');

  /* The values the panel opens on, which are the reference image's own. */
  eq(readSchedule({}).days, [0, 1, 2, 3, 4], 'the default week is Sunday to Thursday');
  eq(readSchedule({}).start, '08:00', 'opening at 08:00');
  eq(readSchedule({}).gapSeconds, 600, 'ten minutes apart');
  /* There is no closing hour to default to any more: "יש להסיר לחלוטין את
     אפשרות שעת הסיום מממשק הכרטיס." */
  eq('end' in readSchedule({}), false, 'AND NO CLOSING HOUR AT ALL — a chosen day runs from `start` to midnight');

  /*
   * EVERY ONE OF THESE WOULD BE A CAMPAIGN THAT NEVER PUBLISHES AGAIN, and
   * none of them would show up as an error anywhere.
   */
  /*
   * RE-POINTED TO SECONDS, NOT DELETED. The gap is stored in seconds since
   * v26 — "תעשה אופציה של 30 40 50 שניות" — and every clamp below is the same
   * claim it always made, in the unit the value now has.
   */
  eq(readSchedule({ schedule_gap_seconds: 0 }).gapSeconds, 600, 'a gap of zero is not a gap — it falls back rather than publishing in a tight loop');
  eq(readSchedule({ schedule_gap_seconds: -5 }).gapSeconds, 600, 'A NEGATIVE GAP WOULD PUT EVERY PUBLICATION IN THE PAST, on every claim, for ever');
  eq(readSchedule({ schedule_gap_seconds: 10 }).gapSeconds, MIN_GAP_SECONDS, 'ten seconds is below the floor the panel offers');
  eq(readSchedule({ schedule_gap_seconds: 99999 }).gapSeconds, MAX_GAP_SECONDS, 'and 99999 seconds is past the top of it');
  eq(readSchedule({ schedule_gap_seconds: 45.6 as never }).gapSeconds, 46, 'a fractional gap rounds rather than producing fractional instants');
  eq(readSchedule({ schedule_gap_seconds: NaN as never, schedule_gap_minutes: 7 }).gapSeconds, 420, 'a NaN in seconds falls back to the minutes beside it');

  /*
   * A DATABASE THAT HAS NOT RUN v26 YET. The column simply is not there, so
   * every campaign arrives with minutes and no seconds. Reading the minutes
   * is what keeps a dashboard that is ahead of its database working as it
   * did — rather than silently resetting every campaign in the account to
   * the ten-minute default, which is what Number(undefined) would do.
   */
  eq(readSchedule({ schedule_gap_minutes: 3 }).gapSeconds, 180, 'before the migration, the minutes column still decides');
  eq(readSchedule({ schedule_gap_minutes: 30 }).gapSeconds, 1800, 'including at the top of its old range');

  eq(readSchedule({ schedule_start: '25:00' }).start, '08:00', 'there is no 25 o’clock');
  eq(readSchedule({ schedule_start: '08:70' }).start, '08:00', 'nor a 70th minute');
  eq(readSchedule({ schedule_start: 'morning' as never }).start, '08:00', 'nor a word');
  eq(readSchedule({ schedule_start: '8:30' }).start, '08:30', 'but a single-digit hour is a real time and is kept, padded');

  /*
   * ─── THE COLUMN IS IGNORED, AND IT IS NOT TOUCHED ────────────────────
   *
   * `schedule_end` is still in the database and still holds whatever each
   * campaign had — "אסור למחוק מידע" — and nothing reads it. Both halves
   * matter and each would be invisible on its own: a read that still honoured
   * it would enforce a 22:00 cut-off the owner can no longer see or change,
   * and a WRITE that blanked it would destroy the only record of what every
   * campaign used to be set to.
   */
  eq('end' in readSchedule({ schedule_end: '22:00' } as never), false, 'a stored closing hour produces no field to read');
  is(
    !Object.keys(scheduleColumns(ref)).includes('schedule_end'),
    'AND SAVING DOES NOT WRITE THE COLUMN — the value already in the row survives untouched',
  );
  /*
   * WHAT THAT MEANS FOR A CAMPAIGN THAT HAD ONE. 22:00 to 08:00 is how a
   * person writes "overnight", and the clamp that used to rewrite it to 23:59
   * is gone with the field it guarded: the day simply runs to midnight now,
   * which is what that clamp was approximating anyway.
   */
  const over = { ...readSchedule({ schedule_start: '22:00', schedule_end: '08:00' } as never), enabled: true, days: [0, 1, 2, 3, 4] };
  const allowed = nextAllowedAt(over, at('2026-10-04T09:00'));
  is(allowed !== null, 'the campaign can still publish');
  is(isAllowedAt(over, new Date(allowed!.getTime() + 5_000)), 'AND FIVE SECONDS PAST THAT INSTANT IS STILL INSIDE THE WINDOW — the defer cushion lands in it rather than past it');
  is(isAllowedAt(over, at('2026-10-04T23:30')), 'and so is half past eleven at night');
  is(isAllowedAt(over, at('2026-10-04T23:59:59')), 'right up to the last second of the day');

  eq(readSchedule({ schedule_days: [9, -1, 3, 3, 1] }).days, [1, 3], 'junk day indices are dropped and the real ones de-duplicated and sorted');
  eq(readSchedule({ schedule_days: [] }).days, [], 'AN EMPTY WEEK IS A REAL CHOICE and is kept — see the branch for it below');
  eq(readSchedule({ schedule_days: 'sunday' as never }).days, [0, 1, 2, 3, 4], 'but a non-array is not a week at all');

  /* Round-trip: what the panel writes is what the next read sees. */
  eq(readSchedule(scheduleColumns(ref)), ref, 'what is written to the row reads back as the same schedule');
}

/* ------------------------------------------------------------------ *
 * 2. THE CHOICES THE PANEL OFFERS.
 * ------------------------------------------------------------------ */
{
  /* "הפרש בין פוסטים חייב להיות ניתן לבחירה בטווח 1–30 דקות. כל מספר שלם בין
     1 ל-30 צריך להיות אפשרי." Every one, not a selection of round numbers. */
  /*
   * RE-POINTED: the list was thirty whole minutes. It is now the three
   * sub-minute steps the owner asked for, then the same thirty minutes —
   * "תעשה אופציה של 30 40 50 שניות בין פוסט לפוסט".
   */
  eq(GAP_CHOICES.length, 33, 'three seconds-steps plus the thirty minutes');
  eq(GAP_CHOICES.slice(0, 4).join(','), '30,40,50,60', 'thirty, forty and fifty seconds come first, then one minute');
  eq(GAP_CHOICES[0], MIN_GAP_SECONDS, 'the list starts exactly at the floor the clamp enforces');
  eq(GAP_CHOICES[GAP_CHOICES.length - 1], MAX_GAP_SECONDS, 'and ends exactly at its ceiling — a choice the clamp would reject is a trap');
  eq(
    GAP_CHOICES.filter((n) => n < MIN_GAP_SECONDS || n > MAX_GAP_SECONDS),
    [],
    'and nothing in between is outside it either',
  );
  eq(gapChoiceLabel(30), '30 שניות', 'a sub-minute step is spelled in seconds');
  eq(gapChoiceLabel(60), 'דקה', 'sixty seconds is a minute, not "60 שניות"');
  eq(gapChoiceLabel(600), '10 דק׳', 'and the minutes read as they always did');
  /* The legacy column beside the seconds rounds UP, never below one: a reader
     that predates v26 must be SLOWER than asked for, never faster. */
  eq(gapMinutesFor(30), 1, 'thirty seconds is written as one minute for an old reader');
  eq(gapMinutesFor(50), 1, 'and so is fifty');
  eq(gapMinutesFor(61), 2, 'and anything over a minute rounds up, never down');
  eq(gapMinutesFor(600), 10, 'a whole number of minutes is itself');
  eq(
    GAP_CHOICES.filter((n, i) => i >= 3 && n !== (i - 2) * 60),
    [],
    'and EVERY whole number in between — "כל מספר שלם בין 1 ל-30 צריך להיות אפשרי"',
  );
  /*
   * ─── THE DROPDOWN THESE WERE DRAWN IN IS GONE (07.11.2026) ───────────────
   *
   * "יש להסיר לחלוטין מהממשק את השדה הישן: הפרש בין פרסומים. אין להשאיר אותו
   * במקום אחר ואין ליצור הגדרה כפולה." The panel's <Pick> over GAP_CHOICES,
   * the quick-publish <select> and the queue tuner's stepper were all deleted
   * and replaced by "מצב פרסום חכם" — three modes, each carrying its own gap.
   *
   * NOT ONE ASSERTION ABOVE IS DELETED, because not one of them was really
   * about a dropdown. They are about the RANGE: the clamp in readSchedule()
   * still rejects anything outside MIN_GAP_SECONDS..MAX_GAP_SECONDS, every
   * campaign row still stores a gap inside it, and "a choice the clamp would
   * reject is a trap" is still the claim — it simply has a new chooser.
   *
   * So the trap claim is re-pointed at the thing that chooses now. Picking a
   * mode calls applyGapFloor(pace.gapSeconds), which THROWS below the floor:
   * a mode whose gap the clamp would reject is a mode that cannot be picked
   * at all, which is the same trap one layer further in.
   */
  eq(PACE_PROFILES.length, 3, 'three publishing modes, which is what the gap dropdown became');
  eq(
    PACE_PROFILES.filter((p) => p.gapSeconds < MIN_GAP_SECONDS || p.gapSeconds > MAX_GAP_SECONDS).map((p) => p.id),
    [],
    'and every one of their gaps is inside the range the clamp enforces — a mode outside it throws on the tap that picks it',
  );
  eq(
    PACE_PROFILES.map((p) => gapChoiceLabel(p.gapSeconds)),
    ['40 שניות', 'דקה וחצי', '2 דק׳'],
    'and each one is spelled by the product\u2019s one spelling of a gap, so the card and the engine cannot name it differently',
  );
  /*
   * AND NO TWO MODES READ THE SAME. gapChoiceLabel() rounded to the nearest
   * minute, which printed the 90-second medium mode and the 120-second slow
   * mode as the same two words. Two settings that read identically is how an
   * owner stops believing the screen.
   */
  eq(
    new Set(PACE_PROFILES.map((p) => gapChoiceLabel(p.gapSeconds))).size,
    PACE_PROFILES.length,
    'three modes, three different spellings — no two of them print the same gap',
  );

  eq(TIME_CHOICES[0], '00:00', 'the clock starts at midnight');
  eq(TIME_CHOICES.at(-1), '23:30', 'and ends at half past eleven');
  is(TIME_CHOICES.every((t) => /^([01]\d|2[0-3]):(00|30)$/.test(t)), 'every time offered is a real 24-hour time — "שעות בפורמט 24 שעות"');
}

/* ------------------------------------------------------------------ *
 * 3. THE WINDOW ITSELF. Sunday 2026-10-04 is a chosen day; Friday the 2nd
 *    and Saturday the 3rd are not.
 * ------------------------------------------------------------------ */
{
  is(isAllowedAt(ref, at('2026-10-04T12:00')), 'midday on a Sunday is inside the window');
  is(isAllowedAt(ref, at('2026-10-04T08:00')), 'AND SO IS THE INSTANT IT OPENS — an exclusive edge here loses the first publication of every day');
  /*
   * THE HOURS THAT USED TO BE SHUT. 22:00 was the close; there is no close
   * before midnight any more, so the evening is open and these three are the
   * whole behavioural change the owner will notice.
   */
  is(isAllowedAt(ref, at('2026-10-04T22:01')), 'A MINUTE PAST TEN AT NIGHT IS NOW INSIDE IT — the closing hour is gone');
  is(isAllowedAt(ref, at('2026-10-04T23:59')), 'and so is the last minute of the day');
  is(!isAllowedAt(ref, at('2026-10-04T07:59')), 'a minute before it opens is not');
  is(!isAllowedAt(ref, at('2026-10-03T23:59')), 'nor the last minute of a Saturday, which is not a chosen day');
  is(!isAllowedAt(ref, at('2026-10-02T12:00')), 'nor midday on a Friday, which is not a chosen day');
  is(isAllowedAt({ ...ref, enabled: false }, at('2026-10-02T03:00')), 'WITH THE SWITCH OFF EVERYTHING IS ALLOWED — the campaign behaves exactly as it did before this existed');
}

/* ------------------------------------------------------------------ *
 * 4. WHERE A PUBLICATION GOES WHEN IT CANNOT GO NOW.
 * ------------------------------------------------------------------ */
{
  eq(nextAllowedAt(ref, at('2026-10-04T12:00'))?.getTime(), at('2026-10-04T12:00').getTime(), 'inside the window, now is the answer — nothing is delayed for its own sake');
  eq(say(nextAllowedAt(ref, at('2026-10-04T06:00'))), say(at('2026-10-04T08:00')), 'before it opens, the publication waits for the opening — not for tomorrow');

  /*
   * THE SENTENCE THE WHOLE FEATURE IS ABOUT: "הקמפיין צריך להמתין אוטומטית
   * ליום הפעילות הבא ולהמשיך משעת ההתחלה שהוגדרה."
   *
   * THE EDGE IS MIDNIGHT NOW. 23:30 on a chosen Sunday is inside the day and
   * is answered with itself; the roll happens where the day does, and lands on
   * the NEXT chosen day's opening hour rather than on the small hours of a day
   * the owner never asked to publish in.
   */
  eq(say(nextAllowedAt(ref, at('2026-10-04T23:30'))), say(at('2026-10-04T23:30')), 'half past eleven on a chosen day is itself — the evening is open');
  eq(say(nextAllowedAt(ref, at('2026-10-05T00:30'))), say(at('2026-10-05T08:00')), 'PAST MIDNIGHT IT IS THE OPENING HOUR, not the next minute — half past twelve is not a publishing hour');
  eq(say(nextAllowedAt(ref, at('2026-10-05T00:00'))), say(at('2026-10-05T08:00')), 'and midnight itself belongs to the new day, not to the one that just ended');

  /* Thursday night is still Thursday, and only once it is over does the
     weekend push the answer to Sunday: Friday and Saturday are not chosen. */
  eq(say(nextAllowedAt(ref, at('2026-10-01T23:00'))), say(at('2026-10-01T23:00')), 'eleven on a Thursday night is Thursday — the day is open to midnight');
  eq(say(nextAllowedAt(ref, at('2026-10-02T00:30'))), say(at('2026-10-04T08:00')), 'HALF AN HOUR LATER IT IS FRIDAY, and the answer jumps the weekend to Sunday morning');
  eq(say(nextAllowedAt(ref, at('2026-10-02T12:00'))), say(at('2026-10-04T08:00')), 'and so does a Friday afternoon');

  /*
   * THE EIGHTH DAY. One chosen day, and this instant is past its closing time:
   * the answer is the same weekday NEXT WEEK. A loop of seven returns null
   * here, and null is read as "this campaign can never publish".
   */
  const sundayOnly: CampaignSchedule = { ...ref, days: [0] };
  eq(say(nextAllowedAt(sundayOnly, at('2026-10-05T00:30'))), say(at('2026-10-11T08:00')), 'ONE CHOSEN DAY, PAST ITS END: next week, and never null');

  /* No day at all: the one input nothing can satisfy, and the caller is told
     so rather than handed an instant it would have to guess about. */
  eq(nextAllowedAt({ ...ref, days: [] }, at('2026-10-04T12:00')), null, 'with no day chosen there is no next instant, and the function says so');

  eq(nextAllowedAt({ ...ref, enabled: false }, at('2026-10-02T03:00'))?.getTime(), at('2026-10-02T03:00').getTime(), 'with the switch off the answer is always "now"');
}

/* ------------------------------------------------------------------ *
 * 5. THE GAP, AND THE WINDOW, TOGETHER — which is what rules.ts calls.
 * ------------------------------------------------------------------ */
{
  eq(
    say(nextPublishAt(ref, at('2026-10-04T12:00'), at('2026-10-04T11:55'))),
    say(at('2026-10-04T12:05')),
    'five minutes after the last publication, with ten asked for: the next is at 12:05',
  );
  eq(
    say(nextPublishAt(ref, at('2026-10-04T12:00'), at('2026-10-04T11:30'))),
    say(at('2026-10-04T12:00')),
    'and a gap that has already passed delays nothing',
  );
  eq(say(nextPublishAt(ref, at('2026-10-04T12:00'), null)), say(at('2026-10-04T12:00')), 'a campaign that has never published waits only for its window');

  /*
   * THE TWO CONSTRAINTS COMPOSE IN ONE DIRECTION ONLY. The gap pushes 23:55
   * past midnight, so the answer is the next DAY's opening — not 00:05, which
   * is what applying the window first and the gap afterwards produces.
   */
  eq(
    say(nextPublishAt(ref, at('2026-10-04T23:58'), at('2026-10-04T23:55'))),
    say(at('2026-10-05T08:00')),
    'A GAP THAT CROSSES MIDNIGHT ROLLS TO THE NEXT DAY — gap first, window second, and never the other way round',
  );
  /* And the evening that used to roll now does not: 21:55 plus ten minutes is
     22:05, which is a publishing minute again. */
  eq(
    say(nextPublishAt(ref, at('2026-10-04T21:58'), at('2026-10-04T21:55'))),
    say(at('2026-10-04T22:05')),
    'while the same arithmetic at ten at night stays on the same evening — this is the hour the owner bought by removing the closing time',
  );

  eq(nextPublishAt({ ...ref, days: [] }, at('2026-10-04T12:00'), null), null, 'and no chosen day is still no answer, gap or not');
  eq(
    nextPublishAt({ ...ref, enabled: false }, at('2026-10-04T03:00'), at('2026-10-04T02:59'))?.getTime(),
    at('2026-10-04T03:00').getTime(),
    'WITH THE SWITCH OFF THE GAP IS NOT APPLIED EITHER — the account-wide spacing in rules.ts is untouched and still does its job',
  );
}

/* ------------------------------------------------------------------ *
 * 6. THE TWO DAYS A YEAR THE CLOCK MOVES.
 *
 * Israel puts its clocks back at 02:00 on Sunday 25 October 2026, making that
 * Sunday 25 hours long. Every instant here is built from a wall clock in the
 * zone (zonedToUtc) rather than by adding 86,400,000ms, and this is what says
 * so: a window computed by millisecond arithmetic lands an hour out on these
 * days, which is an hour of publishing either side of what the owner set.
 * ------------------------------------------------------------------ */
{
  eq(say(nextAllowedAt(ref, at('2026-10-24T23:00'))), say(at('2026-10-25T08:00')), 'the window opens at 08:00 on the day the clock goes back — 08:00 by the clock on the wall');
  is(isAllowedAt(ref, at('2026-10-25T08:00')), 'and that instant is inside it');
  is(!isAllowedAt(ref, at('2026-10-25T07:30')), 'while half an hour earlier is not, on a day that is 25 hours long');

  /* And forward, in March: the 27th is a Friday (not chosen), so the small
     hours of that Friday roll to Sunday the 29th — across the changeover. */
  eq(say(nextAllowedAt(ref, at('2026-03-27T00:30'))), say(at('2026-03-29T08:00')), 'and across the spring change, the opening hour is still the opening hour');
}

/* ------------------------------------------------------------------ *
 * 7. THE SUMMARY LINE, which is the only thing on screen that says what all
 *    five values add up to.
 * ------------------------------------------------------------------ */
{
  eq(scheduleSummary(ref), 'א׳, ב׳, ג׳, ד׳, ה׳ · משעה 08:00 · כל 10 דקות', 'the whole line, from the four values the reference itself shows');
  eq(daysLabel({ ...ref, days: [0, 1, 2, 4] }), 'א׳, ב׳, ג׳, ה׳', 'the brief’s own example — four days, in order, with ד׳ left out');
  eq(daysLabel({ ...ref, days: [4, 0, 2, 1] }), 'א׳, ב׳, ג׳, ה׳', 'and the order is the week’s, not the order he tapped them in');
  eq(daysLabel({ ...ref, days: [0, 1, 2, 3, 4, 5, 6] }), 'כל הימים', 'seven days is a sentence, not a list of seven — it would be the longest line on the card');
  eq(daysLabel({ ...ref, days: [] }), 'לא נבחר אף יום', 'AND NO DAY SAYS SO OUT LOUD — the state where nothing publishes may not look like any other');

  /* Hebrew counts one and two differently, and "כל 1 דקות" is the kind of
     line that tells a customer nobody read the screen. */
  eq(scheduleSummary({ ...ref, gapSeconds: 60 }).endsWith('כל דקה'), true, 'one minute is "כל דקה"');
  eq(scheduleSummary({ ...ref, gapSeconds: 120 }).endsWith('כל שתי דקות'), true, 'two is "כל שתי דקות"');
  eq(scheduleSummary({ ...ref, gapSeconds: 180 }).endsWith('כל 3 דקות'), true, 'and three onwards carries the digit');
  eq(scheduleSummary({ ...ref, gapSeconds: 30 }).endsWith('כל 30 שניות'), true, 'and a sub-minute gap is spelled in seconds, not as a fraction of a minute');

  is(scheduleSummary(ref).includes('משעה 08:00'), 'the hour is printed as an opening, not as a range — there is no second hour to print');
  is(!/–/.test(scheduleSummary(ref)), 'AND NO DASH ANYWHERE IN IT — "אין להציג שעת סיום גם בשורת הסיכום"');
  is(!/⁦|⁩/.test(scheduleSummary(ref)), 'and with no bidi control characters in it — this string also reaches an aria-label, and a screen reader reads those aloud');
}

/* ------------------------------------------------------------------ *
 * 8. THE WIRING. Every one of these is a way the arithmetic above could be
 *    perfect and the product still wrong.
 * ------------------------------------------------------------------ */
{
  const rules = readFileSync(new URL('../../src/lib/social/rules.ts', import.meta.url), 'utf8');
  /* The block this feature added, from the schedule read to the end of it. */
  const block = rules.slice(rules.indexOf('const schedule = readSchedule(campaign)'), rules.indexOf('A FULL DAILY QUOTA'));
  is(block.length > 400, 'the schedule block is still in rules.ts — every check below reads it');

  /*
   * THE RULE THE OWNER STATED TWICE: "אין לאפס את התור... יש להמשיך מאותו
   * מקום." A skip DESTROYS a publication; a defer moves its instant and keeps
   * everything else. The daily-quota branch below this one was changed from
   * skip to defer for exactly this reason, after six of a 28-group round were
   * deleted inside sixteen minutes.
   */
  is(!/action: 'skip'/.test(block), 'NOTHING IN THE WINDOW BLOCK SKIPS A PUBLICATION — a window is a rate, not a verdict on a particular post');
  eq((block.match(/action: 'defer'/g) ?? []).length, 2, 'both of its branches defer: outside the window, and with no day chosen at all');
  is(/nextPublishAt\(schedule, now, lastAt\)/.test(block), 'and the instant it waits for comes from the same function the card prints');

  /* The campaign's own last publication, not the account's — otherwise a
     second campaign publishing would reset this one's interval. */
  is(/\.eq\('campaign_id', campaignId\)[\s\S]{0,200}\.eq\('status', 'published'\)/.test(block), 'the interval is measured from THIS campaign’s last publication');
  is(/if \(schedule\.enabled\)/.test(block), 'and none of it runs — not even the query — for a campaign with the switch off');

  /*
   * TWO GATES, ONE INSTANT. The campaign's interval and the account-wide
   * spacing can both say "prepare now, click later", and whichever ran first
   * used to return and throw the other's instant away: an account gap of one
   * minute would have erased a campaign gap of thirty.
   */
  is(/let holdUntil: Date \| null = null/.test(rules), 'the two "not before" gates share one instant');
  is(/holdFor\(allowed\)/.test(rules), 'the campaign’s interval raises it');
  /*
   * RE-POINTED, NOT WEAKENED (07.11.2026). The account-wide read stopped being
   * a single `.maybeSingle()` row when the smart pacing mode arrived: it now
   * reads the newest instant with `.limit(1)` and parses it into `stamps`. The
   * read briefly returned a run of them, while a mode carried a rest; the rest
   * was removed on 08.11.2026 and it is back to one row. `last.published_at`
   * is still spelled `lastAt` — `stamps[0]` — and the claim is the same claim:
   * the account-wide gate RAISES the shared instant instead of returning its
   * own.
   */
  is(/const lastAt = stamps\[0\]/.test(rules), 'the account-wide gate measures from the newest of the instants it read');
  is(/holdFor\(new Date\(lastAt \+ gapMs\)\)/.test(rules), 'the account-wide one raises it too, instead of returning on its own');
  /*
   * AND THERE IS NO THIRD GATE ANY MORE. A rest after a run of ten was one for
   * a day, composed the same way; it was removed on 08.11.2026 and this pins
   * that it left nothing behind in the engine. A rest the gate still raised
   * would hold rows no screen explains.
   */
  is(!/restMs/.test(rules), 'and no rest raises the instant any more — the gap and the campaign interval are the only two gates left');
  is(/return holdUntil \? \{ action: 'publish', notBefore: \(holdUntil as Date\)\.toISOString\(\) \}/.test(rules), 'and the single return hands over the later of the two');

  /*
   * A MISSING COLUMN MUST NOT STOP THE ENGINE — and a FAILED READ must not
   * start it.
   *
   * The fallback selects `status` alone, so readSchedule() sees no columns and
   * reports `enabled: false`, and every gate under it is skipped. For a
   * database that predates v24 that is deliberate. For a dropped connection it
   * is the one path in this engine that publishes outside the owner's hours,
   * because the two were told apart by nothing at all.
   */
  is(/if \(!isMissingColumn\(full\.error\)\) \{/.test(rules), 'a read that FAILED is not mistaken for a database without the columns');
  is(/reason: 'לא הצלחנו לקרוא את הגדרות התזמון של הסבב/.test(rules), 'it waits a minute and tries again, rather than publishing by a schedule it could not read');
  is(/if \(full\.error\)[\s\S]{0,2000}select\('status'\)/.test(rules), 'A DATABASE WITHOUT THE v24 COLUMNS STILL PUBLISHES — the read falls back to the status alone rather than refusing');
  is(/function isMissingColumn\(/.test(rules), 'and "that column does not exist" is decided by the error code, not by guessing');
  /*
   * AND EVERY DEFERRAL LANDS INSIDE THE WINDOW. rules.ts is the busiest writer
   * of scheduled_at in the product — every full ceiling, every closing gap,
   * every too-recent repeat rewrites it — and it was the one writer that had
   * never been taught the campaign's hours. The daily ceilings parked rows at
   * the next local midnight plus a minute, an hour no window can contain:
   * that is the "12.10 · 00:01" row the owner photographed.
   */
  is(/const insideWindow = \(schedule: CampaignSchedule \| null, at: Date\): Date =>/.test(rules), 'a deferral is rolled into the campaign window');
  is(/const tomorrow = insideWindow\(gate, new Date\(startOfNextZonedDay\(now\)\)\)/.test(rules), 'including the daily ceilings, which is where 00:01 came from');
  is(!/until: new Date\(now\.getTime\(\) \+ needed - since \+ DEFER_CUSHION_MS\)\.toISOString\(\)/.test(rules), 'and the repeat deferral, which lands at an arbitrary hour otherwise');

  const card = readFileSync(new URL('../../src/components/social/CampaignCard.tsx', import.meta.url), 'utf8');
  /*
   * THE SAME TWO CLAIMS, NOW ABOUT THE MODULE THAT HOLDS THEM.
   *
   * Both of these lines used to live inside CampaignCard, and so did a copy of
   * them inside LiveCampaignHero — which is how the two cards came to disagree
   * about the same campaign, one of them printing a window edge over a spent
   * queue. The derivation moved to schedule-readout.ts, which every card now
   * asks; the rules it must obey did not change, so the pins follow it rather
   * than being deleted.
   */
  const readout = readFileSync(new URL('../../src/lib/social/schedule-readout.ts', import.meta.url), 'utf8');
  /*
   * AND THE COMPOSITION ITSELF MOVED ONE MODULE ALONG, for the same reason it
   * moved out of the two cards: the DASHBOARD'S QUEUE LIST was a third reader,
   * and it was reading `scheduled_at` out of the column. With 217 rows
   * re-spaced at 06:25 under a window that opens at 08:00 the card said 08:00
   * and the list said "באיחור" about every one of them — this file's own
   * failure, one layer up.
   *
   * So lib/social/projection.ts now holds the one copy, schedule-readout.ts
   * asks it, and the claims below follow it rather than being deleted.
   */
  const projection = readFileSync(new URL('../../src/lib/social/projection.ts', import.meta.url), 'utf8');
  is(/scheduleReadout\(schedule, state/.test(card), '"הבא בתור" asks the one module that decides what a card may say about time');
  is(/projectOne\(\{/.test(readout), 'and that module asks the one place that composes the gates, rather than composing them again');
  is(/nextPublishAt\(schedule, from,/.test(projection), 'which computes it with the engine’s own function, not a second copy of these rules');
  /*
   * WITH THE SWITCH OFF, THE WINDOW IS NOT APPLIED — which is what the switch
   * means, and it is still true. The line that used to be pinned here returned
   * `state.nextAt` verbatim; it now returns the later of that and the
   * ACCOUNT-WIDE floor, because rules.ts enforces that one whatever the
   * campaign's window is set to. Pinning the old literal would have pinned a
   * second bug in place: a card reading "כל דקה · 10:13" over an engine that
   * will not publish before 11:17.
   *
   * So the claim is pinned as what it actually is — the off path reaches no
   * window arithmetic at all — rather than as one exact expression.
   */
  const offAt = projection.indexOf('if (!schedule?.enabled) {');
  is(offAt > 0, 'projectOne still has an explicit "the campaign is not gated" branch');
  const offPath = projection.slice(offAt, offAt + 260);
  is(/return from;/.test(offPath), 'with the switch off the stored instant is handed back, not held');
  is(!/nextPublishAt|nextAllowedAt|windowClosesAt/.test(offPath), 'and no window arithmetic is applied to it — that is what "off" means');
  /*
   * And the floor that is NOT the window still reaches it — which is a claim
   * about ORDER, so it is checked as one: the account floor is folded into
   * `from` BEFORE the branch above, so the off path cannot escape it.
   */
  const floorAt = projection.indexOf('accountFloorMs(spacing, channel, input.accountLastPublishedAt)');
  is(floorAt > 0, 'the account-wide spacing floor is applied by projectOne');
  is(floorAt < offAt, 'and before the not-gated branch, so it applies whether the campaign window is on or off');
  /*
   * RE-POINTED TO THE BLOCK THAT DRAWS IT. "לא נבחר יום פרסום" used to be
   * spelled inside this card and, separately, inside the dashboard's own
   * strip — two copies of one sentence, which is how the two screens came to
   * disagree about the same campaign. <NextPublication> is the single block
   * both cards draw now, so the claim is pinned where it lives.
   */
  const nextPub = readFileSync(new URL('../../src/components/social/NextPublication.tsx', import.meta.url), 'utf8');
  is(/לא נבחר יום פרסום/.test(nextPub), 'with no day chosen it says so rather than printing an instant the engine will not publish at');
  is(/<CampaignSchedulePanel/.test(card), 'the panel is rendered by the card itself — "אל תפתח Modal. אל תפתח Popup. אל תיצור מסך חדש"');
  is(/<NextPublication/.test(readFileSync(new URL('../../src/components/social/CampaignScheduleBoard.tsx', import.meta.url), 'utf8')), 'and the dashboard draws THAT block rather than a second copy of it');

  const page = readFileSync(new URL('../../src/app/social/campaigns/page.tsx', import.meta.url), 'utf8');
  /*
   * The panel is still fed from the stored row — but with the owner's
   * un-acknowledged edit laid OVER it, which is what stops the five-second
   * refresh snapping the card back to the old hour between the tap and the
   * write settling ("שינויים בהגדרות לא מתעדכנים מיידית"). Both halves matter:
   * reading only the patch would show an edit the database refused, and
   * reading only the row is the bug.
   */
  is(/schedule=\{scheduleOf\(c\)\}/.test(page), 'the panel is fed from the campaign row, so a refresh shows what was saved');
  is(
    /const scheduleOf = useCallback\(\s*\(campaign: Campaign\) => readSchedule\(schedulePatch\[campaign\.id\] \? \{ \.\.\.campaign, \.\.\.schedulePatch\[campaign\.id\] \} : campaign\)/.test(page),
    'and that reader lays the pending edit over the stored row, rather than replacing it',
  );
  is(/scheduleReadout\(scheduleOf\(c\)/.test(page), "the card's own readout must read the same thing the panel does, or the two disagree for several seconds after every tap");
  is(/saveCampaign\(\{ id: campaign\.id, name: campaign\.name, \.\.\.columns \}\)/.test(page), 'and a change is WRITTEN to that row — "ההגדרות חייבות להישמר גם לאחר Refresh"');
  is(/setCampaigns\(\(list\) => \(list \?\? \[\]\)\.map/.test(page), 'a write that fails puts the card back, rather than leaving it showing a window the engine never heard of');
  is(/clearTimeout\(scheduleTimers\.current\[campaign\.id\]\)/.test(page), 'and three taps in a second are one write, not three racing each other');

  const panel = readFileSync(new URL('../../src/components/social/CampaignSchedulePanel.tsx', import.meta.url), 'utf8');
  is(/aria-pressed=\{on\}/.test(panel), 'each day is a pressed-state control, so a screen reader can say which are chosen');
  is(/grid-cols-7/.test(panel), 'and the seven are a grid of seven, which is what keeps them on one row at every width');
  /* RE-POINTED AT `shown`, NOT WEAKENED. The panel reads the schedule the
     ENGINE is running rather than the row as stored — a campaign that limits
     nothing has seven lit days whatever its column says — so the multi-select
     is expressed over that resolved value. The requirement is the one it
     always was: a tap in either direction. */
  is(/shown\.days\.includes\(day\) \? shown\.days\.filter/.test(panel), 'tapping a chosen day un-chooses it — "חובה לאפשר Multi Select", in both directions');
  /* RE-POINTED AGAIN, and the rule is untouched: the panel renders the
     schedule the ENGINE is running, not the row as stored. The resolved value
     is now named `stored` because one field — the hour — is draped over it
     while the wheel is moving (see the draft guard below), so the needle moves
     to the two lines that carry the rule between them. */
  is(/const stored = shownSchedule\(schedule\)/.test(panel), 'and what it reads is the resolved schedule, so the chips cannot show days the engine is ignoring');
  is(
    /const shown = startDraft \? \{ \.\.\.stored, start: startDraft \} : stored;/.test(panel),
    'and everything drawn reads that resolved value, with only the hour being picked laid over it',
  );
  is(/onChange\(fromShown\(/.test(panel), 'while what it writes puts the stored flag back — the engine keeps the column it has always had');
  is(/dir="ltr"/.test(panel), 'the clock range is an LTR island, or the bidi algorithm prints "22:00 – 08:00"');
  /*
   * ─── THE PANEL HOLDS ONE PIECE OF STATE NOW, AND IT IS NAMED ───────────
   *
   * This read `!/useState/` — "the panel holds no state of its own, what is
   * on screen is what the page has, which is what the database has" — and
   * that rule bought something real: a panel with its own copy of a setting
   * drifts from the row and shows a window the engine never heard of.
   *
   * It is deliberately broken for exactly one field, and the reason is
   * measured rather than argued. "אני עוד לא מספיק לבחור וזה זורק אותי
   * מהבחירה ומשנה את השעה איפה שעצרתי אם האצבע": the hour is a controlled
   * <input type="time">, and the iOS wheel fires `change` on every notch it
   * passes. Writing each one through is a round trip, so mid-scroll React put
   * the server's last confirmed hour back into the open picker and iOS closed
   * it under the finger — and it was one database write per notch.
   *
   * So the rule becomes exact instead of absolute: the panel may hold the
   * hour THAT IS BEING PICKED, and nothing else. Both halves are checked —
   * the count, so a second useState cannot appear unnoticed, and the name, so
   * this one cannot quietly become a copy of a setting.
   * worker/test/time-picker.test.ts drives the whole thing in a browser.
   */
  eq((panel.match(/useState[(<]/g) ?? []).length, 1, 'the panel holds exactly one piece of state');
  is(/const \[startDraft, setStartDraft\] = useState<string \| null>\(null\)/.test(panel), 'and it is the hour being picked, not a copy of anything the page owns');
  is(/if \(next && \/\^\\d\{2\}:\\d\{2\}\$\/\.test\(next\) && next !== stored\.start\) set\(\{ start: next \}\)/.test(panel), 'which is written once, on close, and only when it actually moved');
  /*
   * AND THE ONE PIECE OF STATE IN THE BLOCK IT DRAWS IS A CLOCK.
   *
   * The sentence above is a text search on one file, so it stayed green when
   * the panel began rendering <NextPublication> — which holds a useState and a
   * one-second interval. That is the countdown, and it is the one thing here
   * that cannot be a prop. The claim the panel's guard is really making is
   * that nothing on screen is a SETTING the page does not have, so the block
   * is held to exactly that: a tick, and no second copy of a schedule.
   */
  const nextPubSrc = readFileSync(new URL('../../src/components/social/NextPublication.tsx', import.meta.url), 'utf8');
  /* `useState(` with the bracket: the CALL, not the import line beside it. */
  eq((nextPubSrc.match(/useState\(/g) ?? []).length, 1, 'the next-publication block holds exactly one piece of state');
  is(/const \[now, setNow\] = useState\(\(\) => Date\.now\(\)\)/.test(nextPubSrc), 'and it is the clock the countdown ticks on, not a copy of anything the page owns');
  is(/setInterval\(\(\) => setNow\(Date\.now\(\)\), everyMs\)/.test(nextPubSrc), 'ticking on an interval the caller sets');
  /* A second while the seconds are on screen, fifteen when the line reads in
     hours and minutes and is not moving — a campaigns list is twenty of these
     cards, and a flat one-second tick is twenty re-renders a second for a
     figure that has not changed. */
  /*
   * RE-POINTED, NOT RELAXED. The reason for the slow tick is unchanged and is
   * still asserted: a card whose line reads in hours and minutes is not
   * moving, and a campaigns list is twenty of them.
   *
   * What was added is the one case where a card IS moving while its own slot
   * is hours away — publishing frozen after Facebook's rate limit, counting
   * the three hours down in seconds beside it. A fifteen-second tick there
   * would draw a timer that jumps, which is worse than no timer.
   */
  /*
   * RE-POINTED AGAIN (08.11.2026), and for the fourth time the rule itself is
   * untouched: the slow tick is for a card that is NOT MOVING. The automatic
   * rest of a publishing mode briefly made a second kind of moving card and
   * joined this clause; the rest was removed, so the clause is back to the
   * freeze alone.
   */
  is(/coarse && !frozenUntil \? 15_000 : 1_000/.test(nextPubSrc), 'and a card counting down in hours ticks at a fifteenth of the rate');
  is(
    /Boolean\(frozenUntil\)/.test(nextPubSrc),
    'unless a freeze is counting down on it, which is seconds on screen and has to move like it',
  );
  /* AND NOTHING ELSE ARMS IT. The rest was removed on 08.11.2026 and must not
     have left a prop, a countdown or a sentence behind — a card counting down
     a hold the engine is not applying is the worse half of a half-removal. */
  is(!/restUntil/.test(nextPubSrc), 'and no rest arms it any more — there is none to count down');
  is(!/בהפסקה/.test(nextPubSrc), 'and the card never says "בהפסקה" about a rest that cannot happen');
  is(/if \(!active\) return;/.test(nextPubSrc), 'and armed only when there is an instant to count down to — a list of finished rounds runs no timers');

  /* The migration, and the one file the owner is ever told to run. */
  const v24 = readFileSync(new URL('../../supabase/social-schema-v24.sql', import.meta.url), 'utf8');
  const latest = readFileSync(new URL('../../supabase/social-latest.sql', import.meta.url), 'utf8');
  for (const column of ['schedule_enabled', 'schedule_days', 'schedule_start', 'schedule_end', 'schedule_gap_minutes']) {
    is(new RegExp(`add column if not exists ${column}`).test(v24), `v24 adds ${column}, and only if it is missing`);
    is(new RegExp(`add column if not exists ${column}`).test(latest), `and social-latest.sql carries it — there is one file to run`);
  }
  is(/schedule_enabled boolean not null default false/.test(latest), 'THE SWITCH DEFAULTS TO OFF, so running the migration changes nothing about a campaign that is already going');
  is(/check \(schedule_gap_minutes between 1 and 30\)/.test(latest), 'and the database refuses a gap outside the range the panel offers');
}

/* ------------------------------------------------------------------ *
 * 9. THE PANEL'S OWN COLOURS, COMPUTED RATHER THAN ASSERTED IN A COMMENT.
 *
 * worker/test/contrast.test.ts measures the pairs a theme DECLARES, and every
 * colour this panel introduces is a composite instead: brand-300 at 10% over
 * white for the block, the same purple at 20% over THAT for the summary strip.
 * Three of them came out under AA the first time and the eye caught none of
 * them — the labels at 4.40, a white chip label at the light end of
 * .grad-primary at 3.96, and amber on its own tint at 4.18.
 *
 * Read from globals.css, not copied here, so a theme change moves these with
 * it rather than leaving the numbers lying.
 * ------------------------------------------------------------------ */
{
  const css = readFileSync(new URL('../../src/app/globals.css', import.meta.url), 'utf8');
  const block = css.slice(css.indexOf('.social-theme {'), css.indexOf('\n}', css.indexOf('.social-theme {')));
  const token = (name: string): [number, number, number] => {
    const m = new RegExp(`--color-${name}:\\s*#([0-9a-fA-F]{6})`).exec(block);
    assert.ok(m, `the social theme declares no --color-${name}`);
    const hex = m![1];
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  };
  const lum = (c: [number, number, number]) =>
    0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
  const ratio = (a: [number, number, number], b: [number, number, number]) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const over = (fg: [number, number, number], alpha: number, bg: [number, number, number]) =>
    fg.map((v, i) => Math.round(v * alpha + bg[i] * (1 - alpha))) as [number, number, number];

  /*
   * ─── 12.12.2026 · הקרקע היא הכרטיס של הערכה, לא "לבן" ────────
   *
   * These were composited over a literal [255, 255, 255]. That was true while
   * the app had one palette and its card WAS white; it made this whole block
   * measure the light mode about a product rendering the dark one, and the
   * numbers it printed were about a screen nobody was looking at.
   *
   * The card is ink-850 and the boxes inside the panel are ink-900, in both
   * modes, so those are what the composites stand on now. The ratios move
   * with the theme, which is the point of reading tokens at all — and the
   * first run after this change found a real one: "סיכום תזמון" at 3.93
   * on the dark panel's summary strip, which is why brand-400 is #6EBAF8.
   */
  const card = token('ink-850');
  const box = token('ink-900');
  /* The two grounds the panel paints, exactly as the classes composite them. */
  const panel = over(token('brand-300'), 0.1, card);
  const strip = over(token('brand-300'), 0.2, panel);

  const AA = 4.5;   // body text
  const UI = 3;     // a control's own boundary — WCAG 1.4.11

  const pairs: [string, number, number][] = [
    ['"תזמון פרסום" on the panel', ratio(token('mist-100'), panel), AA],
    ['the header subtitle and the field labels on the panel', ratio(token('mist-300'), panel), AA],
    ['an unchosen day\u2019s letter on its chip', ratio(token('mist-300'), box), AA],
    ['a chosen day\u2019s letter at the LIGHT end of its gradient', ratio(token('on-brand'), token('brand-500')), AA],
    ['a chosen day\u2019s letter at the dark end', ratio(token('on-brand'), token('brand-600')), AA],
    ['"סיכום תזמון" on its strip', ratio(token('brand-400'), strip), AA],
    ['"לא נבחר אף יום" on its strip', ratio(token('warning-400'), box), AA],
    ['the value inside a time field', ratio(token('mist-100'), box), AA],
    ['an unchosen chip\u2019s own edge against the panel', ratio(token('ink-600'), panel), UI],
    ['a time field\u2019s edge against the panel', ratio(token('ink-600'), panel), UI],
  ];
  for (const [what, got, floor] of pairs) {
    is(got >= floor, `${what} measures ${got.toFixed(2)}:1 — under the ${floor}:1 it needs`);
  }

  /*
   * AND THE PANEL HAS TO BE USING THOSE TOKENS.
   *
   * Everything above proves a pair of colours is readable. It proves nothing
   * about the component, and the first version of this block was exactly that
   * hole: putting the labels back to mist-500 — the 4.40 this section exists
   * to have caught — left all ten ratios passing, because they were ratios
   * between tokens nobody was checking were in use. Each line below names the
   * element, the token, and the number it would otherwise fall to.
   */
  const panelSrc = readFileSync(new URL('../../src/components/social/CampaignSchedulePanel.tsx', import.meta.url), 'utf8');

  /*
   * BY ELEMENT, NOT BY A BAN ON THE TOKEN. The first version of this read
   * "mist-500 appears nowhere in the file" and failed on the chevron inside a
   * time field — which sits on WHITE (4.95), not on the tint, and is a mark
   * rather than text. A guard that is wrong about where a colour is cannot be
   * trusted about whether it is readable.
   */
  is(/leading-\[13px\] text-mist-300/.test(panelSrc), 'the header subtitle is mist-300 on the tint (5.61), not mist-500 (4.40)');
  /* leading-4 → leading-[13px] when the campaign-compaction brief took the
     air out of this panel; `text-center` keeps this needle on the FIELD label
     rather than on the header subtitle the line above already covers. The
     token being checked — mist-300 and not mist-500 — is unchanged. */
  is(
    /text-center text-\[10px\] font-bold leading-\[13px\] text-mist-300/.test(panelSrc),
    'and so is every field\u2019s own label, which sits on a white box inside it',
  );
  /* The days are labelled for a screen reader by the group they are in, since
     the visible "ימי פרסום" line the reference replaced with a subtitle is no
     longer there to read. */
  is(/aria-label=\{`ימי פרסום ל\$\{campaignName\}`\}/.test(panelSrc), 'the row of seven still says "ימי פרסום" to a screen reader');
  /* `'grad-primary` with the quote: the class being APPLIED, not the note
     above it explaining why it is not. A bare /grad-primary/ matched its own
     explanation and the check could never fail. */
  is(!/'grad-primary/.test(panelSrc), 'a chosen day does not use .grad-primary — it runs out to #a855f7, where a white letter is 3.96:1');
  is(
    /\? 'border-transparent bg-gradient-to-l from-brand-600 to-brand-500 text-on-brand/.test(panelSrc),
    'it uses the discovery screen\u2019s chip gradient, whose lightest end is 5.70',
  );
  is(/border-ink-600 bg-ink-900/.test(panelSrc), 'an unchosen chip carries the control-edge token — white on this tint is 1.13:1, which is no edge at all');
  is(!/bg-warning-400\/\d/.test(panelSrc), '"לא נבחר אף יום" is not amber on an amber tint (4.18)');
  is(/bg-ink-900 text-warning-400/.test(panelSrc), 'it is amber on white, which is 5.43');
}

function ch(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/* ─────────────────────── "מחר (חמישי)" — the line under the date ───────── */
{
  /*
   * WHY THIS IS A CALENDAR COMPARISON AND NOT A SUBTRACTION. The dashboard
   * strip prints a date and, under it, the day it falls on. 23:50 tonight and
   * 00:10 after midnight are twenty minutes apart and are NOT the same day;
   * a "less than 24 hours away" rule calls the second one "היום" and sends the
   * owner looking for a publication on the wrong date.
   */
  const now = at('2026-10-01T23:50'); // a Thursday
  eq(dayRelativeHe(at('2026-10-01T23:55'), now), 'היום (חמישי)', 'five minutes later is still today');
  eq(dayRelativeHe(at('2026-10-02T00:10'), now), 'מחר (שישי)', 'twenty minutes later is tomorrow, because it is a different date');
  eq(dayRelativeHe(at('2026-10-03T08:00'), now), 'מחרתיים (שבת)', 'and the day after that has its own word in Hebrew');
  /* Beyond that a count would be arithmetic the owner has to do. The date is
     beside it; the day name is what the date needs. */
  eq(dayRelativeHe(at('2026-10-04T08:00'), now), 'יום ראשון', 'further out, the day is simply named');
  eq(dayRelativeHe(at('2026-10-10T08:00'), now), 'שבת', 'and שבת is not called "יום שבת"');

  /* THE CLOCK CHANGE DOES NOT MOVE A DAY BOUNDARY. 25.10.2026 is the Sunday
     Israel goes back to +02:00 at 02:00, so that calendar day is 25 hours
     long — a millisecond rule reads its last hour as the next day. */
  const dst = at('2026-10-25T00:30');
  eq(dayRelativeHe(at('2026-10-25T23:00'), dst), 'היום (ראשון)', 'the 25-hour day is still one day');
  eq(dayRelativeHe(at('2026-10-26T00:30'), dst), 'מחר (שני)', 'and the day after it is tomorrow, not "מחרתיים"');

  /* Seven names, in the same order the chips and zonedWeekday() use, and none
     of them carrying the word "יום" — the caller's sentence supplies it. */
  eq(WEEKDAY_SHORT.length, 7, 'seven weekday names');
  is(!WEEKDAY_SHORT.some((n) => n.startsWith('יום')), 'none of them repeats the word the sentence around them already has');
  eq(WEEKDAY_SHORT[0], 'ראשון', 'index 0 is Sunday, as zonedWeekday() numbers them');
  eq(WEEKDAY_SHORT[6], 'שבת', 'and index 6 is Saturday');
}

/* ───── "למה זה 17:12 הפרסום יסתיים כבר" — the window that is already open ── */
{
  /*
   * THE QUESTION nextAllowedAt() CANNOT BE ASKED.
   *
   * It answers "the first instant this schedule permits at or after `from`",
   * and when `from` is itself permitted that answer is `from`. Correct, and
   * the dashboard printed it under "חלון הפרסום הבא:" — so at 17:13 his
   * screen read 17:12, a minute that had gone, as if it were an appointment.
   *
   * windowClosesAt() is the other half of the same fact: not when the window
   * opens, but when the one he is standing in shuts. Null means "not now",
   * never "never" — outside the window nextAllowedAt() is the honest answer
   * and the caller falls back to it.
   */
  eq(say(nextAllowedAt(ref, at('2026-09-30T10:00'))), say(at('2026-09-30T10:00')), 'inside the window, the first permitted instant IS now — the 17:12');
  /* AND THE CLOSE IS MIDNIGHT. It was `s.end`; with the closing hour removed
     the day's own boundary is what is ahead of him, built as the NEXT
     calendar date's 00:00 in the zone rather than as 23:59, which is a minute
     short, or as a day of milliseconds, which moves twice a year. */
  eq(say(windowClosesAt(ref, at('2026-09-30T10:00'))), say(at('2026-10-01T00:00')), 'and what is actually ahead of him is the end of the day');

  /* THE OPENING EDGE IS INSIDE, and so is every minute after it: a close that
     read "not open" at 22:00 used to blank the strip for a minute a day, and
     there is no such minute left to get wrong. */
  eq(say(windowClosesAt(ref, at('2026-09-30T08:00'))), say(at('2026-10-01T00:00')), 'the opening minute is inside the window');
  eq(say(windowClosesAt(ref, at('2026-09-30T23:59'))), say(at('2026-10-01T00:00')), 'and so is the last minute of the day');

  /* NOT NOW, THREE WAYS — and every one of them must be null, because each is
     a case where the strip has a real future opening to name instead. */
  eq(windowClosesAt(ref, at('2026-09-30T07:59')), null, 'before it opens there is no open window');
  eq(windowClosesAt(ref, at('2026-10-03T12:00')), null, 'Saturday is not a chosen day, whatever the hour');
  eq(windowClosesAt(ref, at('2026-10-02T12:00')), null, 'and neither is Friday');

  /* THE SWITCH OFF IS NOT AN OPEN WINDOW. isAllowedAt() answers `true` for a
     disabled schedule — rightly, since nothing is restricting the queue — and
     a close derived from that would put "חלון הפרסום פתוח עד: 22:00" on a card
     with no schedule running at all. */
  eq(windowClosesAt({ ...ref, enabled: false }, at('2026-09-30T10:00')), null, 'a switched-off schedule has no window to be inside');
  eq(windowClosesAt({ ...ref, days: [] }, at('2026-09-30T10:00')), null, 'and neither has one with no day chosen');

  /*
   * THE CLOCK CHANGE. 25.10.2026 is the Sunday Israel goes back to +02:00 at
   * 02:00, so that Sunday is 25 hours long. The close is a WALL CLOCK time
   * resolved against the calendar date in the zone, so it is local midnight on
   * both sides of the change — which a millisecond offset from "now" would get
   * wrong by an hour exactly once a year, on a day the owner is as likely to
   * be publishing as any other.
   */
  eq(say(windowClosesAt(ref, at('2026-10-25T10:00'))), say(at('2026-10-26T00:00')), 'the close is local midnight on the day the clock goes back — a 25-hour day, and still one day');
  eq(say(windowClosesAt(ref, at('2026-03-29T10:00'))), say(at('2026-03-30T00:00')), 'and on a summer-time Sunday too');
}

/* ══════════════════════════════════════════════════════════════════════════
   THE EQUIVALENCE THE REMOVED SWITCH RESTS ON.

   The owner deleted the schedule switch — "הכפתור של התזמון פרסום מבלבל למה
   צריך אותו" — and chose "the days decide". That is only safe if these two
   schedules are the SAME schedule to the engine:

       { enabled: false, … anything … }
       { enabled: true, days: all seven, start: '00:00' }

   The UI now translates between them in both directions, so if they ever
   stop being equivalent the screen starts lying about what will publish.
   It is asserted here against the real gate functions, across a whole week
   including both Israeli clock changes, rather than argued in a comment.
   ══════════════════════════════════════════════════════════════════════════ */
{
  const stored = { enabled: false, days: [0, 1, 2, 4], start: '11:05', gapSeconds: 600 };
  const drawn = shownSchedule(stored);
  eq(drawn.days, [0, 1, 2, 3, 4, 5, 6], 'a schedule with the flag down is drawn as a full week');
  eq(drawn.start, DAY_OPENS, 'opening at midnight');
  eq(drawn.gapSeconds, 600, 'and its interval is untouched — only the window is resolved');
  eq(stored.days, [0, 1, 2, 4], 'THE STORED ROW IS NOT MUTATED: the inert days are still in it, unread');

  /* Hour by hour across an ordinary week AND both clock changes, which is
     where a "same thing" argument about midnight would break if it were
     going to break. */
  let compared = 0;
  for (const day of ['2026-09-28', '2026-10-24', '2026-10-25', '2026-10-26', '2026-03-28', '2026-03-29', '2026-03-30']) {
    for (let h = 0; h < 24; h += 1) {
      const when = at(`${day}T${String(h).padStart(2, '0')}:30`);
      is(
        isAllowedAt(stored, when) === isAllowedAt(drawn, when),
        `${day} ${h}:30 — "no window" and "every day from midnight" disagreed about whether publishing is allowed`,
      );
      eq(
        say(nextAllowedAt(stored, when)),
        say(nextAllowedAt(drawn, when)),
        `${day} ${h}:30 — the two spellings pointed at different next instants`,
      );
      compared += 1;
    }
  }
  is(compared === 168, `the week was walked in full — ${compared} hours compared`);

  /* AND BACK. What the screen shows is turned into what the row stores. */
  eq(fromShown(drawn).enabled, false, 'a full week from midnight is stored the way it has always been stored: flag down');
  eq(fromShown({ ...drawn, days: [0, 1, 2, 3, 4, 5] }).enabled, true, 'six days is a limit, so the flag goes up');
  eq(fromShown({ ...drawn, start: '00:01' }).enabled, true, 'and so is one minute past midnight');
  eq(
    fromShown({ ...drawn, days: [] }).enabled,
    true,
    'NO DAY AT ALL IS NOT "no limit" — it is a campaign that may never publish, and the panel warns about it. Storing it with the flag down would silently turn that into "publish always"',
  );
  is(limitsNothing(EVERY_DAY, DAY_OPENS), 'the predicate agrees with the writer it is built from');
  is(!limitsNothing([0, 1, 2, 3, 4, 5, 6], '08:00'), 'an hour is a limit even when every day is chosen');
  is(publishesAlways(stored), 'a flag-down row publishes always');
  is(publishesAlways({ ...drawn, enabled: true }), 'and so does a full week from midnight with the flag up — both spellings answer the same');
  is(!publishesAlways({ ...drawn, enabled: true, days: [0] }), 'one day a week does not');
}

/*
 * ─── EVERY EDITOR AND EVERY READOUT IS ON THE SAME SIDE OF shownSchedule ──
 *
 * "שעת ההתחלה של קמפיינים במסך קמפיינים לא מסונכרן עם העמוד הראשי."
 *
 * A round whose window is OFF still holds days and an hour in its columns
 * that nothing reads — this module's own note names the live case, "א׳–ה׳
 * and 11:05 stored while publishing on Saturday at 03:00". shownSchedule()
 * exists so the screen draws what the ENGINE will do instead; fromShown() is
 * its inverse, and it is what decides the flag from what was chosen.
 *
 * Two places were on the wrong side of that pair, and one of them did real
 * damage:
 *
 *   · CampaignCard's collapsed chip printed the stored hour raw, so the card
 *     said "05:30" while its own expanded panel and the dashboard both said
 *     "כל היום" about the same round. A card contradicting itself one tap
 *     apart is the sync fault he reported, at its smallest scale.
 *
 *   · CampaignHoursSheet opened on those inert values AND saved them with
 *     `enabled: true` hardcoded — so one tap on "שמור שינויים", with nothing
 *     edited, armed a window nobody had chosen. client.ts's
 *     `if (!schedule.enabled) return` guard then stopped holding and
 *     rescheduleCampaignQueue re-spaced a live queue. This module says it in
 *     as many words: "Flipping it true on a live campaign would re-space a
 *     queue nobody asked to re-space."
 */
{
  const sheet = readFileSync(new URL('../../src/components/social/CampaignHoursSheet.tsx', import.meta.url), 'utf8');

  is(/shownSchedule\(schedule\)/.test(sheet), 'the ימים ושעות sheet opens on what the engine will do, not on the inert columns');
  is(
    /const next = shownSchedule\(schedule\);/.test(sheet),
    'and re-seeds through it on every open too — the sheet is reused for whichever card was tapped',
  );
  is(
    /await onSave\(fromShown\(\{ \.\.\.schedule, days, start \}\)\);/.test(sheet),
    'and the flag is a CONSEQUENCE of what was chosen, through fromShown()',
  );
  /* The literal, not the word: the comment above the call explains what
     `enabled: true` cost, and a test a comment can break is a test that gets
     deleted. */
  is(!/enabled: true,/.test(sheet), 'never `enabled: true` by hand — that is what armed a window on a sheet nobody edited');

  const card = readFileSync(new URL('../../src/components/social/CampaignCard.tsx', import.meta.url), 'utf8');
  is(
    /shownSchedule\(schedule\)\.start === DAY_OPENS \? 'כל היום' : ltr\(shownSchedule\(schedule\)\.start\)/.test(card),
    "the collapsed card's hour chip resolves through shownSchedule, so it cannot disagree with the panel inside the same card",
  );
  is(!/schedule\.start === '00:00'/.test(card), 'and it compares against DAY_OPENS rather than a second copy of midnight');

  /*
   * ─── AND THE DASHBOARD PANEL, WHICH WAS THE LAST SURFACE ───────────────
   *
   * "אני מגדיר שעת הפעלה של הקמפיין ל 11:00 אבל בעמוד הראשי שעת התחלה
   *  מראה 0:00" — 23.11.2026. The THIRD report of this one desync: first the
   * campaigns screen against the dashboard, then the collapsed chip against
   * its own panel, now the panel's number against the sentence directly
   * under it.
   *
   * Each earlier fix treated the surface in front of it. This one is pinned
   * by shape rather than by place: a field headed "שעת התחלה" must not
   * present the fabricated constant as the hour, and the heading is where
   * the answer goes because <input type="time"> cannot render words and
   * replacing it would cost the picker what schedule-panel.test.ts measures.
   */
  const panel = readFileSync(new URL('../../src/components/social/CampaignSchedulePanel.tsx', import.meta.url), 'utf8');
  /*
   * AND IT IS THE FIELD, NOT THE HEADING. The first attempt at this put the
   * words beside the title and left the number in the box — "עדיין אין חפיפה
   * תראה למטה רשום שעה 14:00 ומעליו שוב פעם 00:00". A field called
   * "שעת התחלה" is read by its VALUE.
   */
  is(/unset=\{publishesAlways\(schedule\)\}/.test(panel),
    'the picker is told when no hour was ever chosen');
  is(/value=\{unset \? '' : value\}/.test(panel),
    'and then it shows NO hour — not the DAY_OPENS placeholder shownSchedule resolved it to');
  /*
   * AND IT IS STILL A CLOCK. The first attempt swapped the input for a button
   * reading 'כל היום', and two pins refused it: campaign-card.test.ts counts
   * one field in this block at 360px, and the rule directly above holds this
   * panel to one piece of state. An empty time input is the same answer
   * without either cost — the browser draws --:--, he can still tap it, and
   * the sentence beside it says what the emptiness means.
   */
  is(/type="time"/.test(panel), 'the control is still a time field, which the reference requires');
  is(!/setPicking/.test(panel), 'and it needed no second piece of state to do it');
  is(!/{t\('שעת התחלה'\)}\s*\n\s*\{publishesAlways/.test(panel),
    'the heading is NOT also saying it — the screen does not say one thing three times');
  /* The sentence under it stays — the two say the same thing twice, on
     purpose, because he read the number and not the sentence. */
  is(/publishesAlways\(schedule\) \? t\('אין הגבלת שעה/.test(panel),
    'and the sentence that was the previous fix is still there');
  /* NOT a second copy of midnight, here either. */
  is(!/start === '00:00'/.test(panel), 'the panel compares through publishesAlways, never against a literal midnight');
}

console.log(`campaign schedule tests OK — ${checks} assertions`);
