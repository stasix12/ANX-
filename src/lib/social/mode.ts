'use client';

import { useSyncExternalStore } from 'react';

/*
 * ─── 12.12.2026 · מצב כהה / מצב בהיר ─────────────────────────────────────
 *
 *   "בהגדרות תשאיר כפתור / מצב כהה ומצב בהיר. הבהיר זה מה שהיה לפני."
 *
 * ONE ATTRIBUTE ON <html>, AND THAT IS THE WHOLE MECHANISM. The palette lives
 * in globals.css: `.social-theme` resolves the token names to the dark values
 * and `html[data-social-mode='light'] .social-theme` resolves the same names
 * to the light ones. Nothing else in the product knows a mode exists — the
 * screens were already written in token names, which is what made the dark
 * mode one CSS block instead of a sweep through two hundred files, and it is
 * what makes a switch between them cost one attribute.
 *
 * WHY NOT A CLASS ON THE THEME DIV. React renders that div, so an attribute
 * written onto it from outside React is a thing React may overwrite on its
 * next render of that subtree, and a thing the server and the client can
 * disagree about during hydration. <html> is outside the tree React owns:
 * nobody reconciles it, and the inline boot script in the /social layout can
 * set it BEFORE the first paint — which is the only way a customer who chose
 * light never sees a dark frame flash first. That script and `applyToDocument`
 * below write exactly the same three things, and the test pins them together.
 *
 * DARK IS THE DEFAULT. A fresh install, a cleared browser and a device that
 * refuses storage all land on the owner's reference, not on a guess from the
 * operating system: he asked for a dark app with a light mode kept beside it,
 * not for whatever the phone happens to be set to this week.
 *
 * The shape of this file is the language store's, deliberately — same module
 * store, same boot-after-hydration rule, same reason for not being a context
 * (a provider would have to be mounted in the layout every screen renders
 * through). Read src/lib/social/i18n.ts if the reasoning there is wanted.
 */

export type Mode = 'dark' | 'light';

/** The two modes, in the order the switch draws them. */
export const MODES: { code: Mode; he: string; ru: string }[] = [
  { code: 'dark', he: 'כהה', ru: 'Тёмная' },
  { code: 'light', he: 'בהיר', ru: 'Светлая' },
];

export const MODE_KEY = 'anx.social.mode';

/**
 * The page colour each mode paints, which is ALSO what the browser chrome is
 * told. These two are the same literals as `--color-ink-950` in each block of
 * globals.css, and they are written twice for the reason that file states: an
 * ancestor cannot read a variable its own descendant declares. The guard in
 * worker/test/theme-mode.test.ts reads both files and fails if they drift.
 */
export const GROUND: Record<Mode, string> = {
  /*
   * NOT --color-ink-950 any more, and the distinction is the point. Since the
   * page became the reference's two ramps (globals.css), ink-950 is the
   * darkest ground a CARD or a control sits on, while the colour the DOCUMENT
   * shows — the overscroll gap, the strip behind the browser's own chrome,
   * the band under an installed app's status bar — is the midpoint of those
   * two ramps. That is this value, and it is the one <html> carries.
   */
  dark: '#1b3e52',
  light: '#eaf1fd',
};

export const DEFAULT_MODE: Mode = 'dark';

let current: Mode = DEFAULT_MODE;
let booted = false;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function isMode(v: unknown): v is Mode {
  return v === 'dark' || v === 'light';
}

/**
 * The three things a mode change has to reach, all of them outside React:
 *
 *  1. the attribute the palette is selected by;
 *  2. `color-scheme`, which is what makes the browser's own furniture — a
 *     scrollbar, a date picker, the inside of a <select> — match the app
 *     instead of staying the light default on a dark page;
 *  3. the theme-colour meta, which is the strip behind the status bar on the
 *     installed phone app. The layout declares it statically for the default
 *     mode; a customer on the other one would otherwise keep the wrong strip
 *     for the whole session.
 */
function applyToDocument(mode: Mode) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-social-mode', mode);
  root.style.colorScheme = mode;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', GROUND[mode]);
}

export function getMode(): Mode {
  return current;
}

export function setMode(mode: Mode): void {
  if (!isMode(mode)) return;
  current = mode;
  try {
    window.localStorage.setItem(MODE_KEY, mode);
  } catch {
    /* a locked-down browser may refuse storage; the choice still applies to
       this page, it just will not survive a reload. Never a crash. */
  }
  applyToDocument(mode);
  emit();
}

/*
 * READ ONCE, AFTER HYDRATION, ON PURPOSE — the same rule the language store
 * follows. The server renders the default because it cannot know the choice;
 * if this store answered "light" during hydration the markup would not match
 * what the server sent and React would discard it.
 *
 * The COLOURS are not waiting for this. The boot script in the layout has
 * already put the attribute on <html> by the time anything paints, so what
 * this call actually fixes is the switch's own aria-pressed — one frame, no
 * mismatch, and no flash either.
 */
export function bootMode(): void {
  if (booted || typeof window === 'undefined') return;
  booted = true;
  let saved: string | null = null;
  try {
    saved = window.localStorage.getItem(MODE_KEY);
  } catch {
    saved = null;
  }
  const next: Mode = isMode(saved) ? saved : DEFAULT_MODE;
  current = next;
  applyToDocument(next);
  emit();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useMode(): Mode {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => DEFAULT_MODE,
  );
}

/**
 * THE BOOT SCRIPT, as a string, so the layout and this store cannot drift.
 *
 * It runs inline, synchronously, before the app's markup is parsed — which is
 * what makes the choice flash-free. Everything it touches is the same three
 * things `applyToDocument` touches, written in ES5 with no bundler help
 * because it executes before any bundle does. A browser that refuses storage
 * falls through the catch and keeps the default.
 */
export const MODE_BOOT_SCRIPT = `(function(){try{var m=localStorage.getItem('${MODE_KEY}');if(m!=='light'&&m!=='dark'){m='${DEFAULT_MODE}';}var r=document.documentElement;r.setAttribute('data-social-mode',m);r.style.colorScheme=m;var e=document.querySelector('meta[name="theme-color"]');if(e){e.setAttribute('content',m==='light'?'${GROUND.light}':'${GROUND.dark}');}}catch(x){}})();`;
