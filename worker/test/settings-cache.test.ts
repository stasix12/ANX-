/*
 * ─── אותה הגדרה, קריאה אחת ב-tick ─────────────────────────────────────────
 *
 *   "עוד פעם התוכנה תקועה ולא עולה תראה מה קורה"              — 20.12.2026
 *
 * The database went down twice inside a day, and the slow-query log settled
 * what it was: every entry was Supabase's OWN monitoring taking 10-17 seconds
 * for a plan costed at 13.81, with not one application query among them. That
 * is a machine starved of CPU, and the load starving it was 13,000-16,500
 * requests an hour around the clock.
 *
 * Measured per key over two hours: `maintenance` 1,769 reads against 589 for
 * every other setting — four chores ask for it inside the SAME tick and
 * getSetting opened a fresh round trip every time.
 *
 * WHAT IS PINNED HERE is not "it is faster" — it is the two properties
 * without which a cache is a data-loss bug:
 *
 *   §2  a write inside the tick drops the key, so the next read sees the write
 *   §3  the three read-modify-write / race callers never take a cached row
 *
 * Lose either and the worker silently overwrites a freeze or a coverage step
 * with a value from before it. The volume saving is worthless next to that.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let checks = 0;
const is = (cond: unknown, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};

const src = readFileSync(new URL('../social-worker.ts', import.meta.url), 'utf8');
/* Comments quote the very identifiers asserted on, so they are stripped
   before anything is counted — the lesson from lifetime-strip.test.ts. */
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/* ═════════════ 1. THE CACHE EXISTS AND IS PER TICK ════════════════════ */
is(/let settingsThisTick: Map<string, unknown> \| null = null;/.test(code), 'the per-tick map is declared');
is(
  /async function tick\(state: WorkerState\): Promise<void> \{\s*settingsThisTick = new Map\(\);/.test(code),
  'and a new tick clears it as its FIRST statement — anything before it would be served yesterday’s row',
);
is(/if \(settingsThisTick\?\.has\(key\)\) return settingsThisTick\.get\(key\) as T;/.test(code), 'getSetting answers from the map when it holds the key');
is(/settingsThisTick\?\.set\(key, value\);/.test(code), 'and stores what it read');
/* `?.` throughout: outside a tick the map is null and every read must go to
   the database, which is what startup and the command handlers want. */
is(!/settingsThisTick\.has\(/.test(code) && !/settingsThisTick\.set\(/.test(code.replace(/settingsThisTick\?\.set\(/g, '')), 'every touch is optional-chained, so a read outside a tick is never cached');

/* ═════════════ 2. A WRITE DROPS THE KEY ═══════════════════════════════ */
const save = code.slice(code.indexOf('async function saveWorkerSetting'));
const saveBody = save.slice(0, save.indexOf('\n}\n'));
is(/settingsThisTick\?\.delete\(key\)/.test(saveBody), 'saveWorkerSetting drops the key it just wrote');
/* Unconditionally: a failed upsert may still have landed a partial write, and
   a cached row after one is a lie either way. */
is(!/if \([^)]*\)\s*settingsThisTick\?\.delete\(key\)/.test(saveBody), 'and it does so whether or not the write succeeded');

/* ═════════════ 3. THE CALLERS THAT MUST NOT BE CACHED ═════════════════ */
is(/async function getSettingFresh<T>\(key: string, fallback: T\): Promise<T> \{/.test(code), 'there is a front door that bypasses the map');
const freshBody = code.slice(code.indexOf('async function getSettingFresh'), code.indexOf('async function readSetting'));
is(!/settingsThisTick\?\.has/.test(freshBody), 'and it never consults the map');
is(/settingsThisTick\?\.set\(key, value\)/.test(freshBody), 'but it does refresh it, so the rest of the tick sees what it found');

/* The freeze race: the comment above it says "a read taken now cannot miss
   it". A cached read taken now CAN miss it, which is the whole point. */
is(
  /if \(!control\.rateLimitedUntil && state\.freezeHold\) \{\s*const fresh = await getSettingFresh<ControlSettings>/.test(code),
  'the freeze-race check reads past the cache',
);
/* Two read-modify-writes. A cached base here overwrites whatever landed
   between the tick’s first read and this one. */
is(/const fresh = await getSettingFresh<CoverageSettings>\(COVERAGE_SETTING, \{\}\);/.test(code), 'the coverage read-modify-write reads past the cache');
is(
  /const control = await getSettingFresh<ControlSettings>\('control', \{ paused: false, rateLimitedUntil: null \}\);\s*await saveWorkerSetting\('control'/.test(code),
  'and so does the one that stamps rateLimitedUntil',
);

/* Exactly three bypasses — a fourth would mean somebody reached for it to
   paper over a bug, and a cache nobody trusts is one nobody keeps. */
is((code.match(/await getSettingFresh</g) ?? []).length === 3, `exactly three callers bypass the cache — found ${(code.match(/await getSettingFresh</g) ?? []).length}`);

/* ═════════════ 4. NOTHING ELSE READS THE RAW ROW ══════════════════════ */
is((code.match(/await readSetting\(/g) ?? []).length === 2, 'only the two front doors call the raw reader');
/*
 * readSetting's OWN query is cut out before the check, and by lines rather
 * than by a regex: a pattern ending in a bare newline never matches on the
 * Windows runner that builds the installer, where the file has CRLF —
 * package.test.ts refuses one, and it is right to.
 */
const lines = code.split('\n');
const readerFrom = lines.findIndex((l) => l.startsWith('async function readSetting'));
let readerTo = readerFrom;
while (readerTo < lines.length && lines[readerTo].replace(/\r$/, '') !== '}') readerTo += 1;
is(readerFrom !== -1 && readerTo < lines.length, 'the raw reader is found, so the exclusion below really excludes something');
const withoutReader = [...lines.slice(0, readerFrom), ...lines.slice(readerTo + 1)].join('\n');
is(
  !/from\('social_settings'\)\s*\.select/.test(withoutReader),
  'and no other place in the worker reads social_settings directly, which would bypass both doors',
);

/* ═════════════ 5. THE DECISIONS DID NOT MOVE ══════════════════════════ */
/* The point of the change is volume, not behaviour. The gates the owner
   protects are named here so a future edit to this file cannot quietly take
   the cache as licence to touch them. */
is(/const control = await getSetting<ControlSettings>\('control', \{ paused: false, rateLimitedUntil: null \}\);\s*const limits = await getSetting<LimitsSettings>\('limits', DEFAULT_LIMITS\);/.test(code), 'the tick still opens by reading control and limits, in that order');
is(/env\.pollMs/.test(code), 'and the loop still sleeps pollMs — the cadence is untouched');

console.log(`settings cache OK — ${checks} assertions, the two properties that make a cache safe pinned by name`);
