'use client';

import Link from 'next/link';
import { useState } from 'react';
import { t, keep } from '@/lib/social/i18n';
import { campaignIdentity } from '@/components/social/CampaignCard';
import { OverflowMenu, type MenuAction } from '@/components/social/ui';
import { paceProfile } from '@/lib/social/rules';
import type { PaceId } from '@/lib/social/types';
import { readRepeat, type CampaignSchedule } from '@/lib/social/campaign-schedule';
import { groupProgress, campaignFinished, type CampaignState } from '@/lib/social/campaign';
import type { Campaign } from '@/lib/social/types';

/**
 * ─── THE COMPACT CAMPAIGN CARD ────────────────────────────────────────────
 *
 * "לצמצם את גובה הכרטיס ולשחזר את הפריסה האופקית שבתמונה: תמונת הקמפיין בצד
 *  שמאל. שם הקמפיין, מספרו והסטטוס בצד ימין … שורת פעולות תחתונה אחת."
 *
 * THE SHAPE IS THE REFERENCE'S, and it is a LANDSCAPE card, one to a row —
 * not the two-up portrait tile this file drew before. What changed and why
 * each one is the image rather than an opinion:
 *
 *   THE PICTURE MOVED TO THE LEFT AND GREW. It was a 54px thumbnail stacked
 *   under the ⋯ in the head's side column; the reference gives it its own
 *   column down the whole card, about a third of the width, and that is the
 *   only element in the card that carries the campaign's own face.
 *
 *   THE THREE FIGURES KEEP THEIR ORDER — פורסמו · בתור · קבוצות, right to
 *   left — and gain the icons the reference draws over them: a speech bubble
 *   with a clock, a paper plane, two people, inside one bordered box with a
 *   hairline between each pair. Measured off the image rather than read off
 *   it: the people glyph sits at x433-732 and the bubble at x1030-1328 of a
 *   card that starts at x30, so the bubble is the right-hand column. Same
 *   three numbers, same source — `state.progress` and the page's target
 *   count.
 *
 *   ONE ACTION ROW instead of three. The reference draws, right to left:
 *   edit · days-and-hour · speed · on/off · statistics. Every one of them is
 *   a control this tile already had; what changed is that they sit on one
 *   line, which is where the height went.
 *
 *   THE HOUR LOST ITS WORD. "משעה 08:00" became a clock and "08:00", which
 *   is how the reference draws it and the only way five controls fit a phone
 *   row. The days keep their letters, comma-joined without spaces — "א,ב,ג"
 *   — for the same reason and in the reference's own spelling.
 *
 * NO HANDLER, href OR CONDITION BELOW IS NEW. onPause, onResume,
 * onHours, editHref and statsHref are the props this tile already had
 * and the page already wired; the ⋯, the switch, the speed select, the days
 * button, the pencil and the chart all call exactly what they called before.
 * "100% שימור פונקציונליות."
 *
 * EVERY NUMBER IS THE ACCOUNT'S. "אין להשתמש בנתוני דמה במערכת הפעילה" — the
 * reference's 45 and 0/45 and #24 are its own; what this draws is
 * `state.progress` and the campaign's real ordinal. Nothing here computes a
 * publishing instant, counts a queue, or decides a schedule: it is handed
 * what the page already read and prints it.
 */

export interface CampaignTileProps {
  campaign: Campaign;
  /** Its number in the account — "קמפיין #24". Stable across filters. */
  ordinal: number;
  state: CampaignState;
  /** The cover already read for this campaign's post, or null. */
  media: { url: string; kind: 'image' | 'video' } | null;
  /** How many groups this campaign publishes to. */
  groups: number;
  schedule: CampaignSchedule;
  /**
   * The account's publishing speed — PRINTED, never chosen here. One account,
   * one pace (rules.ts), and since 18.11.2026 one picker, in
   * הגדרות ← מהירות פרסום.
   */
  pace?: PaceId | null;
  /** Running → pause, paused/stopped/completed → back to publishing. */
  onPause?: () => void;
  onResume?: () => void;
  /** Where the pencil goes: the campaign's full settings. */
  editHref: string;
  /** Where the chart goes: the campaign's own screen, with its queue. */
  statsHref: string;
  /** The ⋯ — the page owns the menu, the tile owns the button. */
  /*
   * ─── 10.12.2026 · כל מה שהיה בכרטיס המורחב, בתפריט של האריח ───────────
   *
   *   "במסך קמפיינים תמחק את 2 הקוביות האלה אין בהם שימוש."
   *
   * The two squares were the switch between this tile and the expanded card,
   * and the expanded card was the only place in the product carrying שכפול,
   * מחיקה, החזרה לפעילות, מכוון התור and the daily-repeat switch. Deleting
   * the toggle without them would have deleted five tools with it, so they
   * arrive here: one ⋯ , the same OverflowMenu the card used, built by the
   * page from the handlers it already had.
   *
   * A LIST AND NOT A HANDLER. `onMenu` opened one sheet and the ⋯ claimed
   * `aria-haspopup="menu"` over it — a button that says menu and opens a
   * comment form. The tile draws whatever rows it is handed and none if it
   * is handed none.
   */
  actions?: MenuAction[];
  /** "ימים ושעות" — opens the sheet the page owns. */
  onHours?: () => void;
  /*
   * ─── 03.12.2026 · THE PICTURE IS THE DOOR TO THE RUN'S POSTS ───────────
   *
   *   "תוסיף לי אופציה מהירה … שיהיה ניתן גם להוסיף פוסט פרסום
   *    אחר ולהחליף … שיהיה ניתן גם לבחור פוסט אחר בתוך הקמפיין"
   *
   * WHY THE COVER AND NOT A SIXTH ICON. The foot is measured at 360/390/430
   * with five controls on it and a day chip that is already the only thing
   * allowed to shrink — at 360 it shrank to "א׳,ב…" once and a cut label is
   * a missing label ("אין חיתוך טקסט או כפתורים"). A sixth 40px box takes
   * its width from that chip and nothing else. The cover costs the row
   * nothing, is 84px wide at the narrowest width this product is used on,
   * and is the advert's own face: pressing the picture of the ad to change
   * the ad is the shortest path there is to what he asked for.
   *
   * WITHOUT A HANDLER IT IS THE DECORATIVE PICTURE IT ALWAYS WAS — same box,
   * same radius, same `aria-hidden`, so a tile drawn where no sheet exists
   * loses nothing and gains no control that cannot act.
   */
  onPosts?: () => void;
  /** How many posts this run holds — the figure the card under the cover prints. */
  postCount?: number;
  /**
   * ─── 19.12.2026 · הערימה מאחורי התמונה ────────────────────────────────
   *
   *   "ליצור אפקט של ערימת כרטיסים, כאשר התמונה הראשית נמצאת בחזית ותמונות
   *    הפוסטים הנוספים מופיעות מאחור בהסטה קלה ובזווית עדינה."
   *
   * The covers of the OTHER posts in this run, front-most first, for the
   * sheets behind `media`. At most two are drawn: a third adds no depth at
   * 96px and costs a third <img> on a list that can hold fifty tiles.
   *
   * It is a separate prop rather than an array that includes the face because
   * `media` is what the whole card already draws from — the play mark, the
   * empty state, the measured suites — and folding the two would have made a
   * picture-less run with three other posts draw a stack with a hole in it.
   */
  covers?: { url: string; kind: 'image' | 'video' }[];
  /** Non-empty while a write for THIS campaign is in flight. */
  busy?: boolean;
  /** The whole account is paused — a tile may not claim to be running. */
  globalPaused?: boolean;
}

/** פעיל / מושהה / הסבב הושלם — the three the reference draws, from the real state. */
/*
 * ─── 26.11.2026 · THIS TILE HAS ITS OWN MAP, AND THAT IS WHY IT WAS MISSED ─
 *
 *   "החלת השינוי על כל כרטיסי הקמפיינים במערכת"
 *
 * Three cards read runBadge() in campaign.ts; this one does not, and a change
 * made there reaches three of the four pills while the grid tile quietly
 * keeps the old vocabulary. It is deliberately NOT switched over to runBadge
 * here — that helper speaks a six-value tone vocabulary and this pill has
 * three CSS states — but the two now agree on the two things the owner reads:
 * the words, and the one ending that may not claim completion.
 */
function statusOf(state: CampaignState, globalPaused: boolean): { label: string; tone: 'live' | 'held' | 'done' } {
  if (state.state === 'completed') {
    /* The same exception runBadge() makes, for the same reason: a round that
       published nothing is not a round that completed. */
    return state.progress.published === 0
      ? { label: 'הסתיים בלי פרסומים', tone: 'held' }
      : { label: 'הסבב הושלם', tone: 'done' };
  }
  if (state.state === 'stopped') return { label: 'נעצר', tone: 'held' };
  if (globalPaused || state.state === 'paused') return { label: 'מושהה', tone: 'held' };
  if (state.state === 'needs_attention') return { label: 'דורש טיפול', tone: 'held' };
  if (state.state === 'not_started') return { label: 'טרם התחיל', tone: 'held' };
  return { label: 'פעיל', tone: 'live' };
}

/*
 * JOINED WITHOUT A SPACE — "א׳,ב׳,ג׳" rather than "א׳, ב׳, ג׳" — which is the
 * reference's own spelling and also the only one that fits: the day chip
 * shares one row with four other controls now.
 *
 * THE GERESH STAYS, and that is not a style choice. Each letter is a
 * dictionary key of its own ('א׳' → 'Вс'), so a Russian screen gets
 * "Вс,Пн,Вт" by translating the letters as they are joined. Dropping the mark
 * made the keys miss and the chip came out "א-ו" in a Russian card — caught by
 * russian-rendered, which reads what is painted rather than what is written.
 */
const DAY_LETTER = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'];

/**
 * "א׳-ש׳" / "כל יום" / "א׳,ג׳,ה׳" — the reference’s own three shapes.
 *
 * Read off the schedule the page handed in, never off a clock: this line is
 * a setting, not a forecast, and the card beside it is the one that forecasts.
 */
function daysText(schedule: CampaignSchedule): string {
  if (!schedule.enabled) return 'כל יום';
  const days = [...(schedule.days ?? [])].sort((a, b) => a - b);
  if (days.length === 0) return 'לא נבחרו ימים';
  if (days.length === 7) return 'כל יום';
  /* A run of consecutive days reads as a range, which is what the reference
     draws for א׳-ש׳ and א׳-ו׳; anything else is listed. */
  const consecutive = days.every((d, i) => i === 0 || d === days[i - 1] + 1);
  /* t() PER LETTER, so any set of days reads in the chosen language. A whole
     combination could never be a dictionary key — there are 127 of them — and
     the letters are keys already. */
  if (consecutive && days.length > 2) return `${t(DAY_LETTER[days[0]])}-${t(DAY_LETTER[days[days.length - 1]])}`;
  return days.map((d) => t(DAY_LETTER[d])).join(',');
}

/**
 * THE HOUR, AND DELIBERATELY NOT A RANGE.
 *
 * The reference draws a clock and "11:00". This product has no closing hour
 * to draw: he had it removed — "יש להסיר לחלוטין את אפשרות שעת הסיום מממשק
 * הכרטיס" — and readSchedule() stopped reading the schedule_end column
 * (campaign-schedule.ts:48). A chosen day is open from this hour to midnight.
 */
function hoursText(schedule: CampaignSchedule): string {
  if (!schedule.enabled) return 'בכל שעה';
  return schedule.start || '08:00';
}

/**
 * ─── 04.12.2026 · השורה אומרת מה היא אומרת ────────────────────────────────
 *
 *   "איפה שרשום 11:00, שיהיה רשום הקמפיין יפורסם כל יום בשעה 11:00."
 *
 * The chip was a calendar, "כל יום", a hairline, a clock and "11:00" — five
 * marks that a person has to assemble into a sentence themselves, and two of
 * them were icons standing in for the words. It reads as a sentence now.
 *
 * BUILT FROM PARTS, NOT AS ONE STRING, for two reasons that are the same
 * reason: the days are the only piece that can be long (a custom week of six
 * separate letters), so they keep the one class the measured suite watches
 * for a cut, and each fixed phrase stays a dictionary key of its own instead
 * of a `§ § §` skeleton the Russian cannot answer.
 *
 * `בימים` ONLY WHEN THERE IS A LIST. "יפורסם כל יום" is a sentence;
 * "יפורסם בימים כל יום" is not, and "יפורסם א׳-ה׳" is not either.
 */
function scheduleSentence(schedule: CampaignSchedule): {
  lead: string;
  days: string | null;
  mid: string | null;
  hour: string | null;
} {
  const days = daysText(schedule);
  if (days === 'לא נבחרו ימים') return { lead: t('לא נבחרו ימים לפרסום'), days: null, mid: null, hour: null };
  /* The window is off: the engine publishes on any day at any hour, and a
     sentence with "בשעה 08:00" in it would be inventing one. Still four
     parts rather than one long string — see the line below about what a
     part is for. */
  if (!schedule.enabled) {
    return { lead: t('הקמפיין יפורסם'), days: t('בכל יום'), mid: t('ובכל שעה'), hour: null };
  }
  /* t() HERE RATHER THAN INSIDE daysText(), which is the branch above: that
     helper's "כל יום" is read as a value two lines up, and a translated one
     would stop matching the moment the app is in Russian. The letters it
     returns for a custom week are translated per letter, there. */
  const whole = days === 'כל יום';
  return {
    lead: whole ? t('הקמפיין יפורסם') : t('הקמפיין יפורסם בימים'),
    days: whole ? t('כל יום') : days,
    mid: t('בשעה'),
    hour: hoursText(schedule),
  };
}

/**
 * THE SENTENCE, AS SPANS — one line, four parts, each one a box of its own.
 *
 * `.anxt-days` and `.anxt-hour` keep the classes campaign-tile.test.ts sweeps
 * for a cut, and the words around them join that sweep: the sentence is the
 * part of this card a person reads rather than recognises, and half a
 * sentence is worse than the chip it replaced.
 */
function WhenWords({ schedule }: { schedule: CampaignSchedule }) {
  const said = scheduleSentence(schedule);
  return (
    <>
      <span className="anxt-whensay">{said.lead}</span>
      {said.days ? <span className="anxt-days" title={said.days}>{said.days}</span> : null}
      {said.mid ? <span className="anxt-whensay">{said.mid}</span> : null}
      {said.hour ? <span className="anxt-hour" dir="ltr">{said.hour}</span> : null}
    </>
  );
}

export function CampaignTile({
  campaign,
  ordinal,
  state,
  media,
  groups,
  schedule,
  pace,
  onPause,
  onResume,
  editHref,
  statsHref,
  actions,
  onHours,
  onPosts,
  postCount = 0,
  covers = [],
  busy,
  globalPaused,
}: CampaignTileProps) {
  const status = statusOf(state, Boolean(globalPaused));
  /* ONE PICTURE, TWO WRAPPERS. Written once so the button and the plain span
     can never drift into drawing a different cover — the box, the radius and
     the object-fit are the class's, which is why only the wrapper changes. */
  /*
   * ─── 03.12.2026 · A VIDEO HAS TO PAINT A FRAME ────────────────────────
   *
   *   "שיניתי פוסט בפרסומת רוסים למה הריבוע צבוע בלבן ולא בתמונה של /
   *    סרטון שמתפרסם"
   *
   * `#t=0.1` AND A PLAY MARK, which is what PostCover has drawn since it was
   * written and this tile never did. preload="metadata" fetches the header
   * only; without a time fragment iOS Safari has no frame to show and paints
   * the box EMPTY — a white square where the owner's advert should be, on the
   * screen he actually opens. The fragment asks for a tenth of a second in,
   * which is enough for a frame and still only the header plus one keyframe.
   *
   * AND THE PLAY MARK STAYS WHATEVER HAPPENS, for the case the frame still
   * does not paint: a video then reads as a video rather than as a picture
   * that failed to load. PostCover's own note says the same — "never a stock
   * image standing in for the owner's video".
   */
  /*
   * ONE PICTURE, ANY COVER. It was written for `media` alone; since the face
   * became a strip of every cover in the run (19.12.2026) each slide needs
   * the same treatment, so the box, the play mark and the empty state are a
   * function of the cover rather than of the one the tile started with.
   */
  const coverNode = (c: { url: string; kind: 'image' | 'video' } | null) =>
    c?.kind === 'video' ? (
      <>
        {/*
         * `#t=0.1` AND A PLAY MARK — "שיניתי פוסט בפרסומת רוסים למה הריבוע
         * צבוע בלבן ולא בתמונה של סרטון שמתפרסם", 03.12.2026.
         * preload="metadata" fetches the header only; without a time fragment
         * iOS Safari has no frame to show and paints the box EMPTY. The mark
         * stays whatever happens, so a video that will not paint still reads
         * as a video rather than as a picture that failed.
         */}
        <video aria-hidden src={`${c.url}#t=0.1`} muted playsInline preload="metadata" />
        <span aria-hidden className="anxt-play">
          <span>
            <svg viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5.5v13l11-6.5z" />
            </svg>
          </span>
        </span>
      </>
    ) : c ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img aria-hidden src={c.url} alt="" loading="lazy" />
    ) : (
      <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
        <rect x="3" y="4" width="18" height="16" rx="3" />
        <path d="m6 16 3.5-4 3 3L16 11l2 2.5" />
      </svg>
    );

  /*
   * ─── THE SHEETS BEHIND IT ────────────────────────────────────────────
   *
   * Two at most, the furthest drawn first so the DOM order is the stacking
   * order and no z-index has to be invented. Each is the real cover of a real
   * post, cropped by the same object-fit as the face — "לשמור על פרופורציות
   * התמונות ללא מתיחה או עיוות" is one declaration in the CSS, shared.
   *
   * A VIDEO BEHIND IS A STILL, not a second <video>. A sheet is 4px of paper
   * at the edge of a 96px box; decoding a video for it would cost what the
   * face costs and show nothing. The poster frame is what the eye reads
   * there, and where there is none the tinted box behind is honest about it.
   */
  /*
   * ─── 19.12.2026 · להחליק על התמונה ולראות מה יש בסבב ────────────────────
   *
   *   "שיהיה אופציה לעשות swipe איפה שהתמונה של הפוסט ולראות איזה פוסטים
   *    פעילים יש מבלי להכנס לקמפיין עצמו."
   *
   * EVERY COVER THE RUN HAS, as slides inside the face. The stack stays what
   * it was — paper behind the picture — and the picture itself becomes a
   * window the thumb can move.
   *
   * NATIVE SCROLL, NOT A GESTURE. CardSwiper already settled this for the run
   * strip: scroll-snap gives momentum, rubber-banding, a trackpad, a keyboard
   * and a screen reader for free, and a hand-written touch handler gives none
   * of them and fights the browser for the ones it tries to copy.
   */
  const slides = [...(media ? [media] : []), ...covers];

  /*
   * THE SHEETS NOW STAND FOR WHAT IS NOT ON SCREEN, which is why they count
   * from slides and not from `covers`: on a run with one post there is no
   * paper behind the picture, and on a run with five there are two sheets
   * whichever of the five the thumb has stopped on.
   */
  const behind = Math.min(Math.max(slides.length - 1, 0), 2);
  const sheets = behind
    ? Array.from({ length: behind }, (_, i) => (
        <span key={`sheet-${i}`} aria-hidden className="anxt-sheet" data-depth={behind - i} />
      )).reverse()
    : null;

  /*
   * ─── WHERE THE THUMB IS ──────────────────────────────────────────────
   *
   * Read off the scroll position rather than tracked by a handler: the strip
   * can also be moved by a trackpad, a keyboard, a screen reader or the
   * browser restoring a position, and only the element itself knows about
   * all of them. Rounded by half a slide so a finger resting between two
   * never leaves both dots dark.
   */
  const [slide, setSlide] = useState(0);
  const onStripScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const w = el.clientWidth || 1;
    /* Math.abs: in RTL the browser reports scrollLeft as zero or negative
       depending on the engine, and the sign is not the slide's business. */
    const at = Math.round(Math.abs(el.scrollLeft) / w);
    setSlide((prev) => (prev === at ? prev : Math.min(Math.max(at, 0), Math.max(slides.length - 1, 0))));
  };

  /*
   * ─── AND THE DOTS FOLLOW IT ──────────────────────────────────────────
   *
   * They count the covers the thumb can actually reach, and light the one it
   * is on. A post with no picture of its own has no slide to stop at, so the
   * exact figure stays where it has always been — on the card below, which
   * prints the run's real post count whether or not every post has a face.
   *
   * NONE AT ONE. There is nothing to navigate, and a single dot under a
   * single picture reads as a mark on the photograph.
   */
  const dots =
    slides.length > 1 ? (
      <span aria-hidden className="anxt-dots">
        {slides.map((c, i) => (
          <i key={`${c.url}-${i}`} data-on={i === slide ? '' : undefined} />
        ))}
      </span>
    ) : null;
  /*
   * ─── 12.12.2026 · המונה סופר קבוצות, לא שורות תור ──────────────
   *
   *   "למה רשום כאן 0/160 והקמפיין למטה 68/114 — בקמפיין הראשון
   *    יש 40 קבוצות סה״כ ובשני 57."
   *
   * 160 IS 40 GROUPS × 4 POSTS AND 114 IS 57 × 2. The pair was counted off
   * `state.progress`, which counts QUEUE ROWS — one per publication — while
   * the figure printed beside it two lines down is `targetCount`, the
   * round's GROUPS. Two different things, one card, nothing saying so.
   *
   * THIS IS THE SAME NUMBER HE REJECTED ONCE ALREADY, and campaign.ts records
   * it next to publishedTargetCount: "שיספור רק את הקבוצות שאליהם אמור
   * לצאת הפרסום וכמה פורסם מתוכם, לא צריך את המספר המנופח הזה זה מבלבל
   * לקוחות". That fix added targetCount / publishedTargetCount and put
   * them on the campaign CARD and the dashboard hero through groupProgress().
   * This tile is the one screen that never adopted it, so the inflated number
   * survived here — on the screen that lists every campaign at once.
   *
   * It goes through the same helper now, so all three screens answer the
   * question in the same unit, and the helper's own care comes with it: the
   * count is clamped to the total, hedged with "לפחות" when either figure
   * is a floor, and refused 100% while publications are still queued.
   *
   * THE ROW PAIR IS STILL THE FALLBACK. publishedTargetCount is absent on a
   * database without v38's columns, and groupProgress reports usable: false
   * there rather than calling that zero — drawing an empty bar over a round
   * that has published two hundred times is the worse of the two wrongs.
   */
  const byGroup = groupProgress(state, groups);
  const { published, total, scheduled } = {
    published: byGroup.usable ? byGroup.published : state.progress.published,
    total: byGroup.usable ? byGroup.total : state.progress.total,
    scheduled: state.progress.scheduled,
  };
  /* CLAMPED, because a truncated read can put published above the total it
     was counted against and a bar wider than its track is the one way this
     card could look broken. The same rule the cycle card follows. */
  const pct = byGroup.usable
    ? byGroup.percent
    : total > 0
      ? Math.max(0, Math.min(100, Math.round((published / total) * 100)))
      : 0;
  /*
   * ─── 10.12.2026 · המתג מראה את מה שהמתג כותב ───────────────────────────
   *
   *   "בדף קמפיינים שהקמפיין מסיים לפרסם להיום, המתג כבר לא בירוק למרות
   *    שהקמפיין פעיל. תסדר את זה."
   *
   * IT WAS READING THE ROUND AND NOT THE CAMPAIGN. `status.tone === 'live'`
   * is false the moment today's open rows reach zero — statusOf() returns
   * 'done' for a finished round — so a campaign that publishes every day at
   * 10:05 went grey at 10:40 and stayed grey until the next morning, over a
   * card whose own line underneath said "הקמפיין יפורסם כל יום בשעה 10:05".
   *
   * AND IT WAS NOT ONLY A COLOUR. The switch calls onPause when it reads ON
   * and onResume when it reads OFF, so a finished round could not be PAUSED
   * from this screen at all: the only thing the control offered was to
   * resume a campaign that was already active. The owner's way to stop
   * tomorrow's round was gone for most of the day.
   *
   * SO IT ASKS THE RECORD, which is the only thing the control writes:
   * pauseCampaign() sets status to 'paused' or 'active' and touches nothing
   * else (client.ts:3374-3383). Campaign['status'] is exactly those three
   * values plus 'archived' (types.ts:74), so this is total — an archived
   * campaign reads OFF, which is what 'stopped' always meant here.
   *
   * THE PILL KEEPS THE ROUND. "הסבב הושלם" is still what the badge says and
   * the tick is still its glyph: the two answer different questions, and
   * conflating them is what put a dead switch over a living campaign. The
   * glyph below therefore keeps reading `roundLive`, not this.
   */
  const roundLive = status.tone === 'live';
  /*
   * ─── AND NOT `campaign.status === 'active'` ALONE, WHICH WAS MEASURED ──
   *
   * The first cut of this fix read exactly that, and an adversarial pass over
   * it found two states where it swaps one lie for another:
   *
   *   A ROUND THAT REALLY IS OVER. 'completed' with the daily repeat OFF is
   *   a campaign that will never publish again, and its record still says
   *   'active'. A green switch there promises tomorrow to somebody who has
   *   nothing coming.
   *
   *   A CAMPAIGN THE OWNER STOPPED. stopCampaign() writes 'archived', turns
   *   every schedule off and sweeps the queue (client.ts:3390-3409), and an
   *   archived round is still DRAWN on this screen — the "הסתיימו" filter is
   *   `finished`, which includes it. Asking the record alone would light it
   *   green the moment anything set the status back.
   *
   * campaignFinished() IS THE SCREEN'S OWN RULE, not a sixth opinion: the
   * page already counts its chips with it (page.tsx:382-385), and it says
   * precisely "a round that finished today is not a campaign that finished"
   * — completed + repeats + not archived + not paused is NOT finished
   * (campaign.ts:1285-1290). readRepeat().enabled is `repeat_enabled === true`
   * and reads no account setting, so the tile can ask it with what it holds.
   *
   * globalPaused IS DELIBERATELY NOT IN HERE, and that is the same principle
   * read twice: it is not what this control writes. With it in, no single
   * campaign could be paused while the account was globally held — the
   * switch read OFF, so the only press it offered was a resume that wrote
   * 'active' over 'active' and toasted "הקמפיין ממשיך." over nothing. The
   * pill above already says "מושהה" for the account's own pause; statusOf()
   * takes globalPaused for exactly that.
   */
  const finished = campaignFinished(state.state, campaign.status, readRepeat(campaign).enabled);
  const running = campaign.status === 'active' && !finished;
  const profile = paceProfile(pace ?? null);
  /*
   * THE CARD'S OWN COLOUR, and the SAME one the full card uses — the
   * campaign's number picks it, so the compact view and the list stay
   * recognisably the same campaigns. It marks the NUMBER CHIP only.
   *
   * ─── 11.12.2026 · המסגרת כחולה ───────────────────────────────────────
   *   "הצבע מסגרת לקובייה קמפיינים בצבע כחול."
   * The ring used to carry this hue too, so the grid was a row of pink,
   * green and purple frames. One blue ring for every tile now — it is in
   * globals.css rather than here, because a border that is the same on every
   * card is a rule and not a per-card decision.
   */
  const identity = campaignIdentity(ordinal);

  return (
    <div className="anxt-tile" data-tone={status.tone} data-identity={identity.slot}>
      {/* ── the body and the picture beside it ───────────────────────────
          IN THIS ORDER BECAUSE THE PAGE IS RTL: the first child is the one
          on the RIGHT, which is where the reference puts the words, and the
          picture that follows lands on the left. */}
      <div className="anxt-top">
        <div className="anxt-body">
          {/* ── the name, the number, the status — and the ⋯ beside them ── */}
          <div className="anxt-head">
            {/* THE ⋯ IS IN THE CARD'S TOP CORNER — measured off the reference:
                its dots sit at x1259-1301 of a card whose inner edge is 1352,
                hard against the start corner, with the name ending to its
                left. FIRST in the row, because in a right-to-left card the
                first child is the right-hand one. */}
            {actions && actions.length > 0 && (
              <OverflowMenu
                className="anxt-more"
                label={`עוד פעולות לקמפיין "${keep(campaign.name)}"`}
                actions={actions}
                glyph={
                  <svg aria-hidden viewBox="0 0 24 24" fill="currentColor">
                    <circle cx="5" cy="12" r="1.9" />
                    <circle cx="12" cy="12" r="1.9" />
                    <circle cx="19" cy="12" r="1.9" />
                  </svg>
                }
              />
            )}
            <span className="anxt-words">
              <span className="anxt-name" dir="auto" data-no-translate>{campaign.name}</span>
              <span className="anxt-no">
                {/* The WORD step of the campaign's hue, not the fill step: this
                    gem sits on the tile, not on a filled chip, and the fill
                    step measures under 2 on a dark one. globals.css holds both,
                    one set per mode, keyed by the slot on the tile root. */}
                <svg aria-hidden viewBox="0 0 24 24" fill="currentColor" style={{ color: 'var(--id-word)' }}>
                  <path d="M6 3h12l4 6-10 12L2 9z" />
                </svg>
                קמפיין #{ordinal}
              </span>
            </span>
          </div>

          {/* THE STATUS IS ITS OWN LINE, not a third line inside the words:
              the reference right-aligns it to the body's edge — past where the
              name and the number stop, which is where the ⋯ reserves its
              corner — and that is only possible outside that row. */}
          <span className="anxt-pill" data-tone={status.tone}>
            <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              {/* A TICK INSIDE THE CIRCLE on a finished round — the reference's
                  own mark. The circle below is already drawn for every state,
                  so this is the same glyph the big card's CheckCircleIcon is,
                  built from the parts this pill already has. */}
              {status.tone === 'done' ? (
                <path d="m8.4 12.3 2.5 2.5 4.7-5" />
              ) : roundLive ? (
                <path d="M9 7.5v9l7-4.5z" fill="currentColor" stroke="none" />
              ) : (
                <path d="M9.5 7.5v9M14.5 7.5v9" />
              )}
              <circle cx="12" cy="12" r="9.2" />
            </svg>
            {status.label}
          </span>

          {/* ── the meter ──
              THE REFERENCE'S OWN ORDER: the fraction at the start of the line
              (the right, in Hebrew), the track across the middle, the
              percentage chip at the end.

              dir="ltr" OR IT READS BACKWARDS. "170 / 250" in a right-to-left
              paragraph renders as "250 / 170" — the published count and the
              ceiling swap places, and the card reports a round that has
              published more than it planned. Caught in a screenshot. */}
          <div className="anxt-meter">
            <span className="anxt-of" dir="ltr">{published} / {total}</span>
            <span className="anxt-track">
              <span className="anxt-bar" data-tone={status.tone} style={{ width: `${pct}%` }} />
            </span>
            <span className="anxt-pctchip" data-tone={status.tone}>{pct}%</span>
          </div>

          {/* ── the three figures, and every one of them is a stored count ──
              פורסמו · בתור · קבוצות, right to left, which is the reference's
              order and the order this file already drew: measured off the
              image, the people glyph is its left-hand column (x433–732) and
              the speech bubble its right-hand one (x1030–1328). The icons
              above them are what this pass added; the sequence was not
              touched. (The brief's own sentence lists them the other way —
              "שורת נתונים: קבוצות, בתור, פורסמו" — and the image wins:
              "התמונה היא מקור האמת הוויזואלי".) */}
          <div className="anxt-figs">
            <span className="anxt-fig">
              {/* A SPEECH BUBBLE WITH A CLOCK IN IT, which is the glyph the
                  reference draws over "פורסמו": a post that has gone out, and
                  the hour it went. */}
              <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M13 3.6a7.9 7.9 0 1 1-6.3 12.7l-3 .9 1.1-2.9A7.9 7.9 0 0 1 13 3.6z" />
                <path d="M13 7.9v3.6l2.4 1.4" />
              </svg>
              <b>{published}</b>
              <span>{t('פורסמו')}</span>
            </span>
            <span className="anxt-fig">
              <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 4 3 11l7 2.6L12.6 21z" />
                <path d="m10 13.6 4.4-4.4" />
              </svg>
              <b>{scheduled}</b>
              <span>{t('בתור')}</span>
            </span>
            <span className="anxt-fig">
              <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="9" cy="8" r="3.2" />
                <path d="M3.5 19c0-3 2.5-4.6 5.5-4.6s5.5 1.6 5.5 4.6" />
                <path d="M16 5.4a3 3 0 0 1 0 5.2M17.6 14.8c2 .6 3.4 2 3.4 4.2" />
              </svg>
              <b>{groups}</b>
              <span>{t('קבוצות')}</span>
            </span>
          </div>
        </div>

        {/*
          ─── 19.12.2026 · תצוגת הפוסטים: ערימה, נקודות, וכרטיס מתחת ───────
          *
          * THE SHEETS ARE DRAWN FROM THE POSTS THAT EXIST, not from a count.
          * `covers` holds the other posts' own faces, so a run with four
          * posts shows four different pictures leaning behind each other and
          * a run with one shows one flat picture — "כאשר קיים פוסט אחד בלבד,
          * אין להציג שכבות נוספות", and it falls out of the data rather than
          * out of a condition anyone has to remember.
          *
          * AT MOST TWO BEHIND. A third sheet at 96px wide is two pixels of
          * paper nobody can see, and a third <img> on a screen that can hold
          * fifty tiles is fifty images nobody can see.
          *
          * THE COLUMN STRETCHES AND THE PICTURE GIVES WAY. The card's height
          * is set by the words beside it; the stack is `flex: 1` inside this
          * column, so the dots and the card below take their room from the
          * PICTURE and not from the tile — "אין להגדיל משמעותית את גובה
          * הכרטיס" is answered by the layout rather than by a measurement.
          */}
        <div className="anxt-side">
          {/*
            THE FACE IS A STRIP NOW, AND THE WRAPPER STOPPED BEING A BUTTON.
            A scroll container inside a <button> is a control a thumb cannot
            drag without the browser deciding it was pressed; each slide
            carries the press instead, which is also what lets a screen reader
            say which of the covers it is on.
          */}
          <div className="anxt-pic">
            {sheets}
            <div
              className="anxt-face"
              onScroll={slides.length > 1 ? onStripScroll : undefined}
              role={slides.length > 1 ? 'group' : undefined}
              aria-label={slides.length > 1 ? `${t('פוסטי הקמפיין')} ${keep(campaign.name)}` : undefined}
            >
              {slides.length ? (
                slides.map((c, i) =>
                  onPosts ? (
                    <button
                      key={`${c.url}-${i}`}
                      type="button"
                      className="anxt-slide"
                      onClick={onPosts}
                      disabled={busy}
                      aria-label={`פוסטי הפרסום של הקמפיין "${keep(campaign.name)}"`}
                    >
                      {coverNode(c)}
                    </button>
                  ) : (
                    <span key={`${c.url}-${i}`} className="anxt-slide" aria-hidden>
                      {coverNode(c)}
                    </span>
                  ),
                )
              ) : onPosts ? (
                /* No cover anywhere in the run: the placeholder keeps the box
                   and the way in, so an empty picture is still a door. */
                <button
                  type="button"
                  className="anxt-slide"
                  onClick={onPosts}
                  disabled={busy}
                  aria-label={`פוסטי הפרסום של הקמפיין "${keep(campaign.name)}"`}
                >
                  {coverNode(null)}
                </button>
              ) : (
                <span className="anxt-slide" aria-hidden>
                  {coverNode(null)}
                </span>
              )}
            </div>
            {dots}
          </div>

          {/*
            THE COUNT, IN WORDS, UNDER THE PICTURE.
            *
            * It replaces the little stacked-sheets badge that used to sit ON
            * the cover with a number beside it. The badge said "there are
            * more of these" to somebody who already knew; this says how many
            * and what pressing it does, which is what the brief asked for and
            * what a person reads without being told.
            *
            * Only where there is something to open: without onPosts the tile
            * is the decorative one and a card promising a view nothing can
            * show would be a dead control.
          */}
          {onPosts && postCount > 0 && (
            <button type="button" className="anxt-posts" onClick={onPosts} disabled={busy}>
              <span className="anxt-postsline">
                <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m12 3 9 4.6-9 4.6-9-4.6z" />
                  <path d="m3 12.4 9 4.6 9-4.6" />
                  <path d="m3 16.9 9 4.6 9-4.6" />
                </svg>
                {/*
                  ONE PATTERN, NOT A NUMBER GLUED TO A WORD. Hebrew needs two
                  forms and Russian needs three — "2 постов" is what a fixed
                  plural produced, and russian-rendered.test.ts caught it. The
                  count goes INTO the sentence so i18n can pick the form the
                  number asks for in either language.
                */}
                <b dir="auto">{t(`${postCount} פוסטים בקמפיין`)}</b>
              </span>
              <span className="anxt-postsmore" dir="auto">
                {t('צפייה בכל הפוסטים')}
                <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m14 6-6 6 6 6" />
                </svg>
              </span>
            </button>
          )}
        </div>
      </div>

      {/* ── ONE ACTION ROW: edit · days and hour · speed · on/off · stats ──
          Right to left, in the reference's order. Every control here is the
          one this tile already carried. */}
      <div className="anxt-foot">
        <Link className="anxt-icon" href={editHref} aria-label={`עריכת הקמפיין "${keep(campaign.name)}"`}>
          <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M4 20h4l10-10-4-4L4 16z" />
            <path d="m13.5 6.5 4 4" />
          </svg>
        </Link>

        {/*
          ── WHEN IT PUBLISHES, AND THE WAY TO CHANGE IT ───────────────────
          "בכל כרטיס קמפיין יש להוסיף כפתור חדש בשם 'ימים ושעות'."

          The line that PRINTS the schedule IS the button that opens it,
          rather than a second control beside it: the owner's finger is
          already going to the days and the hour when he wants to change the
          days and the hour. Without a handler it stays the line it was.
        */}
        {onHours ? (
          <button type="button" className="anxt-when anxt-whenbtn" onClick={onHours} disabled={busy} aria-label={`ימים ושעות לקמפיין "${keep(campaign.name)}"`}>
            <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <rect x="3" y="5" width="18" height="16" rx="3" />
              <path d="M3 10h18M8 3v4M16 3v4" />
            </svg>
            <WhenWords schedule={schedule} />
          </button>
        ) : (
          <p className="anxt-when">
            <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <rect x="3" y="5" width="18" height="16" rx="3" />
              <path d="M3 10h18M8 3v4M16 3v4" />
            </svg>
            <WhenWords schedule={schedule} />
          </p>
        )}

        {/*
          THE SPEED IS THE ACCOUNT'S, not this campaign's — one engine, one
          pace, exactly as rules.ts defines it. This was a <select> and it is a
          READOUT now: "יש להעביר את בחירת מהירות הפרסום מלוח הבקרה אל מסך
          ההגדרות" (18.11.2026), and a tile on a list of rounds is the third
          place an account setting may not also be chosen from.

          THE BOX IS THE SAME BOX. Same .anxt-pace pill, same glyph, same
          height — the row it sits in is measured at 360/390/430/600 by
          campaign-tile.test.ts, so the pill keeps its place and only its
          insides stopped being a control. The chevron went with the dropdown:
          it pointed at a menu that no longer opens.

          "לא נבחר" rather than a blank, for the state every account is in
          until somebody picks a mode — see rules.ts, and the same words the
          dashboard's own box prints.
        */}
        {/*
          THE MODE'S OWN WORD GOES THROUGH t(), AND ONLY INSIDE THE ARIA.
          The visible span below is a bare Hebrew text node, which the DOM
          translator rewrites by itself — that is how every mode name in this
          product has been translated since the Russian was added. An
          accessible NAME is different: the sentence around it IS translated
          from the dictionary, so a raw label would leave "Скорость публикации:
          רגיל" on one line, which is exactly what russian-rendered.test.ts
          calls a half-translated sentence.
        */}
        {/*
          ─── 04.12.2026 · ומה "מהיר" בכלל אומר ────────────────────────────

            "איפה שרשום מהיר לרשום קצב פרסום שאני ישדעו בכלל מה זה."

          The pill printed the VALUE alone — "מהיר", "רגיל" — with nothing
          naming what it is the value of. The word was already in the aria
          label, where only a screen reader ever met it; the sighted owner
          got one adjective floating between a pencil and a switch.

          STACKED, NOT JOINED BY A DOT. "קצב פרסום: מהיר" on one line is
          about 110px in Hebrew and half as much again in Russian, and this
          row has four controls on it at 360. The label above the value is
          the shape this product already uses wherever a figure needs naming
          (Fact on the campaign screen, the three figures in the box above),
          and it costs the row nothing.
        */}
        <p className="anxt-pace" aria-label={`${t('קצב פרסום')}: ${profile ? t(profile.label) : t('לא נבחר')}`}>
          <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 21a9 9 0 1 1 9-9" />
            <path d="m12 12 4.5-3" />
          </svg>
          <span className="anxt-pacestack">
            <span dir="auto" className="anxt-pacelabel">{t('קצב פרסום')}</span>
            <span dir="auto" className="anxt-pacename">{profile ? profile.label : t('לא נבחר')}</span>
          </span>
        </p>

        {/*
          ─── 04.12.2026 · מתג ההדלקה, לפי הפרומט העיצובי ──────────────────

            "פרומט עיצובי מחייב לכפתור ההדלקה."

          THE WORDS ARE THE POINT. It was a bare track and a knob — the same
          shape as the two sliders in הגדרות, with nothing on it saying what
          it switches or which way is on. The reference draws both states in
          words, side by side: the live half filled, carrying the knob, and
          the other half greyed beside it, so the control says what it IS and
          what it WOULD BE without being touched.

          GREEN, NOT BRAND BLUE, and only here. Every other blue on this card
          is a destination — the pencil, the chart, the day chip — and this
          is the one control that changes whether the account publishes at
          all. The reference gives it the status colour the pill above it
          already uses for "פעיל", which is the same answer this card gives
          twice now instead of two different ones.

          data-on CARRIES THE STATE, as it did, so the CSS owns the whole
          appearance and this file owns none of it.
        */}
        <button
          type="button"
          role="switch"
          aria-checked={running}
          aria-label={`פרסום בקמפיין "${keep(campaign.name)}"`}
          disabled={busy || (running ? !onPause : !onResume)}
          onClick={() => (running ? onPause?.() : onResume?.())}
          className="anxt-pow"
          data-on={running ? 'yes' : 'no'}
        >
          {/* THE ORDER IS THE REFERENCE'S, and it is the order of the
              language: the live half sits at the inline START — the right in
              Hebrew, the left in Russian — with the knob against the outer
              edge of the control, and the other half beside it. Each half
              carries its own knob and only the live one shows it, so the
              disc is always at the end the state is on and the switch reads
              as a switch in both states rather than only in one. */}
          <span aria-hidden className="anxt-powside anxt-powon">
            <span className="anxt-powknob" />
            {t('דולק')}
          </span>
          <span aria-hidden className="anxt-powside anxt-powoff">
            {t('כבוי')}
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M12 4v8" />
              <path d="M18.4 7.6a9 9 0 1 1-12.8 0" />
            </svg>
            <span className="anxt-powknob" />
          </span>
        </button>

        <Link className="anxt-icon anxt-stats" href={statsHref} aria-label={`סטטיסטיקה לקמפיין "${keep(campaign.name)}"`}>
          <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M5 19V11M12 19V5M19 19v-6" />
          </svg>
        </Link>
      </div>

      {/*
        ── AND THE WAY BACK, for a campaign that is actually held.
           The reference's card is running and so draws no such button; this
           one appears only where there is something to come back from, which
           is the answer to "למה במסך קמפיינים אין כפתור להדלקת קמפיינים" and
           leaves a running card exactly as the reference draws it.
      */}
      {/*
        ─── 03.12.2026 · "חזרה לפעילות" הוסר ────────────────────────────────
        
          "כפתור חזרה לפעילות? למה אם גם ככה הקמפיין עובד - למחוק."
        
        It was added for "למה במסך קמפיינים אין כפתור להדלקת קמפיינים" — at the
        time the tile had no visible way to start a held round. It has one now:
        the switch in the action row above, which calls the SAME onResume. Two
        controls for one write is the thing this file's own notes call out
        ("one control per view"), and the second one was a full-width band
        under every finished round — which is most of his list.
        
        NOTHING IS LOST. The switch is enabled whenever onResume is passed
        (`disabled={busy || (running ? !onPause : !onResume)}`), so a held or
        finished round is still one tap from publishing again, in the place the
        reference draws it.
      */}
    </div>
  );
}
