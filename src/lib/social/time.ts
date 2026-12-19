import { TIMEZONE } from './types';

/**
 * Timezone helpers built on Intl only — the module runs in Asia/Jerusalem no
 * matter where the server lives (Vercel is UTC), and Israel switches DST on
 * dates that no fixed offset captures.
 */

/**
 * THE FORMATTERS, BUILT ONCE EACH.
 *
 * `new Intl.DateTimeFormat(...)` is the expensive part of every function in
 * this file — it loads and compiles the locale and the time zone — and
 * formatting with one already built is nearly free. Measured here: **62.6µs
 * to construct-and-format, 1.4µs to format with a cached one — 44×**. A phone
 * is several times slower again.
 *
 * Nothing in this file cached them, and these five functions are how every
 * row in the product prints a time. The groups grid alone calls
 * formatDayMonthHe up to twice per card across 60 cards, and each call was
 * three constructions, so a single keystroke in that screen's search box paid
 * for ~360 of them.
 *
 * A PURE CACHE, keyed by everything that can change the output — the locale,
 * the zone and the options — so two callers can never share a formatter that
 * would format differently. Identical strings out; only the construction is
 * skipped. Intl.DateTimeFormat instances are immutable and safe to reuse.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${options.timeZone}|${JSON.stringify(options)}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, f);
  }
  return f;
}

function partsInZone(date: Date, tz: string) {
  const fmt = formatter('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
  });
  const map: Record<string, string> = {};
  for (const p of fmt.formatToParts(date)) map[p.type] = p.value;
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(map.weekday);
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
    weekday,
  };
}

/** Offset (ms) of `tz` from UTC at the given instant. */
function offsetAt(date: Date, tz: string): number {
  const p = partsInZone(date, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Local wall-clock (YYYY-MM-DD + HH:MM) in `tz` → UTC instant. */
export function zonedToUtc(dateISO: string, timeHM: string, tz = TIMEZONE): Date {
  const [y, m, d] = dateISO.split('-').map(Number);
  const [hh, mm] = timeHM.split(':').map(Number);
  const naive = Date.UTC(y, m - 1, d, hh, mm, 0);
  // Two passes handle the DST transition days.
  let guess = naive - offsetAt(new Date(naive), tz);
  guess = naive - offsetAt(new Date(guess), tz);
  return new Date(guess);
}

/** The local calendar date (YYYY-MM-DD) of an instant in `tz`. */
export function zonedDateISO(date: Date, tz = TIMEZONE): string {
  const p = partsInZone(date, tz);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** The hour of the local clock (0-23) at an instant. */
export function zonedHour(date: Date, tz = TIMEZONE): number {
  return partsInZone(date, tz).hour;
}

export function zonedWeekday(date: Date, tz = TIMEZONE): number {
  return partsInZone(date, tz).weekday;
}

export function addDaysISO(dateISO: string, days: number): string {
  const [y, m, d] = dateISO.split('-').map(Number);
  const next = new Date(Date.UTC(y, m - 1, d + days));
  return next.toISOString().slice(0, 10);
}

/** Start of the local day containing `date`, as a UTC instant. */
export function startOfZonedDay(date: Date, tz = TIMEZONE): Date {
  return zonedToUtc(zonedDateISO(date, tz), '00:00', tz);
}

/**
 * Start of the local WEEK containing `date`, as a UTC instant.
 *
 * Sunday, because the week this counts is a working week in Israel and that is
 * where it starts — the same day the calendar on the owner's phone starts on.
 * Built out of startOfZonedDay rather than by subtracting milliseconds, so the
 * DST changeover cannot move the boundary by an hour: the day is resolved in
 * the zone first and only then turned into an instant.
 */
export function startOfZonedWeek(date: Date, tz = TIMEZONE): Date {
  const back = zonedWeekday(date, tz); // 0 = Sunday
  return zonedToUtc(addDaysISO(zonedDateISO(date, tz), -back), '00:00', tz);
}

export function formatDateTimeHe(iso: string | Date | null | undefined, tz = TIMEZONE): string {
  if (!iso) return '—';
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return formatter('he-IL', {
    timeZone: tz,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export function formatDateHe(iso: string | Date, tz = TIMEZONE): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return formatter('he-IL', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
}

export function formatTimeHe(iso: string | Date, tz = TIMEZONE): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  return formatter('he-IL', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
}

/**
 * 'HH:MM' ON THE LOCAL CLOCK AT AN INSTANT — a STORED KEY, not a display
 * string.
 *
 * formatTimeHe() answers the same question for a screen, through a he-IL
 * formatter; this one is for social_queue.round_at, where the value is
 * compared against the campaign's own round hours and must be one spelling
 * for ever. A locale formatter is the wrong tool for a key: it is allowed to
 * change what it emits.
 */
export function zonedHM(date: Date, tz = TIMEZONE): string {
  const p = partsInZone(date, tz);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

/** The second of the local clock at an instant, in the zone. */
export function zonedSecond(date: Date, tz = TIMEZONE): number {
  return partsInZone(date, tz).second;
}

/**
 * A PUBLISH INSTANT, TO THE SECOND WHEN THE SECOND MEANS SOMETHING.
 *
 * formatTimeHe() is HH:MM, and at a thirty-second cadence that is the wrong
 * resolution for half the queue: six rows thirty seconds apart print three
 * distinct times, so two rows per printed minute with no way to tell on any
 * screen that they are thirty seconds apart. The Timeline then shows 10:00
 * beside a countdown reading 00:00 on one row and 00:30 on the row under it,
 * and one screen contradicts itself.
 *
 * SECONDS ONLY WHEN THEY CARRY INFORMATION. A ten-minute round lands every row
 * on :00, and "10:00:00" down a column is three characters of noise per row on
 * a 390px phone. Omitted at :00, printed otherwise — which is exactly the rows
 * a sub-minute gap produces and no others, so no existing screen moves until a
 * campaign is actually set below a minute.
 */
export function formatInstantHe(iso: string | Date, tz = TIMEZONE): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  const base = formatTimeHe(d, tz);
  const s = zonedSecond(d, tz);
  return s === 0 ? base : `${base}:${String(s).padStart(2, '0')}`;
}

/** The same, for a full date-and-time in a detail sheet. */
export function formatDateInstantHe(iso: string | Date | null | undefined, tz = TIMEZONE): string {
  if (!iso) return '—';
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  const s = zonedSecond(d, tz);
  return s === 0 ? formatDateTimeHe(d, tz) : `${formatDateTimeHe(d, tz)}:${String(s).padStart(2, '0')}`;
}

/**
 * Compact date for dense rows: "18.09" inside the current year, "18.09.25"
 * outside it. A full dd.mm.yyyy next to a time and a relative phrase does not
 * fit a 390px row, and the year is noise 99% of the time.
 */
export function formatDayMonthHe(iso: string | Date, tz = TIMEZONE): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  const sameYear = zonedDateISO(d, tz).slice(0, 4) === zonedDateISO(new Date(), tz).slice(0, 4);
  return formatter('he-IL', {
    timeZone: tz,
    day: '2-digit',
    month: '2-digit',
    ...(sameYear ? {} : { year: '2-digit' }),
  }).format(d);
}

/*
 * U+2066 LEFT-TO-RIGHT ISOLATE … U+2069 POP DIRECTIONAL ISOLATE.
 *
 * `formatDateTimeHe` returns "19.09.2026, 14:05" — two European-number runs
 * around a neutral comma. Inside an RTL paragraph the bidi algorithm renders
 * that as "14:05 ,19.09.2026": the time jumps in front of the date. `dir`
 * cannot help a string that has no strong character, and a <span> cannot be
 * put inside a string, so the isolate goes in as characters.
 *
 * These lived in DateTime.tsx, which is a client component. They are needed on
 * the server too — graph.ts and the workers build Hebrew sentences that are
 * STORED and read back in the activity feed — so the definition moved here and
 * DateTime.tsx re-exports it. One definition, both sides.
 */
const LRI = '\u2066';
const PDI = '\u2069';

/**
 * The character-level equivalent of `dir="ltr"`, for the places a timestamp
 * has to stay a plain string: an `aria-label`, a `title=`, a prop typed
 * `string`, or a row written to the database.
 */
export function ltr(text: string): string {
  return `${LRI}${text}${PDI}`;
}

/** The same, for a full date-and-time that is built into a Hebrew sentence. */
export function stampText(iso: string | Date | null | undefined): string {
  return ltr(formatDateTimeHe(iso));
}

/**
 * A counted noun in Hebrew. One takes the singular ("פרסום אחד", not
 * "1 פרסומים"), and a handful of nouns have a real dual that no rule derives
 * from the plural — two days is יומיים, never "2 ימים"; two groups is
 * "שתי קבוצות", not "2 קבוצות". The caller passes whole forms rather than a
 * noun to pluralise, because in Hebrew the verb after the noun agrees too.
 *
 * Only the `many` branch carries the digit. That is deliberate: the singular
 * and the dual spell the number out, so no caller has to interpolate one.
 *
 * Same three-argument shape as the local copy in src/app/social/page.tsx, so
 * that one can import this and be deleted.
 */
export function counted(n: number, one: string, many: string, two?: string): string {
  if (n === 1) return one;
  if (n === 2 && two !== undefined) return two;
  return `${n} ${many}`;
}

/**
 * The verb (or adjective) that agrees with a count, for the sentences where
 * the number sits somewhere other than right before it — "1 מתוך 29 טופלו"
 * is the same defect as "לפני 1 שעות", but counted() cannot serve it because
 * counted() owns where the digit goes and here it goes before "מתוך".
 */
export function agree(n: number, singular: string, plural: string): string {
  return n === 1 ? singular : plural;
}

/** Relative wording for the dashboard's "next publication" tile. */
export function relativeHe(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const min = Math.round(abs / 60000);
  const hours = Math.round(min / 60);
  const days = Math.round(min / 1440);
  // Hebrew counts one differently, and "לפני 1 שעות" is the kind of line that
  // tells a customer nobody read the screen.
  const label =
    min < 1
      ? 'פחות מדקה'
      : min < 60
        ? counted(min, 'דקה', 'דק׳', 'שתי דקות')
        : min < 60 * 48
          ? counted(hours, 'שעה', 'שעות', 'שעתיים')
          : counted(days, 'יום', 'ימים', 'יומיים');
  return diff >= 0 ? `בעוד ${label}` : `לפני ${label}`;
}

/**
 * ─── 18.12.2026 · קריאה שנתקעת, לא קריאה שנכשלת ────────────────────────────
 *
 *   "התוכנה לא עולה לי… עכשיו שרשמתי לך הוא חזר אבל זה קורה המון בזמן
 *    האחרון."
 *
 * THE DASHBOARD HAD A try/catch AND IT WAS NOT ENOUGH. Its opening read is
 * twenty-seven requests in one Promise.all; supabase-js calls fetch; fetch has
 * no timeout. A request that FAILS lands in the catch and draws ErrorState
 * with a retry button. A request that simply never answers lands nowhere: the
 * catch never runs, the screen's `data` stays null, and `!data && !error`
 * renders the skeleton for as long as anybody is willing to look at it. Three
 * grey rectangles, in a photograph, with no way out but killing the app.
 *
 * Promise.all makes that twenty-seven times likelier than one request would:
 * any single stalled socket holds every other answer hostage.
 *
 * SO A STALL BECOMES A REJECTION, which the screen already knows how to draw.
 * The work is not cancelled — fetch cannot be, from here — so the caller must
 * also ignore a late answer; see waveRef in the dashboard for that half.
 *
 * IT LIVES HERE RATHER THAN IN THE COMPONENT so it can be tested as the
 * mechanism it is: worker/test/load-timeout.test.ts drives the four cases
 * against a fake clock, which a regular expression over a .tsx file cannot.
 */
export const TIMED_OUT = 'TIMEOUT';

export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    /*
     * THE TIMER IS ALWAYS CLEARED, on both arms. A pending setTimeout keeps a
     * Node process alive and, in a browser, keeps a closure's whole scope
     * reachable — on a screen that polls every thirty seconds that is a leak
     * measured in megabytes by the afternoon.
     */
    const timer = setTimeout(() => reject(new Error(TIMED_OUT)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        /* A REAL FAILURE PASSES THROUGH UNCHANGED. The caller retries a stall
           and must not retry a refusal — so the two cannot look alike. */
        reject(err);
      },
    );
  });
}

/**
 * How long any screen waits for its opening read before it calls the silence a
 * stall. Twenty seconds is far past a slow 3G round-trip on the largest screen
 * (groups reads ten tables) and far short of the minutes an owner will actually
 * sit in front of a skeleton before deciding the app is broken.
 */
export const LOAD_TIMEOUT_MS = 20_000;

/**
 * Runs a screen's opening read under a clock, and retries a stall ONCE.
 *
 * THE BUG THIS EXISTS FOR. Every screen opens with one `Promise.all` of its
 * reads and renders skeletons until that settles. `fetch` has no timeout of its
 * own: a request that is answered by nobody — a socket the phone dropped on a
 * network handover, a tab resumed after the radio slept — never resolves and
 * never rejects. So `Promise.all` never settles, the catch never runs, no error
 * is ever shown, and the screen sits on skeletons for ever. Reloading fixes it,
 * which is exactly why it reads as "the app is stuck" rather than as a failure.
 *
 * The dashboard got this clock first and the other seven screens did not, so
 * the same stall simply moved: the owner hit it again on the campaigns screen.
 *
 * ONE SILENT RETRY, because a dropped socket is a dropped socket — a second
 * attempt opens a fresh one and almost always lands, and showing an error for
 * something that fixes itself in a second trains the owner to ignore errors.
 * A second stall is reported: `TIMED_OUT` reaches friendlyMessage, which
 * already answers it with "השרת לא הגיב בזמן. נסו שוב בעוד רגע."
 *
 * A REAL FAILURE IS NEVER RETRIED. withTimeout rejects a refusal unchanged, so
 * a 403 or a missing column surfaces on the first attempt, at once, with its
 * own sentence — we do not double every genuine error.
 *
 * `work` is a FUNCTION, not a promise: the retry has to start a new read, and a
 * promise handed in already would just be awaited twice to the same dead end.
 */
export async function loadOrStall<T>(work: () => Promise<T>, ms = LOAD_TIMEOUT_MS): Promise<T> {
  try {
    return await withTimeout(work(), ms);
  } catch (err) {
    if (err instanceof Error && err.message === TIMED_OUT) return withTimeout(work(), ms);
    throw err;
  }
}
