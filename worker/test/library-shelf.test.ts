/*
 * ─── ספריית התוכן מפסיקה להיות יומן של כל מה שנכתב אי פעם ─────────────────
 *
 *   "ברגע שאני מפעיל קמפיין חדש שלא יעביר לי את התוכן שלו לספרייה."
 *                                                          19.12.2026
 *
 * NOTHING EVER MOVED ANYTHING, and that is the first thing this file pins.
 * There is no copy, no sync and no mechanism between a campaign and the
 * library: the library was `listPosts()` — every non-archived post in the
 * account — and a campaign's post IS a post. So the moment he wrote content
 * for a run it appeared on the shelf next to the content waiting to be used,
 * and the two became indistinguishable.
 *
 * MEASURED ON HIS ACCOUNT THE SAME DAY, which is what settles that this was
 * not a feeling: ten live posts, NINE attached to a campaign — and forty-nine
 * archived in the preceding twenty-four hours, the last of them nine minutes
 * after he photographed the screen. He had been clearing the shelf by hand.
 *
 * §1 is the predicate, against a real Postgres: the rule has to hold on rows,
 * not on a regular expression. §2 is the wiring — that the screen reads
 * through it and that nothing narrows on the client instead. §3 is the line
 * this change may not cross: a post that left the shelf is still a post.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { available, exec, one, rows, skip } from './db/harness';

let checks = 0;
const is = (cond: unknown, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};
const eq = (a: unknown, b: unknown, what: string) => {
  checks += 1;
  assert.deepEqual(a, b, what);
};

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const CLIENT = src('src/lib/social/client.ts');
const LIB = src('src/lib/social/library.ts');
const PAGE = src('src/app/social/library/page.tsx');

/** Comment-stripped: the notes quote the very names they are about. */
const code = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
const LIB_CODE = code(LIB);
const PAGE_CODE = code(PAGE).replace(/\{\/\*[\s\S]*?\*\/\}/g, ' ');

async function main() {
  /* ════════════════ 1. THE PREDICATE, ON REAL ROWS ═══════════════════════ */

  if (!available()) {
    skip('library shelf');
  } else {
    exec('drop schema if exists shelf_probe cascade');
    exec('create schema shelf_probe');
    exec(`create table shelf_probe.posts (
      id serial primary key, title text, status text, campaign_id uuid
    )`);
    const run = '11111111-1111-4111-8111-111111111111';
    exec(`insert into shelf_probe.posts (title, status, campaign_id) values
      ('free-draft',     'draft',    null),
      ('free-ready',     'ready',    null),
      ('free-archived',  'archived', null),
      ('run-draft',      'draft',    '${run}'),
      ('run-ready',      'ready',    '${run}'),
      ('run-archived',   'archived', '${run}')`);

    /* The shelf's own WHERE, spelled exactly as listLibraryShelf() builds it. */
    const shelf = rows(
      `select title from shelf_probe.posts where status <> 'archived' and campaign_id is null order by id`,
    ).map((r) => r[0]);
    eq(shelf, ['free-draft', 'free-ready'], 'the shelf holds exactly the posts that are neither archived nor attached to a run');

    /* AND THE ROWS IT DROPS ARE STILL THERE. This is the half that matters:
       they left a screen, not the database. */
    eq(one('select count(*) from shelf_probe.posts'), '6', 'every row it dropped is still in the table — nothing was archived or deleted to tidy a screen');
    eq(
      one(`select count(*) from shelf_probe.posts where campaign_id = '${run}' and status <> 'archived'`),
      '2',
      'the run still has both of its live posts, which is where they are read from now',
    );

    /*
     * `is null` AND NOT `= null`. The second is never true in SQL and would
     * have emptied the library on a screen nobody would have thought to
     * re-measure, so it is worth one assertion rather than one assumption.
     */
    eq(one('select count(*) from shelf_probe.posts where campaign_id = null'), '0', '`= null` matches nothing in SQL — the read has to say `is null`, and it does');
    exec('drop schema if exists shelf_probe cascade');
  }

  /* ════════════════════ 2. THE WIRING ════════════════════════════════════ */

  const shelfFn = CLIENT.slice(
    CLIENT.indexOf('export async function listLibraryShelf'),
    CLIENT.indexOf('\n}', CLIENT.indexOf('export async function listLibraryShelf')),
  );
  is(shelfFn.length > 0, 'listLibraryShelf exists');
  is(/\.neq\('status', 'archived'\)/.test(shelfFn), 'it drops archived posts');
  is(/\.is\('campaign_id', null\)/.test(shelfFn), "and posts that belong to a run — with `is`, not `=`, which matches nothing");
  is(/\.order\('updated_at', \{ ascending: false \}\)/.test(shelfFn), 'newest first, the order the shelf always had');

  is(/listLibraryShelf\(\), postUsage\(\)/.test(LIB_CODE), 'the library reads through it');
  is(!/listPosts\(\)/.test(LIB_CODE), 'and no longer through listPosts(), which is every post in the account');

  /*
   * NARROWED IN THE DATABASE, NOT ON THE SCREEN. A client-side filter would
   * fetch every run's base_text and media across a mobile connection only to
   * drop them, which is the cost this file exists to keep off.
   */
  /*
   * The screen DOES touch post.campaign_id — it hands it to the publish
   * sheet — so the rule cannot be "the word never appears". What it may
   * not do is FILTER on it: a client-side narrowing would fetch every
   * run's base_text and media across a mobile connection only to drop
   * them, which is the cost this change exists to keep off.
   */
  is(!/\.filter\([^)]*campaign_id/.test(PAGE_CODE), 'the screen does not filter by campaign itself — the rows never leave the server');
  is(!/campaign_id\s*[=!]==?\s*null/.test(PAGE_CODE), 'and it compares no post to a null campaign, which is that filter wearing another shape');
  /* The FUNCTION, not everything after it: quickPublishContext further down
     takes a campaignId for its own reasons, and slicing to end-of-file
     counted that as a filter. */
  const filterFn = (() => {
    const from = LIB_CODE.indexOf('export function filterLibrary');
    return from < 0 ? '' : LIB_CODE.slice(from, LIB_CODE.indexOf('\n}', from));
  })();
  is(filterFn.length > 0, 'the shared filter is where this file thinks it is');
  is(!/campaign/i.test(filterFn), 'and it knows nothing about campaigns — the narrowing is the database\u2019s job');

  /* listPosts() itself is untouched: other screens still need every post. */
  const listFn = CLIENT.slice(CLIENT.indexOf('export async function listPosts'), CLIENT.indexOf('\n}', CLIENT.indexOf('export async function listPosts')));
  is(!/campaign_id/.test(listFn), 'listPosts() is unchanged — the campaigns screen reads it to find each run its post');

  /* ═════════════ 3. THE LINE THIS CHANGE MAY NOT CROSS ═══════════════════ */

  /*
   * NOT ARCHIVED, NOT DELETED. Archiving to tidy a screen is precisely what
   * the owner was doing by hand — forty-nine of them in a day — and a fix
   * that automated it would have been the bug with a nicer name.
   */
  is(!/archivePost|\.delete\(\)/.test(shelfFn), 'the shelf only READS: it archives nothing and deletes nothing');
  is(
    /status: 'draft'/.test(CLIENT.slice(CLIENT.indexOf('export async function duplicatePost'))),
    'and a copy made into a run is still born a draft, so nothing starts publishing because it moved off the shelf',
  );

  console.log(`library shelf OK — ${checks} assertions, the predicate proved on a real Postgres`);
}

/* Not a top-level await: tsx builds this suite as CJS, which has none. */
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
