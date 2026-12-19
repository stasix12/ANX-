/*
 * ANX Worker — the desktop shell.
 *
 * WHAT LIVES HERE AND WHAT DOES NOT.
 *
 * The publishing worker is a separate, unchanged program: one bundled file
 * beside this one, started as a child process. Not one line of its logic is in
 * here, and that is deliberate — it is the part that has been fixed a hundred
 * times against a real Facebook, and a redesign of a window must not be able
 * to break it.
 *
 * This process owns three things the worker does not:
 *
 *   1. SIGNING IN. The window asks for an email and a password (or a code),
 *      and the session is written to the same file the worker reads. So the
 *      worker never has to prompt: by the time it starts, it is already
 *      somebody's.
 *
 *   2. READING, FOR THE SCREEN. The dashboard's numbers come from the same
 *      tables the website reads, through the same policies, with the signed-in
 *      person's own token. The ONE thing it writes is a command row — "open
 *      Facebook", "check the connection", "disconnect" — and only because a
 *      person pressed a button that says so. It never writes a post, a queue
 *      row or a setting: those belong to the website and to the engine.
 *
 *   3. BEING A WINDOWS PROGRAM. Tray, minimise-instead-of-quit, start with
 *      Windows, a small always-there panel. The console it replaces could do
 *      none of that.
 *
 * WHO REFRESHES THE TOKEN. The worker does, and only the worker. Two clients
 * refreshing the same refresh token is a race that ends with one of them
 * signed out — and the one that must never be signed out is the one
 * publishing. So the reads below carry the access token as a bare header:
 * no session, no refresh, no writes to the session file after sign-in.
 */
import { app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, Notification } from 'electron';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { QUEUE_LIFECYCLE, NEEDS_HUMAN_STATUSES } from '../src/lib/social/status';
import { activityKind } from '../src/lib/social/activity';
import type { QueueStatus } from '../src/lib/social/types';
import { initUpdates, updateState, check as checkUpdates, download as downloadUpdate, install as installUpdate } from './updates';

const here = __dirname;

/*
 * WHERE THE ENGINE ACTUALLY IS ON DISK, once this is a packaged app.
 *
 * electron-builder puts everything inside app.asar — a single archive. Electron
 * teaches its own `fs` to read through it, so loadFile() and readFileSync()
 * work on paths inside it and there is no sign anything is unusual.
 *
 * A CHILD PROCESS IS NOT ELECTRON'S fs. `spawn` goes to the operating system,
 * which has never heard of app.asar: the script is not a file it can open, and
 * a `cwd` inside the archive is not a directory it can enter. The failure it
 * returns is ENOENT against the executable's own name, which is why the error
 * a person sees names HaPitaron.exe — a file that plainly exists, and is not
 * the thing that was missing.
 *
 *   Error: spawn C:\...\HaPitaron.exe ENOENT
 *
 * So worker.cjs and its node_modules are kept OUT of the archive
 * (`asarUnpack` in electron-builder.yml), and the path is rewritten to the
 * unpacked copy beside it. Unpacked development runs have no app.asar in the
 * path at all, so the replace is a no-op there and one code path serves both.
 */
const onDisk = (p: string): string =>
  p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
const WORKER_ENTRY = onDisk(path.join(here, 'worker.cjs'));
const WORKER_CWD = path.dirname(WORKER_ENTRY);
const config = JSON.parse(fs.readFileSync(path.join(here, 'config.json'), 'utf8')) as {
  supabaseUrl: string;
  supabaseAnonKey: string;
  siteUrl: string;
};

const stateDir = process.env.SOCIAL_WORKER_STATE_DIR ?? path.join(os.homedir(), '.hapitaron-social');
const sessionFile = path.join(stateDir, 'session.json');
const prefsFile = path.join(stateDir, 'prefs.json');

/* ------------------------------------------------------------------ prefs */

/*
 * Settings that belong to this machine rather than to the account: whether to
 * start with Windows, whether closing the window means hide or quit, the
 * theme. They are per-computer by nature — a customer with a laptop and a
 * desktop wants different answers — so they are a local file and not a row.
 */
type Prefs = {
  openAtLogin: boolean;
  keepRunning: boolean;
  minimizeToTray: boolean;
  autoUpdates: boolean;
  notifications: boolean;
  startMinimized: boolean;
  theme: 'dark' | 'light';
  lang: 'he';
};
const DEFAULT_PREFS: Prefs = {
  openAtLogin: true,
  keepRunning: true,
  minimizeToTray: true,
  autoUpdates: true,
  notifications: true,
  startMinimized: false,
  theme: 'dark',
  lang: 'he',
};
function readPrefs(): Prefs {
  try {
    return { ...DEFAULT_PREFS, ...JSON.parse(fs.readFileSync(prefsFile, 'utf8')) };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}
function writePrefs(next: Prefs): void {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(prefsFile, JSON.stringify(next, null, 2));
}
let prefs = readPrefs();

/* ---------------------------------------------------------------- session */

/*
 * The session file supabase-js writes: a bag of keys, one of which holds the
 * tokens. Read rather than imported so that this process has no opinion about
 * the worker's storage format beyond "find the object with an access_token".
 */
function readSession(): { access_token: string; refresh_token: string; expires_at?: number; user?: { email?: string } } | null {
  try {
    const bag = JSON.parse(fs.readFileSync(sessionFile, 'utf8')) as Record<string, string>;
    for (const value of Object.values(bag)) {
      try {
        const parsed = JSON.parse(value);
        if (parsed && typeof parsed === 'object' && parsed.access_token) return parsed;
      } catch {
        /* Not every key holds JSON — the PKCE verifier is a bare string. */
      }
    }
  } catch {
    /* No file, or a half-written one. Both mean "not signed in". */
  }
  return null;
}

/* A client that reads as the signed-in person and can do nothing else. */
let reader: SupabaseClient | null = null;
let readerToken = '';
function readerFor(token: string): SupabaseClient {
  if (reader && readerToken === token) return reader;
  readerToken = token;
  reader = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  return reader;
}

/* The one client allowed to WRITE the session file: used during sign-in only,
   and torn down the moment the worker takes over the refreshing. */
function authClient(): SupabaseClient {
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storage: {
        getItem: (key) => {
          try {
            return (JSON.parse(fs.readFileSync(sessionFile, 'utf8')) as Record<string, string>)[key] ?? null;
          } catch {
            return null;
          }
        },
        setItem: (key, value) => {
          fs.mkdirSync(stateDir, { recursive: true });
          let bag: Record<string, string> = {};
          try {
            bag = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
          } catch {
            /* first write */
          }
          bag[key] = value;
          const tmp = `${sessionFile}.tmp`;
          fs.writeFileSync(tmp, JSON.stringify(bag), { mode: 0o600 });
          fs.renameSync(tmp, sessionFile);
        },
        removeItem: (key) => {
          try {
            const bag = JSON.parse(fs.readFileSync(sessionFile, 'utf8'));
            delete bag[key];
            fs.writeFileSync(sessionFile, JSON.stringify(bag), { mode: 0o600 });
          } catch {
            /* nothing to remove */
          }
        },
      },
    },
  });
}

/* ----------------------------------------------------------------- window */

let win: BrowserWindow | null = null;
let mini: BrowserWindow | null = null;
let tray: Tray | null = null;
let worker: ChildProcess | null = null;
let quitting = false;
let paused = false;

/*
 * The worker's own output, kept for the "יומן טכני" drawer. It is no longer
 * the interface — the whole point of this redesign — but it is still the only
 * thing that explains a failure, so it is one click away rather than gone.
 */
type Line = { line: string; kind: 'out' | 'err' | 'sys' | 'prompt' | 'you'; at: number };
const scrollback: Line[] = [];
const MAX_LINES = 500;

function send(channel: string, payload: unknown): void {
  for (const w of [win, mini]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

function say(line: string, kind: Line['kind'] = 'out'): void {
  const entry: Line = { line, kind, at: Date.now() };
  scrollback.push(entry);
  if (scrollback.length > MAX_LINES) scrollback.shift();
  send('worker:line', entry);
}

function workerState() {
  return { running: !!worker && !paused, paused, signedIn: !!readSession(), email: readSession()?.user?.email ?? '' };
}

function createWindow(): void {
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 1180,
    height: 760,
    /* Below this the sidebar and the cards cannot both be honest, so the
       window refuses to get smaller rather than overlapping its own content. */
    minWidth: 900,
    minHeight: 600,
    title: 'ANX Worker',
    backgroundColor: prefs.theme === 'light' ? '#f6f7fb' : '#0f1117',
    autoHideMenuBar: true,
    show: false,
    icon: path.join(here, 'icon.png'),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(here, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win?.show());
  win.webContents.on('did-finish-load', () => {
    send('worker:history', scrollback);
    send('worker:state', workerState());
    send('prefs', prefs);
    send('updates', updateState());
  });
  win.on('close', (e) => {
    if (quitting || !prefs.minimizeToTray) return;
    e.preventDefault();
    win?.hide();
    notifyOnce();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

let warned = false;
function notifyOnce(): void {
  if (warned || !prefs.notifications) return;
  warned = true;
  if (!Notification.isSupported()) return;
  new Notification({
    title: 'ANX Worker ממשיך לעבוד',
    body: 'הפרסומים ימשיכו לצאת. הסמל נשאר ליד השעון.',
  }).show();
}

/*
 * THE SMALL PANEL. Asked for so that "is it working?" can be answered without
 * opening anything: a frameless strip that sits where the person put it, shows
 * the two numbers that matter, and gets out of the way.
 */
function toggleMini(): void {
  if (mini && !mini.isDestroyed()) {
    mini.close();
    mini = null;
    return;
  }
  mini = new BrowserWindow({
    width: 320,
    height: 252,
    resizable: false,
    frame: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    backgroundColor: '#0f1117',
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mini.loadFile(path.join(here, 'renderer', 'mini.html'));
  mini.on('closed', () => { mini = null; });
  mini.webContents.on('did-finish-load', () => {
    send('worker:state', workerState());
    void pushData();
  });
}

/* ----------------------------------------------------------- the worker */

function startWorker(): void {
  if (worker || paused) return;
  say('מפעיל את מנוע הפרסום…', 'sys');
  worker = spawn(process.execPath, [WORKER_ENTRY], {
    cwd: WORKER_CWD,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NEXT_PUBLIC_SUPABASE_URL: config.supabaseUrl,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: config.supabaseAnonKey,
      SOCIAL_WORKER_STATE_DIR: stateDir,
      /*
       * THE ENGINE MUST NOT TRY TO UPDATE ITSELF IN HERE.
       *
       * worker/self-update.ts exists for the machine this was developed on: a
       * git checkout, started by start-worker.cmd, where the launcher pulls on
       * every start and the worker's only job is to know when to stand down.
       * A CUSTOMER has none of that — no git, no checkout, no launcher — and
       * the check therefore fails and reports its failure to their dashboard,
       * in these words: "צריך להתקין אותה מחדש מהקישור המקורי".
       *
       * A paying customer whose app updates itself perfectly was being told, on
       * their own screen, to go and download the installer again. It is the
       * exact opposite of what this whole feature promises, and it was shipping.
       *
       * And the other outcome is worse: on a machine that DOES have git, with
       * the app installed somewhere inside any repository, the check can come
       * back "a new version is waiting" and the worker exits with code 4 to let
       * a launcher that does not exist install it. The shell below simply
       * restarts it thirty seconds later — for ever, publishing nothing.
       *
       * In here the shell owns updating (desktop/updates.ts), so the engine is
       * told to leave it alone. One updater per program.
       */
      SOCIAL_WORKER_MANAGED: '1',
      /*
       * The window signs people in now, so the worker should never need to
       * ask. Left at '1' all the same: if a session is somehow missing when
       * it starts, a prompt in the technical log is recoverable, and silence
       * is not.
       */
      SOCIAL_WORKER_PROMPTABLE: '1',
      /* Never carried into a customer's copy. */
      SOCIAL_WORKER_EMAIL: '',
      SOCIAL_WORKER_PASSWORD: '',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const feed = (kind: Line['kind']) => {
    let buffer = '';
    return (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) say(line.replace(/\r$/, ''), kind);
      /* A prompt has no newline, which is why a line-buffered reader would
         wait for ever on the one line somebody is meant to answer. */
      if (buffer.trim().endsWith(':')) {
        say(buffer, 'prompt');
        buffer = '';
      }
    };
  };
  worker.stdout?.on('data', feed('out'));
  worker.stderr?.on('data', feed('err'));

  /*
   * A LAUNCH THAT NEVER HAPPENS, which is not the same event as one that ends.
   *
   * `spawn` reports a failure to start — the file quarantined by antivirus, the
   * exe locked mid-update, a path that does not exist — as an 'error' event,
   * and 'exit' never fires at all. With no listener for it, Node makes it an
   * uncaught exception: the customer gets Electron's "A JavaScript error
   * occurred in the main process" dialog, the thirty-second retry below never
   * runs, and `worker` stays non-null so startWorker() refuses to try again.
   * The engine is then off for ever on a machine whose owner sees only a crash
   * box.
   *
   * This product has already shipped that exact failure once — the note at the
   * top of this file is about `spawn … ENOENT` on the owner's own machine. The
   * PATH was fixed then; the missing handler was not.
   */
  worker.on('error', (err) => {
    const why = err instanceof Error ? err.message : String(err);
    say(`מנוע הפרסום לא הצליח לעלות: ${why}. מנסה שוב בעוד 30 שניות…`, 'err');
    worker = null;
    send('worker:state', workerState());
    if (quitting || paused) return;
    setTimeout(() => { if (!quitting && !paused) startWorker(); }, 30_000);
  });

  worker.on('exit', (code) => {
    worker = null;
    send('worker:state', workerState());
    if (quitting || paused) return;
    say(`המנוע נעצר (${code}). מפעיל מחדש בעוד 30 שניות…`, 'sys');
    setTimeout(() => { if (!quitting && !paused) startWorker(); }, 30_000);
  });
  send('worker:state', workerState());
}

function stopWorker(): void {
  worker?.kill();
  worker = null;
  send('worker:state', workerState());
}

/**
 * Stop the engine and WAIT for the process to actually be gone.
 *
 * stopWorker() above returns the instant kill() is called. On Windows that is
 * a TerminateProcess and the child really is gone — but Chrome is the child's
 * own child and outlives it by a moment, and the engine is a second live
 * instance of the very executable the installer is about to replace. Firing
 * the installer on the next tick regardless was an assumption about all of
 * that which nothing enforced.
 *
 * Bounded, because an install that never happens is worse than one that
 * starts a second early: if the child has not gone in this long, something is
 * wrong with it that waiting longer will not fix.
 */
function stopWorkerAndWait(graceMs = 8_000): Promise<void> {
  const child = worker;
  if (!child) {
    stopWorker();
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      say('מנוע הפרסום לא נסגר בזמן — ממשיך בהתקנה בכל זאת.', 'err');
      done();
    }, graceMs);
    child.once('exit', done);
    child.once('error', done);
    stopWorker();
  });
}

/* ------------------------------------------------- updating without a human */

/**
 * ─── IS NOW A MOMENT WHEN RESTARTING COSTS NOTHING? ─────────────────────
 *
 * The owner's own machine has had this judgement for months, inside the
 * engine: worker/social-worker.ts only stands down for an update when
 * roomBeforeNextPublish() says there is a clear window and no job is in
 * flight. A customer's machine never reached that code — the engine is told
 * to leave updating alone in here (SOCIAL_WORKER_MANAGED) — so the same
 * judgement is made HERE, which is the side that can read the queue.
 *
 * TWO RULES, AND ONLY ONE OF THEM IS EVER RELAXED.
 *
 * The hard one: nothing may be in flight. A row at 'publishing' is a post
 * that may be half-typed into a group, or submitted and not yet recorded, and
 * killing the engine there costs a human a trip to Facebook to find out which
 * — the startup sweep parks it as needs_attention precisely because nothing
 * can safely guess. A row at 'awaiting_confirmation' is worse: somebody is
 * being asked a question that would vanish. This rule has no deadline and no
 * override.
 *
 * The soft one: the next post should be far enough away that the restart fits
 * before it. A dense queue — the thirty-second gaps this product now offers —
 * may never give that, and an update that waits for a quiet queue on a busy
 * account waits for ever. So after PATIENCE_MS the lead requirement is
 * dropped: the first in-flight-free moment is taken, and a scheduled row that
 * has not been claimed yet is not harmed by the engine restarting under it.
 * It is still 'scheduled', it is still due, and the new copy claims it a few
 * seconds later.
 */
const SAFE_LEAD_MS = 120_000;
const PATIENCE_MS = 90 * 60_000;

async function safeToInstall(waitedMs: number): Promise<{ ok: boolean; why: string }> {
  const session = readSession();
  /* No session means no reader, and no reader means we cannot tell. A machine
     that cannot answer "is a post going out right now" is assumed to be
     sending one — see the catch in waitForAClearMoment. */
  if (!session) return { ok: false, why: 'אין חשבון מחובר במחשב, ואי אפשר לבדוק אם יוצא פרסום כרגע' };
  const db = readerFor(session.access_token);

  /* Deliberately a fresh read rather than the polled snapshot: that one is
     throttled to when a window is visible, and this decision is taken most
     often with no window open at all. */
  const [flight, soonest, machines] = await Promise.all([
    db.from('social_queue').select('id', { count: 'exact', head: true }).in('status', ['publishing', 'awaiting_confirmation']),
    db
      .from('social_queue')
      .select('scheduled_at')
      .eq('status', 'scheduled')
      .order('scheduled_at', { ascending: true })
      .limit(1)
      .maybeSingle(),
    db.from('social_workers').select('name, current_job_id').limit(5),
  ]);

  if (flight.error) return { ok: false, why: `לא הצלחתי לבדוק אם יוצא פרסום (${flight.error.message})` };
  if ((flight.count ?? 0) > 0) return { ok: false, why: 'יש פרסום באוויר כרגע' };

  /* The engine's own word for it, which closes a gap the two queries above
     cannot: a job claimed a moment ago whose row has not been stamped yet. */
  const busy = (machines.data ?? []).some((m) => (m as { current_job_id: string | null }).current_job_id);
  if (busy) return { ok: false, why: 'מנוע הפרסום באמצע עבודה' };

  const patient = waitedMs >= PATIENCE_MS;
  const nextAt = (soonest.data as { scheduled_at: string } | null)?.scheduled_at ?? null;
  if (nextAt && !patient) {
    const room = Date.parse(nextAt) - Date.now();
    /* An unparseable stamp is a corrupt row, not permission. */
    if (!Number.isFinite(room)) return { ok: false, why: 'לא הצלחתי לקרוא את מועד הפרסום הבא' };
    if (room < SAFE_LEAD_MS) {
      return { ok: false, why: `הפרסום הבא בעוד ${Math.max(0, Math.round(room / 1000))} שניות — קרוב מדי להפעלה מחדש` };
    }
  }
  return { ok: true, why: patient && nextAt ? 'אין פרסום באוויר (ממתין מזמן, מתקין בהזדמנות הראשונה)' : 'אין פרסום באוויר ואין פרסום קרוב' };
}

/**
 * ─── SAY IT IS A RESTART, NOT A DISCONNECTION ───────────────────────────
 *
 * "זה מנתקת את הלקוח." It did, and this is the line that did it: the engine
 * was killed and the process replaced, and nothing anywhere said why. The
 * dashboard calls a machine offline after ninety seconds of silence, so the
 * install — a kill, an installer, a relaunch — read as a PC that stopped
 * answering, on a card whose only advice was to go and run a file the
 * customer does not have.
 *
 * The owner's own machine has never had that problem, and not by luck: before
 * it exits for an update the engine marks itself offline and writes the log
 * line "ירדה גרסה חדשה של התוכנה במחשב. היא מתקינה אותה ומפעילה את עצמה
 * מחדש — אין צורך לגעת במחשב." The same two writes, from here, so the two
 * paths look identical on the screen the owner actually reads.
 *
 * Best effort throughout: an install must never be blocked by its own
 * announcement. The caller catches, logs and carries on.
 */
async function announceRestart(): Promise<void> {
  const session = readSession();
  if (!session) return;
  const db = readerFor(session.access_token);
  const next = updateState().next ?? '';
  const message = `ירדה גרסה חדשה של התוכנה במחשב${next ? ` (${next})` : ''}. היא מתקינה אותה ומפעילה את עצמה מחדש — אין צורך לגעת במחשב.`;

  /* The engine's own row, so the card stops short of calling it offline for
     an unknown reason. `status: 'offline'` is what the engine writes on the
     owner's machine for the same instant; attention_message carries the why,
     and the next heartbeat from the new copy overwrites both. */
  const rows = await db.from('social_workers').select('name').limit(5);
  await Promise.all(
    (rows.data ?? []).map((r) =>
      db
        .from('social_workers')
        .update({ status: 'offline', attention_message: message, last_seen_at: new Date().toISOString() })
        .eq('name', (r as { name: string }).name),
    ),
  );
  /* And in the log, under the SAME event the owner's machine uses, so the feed
     renders it with the icon and wording it already has. */
  await db.from('social_activity_log').insert({ level: 'info', event: 'worker_self_update', message, meta: { version: next, managed: true } });
}

/* ------------------------------------------------------------- the data */

/*
 * Everything the dashboard shows, in one read, every few seconds while a
 * window is open. Read-only and tenant-scoped by the policies themselves —
 * this process holds the person's own token and nothing more, so it can see
 * exactly what their dashboard on the website sees, and no more.
 */
const TAB_OF: Record<QueueStatus, 'active' | 'waiting' | 'done' | 'failed'> = {
  publishing: 'active',
  awaiting_confirmation: 'active',
  scheduled: 'waiting',
  manual_pending: 'waiting',
  paused: 'waiting',
  needs_attention: 'waiting',
  published: 'done',
  failed: 'failed',
  skipped: 'failed',
};

async function readData() {
  const session = readSession();
  if (!session) return null;
  const db = readerFor(session.access_token);
  const since = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);

  const [queue, activity, workers] = await Promise.all([
    db
      .from('social_queue')
      /* The group's name comes along through the foreign key rather than in a
         second round trip, and row-level security applies to the embedded
         table exactly as it does to this one. */
      .select('id, status, step, scheduled_at, published_at, error, campaign_id, target:social_targets(name)')
      .gte('scheduled_at', since)
      .order('scheduled_at', { ascending: false })
      .limit(400),
    db
      .from('social_activity_log')
      /*
       * ─── 19.12.2026 · `at`, NOT `created_at` ─────────────────────────────
       *
       * social_activity_log is the one table in this schema whose timestamp
       * is not called created_at (social-schema.sql:231, and its index is
       * built on it). This window asked for created_at anyway, so PostgREST
       * answered 42703 — "column does not exist" — and went on answering it
       * SIX TIMES A MINUTE, every minute, for at least sixteen hours before
       * anybody looked: 360 failed requests an hour, burning database CPU to
       * produce nothing, with the activity list on the window simply empty.
       *
       * plan.ts:50 carries a comment about this exact trap, from the last
       * time it was paid for. Two readers of one table, one of them right.
       */
      .select('id, at, level, event, message, meta')
      .order('at', { ascending: false })
      .limit(60),
    db
      .from('social_workers')
      .select('name, status, browser_state, login_stage, fb_user_id, fb_user_name, fb_avatar_url, last_seen_at, version')
      .limit(5),
  ]);

  if (queue.error) return { error: queue.error.message };
  /*
   * AND A READ THAT FAILS IS NOT ALLOWED TO FAIL IN SILENCE.
   *
   * The queue decides whether this window can draw at all, so its error ends
   * the function. The other two are not worth a blank window — an empty
   * activity list is survivable where no queue is not. But "survivable" was
   * read as "ignorable": `activity.error` was never looked at once, which is
   * the only reason a column name that has been wrong since the file was
   * written took sixteen hours of 42703 to notice. Now it reaches the log the
   * owner can actually send on.
   */
  for (const [what, res] of [['activity', activity], ['workers', workers]] as const) {
    if (res.error) console.error(`[window] ${what} read failed: ${res.error.message}`);
  }

  type Row = {
    id: string; status: QueueStatus; step: string; error: string;
    scheduled_at: string; published_at: string | null;
    target: { name: string } | { name: string }[] | null;
  };
  const rows = (queue.data ?? []) as Row[];
  const groupOf = (r: Row) => (Array.isArray(r.target) ? r.target[0]?.name : r.target?.name) ?? '';
  const counts = { all: rows.length, active: 0, waiting: 0, done: 0, failed: 0 };
  let doneToday = 0;
  let lastAt: string | null = null;
  for (const r of rows) {
    counts[TAB_OF[r.status] ?? 'waiting'] += 1;
    if (r.published_at) {
      if (new Date(r.published_at) >= midnight) doneToday += 1;
      if (!lastAt || r.published_at > lastAt) lastAt = r.published_at;
    }
  }
  const next = rows
    .filter((r) => QUEUE_LIFECYCLE[r.status] === 'waiting' && r.scheduled_at)
    .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at))
    .find((r) => new Date(r.scheduled_at).getTime() > Date.now() - 3600_000);

  return {
    counts,
    doneToday,
    lastAt,
    nextAt: next?.scheduled_at ?? null,
    needsHuman: rows.filter((r) => NEEDS_HUMAN_STATUSES.includes(r.status)).length,
    tasks: rows.slice(0, 200).map((r) => ({
      id: r.id,
      status: r.status,
      tab: TAB_OF[r.status] ?? 'waiting',
      step: r.step,
      error: r.error,
      target: groupOf(r),
      scheduledAt: r.scheduled_at,
      publishedAt: r.published_at,
    })),
    activity: ((activity.data ?? []) as { id: string; level: string; event: string; message: string; at: string }[]).map((a) => ({
      id: a.id,
      kind: activityKind({ event: a.event, level: a.level as 'info' | 'warn' | 'error' }),
      level: a.level,
      event: a.event,
      message: a.message,
      at: a.at,
    })),
    machine: (workers.data ?? [])[0] ?? null,
  };
}

let dataTimer: NodeJS.Timeout | null = null;
async function pushData(): Promise<void> {
  try {
    const data = await readData();
    if (data) send('data', data);
  } catch (err) {
    send('data', { error: err instanceof Error ? err.message : String(err) });
  }
}
function startPolling(): void {
  if (dataTimer) return;
  void pushData();
  dataTimer = setInterval(() => {
    /* Nothing to draw on means nothing to fetch. A hidden window must not keep
       a laptop's radio awake every ten seconds for numbers nobody sees. */
    const visible = [win, mini].some((w) => w && !w.isDestroyed() && w.isVisible());
    if (visible) void pushData();
  }, 10_000);
}

/* ------------------------------------------------------------- signing in */

/*
 * THREE WAYS IN, and the reason there is more than one.
 *
 * A password is what people expect and what the design asks for; it is also
 * the same password that opens the dashboard, typed into a program the person
 * cannot read. That is a normal thing for desktop software to ask and it is
 * still worth offering an alternative, so a code by email sits one link away
 * and nothing is ever written to disk but the session that comes back.
 *
 * Google is a redirect, which a desktop app cannot do to itself. It opens the
 * real browser — where the person can see the address bar, which is the whole
 * security argument for OAuth — and catches the answer on a loopback port that
 * exists for the seconds it takes.
 */
function ok(): { ok: true } {
  return { ok: true };
}
function fail(message: string): { ok: false; message: string } {
  return { ok: false, message };
}

async function afterSignIn(): Promise<void> {
  /*
   * A BUSINESS OF THEIR OWN, ON THE FIRST SIGN-IN.
   *
   * Since v16 a person who belongs to no business sees no row and can create
   * none — correct, and until v19 there was nothing anywhere that gave them
   * one. A customer would sign in perfectly and land on an empty dashboard
   * with no explanation. social_claim_workspace() creates it, with default
   * settings, and returns the existing one for anybody who already has it —
   * so this is a no-op for the owner and runs exactly once per customer.
   *
   * A failure here is reported and does not stop the sign-in: the account is
   * valid either way, and an empty dashboard with a line in the log beats
   * being thrown back to a login screen that will accept the same details.
   */
  const session = readSession();
  if (session) {
    const { error } = await readerFor(session.access_token).rpc('social_claim_workspace', { business_name: '' });
    if (error) say(`לא הצלחנו להכין את סביבת העבודה: ${error.message}`, 'err');
  }
  send('worker:state', workerState());
  stopWorker();
  startWorker();
  startPolling();
  updateTray();
}

/*
 * THE FACEBOOK CONNECTION, STARTED FROM HERE.
 *
 * The typing happens on Facebook's own page, in a real Chrome window this
 * machine opens — never in a field of ours. All this does is put a row in the
 * command table that the engine is already polling, which is the same thing
 * the button on the website does. Without it a customer installs the app,
 * signs in, and has nowhere to connect the one account the whole product is
 * about.
 */
async function sendCommand(command: 'login' | 'check' | 'logout' | 'verify', payload?: Record<string, string>) {
  const session = readSession();
  if (!session) return fail('המחשב הזה לא מחובר לחשבון.');
  const { error } = await readerFor(session.access_token)
    .from('social_worker_commands')
    .insert({ worker_id: null, command, ...(payload ? { payload } : {}) });
  if (error) return fail(`לא הצלחנו לשלוח את הבקשה: ${error.message}`);
  say(`נשלחה בקשה למנוע: ${command}`, 'sys');
  return ok();
}
ipcMain.handle('fb:connect', () => sendCommand('login'));
ipcMain.handle('fb:check', () => sendCommand('check'));
ipcMain.handle('fb:disconnect', () => sendCommand('logout'));
ipcMain.handle('fb:verify', (_e, code: string) => sendCommand('verify', { code: String(code ?? '').trim() }));

/*
 * WHAT WENT WRONG, IN HEBREW, WITH THE NEXT STEP NAMED.
 *
 * This was two lines: "invalid login" became "המייל או הסיסמה לא נכונים" and
 * every other ending was printed in English behind a Hebrew prefix. Both
 * halves misled the first customer who ever used this screen. He had an
 * account, he typed it correctly, and he was told his details were wrong —
 * because an account whose address has not been CONFIRMED yet is refused with
 * a DIFFERENT error, which went out to somebody who reads Hebrew as
 * "ההתחברות נכשלה: Email not confirmed".
 *
 * So every ending a person can actually reach is named here, and each one says
 * what to do next rather than what failed. The ones that matter:
 *
 *   * the address was never confirmed. The account exists and the password is
 *     right; the way in is the code-by-email link further down this screen,
 *     which confirms the address on its way through.
 *   * there is no account with this address. The password route cannot tell
 *     this apart from a wrong password — GoTrue deliberately answers both the
 *     same, so that a stranger cannot use this form to discover who has an
 *     account — but the code route CAN, and says so.
 *   * the details really are wrong.
 *   * the address or the key this build carries is not accepted. That is our
 *     mistake, not a typing mistake, and it must not be worded as one: it is
 *     what an installer built against the wrong Supabase project does, and it
 *     would have every customer retyping a password that was never the
 *     problem.
 *
 * The raw text goes to the technical log and never on screen: it is English,
 * it names internals, and it is the one thing worth having when a customer
 * calls. GoTrue's messages carry no password and no token, so there is nothing
 * in them that must not be written down.
 */
const CONFIRM_FIRST =
  'החשבון קיים, אבל כתובת המייל עוד לא אושרה. פתחו את ההודעה שקיבלתם ולחצו על הקישור שבה — או לחצו כאן למטה על "להתחבר בלי סיסמה — קוד למייל", וזה מאשר את הכתובת בדרך.';
const NO_ACCOUNT =
  'אין חשבון עם המייל הזה. פותחים חשבון באתר — "צור חשבון חדש" למטה — ואחר כך נכנסים לכאן עם אותו מייל.';
const WRONG_DETAILS =
  'המייל או הסיסמה לא נכונים. אם פתחתם את החשבון עכשיו — צריך קודם לאשר את המייל; ואם שכחתם את הסיסמה, אפשר להיכנס עם קוד למייל בקישור שלמטה.';
const OUR_FAULT =
  'התוכנה הזאת לא מצליחה לדבר עם המערכת שלנו. זו לא טעות שלכם ולא בעיה בסיסמה — כדאי לפנות אלינו.';

function authTrouble(error: { message: string; status?: number }): { ok: false; message: string } {
  const text = error.message.toLowerCase();
  const status = error.status;
  say(`ההתחברות נדחתה: ${error.message}${status ? ` (${status})` : ''}`, 'err');
  if (text.includes('not confirmed')) return fail(CONFIRM_FIRST);
  if (text.includes('signups not allowed') || text.includes('user not found')) return fail(NO_ACCOUNT);
  if (text.includes('invalid login')) return fail(WRONG_DETAILS);
  if (text.includes('rate limit') || text.includes('too many') || status === 429) {
    return fail('יותר מדי ניסיונות. נסו שוב בעוד דקה.');
  }
  /* BEFORE the 401 below, and that order is the whole point: a code that has
     run out comes back as a 401 too, and calling that "our mistake" would
     leave somebody waiting for us instead of asking for a fresh code. */
  if (text.includes('expired') || text.includes('token') || text.includes('otp')) {
    return fail('הקוד לא נכון או שפג תוקפו. בקשו קוד חדש ונסו שוב.');
  }
  /* "Invalid API key" is a 401 and is ours; a wrong password is a 400. */
  if (text.includes('api key') || text.includes('jwt') || status === 401 || status === 403) return fail(OUR_FAULT);
  if (text.includes('fetch') || text.includes('network') || text.includes('timeout')) {
    return fail('אין חיבור לאינטרנט, או שהחיבור נפל באמצע. בדקו את הרשת ונסו שוב.');
  }
  return fail(`ההתחברות נכשלה: ${error.message}`);
}

ipcMain.handle('auth:password', async (_e, { email, password }: { email: string; password: string }) => {
  if (!email?.includes('@')) return fail('כתובת המייל לא נראית תקינה.');
  if (!password) return fail('צריך להקליד סיסמה.');
  const { error } = await authClient().auth.signInWithPassword({ email, password });
  if (error) return authTrouble(error);
  await afterSignIn();
  return ok();
});

ipcMain.handle('auth:otp-send', async (_e, { email }: { email: string }) => {
  if (!email?.includes('@')) return fail('כתובת המייל לא נראית תקינה.');
  /* shouldCreateUser stays false: signing up belongs on the website, where a
     person can read what they are agreeing to, and a typo here would make a
     second empty account and explain nothing. */
  const { error } = await authClient().auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
  /*
   * THIS IS THE ROUTE THAT CAN TELL THE TWO APART. With shouldCreateUser
   * false, an address that has no account comes back as "Signups not allowed
   * for otp" — so a customer who is sure of his details and is refused by the
   * password form can press this and find out, in one sentence, whether the
   * account exists at all. It is also the way IN for an account whose address
   * was never confirmed: verifying the code confirms the address.
   */
  if (error) return authTrouble(error);
  return ok();
});

ipcMain.handle('auth:otp-verify', async (_e, { email, token }: { email: string; token: string }) => {
  const clean = String(token ?? '').trim();
  const hash = clean.match(/[?&#]token_hash=([^&\s#]+)/i);
  const client = authClient();
  /* A code, or the whole link pasted: which of the two Supabase sends depends
     on one line in an email template, and the default is the link. */
  const { error } = hash
    ? await client.auth.verifyOtp({ token_hash: decodeURIComponent(hash[1]), type: 'email' })
    : await client.auth.verifyOtp({ email, token: clean.replace(/\s/g, ''), type: 'email' });
  if (error) return authTrouble(error);
  await afterSignIn();
  return ok();
});

ipcMain.handle('auth:google', async () => {
  const client = authClient();
  /* A port the operating system picks, bound to the loopback only: nothing
     outside this machine can reach it, and it is closed the moment it answers
     once or two minutes pass, whichever comes first. */
  return await new Promise<{ ok: boolean; message?: string }>((resolve) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const code = url.searchParams.get('code');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end('<meta charset="utf-8"><body style="font-family:sans-serif;direction:rtl;padding:3rem">אפשר לחזור ל-ANX Worker.</body>');
      server.close();
      clearTimeout(timer);
      if (!code) return resolve(fail('לא קיבלנו תשובה מגוגל.'));
      const { error } = await client.auth.exchangeCodeForSession(code);
      if (error) return resolve(fail(`ההתחברות עם גוגל נכשלה: ${error.message}`));
      await afterSignIn();
      resolve(ok());
    });
    const timer = setTimeout(() => {
      server.close();
      resolve(fail('לא הושלמה התחברות עם גוגל.'));
    }, 120_000);
    server.listen(0, '127.0.0.1', async () => {
      const port = (server.address() as { port: number }).port;
      const { data, error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: `http://127.0.0.1:${port}`, skipBrowserRedirect: true },
      });
      if (error || !data?.url) {
        server.close();
        clearTimeout(timer);
        resolve(fail(error ? `גוגל לא זמין: ${error.message}` : 'גוגל לא מוגדר במערכת.'));
        return;
      }
      await shell.openExternal(data.url);
    });
  });
});

ipcMain.handle('auth:signout', async () => {
  stopWorker();
  try {
    fs.unlinkSync(sessionFile);
  } catch {
    /* already gone */
  }
  reader = null;
  readerToken = '';
  send('worker:state', workerState());
  updateTray();
  return ok();
});

/* ------------------------------------------------------------------- IPC */

ipcMain.handle('app:state', () => ({ ...workerState(), prefs, site: config.siteUrl }));
ipcMain.handle('app:data', () => readData());
ipcMain.handle('prefs:set', (_e, patch: Partial<Prefs>) => {
  prefs = { ...prefs, ...patch };
  writePrefs(prefs);
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: prefs.openAtLogin, args: ['--hidden'] });
  send('prefs', prefs);
  /* The updates screen shows whether it is allowed to download by itself, so
     flipping the toggle in הגדרות has to reach it without a reload. */
  send('updates', updateState());
  return prefs;
});
/*
 * UPDATES. The window asks; this process is the only thing that talks to the
 * feed. `updates:check` is the button, and the state it returns is the same
 * object the automatic check pushes on the 'updates' channel, so the screen
 * has one shape to draw whether a person asked or nobody did.
 */
ipcMain.handle('updates:state', () => updateState());
ipcMain.handle('updates:check', () => checkUpdates());
ipcMain.handle('updates:download', () => downloadUpdate());
ipcMain.handle('updates:install', () => installUpdate());

ipcMain.on('worker:answer', (_e, text: string) => {
  worker?.stdin?.write(`${String(text)}\n`);
  say(String(text), 'you');
});
ipcMain.on('app:open-site', () => void shell.openExternal(config.siteUrl));
ipcMain.on('app:restart', () => { stopWorker(); startWorker(); });
ipcMain.on('app:pause', (_e, next: boolean) => {
  paused = !!next;
  if (paused) stopWorker();
  else startWorker();
  updateTray();
  send('worker:state', workerState());
});
ipcMain.on('app:mini', () => toggleMini());
ipcMain.on('app:open-main', () => { createWindow(); mini?.close(); });
ipcMain.on('app:quit', () => { quitting = true; stopWorker(); app.quit(); });

/* ------------------------------------------------------------------ tray */

function updateTray(): void {
  if (!tray) return;
  const signedIn = !!readSession();
  const label = !signedIn ? '○ לא מחובר' : paused ? '❚❚ מושהה' : '● פעיל';
  tray.setToolTip(`ANX Worker — ${label.slice(2)}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'ANX Worker', enabled: false },
      { label, enabled: false },
      { type: 'separator' },
      { label: 'פתח את המערכת', click: createWindow },
      { label: 'תצוגה מוקטנת', click: toggleMini },
      { type: 'separator' },
      { label: 'השהה', enabled: signedIn && !paused, click: () => { paused = true; stopWorker(); updateTray(); send('worker:state', workerState()); } },
      { label: 'המשך', enabled: signedIn && paused, click: () => { paused = false; startWorker(); updateTray(); send('worker:state', workerState()); } },
      { type: 'separator' },
      { label: 'הדשבורד באתר', click: () => void shell.openExternal(config.siteUrl) },
      { label: 'הגדרות', click: () => { createWindow(); send('nav', 'settings'); } },
      ...(updateState().status === 'ready'
        ? [{ label: `התקן עדכון ${updateState().next ?? ''} והפעל מחדש`, click: () => { installUpdate(); } }]
        : []),
      { type: 'separator' },
      { label: 'יציאה (מפסיק לפרסם)', click: () => { quitting = true; stopWorker(); app.quit(); } },
    ]),
  );
}

/* ----------------------------------------------------------------- start */

if (!app.requestSingleInstanceLock()) {
  /* A second double-click focuses the copy that is already publishing, rather
     than starting a rival that fights it for the same queue rows. */
  app.quit();
} else {
  app.on('second-instance', createWindow);

  app.whenReady().then(() => {
    try {
      const icon = nativeImage.createFromPath(path.join(here, 'icon.png'));
      tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
      tray.on('click', createWindow);
      updateTray();
    } catch (err) {
      /* No system tray on this desktop. It costs the icon, not the app. */
      console.error('[app] אין סמל ליד השעון:', err instanceof Error ? err.message : err);
    }

    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: prefs.openAtLogin, args: ['--hidden'] });

    const hidden = process.argv.includes('--hidden') || prefs.startMinimized;
    if (!hidden) createWindow();

    initUpdates({
      /* The tray is the only thing a person sees when the window is hidden,
         which is most of the time, so a downloaded update has to reach it. */
      send: (channel, payload) => { send(channel, payload); updateTray(); },
      say,
      autoEnabled: () => prefs.autoUpdates,
      /* Installing replaces this process. The engine is a CHILD of it, and a
         child that outlives the parent would fight the new copy for the same
         queue rows — two browsers, one post, both convinced they should send
         it. So it is stopped first, and `quitting` is set so the window's
         close handler hides nothing and the quit actually completes.
         AND IT SAYS SO ON THE DASHBOARD BEFORE IT GOES — see announceRestart. */
      beforeInstall: async () => {
        quitting = true;
        await announceRestart();
        await stopWorkerAndWait();
      },
      safeToInstall,
    });

    if (readSession()) {
      startWorker();
      startPolling();
    } else {
      say('אין עדיין חשבון מחובר במחשב הזה.', 'sys');
    }
  });

  /* Closing the last window must not end the process — that is the tray's
     entire purpose, and a post due at 14:00 must survive somebody tidying
     their desktop. */
  app.on('window-all-closed', () => {
    if (!prefs.keepRunning) app.quit();
  });
  app.on('before-quit', () => { quitting = true; stopWorker(); });
}
