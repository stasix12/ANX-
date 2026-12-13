'use client';

import { PullToRefresh } from './PullToRefresh';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import {
  CalendarIcon,
  ClipboardListIcon,
  ClockIcon,
  GearIcon,
  LayersIcon,
  MonitorIcon,
  HomeIcon,
  LogOutIcon,
  RepeatIcon,
  SearchIcon,
  SparklesIcon,
  SpinnerIcon,
  TargetIcon,
  UsersIcon,
} from '@/components/icons';
import { signOut, useAdminSession } from '@/lib/adminAuth';
import { useT, keep } from '@/lib/social/i18n';
import { getControl, listWorkers, sendWorkerCommand, waitForWorkerCommand } from '@/lib/social/client';
import { SYSTEM_STATE_LABEL, SYSTEM_STATE_TONE, type SystemState } from './systemState';
import { InstallPrompt } from './InstallPrompt';
import { NotificationBell } from './NotificationBell';
import { BrowserStatusCard } from './BrowserStatusCard';
import { UpdateBanner } from './UpdateBanner';
import { TONE_TEXT, TONE_TINT, WorkingNote, scrollToTop, useConfirm, type Tone } from './ui';

/*
 * The dot beside the status line, in the INDICATOR step of each tone rather
 * than the text step: a 8px mark is held to 3:1, not 4.5, and the bright hue
 * is what reads as a light on a white bar. TONE_FILL in ui.tsx is the
 * equivalent map for the -300 steps the rest of the module's dots use.
 */
const DOT_FILL: Record<Tone, string> = {
  good: 'bg-success-300 ring-2 ring-success-300/25',
  warn: 'bg-warning-300 ring-2 ring-warning-300/25',
  bad: 'bg-error-300 ring-2 ring-error-300/25',
  brand: 'bg-brand-300 ring-2 ring-brand-300/25',
  neutral: 'bg-ink-600',
};

const nav = [
  { href: '/social', label: 'ראשי', icon: HomeIcon, exact: true },
  /*
   * "קמפיינים", renamed by the owner along with the screen itself. The word
   * on the tab has to be the word at the top of the screen it opens, so this
   * one line moves with it — nothing else about the navigation changes.
   *
   * The icon stays a cycle rather than a megaphone: a round of publications
   * repeats, and the megaphone said "advertising" where the screen is about a
   * run that comes round again.
   */
  { href: '/social/campaigns', label: 'קמפיינים', icon: RepeatIcon, exact: false },
  { href: '/social/groups', label: 'קבוצות', icon: UsersIcon, exact: false },
  /*
   * גילוי קבוצות. NOT a fifth tab — MOBILE_TABS below is a fixed list and does
   * not contain it, so on a phone this appears under "עוד" and the bar the
   * owner already calls crowded is untouched. It is here for the reason the
   * activity log's entry gives two lines down: the groups screen carries the
   * button people will actually use, and a route with no entry in the
   * navigation is one somebody can reach and then never find again.
   */
  { href: '/social/discover', label: 'גילוי קבוצות', icon: SearchIcon, exact: false },
  { href: '/social/history', label: 'היסטוריה', icon: CalendarIcon, exact: false },
  /* The activity log's own screen. Two places link to it — the dashboard card
     and the bell — but a route with no entry in the navigation is a route the
     owner can reach and then never find again. */
  { href: '/social/activity', label: 'פעילות', icon: ClockIcon, exact: false },
  { href: '/social/library', label: 'ספרייה', icon: ClipboardListIcon, exact: false },
  { href: '/social/targets', label: 'דפי פייסבוק', icon: TargetIcon, exact: false },
  { href: '/social/settings', label: 'הגדרות', icon: GearIcon, exact: false },
];

/**
 * ─── FIVE TABS, AND THE FIFTH IS היסטוריה ─────────────────────────────────
 *
 *   "את ההיסטוריה של הפרסומים ואת הפעילות האחרונה אני רוצה להעביר לסרגל
 *    התחתון תחת השם ״היסטוריה״" — 13.12.2026.
 *
 * The history was reachable on a phone from two links inside the dashboard
 * and from nowhere else, and the activity log from one card and the bell. In
 * the same breath he asked for the card to go, so without this line the log
 * would have been left behind the bell alone. Both now live on one screen —
 * /social/history carries them as two views — and that screen is a tab.
 *
 * FIVE, NOT FOUR, AND IT IS A REAL CEILING RATHER THAN A PREFERENCE. At
 * 390px — the narrowest phone this product is built for — five tabs are 78px
 * each, which still holds the 56px pill and a label; six would be 65px and
 * "גילוי קבוצות" is already wider than that. This is the last one that fits,
 * and nav-more.test.ts pins the list so a sixth cannot arrive quietly.
 *
 * ORDER IS THE nav ARRAY'S, NOT THIS LIST'S — the bar filters `nav` rather
 * than mapping this — so ראשי, קמפיינים and קבוצות keep the places a thumb
 * has learned ("אין להזיז כפתורים") and היסטוריה lands between קבוצות and
 * ספרייה.
 */
const MOBILE_TABS = ['/social', '/social/campaigns', '/social/groups', '/social/history', '/social/library'];

/** The Facebook account the computer publishes as: name and picture. */
type FbAccount = { name: string; avatar: string };

/** One of the identities on that account, as the worker read it out of Facebook's menu. */
type Identity = { name: string; kind?: 'profile' | 'page'; image?: string };

/*
 * ─── THE GREETING AND ITS FIRST-NAME HELPER ARE GONE ──────────────────────
 *
 * "החלף את הכיתוב 'בוקר טוב, Stas 👋' בכותרת: לוח בקרה."
 *
 * greetingNow() turned the clock into one of four Hebrew words and
 * firstName() kept "צהריים טובים, Stas Terehin" from truncating mid-surname
 * at 375px. Both existed for one line of text, and that line is now the
 * screen's own `title` — a fact the shell was already being handed on every
 * screen. Nothing else in the product called either function (grep: no other
 * caller, no test pins them), so they are deleted rather than left behind as
 * two dead exports the next reader has to rule out.
 *
 * WHO is still on the bar, and in a better place for it: the face is the
 * profile switcher and its accessible name is "מפרסם בתור …", which is the
 * fact the greeting was carrying by accident.
 */

/**
 * ─── THE IDENTITY BAR, AS THE REFERENCE DRAWS IT ──────────────────────────
 *
 * "מצורפת תמונת רפרנס … עליך ליישם את העיצוב המצורף בצורה מדויקת ככל האפשר"
 * — and the image is of this bar: ONE white rounded card floating on the
 * page's own pale blue, with four groups inside it separated by hairline
 * rules. Right to left: the face, the screen's name over a state pill, the
 * computer, the bell, the gear.
 *
 * TWO THINGS CHANGED IN IT, AND NOTHING ELSE.
 *
 * 1. "החלף את הכיתוב 'בוקר טוב, Stas 👋' בכותרת: לוח בקרה." The greeting is
 *    gone and the screen's own `title` stands in its place — which on the
 *    dashboard IS the words he asked for, and on the other ten screens is
 *    that screen's name rather than a fourth copy of the hour of day.
 * 2. "מתחתיה הצג: 🟢 המערכת פעילה." The status line became a tinted pill.
 *    The SENTENCE is unchanged and still comes from the same place it came
 *    from before — SYSTEM_STATE_LABEL, decided once by the page — so the
 *    pill reads "המערכת פעילה" exactly when the system is active and says
 *    something else, in another colour, when it is not. It is not the
 *    constant the mock draws: "הטקסט והצבעים חייבים להשתנות בהתאם למצב
 *    האמיתי של המערכת."
 *
 * It is a component of its own so that a browser can measure it: nothing in
 * worker/test/ could render this bar while it was 300 lines inside a shell
 * that needs a Supabase session and an app router. Same trick, same reason,
 * as CrmChrome — see worker/test/render-crm.tsx.
 */
export function IdentityBar({
  title,
  who,
  pending,
  pcOnline,
  state,
  whoOpen,
  onAvatar,
  pcOpen,
  onPc,
  settingsActive,
  menu,
  children,
}: {
  title: string;
  /** The confirmed identity — name and picture, as the bar has always had it. */
  who: FbAccount | null;
  /** The one being switched to, which is what makes the ring turn. */
  pending: Identity | null;
  pcOnline: boolean | null;
  state: { label: string; tone: Tone } | null;
  whoOpen: boolean;
  onAvatar: () => void;
  pcOpen: boolean;
  onPc: () => void;
  settingsActive: boolean;
  /** The profile switcher, owned by the shell — this bar only gives it a corner. */
  menu?: React.ReactNode;
  /** The connection panel and the desktop tab row, which drop out of the bar. */
  children?: React.ReactNode;
}) {
  const t = useT();
  return (
    <header
      /*
       * THE GROUND AROUND THE CARD IS THE PAGE, NOT A BAR.
       *
       * This was `bg-ink-850/96` with a `border-b` — a full-bleed strip the
       * width of the screen. The reference floats a card on the page's own
       * pale blue, so the sticky element now wears the PAGE colour and the
       * white belongs to the card inside it. The blur stays: it is what keeps
       * content legible as it scrolls under the gutters.
       */
      /*
       * NO TINT AT ALL, ONLY THE BLUR. This was bg-ink-950/90, then /55, and
       * both were a flat strip laid across the top of the page's gradient:
       * measured against the reference at y=0.06 the app read #29363F where
       * the photograph reads #46423E, which is the whole top band of the
       * screen wrong. The reference's own top row sits directly on its
       * background too. The blur is what keeps content legible as it scrolls
       * under the gutters; the alpha was never doing that job.
       */
      className={`sticky top-0 z-40 px-3 pb-1.5 pt-[max(env(safe-area-inset-top),4px)] ${
        whoOpen ? '' : 'backdrop-blur-lg'
      }`}
    >
      {/*
        50px OF CARD, WHICH IS WHAT THE REFERENCE MEASURES.
        *
        * Its bar is 167px of a 1338px-wide image — about 50 CSS px on the
        * phone it was drawn at — and the compaction brief asks the dashboard
        * to come DOWN, not up. So the three controls stand at 40, which is
        * the floor campaign-card.test.ts hit-tests every control in this
        * product against and the size this module's own chips already use;
        * the 4px of padding round them is the white the reference leaves.
        * 44 would have made this bar taller than the one it replaces.
      */}
      <div className="mx-auto flex max-w-6xl items-center gap-1 rounded-[20px] border border-ink-700 bg-ink-850 py-1 pe-1.5 ps-3 shadow-[0_4px_14px_-6px_var(--shadow-lift)]">
        {/* me-2.5 on the face, and only on the face. Measured off the
            reference: its avatar stands 16px clear of the hairline beside it
            while every other group in the row is 4px from its neighbour — the
            portrait is the one round thing in a row of squares and it needs
            the margin to read as one. At the row's own gap-1 it sat 3.5px
            off the rule and the two read as a single object. */}
        <div className="relative me-2.5 flex shrink-0 items-center">
          <button
            type="button"
            onClick={onAvatar}
            aria-expanded={whoOpen}
            aria-haspopup="menu"
            /* The words a screen reader gets must not claim it either: while the
               computer is still moving, this says so. */
            aria-label={
              pending
                ? `מעביר ל${keep(pending.name)} — החלפת פרופיל`
                : who
                  ? `מפרסם בתור ${keep(who.name)} — החלפת פרופיל`
                  : 'בחירת הפרופיל שמפרסם'
            }
            className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300"
          >
            {/*
              THE PICTURE, AND A RING THAT TURNS WHILE THE COMPUTER WORKS.
              *
              * Asked for in those words: "בזמן הזה שקורה מעבר שתיהיה אינדיקציה
              * של טעינה (סוג של טבעת טעינה מסביב לתמונה שזה עובר אלייה)". The
              * chosen face and name are already up — this is what says the
              * machine has not finished, and it is a spinner rather than a pulse
              * because a pulse reads as decoration and a turning ring reads as
              * work in progress.
              *
              * It rides OUTSIDE the picture (a 2px outset, which keeps the whole
              * control at the header's 44px row height) so nothing of the logo
              * is covered, and it is aria-hidden: the button's own label already
              * says "מעביר ל…", and a screen reader has no use for a spinning
              * border.
            */}
            <span className="relative block h-10 w-10 shrink-0">
              {who?.avatar ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={who.avatar} alt="" className="h-10 w-10 rounded-full object-cover ring-1 ring-ink-700" />
              ) : (
                /* No picture, or nobody connected yet: the brand mark holds the
                   slot rather than a grey circle, so the bar never looks broken
                   before the first connection. */
                <span
                  aria-hidden
                  className="grad-primary grid h-10 w-10 place-items-center rounded-full bg-brand-500 text-on-brand shadow-[0_4px_12px_var(--shadow-lift)]"
                >
                  <SparklesIcon className="h-5 w-5" />
                </span>
              )}
              {/* Turning only while something is actually turning: with the
                  computer off the ring goes still and amber, matching the pill
                  beside it. A spinner over a machine that is not
                  running is the animation equivalent of a lie. */}
              {pending && (
                <span
                  aria-hidden
                  className={
                    pcOnline === false
                      ? 'absolute -inset-0.5 rounded-full border-2 border-warning-400/70'
                      : 'absolute -inset-0.5 rounded-full border-2 border-brand-300/25 border-t-brand-400 motion-safe:animate-spin'
                  }
                />
              )}
            </span>
          </button>
          {menu}
        </div>
        <Rule />
        {/*
          THE SCREEN'S NAME, AND WHETHER THE SYSTEM IS RUNNING.
          The link still goes home, exactly as the greeting did.
        */}
        {/* CENTRED IN ITS SLOT, which is where the reference puts it: the gap
            to the face's rule and the gap to the computer's are the same in
            the image. The two lines inside stay aligned to each other at
            their start — the pill is wider than the title and the image has
            them flush on the right — so this is `justify-center` on the row
            and `items-start` on the column, not `text-center` on both. */}
        <Link href="/social" className="flex min-h-10 min-w-0 grow items-center justify-center rounded-xl px-0.5">
          <span className="flex min-w-0 flex-col items-start gap-0.5">
          <span className="flex min-w-0 max-w-full items-center gap-1.5">
            {/* BY ITS OWN ATTRIBUTE, like the pill under it. The measured
                suite read this through "the link's first span", and the
                moment the two lines were wrapped for centring that selector
                started returning the title AND the pill as one string. A
                probe that finds the wrong element cannot fail for the right
                reason. */}
            <span data-bar-title dir="auto" className="min-w-0 truncate text-[17px] font-extrabold leading-[21px] text-mist-100">
              {title}
            </span>
            {/* The mark the reference puts beside the title, after the words
                in reading order — which in RTL is to their left. */}
            <LayersIcon aria-hidden className="h-[17px] w-[17px] shrink-0 text-brand-400" />
          </span>
          {state && (
            <span
              data-state-pill
              /*
                THE CAPSULE IS THE PAIR THIS MODULE ALREADY OWNS.
                *
                * "מתחתיה הצג: 🟢 המערכת פעילה" — the reference draws the
                * sentence inside a pale green pill, and green is the colour of
                * exactly one of the four states this line can hold. So the fill
                * is TONE_TINT and the words TONE_TEXT, keyed by the same tone
                * that already decided the dot: a paused or an unattended system
                * gets a capsule that says so, and the pair is the one the stat
                * strip's chips already wear, which is the pair
                * worker/test/contrast.test.ts measures.
              */
              className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-extrabold leading-[14px] ${TONE_TINT[state.tone]} ${TONE_TEXT[state.tone]}`}
            >
              <span dir="auto" className="min-w-0 truncate">
                {t(state.label)}
              </span>
              {/* The dot closes the pill, which is the side the reference
                  draws it on. It is the second channel for the tone: a pill
                  that only differs by fill says nothing in sunlight. */}
              <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT_FILL[state.tone]}`} />
            </span>
          )}
          </span>
        </Link>
        <Rule />
            {/*
              THE PAUSE BUTTON IS GONE FROM HERE — "למעלה ב-header יש כפתור
              עצירה ומתחת גם … לא צריך שיהיה פעמיים, תמחק למעלה".
              *
              * It was put here so that stopping everything would be reachable
              * from any screen, and that reasoning was sound in isolation. On
              * the screen the owner actually opens it produced two controls for
              * one switch, 300px apart, one of them a bare icon — and two
              * buttons for one fact is the thing this module keeps removing,
              * not adding.
              *
              * IT IS NOW REACHABLE IN EXACTLY ONE PLACE, and that sentence
              * has to be kept accurate because it is the whole justification
              * for this button not existing. It read "two places, both of
              * them named: the \"השהה פרסום\" card at the top of the
              * dashboard, and \"עצירת חירום\" in settings" — and on
              * 07.11.2026 the settings card was deleted at the owner's
              * request, leaving only the first.
              *
              * So the dashboard's card (page.tsx:1785-1803) is now the ONLY
              * way anyone can stop publishing. Do not remove it without
              * putting a stop somewhere else first: a comment in another file
              * said there were two, and that is exactly how the last one
              * would go.
              *
              * The pause FLAG is still read on this bar. It is what the line
              * under the greeting says when everything is stopped — "הפרסום
              * מושהה" — and that line is now the only thing here that speaks
              * about it. Saying it beats having a second button for it.
            */}
            {/*
              THE COMPUTER, AND WHETHER IT IS RUNNING.
              *
              * This replaces the "התוכנה במחשב פועלת ומחוברת" strip that sat
              * on the dashboard: one fact, on every screen, in the corner
              * where the other state lives — "למחוק את זה ובמקום להוסיף
              * אייקון של מחשב למעלה".
              *
              * GREEN WHEN IT IS RUNNING, AND NEVER RED — asked for in those
              * words. Off is the muted grey every other inactive control in
              * this bar wears, not an alarm: the PC being off in the evening
              * is the normal state of this product, and a red badge that is
              * red most nights is a red badge nobody reads. What actually
              * needs doing still arrives as an alert on the dashboard, in
              * words, with a button.
              *
              * It goes to the connection card, which is where "התחבר
              * לפייסבוק" now lives.
            */}
            <button
              type="button"
              onClick={onPc}
              aria-expanded={pcOpen}
              aria-controls="pc-panel"
              aria-label={pcOnline ? t('המחשב מחובר — פרטי החיבור') : t('המחשב לא מחובר — פרטי החיבור')}
              /* A column, not a grid, and still exactly 44px tall: the icon
                 (20) plus a 9px label on a 10px line plus the 1px gap is 31px
                 inside the 44 the touch floor already required, so the word
                 costs the header no height at all. Rounded-2xl rather than
                 -full because the box is no longer a circle. */
              className={`flex h-10 min-w-10 shrink-0 flex-col items-center justify-center gap-px rounded-2xl px-1.5 transition-colors ${
                pcOpen
                  ? 'bg-brand-300/12 text-brand-400'
                  : pcOnline
                    ? 'text-success-400 hover:bg-success-400/10'
                    : 'text-mist-500 hover:bg-ink-800 hover:text-mist-100'
              }`}
            >
              <MonitorIcon className="h-5 w-5" />
              {/*
                THE WORD, NOT ONLY THE COLOUR — "שיהיה רשום גם מתחת … שזה דלוק
                או מכובה".
                *
                * Colour alone is the wrong carrier for this on its own: it is
                * the fact people check at a glance, and green-vs-grey is
                * exactly the distinction that disappears for a colour-blind
                * reader, in sunlight, or on a dimmed phone at night. The word
                * says it outright and the colour agrees with it.
                *
                * "בודק" while the first read is in flight rather than a blank
                * or a dash: the slot keeps its width so nothing jumps when the
                * answer lands, and the button never claims "כבוי" about a
                * machine nobody has asked about yet.
              */}
              <span aria-hidden className="text-[9px] font-extrabold leading-[10px]">
                {/* "פעיל", which is the word the dashboard reference prints
                    under this icon. The other two states keep their own
                    words — this control still answers three questions, not
                    the one the mock could draw. */}
                {pcOnline === null ? 'בודק' : pcOnline ? 'פעיל' : 'כבוי'}
              </span>
            </button>
        <Rule />
            <NotificationBell />
            {/* Settings had a tab on desktop and lived two taps deep behind
                "עוד" on a phone, which is where the owner goes after a run
                goes wrong. It is one tap from every screen now; the route is
                the existing one. */}
            <Link
              href="/social/settings"
              aria-label={t('הגדרות')}
              aria-current={settingsActive ? 'page' : undefined}
              className={`grid h-10 w-10 shrink-0 place-items-center rounded-full transition-colors ${
                settingsActive ? 'bg-brand-300/12 text-brand-400' : 'text-mist-300 hover:bg-ink-800 hover:text-mist-100'
              }`}
            >
              <GearIcon className="h-5 w-5" />
            </Link>
      </div>
      {children}
    </header>
  );
}

/**
 * The hairline between two groups of the bar. The reference draws three of
 * them and they are the only separators in it — there is no second border,
 * no second shadow and no box around any control.
 */
function Rule() {
  /* 28×1.5, off the reference: its rules measure 97–98px of a 167px bar
     (0.58 of its height) and 5px wide at that scale, which is 29 and 1.5 on
     the 50px bar here. They were h-6 w-px — a fifth shorter and a third
     thinner than the image draws them, which is what made the four groups
     read as three. */
  return <span aria-hidden className="h-7 w-[1.5px] shrink-0 bg-ink-700" />;
}

/**
 * Frame for every /social screen: the same Supabase session as the CRM
 * (RLS is the real gate — this redirect is only UX), a header and a
 * horizontal tab bar that fits a phone yet reads as a toolbar on desktop.
 */
export function SocialShell({
  title,
  lede,
  headerAction,
  hideTitle = false,
  paused,
  account,
  systemState,
  onControlChanged,
  onRefresh,
  working = false,
  children,
}: {
  title: string;
  /** One line under the page title saying what this screen is for. */
  lede?: string;
  /** The screen's primary action, beside its title. */
  headerAction?: React.ReactNode;
  /**
   * Drops the page-title block and keeps the heading for screen readers only.
   *
   * The dashboard is the one screen where it earns nothing: "לוח בקרה" over
   * "סקירת הפעילות שלך היום" is 89px of the first 154px of a phone screen
   * telling the owner the name of the screen they just opened, above a
   * duplicate of a button the system card now carries. Every other screen
   * still shows its title, so this is a prop rather than a deletion.
   */
  hideTitle?: boolean;
  /**
   * SOMETHING THE OWNER STARTED IS STILL RUNNING.
   *
   * "שאני משנה מצב לוחץ על כפתור או משנה שעה במסך קופא (ממתין) … אני רוצה
   *  שיהיה עיגול כחול של טעינה שאנשים יבינו שזה לא באג אלא טעינה."
   *
   * Controls that can speak for themselves do — a Button carries its own
   * spinner, the scheduling panel carries one at the top of its block. This
   * is the screen-level answer for everything else: a write that re-times a
   * queue takes seconds, and for those seconds the only thing on screen was
   * a few greyed-out controls.
   *
   * It lands where the toasts land, because that is where this app already
   * speaks, and it says what is happening rather than that something is.
   * `true` uses the default wording.
   */
  working?: boolean | string;
  /**
   * PULL DOWN AT THE TOP TO RELOAD THIS SCREEN.
   *
   * "שאני גולל למעלה אני רוצה שזה יעשה ריסטרט לעמוד."
   *
   * Optional, and that is the whole of the wiring: a screen hands over the
   * same loader its own buttons call, and the gesture appears. A screen that
   * passes nothing behaves exactly as it does today — there is no shell-level
   * guess at what "reload this page" means, because the shell does not know
   * what any screen reads.
   */
  onRefresh?: () => Promise<unknown>;
  /**
   * The global pause state, when the screen already reads it.
   *
   * PublishingToggle polls getControl() every 20s of its own; the dashboard
   * reads the same row every 30s. Two reads of one fact on two clocks is the
   * defect class this module keeps fixing, one layer up — so a screen that
   * already holds the value hands it over, and gets told when the button
   * changes it.
   */
  paused?: boolean | null;
  /**
   * The signed-in Facebook account, when the screen already reads it.
   *
   * Same bargain as `paused` above: the dashboard already builds this out of
   * listWorkers() for its system card, so it hands it over instead of making
   * the bar fetch the same row a second time. Screens that pass nothing get
   * the bar's own one-shot read.
   */
  account?: FbAccount | null;
  /**
   * What the system is doing, when the screen has worked it out.
   *
   * Only the dashboard can: the ladder reads the pause flag, the PC's
   * heartbeat, Meta's rate limit, how many rows need a person and whether
   * anything is queued at all — the whole of its load(). So it hands the
   * answer up rather than the bar guessing at a smaller version of it, which
   * is exactly what the bar used to do: it knew the pause flag alone, and
   * with the PC switched off it read "המערכת פעילה" over a card that read
   * "התוכנה במחשב לא פועלת".
   *
   * Without it the bar says only what it can stand behind — that everything
   * is stopped, when it is.
   */
  systemState?: SystemState;
  onControlChanged?: () => void;
  children: React.ReactNode;
}) {
  const t = useT();
  const { session, loading } = useAdminSession();
  const router = useRouter();
  const pathname = usePathname();
  /*
   * ─── 12.12.2026 · כל מסך נפתח מלמעלה ────────────────────────
   *
   *   "תסדר ככה שגם המסכים האלה יפתח למעלה."
   *
   * The stylesheet now lets the router's own scroll be instant, which is the
   * cause removed. This is the guarantee on top of it: whatever the router
   * decides, a change of screen starts at the top.
   *
   * It is needed because the router does NOT always decide to scroll. A route
   * whose content arrives after the navigation — anything behind a Suspense
   * boundary, which is how the post editor reads its query string — is zero
   * pixels tall at the moment the decision is made, so the router sees the
   * top of the new segment already on screen and leaves the scroll alone.
   *
   * KEYED ON THE PATHNAME AND NOTHING ELSE. It fires once per screen change
   * and never on a re-render, so opening a sheet, loading more rows or typing
   * cannot throw somebody back to the top of a list they had scrolled.
   */
  useEffect(() => {
    scrollToTop();
  }, [pathname]);

  const [leaving, setLeaving] = useState(false);
  const confirm = useConfirm();

  /*
   * THE PAUSE FLAG, read once for the whole bar.
   *
   * The bar now says out loud whether the system is running, so it needs the
   * flag on every screen — not only on the one screen that happens to read
   * it. The rule from `paused` above is unchanged and simply moved up a
   * level: a screen that owns the value still wins, and the button below is
   * handed the result rather than polling for it, so the words and the button
   * can never disagree. This is the same 20s clock the button used to run on
   * its own; it is not a second reader, it is the same one, one layer up.
   */
  const owned = paused !== undefined;
  const [control, setControl] = useState<boolean | null>(paused ?? null);
  const readControl = useCallback(() => {
    getControl()
      .then((c) => setControl(c.paused))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (owned) setControl(paused ?? null);
  }, [owned, paused]);
  useEffect(() => {
    // Not before there is a session to read with: without this the bar fires
    // two RLS-refused requests on the way to the login redirect.
    if (owned || !session) return;
    readControl();
    /*
     * Someone may pause from another device, or the worker may report a stop.
     *
     * AND IT RE-READS ON RETURNING TO THE TAB. The interval already skipped
     * hidden ticks, but nothing listened for the tab coming back — so the
     * header's pause state and the PC light could sit stale for up to twenty
     * seconds under a screen that had already refreshed on its own
     * visibilitychange. Every screen-level poller in this module registers
     * this listener; the two in the header did not.
     */
    const tick = () => {
      if (document.visibilityState === 'visible') readControl();
    };
    const id = setInterval(tick, 20_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [owned, readControl, session]);

  /*
   * WHO IS PUBLISHING. The same social_workers row the dashboard's system
   * card reads — reused, not re-invented. Once on mount rather than on a
   * clock: a profile name does not change while you are looking at it, and
   * this component is mounted on all eleven screens.
   */
  const [ownAccount, setOwnAccount] = useState<FbAccount | null>(null);
  /*
   * IS THE PC RUNNING — null until the first answer, so the icon never claims
   * "off" during the second before anything has been read.
   *
   * Read on a clock rather than once, which the account above is not: a name
   * does not change while you look at it, but the machine going off is the
   * whole thing this icon exists to show. Sixty seconds, because the card
   * this replaced polled far harder for a fact that changes a few times a day.
   */
  const [pcOnline, setPcOnline] = useState<boolean | null>(null);
  /* The header's connection panel. Closed on every navigation below, with the
     "more" sheet, so it can never be left hanging over the next screen. */
  const [pcOpen, setPcOpen] = useState(false);
  /*
   * "#pc" OPENS THIS PANEL FROM ANYWHERE.
   *
   * The connection used to live on a settings tab, and four places linked
   * straight at it — the dashboard's three intervention cards and the setup
   * checklist — all of them at the moment somebody is stuck and needs it. The
   * tab is gone ("תמחק את שתי העמודים האלה זה מבלבל את הלקוחות") and the card
   * is here, so those links point at `/social#pc` instead and the panel they
   * meant to open still opens.
   *
   * The hash is cleared as it is read: left in place, a refresh would reopen
   * the panel over whatever the person had moved on to, and the Back button
   * would walk through states nobody chose.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const open = () => {
      if (window.location.hash !== '#pc') return;
      setPcOpen(true);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    };
    open();
    window.addEventListener('hashchange', open);
    return () => window.removeEventListener('hashchange', open);
  }, [pathname]);
  useEffect(() => {
    if (!pcOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPcOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [pcOpen]);

  /*
   * WHO PUBLISHES — opened from the picture at the top of every screen.
   *
   * "שאני לוחץ למעלה על הלוגו כמה פעמים לא יוצא חלון צף". It was built on the
   * chip inside the dashboard's card, which also carries the name and also
   * looked like the place; the owner meant the picture in the bar, and he is
   * right that it is the better one. It is on every screen, it is the thing
   * showing whose face is publishing, and tapping a picture of somebody to
   * change who that somebody is needs no explaining.
   *
   * The greeting beside it still goes home, so nothing was taken away.
   */
  const [whoOpen, setWhoOpen] = useState(false);
  const [profiles, setProfiles] = useState<Identity[]>([]);
  const [workerId, setWorkerId] = useState<string | null>(null);
  /*
   * THE IDENTITY THAT WAS JUST CHOSEN, while the computer is still moving onto
   * it — the whole of "שזה ישר יעבור לשם שבחרתי יחד אם הלוגו שלו".
   *
   * The name and the logo go up at the top of the screen the moment they are
   * tapped, which is the instant feedback that was missing: the switch itself
   * is half a minute of somebody else's website and nothing in this app could
   * make that shorter, but the app no longer sits there showing the previous
   * identity as if nothing had been pressed.
   *
   * AND IT DOES NOT CLAIM THE SWITCH HAPPENED. The bar says "מעביר פרופיל…"
   * beside it and the picture wears a ring until the computer confirms. This
   * product's one unbreakable rule about this chip is that it must never assert
   * an identity nobody verified — every post that goes out is signed by it, and
   * a chip that lies about who is publishing is worse than a chip that is slow.
   * If the switch fails, the previous identity comes straight back and the
   * reason is put on screen in the panel that was tapped.
   */
  const [pending, setPending] = useState<Identity | null>(null);
  /** Why the last switch did not happen, in the worker's own Hebrew. */
  const [switchNote, setSwitchNote] = useState<string | null>(null);
  const switching = pending?.name ?? null;
  useEffect(() => {
    if (!whoOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setWhoOpen(false);
        setSwitchNote(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [whoOpen]);

  /*
   * ONE READER FOR THE WORKER ROWS, called by the minute clock below and by the
   * switch watcher — which is why it is a callback rather than a closure inside
   * the effect. The watcher needs the same read the moment a switch lands, so
   * that the real name and the real face replace the chosen ones without
   * waiting out the rest of the minute.
   */
  const readWorkers = useCallback(async () => {
    const ws = await listWorkers().catch(() => null);
    if (!ws) return null;
    setPcOnline(ws.some((x) => x.online));
    /*
     * THE IDENTITIES, off the same read. This poll already fetches the
     * worker rows every minute for the monitor light and the greeting;
     * the profile list is two more columns on rows that are already in
     * hand, so the picker costs no request of its own.
     */
    {
      const w = ws.find((x) => x.online) ?? ws[0];
      setWorkerId(w?.id ?? null);
      setProfiles(w?.fb_profiles ?? []);
    }
    if (account === undefined) {
      const w = ws.find((x) => x.online && x.fb_user_name) ?? ws.find((x) => x.fb_user_name);
      setOwnAccount(w?.fb_user_name ? { name: w.fb_user_name, avatar: w.fb_avatar_url ?? '' } : null);
    }
    return ws;
  }, [account]);
  useEffect(() => {
    if (!session) return;
    void readWorkers();
    const id = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void readWorkers();
    }, 60_000);
    return () => clearInterval(id);
  }, [readWorkers, session]);
  /*
   * WHO THE BAR SHOWS: the identity that was just chosen while it is being
   * moved onto, and the confirmed one at every other moment. `pending` carries
   * the logo the worker photographed out of Facebook's own menu, so the face
   * changes with the name rather than a minute after it.
   */
  const confirmedWho = account ?? ownAccount;
  const who = pending ? { name: pending.name, avatar: pending.image ?? '' } : confirmedWho;

  async function goToProfile(name: string) {
    const row = profiles.find((p) => p.name === name);
    const kind = row?.kind;
    const ok = await confirm.ask({
      title: `לעבור ל"${name}"?`,
      body: (
        <>
מהרגע הזה כל פרסום וכל תגובה ייצאו מהזהות הזאת.
          {' '}אפשר לפרסם רק לקבוצות שהיא חברה בהן, ולכן ייתכן שרשימת הקבוצות שנפרסם אליהן תשתנה.
          {kind === 'page' && (
            <>
              {' '}בנוסף: פייסבוק מאפשרת לדף לפרסם רק בקבוצות שמנהל הקבוצה אישר בהן פרסום מדפים.
              {' '}קבוצה שלא מאפשרת תדולג ותישאר פעילה.
            </>
          )}
        </>
      ),
      confirmLabel: 'עבור',
    });
    if (!ok) return;
    /*
     * THE COMPUTER IS THE ONE THAT DOES THIS, and when it is not running there
     * is nothing to wait for.
     *
     * The bar knows — the monitor icon two controls away is already saying
     * "כבוי" — and it said nothing, so the ring turned for two and a half
     * minutes over a queue nobody was reading. The request is still stored,
     * because it will run the moment the machine comes up; what changes is that
     * the screen says which of the two is happening.
     */
    setSwitchNote(
      pcOnline === false
        ? 'התוכנה במחשב לא פועלת כרגע, אז המעבר לא יקרה עדיין. שמרנו את הבקשה — היא תתבצע ברגע שהתוכנה תעלה. במחשב: לחצו פעמיים על start-worker.cmd.'
        : null,
    );
    /* The name and the logo go up NOW. Nothing about the computer's work has
       changed; what changed is that the screen answers the tap. */
    setPending({ name, kind, image: row?.image });
    let queued: string;
    try {
      queued = (await sendWorkerCommand(workerId, 'switch', { name })).id;
      onControlChanged?.();
    } catch {
      /* The command row is the record; a failed insert leaves the bar exactly
         as it was rather than claiming a switch that was never asked for. */
      setPending(null);
      setSwitchNote('לא הצלחנו לשלוח את הבקשה למחשב. בדקו את החיבור לאינטרנט ונסו שוב.');
      setWhoOpen(true);
      return;
    }

    /*
     * AND NOW WAIT FOR THE COMPUTER, ON A CLOCK THAT MATCHES THE WORK.
     *
     * The bar used to learn the outcome from its own sixty-second read, so the
     * fastest possible switch still took up to a minute to show and a FAILED one
     * looked exactly like one still in progress for just as long. The command
     * row answers within seconds of the machine finishing, so that is what is
     * watched.
     */
    const cmd = await waitForWorkerCommand(queued);
    if (cmd?.status === 'done') {
      /* The worker has already written the new name and the new face; this read
         is what puts them on screen, and the chosen pair comes down only
         afterwards — so the bar never blinks back to the old identity on the way
         to the new one. */
      await readWorkers();
      setPending(null);
      onControlChanged?.();
      return;
    }
    setPending(null);
    setSwitchNote(
      cmd?.status === 'failed'
        ? cmd.result || `המעבר ל"${name}" לא הושלם. נסו שוב בעוד רגע.`
        : /*
           * NOTHING CAME BACK, which is not the same as a refusal: the command
           * is still in the queue — the computer is off, or asleep, or has not
           * reached it — so the bar stops claiming to be mid-switch and says
           * what is actually true. It will change by itself when the machine
           * gets to it.
           */
          'הבקשה נשלחה אבל המחשב עוד לא ביצע אותה. בדקו שהתוכנה במחשב פועלת — ברגע שהמעבר יקרה, השם כאן יתחלף.',
    );
    setWhoOpen(true);
    void readWorkers();
  }

  // A tap through a panel navigates; make sure none stays open behind the
  // new screen. (The "עוד" sheet was the third of these until it was
  // deleted; the account panel under the face closes itself on each link,
  // and this is the backstop for a route change from anywhere else.)
  useEffect(() => {
    setWhoOpen(false);
    setPcOpen(false);
  }, [pathname]);

  /*
   * THE GATE MOVED OUT OF HERE, and it had to.
   *
   * This component used to do it: redirect to /crm/login and hold a spinner
   * until a session resolved. Two problems. It pointed at the CRM's door,
   * which for a customer is a login for a cleaning-jobs business they have
   * never heard of — it was written when /social had no door of its own. And
   * three screens in this module (posts, posts/new, posts/[id]) do not render
   * SocialShell at all, so they were never gated.
   *
   * SocialGate sits in the layout now, which is the one place every screen
   * passes through, and sends people to /social/login. One guard, one door.
   * By the time this component mounts there is a session; the reads below
   * assume it and always could.
   */

  const isActive = (href: string, exact: boolean) => (exact ? pathname === href : Boolean(pathname?.startsWith(href)));
  /*
   * NO moreActive ANY MORE. It existed so that the "עוד" tab could show the
   * same active state the four real tabs show on the six routes that had no
   * tab of their own — blue text AND the pill behind the icon, so the bar did
   * not look like a different bar depending on which screen you were on.
   *
   * With the tab deleted there is nothing to light up: on those routes the
   * bar now shows no active tab at all, which is the honest answer. The four
   * that remain each light themselves.
   */

  /*
   * THE BAR SAYS SOMETHING ONLY WHEN THERE IS SOMETHING TO SAY.
   *
   * It used to print "המערכת פעילה" under the greeting on every screen, and
   * that was two defects wearing one sentence.
   *
   * It was a DUPLICATE. The dashboard's system card says the same words
   * 300px below, bigger, with the day's count and the next action under
   * them — so the owner read the same fact twice before reaching anything
   * they did not already know.
   *
   * And it was a LIE waiting to happen. The card's sentence comes from the
   * whole system-state ladder — paused, the PC not running, Meta slowing us
   * down, the queue empty, publishing now. This line only ever knew the pause
   * flag. With the PC switched off the card read "התוכנה במחשב לא פועלת"
   * while the bar above it still read "המערכת פעילה", which is exactly the
   * two-correct-computations-of-different-things contradiction this module
   * keeps being rebuilt to prevent — and on the other ten screens, where the
   * card is not there to correct it, nothing would have caught it.
   *
   * So the line now states the one fact it actually holds, and only in the
   * state worth interrupting for: everything stopped. Running is the normal
   * case and needs no announcement; the pause button beside it is the
   * affordance, and the dashboard card is where the full state lives.
   *
   * The dot takes the -300 indicator step and the words the -400 text step,
   * per the token convention: the bright amber reads as a light on a white
   * bar and is not legible as type.
   */
  const publishingStopped = control === true;
  /*
   * The bar's one status line. The screen's own reading wins; failing that,
   * the only thing the bar itself holds is the pause flag, and it speaks up
   * only when that flag is on — "everything is stopped" must never be
   * discovered by accident, and "everything is fine" needs no announcement.
   */
  const state = pending
    ? /* While a switch is in flight this outranks everything else the line can
         say, because it is the one fact the owner is waiting on and it is about
         the name printed beside it. Anything else here would look like a
         statement about the identity now showing.
         *
         * AND IT DISTINGUISHES WAITING FROM WORKING. "מעביר פרופיל…" over a
         * computer that is switched off is a sentence about something that is
         * not happening — the owner watched that ring turn with the monitor
         * icon beside it already reading "כבוי". */
      pcOnline === false
      ? { label: 'המחשב כבוי — הבקשה ממתינה לו', tone: 'warn' as const }
      : { label: 'מעביר פרופיל…', tone: 'brand' as const }
    : systemState
    ? { label: SYSTEM_STATE_LABEL[systemState], tone: SYSTEM_STATE_TONE[systemState] }
    : publishingStopped
      ? { label: 'הפרסום מושהה', tone: 'warn' as const }
      : null;

  /*
   * The bottom reserve below is the tab bar's real height plus the inset, not
   * a round number. Measured from the classes on the <nav> at the foot of this
   * file: pt-2 (8) + the 28px icon puck + gap-0.5 (2) + an 11px label at
   * line-height 1.5 (16.5) + pb-1.5 (6) + the 1px top border = 61.5px, and the
   * bottom strip (--safe-b, globals.css) is already padded inside the bar
   * itself — so it is added here too, and only here. 5.5rem (88px) reserved 26px
   * that nothing occupies, which is why the last card on every screen floated
   * well clear of the bar. 4.5rem is 61.5px of bar plus ~10px of air — and it
   * is the same constant the floating selection bars are anchored to, so the
   * bottom of the product is one number.
   */
  /* The gesture wraps the whole page, header included, so the identity bar
     comes down with the page — a header that stayed nailed in place while the
     content slid under it would read as two screens, not one being pulled.
     The bottom tab bar is the one thing it must NOT wrap: `furniture` below. */
  /*
   * THE SCROLLING PAGE, AND THE FURNITURE THAT MUST NOT SCROLL. Two blocks and
   * not one on purpose — the reason is written out at `furniture` below.
   */
  /*
   * ─── 12.12.2026 · ולמה הגרדיאנט לא נראה ───────────────────────
   *
   *   "גרדיאנט עדיין לא אותו דבר שים לב להבדלים." · IMG_4908
   *
   * THIS DIV WAS PAINTING OVER IT. The page's three pools are a fixed
   * `body::before` at z-index -1 (globals.css), and a negative z-index child
   * paints above its parent's BACKGROUND but below the parent's in-flow
   * content — and this div is in-flow, full width, min-h-dvh and, until now,
   * `bg-ink-950`. So the app spread one flat #102D40 sheet over the whole
   * gradient and nothing of it ever reached a screen. Strengthening the pools
   * from 65% to 100% changed nothing for the same reason, which is what his
   * second photograph was showing.
   *
   * MEASURED, NOT REASONED, both before and after: the four corners of a
   * rendered dashboard all read #102D40 with this class on, and spread across
   * the pools' own colours with it off. worker/test/theme-mode.test.ts now
   * renders the page in a browser and fails if the corners agree — the one
   * check that would have caught this, and the reason a token-level guard
   * could not.
   *
   * The ground is not lost by removing it: html and body both carry #102D40
   * in globals.css, which is what the pools are painted over.
   */
  const page = (
    <div className="min-h-dvh pb-[calc(4.5rem+var(--safe-b))] md:pb-10">
      {/*
        A quiet identity bar, and identity here means the OWNER's, not the
        product's. It carries a greeting by name, the state of the system in
        one line, and the three controls that must be reachable from anywhere:
        stop everything, what needs attention, settings. The screen's own
        title and its primary action belong to the page, where they can be
        sized against the content. On this palette the bar is the card surface
        at 96% behind a 16px blur, so content scrolling under it stays sensed
        but never legible.
      */}
      {/* Above the header, so a stale page says so before anything else on it
          is read. Renders nothing when the build in front of the owner is the
          one that is deployed. */}
      <UpdateBanner />
      {/* max(inset, 2px), not a bare inset: the notification badge hangs 2px
          above its 44px button (NotificationBell's -top-0.5), so the row needs
          2px of something above it or the badge is clipped by the viewport on
          a phone with no notch, where the inset resolves to 0. Giving that
          2px to the header's own top padding — which the inset already owns —
          is what lets the row itself drop to zero padding. */}
      {/*
        THE BAR'S OWN BLUR STEPS ASIDE WHILE THE SWITCHER IS OPEN — and this one
        line is what makes the frosted panel below actually frosted.
        *
        * A backdrop-filter only reaches what is painted inside its BACKDROP
        * ROOT, and an element that carries one becomes a root for everything
        * inside it. The switcher panel hangs from this bar, so while the bar was
        * blurring, the panel's own blur had nothing to work on: what came out
        * was not frosted glass but a plain see-through rectangle with the
        * dashboard's big numbers reading straight through the names of the
        * owner's businesses.
        *
        * So for the two or three seconds the picker is open, the bar keeps its
        * 96% ground and drops the blur. Nothing is visible in that swap — at 96%
        * opacity the 4% showing through is a tint either way — and in exchange
        * the panel below gets a real backdrop to frost.
      */}
      <IdentityBar
        title={title}
        who={who}
        pending={pending}
        pcOnline={pcOnline}
        state={state}
        whoOpen={whoOpen}
        onAvatar={() => setWhoOpen((v) => !v)}
        pcOpen={pcOpen}
        onPc={() => setPcOpen((v) => !v)}
        settingsActive={isActive('/social/settings', false)}
        /* The switcher stays with the shell: it reads the profile list, the
           switch in flight and the note a refused switch leaves behind. The
           bar only lends it the corner under the face. */
        menu={
          whoOpen && (
            <>
              {/* absolute, not fixed: this bar has a backdrop-filter, which
                  makes it the containing block for fixed children — a fixed
                  backdrop would size itself to the bar and a tap outside would
                  land on nothing. The monitor panel beside it learned the same
                  thing. */}
              <button
                type="button"
                aria-label="סגירה"
                onClick={() => {
                  setWhoOpen(false);
                  setSwitchNote(null);
                }}
                className="absolute inset-x-0 top-full z-40 h-screen w-screen cursor-default"
              />
              {/* glass-switcher: the frosted panel, defined in globals.css and
                  worn by this popup and the dashboard chip's — the same
                  switcher, one screen in — and by nothing else in the product.
                  The hairline, the radius, the width and everything inside are
                  unchanged. */}
              <div
                role="menu"
                className="glass-switcher absolute start-0 top-full z-50 mt-2 w-64 rounded-2xl border border-ink-700 p-1.5 motion-safe:animate-[rise_0.18s_ease-out]"
              >
                <p className="px-2 pb-1 pt-1.5 text-[11px] font-bold text-mist-500">מי מפרסם</p>
                {/*
                  WHY THE LAST ONE DID NOT HAPPEN, where it was asked for.
                  A switch that Facebook refused, or a computer that is switched
                  off, used to leave this panel looking exactly like a switch
                  that worked — the name simply never changed. The computer's own
                  sentence says which, in the place the owner was already looking.
                */}
                {switchNote && (
                  <p className="mx-1 mb-1 rounded-xl bg-warning-300/12 px-2 py-2 text-[12px] font-bold leading-relaxed text-warning-400">
                    {switchNote}
                  </p>
                )}
                {profiles.length ? (
                  profiles.map((p) => {
                    /* Against the CONFIRMED identity, never against the one
                       being moved onto: "מפרסם" is a statement about what the
                       computer is doing, and for the few seconds those two
                       differ it is the old one that is still true. */
                    const active = Boolean(confirmedWho?.name) && p.name === confirmedWho?.name;
                    return (
                      <button
                        key={p.name}
                        type="button"
                        role="menuitem"
                        disabled={active || switching !== null}
                        onClick={() => {
                          setWhoOpen(false);
                          void goToProfile(p.name);
                        }}
                        className={`flex min-h-11 w-full items-center gap-2 rounded-xl px-2 text-start text-[13px] font-bold ${
                          /* On glass a 12% tint is half a tint: the panel under
                             it is already letting light through. 20% keeps the
                             marked row unmistakable without turning it into a
                             solid block, and the label on it is a solid colour
                             either way. */
                          active ? 'bg-success-400/20 text-success-400' : 'text-mist-100 hover:bg-ink-800'
                        } disabled:opacity-70`}
                      >
                        {/* The identity's own logo, photographed out of
                            Facebook's menu by the computer. The initial is the
                            fallback for a name we have no picture for — never a
                            stock face, and never another row's. */}
                        {p.image ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={p.image} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover ring-1 ring-ink-700" />
                        ) : (
                          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ink-800 text-[11px] font-extrabold text-mist-300">
                            {p.name.trim().charAt(0) || '?'}
                          </span>
                        )}
                        <span className="flex min-w-0 flex-1 flex-col">
                          <span dir="auto" data-no-translate className="truncate">{p.name}</span>
                          {p.kind === 'page' && <span className="text-[10px] font-bold text-mist-500">דף עסקי</span>}
                        </span>
                        {active && <span className="shrink-0 text-[10px] font-extrabold">מפרסם</span>}
                        {switching === p.name && <span className="shrink-0 text-[10px] font-bold text-mist-500">מעביר…</span>}
                      </button>
                    );
                  })
                ) : (
                  /* Never "there is only one": nobody has looked yet, and the
                     screen that can look says so in its own words. */
                  <p className="px-2 py-2 text-[12px] leading-relaxed text-mist-300">
                    עוד לא קראנו אילו פרופילים יש בחשבון. פתחו את מסך החשבון ולחצו "חפש פרופילים".
                  </p>
                )}
                <Link
                  href="/social/account"
                  onClick={() => setWhoOpen(false)}
                  className="mt-1 flex min-h-11 items-center justify-center rounded-xl text-[12px] font-bold text-brand-400 hover:bg-ink-800"
                >
                  מסך החשבון
                </Link>
                {/*
                  דפי פייסבוק, AND IT IS HERE BECAUSE IT WAS ABOUT TO HAVE
                  NOWHERE. Every other screen the deleted "עוד" sheet held is
                  reachable from the screen it belongs to; this one was
                  reachable from the sheet and from no other link in the
                  product. It is an account-level thing — which Facebook
                  identity's pages we publish to — so it belongs under the
                  face, beside the identity switcher it is about.

                  On a desktop it is also still in the toolbar above. This row
                  is what a phone has.
                */}
                <Link
                  href="/social/targets"
                  onClick={() => setWhoOpen(false)}
                  className="flex min-h-11 items-center gap-2 rounded-xl px-2 text-[12px] font-bold text-mist-100 hover:bg-ink-800 md:hidden"
                >
                  <TargetIcon className="h-4 w-4 shrink-0" />
                  דפי פייסבוק
                </Link>
                {/*
                  THE WAY OUT, MOVED HERE ON REQUEST — and it is the right
                  place for a second reason.
                  *
                  * There was none at all until it was put under "עוד":
                  * signOut() lives in adminAuth and is called from
                  * /admin/settings and /crm, neither of which a customer who
                  * lives on /social ever opens, and the session persists to
                  * localStorage with an auto-refreshing token, so in practice
                  * it does not end until somebody presses this. A lost phone,
                  * a shared phone, an ex-employee.
                  *
                  * Under the face is where a person looks for it, and it is
                  * the only item in this panel that ends the session rather
                  * than switching one — hence the rule above it and the error
                  * colour, so it cannot be mistaken for another identity in
                  * the list.
                */}
                <div className="mt-1 border-t border-ink-700 pt-1">
                  <button
                    type="button"
                    disabled={leaving}
                    onClick={async () => {
                      const ok = await confirm.ask({
                        title: 'לצאת מהחשבון?',
                        body: 'הפרסומים המתוזמנים ימשיכו לצאת כרגיל — יציאה מהחשבון לא עוצרת כלום. תצטרכו להתחבר שוב כדי לראות את לוח הבקרה.',
                        confirmLabel: 'צא',
                        danger: true,
                      });
                      if (!ok) return;
                      setLeaving(true);
                      setWhoOpen(false);
                      await signOut();
                      // A full load, not router.replace: the client cache
                      // still holds the screens of the account being left.
                      //
                      // /social/login, not /crm/login — a customer signing out
                      // of the publishing app must not land on a login for a
                      // cleaning-jobs CRM they have never heard of.
                      window.location.href = '/social/login';
                    }}
                    className="flex min-h-11 w-full items-center gap-2 rounded-xl px-2 text-start text-[12px] font-bold text-error-400 hover:bg-error-300/12 disabled:text-ink-600"
                  >
                    <LogOutIcon className="h-4 w-4 shrink-0" />
                    {leaving ? 'יוצא…' : 'יציאה מהחשבון'}
                  </button>
                </div>
                {/* Which build this device is actually running. It lived at
                    the foot of the deleted sheet, and it is the one way to
                    tell a cached copy from a deployed one — if this does not
                    change after a deploy, a refresh is what is needed, not
                    another fix. */}
                <p className="pt-1 text-center text-[10px] text-mist-500">
                  גרסת המערכת: <span dir="ltr" className="font-mono">{process.env.NEXT_PUBLIC_BUILD_STAMP || '—'}</span>
                </p>
              </div>
            </>
          )
        }
      >
        {/*
          THE CONNECTION, AS A PANEL THAT DROPS FROM THE BAR.
          *
          * Asked for: "שאני לוחץ עליו אני רוצה שיהיה חלון קטן צף שיורד מתחת
          * למסך עם הפרטי התחברות". It is the SAME BrowserStatusCard the
          * settings screen renders — not a copy of it — so "התחבר לפייסבוק",
          * "בדוק חיבור" and the reset behave identically wherever they are
          * pressed, and there is one place where those commands are built.
          *
          * Mounted only while open, which is what keeps its poller off every
          * screen in the product: the header's own sixty-second read is all
          * the icon's colour needs.
          *
          * The backdrop is a real element rather than a document listener
          * because the panel sits inside a sticky header: a listener would
          * have to exclude the button that opened it, and that exclusion is
          * the bug every such menu eventually has.
        */}
        {pcOpen && (
          <>
            <button
              type="button"
              aria-label="סגירת פרטי החיבור"
              onClick={() => setPcOpen(false)}
              /*
               * ABSOLUTE AND top-full, NOT `fixed inset-0`.
               *
               * The header carries backdrop-blur, and an element with a
               * backdrop-filter is a containing block for fixed descendants —
               * so `fixed inset-0` would have sized itself to the HEADER, not
               * the viewport, and a tap anywhere on the page below would not
               * have closed the panel. Anchored under the bar with a viewport
               * height instead, which needs no such assumption.
               */
              className="absolute inset-x-0 top-full z-40 h-screen cursor-default bg-ink-950/40"
            />
            <div
              id="pc-panel"
              /* `rise` is the app's own entrance — the token in globals.css, not a
                 new keyframe. My first pass wrote animate-[fadeIn_.12s], and
                 there is no fadeIn in this stylesheet: a class that names a
                 keyframe nobody defined renders nothing and fails silently. */
              className="absolute inset-x-0 top-full z-50 px-3 pt-2 motion-safe:animate-[rise_0.22s_cubic-bezier(0.22,1,0.36,1)_both]"
            >
              {/* Full width on a phone, a panel on a desktop — and pinned to
                  the side the button is on, which in RTL is the start. */}
              <div className="mx-auto w-full max-w-6xl">
                <div className="ms-auto w-full max-w-md">
                  <BrowserStatusCard alwaysOpen onChanged={onControlChanged} />
                </div>
              </div>
            </div>
          </>
        )}
        {/* Desktop / tablet: pill toolbar under the title. Phones use the bottom bar below. */}
        <nav aria-label={t('ניווט פרסום')} className="mx-auto hidden min-w-0 max-w-6xl overflow-x-auto px-2 [scrollbar-width:none] md:block">
          <ul className="flex min-w-max items-stretch gap-1 pb-1.5">
            {nav.map(({ href, label, icon: Icon, exact }) => {
              const active = isActive(href, exact);
              return (
                <li key={href}>
                  <Link
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    /*
                     * The active pill was brand-500 text on a brand-500 tint —
                     * 3.09 on this ground, and the one word on screen that
                     * says where you are. brand-400 on a brand-300 wash is
                     * 5.58, and the wash is the indicator blue because a pill
                     * behind a word is a fill, not a word.
                     */
                    className={`flex min-h-10 items-center gap-1.5 rounded-xl px-3.5 text-sm font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 focus-visible:ring-offset-2 focus-visible:ring-offset-ink-850 ${
                      active ? 'bg-brand-300/12 text-brand-400' : 'text-mist-500 hover:bg-ink-800 hover:text-mist-100'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {t(label)}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </IdentityBar>
      {/*
        The structural net. Four separate bugs in this module were one long
        child widening a track and taking the whole page sideways with it, so
        the shell refuses to scroll horizontally at all: overflow-x-clip keeps
        the vertical axis visible (unlike `hidden`, which would turn this into
        a scroll container and break the sticky header), and min-w-0 lets the
        column shrink in the first place. Sheets are portalled to <body>, so
        nothing that must escape the page is clipped by this.
      */}
      <main className={`crm-page mx-auto min-w-0 max-w-6xl overflow-x-clip px-4 ${hideTitle ? 'pb-4 pt-1' : 'py-5'}`}>
        {/* The screen's own title, sized against the content rather than
            squeezed into a coloured bar, with its primary action beside it.
            Hidden on the dashboard, where the first card carries the heading —
            but the document still needs an h1, so it becomes sr-only rather
            than disappearing from the heading tree. */}
        {/* On the home screen only, and once: the app is a full PWA and
            installing it is what takes the browser's own bar off the bottom
            of the product. Nagging about it from eleven screens would be a
            second browser bar of its own. */}
        {pathname === '/social' && <InstallPrompt />}
        {hideTitle ? (
          <h1 className="sr-only">{title}</h1>
        ) : (
          <div className="mb-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 dir="auto" className="truncate text-2xl font-extrabold leading-tight tracking-tight text-mist-100">
                {title}
              </h1>
              {lede && (
                <p dir="auto" className="mt-1 truncate text-sm leading-snug text-mist-500">
                  {lede}
                </p>
              )}
            </div>
            {headerAction && <div className="shrink-0">{headerAction}</div>}
          </div>
        )}
        {children}
      </main>
    </div>
  );

  /*
   * ─────────────────────────────────────────────────────────────────────────
   * THE BOTTOM BAR, THE SHEETS AND THE DIALOGS — OUTSIDE THE PULL WRAPPER.
   *
   * "תראה איפה נראה הסרגל כלים באמצע ראשי קמפיינים קבוצות .. באמצע המסך",
   * and when asked what it does: "קופץ לאמצע ואז חוזר למטה".
   *
   * THE THREE SCREENS HE NAMED ARE EXACTLY THE SCREENS THAT PULL TO REFRESH.
   * ראשי, קמפיינים and קבוצות pass `onRefresh`; הגדרות, דפי פייסבוק and
   * גילוי קבוצות do not, and he has never reported it on one of those.
   *
   * `position: fixed` is measured against the viewport only while NO ancestor
   * is transformed: a transform on an ancestor makes IT the containing block
   * for every fixed descendant. PullToRefresh translates the whole page down
   * by up to 96px for the length of the gesture, so for those few hundred
   * milliseconds the bar was being positioned against the bottom of the PAGE
   * instead of the bottom of the SCREEN — and then snapped back when the
   * finger left, which is the "ואז חוזר למטה" half of what he described.
   *
   * MEASURED, in Chromium at 390x844. On a page 1965px tall: at rest the bar
   * sits at 785-844, on the bottom edge; with the wrapper lifted 48px it sits
   * at 1954-2013 — off the screen altogether. And on a page whose own box is
   * SHORTER than the window, which is what 100dvh resolves to on a phone that
   * is showing its browser's bar: 509-568 in an 844-tall window. The middle
   * of the screen, which is where he photographed it. An identical bar
   * rendered as a SIBLING of that wrapper measured 785-844 in every one of
   * those states.
   *
   * PullToRefresh already carries a long comment about this trap, because its
   * first version transformed the wrapper at ALL times and he found that too
   * ("הסרגל כלים למטה לא מקובע"). That fix only emptied the property AT REST.
   * This one takes the bar out of the subtree, so no transform anywhere on
   * the page — this one, a future animation, anything — can unpin it again.
   *
   * Nothing inside this block changed: same markup, same classes, same links,
   * same handlers, same order. Only its parent. It is still inside the
   * layout's `.social-theme`, which is where every colour in it comes from.
   */
  const furniture = (
    <>
      {/*
        ─── 12.12.2026 · סרגל הכלים צף ושקוף ─────────────────────────

          "את הסרגל כלים לעשות אותו בהשראה כמו בתמונה הזאת וגם שיהיה קצת שקוף."

        … and then, an hour later, a second photograph and a second shape:

          "את הסרגל כלים בסוף תעשה כמו כאן, גם הגודל של האייקונים." · IMG_4907

        FULL WIDTH AND ON THE EDGE, which is Facebook's bar and not
        Instagram's pill. The floating version is gone; the translucency he
        asked for in the same breath is not, because content still runs under
        a bar that is flush — it just runs under its top edge instead of all
        around it.

        AND THE PROPORTIONS ARE THAT BAR'S, MEASURED OFF THE PHOTOGRAPH rather
        than eyeballed. At 402pt it puts its hairline 795.7pt down a 874pt
        screen, its icons are 22pt tall starting 11.6pt under that hairline,
        and the label's cap-height sits 9.7pt below the icon. The icons in
        this bar were 22px too — the same number — and still read smaller,
        because the gap under them was 2px against his 9.7 and the label was
        11px against his ~9: an icon reads as large or small by the air around
        it, not by its box. So the box grew to 28px AND the air with it, which
        is the difference he was pointing at.

        88% AND NOT LESS, AND THAT NUMBER IS MEASURED. Whatever scrolls under
        the bar composites into the ground its labels stand on, so the floor
        is set by the BRIGHTEST surface in the product passing beneath it —
        the success green #5CF2A8. mist-500 on the bar over that green reads
        4.67 at 88%, 4.50 at 86% and 3.82 at 80%; over the page's own pools it
        is 6.2-6.3 either way. 88% is the last step where the dimmest label in
        the bar still clears AA against the worst thing that can pass behind
        it, so that is where it sits.

        THE SAFE AREA IS PADDING AGAIN, as it was before the pill: a bar on
        the edge absorbs the home-indicator inset by growing taller, which is
        what Facebook's does and what "הסרגל כלים למטה לא מקובע" asked for in
        the first place. The page's own reserved strip (4.5rem + --safe-b,
        further up this file) still clears it: the bar is 64px.

        Nothing inside it changed — same four tabs, same order, same labels,
        same icons, same handlers. "אין להזיז כפתורים" is about the
        arrangement, and the arrangement is untouched.
      */}
      <nav
        aria-label={t('ניווט ראשי')}
        className="fixed inset-x-0 bottom-0 z-40 border-t border-ink-700 bg-ink-850/88 pb-[var(--safe-b)] shadow-[0_-6px_24px_var(--shadow-ambient)] backdrop-blur-2xl md:hidden"
      >
        <ul className="mx-auto flex max-w-lg items-stretch">
          {nav
            .filter((n) => MOBILE_TABS.includes(n.href))
            .map(({ href, label, icon: Icon, exact }) => {
              const active = isActive(href, exact);
              return (
                <li key={href} className="flex flex-1">
                  <Link
                    href={href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex flex-1 flex-col items-center gap-0.5 pb-1.5 pt-1.5 text-[11px] font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-300 ${active ? 'text-brand-400' : 'text-mist-500'}`}
                  >
                    {/* h-9 w-14 round the 28px icon: the lit pill has to hold
                        the bigger glyph with its own slack, which is also the
                        air the photograph has under the icon. */}
                    <span className={`grid h-9 w-14 place-items-center rounded-full transition-[background-color,transform] duration-200 ${active ? 'scale-105 bg-brand-300/12 shadow-[0_4px_12px_var(--shadow-lift)]' : ''}`}>
                      <Icon className="h-7 w-7" />
                    </span>
                    {t(label)}
                  </Link>
                </li>
              );
            })}
        </ul>
      </nav>

      {/* Overflow sheet: the screens that do not earn a permanent tab. */}
      {/*
        THE BLUE CIRCLE FOR THE WHOLE SCREEN.

        In the toasts' own place: bottom centre on a phone, above the tab bar,
        and out of the corner on a desktop. z-[59] keeps it under them — a
        toast is the ANSWER and must never be covered by the question.

        It is in `furniture` rather than in the page, so the pull-to-refresh
        gesture cannot carry it off the bottom of the screen: a wrapper with a
        transform on it is the containing block for everything fixed inside
        it, which is the fault this file carries a long note about.
      */}
      {working && (
        <div
          data-working
          className="pointer-events-none fixed inset-x-0 bottom-[calc(5.5rem+var(--safe-b))] z-[59] flex justify-center px-4 md:bottom-6 md:justify-end"
        >
          <WorkingNote
            label={typeof working === 'string' ? working : 'רגע, שומר…'}
            className="border border-ink-700 bg-ink-850 px-3 py-1.5 text-[12px] shadow-[0_4px_14px_var(--shadow-contact),0_18px_44px_-12px_var(--shadow-lift)]"
          />
        </div>
      )}

      {/*
        ─── THE "עוד" SHEET IS GONE, AND SO IS THE TAB THAT OPENED IT ─────
        *
        * "את התפריט המבורגר למטה בצד ימין למחוק, ההגדרות להשאיר למעלה
        *  כמו שזה עכשיו. את היציאה מהחשבון להעביר איפה שלוחצים על תמונת
        *  פרופיל משתמש" — 07.11.2026.
        *
        * THE BAR IS FOUR TABS NOW. What the sheet held was not one thing, so
        * it did not all go to one place, and NOTHING went nowhere — that was
        * checked route by route before the sheet was deleted, because a
        * screen with no way in is the defect this product keeps removing:
        *
        *   הגדרות        the header's gear, on every screen (line ~412).
        *                   This is the "להשאיר למעלה כמו שזה עכשיו".
        *   גילוי קבוצות   the groups screen's own button.
        *   היסטוריה       LiveBoard and LiveFlow, on the dashboard.
        *   פעילות          the bell, and the dashboard's activity card.
        *   פוסט חדש       five places, the library and the dashboard among them.
        *   דפי פייסבוק     NOWHERE. It was reachable from this sheet and from
        *                   nothing else in the product, so it moved into the
        *                   panel under the face with the two items below.
        *   יציאה מהחשבון  where he asked for it.
        *   גרסת המערכת    with it — it is how you tell a cached build from a
        *                   deployed one, and losing it loses that answer.
        *
        * The desktop toolbar is untouched: it renders the whole `nav` array
        * and never used this sheet.
        */}
      {confirm.dialog}
    </>
  );

  /*
   * The page is what the finger pulls; the furniture is not dragged with it.
   */
  return (
    <>
      {onRefresh ? <PullToRefresh onRefresh={onRefresh}>{page}</PullToRefresh> : page}
      {furniture}
    </>
  );
}
