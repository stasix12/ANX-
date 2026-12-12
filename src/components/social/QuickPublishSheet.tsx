'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { friendlyMessage } from '@/lib/social/errors';
import { listSchedules, listVariants, listWorkers } from '@/lib/social/client';
import {
  planQuickPublish,
  quickPublish,
  quickPublishContext,
  seedTargetsFromSchedules,
  type LibraryPost,
  type QuickPublishContext,
  type QuickPublishPlan,
  type QuickPublishResult,
} from '@/lib/social/library';
import { agree, counted, formatDayMonthHe, formatInstantHe, zonedDateISO, zonedToUtc } from '@/lib/social/time';
import { Stamp } from './DateTime';
import { coverOf } from './PostCover';
import type { MediaItem } from '@/lib/social/types';
import { SchedulePlanPreview, type SchedulePlan } from './SchedulePicker';
import { MIN_GAP_SECONDS, gapChoiceLabel } from '@/lib/social/campaign-schedule';
import { accountGapLabel } from '@/lib/social/rules';
import { TargetPicker } from './TargetPicker';
import { Badge, Button, ButtonLink, Notice, Sheet, SkeletonList, inputClass, useConfirm } from './ui';

/*
 * The scheduler's own quick intervals, so the two screens never disagree —
 * and IN SECONDS, which is the unit everything under this sheet uses.
 *
 * The old list was minutes, and its "30" chip read "30 דק׳" on a screen whose
 * engine was being asked for thirty SECONDS. One tap moved the account floor
 * the wrong way by a factor of sixty.
 */
/* QUICK_GAPS — the six "מרווח מהיר" chips — went with the gap picker on
   07.11.2026. מצב פרסום חכם is the only place that number is chosen now. */

/**
 * Publishing a library post without opening the editor: pick groups, pick the
 * timing, read the real schedule, confirm.
 *
 * Everything here is borrowed rather than rebuilt. Groups come from the same
 * <TargetPicker> the editor uses (its replace/merge/hidden rules are pinned by
 * worker/test/picker.test.ts). The plan comes from planQuickPublish(), which
 * derives its instants from dripSlots() — the planner's own function — off the
 * same draft the write uses, so the preview and the materialised queue cannot
 * disagree. Nothing at all is written until the button at the bottom is pressed,
 * which is the shape PostEditor's pre-launch review has.
 */

/**
 * Where the owner actually finds the "test mode" switch.
 *
 * The toggle's label on the settings screen is "מצב בדיקה" and it lives on the
 * third tab, "פרסום בקבוצות". Saying "TEST MODE … אפשר לכבות בהגדרות" sent
 * them hunting for a name that is not written anywhere on that screen.
 */
const TEST_MODE_PATH = 'הגדרות ← פרסום בקבוצות ← "מצב בדיקה"';

export function QuickPublishSheet({
  open,
  onClose,
  item,
  onDone,
  onTune,
}: {
  open: boolean;
  onClose: () => void;
  item: LibraryPost | null;
  onDone?: () => void;
  /** Hands over to the live queue tuner on the library screen after a launch. */
  onTune?: () => void;
}): React.ReactElement | null {
  const [ctx, setCtx] = useState<QuickPublishContext | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [workerOnline, setWorkerOnline] = useState<boolean | null>(null);
  const [variantProblem, setVariantProblem] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [mode, setMode] = useState<'now' | 'schedule'>('now');
  const [date, setDate] = useState(() => zonedDateISO(new Date()));
  const [time, setTime] = useState('09:00');
  const [gap, setGap] = useState(20);
  /*
   * The instant the plan is computed from. Kept in state and refreshed on a
   * timer rather than read on every render: a preview computed from a different
   * anchor than the one on screen is a lie with a countdown on it, and a fresh
   * `new Date()` per render would also recompute the whole plan on every
   * keystroke.
   */
  const [anchor, setAnchor] = useState(() => new Date());
  const [showAllRows, setShowAllRows] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<QuickPublishResult | null>(null);

  const confirm = useConfirm();
  const postId = item?.post.id ?? null;
  /* rules.ts applies browser.maxPerCampaignPerDay only to rows that carry a
     campaign, so the snapshot needs to know whether this post has one. */
  const postCampaignId = item?.post.campaign_id ?? null;

  /* One snapshot per opening: targets, the owner's real settings and ceilings,
     this post's own schedules, and whether the PC worker is up. */
  const load = useCallback(async () => {
    if (!postId) return;
    setLoadError(null);
    setCtx(null);
    try {
      const [snapshot, schedules, variants, workers] = await Promise.all([
        quickPublishContext(postCampaignId),
        listSchedules(postId),
        listVariants(postId),
        listWorkers().catch(() => []),
      ]);
      setCtx(snapshot);
      setGap(Math.max(MIN_GAP_SECONDS, snapshot.effectiveGapSeconds || 1200));
      setWorkerOnline(workers.some((w) => w.online));
      const approved = variants.filter((v) => v.approval === 'approved' && v.text.trim());
      setVariantProblem(
        variants.length && !approved.length
          ? 'יש גרסאות אך אף אחת לא אושרה. אשרו לפחות גרסה אחת (או מחקו את כולן כדי לפרסם את הטקסט הבסיסי).'
          : null,
      );
      /*
       * The selection starts from this post's own most recent schedule, active
       * one preferred, minus targets deleted since — the rule pinned by
       * worker/test/selection.test.ts. There are no Facebook Pages on this
       * account, so the editor's last fallback would seed nothing; an empty
       * selection is a legitimate state and is left visible rather than quietly
       * turned into "everything".
       */
      setSelectedIds(seedTargetsFromSchedules(schedules, snapshot.targets));
    } catch (err) {
      setLoadError(friendlyMessage(err, 'טעינה נכשלה.'));
    }
  }, [postId, postCampaignId]);

  useEffect(() => {
    if (!open || !postId) return;
    setResult(null);
    setError(null);
    setShowAllRows(false);
    setMode('now');
    setDate(zonedDateISO(new Date()));
    setTime('09:00');
    setAnchor(new Date());
    load();
  }, [open, postId, load]);

  /* "Now" moves. Keep the anchor close to it so the plan on screen does not go
     stale while the groups are being chosen. */
  useEffect(() => {
    if (!open || result) return;
    const id = setInterval(() => setAnchor(new Date()), 30_000);
    return () => clearInterval(id);
  }, [open, result]);

  const startAt = useMemo(
    () => (mode === 'now' ? anchor.toISOString() : date && time ? zonedToUtc(date, time).toISOString() : anchor.toISOString()),
    [mode, date, time, anchor],
  );

  /* The plan is pure arithmetic over the snapshot, so it is recomputed locally
     on every change instead of asking the server again. */
  const plan: QuickPublishPlan | null = useMemo(() => {
    if (!ctx || !selectedIds.length) return null;
    return planQuickPublish(ctx, { targetIds: selectedIds, startAt, gapSeconds: gap, mode }, anchor);
  }, [ctx, selectedIds, startAt, gap, mode, anchor]);

  /* The same shape the editor's preview renders, so the two screens read alike. */
  const previewPlan: SchedulePlan | null = useMemo(() => {
    if (!plan || !plan.rows.length) return null;
    const slots = plan.rows.map((r) => new Date(r.at));
    return {
      slots,
      /*
       * Never "simultaneous": quick publish gives every target its own instant,
       * and even the single-target 'now' launch is one row for one named group.
       * Saying true here made the preview read "כל 1 היעדים" instead of the
       * group's own name.
       */
      simultaneous: false,
      summary:
        plan.mode === 'now'
          ? 'פרסום אחד — נכנס לתור מיד'
          : plan.rows.length === 1
            ? 'פרסום אחד'
            : `${plan.rows.length} פרסומים, אחד כל ${gapChoiceLabel(plan.gapSeconds)}${plan.days > 1 ? `, על פני ${plan.days} ימים` : ''}`,
      firstAt: slots[0],
      lastAt: slots[slots.length - 1],
      days: plan.days,
    };
  }, [plan]);

  const groupCount = useMemo(
    () => selectedIds.filter((id) => ctx?.targets.find((t) => t.id === id)?.channel === 'facebook_group').length,
    [selectedIds, ctx],
  );
  const overlap = useMemo(
    () => (item ? selectedIds.filter((id) => item.publishedTargetIds.includes(id)) : []),
    [selectedIds, item],
  );

  /*
   * THE DOUBLE-TAP GUARD ON THE BUTTON THAT ACTUALLY PUBLISHES.
   *
   * `busy` below is React state: it is not set until the render AFTER the
   * click, so two taps dispatched inside one task both reach quickPublish().
   * Measured on the settings screen, which had the identical shape: three
   * same-task taps produced three full saves. Here the cost is not a wasted
   * request — it is a second set of queue rows for the same post and the same
   * groups, i.e. the same text posted twice to each of them under the owner's
   * own Facebook account. There is no undo for that.
   *
   * A ref flips synchronously inside the handler, which is the only thing
   * that can stop the second tap. One tap behaves exactly as it always did.
   * Same guard, same reason, as `writing` in src/app/social/page.tsx.
   *
   * ─── AND IT MUST BE DECLARED HERE, ABOVE THE EARLY RETURN ──────────────
   *
   * It was below it, and that is the crash the owner photographed: "המסך הזה
   * נתקע". The library mounts this sheet permanently with `open={false}`
   * (library/page.tsx), so the first render takes `if (!open || !item)
   * return null` and never reaches the hook. The first tap on "פרסם" renders
   * past that line, React counts one hook more than last time, and throws
   * #310 — a client render error, which is why the boundary showed no
   * `digest` and there was nothing to look up.
   *
   * It was unreachable by every test in this suite and by `next build`:
   * react-hooks/rules-of-hooks is the check that names this in one line, and
   * `next lint` was removed in Next 16, so nothing had run it in this repo
   * for as long as the rule has existed here.
   */
  const publishing = useRef(false);

  if (!open || !item) return null;

  const post = item.post;
  const media = post.media as MediaItem[];
  const cover = coverOf(media);
  const postTitle = post.title || post.base_text.slice(0, 60) || 'ללא כותרת';
  /*
   * ─── THE POST ITSELF IS NOT OURS TO REWRITE ─────────────────────────────
   *
   * This header is the last place the owner sees the post before it goes out,
   * and the DOM translator looks up every text node against the dictionary.
   * src/lib/social/compose.ts builds its suggested text from a TEMPLATE that
   * is itself a dictionary pattern (i18n.ts), so a post written with that
   * help came back part Russian on this screen — "✨ ניקוי ספות с выездом на
   * дом — באר שבע והסביבה!" — while Facebook would receive the Hebrew. A
   * preview that does not match what is about to be published is worse than
   * no preview.
   *
   * So the owner's own words carry data-no-translate, and only the FALLBACKS
   * stay translatable: "ללא כותרת" and "בלי טקסט — מדיה בלבד" are this app
   * speaking, not the customer, and a Russian speaker must be able to read
   * them.
   */
  const titleIsOwn = Boolean(post.title || post.base_text);

  /*
   * A first pass in the sheet so the obvious refusals are shown beside the
   * control that caused them. quickPublish() validates again on its own — this
   * does not replace it, and the two say the same sentences on purpose.
   */
  function localProblem(): string | null {
    if (variantProblem) return variantProblem;
    if (!selectedIds.length) return 'בחרו לפחות יעד אחד.';
    if (ctx?.browser.testMode && groupCount > 1)
      // See TEST_MODE_PATH: the setting is called "מצב בדיקה" on the screen
      // the owner is being sent to, and "TEST MODE" appears nowhere there.
      return `מצב בדיקה פעיל — אפשר לבחור קבוצה אחת בלבד. כדי לכבות: ${TEST_MODE_PATH}.`;
    if (mode === 'schedule' && (!date || !time)) return 'בחרו תאריך ושעה.';
    return null;
  }

  async function onConfirm() {
    const problem = localProblem();
    if (problem) {
      setError(problem);
      return;
    }
    if (publishing.current) return;
    publishing.current = true;
    setBusy(true);
    setError(null);
    try {
      const r = await quickPublish({
        postId: post.id,
        targetIds: selectedIds,
        startAt,
        gapSeconds: gap,
        mode,
        /* The data layer cannot open a dialog, so the question lives here — the
           editor's own wording, for the same double-tap it protects against. */
        onPending: (pending) =>
          confirm.ask({
            title: 'הפוסט הזה כבר בדרך החוצה',
            body:
              pending === 1
                ? 'פרסום אחד של הפוסט הזה כבר ממתין ויֵצא לבד. להוסיף סבב נוסף על גביו?'
                : `${pending} פרסומים של הפוסט הזה כבר ממתינים ויצאו לבד. להוסיף סבב נוסף על גביהם?`,
            confirmLabel: 'הוסף סבב',
            cancelLabel: 'לא, השאר כמו שהוא',
          }),
      });
      if (r.cancelled) {
        setBusy(false);
        return;
      }
      /* r.targetCount, not selectedIds.length: the data layer drops targets that
         no longer exist, and reporting the selection would claim more than went in. */
      setResult(r);
      onDone?.();
    } catch (err) {
      setError(friendlyMessage(err, 'התזמון נכשל.'));
    } finally {
      publishing.current = false;
      setBusy(false);
    }
  }

  /*
   * How many CALENDAR DAYS this launch covers, from the two instants the
   * panel already prints. Local days, through the product's own formatter, so
   * a launch that starts at 23:40 and ends at 02:06 counts as the two days it
   * really is rather than the two and a half hours it lasts.
   */
  const spanDays =
    result && result.endAt
      ? new Set(
          [result.startAt, result.endAt].map((iso) => zonedDateISO(new Date(iso))),
        ).size === 1
        ? 1
        : Math.max(
            2,
            Math.round(
              (Date.parse(zonedDateISO(new Date(result.endAt))) -
                Date.parse(zonedDateISO(new Date(result.startAt)))) /
                86_400_000,
            ) + 1,
          )
      : 1;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={result ? 'מה קרה עכשיו' : 'פרסום מהיר'}
      size="lg"
      footer={
        result ? (
          <Button size="lg" className="w-full" onClick={onClose}>
            סגור
          </Button>
        ) : (
          <Button size="lg" variant="publish" className="w-full" busy={busy} disabled={!ctx} onClick={onConfirm}>
            תזמן פרסום
          </Button>
        )
      }
    >
      {/* What is going out, so nobody schedules the wrong post. */}
      <div className="flex min-w-0 items-center gap-3 rounded-xl border border-ink-700 bg-ink-900 p-2.5">
        <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-ink-800">
          {cover?.kind === 'image' && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={cover.url} alt="" loading="lazy" className="h-full w-full object-cover" />
          )}
          {cover?.kind === 'video' && (
            // eslint-disable-next-line jsx-a11y/media-has-caption
            <video src={`${cover.url}#t=0.1`} preload="metadata" muted playsInline className="h-full w-full object-cover" />
          )}
        </div>
        <div className="min-w-0 grow">
          <p dir="auto" className="truncate text-sm font-bold text-mist-100">
            {titleIsOwn ? <span data-no-translate>{postTitle}</span> : postTitle}
          </p>
          <p dir="auto" className="truncate text-[11px] text-mist-500">
            {post.base_text ? <span data-no-translate>{post.base_text}</span> : 'בלי טקסט — מדיה בלבד'}
          </p>
        </div>
        {item.pendingCount > 0 && (
          <Badge tone="info">{item.pendingCount === 1 ? 'אחד בתור' : `${item.pendingCount} בתור`}</Badge>
        )}
      </div>

      {loadError && (
        <div className="mt-3 space-y-2">
          <Notice tone="error">{loadError}</Notice>
          <Button variant="secondary" onClick={load}>
            נסו שוב
          </Button>
        </div>
      )}

      {!result && !loadError && !ctx && (
        <div className="mt-4">
          <SkeletonList rows={4} />
        </div>
      )}

      {/* ------------------------------------------------ the launch report */}
      {result && (
        <div className="mt-4 space-y-3">
          {result.queued > 0 ? (
            <Notice tone="success">
              {result.queued === 1
                ? `פרסום אחד נכנס לתור עבור ${result.targetCount === 1 ? 'יעד אחד' : `${result.targetCount} יעדים`}.`
                : `${counted(result.queued, 'פרסום אחד נכנס', 'פרסומים נכנסו', 'שני פרסומים נכנסו')} לתור עבור ${counted(result.targetCount, 'יעד אחד', 'יעדים', 'שני יעדים')}.`}
            </Notice>
          ) : !result.ran ? (
            /* The run did not happen, so the queue was never built — that is a
               different thing from "nothing to build", and saying the wrong one
               sends the owner looking for a problem that is not there. */
            <Notice tone="warn">
              התזמון נשמר, אבל התור עדיין לא נבנה כי הריצה לא יצאה לדרך. הוא ייבנה ברגע שהיא תשוחרר, או בסבב הבא של התוכנה שעל המחשב.
            </Notice>
          ) : result.pendingAtLaunch > 0 ? (
            <Notice tone="warn">
              לא נוצרו פרסומים חדשים, כי הפוסט הזה כבר ממתין בתור לאותן הקבוצות. המערכת לא מכניסה אותו פעמיים לאותה קבוצה — בדקו בתור לפני שתנסו שוב.
            </Notice>
          ) : (
            <Notice tone="warn">
              לא נוצרו פרסומים חדשים. בדקו בתור מה כבר ממתין לקבוצות האלה לפני שתנסו שוב.
            </Notice>
          )}

          {/* ink-900, not ink-800: a sheet's own panel IS ink-800, so an inset
              painted in it has nothing to sit against and the three boxes
              disappear. Inside a sheet the recess is one step darker, the same
              step the hero's countdown box uses inside a card. */}
          {/*
            ─── A FORECAST IS LABELLED AS ONE ──────────────────────────────
            
            "והכל נראה מבולבל." These three boxes were drawn whenever a result
            existed, with no reference to whether anything had been written —
            so the sheet said "התור עדיין לא נבנה" and then, two centimetres
            below, printed a start instant, a finish instant and 292 targets
            as settled facts. They are all three computed before the write:
            startAt and endAt come from the planner's own slot functions, and
            "יעדים" is the SELECTION, not the rows.
            
            So the heading says which it is, and the targets box says it is
            what was chosen. Nothing here is removed — the numbers are useful
            — they just stop presenting themselves as a record.
          */}
          <p className="text-[11px] font-bold text-mist-500">
            {result.queued > 0 ? 'מה נקבע לפרסום הזה' : 'צפי — התור עוד לא נבנה'}
          </p>
          <dl className="grid grid-cols-3 gap-2 text-center [&>*]:min-w-0">
            <div className="rounded-lg bg-ink-900 py-2">
              <dt className="text-[10px] font-bold text-mist-500">מתחיל</dt>
              <dd className="text-sm font-extrabold tabular-nums text-mist-100">{formatInstantHe(result.startAt)}</dd>
              <p className="text-[10px] font-bold tabular-nums text-brand-400">{formatDayMonthHe(result.startAt)}</p>
            </div>
            <div className="rounded-lg bg-ink-900 py-2">
              <dt className="text-[10px] font-bold text-mist-500">צפוי להסתיים</dt>
              <dd className="text-sm font-extrabold tabular-nums text-mist-100">{result.endAt ? formatInstantHe(result.endAt) : '—'}</dd>
              {result.endAt && <p className="text-[10px] font-bold tabular-nums text-brand-400">{formatDayMonthHe(result.endAt)}</p>}
            </div>
            <div className="rounded-lg bg-ink-900 py-2">
              {/* The ask, and it says so. It is draft.targetIds.length — the
                  groups chosen — and the planner will write fewer whenever one
                  of them is already waiting for this post. */}
              <dt className="text-[10px] font-bold text-mist-500">יעדים שנבחרו</dt>
              <dd className="text-sm font-extrabold tabular-nums text-mist-100">{result.targetCount}</dd>
            </div>
          </dl>

          {/*
            AND IF IT DOES NOT ALL GO OUT TODAY, SAY SO IN WORDS.
            
            The two dates are right there in the boxes, and the owner still
            read the panel as "it is going out now" — "זה מזיז את זה ליום
            אחר" is him discovering the second date afterwards. A sentence is
            harder to miss than a date, and it is computed from the same two
            instants above rather than from anything new.
          */}
          {spanDays > 1 && (
            <Notice tone="warn">
              {spanDays === 2
                ? 'הפרסום לא כולו יוצא היום — חלק ממנו ימשיך מחר, לפי המרווח שנקבע.'
                : `הפרסום יתפרש על ${spanDays} ימים, לפי המרווח שנקבע. לקיצור — הגדילו את מספר הפרסומים ליום או הקטינו את המרווח בכוונון התור.`}
            </Notice>
          )}

          {/* The run's real numbers, not a summary of intent. */}
          {result.ran ? (
            <Notice tone="info">
              דפים: {result.published} {agree(result.published, 'פורסם', 'פורסמו')}, {result.skipped} {agree(result.skipped, 'דולג', 'דולגו')},{' '}
              {result.deferred} {agree(result.deferred, 'נדחה', 'נדחו')}, {result.failed} {agree(result.failed, 'נכשל', 'נכשלו')}. קבוצות מתפרסמות דרך התוכנה שעל המחשב שלכם.
            </Notice>
          ) : result.resumable ? (
            <Notice tone="warn">
              הפרסום עצמו לא רץ — {result.reason ?? 'הפרסום מושהה.'} לחצו "המשך" בראש הדף כדי לשחרר את התור.
            </Notice>
          ) : (
            /*
              NOT A WARNING, AND NOT "PRESS המשך".
              
              `ran: false` has four causes and only one of them — publishing
              is paused — is fixed by that button. The sheet said it for all
              four, so a customer whose run was refused for an unrelated
              reason was sent looking for a control that is not on their
              screen; the one that is there says "עצור". And the refusal they
              actually hit does not stop group publishing at all: that route
              serves Facebook PAGES, and the groups are planned and published
              by the program on their own PC, which is untouched by it.
              
              Two red boxes over a round that is about to go out is most of
              "והכל נראה מבולבל", so this one is calm and says what happens
              next instead.
            */
            <Notice tone="info">
              הפרסום לדפים לא רץ הפעם{result.reason ? ` — ${result.reason}` : '.'} הקבוצות לא תלויות בזה: התוכנה שעל המחשב בונה את התור
              ומפרסמת אותו כרגיל, בדרך כלל תוך דקה.
            </Notice>
          )}

          {result.gap.surchargeChanged && (
            <Notice tone="info">
              המרווח הנוסף לקבוצות עודכן ל-{accountGapLabel(result.gap.groupMinGapSeconds)} והמרווח הכללי ל-{accountGapLabel(result.gap.minGapSeconds)}.
            </Notice>
          )}
          {/*
            SECONDS, THROUGH THE PRODUCT'S ONE SPELLING OF THIS VALUE.
            
            This added the two MINUTE mirrors, and applyGapFloor rounds each of
            them UP — so a thirty-second floor printed as "1 דק׳" while the
            engine ran at thirty seconds. On the owner's own screenshot that
            is why the three numbers on this sheet do not reconcile: 292
            groups at "a minute" is five hours, not the week the finish box
            showed. accountGapLabel reads the seconds, which is what rules.ts
            enforces.
          */}
          <p className="text-xs text-mist-500">
            ההגדרות דורשות כעת {accountGapLabel(result.gap.minGapSeconds + result.gap.groupMinGapSeconds)} בין שני פרסומים לקבוצות. זו הגדרה אחת לכל החשבון, לא
            לפרסום הזה בלבד.
          </p>

          {workerOnline === false && groupCount > 0 && (
            <Notice tone="warn">
              התוכנה שמפרסמת לקבוצות לא רצה כרגע. במחשב שבו מותקנת המערכת, לחצו פעמיים על <code dir="ltr" className="break-all">start-worker.cmd</code> והשאירו את החלון פתוח.
            </Notice>
          )}

          <div className="flex flex-wrap gap-2">
            <ButtonLink href="/social" size="lg">
              צפה בתור
            </ButtonLink>
            {onTune && result.queued > 0 && (
              <Button
                size="lg"
                variant="secondary"
                onClick={() => {
                  onClose();
                  onTune();
                }}
              >
                כוונון התור
              </Button>
            )}
          </div>
          <p className="text-xs text-mist-500">
            לשינוי המרווח או להוספת קבוצות אחרי שהתור נבנה — כוונון התור. אל תריצו פרסום מהיר שוב על אותו פוסט כדי לתקן מרווח.
          </p>
        </div>
      )}

      {/* ------------------------------------------------------- the form */}
      {!result && ctx && (
        <div className="mt-4 min-w-0 space-y-5">
          {error && <Notice tone="error">{error}</Notice>}

          {variantProblem && (
            <Notice tone="warn">
              {variantProblem} פרסום של גרסה שלא אושרה מדולג אוטומטית, ולכן הפרסום המהיר חסום עד שתאשרו אחת בעורך.
            </Notice>
          )}

          {workerOnline === false && (
            <Notice tone="warn">
              התוכנה שמפרסמת לקבוצות לא רצה כרגע. במחשב שבו מותקנת המערכת, לחצו פעמיים על <code dir="ltr" className="break-all">start-worker.cmd</code> והשאירו את החלון פתוח.
            </Notice>
          )}

          {ctx.browser.testMode && (
            <Notice tone="info">
              מצב בדיקה פעיל — אפשר לבחור קבוצה אחת בלבד, והפרסום יעצור לאישור לפני הלחיצה האחרונה. כדי לכבות: {TEST_MODE_PATH}.
            </Notice>
          )}

          <section className="min-w-0">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-extrabold text-mist-100">לאן מפרסמים</h3>
              <Badge tone="brand">{counted(selectedIds.length, 'נבחר יעד אחד', 'נבחרו', 'נבחרו שניים')}</Badge>
            </div>
            <TargetPicker
              targets={ctx.targets}
              selected={selectedIds}
              onChange={setSelectedIds}
              maxSelectable={ctx.browser.testMode ? 1 : undefined}
            />
            {/*
              Two different sentences about the same groups, because the rule
              they describe is now the owner's switch (limits.blockRepeatToSameTarget).
              With it ON these rows will be skipped and saying so is the whole
              point of the warning. With it OFF they will publish, and the old
              wording promised a skip that is not going to happen — so what is
              left is the fact itself, stated once, with no verdict attached.
            */}
            {overlap.length > 0 && (
              <div className="mt-2">
                <Notice tone={ctx.limits.blockRepeatToSameTarget === false ? 'info' : 'warn'}>
                  {overlap.length} {agree(overlap.length, 'מהיעדים שבחרתם כבר קיבל', 'מהיעדים שבחרתם כבר קיבלו')} את הפוסט הזה.{' '}
                  {ctx.limits.blockRepeatToSameTarget === false
                    ? 'כיביתם בהגדרות את מניעת הפרסום החוזר, ולכן הפוסט יצא אליהם שוב. שקלו לשנות את הנוסח — תוכן זהה שחוזר לאותה קבוצה הוא מה שפייסבוק מזהה כספאם.'
                    : 'המערכת לא שולחת את אותו פוסט פעמיים לאותה קבוצה, ולכן הפרסומים האלה ידולגו. בחרו קבוצות אחרות, שכפלו את הפוסט לנוסח חדש, או כבו את הכלל בהגדרות.'}
                </Notice>
              </div>
            )}
          </section>

          <section className="min-w-0 space-y-3">
            <h3 className="text-sm font-extrabold text-mist-100">מתי</h3>
            <div role="group" aria-label="מתי לפרסם" className="flex min-w-0 gap-1.5 rounded-xl bg-ink-900 p-1">
              {(
                [
                  { value: 'now', label: 'פרסם עכשיו' },
                  { value: 'schedule', label: 'תזמן' },
                ] as const
              ).map((m) => (
                <button
                  key={m.value}
                  type="button"
                  aria-pressed={mode === m.value}
                  onClick={() => {
                    setMode(m.value);
                    setAnchor(new Date());
                  }}
                  className={`min-h-11 grow rounded-lg px-3.5 text-sm font-bold transition-colors ${
                    mode === m.value ? 'bg-brand-500 text-on-brand' : 'text-mist-300'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            {mode === 'schedule' && (
              <div className="grid min-w-0 grid-cols-2 gap-3 [&>*]:min-w-0">
                <label className="text-sm">
                  <span className="mb-1 block font-bold text-mist-300">מתאריך</span>
                  <input type="date" aria-label="תאריך התחלה" className={inputClass} value={date} onChange={(e) => setDate(e.target.value)} />
                </label>
                <label className="text-sm">
                  <span className="mb-1 block font-bold text-mist-300">בשעה</span>
                  <input type="time" aria-label="שעת התחלה" className={inputClass} value={time} onChange={(e) => setTime(e.target.value)} />
                </label>
              </div>
            )}

            {/*
              ─── THE GAP PICKER THAT WAS HERE ───────────────────────────────

              A <select> over GAP_CHOICES plus six "מרווח מהיר" chips, which
              wrote the ACCOUNT's gap on confirm. "יש להסיר לחלוטין מהממשק את
              השדה הישן: הפרש בין פרסומים. אין להשאיר אותו במקום אחר ואין
              ליצור הגדרה כפולה." — 07.11.2026. מצב פרסום חכם owns that number
              now, on the campaign card.

              `gap` ITSELF STAYS AND IS STILL SENT, seeded at line 115 from
              `snapshot.effectiveGapSeconds` — the account's own current gap.
              So this sheet goes on planning at exactly the cadence the engine
              is enforcing, and the applyGapFloor() its confirm makes writes
              the same number back: a no-op rather than a behaviour change.
              Removing the SEND as well would have been a second change to the
              launch path on the day the control was deleted, and §9 of the
              brief asks for the necessary change only.
            */}

            <p className="text-xs text-mist-500">
              הפרסומים ייצאו במרווח שההגדרות דורשות כרגע — {accountGapLabel(ctx.effectiveGapSeconds)} בין שני פרסומים לקבוצות. המרווח נקבע לפי
              מהירות הפרסום שבחרתם בהגדרות (״מהירות פרסום״), והוא חל על כל החשבון — לא על הפרסום הזה בלבד.
            </p>
            <p className="text-xs text-mist-500">
              המרווח הוא הגדרה שלכם בלבד. אין מרווח שמבטיח שלא תיחסם ואין לפייסבוק מספר רשמי שאפשר להסתמך עליו — המערכת פשוט תעשה מה שביקשתם.
            </p>
          </section>

          <section className="min-w-0">
            <p className="mb-1.5 text-xs font-extrabold uppercase tracking-wide text-mist-500">מה יקרה בפועל</p>
            {!selectedIds.length && <p className="text-xs text-mist-500">בחרו יעדים כדי לראות את לוח הזמנים.</p>}
            {previewPlan && plan && (
              <div className="min-w-0 space-y-2">
                <SchedulePlanPreview plan={previewPlan} names={plan.rows.map((r) => r.name)} />

                {plan.rows.length > 6 && (
                  <button
                    type="button"
                    className="min-h-11 px-1 text-xs font-bold text-brand-400"
                    onClick={() => setShowAllRows((v) => !v)}
                  >
                    {showAllRows ? 'הסתר את הרשימה המלאה' : `הצג את כל ${plan.rows.length} הפרסומים`}
                  </button>
                )}
                {showAllRows && (
                  <ul className="max-h-64 min-w-0 space-y-1 overflow-y-auto rounded-xl border border-ink-700 p-2">
                    {plan.rows.map((r, i) => (
                      <li key={`${r.targetId}-${i}`} className="flex items-center gap-2 text-xs">
                        <span className="w-12 shrink-0 font-extrabold tabular-nums text-brand-400">{formatInstantHe(r.at)}</span>
                        <span dir="auto" data-no-translate className="min-w-0 truncate text-mist-300">{r.name}</span>
                        <span className="ms-auto shrink-0 text-[11px] font-bold tabular-nums text-mist-500">{formatDayMonthHe(r.at)}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {plan.firstSlotDeferred && (
                  <p className="text-xs text-mist-500">
                    הפרסום הראשון לא יוצא מיד: המרווח שבחרתם חל גם עליו, ולכן הוא נקבע ל-{formatInstantHe(plan.startAt)}.
                  </p>
                )}
                {plan.days > 1 && (
                  <p className="text-xs text-mist-500">
                    מה שלא נכנס היום ממשיך מחר באותה שעה. ההפצה נמשכת על פני {plan.days} ימים ומסתיימת ב-<Stamp iso={plan.endAt ?? plan.startAt} />.
                  </p>
                )}

                {plan.overCampaignCapToday > 0 && (
                  <Notice tone="warn">
                    לסבב של הפוסט הזה הגדרתם תקרה של {counted(plan.maxPerCampaignPerDay, 'פרסום אחד', 'פרסומים', 'שני פרסומים')} ביום, ולפי התוכנית{' '}
                    {plan.overCampaignCapToday} {agree(plan.overCampaignCapToday, 'מהפרסומים של היום חורג', 'מהפרסומים של היום חורגים')} ממנה. גם הם יידחו למחר.
                  </Notice>
                )}

                {plan.overCapTotal > 0 && (
                  <Notice tone="warn">
                    {plan.overCapTotal} מתוך {plan.rows.length} הפרסומים חורגים מהתקרה היומית שהגדרתם ({plan.maxPerDay} ביום; היום כבר יצאו {plan.publishedToday}). מה שמעבר לתקרה יידחה ליום הראשון שיש בו מקום. אפשר להעלות את התקרה בהגדרות, לבחור פחות יעדים, או להתחיל מחר.
                  </Notice>
                )}

                <p className="text-[11px] text-mist-500">
                  אלה המועדים המתוכננים נכון לעכשיו, מחושבים באותה פונקציה שהמתזמן עצמו מריץ. אם תאשרו בעוד כמה דקות הכל יזוז קדימה באותה מידה — זו התוכנית, לא הבטחה לדקה מדויקת.
                </p>
              </div>
            )}
          </section>
        </div>
      )}
      {confirm.dialog}
    </Sheet>
  );
}
