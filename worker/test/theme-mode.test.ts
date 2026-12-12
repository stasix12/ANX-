/*
 * ─── 12.12.2026 · מצב כהה / מצב בהיר — שומר ההגדרה ──────────────────────
 *
 *   "בהגדרות תשאיר כפתור / מצב כהה ומצב בהיר. הבהיר זה מה שהיה לפני."
 *
 * The two halves of that sentence are two different claims, and this file
 * exists because only one of them is visible on a screenshot.
 *
 *   1. THERE IS A SWITCH, it is in Settings, and it is wired to a store that
 *      writes the one attribute the palette is selected by.
 *   2. THE LIGHT MODE IS WHAT WAS THERE BEFORE — not a light interpretation
 *      of the dark palette, not a re-derivation. Every value is pinned here
 *      against the theme that shipped before the dark mode landed, so a
 *      future repaint of the dark side cannot quietly drag the light side
 *      with it.
 *
 * And a third thing nobody would notice until a customer did: a token
 * declared in one block and missing from the other. The product reads token
 * NAMES, so a token the light block forgets does not fail to build — it falls
 * through to whatever the storefront happens to declare, which is a different
 * product's palette leaking into this one. The leak check below is the reason
 * both blocks are written out in full.
 */
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { DEFAULT_MODE, GROUND, MODE_BOOT_SCRIPT, MODE_KEY, MODES } from '../../src/lib/social/mode';

const css = readFileSync('src/app/globals.css', 'utf8');

/** The tokens one theme block declares, by name — the same slice the contrast
 *  guard takes, for the same reason: brace-bounded, never a fixed window. */
function tokensOf(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  assert.ok(start > -1, `block not found: ${selector}`);
  const open = css.indexOf('{', start);
  const end = css.indexOf('\n}', open);
  assert.ok(end > -1, `block never closes: ${selector}`);
  const out: Record<string, string> = {};
  for (const m of css.slice(open, end).matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) {
    out[m[1]] = m[2].trim();
  }
  return out;
}

const dark = tokensOf('.social-theme {');
const light = tokensOf("html[data-social-mode='light'] .social-theme {");

let checks = 0;
const fail: string[] = [];
const ok = (cond: boolean, msg: string) => {
  checks += 1;
  if (!cond) fail.push(msg);
};

/* ── 1. no token declared in one mode and forgotten in the other ──────────
 *
 * The radius tokens are the documented exception: they are not colour, they
 * do not change between modes, and the light block deliberately inherits the
 * dark block's. Anything else missing is a leak to the storefront's palette.
 */
const SHARED_EXEMPT = new Set(['--radius-card', '--radius-tile', '--radius-sheet', '--radius-xl', '--radius-lg']);
for (const name of Object.keys(dark)) {
  if (SHARED_EXEMPT.has(name)) continue;
  ok(name in light, `--${name.slice(2)} is declared in the dark mode and missing from the light one`);
}
for (const name of Object.keys(light)) {
  ok(name in dark, `--${name.slice(2)} is declared in the light mode and missing from the dark one`);
}

/* ── 2. the light mode IS the theme that shipped before ───────────────────
 *
 * Lifted verbatim out of git c9d9636^:src/app/globals.css — the last commit
 * before the dark mode. success-300 and warning-300 are the two the old block
 * inherited from the storefront's @theme rather than stating, pinned here at
 * the values it inherited, because the dark block states them and a mode that
 * silently falls back to another product's palette is a bug waiting.
 */
const BEFORE: Record<string, string> = {
  '--color-ink-950': '#eaf1fd',
  '--color-ink-900': '#ffffff',
  '--color-ink-850': '#ffffff',
  '--color-ink-800': '#e4edfc',
  '--color-ink-700': '#d4e2f7',
  '--color-ink-600': '#6f8ab5',
  '--color-mist-100': '#0d1a2d',
  '--color-mist-300': '#46566f',
  '--color-mist-500': '#5a6a80',
  '--color-brand-300': '#2563eb',
  '--color-brand-400': '#1550c4',
  '--color-brand-500': '#1557d6',
  '--color-brand-600': '#1244ab',
  '--color-brand-700': '#0e3686',
  '--color-on-brand': '#ffffff',
  '--color-chart-good': '#16a34a',
  '--color-chart-bad': '#ef4444',
  '--color-success-300': '#16a34a',
  '--color-success-400': '#067647',
  '--color-success-500': '#047857',
  '--color-error-300': '#f04438',
  '--color-error-400': '#b42318',
  '--color-error-500': '#b42318',
  '--color-warning-300': '#f59e0b',
  '--color-warning-400': '#b54708',
  '--color-on-state': '#ffffff',
  '--color-shadow': '#0b2545',
};
for (const [name, want] of Object.entries(BEFORE)) {
  ok(light[name] === want, `light mode ${name} should be ${want} (what it was before), got ${light[name]}`);
}

/* ── 3. the four elevation steps are a property of the GROUND ─────────────
 *
 * The light theme seats a card with 3% and lifts it with 6%; over the dark
 * card those two are nothing at all. So each mode states its own four, and
 * they have to actually differ — collapsing them to one set is the specific
 * regression that would make either the dark app flat or the light app dirty.
 */
const STEPS = ['--shadow-contact', '--shadow-ambient', '--shadow-lift', '--shadow-cast'] as const;
const pct = (v: string | undefined) => /\s(\d+)%/.exec(v ?? '')?.[1];
for (const step of STEPS) {
  ok(!!pct(dark[step]), `${step} must be declared in the dark mode as a percentage of --color-shadow`);
  ok(!!pct(light[step]), `${step} must be declared in the light mode as a percentage of --color-shadow`);
  ok(
    pct(dark[step]) !== pct(light[step]),
    `${step} is ${pct(dark[step])}% in both modes — a dark ground needs a stronger shadow than a light one`,
  );
  ok(
    Number(pct(dark[step])) > Number(pct(light[step])),
    `${step} is weaker on the dark ground (${pct(dark[step])}%) than on the light one (${pct(light[step])}%)`,
  );
}
/* ── 4. the page colour is written in three files and may not drift ───────
 *
 * An ancestor cannot read a variable its own descendant declares, so <html>
 * and <body> carry the ground as a literal, the mode store carries it again
 * for the browser-chrome meta, and the theme blocks carry it as a token. Four
 * copies of two colours; this is what keeps them one colour each.
 */
/*
 * GROUND is what the DOCUMENT shows — <html>, the overscroll gap, the strip
 * behind the browser's chrome — and since the dark page became two sampled
 * ramps that is no longer --color-ink-950, which is the darkest ground a CARD
 * sits on. The light mode never grew a gradient, so there the two are still
 * the same colour and that is still asserted.
 */
ok(GROUND.light === light['--color-ink-950'], `mode.ts GROUND.light (${GROUND.light}) !== light --color-ink-950 (${light['--color-ink-950']})`);
{
  const layoutSrc = readFileSync('src/app/social/layout.tsx', 'utf8');
  ok(
    layoutSrc.includes(`themeColor: '${GROUND.dark}'`),
    `the layout's static themeColor must be GROUND.dark (${GROUND.dark}) — it is what an installed app shows before the boot script runs`,
  );
  const manifestSrc = readFileSync('src/app/social/manifest.ts', 'utf8');
  ok(manifestSrc.includes(GROUND.dark), `the manifest's colours must be GROUND.dark (${GROUND.dark})`);
}
/*
 * THE FIRST RULE WITH THIS SELECTOR IS NOT NECESSARILY THE GROUND. Since
 * /social opted out of the stylesheet's smooth scrolling there are two
 * `html:has(.social-theme)` rules in this file, and the scroll one comes
 * first — which is exactly what this helper used to read, and it reported
 * the ground missing. It scans every rule with the selector and takes the
 * one that actually declares a background.
 */
const groundRule = (sel: string) => {
  let at = css.indexOf(sel);
  assert.ok(at > -1, `ground rule not found: ${sel}`);
  while (at > -1) {
    const hex = /background-color:\s*(#[0-9a-f]{6})/i.exec(css.slice(at, css.indexOf('}', at)))?.[1];
    if (hex) return hex;
    at = css.indexOf(sel, at + sel.length);
  }
  return undefined;
};
/*
 * ─── 12.12.2026 · הקרקע על <html> בלבד, וה-body שקוף ─────────────
 *
 * Both used to carry it. In the root stacking context <body>'s background
 * paints AFTER a negative-z-index ::before, so the opaque body was covering
 * the page's own gradient — drawn every frame and never seen. <html> keeps
 * the colour, because it is the canvas, the overscroll gap and the strip
 * behind the browser's chrome; <body> must stay transparent for the pools to
 * reach the screen. The pixel check in dashboard-size.test.ts is what proves
 * they do; these three are what keep the rule itself from drifting back.
 */
ok(groundRule('html:has(.social-theme) {') === GROUND.dark, 'the html ground is not the dark mode page colour');
ok(groundRule("html[data-social-mode='light']:has(.social-theme) {") === GROUND.light, 'the light html ground is not the light mode page colour');
{
  const at = css.indexOf('body:has(.social-theme) {');
  ok(at > -1, 'the body half of the ground rule is gone entirely — it has to be there, and transparent');
  ok(
    /background-color:\s*transparent/.test(css.slice(at, css.indexOf('}', at))),
    'body must be TRANSPARENT under .social-theme: an opaque body paints over the page\'s own gradient',
  );
}
ok(
  css.includes(`html[data-social-mode='light'] body:has(.social-theme)::before`),
  'the light mode must switch the gradient pools off — the theme it restores had none',
);

/* ── 4b. the page's own ramps are grounds, and text stands on them ──────
 *
 *   "הגרדיאנט כאן יותר צבעוני תעשה 1-1 רפרנס מחייב."
 *
 * The page is two vertical ramps sampled off his reference, so the fine print
 * standing on it does not stand on --color-ink-950 — it stands on whichever
 * stop it happens to be over. The contrast guard measures DECLARED pairs and
 * cannot see a gradient stop, so every stop of both ramps is measured here.
 *
 * The tightest is the warm grey at the top of the left ramp, which is why
 * mist-500 is #9FB2C1 rather than the #96ABBB the darker ground allowed.
 */
{
  const lin = (v: number) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  };
  const cr = (a: string, b: string) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const stopsOf = (selector: string) => {
    const at = css.indexOf(selector);
    ok(at > -1, `the dark page is missing ${selector}`);
    const rule = css.slice(at, css.indexOf('\n}', at));
    return [...rule.matchAll(/#([0-9a-f]{6})\s+\d+%/g)].map((m) => `#${m[1]}`);
  };
  const right = stopsOf('body:has(.social-theme)::before {');
  const left = stopsOf('body:has(.social-theme)::after {');
  ok(right.length >= 8, `the right-hand ramp has ${right.length} stops — the reference was sampled at 16`);
  ok(left.length >= 8, `the left-hand ramp has ${left.length} stops — the reference was sampled at 14`);
  ok(
    /mask-image:\s*linear-gradient\(to right/.test(css.slice(css.indexOf('body:has(.social-theme)::after {'))),
    'the left ramp must be masked out across the page, or it covers the right one whole',
  );
  for (const ground of [...right, ...left, dark['--color-ink-950']]) {
    for (const fg of ['--color-mist-500', '--color-mist-100'] as const) {
      const got = cr(dark[fg], ground);
      ok(got >= 4.5, `${fg.slice(8)} on the page's ${ground} measures ${got.toFixed(2)}:1 — under the 4.5:1 body text needs`);
    }
  }
  /* And the light mode has no ramps at all, which is what it shipped with. */
  const lightBefore = css.indexOf("html[data-social-mode='light'] body:has(.social-theme)::before");
  ok(lightBefore > -1, 'the light mode still flattens the page');
  ok(
    /background-image:\s*none/.test(css.slice(lightBefore, css.indexOf('}', lightBefore))),
    'and flattens it rather than recolouring it — the theme it restores had a flat page',
  );
  const lightAfter = css.indexOf("html[data-social-mode='light'] body:has(.social-theme)::after");
  ok(lightAfter > -1, 'the light mode must switch the second layer off too');
  ok(
    /display:\s*none/.test(css.slice(lightAfter, css.indexOf('}', lightAfter))),
    'the left ramp has no background-color to clear, so it has to be removed outright',
  );
}

/* ── 4c. a literal inside a .social-theme rule needs a light twin ───────
 *
 * While every `.social-theme` rule was written in TOKENS, the light mode
 * needed almost no rules of its own: the same names re-resolved and the
 * component came out the light palette by itself. That stops the moment a
 * rule holds a literal — and .grad-hero now does, because its stops are the
 * dark page's sampled colours, which exist only in the dark. The band went
 * out teal on a white card for exactly one build, and only a rendered
 * screenshot showed it.
 *
 * So: any `.social-theme` rule that paints a background-image from literal
 * hexes must have a `html[data-social-mode='light']` rule for the same
 * selector. A token-only rule needs nothing and is left alone.
 */
{
  const seen: string[] = [];
  /* ^ under /m, not a bare \n: package.test.ts enforces that rule because a
     \n never matches on the Windows runner that builds the installer. */
  for (const m of css.matchAll(/^(\.social-theme [^{\r\n]*)\{([^}]*)\}/gm)) {
    const selector = m[1].trim();
    const body = m[2];
    if (!/background-image:[^;]*#[0-9a-f]{6}/i.test(body)) continue;
    seen.push(selector);
    ok(
      css.includes(`html[data-social-mode='light'] ${selector} {`),
      `${selector} paints a literal colour, so the light mode inherits the dark one — give it a html[data-social-mode='light'] rule`,
    );
  }
  /* Asserted so a renamed class cannot make this guard silently cover nothing. */
  ok(seen.length >= 1, 'no .social-theme rule paints a literal background-image — if that is deliberate, this check has nothing left to guard');
}

/* ── 5. the boot script and the store write the same three things ──────────
 *
 * The script runs before any bundle and therefore cannot import the store, so
 * the two are the same lines written twice. These are the assertions that keep
 * them the same lines.
 */
for (const needle of ['data-social-mode', 'colorScheme', 'theme-color', MODE_KEY, GROUND.light, GROUND.dark, DEFAULT_MODE]) {
  ok(MODE_BOOT_SCRIPT.includes(needle), `the boot script must carry ${needle}`);
}
ok(MODE_BOOT_SCRIPT.includes('try'), 'the boot script must survive a browser that refuses storage');
ok(!/\b(const|let|=>)\b/.test(MODE_BOOT_SCRIPT), 'the boot script runs before any transpiler — keep it ES5');
const store = readFileSync('src/lib/social/mode.ts', 'utf8');
for (const needle of ['data-social-mode', 'colorScheme', 'theme-color']) {
  ok(store.includes(needle), `applyToDocument must also write ${needle}`);
}

/* ── 6. the switch exists, is in Settings, and is the default-dark kind ───── */
ok(DEFAULT_MODE === 'dark', `the app is dark out of the box, got ${DEFAULT_MODE}`);
ok(MODES.length === 2 && MODES[0].code === 'dark' && MODES[1].code === 'light', 'two modes, dark first');
for (const m of MODES) {
  ok(m.he.trim().length > 0 && m.ru.trim().length > 0, `mode ${m.code} needs a word in both languages`);
}
const settings = readFileSync('src/app/social/settings/page.tsx', 'utf8');
ok(settings.includes('<ModeSwitch />'), 'Settings must render the mode switch');
ok(settings.includes("from '@/components/social/ModeSwitch'"), 'Settings must import the mode switch');
ok(/מצב תצוגה/.test(settings), 'the card needs its heading');
const layout = readFileSync('src/app/social/layout.tsx', 'utf8');
ok(layout.includes('MODE_BOOT_SCRIPT'), 'the layout must run the boot script, or the light mode flashes dark first');
const themeDiv = layout.indexOf('<div className="social-theme">');
ok(themeDiv > -1 && layout.indexOf('MODE_BOOT_SCRIPT', themeDiv) > -1, 'the boot script belongs inside the themed subtree, before the app');
const switchSrc = readFileSync('src/components/social/ModeSwitch.tsx', 'utf8');
ok(switchSrc.includes('aria-pressed'), 'the switch must say which mode is on');
ok(switchSrc.includes('bootMode'), 'the switch must apply the stored choice on mount');
ok(switchSrc.includes("role=\"group\""), 'the two buttons are one group');

/* ── 7. nothing in the product paints a shadow by hand any more ───────────
 *
 * A literal rgba() inside a shadow is how the app ended up with a violet
 * shadow from a theme two swaps ago, invisible on the dark ground and the
 * wrong hue on the light one. Every one of them is a token now, and this is
 * what keeps it that way.
 */
const offenders = execSync(
  `grep -rnoE "shadow-\\[[^]]*rgba?\\([0-9]" src/app/social src/components/social || true`,
  { encoding: 'utf8' },
).trim();
ok(offenders === '', `a shadow is still painted by hand instead of by token:\n  ${offenders.split('\n').join('\n  ')}`);

assert.deepEqual(fail, [], `theme mode guard:\n  ${fail.join('\n  ')}`);
console.log(`theme mode OK — ${checks} assertions, 2 modes, ${Object.keys(light).length} light tokens`);
