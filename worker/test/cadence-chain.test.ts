/*
 * ─── ארבעה מספרים שחייבים לזוז יחד ────────────────────────────────────────
 *
 * הדופק הואט מחמש שניות לחמש עשרה, אחרי מדידה שקבעה את התקרה של המכונה:
 * worker אחד, כ-7,000 בקשות בשעה, רץ שמונה ימים רצופים בלי השבתה; שניים,
 * כ-14,000, קרסו תוך יום. שני שלישים מהתנועה היו דופק ופולינג.
 *
 * אבל PULSE_EVERY_MS אינו מספר עצמאי. שלושה קבועים נגזרים ממנו, בשני
 * קבצים ובקובץ cmd, ואף אחד מהם אינו מזכיר אותו בשמו:
 *
 *   PULSE_EVERY_MS  <  LIVE_WORKER_MS  <  עיכוב ההפעלה-מחדש
 *   PULSE_EVERY_MS × 2  <  WORKER_OFFLINE_AFTER_SECONDS
 *
 * ומה שנשבר כשהסדר נשבר אינו תיאורטי:
 *
 *   · דופק איטי מ-LIVE_WORKER_MS — worker חי נקרא מת, והשמירה מפני עותק
 *     שני נפתחת. שני Chrome על אותו פרופיל, כל אחד הורג את השני באמצע
 *     פרסום, והבעלים רואה פוסט שננטש בחצי הדרך בלי לדעת למה.
 *   · עיכוב הפעלה-מחדש קצר מ-LIVE_WORKER_MS — worker שבאמת קרס נחשב
 *     לחלון שעדיין פתוח, עומד בצד, ולא קם.
 *   · דופק קרוב מדי לניתוק בלוח — כתיבה אחת שנדחתה נראית כמחשב מנותק.
 *
 * אף אחת מהבדיקות הקיימות לא שאלה על השרשרת כולה: unit.test.ts נועל חוליה
 * אחת (ההפעלה-מחדש מול החיוּת) ו-pulse.test.ts חוליה אחרת (הדופק מול
 * הניתוק). הקובץ הזה שואל על כולה, ומהמקורות עצמם.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PULSE_EVERY_MS } from '../pulse';
import { WORKER_OFFLINE_AFTER_SECONDS } from '../../src/lib/social/types';

let checks = 0;
const is = (cond: unknown, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

const worker = read('worker/social-worker.ts');
const liveMs = Number(/const LIVE_WORKER_MS = ([\d_]+)/.exec(worker)?.[1].replace(/_/g, '') ?? 0);
is(liveMs > 0, `LIVE_WORKER_MS is readable — got ${liveMs}`);

const launcher = read('start-worker.cmd');
const launcherSec = Number(/timeout \/t (\d+) >nul/.exec(launcher)?.[1] ?? 0);
is(launcherSec > 0, `the launcher's restart delay is readable — got ${launcherSec}s`);

const shell = read('desktop/main.ts');
const shellMs = Math.min(
  ...[...shell.matchAll(/if \(!quitting && !paused\) startWorker\(\); \}, ([\d_]+)\)/g)].map((m) => Number(m[1].replace(/_/g, ''))),
);
is(Number.isFinite(shellMs) && shellMs > 0, `the desktop shell's restart delay is readable — got ${shellMs}ms`);

/* ═══════════ 1. THE PULSE MUST BEAT SEVERAL TIMES INSIDE THE GUARD ══════ */
is(
  PULSE_EVERY_MS < liveMs,
  `the pulse (${PULSE_EVERY_MS}ms) must be faster than the liveness window (${liveMs}ms), or a LIVE worker reads as dead`,
);
is(
  liveMs >= PULSE_EVERY_MS * 3,
  `and by a real margin, not a hair: ${liveMs}ms is only ${(liveMs / PULSE_EVERY_MS).toFixed(1)} beats — one slow write on a struggling database would open the second-copy guard`,
);

/* ═══════════ 2. A CRASHED WORKER MUST OUTWAIT THE GUARD ════════════════ */
is(
  launcherSec * 1000 > liveMs,
  `the launcher waits ${launcherSec}s, which must outlast the ${liveMs}ms window — otherwise a worker that really crashed is mistaken for one still running and never restarts`,
);
is(
  shellMs > liveMs,
  `and the desktop shell waits ${shellMs}ms, for the same reason — it restarts the engine after an exit and would stand down for ever`,
);

/* ═══════════ 3. ONE MISSED BEAT IS NOT A DISCONNECTION ═════════════════ */
is(
  PULSE_EVERY_MS * 2 < WORKER_OFFLINE_AFTER_SECONDS * 1000,
  `two beats (${PULSE_EVERY_MS * 2}ms) must fit inside the ${WORKER_OFFLINE_AFTER_SECONDS}s offline cutoff, so a single deferred write is never "המחשב לא מחובר"`,
);
is(
  WORKER_OFFLINE_AFTER_SECONDS * 1000 >= PULSE_EVERY_MS * 4,
  `with room to spare — ${WORKER_OFFLINE_AFTER_SECONDS}s is ${((WORKER_OFFLINE_AFTER_SECONDS * 1000) / PULSE_EVERY_MS).toFixed(1)} beats`,
);

/* ═══════════ 4. AND THE LOOP THAT ASKS THE DATABASE ════════════════════ */
const env = read('worker/env.ts');
const pollMs = Number(/SOCIAL_WORKER_POLL_MS \?\? (\d+)/.exec(env)?.[1] ?? 0);
is(pollMs > 0, `the poll default is readable — got ${pollMs}ms`);
is(
  pollMs >= 10_000,
  `the loop asks the database every ${pollMs}ms — faster than ten seconds is the traffic that took the project past its disk budget twice`,
);
/* A command from the dashboard is seen within one poll. Past half a minute
   the owner presses the button again, which is worse than the traffic. */
is(pollMs <= 30_000, `but within half a minute (${pollMs}ms), or a button on the dashboard feels broken`);

console.log(
  `cadence chain OK — ${checks} assertions · pulse ${PULSE_EVERY_MS}ms < live ${liveMs}ms < restart ${Math.min(launcherSec * 1000, shellMs)}ms · poll ${pollMs}ms · offline ${WORKER_OFFLINE_AFTER_SECONDS}s`,
);
