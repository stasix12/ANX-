/**
 * EDITING THE TEXT HAS TO REACH THE PUBLICATIONS ALREADY WAITING.
 *
 * This is the version of "שינויים בהגדרות לא מתעדכנים מיידית" that actually
 * publishes the wrong thing. The planner FREEZES the rendered text onto each
 * queue row when it creates it, and the worker publishes that snapshot —
 * `item.rendered_text || renderPostText(...)`. So editing a post changed what
 * FUTURE rows would say and nothing about the ones already queued, while the
 * editor answered "הפוסט נשמר." The owner fixes a phone number, a price or a
 * typo, is told it is saved, and the old text goes out for days.
 *
 * Freezing is not the bug and must stay: a row has to publish without
 * re-deriving anything, and a row that rendered at publish time would change
 * under a round that is already going out. What was missing is that an edit
 * never reached the frozen copies.
 *
 * FOUR RULES, and three of them are about not making it worse:
 *
 *   1. text and dedupe_hash move together or neither moves. rules.ts catches
 *      the same content going out twice by that hash; a row whose text was
 *      updated and whose hash was not is invisible to the duplicate rule.
 *   2. only rows that have NOT started. Not 'publishing' or
 *      'awaiting_confirmation', where the Post button may already have been
 *      pressed; not 'manual_pending', where a person may have the old text in
 *      front of them; not 'needs_attention', which can be a row already live.
 *   3. the status is re-asserted in the UPDATE, so a row the worker claims
 *      between the read and the write is not rewritten under it.
 *   4. a failure is reported, not thrown — the POST is already saved, and
 *      "השמירה נכשלה" would be false in the other direction.
 */
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { renderPostText, dedupeKey } from '@/lib/social/compose';
import { TERMINAL_STATUSES, IN_FLIGHT_STATUSES } from '@/lib/social/status';

let checks = 0;
const is = (cond: boolean, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};
const eq = <T>(got: T, want: T, what: string) => {
  checks += 1;
  assert.deepEqual(got, want, `${what} — got ${JSON.stringify(got)}`);
};

const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const client = src('../../src/lib/social/client.ts');
const fn = client.slice(client.indexOf('export async function refreshQueuedText'), client.indexOf("Copies a post with its variants"));

/* ───── 1. the arithmetic the refresh depends on, run for real ──────────── */
{
  const post = { base_text: 'התקשרו 03-1111111', phone: '03-1111111', whatsapp_url: '' };
  const edited = { base_text: 'התקשרו 03-2222222', phone: '03-2222222', whatsapp_url: '' };

  const before = renderPostText(post, null);
  const after = renderPostText(edited, null);
  is(before !== after, 'renderPostText must actually differ when the text is edited — the refresh skips rows whose text is unchanged, so if this were equal nothing would ever be rewritten');

  /* And the hash moves with it, which is the whole of rule 1. */
  const h1 = dedupeKey('group-7', before, ['a.jpg']);
  const h2 = dedupeKey('group-7', after, ['a.jpg']);
  is(h1 !== h2, 'the dedupe key must change with the text, which is why both columns have to be written together');
  eq(dedupeKey('group-7', after, ['a.jpg']), dedupeKey('group-7', after, ['a.jpg']), 'and it must be deterministic, or every save would look like a change');

  /* A variant that has since been deleted falls back to the base text — the
     same thing the planner writes for a row with no variant. */
  eq(renderPostText(edited, { text: '' }), renderPostText(edited, null), 'a deleted variant must fall back to the base text, which is what the planner itself writes for a row with no variant');
}

/* ───────── 2. only rows that have not started are touched ──────────────── */
{
  is(fn.length > 800, 'refreshQueuedText is found');
  is(/export const TEXT_EDITABLE_STATUSES: QueueStatus\[\] = \['scheduled', 'paused'\];/.test(client), "the set of rewritable statuses changed — it must be exactly the two that mean nothing has started");

  for (const started of [...IN_FLIGHT_STATUSES, 'manual_pending', 'needs_attention', 'awaiting_confirmation']) {
    is(
      !new RegExp(`TEXT_EDITABLE_STATUSES[^\\n]*'${started}'`).test(client),
      `'${started}' must never be rewritten: the Post button may already have been pressed, or a person is holding the old text`,
    );
  }
  for (const finished of TERMINAL_STATUSES) {
    is(!new RegExp(`'scheduled', 'paused'[^\\n]*'${finished}'`).test(client), `'${finished}' is history and must not be rewritten`);
  }

  is(/\.in\('status', TEXT_EDITABLE_STATUSES\)[\s\S]{0,200}\.order\('scheduled_at'\)/.test(fn), 'the read must narrow to those statuses');
  /* Twice: once in the read, and again in the UPDATE. */
  eq((fn.match(/\.in\('status', TEXT_EDITABLE_STATUSES\)/g) ?? []).length, 2, 'the status must be re-asserted in the UPDATE as well as the read — a row the worker claims in between must not be rewritten under it');
}

/* ───────── 3. both columns move, or neither does ───────────────────────── */
{
  is(
    /\.update\(\{ rendered_text: text, dedupe_hash: hash \}\)/.test(fn),
    'the text and the hash must be written in ONE update — a row whose text moved and whose hash did not is invisible to the duplicate-content rule',
  );
  is(
    /const hash = await sha256Hex\(dedupeKey\(row\.target_id, text, mediaUrls\)\);/.test(fn),
    'the hash must be computed from the NEW text and this row’s own group, exactly as the planner computes it',
  );
  /* The hash is computed BEFORE the update, so a refusal leaves the row alone
     rather than half-updated. sha256Hex throws outside a secure context by
     design, rather than writing an empty hash that disables the rule. */
  is(fn.indexOf('const hash = await sha256Hex') < fn.indexOf('.update({ rendered_text'), 'the hash must be computed before the write, so a hash that cannot be computed leaves the row untouched instead of half-updated');
  is(/text !== w\.row\.rendered_text/.test(fn), 'a row that already says the right thing must not be written at all');
}

/* ───────── 4. the editor stops saying the queue is up to date ──────────── */
{
  const editor = src('../../src/components/social/PostEditor.tsx');

  /*
   * ─── 12.12.2026 · כל כפתור של פרסום ירוק ────────────────────
   *
   *   "איפה שקוביה של פוסט וכל כפתור של פרסום שיהיה בצבע ירוק."
   *
   * "כל כפתור של פרסום" is a list, and a list is the kind of thing that
   * grows a fifth member six weeks from now with nobody noticing the colour.
   * These are the four, by name. A publish button in the blue `primary` is
   * the defect; a save or an open in green would be just as wrong, which is
   * why this names the four files rather than banning a colour.
   */
  {
    const greens: [string, string][] = [
      ['the dashboard\'s post tile', 'src/app/social/page.tsx'],
      ['the editor\'s launch', 'src/components/social/PostEditor.tsx'],
      ['the pre-launch confirmation', 'src/components/social/PreLaunchReview.tsx'],
      ['the quick sheet\'s publish', 'src/components/social/QuickPublishSheet.tsx'],
    ];
    for (const [what, file] of greens) {
      /* Either spelling: a plain variant="publish", or the dashboard's
         ternary, which keeps the paused tile grey. */
      /*
       * ─── 12.12.2026 · הירוק המרומז של הקובייה בעמוד הראשי ───────────
       *
       * הרפרנס המחייב של הבעלים החליף את המילוי הירוק המלא בקובייה בפנים
       * ירוק כהה עם מסגרת. זה עדיין הירוק שלו: `publishTile` נבנה משלושה
       * טוקנים שכולם נגזרים מ-success, ולמטה נאכף שהם אכן כאלה. מה שהכלל
       * הזה אוסר מעולם לא היה "מילוי" — זה "כחול על כפתור שמפרסם".
       */
      is(
        /variant=(\{[^}]*)?['"]publish(Tile)?['"]/.test(readFileSync(file, 'utf8')),
        `${what} must carry the publish variant — it is the one colour that means "this one publishes"`,
      );
    }
    const ui = readFileSync('src/components/social/ui.tsx', 'utf8');
    is(/publish:\s*\n?\s*'grad-publish bg-success-400 text-on-state/.test(ui), 'the publish variant is the app\'s own green with the on-state label');
    const css = readFileSync('src/app/globals.css', 'utf8');
    const at = css.indexOf('.social-theme .grad-publish {');
    is(at > -1, 'and the gradient behind it exists');
    is(
      /var\(--color-success-500\)[^;]*var\(--color-success-400\)/.test(css.slice(at, css.indexOf('}', at))),
      'drawn from the success tokens, so the light mode resolves its own greens without a second rule',
    );
    /* The harness that dashboard-size measures says it draws the dashboard's
       own actions; if it drifts from the page it is measuring a screen that
       does not exist. */
    is(
      /variant: 'publish(Tile)?'/.test(readFileSync('worker/test/render-dash.tsx', 'utf8')),
      'render-dash draws the post tile as the page does',
    );
    /* ואם הקובייה לובשת את הווריאנט המרומז — שלושת הטוקנים שלו חייבים לבוא
       מ-success בשני המצבים, אחרת "ירוק" הפך להסכמה בעל פה. */
    if (/publishTile/.test(readFileSync('src/app/social/page.tsx', 'utf8'))) {
      is(/publishTile:\s*\n?\s*'border border-\[var\(--quick-edge\)\] bg-\[var\(--quick-face\)\]/.test(ui),
         'the tile variant paints itself from the quick-* tokens');
      for (const mode of [css.slice(css.indexOf('.social-theme {')), css.slice(css.indexOf("html[data-social-mode='light'] .social-theme {"))]) {
        const face = /--quick-face:\s*([^;]+);/.exec(mode);
        const edge = /--quick-edge:\s*([^;]+);/.exec(mode);
        const icon = /--quick-icon:\s*([^;]+);/.exec(mode);
        is(face !== null && /--color-success-/.test(face[1]), 'the tile face is a success colour in this mode');
        is(edge !== null && /--color-success-/.test(edge[1]), 'and so is its edge');
        is(icon !== null && /--color-success-/.test(icon[1]), 'and so is its icon');
      }
    }
  }

  /*
   * ─── 12.12.2026 · גלילה תחת scroll-behavior: smooth ────────────────
   *
   *   "שלא יפתח לי את העמוד מהאמצע אלה מהראש כמו בכל העמודים."
   *
   * globals.css sets `html { scroll-behavior: smooth }`, which turns every
   * programmatic scroll in the product into an animation. The legacy
   * two-argument window.scrollTo(x, y) has no way to opt out of it: measured
   * in a real browser from y=2000, one frame later the page was still at 1998
   * and only arrived hundreds of milliseconds on — long enough for a thumb on
   * the screen to cancel it half way, which is how this screen kept opening
   * in the middle even with a scroll-to-top in it.
   *
   * So: no bare two-argument scrollTo anywhere under src/, and this screen's
   * own scroll must be instant AND keyed on `loading` — the commit where the
   * spinner gives way to the full-height editor, which is a later commit than
   * the navigation the router scrolls for.
   */
  {
    /* COMMENTS STRIPPED FIRST, as every other negative assertion in this repo
       does: the note above this check names the very call it forbids, and the
       first version of the guard reported its own explanation. */
    const files = execSync(`grep -rlE "window\\.scrollTo" src/ || true`, { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    /*
     * ONE FILE MAY HOLD THE LEGACY FORM, AND ONLY AS A FALLBACK.
     * `behavior: 'instant'` is an enum value, and an engine that does not know
     * it throws a TypeError rather than ignoring it — which, in an effect in
     * SocialShell, takes every screen in the product down. So ui.tsx's
     * scrollToTop() catches and falls back to window.scrollTo(0, 0). That
     * fallback animates under `scroll-behavior: smooth`, but /social sets
     * `auto` on itself, so it lands instantly there too.
     *
     * Everywhere ELSE still has to go through the helper: a crash guard that
     * only half the callers have is not a crash guard.
     */
    const offenders = files
      .filter((f) => !f.endsWith('components/social/ui.tsx'))
      .flatMap((f) => {
        const bare = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
        return [...bare.matchAll(/window\.scrollTo\(/g)].map(() => f);
      })
      .join('\n  ');
    is(offenders === '', `a screen calls window.scrollTo directly instead of ui.tsx's scrollToTop(), so it has no crash guard:\n  ${offenders}`);
    const uiSrc = readFileSync('src/components/social/ui.tsx', 'utf8');
    is(/export function scrollToTop/.test(uiSrc), 'ui.tsx must export the one scroll helper');
    is(/catch \{[\s\S]{0,120}window\.scrollTo\(0, 0\)/.test(uiSrc), "and it must catch — behavior: 'instant' throws on an engine that does not know the value");
    is(/behavior: 'instant'/.test(editor), 'the editor scrolls to the top instantly, not on the CSS\'s smooth animation');
    is(/\}, \[loading\]\);/.test(editor), 'and it does it on the commit that makes the page tall, not on mount');

    /*
     * AND THE SAME THING ONE LEVEL UP, because it was never the editor's bug
     * alone: "עכשיו שאני עובר בין מסך קמפיינים, למסך ראשי או למסך
     * הקבוצות הוא גולל לי את המסך עד למטה". The router's own
     * scroll-to-top is a programmatic scroll like any other, so under the
     * stylesheet's `smooth` it animated and got cancelled. Two halves:
     * /social opts out of the animation, and the shell guarantees the top on
     * every change of screen whatever the router decides.
     *
     * Measured against the built stylesheet: a router-style scroll from
     * y=2000 is still at 1998 one frame later on a storefront page, and at 0
     * on a page inside .social-theme.
     */
    const css = readFileSync('src/app/globals.css', 'utf8');
    const optOut = css.indexOf('html:has(.social-theme) {');
    is(optOut > -1, 'the app must opt out of the stylesheet\'s smooth scrolling');
    is(
      /scroll-behavior:\s*auto/.test(css.slice(optOut, css.indexOf('}', optOut))),
      'and it opts out with scroll-behavior: auto, or every navigation animates and a thumb cancels it',
    );
    is(/scroll-behavior:\s*smooth/.test(css), 'the storefront keeps its own smooth anchors — this is scoped, not a global removal');
    const shell = readFileSync('src/components/social/SocialShell.tsx', 'utf8');
    const at = shell.indexOf('scrollToTop();');
    is(at > -1, 'the shell must take every screen to the top, through the guarded helper');
    is(
      /\}, \[pathname\]\);/.test(shell.slice(at, at + 200)),
      'and keyed on the pathname alone — on any other dependency it would throw somebody back to the top of a list they had scrolled',
    );
  }
  const save = code(editor.slice(editor.indexOf('async function onSave()'), editor.indexOf('async function onSchedule()')));
  is(save.length > 300, 'onSave is found');
  is(/queued = await refreshQueuedText\(id\);/.test(save), 'saving a post no longer reaches the publications already waiting — which is the whole defect');
  is(
    /try \{[\s\S]{0,120}refreshQueuedText\(id\);\s*\} catch \(err\) \{/.test(save),
    'and it must not throw: the POST is already saved by then, so reporting the save as failed would be false in the other direction',
  );
  is(/הפוסט נשמר, אבל הפרסומים שכבר ממתינים בתור/.test(save), 'a half-done save must say exactly which half happened');
  is(/לנוסח החדש/.test(save), 'and a successful one must say how many publications were updated — otherwise the owner has no way to know the queue followed');
  is(!/text: 'הפוסט נשמר\.' \}\);\s*\} catch/.test(code(save)), 'the bare "הפוסט נשמר." must no longer be the only thing a save can say');
}

console.log(`post-text OK — ${checks} assertions`);
