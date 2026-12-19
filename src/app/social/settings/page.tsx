'use client';

import { useEffect, useRef, useState } from 'react';
import { t } from '@/lib/social/i18n';
import { Stamp } from '@/components/social/DateTime';
import { ScreenProbe } from '@/components/social/ScreenProbe';
import { SocialShell } from '@/components/social/SocialShell';
import { LangSwitch } from '@/components/social/LangSwitch';
import { ModeSwitch } from '@/components/social/ModeSwitch';
import { Button, Card, Field, Loading, Notice, SegmentedControl, SkeletonList, Toggle, inputClass, useToast } from '@/components/social/ui';
import { CATALOG_LANGUAGE_LABEL } from '@/lib/social/language';
import { COVERAGE_PER_DAY_MAX, COVERAGE_PER_DAY_MIN, coverageGapLabel, coverageProgress } from '@/lib/social/coverage';
import { applyPace, catalogCoverage, clearMetaHold, countPublishedSince, getBrowserSettings, getControl, getCoverage, getLimits, loadAdminPresence, readPublishCycle, saveCoverage, saveSetting, setPublishCycleEnabled, type CatalogCoverage, type CoverageSettings } from '@/lib/social/client';
import { DEFAULT_BROWSER, DEFAULT_LIMITS, type AdminPresence, type BrowserSettings, type ControlSettings, type LimitsSettings, type PaceId } from '@/lib/social/types';
import { accountGapLabel, accountGapSeconds } from '@/lib/social/rules';
import { SmartPaceCard } from '@/components/social/SmartPaceCard';
import { CycleCard } from '@/components/social/CycleCard';
import { loadOrStall, startOfZonedDay } from '@/lib/social/time';
import type { PublishCycle } from '@/lib/social/publish-cycle';
import { friendlyMessage } from '@/lib/social/errors';

type Tab = 'limits' | 'admin';

/* How often the admin panel re-asks while it is open. "כל רגע נתון" is what
   was asked for, and a presence screen that does not refresh is a photograph:
   it would show a machine as connected for as long as the tab stayed open. Ten
   seconds is well inside WORKER_OFFLINE_AFTER_SECONDS (90), so a machine that
   stops answering goes grey here within one cutoff rather than two. */
const PRESENCE_POLL_MS = 10_000;

/**
 * Settings, in three sections rather than one long scroll. The wording here
 * matters: every number on this screen is the owner's own choice, and the
 * screen says so — Meta publishes no per-account posting quota that a tool
 * can promise to stay under.
 */
export default function SettingsPage() {
  const [tab, setTab] = useState<Tab>('limits');
  const [limits, setLimits] = useState<LimitsSettings>(DEFAULT_LIMITS);
  const [control, setControl] = useState<ControlSettings>({ paused: false, rateLimitedUntil: null });
  const [browser, setBrowser] = useState<BrowserSettings>(DEFAULT_BROWSER);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toast = useToast();

  /*
   * NO workerVersion STATE ANY MORE, and that is the switch's last loose end.
   *
   * It existed for one sentence: the repeat-to-same-group switch is enforced
   * on the owner's OWN machine, so an older copy of the worker ignores the key
   * and goes on skipping, and the screen had to say the switch had not taken
   * effect yet rather than look as though it had. With the switch deleted
   * there is nothing on this screen whose effect waits on the PC — and the
   * warning itself did not go missing: BrowserStatusCard says
   * "התוכנה במחשב מריצה גרסה ישנה" with both version numbers, from the
   * header panel, on every screen in the product.
   *
   * So the listWorkers() read went with it. A settings load no longer asks
   * the database a question whose only answer fed a paragraph that is gone.
   */

  /*
   * ─── THE OWNER'S PANEL, AND WHY IT IS NULL FOR EVERYONE ELSE ─────────────
   *
   * "ותוסיף רק אצלי, לא אצל הלקוחות."
   *
   * The server answers every signed-in person, and answers a customer
   * `admin: false` with empty lists — so this state is never the thing keeping
   * the panel hidden. It cannot be: anything the browser decides, a customer's
   * browser can be told to decide differently. The gate is the allowlist in
   * the server's environment (server/auth.ts), and what arrives here is
   * already the whole of what this person is allowed to see.
   *
   * Null means "not asked yet, or the ask failed" — drawn as nothing, exactly
   * like `admin: false`, because a panel about who is connected may not guess.
   */
  const [presence, setPresence] = useState<AdminPresence | null>(null);
  /*
   * המאגר הארצי, במספרים — "לוח בקרה (למנהל בלבד)".
   *
   * Read only when the admin tab is actually open, and only for an admin:
   * it is about a dozen head counts, which is nothing for a database and
   * still not worth asking on a screen nobody opened.
   */
  const [coverage, setCoverage] = useState<CatalogCoverage | null>(null);
  /*
   * כיסוי ארצי — the one switch in this product that makes the machine search
   * Facebook on its own. Read on this tab like everything else here; written
   * on the tap, because a switch that needs a שמור press afterwards is a
   * switch people believe they pressed.
   */
  const [plan, setPlan] = useState<CoverageSettings | null>(null);
  const [planBusy, setPlanBusy] = useState(false);

  /*
   * ─── 11.12.2026 · "את המנגנון הפסקה אחרי 110 פרסומים להעביר למסך הגדרות" ─
   *
   * The card used to sit on the dashboard, between the stage rail and the
   * queue. It is a SETTING — a switch and a ceiling that change how the
   * account behaves for the rest of the day — and settings belong on the
   * screen where the owner's other ceilings live, two cards above the daily
   * maximum it works with. The dashboard keeps what it is for: what is
   * happening right now.
   *
   * TWO NUMBERS, NOT ONE. `cycle` is the mechanism's own row; `today` is what
   * the account really published since local midnight. The card needs both,
   * because with the switch OFF the mechanism counts nothing and its own
   * figure freezes at whatever it held when it was thrown — the "stuck on 76
   * for two days" fault. Handing it the day's count is what keeps the meter
   * honest while the mechanism rests, and it is read here rather than
   * inherited, because this screen has no dashboard behind it.
   */
  const [cycle, setCycle] = useState<PublishCycle | null>(null);
  const [cycleToday, setCycleToday] = useState<number | null>(null);
  const [cycleLoaded, setCycleLoaded] = useState(false);
  const [cycleBusy, setCycleBusy] = useState(false);

  useEffect(() => {
    loadOrStall(() => Promise.all([
      getLimits(),
      getControl(),
      getBrowserSettings(),
      /* Swallowed on purpose: a customer, or a deployment with no allowlist
         configured, must not see "טעינה נכשלה" over a panel they were never
         going to be shown. A real failure for the OWNER shows as the panel
         staying away, which is the same thing the gate does — so the tab
         simply does not appear and nothing on this screen is wrong. */
      loadAdminPresence().catch(() => null),
    ]))
      .then(([l, c, br, pres]) => {
        setPresence(pres);
        setLimits(l);
        setControl(c);
        setBrowser(br);
        setLoaded(true);
      })
      .catch((err) => setError(friendlyMessage(err, 'טעינה נכשלה.')));
  }, []);

  /*
   * ─── "כל רגע נתון" ───────────────────────────────────────────────────────
   *
   * Only while the panel is on screen, and only for somebody the server has
   * already called an admin. A presence screen that polled from the settings
   * page in general would cost every customer a request every ten seconds for
   * an answer they are not allowed to have.
   *
   * A failed refresh keeps the last good answer rather than blanking the list
   * — one dropped poll on a phone's flaky connection is not evidence that
   * everybody disconnected. The timestamps on the rows are what age, and they
   * are drawn from the server's own clock.
   */
  const isAdmin = presence?.admin === true;
  useEffect(() => {
    if (!isAdmin || tab !== 'admin') return;
    const id = setInterval(() => {
      void loadAdminPresence()
        .then((p) => setPresence(p))
        .catch(() => undefined);
    }, PRESENCE_POLL_MS);
    return () => clearInterval(id);
  }, [isAdmin, tab]);

  /*
   * ONCE, NOT ON THE TEN-SECOND POLL. "Who is connected" changes while you
   * watch it; a catalog of groups changes once a week. Putting it on the
   * presence poll would be a dozen counts every ten seconds for a number
   * that cannot have moved.
   */
  useEffect(() => {
    if (tab !== 'limits' || plan) return;
    void getCoverage().then(setPlan).catch(() => undefined);
  }, [tab, plan]);

  /* ON THIS TAB, ONCE — the same rule the coverage read above follows, and
     for the same reason: neither number moves while somebody reads a form.
     readPublishCycle() is a READ, not a tick: it never counts and never
     starts a rest. */
  useEffect(() => {
    if (tab !== 'limits' || cycleLoaded) return;
    void loadOrStall(() => Promise.all([readPublishCycle(), countPublishedSince(startOfZonedDay(new Date()).toISOString())]))
      .then(([c, n]) => {
        setCycle(c);
        setCycleToday(n);
        setCycleLoaded(true);
      })
      .catch(() => setCycleLoaded(true));
  }, [tab, cycleLoaded]);

  useEffect(() => {
    if (!isAdmin || tab !== 'admin' || coverage) return;
    void catalogCoverage()
      .then(setCoverage)
      .catch(() => undefined);
  }, [isAdmin, tab, coverage]);

  /**
   * Save what this form edits, onto the rows as they are NOW.
   *
   * saveSetting() upserts the WHOLE jsonb value, so writing back a copy read
   * at mount reverts anything written into that row since — and these rows do
   * get written elsewhere. graph.ts sets `control.rateLimitedUntil` when Meta
   * asks us to slow down, worker.ts clears it, the header's pause button
   * writes `control.paused` from any screen, and the dashboard's queue tuner
   * writes `limits.minGapMinutes` and `browser.groupMinGapMinutes` through
   * applyGapSettings(). A form left open for ten minutes and then saved
   * un-paused the account, erased a live cooldown and undid a gap the owner
   * had just tuned, with no way for them to know it had.
   *
   * SO IT NO LONGER SPREADS A FORM OBJECT. It re-reads the row and writes
   * back the FOUR FIELDS THIS SCREEN STILL HAS A BOX FOR, by name.
   *
   * That is not tidiness, it is the bug above. `...limits` was safe only while
   * every key in it had an input, because then the stale copy WAS the owner's
   * decision. Once the six controls were deleted (07.11.2026) two of these
   * three rows had no live field left at all, and spreading a mount-time
   * snapshot over a fresh re-read is exactly the ten-minutes-open defect this
   * docblock was written to prevent — re-created, silently, by removing the
   * inputs. It was caught by review before anyone met it.
   *
   * `browser` and `business` are therefore NOT WRITTEN FROM HERE AT ALL. No
   * box on this screen edits either one. `browser` is still READ, for the
   * sub-minute notice below; nothing reads `business`.
   *
   * `control` is not here either: its one remaining write (the Meta hold)
   * happens on the tap, since a stop that waits for a second tap on שמור is
   * not a stop.
   */
  /*
   * A REF, BECAUSE `busy` IS A RENDER TOO LATE.
   *
   * Measured in a real browser against this screen: three taps on "שמור"
   * dispatched inside one task produced THREE writes to social_settings. The
   * `busy` flag above is React state, so it is not set until the render after
   * the first click — the second and third handlers run before it exists.
   *
   * It matters more than a wasted request. save() is a read-modify-write: it
   * re-reads the limits row, puts this screen's four numbers onto it and
   * writes it back. Two of those interleaving can land a write built on a row
   * that a sibling save has already replaced. And there are two "שמור"
   * buttons on this screen, both calling this, so it does not even take a
   * double-tap.
   *
   * The same guard, for the same reason, as `writing` in
   * src/app/social/page.tsx — that comment explains it at length. A ref flips
   * synchronously, inside the handler, which is the only thing that can stop
   * the second tap. One tap behaves exactly as it always did.
   */
  const saving = useRef(false);

  async function save() {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try {
      const curLimits = await getLimits();
      /*
       * ─── THE GAP IS NO LONGER WRITTEN FROM HERE, BECAUSE THERE IS NO BOX ─
       *
       * "יש להסיר לחלוטין מהממשק את השדה הישן: הפרש בין פרסומים. אין להשאיר
       *  אותו במקום אחר ואין ליצור הגדרה כפולה." — 07.11.2026.
       *
       * `minGapMinutes` and `minGapSeconds` are set by the speed cards at the
       * top of this screen, through applyGapFloor() — the writer every screen
       * that ever changed this number already used. They were set on a campaign
       * card until 18.11.2026, which is the only thing that changed about this
       * paragraph: the rule did not. A BOX here would be the second definition
       * the specification forbids — and, worse, a stale one: this screen's copy
       * is read at mount, so saving it ten minutes later would revert a speed
       * picked in between, including one picked at the top of this very screen.
       * That is the exact defect the docblock above this function describes,
       * and the deleted box is how it used to arrive.
       *
       * The two keys come through from `curLimits` untouched, like every other
       * key this screen has nothing to say about.
       */
      await saveSetting('limits', {
        ...curLimits,
        maxPerDay: limits.maxPerDay,
        maxPerTargetPerDay: limits.maxPerTargetPerDay,
        dedupeDays: limits.dedupeDays,
      });
      toast('ההגדרות נשמרו.');
    } catch (err) {
      toast(friendlyMessage(err, 'השמירה נכשלה.'), 'error');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  /**
   * ─── PICK A PUBLISHING SPEED — הגדרות ← מהירות פרסום ──────────────────────
   *
   *   "יש להעביר את בחירת מהירות הפרסום מלוח הבקרה אל מסך ההגדרות...
   *    שינוי המהירות נשמר במסד הנתונים ומשפיע על תזמון עתידי בלי לשכפל משימות
   *    או לשבש פרסומים שכבר נמצאים בביצוע." — 18.11.2026
   *
   * IT WRITES ON THE TAP, NOT ON שמור, and that is not a convenience. save()
   * above may write exactly three named fields of the `limits` row and may not
   * touch `browser` at all — the long docblock on it explains why spreading a
   * mount-time snapshot has twice reverted settings somebody had just changed.
   * A speed, though, IS both rows: applyPace() splits the mode's gap into
   * limits.minGapSeconds and browser.groupMinGapSeconds through applyGapFloor.
   * So joining save() would either break that rule or need a second writer for
   * the account gap, and this product has had three of those and it went badly.
   * clearRateLimit() below writes on the tap for the same reason.
   *
   * THE SAME applyPace THE CAMPAIGN CARDS CALLED — not a copy of it. It
   * re-reads every row it touches, so a settings page left open for ten
   * minutes cannot revert anything, and it fans the chosen gap out to every
   * round's own `schedule_gap_seconds` column so a round opened later does not
   * out-vote the mode (plan.ts takes max(account, round)).
   *
   * WHAT IT DOES NOT DO, said out loud because the owner will meet it: it
   * re-stamps nothing. The two card handlers this replaced also called
   * changeSchedule() on the round whose card was pressed, which re-laid that
   * round's queue; a settings screen has no pressed round, and the
   * account-wide re-space is the one thing applyPace itself refuses to do
   * (it re-anchors from now() and would drag another round's overdue rows onto
   * today). So rows already in the queue keep the instant written on them and
   * the engine's own gate — the pair this writes — governs everything from
   * here on. The card says that in one line.
   *
   * A REF, BECAUSE `pacing` IS A RENDER TOO LATE — the same guard, for the
   * same measured reason, as `saving` above.
   */
  const pacing = useRef(false);
  const [paceBusy, setPaceBusy] = useState(false);

  async function pickPace(id: PaceId) {
    if (pacing.current) return;
    pacing.current = true;
    setPaceBusy(true);
    try {
      const { pace, gap, campaigns: synced } = await applyPace(id);
      /*
       * RE-READ BOTH ROWS. The notice under the cards prints
       * accountGapSeconds(limits, browser) — the number applyPace has just
       * changed in two rows — so without this the screen would state the old
       * gap under a freshly lit card. One read each, on a tap, not on a poll.
       */
      const [freshLimits, freshBrowser] = await loadOrStall(() => Promise.all([getLimits(), getBrowserSettings()]));
      setLimits(freshLimits);
      setBrowser(freshBrowser);
      /* THE SUM is what the engine compares against — minGap plus the group
         surcharge — so that is the number the toast names, not the one the
         mode nominally asked for. They differ whenever the surcharge had to
         absorb part of it. And the number of rounds that were synced is said
         aloud: a write that reaches rounds nobody pressed is not silent. */
      toast(
        /* t(pace.label): the sentence itself is translated from the
           dictionary, so the mode's own word has to be too — otherwise the
           toast reads "Скорость "רגיל" включена", which is the
           half-translated line russian-rendered.test.ts refuses. */
        `מהירות "${t(pace.label)}" הופעלה — פרסום כל ${accountGapLabel(gap.minGapSeconds + gap.groupMinGapSeconds)}. חל על כל החשבון.` +
          (synced > 1 ? ` (${synced} סבבים סונכרנו למהירות הזו)` : ''),
        'info',
      );
    } catch (err) {
      toast(friendlyMessage(err, 'החלפת מהירות הפרסום נכשלה.'), 'error');
    } finally {
      pacing.current = false;
      setPaceBusy(false);
    }
  }

  /**
   * THE ONE WRITE TO `control` LEFT ON THIS SCREEN, and it is not a setting.
   *
   * The emergency stop that used to live beside it is gone with the other five
   * controls — it wrote the same control.paused as the dashboard's own
   * "השהה פרסום / הפעל פרסום" button. The dashboard is now the only
   * SCREEN that can pause, through four calls in that one file: page.tsx:1792
   * and :1793 are the button itself, :741 is the stop that "בטל הכל" does on
   * the way to discarding, and :1973 is the resume on the stopped-run card.
   *
   * This one stays because nothing else can do it: it clears a hold FACEBOOK
   * put on the account, which the system can enter on its own and which the
   * dashboard reports without offering a way out. It re-reads the row and
   * merges rather than writing a whole object, so a `paused` the header set a
   * second ago is not overwritten by a stale copy of it.
   */
  async function clearRateLimit() {
    const previous = control.rateLimitedUntil;
    setControl((c) => ({ ...c, rateLimitedUntil: null }));
    try {
      /* THROUGH THE SHARED WRITER (08.11.2026). The dashboard grew the same
         button on its orange card — "תן לי אופציה לעצור את ההשהיה בתוכנה איפה
         שהחלון הכתום" — and two screens typing out the same read-merge-write
         is how they come to mean two different things. clearMetaHold() in
         client.ts re-reads the row and merges, exactly as this did. */
      await clearMetaHold();
      toast('ההמתנה בוטלה. הפרסום יימשך בתור הרגיל.');
    } catch (err) {
      setControl((c) => ({ ...c, rateLimitedUntil: previous }));
      toast(friendlyMessage(err, 'לא הצלחנו לבטל את ההמתנה.'), 'error');
    }
  }

  /** The header button just wrote `paused`; re-read so this screen agrees. */
  function refreshControl() {
    getControl()
      .then(setControl)
      .catch(() => undefined);
  }

  const num = (key: keyof LimitsSettings) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setLimits({ ...limits, [key]: Math.max(0, Number(e.target.value) || 0) });

  return (
    // `paused` / `onControlChanged`: this screen already holds the pause state,
    // so the header's button renders THIS value instead of polling
    // social_settings on a clock of its own — which is what let the header and
    // the switch a few hundred pixels below it show opposite states at once.
    <SocialShell
      title={t('הגדרות')}
      lede="קצב, מגבלות ופרטי העסק"
      paused={loaded ? control.paused : null}
      onControlChanged={refreshControl}
      /*
       * NOT PRESSABLE BEFORE THE FORM HAS LOADED — and this was the worst bug
       * in the screen.
       *
       * The body below is gated on `loaded`; this button was not. So on a slow
       * connection, or on a failed first read (which leaves `loaded` false and
       * renders nothing but a red banner and this button), one tap ran save()
       * — which merges the form state over the stored rows. That form state is
       * still DEFAULT_LIMITS at that point, so the tap wrote the factory
       * defaults over the owner's own numbers and the toast said
       * "ההגדרות נשמרו". It was worse when this was written: the save also
       * carried `business` and `browser`, so one tap also wiped the phone and
       * the WhatsApp link out of every future post and put testMode back to
       * true. Those two rows are no longer written from this screen at all,
       * which narrows the blast radius — it does not remove it, and this gate
       * is still the thing that stops it.
       *
       * Hidden rather than disabled, because while the body is not on screen
       * there is nothing to save; it comes back with the form.
       */
      headerAction={
        loaded ? (
          <Button busy={busy} onClick={save}>
            {t('שמור')}
          </Button>
        ) : undefined
      }
    >
      {error && (
        <div className="mb-4">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      {!loaded && !error && <Loading />}
      {loaded && (
        <div className="space-y-4 pb-4">
          {/*
            ONE PAGE FOR A CUSTOMER, TWO FOR AN ADMIN.
            *
            * "תמחק את שתי העמודים האלה זה מבלבל את הלקוחות" — the two tabs a
            * customer had no use for are gone: "פרסום בקבוצות", whose page was
            * mostly a notice about Meta's terms and about CAPTCHA, and
            * "פרטי העסק".
            *
            * The connection was NOT deleted with its tab. It is the same
            * BrowserStatusCard, and it already drops from the computer icon in
            * the header on every screen — so "המשך סבב", "התחבר לפייסבוק" and
            * "בדוק שוב" are one tap from anywhere, which is nearer than they
            * were. The two cards on that tab that did real work — the safety
            * switches and the group pacing — were moved up into
            * "קצב ומגבלות" when that tab went, and then DELETED from there
            * on 07.11.2026 at the owner's explicit request. The values they
            * edited are still read by the engine; the long note further down
            * this file is the record. Nothing on this screen edits them now.
            *
            * A segmented control with one option is a decoration, so a
            * customer never sees one.
          */}
          {isAdmin && (
            <SegmentedControl
              label={t('חלקי ההגדרות')}
              value={tab}
              onChange={setTab}
              options={[
                { value: 'limits', label: 'קצב ומגבלות' },
                { value: 'admin' as const, label: 'ניהול' },
              ]}
            />
          )}

          {/*
            ─── שפה ───
            "תוסיף אופציה גם לרוסית באפליקציה גם בחיבור וגם בתוכנה עצמה."

            Above the tabs, so it is reachable whichever tab is open and
            whatever the customer can read. The sign-in screen carries the
            same control; this is the one for somebody already inside.
          */}
          <Card title={t('שפה')} subtitle={t('בוחרים פעם אחת, והבחירה נשמרת במכשיר הזה')}>
            <LangSwitch />
          </Card>

          {/*
            ─── מצב תצוגה ───
            "בהגדרות תשאיר כפתור / מצב כהה ומצב בהיר. הבהיר זה מה שהיה לפני."

            Beside the language card and built from the same control, because
            it is the same kind of choice: made once, kept on this device, and
            reachable whichever tab is open. The app is dark out of the box;
            this is where somebody puts it back the way it was.
          */}
          <Card title={t('מצב תצוגה')} subtitle={t('כהה או בהיר — הבחירה נשמרת במכשיר הזה')}>
            <ModeSwitch />
          </Card>

          {tab === 'limits' && (
            <>
              {/*
                ─── כיסוי ארצי ─────────────────────────────────────────────

                  "מאגר... שמכסה את כל הערים בישראל" · "אז תעשה את הקוד."

                THE ONLY SWITCH IN THIS PRODUCT THAT MAKES THE MACHINE SEARCH
                FACEBOOK BY ITSELF — so it is off out of the box, it says in
                plain words what it will do, and it says what it will NOT do.
                Everything else in the catalog is database work; this one acts
                on his account, and the card is written for somebody deciding
                whether to let it.

                The pace is his: six searches a day by default — one every
                four hours — and seventy-two at the ceiling, which is one
                every twenty minutes. NOT "hours between them": that was this
                comment's own wording when the ceiling was twenty-four, and
                the sentence under the input repeated it after the ceiling
                tripled. The card now computes the interval from the number
                he actually chose rather than describing it in words that go
                stale. There is no setting above the ceiling, because the
                account doing the searching is the one his business publishes
                from.
              */}
              <Card
                title={t('כיסוי ארצי')}
                subtitle={t('התוכנה מחפשת בפייסבוק קבוצות לפי עיר ונושא, ומכניסה אותן למאגר הארצי.')}
              >
                {!plan ? (
                  <SkeletonList rows={2} />
                ) : (
                  <>
                    <Toggle
                      label={t('חיפוש אוטומטי של קבוצות חדשות')}
                      checked={plan.on}
                      disabled={planBusy}
                      onChange={async (on: boolean) => {
                        setPlanBusy(true);
                        try {
                          setPlan(await saveCoverage({ on }));
                          toast(on ? 'כיסוי ארצי הופעל. החיפוש הראשון ייצא בחלון הפנוי הקרוב.' : 'כיסוי ארצי כובה.');
                        } catch (err) {
                          toast(friendlyMessage(err, 'השמירה נכשלה.'), 'error');
                        } finally {
                          setPlanBusy(false);
                        }
                      }}
                    />
                    {/* THE INTERVAL IS CALCULATED, NOT DESCRIBED. The words
                        "עם שעות ביניהם" stayed put while the ceiling went
                        24 → 72, where the real gap is twenty minutes, so the
                        screen was understating what it does by a factor of
                        three at the very value its own `max` offers. The
                        range is spelled out too, because 100 typed into this
                        box silently became 72. */}
                    <Field
                      label={t('כמה חיפושים ביום')}
                      hint={`${t('חיפוש אחד בכל פעם, ורק כשאין פרסום שממתין')} — ${coverageGapLabel(plan.perDay)}. ${t('הטווח המותר')}: ${COVERAGE_PER_DAY_MIN}–${COVERAGE_PER_DAY_MAX}.`}
                    >
                      <input
                        type="number"
                        inputMode="numeric"
                        min={COVERAGE_PER_DAY_MIN}
                        max={COVERAGE_PER_DAY_MAX}
                        value={plan.perDay}
                        disabled={planBusy}
                        onChange={(e) => setPlan({ ...plan, perDay: Number(e.target.value) })}
                        onBlur={async (e) => {
                          setPlanBusy(true);
                          try {
                            setPlan(await saveCoverage({ perDay: Number(e.target.value) }));
                          } catch (err) {
                            toast(friendlyMessage(err, 'השמירה נכשלה.'), 'error');
                          } finally {
                            setPlanBusy(false);
                          }
                        }}
                        className={inputClass}
                      />
                    </Field>
                    {/* WHERE THE PLAN HAS GOT TO, in the two numbers that mean
                        something: cities finished, and steps out of the whole
                        plan. Both counted from the cursor the worker writes. */}
                    {(() => {
                      const p = coverageProgress(plan.done);
                      return (
                        <>
                          {/*
                            THE FIRST ROUND IS THE ONE HE ASKED FOR — the bare
                            name of every city in the country — so it is the
                            number on top. Counting only cities whose eleven
                            phrases have ALL run would read zero for the whole
                            week in which the country is being read once.
                          */}
                          <p className="mt-2.5 text-[11px] leading-4 text-mist-500">
                            {t('נסרקו')}{' '}
                            <span className="tabular-nums text-mist-300" dir="ltr">{p.citiesTouched.toLocaleString('he-IL')}</span>{' '}
                            {t('ערים מתוך')}{' '}
                            <span className="tabular-nums text-mist-300" dir="ltr">{p.cities.toLocaleString('he-IL')}</span>
                            {p.citiesRussian > 0 && (
                              <>
                                {' · '}
                                <span className="tabular-nums text-mist-300" dir="ltr">{p.citiesRussian.toLocaleString('he-IL')}</span>{' '}
                                {t('מהן גם ברוסית')}
                              </>
                            )}
                            {p.citiesDone > 0 && (
                              <>
                                {' · '}
                                <span className="tabular-nums text-mist-300" dir="ltr">{p.citiesDone.toLocaleString('he-IL')}</span>{' '}
                                {t('מהן לעומק')}
                              </>
                            )}
                            {' · '}
                            <span className="tabular-nums text-mist-300" dir="ltr">{p.done.toLocaleString('he-IL')}</span>{' '}
                            {t('חיפושים מתוך')}{' '}
                            <span className="tabular-nums text-mist-300" dir="ltr">{p.total.toLocaleString('he-IL')}</span>
                          </p>
                          {/*
                            WHAT IT IS DOING RIGHT NOW, in his words: the
                            country first, the depth after.

                            AND ONLY WHEN IT IS DOING ANYTHING. Both branches
                            open with "כרגע" — a claim about this moment — and
                            the line was gated on nothing but the cursor's
                            position. So a tenant who had never touched the
                            switch was told, directly under an OFF toggle,
                            that the machine was searching Facebook city by
                            city right now; and a finished plan was told the
                            narrow searches were going out when nothing was.
                            This is the one card whose job is to let somebody
                            decide whether to allow this, so a sentence
                            asserting unrequested activity on his account is
                            the specific thing it must not say.
                          */}
                          <p className="mt-1 text-[11px] leading-4 text-mist-500">
                            {!plan.on
                              ? t('החיפוש האוטומטי כבוי. כשתדליקו אותו, הוא יתחיל משם העיר לבדו — עיר אחר עיר, לכל הארץ.')
                              : p.done >= p.total
                                ? t('כל התוכנית הושלמה — כל הערים וכל הנושאים נסרקו. לא יוצאים חיפושים חדשים.')
                                : p.citiesTouched < p.cities
                                  ? t('כרגע: שם העיר לבדו, עיר אחר עיר, לכל הארץ. זה החיפוש הרחב ביותר לכל עיר.')
                                  /* ROUND 1b HAS ITS OWN SENTENCE, because it is
                                     a different language and he asked for it by
                                     name. Saying "the ten narrow searches" while
                                     the machine is working through Хайфа and
                                     Ашдод would be the same class of wrong
                                     answer the branches above exist to stop. */
                                  : p.citiesRussian < p.russianCities
                                    ? t('כל הערים נסרקו בעברית. כרגע: שם העיר ברוסית, לערים שיש להן שם רוסי.')
                                    : t('כל הערים נסרקו פעם אחת. כרגע: עשרת החיפושים הצרים לכל עיר, לפי הסדר.')}
                          </p>
                        </>
                      );
                    })()}
                    <div className="mt-2.5">
                      <Notice tone="info">
                        התוכנה מחפשת, קוראת את התוצאות ורושמת אותן. היא לא מצטרפת לשום קבוצה, לא שולחת בקשות הצטרפות, לא כותבת ולא לוחצת
                        על כלום — בדיוק כמו חיפוש שאתם מקלידים במסך גילוי קבוצות. החיפושים יוצאים אחד בכל פעם, רק בזמן שאין פרסום שממתין,
                        ומתחילים מהערים שאתם כבר מפרסמים בהן. אחרי שכל הארץ נסרקה בעברית, אותן ערים נסרקות גם ברוסית — בשם העיר בקירילית,
                        לערים שיש להן שם כזה. אם השהיתם את התורים, פייסבוק הגבילה את הקצב, או משהו ממתין לטיפול — החיפוש
                        האוטומטי ממתין גם הוא, גם אם הוא כבר נכנס לתור.
                      </Notice>
                    </div>
                  </>
                )}
              </Card>

              {/*
                ─── מהירות פרסום ───────────────────────────────────────────

                  "יש להעביר את בחירת מהירות הפרסום מלוח הבקרה אל מסך
                   ההגדרות... ארבע כרטיסיות עגולות לחלוטין."

                FIRST ON THE TAB, above the daily ceiling, because it is the
                setting that decides how the day is spent — the ceiling only
                says when to stop. It is also the one control on this screen
                that writes on the tap rather than on שמור; see pickPace.
              */}
              <Card
                title={t('מהירות פרסום')}
                subtitle={t('מרווח בין פרסום לפרסום. חל על כל החשבון ועל כל הסבבים.')}
              >
                <SmartPaceCard
                  pace={limits.pace ?? null}
                  onChange={(id) => void pickPace(id)}
                  disabled={paceBusy}
                  /* What the engine enforces right now, for the line this card
                     reads aloud while no mode is picked. Same expression as the
                     notice below, from the same two rows. */
                  currentGapSeconds={accountGapSeconds(limits, browser, true)}
                />
                {/*
                  WHAT CHANGES AND WHAT DOES NOT, in one line, drawn rather
                  than implied. "משפיע על תזמון עתידי בלי... לשבש פרסומים שכבר
                  נמצאים בביצוע" is the behaviour; the owner finding out by
                  watching a queue that did not contract is not.
                */}
                <Notice tone="info">
                  {t('המרווח שהמערכת שומרת כרגע בין שני פרסומים לקבוצה הוא')}{' '}
                  <strong>{accountGapLabel(accountGapSeconds(limits, browser, true))}</strong>.{' '}
                  {t('מהירות חדשה נשמרת מיד וחלה על כל מה שייכתב מכאן והלאה. פרסומים שכבר בתור שומרים על השעה שנכתבה להם — לכיווץ תור קיים יש ״הגדרות תור מתקדמות״ בכרטיס הסבב.')}
                </Notice>
              </Card>

              {/*
                ─── הפסקה אוטומטית ─────────────────────────────────────────
                "את המנגנון הפסקה אחרי 110 פרסומים להעביר למסך הגדרות."

                BETWEEN THE SPEED AND THE CEILING, which is the order the
                three settings are actually used in: how fast, when to rest,
                where to stop. It draws its OWN shell (.anxc-card) rather than
                sitting inside a <Card>, so it is a card among the cards here
                instead of a card inside one — and it is the same component
                the dashboard drew, not a copy of it, so the meter, the
                hourglass and the whole "off means nothing is counted"
                behaviour move with it rather than being re-written.

                NOTHING AT ALL on a database where the mechanism has never
                been installed: readPublishCycle() answers null there, exactly
                as it did on the dashboard.
              */}
              {!cycleLoaded ? (
                <SkeletonList rows={2} />
              ) : (
                cycle && (
                  <CycleCard
                    cycle={cycle}
                    publishedToday={cycleToday}
                    busy={cycleBusy}
                    onToggle={(on) => {
                      setCycleBusy(true);
                      void setPublishCycleEnabled(on)
                        /* RE-READ RATHER THAN ASSUME. Turning it on resets the
                           count and stamps a new round; turning it off releases
                           a rest that may be running. Both are decided by the
                           database, so what the card draws next comes from
                           there and not from the switch's own optimism. */
                        .then(() => loadOrStall(() => Promise.all([readPublishCycle(), countPublishedSince(startOfZonedDay(new Date()).toISOString())])))
                        .then(([c, n]) => {
                          setCycle(c);
                          setCycleToday(n);
                          toast(on ? 'ההפסקה האוטומטית הופעלה. הספירה מתחילה מעכשיו.' : 'ההפסקה האוטומטית כובתה. אם רצה הפסקה, היא שוחררה.');
                        })
                        .catch((err) => toast(friendlyMessage(err, 'השמירה נכשלה.'), 'error'))
                        .finally(() => setCycleBusy(false));
                    }}
                  />
                )
              )}

              <Card title={t('היעד היומי שלכם')} subtitle={t('מספרים שאתם קובעים — לא מכסות רשמיות של פייסבוק')}>
                <Notice tone="info">
                  {t('לפייסבוק אין מספר פרסומים רשמי ומפורסם לחשבון פרטי, ואף כלי לא יכול להבטיח שמספר מסוים לא יוביל להגבלה. המספרים כאן הם התקרה שאתם מגדירים למערכת, והיא תכבד אותה.')}
                </Notice>
                <div className="mt-3 grid gap-4 sm:grid-cols-2 [&>*]:min-w-0">
                  <Field label={t('מקסימום פרסומים ביום (כל היעדים)')} hint={t('פרסום מעבר לתקרה מדולג עם סיבה ברורה בהיסטוריה')}>
                    <input type="number" min={0} inputMode="numeric" className={inputClass} value={limits.maxPerDay} onChange={num('maxPerDay')} />
                  </Field>
                  <Field label={t('מקסימום ביום לכל יעד')}>
                    <input type="number" min={0} inputMode="numeric" className={inputClass} value={limits.maxPerTargetPerDay} onChange={num('maxPerTargetPerDay')} />
                  </Field>
                  <Field label={t('מניעת כפילות (ימים)')} hint={t('אותו טקסט ומדיה לאותו יעד לא יפורסמו שוב בטווח הזה')}>
                    <input type="number" min={0} inputMode="numeric" className={inputClass} value={limits.dedupeDays} onChange={num('dedupeDays')} />
                  </Field>
                </div>

                {/*
                  ─── WHAT THE ENGINE ENFORCES, AS A FACT AND NOT AS A FIELD ─

                  The box that used to sit above this is gone: "יש להסיר
                  לחלוטין מהממשק את השדה הישן: הפרש בין פרסומים... אין ליצור
                  הגדרה כפולה." The gap belongs to the speed cards at the top of
                  this screen now, and these three boxes must not be a second
                  place to set it.

                  IT IS STILL SAID, READ-ONLY, because a number the engine
                  enforces and no screen states is how this product has
                  repeatedly gone wrong — and it is said up there, beside the
                  control that sets it, rather than twice on one screen.
                */}
                {/*
                  ─── WHAT WAS HERE: "the gap is set on the campaign card" ───

                  A read-only sentence naming the old mode card on the campaign
                  card as the place the gap is changed. True until 18.11.2026 and
                  false the moment the picker moved to the card at the top of
                  THIS screen — so it is not re-worded here, it is gone: the gap
                  is now stated beside the control that sets it, which is one
                  sentence instead of two and cannot drift from it.

                  The three boxes above still do not write it, and שמור still
                  does not touch it: see save().
                */}

                {/*
                  ───── WHAT WAS HERE, AND WHY IT IS NOT ─────────────────────

                  "תמחק גם את האופציות האלה, סתם מיותר ומבלבל לקוחות" — 07.11.2026, asked
                  of six controls and confirmed for all six after the trade was
                  put to him in writing.

                  THE CONTROLS ARE GONE. THE BEHAVIOUR IS NOT. Every value they
                  edited is a stored field that the engine goes on reading:

                    limits.blockRepeatToSameTarget   false on his account
                    limits.repeatFloorHours          6, which he set himself
                    browser.concurrentJobs           1
                    browser.maxPerCampaignPerDay     1000
                    browser.groupMinGapMinutes       0
                    control.paused                   false

                  HOW THAT IS GUARANTEED CHANGED WITHIN THE HOUR, and the
                  reason is worth recording. The first version of this deletion
                  left the save writing `browser` and `limits` WHOLE, and said
                  so here — which preserved the stored numbers only while the
                  object it spread was the owner's own typed decision. With no
                  inputs left, that object is a mount-time snapshot, and
                  spreading it over the fresh re-read reverted anything written
                  into those rows while the screen sat open: a campaign panel
                  set to "30 שניות" became 20 minutes again on the next שמור.
                  Review caught it before anyone met it. The save now writes
                  the four fields that still have boxes, by name, and does not
                  write the `browser` row at all — so the guarantee is
                  structural rather than a promise in a comment. Nothing about
                  publishing changed on the day this was removed.

                  THREE OF THEM GOVERNED NOTHING AT HIS NUMBERS and were the
                  clutter he meant: one browser window is what the hint itself
                  recommended, a 1,000-a-day ceiling over a 231-a-day round
                  never binds, and an extra gap of zero adds zero.

                  AT HIS NUMBERS — and that qualifier is the whole of it, so
                  it is written down rather than left as an impression. Read
                  live off the eight `browser` rows: his own is 1 / 1000 / 0,
                  one other account is 3 / 1000 / 1, and the remaining SIX are
                  1 / 8 / 20 — which is DEFAULT_BROWSER exactly, so nobody
                  chose them, a save merged them. For those six the ceiling is
                  real: rules.ts defers everything past the eighth publication
                  of a campaign in a day with "הסבב מילא את המכסה היומית
                  שלו (8)" (rules.ts:561-567).

                  AND THE 20 MINUTES ARE ACCOUNT-WIDE, which an earlier draft
                  of this note got wrong by calling them a gap "between two
                  publications to one group". They are not per group:
                  accountGapSeconds() adds the surcharge to the account's own
                  minimum gap (rules.ts:130-143), and the gate that consumes
                  it reads THE SINGLE MOST RECENT PUBLISHED ROW with no target
                  filter at all (rules.ts:691-717), passing withGroupExtra
                  only to decide whether this target is a group. So for those
                  six accounts the real floor is 45 + 20 = 65 minutes between
                  ANY two group publications — about 22 a day, not 8 ×
                  campaigns. That is a much tighter cap than the ceiling
                  above, and it is the number a stalled round should be
                  diagnosed against.

                  THEY KEEP THOSE NUMBERS — that is what the whole-row save
                  guarantees and what the test pins. What they no longer have
                  is a screen to CHANGE them, which for a customer who one day
                  wants more than eight a day means asking rather than
                  tapping. That is the cost of the deletion, it is his to
                  accept, and it is stated here so the next person does not
                  have to rediscover it from a customer's stalled round.

                  THE OTHER THREE ARE REAL, and they are not all the same
                  kind of real:

                    • עצירת חירום was a DUPLICATE. The dashboard's own
                      "השהה פרסום / הפעל פרסום" button writes the same
                      control.paused (page.tsx:1792-1798), on the screen he
                      opens first. The capability did not move, the second
                      copy did.

                      AN EARLIER DRAFT OF THIS LINE CALLED those few lines
                      "the ONLY writer of control.paused left in the product".
                      That is false and is corrected here: setPaused() is also
                      called at page.tsx:741 (the "בטל הכל" path, which stops
                      as well as discards) and at page.tsx:1973 (resume on the
                      stopped-run card). What IS true, and is the part worth
                      knowing, is that all four calls live in that one file:
                      the dashboard is the only screen in the product that can
                      pause. PublishingToggle.tsx calls setPaused too and is
                      mounted nowhere, so it cannot.
                    • the two duplicate guards are now editable NOWHERE. An
                      earlier draft of this comment claimed they moved to the
                      campaign's own panel; that was false and is corrected
                      here. The panel toggles whether a campaign repeats
                      (CampaignSchedulePanel:838, `{ ...repeat, enabled }`)
                      and PRINTS the window through repeatWindowSentence — it
                      has never had an input for either of these two values.

                  WHICH IS SAFE FOR EVERY ACCOUNT THAT EXISTS, and the
                  database is how that is known rather than assumed. All eight
                  saved `limits` rows — every tenant on the project, his own
                  included — already read blockRepeatToSameTarget: false, and
                  seven of the eight repeatFloorHours: 0 (his own says 6). So
                  for every customer alive today the switch was already off
                  and the floor already open: removing the control removed a
                  control, not a protection.

                  THE ONE THING IT LEAVES OPEN, recorded here rather than
                  quietly fixed: DEFAULT_LIMITS still ships
                  blockRepeatToSameTarget: true (types.ts), so an account with
                  NO saved row — a brand-new customer — gets the rule ON with
                  no switch to turn it off. That is the state that produced
                  "לא הסרת את המגבלה של ה-20 שעות! תמחק את זה כבר." Flipping that
                  default to false would change what PUBLISHES, which this
                  change deliberately does not, so it is his call and not
                  this commit's.

                  WHAT IS DELIBERATELY KEPT is the Meta hold below. It is not
                  one of the six, and it is the only manual way out: the
                  dashboard reports the hold but offers no clear. Removing it
                  would have left a state the system can enter on its own with
                  no way back.

                  AND IT NOW CHECKS THAT THE HOLD IS STILL RUNNING, which this
                  note claimed before the code did. It rendered on bare
                  truthiness, and `rateLimitedUntil` OUTLIVES the hold: the
                  server clears it lazily, and the clear sits AFTER the paused
                  check (server/worker.ts — `if (control.paused) return` comes
                  first), so an owner who pauses before an expiry keeps the
                  stale instant in the row for as long as they stay paused.
                  This screen then printed "הפרסום מושהה עד 14:00" at six in
                  the evening — a hold Facebook was not applying — while the
                  dashboard, four lines of the same product, said nothing,
                  because page.tsx:1751 has compared against the clock all
                  along. Two screens, one row, opposite answers. Same guard
                  here now.
                */}
                {control.rateLimitedUntil && new Date(control.rateLimitedUntil) > new Date() && (
                  <p className="mt-4 text-xs text-warning-400">
                    Meta ביקשה להאט — הפרסום מושהה עד <Stamp iso={control.rateLimitedUntil} />.{' '}
                    <button type="button" className="min-h-11 px-1 font-bold underline" onClick={clearRateLimit}>
                      {t('נקה')}
                    </button>
                  </p>
                )}
              </Card>

            </>
          )}

          {tab === 'admin' && isAdmin && presence && (
            <>
              {/*
                ─── המאגר הארצי, במספרים ──────────────────────────────────
                "לוח בקרה (למנהל בלבד): מספר קבוצות במאגר, התפלגות לפי
                 עיר/קטגוריה, קבוצות שנמצאו לאחרונה, קבוצות שהפכו ללא
                 זמינות, תאריך סנכרון אחרון."

                THE COVERAGE, NOT ONLY THE TOTAL. A total says the table is
                filling. What says whether the catalog WORKS is how many of
                its groups are filed: a group with no city cannot be found by
                the city filter and a group with no language cannot be chosen
                for a Russian campaign. So each number is drawn beside the
                total it is a part of, and nothing is a percentage of
                something the panel does not also show.
              */}
              <Card
                title={t('המאגר הארצי')}
                subtitle={
                  coverage
                    ? `עודכן לאחרונה: ${coverage.updatedAt ? new Date(coverage.updatedAt).toLocaleDateString('he-IL') : 'מעולם'}`
                    : t('נטען…')
                }
              >
                {!coverage ? (
                  <SkeletonList rows={2} />
                ) : coverage.total === 0 ? (
                  <Notice tone="info">
                    {t('המאגר ריק. הוא מתמלא מהקבוצות שהמחשבים מגלים, בסנכרון שרץ אחת לשבוע — ואם הטבלה עוד לא קיימת במסד, צריך להריץ את social-latest.sql פעם אחת.')}
                  </Notice>
                ) : (
                  <>
                    <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4 [&>*]:min-w-0">
                      {[
                        ['קבוצות במאגר', coverage.total],
                        ['נוספו בשבוע האחרון', coverage.addedThisWeek],
                        ['לא זמינות', coverage.unavailable],
                        ['עם עיר', coverage.withCity],
                      ].map(([label, value]) => (
                        <div key={String(label)} className="rounded-xl border border-ink-700 px-3 py-2">
                          <p className="text-[11px] font-bold leading-4 text-mist-500">{t(String(label))}</p>
                          <p className="text-lg font-black tabular-nums text-mist-100" dir="ltr">
                            {Number(value).toLocaleString('he-IL')}
                          </p>
                        </div>
                      ))}
                    </div>
                    <dl className="mt-2.5 grid grid-cols-[auto_1fr] [&>*]:min-w-0 gap-x-2 gap-y-0.5 text-[11px] leading-4">
                      <dt className="text-mist-500">{t('לפי שפה')}</dt>
                      <dd dir="auto" className="min-w-0 text-mist-300">
                        {coverage.byLanguage.length
                          ? coverage.byLanguage
                              .map((l) => `${CATALOG_LANGUAGE_LABEL[l.language] ?? l.language}: ${l.groups.toLocaleString('he-IL')}`)
                              .join(' · ')
                          : '— עוד אין שפה על אף קבוצה'}
                      </dd>
                      <dt className="text-mist-500">{t('ערים גדולות')}</dt>
                      <dd dir="auto" className="min-w-0 text-mist-300">
                        {coverage.topCities.length
                          ? coverage.topCities.map((c) => `${c.city}: ${c.groups.toLocaleString('he-IL')}`).join(' · ')
                          : '— עוד אין עיר על אף קבוצה'}
                      </dd>
                      <dt className="text-mist-500">{t('מסווגות לקטגוריה')}</dt>
                      <dd className="min-w-0 text-mist-300 tabular-nums" dir="ltr">
                        {coverage.withCategory.toLocaleString('he-IL')}
                      </dd>
                      <dt className="text-mist-500">{t('עם שפה')}</dt>
                      <dd className="min-w-0 text-mist-300 tabular-nums" dir="ltr">
                        {coverage.withLanguage.toLocaleString('he-IL')}
                      </dd>
                    </dl>
                    {/*
                      SAID OUT LOUD, because a panel of counts invites the
                      wrong conclusion: the catalog grows from what the
                      customers' own machines discover, so a quiet week is a
                      week nobody searched — not a fault.
                    */}
                    <p className="mt-2.5 text-[11px] leading-4 text-mist-500">
                      {t('המאגר משותף לכל המשתמשים וגדל ממה שהמחשבים מגלים בחיפושים. הסנכרון רץ אחת לשבוע בכל מחשב, בלי לפתוח שום חלון דפדפן. מי חבר בקבוצה ומי מפרסם אליה אינו נשמר כאן בכלל.')}
                    </p>
                  </>
                )}
              </Card>

              <Card
                title={t('מי מחובר עכשיו')}
                subtitle={`${presence.workers.filter((w) => w.online).length} מחוברים מתוך ${presence.workers.length} מחשבים · מתרענן לבד כל 10 שניות`}
              >
                {presence.workers.length === 0 ? (
                  <Notice tone="info">{t('אף מחשב לא נרשם עדיין. מחשב נכנס לרשימה הזו ברגע שהתוכנה עליו נפתחת פעם אחת.')}</Notice>
                ) : (
                  <div className="mt-1 space-y-2">
                    {presence.workers.map((w) => (
                      <div key={w.id} className="rounded-xl border border-ink-700 px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          {/* The dot is the SAME rule the dashboard chip uses —
                              computed on the server so there is one definition
                              of "מחובר" in the product, not two. */}
                          <span
                            aria-hidden
                            className={`h-2.5 w-2.5 shrink-0 rounded-full ${w.online ? 'bg-success-400' : 'bg-ink-600'}`}
                          />
                          <span dir="auto" data-no-translate className="min-w-0 grow truncate font-bold text-mist-100">{w.name || w.host || '—'}</span>
                          <span className={`shrink-0 text-[11px] font-extrabold ${w.online ? 'text-success-400' : 'text-mist-500'}`}>
                            {w.online ? (w.busy ? 'מפרסם עכשיו' : 'מחובר') : 'מנותק'}
                          </span>
                        </div>
                        <dl className="mt-1.5 grid grid-cols-[auto_1fr] [&>*]:min-w-0 gap-x-2 gap-y-0.5 text-[11px] leading-4">
                          <dt className="text-mist-500">{t('עסק')}</dt>
                          <dd dir="auto" className="min-w-0 truncate text-mist-300">{w.tenantName || '— לא משויך לעסק'}</dd>
                          <dt className="text-mist-500">{t('משתמש פייסבוק')}</dt>
                          <dd className="min-w-0 truncate text-mist-300">
                            {w.fbUserName || (w.fbUserId ? <span dir="ltr">{w.fbUserId}</span> : '— לא ידוע')}
                          </dd>
                          <dt className="text-mist-500">{t('מחשב')}</dt>
                          <dd className="min-w-0 truncate text-mist-300" dir="ltr">{w.host || '—'}</dd>
                          <dt className="text-mist-500">{t('גרסה')}</dt>
                          <dd className="min-w-0 truncate text-mist-300" dir="ltr">{w.version || '—'}</dd>
                          <dt className="text-mist-500">{t('אות חיים אחרון')}</dt>
                          <dd className="min-w-0 text-mist-300">{w.last_seen_at ? <Stamp iso={w.last_seen_at} /> : '— מעולם'}</dd>
                        </dl>
                        {/* What the machine itself said is wrong, in its own
                            words, rather than a status word standing in for it. */}
                        {w.attention_message && (
                          <p className="mt-1.5 text-[11px] font-bold leading-4 text-warning-400">{w.attention_message}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {presence.truncated.workers && (
                  <div className="mt-2.5">
                    <Notice tone="warn">{t('הרשימה נקטעה — יש יותר מחשבים ממה שמוצג כאן.')}</Notice>
                  </div>
                )}
              </Card>

              <Card title={t('משתמשים')} subtitle={t('מי יכול להיכנס לדשבורד, ומתי נכנס לאחרונה')}>
                {presence.users.length === 0 ? (
                  <Notice tone="info">{t('אין עדיין משתמשים רשומים.')}</Notice>
                ) : (
                  <div className="mt-1 space-y-2">
                    {presence.users.map((u) => (
                      <div key={u.id} className="rounded-xl border border-ink-700 px-3 py-2.5">
                        <p className="truncate font-bold text-mist-100" dir="ltr">{u.email || u.id}</p>
                        <dl className="mt-1 grid grid-cols-[auto_1fr] [&>*]:min-w-0 gap-x-2 gap-y-0.5 text-[11px] leading-4">
                          <dt className="text-mist-500">{t('עסקים')}</dt>
                          <dd dir="auto" className="min-w-0 truncate text-mist-300">{u.tenants.length ? u.tenants.join(' · ') : '— לא משויך'}</dd>
                          <dt className="text-mist-500">{t('כניסה אחרונה')}</dt>
                          <dd className="min-w-0 text-mist-300">{u.lastSignInAt ? <Stamp iso={u.lastSignInAt} /> : '— מעולם לא נכנס'}</dd>
                        </dl>
                      </div>
                    ))}
                  </div>
                )}
                {presence.truncated.users && (
                  <div className="mt-2.5">
                    <Notice tone="warn">{t('הרשימה נקטעה — יש יותר משתמשים ממה שמוצג כאן.')}</Notice>
                  </div>
                )}
                {/*
                  SAID OUT LOUD, because the two lists answer two different
                  questions and the difference matters when something is wrong.
                */}
                <p className="mt-2.5 text-[11px] leading-4 text-mist-500">
                  {t('״כניסה אחרונה״ היא כניסה לדשבורד באתר — לא הפעלה של התוכנה במחשב. מחשב יכול לפרסם שבועות בלי שאף אחד ייכנס לדשבורד, ולהפך.')}
                </p>
              </Card>

              {/*
                WHAT THE DEVICE GIVES THE APP. Admin only, like the two cards
                above it: it answers a question no amount of reading this
                repository can answer — whether a strip of empty screen is
                inside our layout viewport (ours to use) or outside it (the
                browser's, and unreachable from CSS). See ScreenProbe.
              */}
              <ScreenProbe />
            </>
          )}

          <Button size="lg" className="w-full" busy={busy} onClick={save}>
            {t('שמור הגדרות')}
          </Button>

          {/* Which build the phone is actually running. If this does not change
              after a deploy, the browser is serving a cached copy. */}
          <p className="text-center text-[11px] text-mist-500">
            גרסת המערכת: <span dir="ltr" className="font-mono">{process.env.NEXT_PUBLIC_BUILD_STAMP || '—'}</span>
          </p>
        </div>
      )}
    </SocialShell>
  );
}

