import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { MediaItem } from '@/lib/social/types';

/**
 * THE SAME PICTURE, DOWNLOADED ONCE — not three hundred times.
 *
 * Facebook's composer needs real files on disk for its <input type=file>, so
 * the media of a post has to come down out of Supabase Storage before it can be
 * attached. That part was always right. What was wrong is WHEN.
 *
 * This file used to download into a folder named after the QUEUE ITEM and
 * delete it in the caller's `finally`. A queue item is one publication to one
 * group. So a round that sends one post to three hundred groups fetched the
 * very same bytes three hundred times, and threw them away three hundred times
 * — and with the daily repeat switched on, thirty times a month on top.
 *
 * THAT IS WHAT TOOK THE PRODUCT OFF THE AIR. Supabase restricted the whole
 * project with `exceed_cached_egress_quota`: every REST, Auth and Storage
 * request answering 402, the dashboard dead, the login dead, nothing
 * publishing. One post with two photographs is about a megabyte; three hundred
 * groups a day is three hundred megabytes a day; the Free plan allows five
 * gigabytes a month. It was never going to last three weeks.
 *
 * So media is now keyed by WHAT IT IS rather than by who asked for it. The
 * storage path of an upload is unique and its bytes never change — client.ts
 * uploads with `upsert: false`, so a path is written once and never rewritten —
 * which makes it a safe cache key for ever, not merely for a round.
 *
 * WHAT THIS FILE HAS TO GET RIGHT, because each one fails quietly:
 *
 *   * A half-written file must never be handed to Facebook. Downloads land on
 *     a temporary name and are renamed into place, and rename is atomic, so a
 *     reader either sees the whole file or no file.
 *   * Two jobs wanting the same picture at the same moment must not corrupt
 *     each other. They write different temporary names; whoever renames last
 *     wins, and both see identical bytes either way.
 *   * A download that FAILS must leave nothing behind. A poisoned cache entry
 *     would make one bad minute permanent.
 *   * The folder must not grow for ever. It is pruned by age and by size, and
 *     a file used during a round has its timestamp refreshed so a long round
 *     cannot evict its own pictures.
 *
 * AND NOTHING DELETES IT AFTER A JOB. The caller's cleanup was removed, not
 * moved — deleting after each publication is precisely the behaviour that cost
 * the quota, and a `finally` that empties this folder would restore it in one
 * line. There is a test that fails if one comes back.
 */
export interface LocalMedia {
  images: string[];
  video: string | null;
}

/**
 * `headers` is what makes a short download detectable — see WHOLE_MARK below.
 * Optional, because a server may not send Content-Length and a cache that
 * refused everything unmeasurable would be worse than the bug it closes.
 */
type Fetcher = (url: string) => Promise<{ ok: boolean; status: number; body: unknown; headers?: unknown }>;

export type MediaOptions = {
  fetcher?: Fetcher;
  /** The cache folder. Tests pass their own; nothing else should. */
  root?: string;
};

/** Files untouched for this long are gone. A round is minutes; a day is slack. */
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** And the folder never exceeds this, whatever the ages say. */
export const MAX_BYTES = 500 * 1024 * 1024;
/** Pruning walks the folder, so it happens on a timer rather than per job. */
export const PRUNE_EVERY_MS = 10 * 60 * 1000;

export function mediaCacheRoot(root?: string): string {
  return root ?? path.join(tmpdir(), 'hapitaron-social', 'media-cache');
}

/**
 * The name a piece of media is filed under.
 *
 * The STORAGE PATH, not the URL: a public URL can carry a token or a `?v=`
 * that changes while the bytes do not, and two spellings of one file would be
 * two downloads. `path` is what client.ts wrote the object at, it is unique per
 * upload, and `upsert: false` means it is never rewritten. The URL is the
 * fallback for anything that reaches here without one.
 */
function cacheName(item: MediaItem): string {
  const key = item.path || item.url;
  const hash = createHash('sha1').update(key).digest('hex').slice(0, 24);
  let ext = '';
  try {
    ext = path.extname(new URL(item.url).pathname);
  } catch {
    ext = path.extname(item.url);
  }
  if (!/^\.[A-Za-z0-9]{1,5}$/.test(ext)) ext = item.kind === 'video' ? '.mp4' : '.jpg';
  return `${hash}${ext.toLowerCase()}`;
}

/* ───────────────────────────────────────────────────────────────────────────
 * 17.12.2026 — "פעם זה היה מפרסם את הקובץ ווידאו הזה למה לא נותן עכשיו"
 *
 * WHAT HE SAW. Facebook's composer, in his own screenshot: "לא ניתן להעלות
 * את הקובץ שלך: e4286adf27182ad08611a7c9.mp4", with the publish button grey
 * for ever after. 54 rows that day ended `כפתור "פרסום" לא הפך לזמין`.
 *
 * WHAT IT WAS NOT, measured before it was fixed:
 *   · not the source. That object downloads whole from Storage — 21,796,702
 *     bytes, exactly its Content-Length — and probes as H.264 Main / yuv420p
 *     / AAC-LC, the most ordinary file Facebook accepts.
 *   · not the account. He uploaded a video by hand, from the same machine and
 *     the same browser, while the worker was failing, and it went up.
 *   · not a Facebook quota, which is what this comment's author said first and
 *     was wrong about. Two rows of the SAME video — same byte count, same
 *     39.424989s duration, uploaded twice to two storage paths — ran in the
 *     same hour on the same account: one published 16 times, the other failed
 *     17 out of 17. A per-account throttle cannot tell two copies apart. A
 *     per-FILE cache can.
 *
 * WHAT IT WAS. `pipeline()` resolves when the readable ENDS, and a body that
 * ends early ends cleanly. The old code wrote those bytes, renamed them into
 * place — atomically, so the file looked perfect — and every later job took
 * the `existsSync` branch and attached a truncated video Facebook refuses by
 * name. The entry could never age out either: the hit path refreshes mtime,
 * so a file in daily use is touched hours before the 24h sweep could reach
 * it. One bad minute, permanent.
 *
 * The header the old code never read says exactly how many bytes were owed.
 * So: count what arrives, compare, and refuse to cache a short answer. And
 * because a file already poisoned on a customer's disk cannot be detected
 * from its own bytes, a verified download leaves a marker beside it carrying
 * the size it was checked at. No marker, or a size that has since moved, is
 * not trusted — which retires every entry cached before this change, once,
 * on its next use.
 * ─────────────────────────────────────────────────────────────────────────── */

/** Beside every verified file, carrying the byte count it was verified at. */
const WHOLE_MARK = '.whole';

/** Content-Length, from a `Headers` or a plain object, or null if unstated. */
function declaredBytes(headers: unknown): number | null {
  if (!headers || typeof headers !== 'object') return null;
  const bag = headers as { get?: (k: string) => string | null } & Record<string, unknown>;
  const raw = typeof bag.get === 'function' ? bag.get('content-length') : bag['content-length'] ?? bag['Content-Length'];
  if (raw === null || raw === undefined) return null;
  const n = Number(String(raw).trim());
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** The size this file was verified at when it was cached, or null. */
function markedBytes(file: string): number | null {
  try {
    const n = Number(readFileSync(`${file}${WHOLE_MARK}`, 'utf8').trim());
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * Is the cached copy one we may hand to Facebook?
 *
 * Only when this build verified it AND it still weighs what it did then. An
 * entry from before 17.12.2026 has no marker and is deliberately rejected:
 * that is the one-time sweep that clears a customer's poisoned file without
 * anyone having to find the folder.
 */
function cachedWhole(file: string): boolean {
  const marked = markedBytes(file);
  if (marked === null) return false;
  try {
    return statSync(file).size === marked;
  } catch {
    return false;
  }
}

/**
 * Remove a cached file AND its marker, so the two never outlive each other.
 * Returns whether the media file itself went; a marker that resists is left
 * for the prune's orphan branch rather than failing anything.
 */
function dropCached(file: string): boolean {
  let gone = false;
  try {
    rmSync(file, { force: true });
    gone = true;
  } catch {
    /* A file Facebook still has open on Windows. Next sweep. */
  }
  try {
    rmSync(`${file}${WHOLE_MARK}`, { force: true });
  } catch {
    /* Same, and harmless: a marker without media is rejected on read. */
  }
  return gone;
}

let lastPrune = 0;
let counter = 0;

/**
 * Remove what age or size says should go. Never throws: a cache that cannot be
 * tidied is still a cache, and a publication must not fail over housekeeping.
 */
export function pruneMediaCache(opts: MediaOptions & { now?: number } = {}): { removed: number; kept: number } {
  const dir = mediaCacheRoot(opts.root);
  const now = opts.now ?? Date.now();
  let removed = 0;
  let kept = 0;
  try {
    if (!existsSync(dir)) return { removed, kept };
    const files: { file: string; mtime: number; size: number }[] = [];
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name);
      let s;
      try {
        s = statSync(file);
      } catch {
        continue;
      }
      if (!s.isFile()) continue;
      /*
       * A marker is not media and must never be counted as any: it is a dozen
       * bytes that belong to the file beside it, and it leaves when that file
       * leaves (dropCached). The only one worth removing here is an orphan —
       * a marker whose media is already gone.
       */
      if (name.endsWith(WHOLE_MARK)) {
        if (!existsSync(file.slice(0, -WHOLE_MARK.length))) {
          try {
            rmSync(file, { force: true });
            removed += 1;
          } catch {
            /* Next sweep. */
          }
        }
        continue;
      }
      /*
       * A leftover `.part` is a download that died — the process was killed, the
       * network dropped. It is never readable media, so it goes on sight rather
       * than waiting out the age limit.
       */
      if (name.includes('.part-') || now - s.mtimeMs > MAX_AGE_MS) {
        if (dropCached(file)) removed += 1;
        continue;
      }
      files.push({ file, mtime: s.mtimeMs, size: s.size });
    }
    /* Oldest first, until the folder is under the ceiling. */
    let total = files.reduce((sum, f) => sum + f.size, 0);
    files.sort((a, b) => a.mtime - b.mtime);
    for (const f of files) {
      if (total <= MAX_BYTES) break;
      if (dropCached(f.file)) {
        removed += 1;
        total -= f.size;
      }
    }
    kept = files.length;
  } catch {
    /* Housekeeping is never fatal. */
  }
  return { removed, kept };
}

/**
 * The media of one job, on disk — fetched only if it is not already here.
 *
 * Returns paths into the shared cache. The caller MUST NOT delete them: they
 * belong to every other publication in the round.
 */
export async function downloadMedia(media: MediaItem[], opts: MediaOptions = {}): Promise<LocalMedia> {
  const dir = mediaCacheRoot(opts.root);
  const fetcher = opts.fetcher ?? ((url: string) => fetch(url) as unknown as ReturnType<Fetcher>);
  mkdirSync(dir, { recursive: true });

  const now = Date.now();
  if (now - lastPrune > PRUNE_EVERY_MS) {
    lastPrune = now;
    pruneMediaCache(opts);
  }

  const images: string[] = [];
  let video: string | null = null;

  for (const item of media) {
    const file = path.join(dir, cacheName(item));
    if (existsSync(file) && cachedWhole(file)) {
      /*
       * TOUCHED ON EVERY HIT. A round can run for hours, and a picture that was
       * fetched at its start must not be swept out from under the groups still
       * waiting at its end. The timestamp is what the prune reads, so refreshing
       * it is what keeps a live round's media alive.
       *
       * And it is reached only through cachedWhole(), because this same line is
       * what made a truncated file immortal: a daily round touches its media
       * hours before the sweep could ever reach it. Refreshing an entry we have
       * not vouched for is refreshing a poison.
       */
      try {
        const t = new Date();
        utimesSync(file, t, t);
      } catch {
        /* Not worth failing a publication over. */
      }
    } else {
      /* Unverified, or verified at a size it no longer has. Either way it is
         not media we may attach, and it must go before the rename below. */
      if (existsSync(file)) dropCached(file);
      counter += 1;
      const part = `${file}.part-${process.pid}-${counter}`;
      let written = 0;
      try {
        const res = await fetcher(item.url);
        if (!res.ok || !res.body) throw new Error(`הורדת המדיה נכשלה (${res.status}): ${item.name}`);
        const owed = declaredBytes(res.headers);
        const tally = new Transform({
          transform(chunk, _enc, done) {
            written += chunk.length;
            done(null, chunk);
          },
        });
        await pipeline(Readable.fromWeb(res.body as import('stream/web').ReadableStream), tally, createWriteStream(part));
        /*
         * THE CHECK THE OLD CODE NEVER MADE. pipeline() resolves on a stream
         * that ENDS, and a body cut short ends cleanly — no error, no warning,
         * a file that looks finished. Content-Length is the server saying how
         * many bytes it owed us, so a mismatch is a torn download stated in
         * numbers rather than guessed at.
         */
        if (owed !== null && written !== owed) {
          throw new Error(`הורדת המדיה נקטעה (${written} מתוך ${owed} בתים): ${item.name}`);
        }
        /* No Content-Length at all still rules out the empty answer, which is
           the one truncation that needs no header to recognise. */
        if (written === 0) throw new Error(`הורדת המדיה חזרה ריקה: ${item.name}`);
        /*
         * Atomic, and tolerant of losing the race. If another job finished the
         * same file first, its copy is identical — the key is the storage path
         * and those bytes never change — so ours is simply dropped.
         */
        try {
          renameSync(part, file);
        } catch {
          if (!existsSync(file)) throw new Error(`הורדת המדיה נכשלה: ${item.name}`);
          rmSync(part, { force: true });
        }
        /*
         * The marker goes down AFTER the media, never before: a marker without
         * its file is an orphan the prune clears, while a file without its
         * marker is simply fetched again — the safe half of each pair. A write
         * that fails costs one re-download and nothing else.
         */
        try {
          writeFileSync(`${file}${WHOLE_MARK}`, String(written));
        } catch {
          /* Unverified next time, which is the safe direction. */
        }
      } catch (err) {
        /* NOTHING HALF-WRITTEN SURVIVES. A poisoned entry would make one bad
           minute permanent, because every later job would read it and attach a
           truncated picture Facebook quietly refuses. */
        rmSync(part, { force: true });
        throw err;
      }
    }
    if (item.kind === 'video') video = file;
    else images.push(file);
  }

  return { images, video };
}
