import type { Metadata, Viewport } from 'next';
import { CrashLogger } from '@/components/social/CrashLogger';
import { LangBoundary } from '@/components/social/LangBoundary';
import { SocialGate } from '@/components/social/SocialGate';
import { ToastProvider } from '@/components/social/ui';
import { MODE_BOOT_SCRIPT } from '@/lib/social/mode';

export const metadata: Metadata = {
  title: 'הפתרון המבריק — ניהול פרסום',
  description: 'ניהול ופרסום תוכן לפייסבוק: פוסטים, קבוצות, הפצה ומעקב.',
  robots: { index: false, follow: false },
  icons: { apple: '/social/apple-touch-icon.png', icon: '/social/icon-192.png' },
  manifest: '/social/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: 'פרסום',
    /*
     * ─── 12.12.2026 · Dark Mode — והשעון חזר להיות לבן ─────────────
     *
     * 'default' = DARK status-bar glyphs, which is what a light app needs and
     * what this app needed while it was white-purple. On the owner's dark
     * reference a dark clock sits on #102D40 and disappears, which is the
     * same failure this comment recorded in the other direction.
     *
     * 'black-translucent' is also the one setting here that CANNOT follow the
     * mode: iOS reads it from the installed app's metadata and there is no
     * runtime equivalent of it the way there is for theme-color. White glyphs
     * on the light mode's #EAF1FD would be unreadable, so the light mode
     * keeps the translucent bar's own blur instead, and the page's --safe-*
     * insets — which exist for this exact setting — keep content clear of it
     * either way.
     *
     * 'black-translucent' draws WHITE glyphs and lets the page run under the
     * bar — which is why `viewportFit: 'cover'` and the --safe-* insets in
     * globals.css already exist: the layout was built for it when the app was
     * navy, and nothing about that plumbing was removed when the theme went
     * light.
     */
    statusBarStyle: 'black-translucent',
  },
  /*
   * The legacy twin of the meta above, spelled out because Next stopped
   * emitting it: `appleWebApp.capable` now renders only the modern
   * `mobile-web-app-capable`, which iOS did not honour before 17.4. Without
   * one of the two, a home-screen icon opens in Safari with the address bar
   * — the app installed, and still wearing a browser.
   */
  other: { 'apple-mobile-web-app-capable': 'yes' },
  /*
   * Stated here rather than inherited. The root layout's Open Graph block is
   * the storefront's — vacuum handles for Sabrina machines — and /social
   * inherited every field of it, so sending a link to this dashboard over
   * WhatsApp (how a link travels in Israel) previewed the equipment shop.
   * `robots: noindex` above means SEO was never the issue; the preview card
   * was.
   */
  openGraph: {
    title: 'הפתרון המבריק — ניהול פרסום',
    description: 'ניהול ופרסום תוכן לפייסבוק: פוסטים, קבוצות, הפצה ומעקב.',
    type: 'website',
    locale: 'he_IL',
    images: [],
  },
  twitter: { card: 'summary', title: 'הפתרון המבריק — ניהול פרסום', images: [] },
  alternates: { canonical: '/social' },
};

export const viewport: Viewport = {
  /* The browser's own chrome — Android's address bar, the iOS overscroll
     band. It was the light theme's lavender tint; it is the dark page ground
     now, the same #102D40 as --color-ink-950, so the app does not sit in a
     white frame. Written as a literal because this is metadata, not CSS, and
     cannot read a custom property. */
  /* AND IT IS THE DEFAULT MODE'S GROUND, not the only one. Metadata is baked
     at build time and cannot know a choice stored on the device, so the boot
     script in the component below rewrites this meta tag before the first
     paint when the stored mode is the light one, and src/lib/social/mode.ts
     rewrites it again on every switch. The value here is what an installed
     app shows while that script has not run yet, which is the default. */
  themeColor: '#102d40',
  /*
   * 'dark', and it is not cosmetic: colorScheme tells the browser which way
   * to paint the things the page does NOT style — scrollbars, the spinner in
   * a date picker, a dropdown list the OS draws itself, the rubber-band edge.
   * This line has now been wrong in both directions: left on 'dark' after the
   * theme went light, every one of those came up charcoal inside a white app;
   * left on 'light' after the owner's dark reference, they come up white
   * inside a dark one. It follows the theme, and it is the single line that
   * decides what the browser paints where the app does not.
   *
   * (Spelled without the tag name on purpose: the layout guard counts form
   * controls by scanning for them, and a comment naming one is a control it
   * cannot find a label for.)
   */
  colorScheme: 'dark',
  /* ...and, like themeColor above, only the DEFAULT. The boot script sets
     `color-scheme` on the root element for the stored mode, which overrides
     this meta for the rest of the session. */
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  /*
   * The software keyboard must SHRINK the layout, not slide over it.
   *
   * The platform default is `resizes-visual`: the layout viewport stays the
   * full 844px and a `position: fixed` sheet stays pinned to the bottom of it,
   * i.e. behind the keyboard. Measured at 375x844 with the keyboard's line at
   * y=508: the category sheet's only input sat at y=703 and its "הוסף" button
   * at y=731 — the field being typed into and the button that saves it, both
   * hidden. Same for the run editor, the bulk add-groups textarea and the
   * queue tuner's search.
   *
   * With `resizes-content` the layout viewport becomes 375x508, `max-h-[85svh]`
   * shrinks the panel from 717px to 432px and the footer lands at 434-507 —
   * fully on screen. Measured by setting the viewport to that size directly;
   * the panel geometry is the real one, the keyboard height substituted.
   */
  interactiveWidget: 'resizes-content',
};

/**
 * Wears the module's own palette (globals.css → .social-theme) and hosts the
 * toast outlet so any screen can confirm an action without inventing its own
 * banner.
 *
 * This div carries the theme class and NOTHING else. Sheet portals to <body>
 * and copies this element's whole className onto the portal wrapper to carry
 * the palette across; a layout class added here would land on every sheet in
 * the product as an invisible box over the page. Layout belongs to
 * SocialShell's root, where it already is.
 */
export default function SocialLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="social-theme">
      {/*
        ─── מצב כהה / מצב בהיר, לפני הציור הראשון ───────────────

        FIRST, AND SYNCHRONOUS, WHICH IS THE WHOLE POINT. The palette is
        selected by an attribute on <html> (globals.css →
        `html[data-social-mode='light'] .social-theme`), and this script is
        what puts it there. It is parsed and run before the markup below it
        exists, so a customer who chose the light mode never sees a frame of
        the dark one first — which is what a `useEffect` would have given them
        on every single navigation.

        It writes to <html>, which React does not own, so there is nothing for
        hydration to disagree about: the server sends the same markup either
        way and only the document's own attributes differ. The script's text
        lives next to the store that writes the same three things at runtime,
        so the two cannot drift — see src/lib/social/mode.ts.
      */}
      <script dangerouslySetInnerHTML={{ __html: MODE_BOOT_SCRIPT }} />
      {/* The gate is INSIDE the toast provider: it renders the login screen,
          which needs to be able to raise a toast like every other screen. */}
      {/* Renders nothing. It listens for the faults a render boundary cannot
          see — a throw inside a click handler, a rejected promise nobody
          awaited — and writes one redacted line per fault to the activity
          log. See CrashLogger. */}
      <CrashLogger />
      <ToastProvider>
        {/* Re-keys the app when the language changes, which is what makes a
            switch reach the screens that call the plain t(). */}
        <LangBoundary>
          <SocialGate>{children}</SocialGate>
        </LangBoundary>
      </ToastProvider>
    </div>
  );
}
