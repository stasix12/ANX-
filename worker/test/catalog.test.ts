/*
 * ─────────────────────────────────────────────────────────────────────────────
 * "מאגר קבוצות פייסבוק ארצי" — THE NATIONAL CATALOG
 *
 *   "מאגר מרכזי של קבוצות פייסבוק בישראל... כאשר משתמש פותח את מסך הקבוצות,
 *    המערכת חייבת להציג מיד את הקבוצות שכבר קיימות במסד הנתונים. אין לבצע
 *    חיפוש חיצוני בכל כניסה למסך... יעד הביצועים: הצגת תוצאות ראשוניות בתוך
 *    שנייה." · "תוצאות בתוך שניה, כמו שרשום לך, מאגר פנימי של כל הקבוצות" ·
 *    "לא צריך ענן, הכל דרך המחשב."   — 18.11.2026
 *
 * EVERY SECTION BELOW IS ONE OF HIS CLAUSES, AND NONE OF THEM IS CHECKED BY
 * READING A COMMENT. The schema is built by running this repository's own
 * .sql into a real Postgres; "within a second" is measured on a catalog of
 * twenty thousand groups; "no external search" is a property of the code,
 * proved by what the component is allowed to import and call.
 *
 *   §1  the table exists as the repo's SQL builds it — columns, defaults,
 *       the two CHECKs, the six indexes;
 *   §2  it is shared, and it is append-and-correct only: no DELETE policy at
 *       all, and UPDATE is granted on the facts, never on the identity;
 *   §3  the language of a group is decided by ONE rule, written twice (SQL
 *       for the one-time seeding, TypeScript for every write after it) — and
 *       the two are run over the same names here and must agree;
 *   §4  "תוך שנייה", measured: first page, filtered page, name search with a
 *       true count, and the hundredth page;
 *   §5  the search, the filters, the order, the paging AND the count all
 *       happen in Postgres — the screen never filters an array, because a
 *       truncated array is where authoritative-looking wrong numbers come
 *       from;
 *   §6  the screen: one tab strip, the count it shows is the database's, and
 *       opening it queues nothing and opens no browser;
 *   §7  adding from the catalog writes the same row addGroup writes —
 *       nothing about publishing permission is invented;
 *   §8  the weekly sync runs on the PC, once every seven days, stamps before
 *       it works, opens no Facebook page, and says what it left behind.
 *
 *   npx tsx worker/test/catalog.test.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { applyFile, applySchema, available, one, refusedQuiet, resetSchema, rows, skip } from './db/harness';
import { catalogLanguage } from '../../src/lib/social/language';
import { GENERAL_CATEGORY } from '../../src/lib/social/coverage';

const NAME = 'catalog';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (rel: string) => readFileSync(path.join(repoRoot, rel), 'utf8');
/* CODE, NOT PROSE — every file in this repository explains at length what it
   does not do, and a pin that matches a comment proves nothing. */
const code = (rel: string) =>
  src(rel)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1 ');

let checks = 0;
const is = (cond: unknown, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};
const eq = (a: unknown, b: unknown, what: string) => {
  checks += 1;
  assert.deepStrictEqual(a, b, what);
};

const v48 = src('supabase/social-schema-v48.sql');
const rollback = src('supabase/social-schema-v48-rollback.sql');
const latest = src('supabase/social-latest.sql');
const client = code('src/lib/social/client.ts');
const screen = code('src/components/social/GroupCatalog.tsx');
const groups = code('src/app/social/groups/page.tsx');
const worker = code('worker/social-worker.ts');
const editor = code('src/components/social/PostEditor.tsx');
const settings = code('src/app/social/settings/page.tsx');

/* The three functions this file is about, sliced out so a pin cannot wander
   into the next function and pass on its code. */
const slice = (text: string, from: string, to: string) => {
  const a = text.indexOf(from);
  const b = text.indexOf(to, a + 1);
  assert.ok(a >= 0, `${from} is still in the file`);
  assert.ok(b > a, `${to} still follows ${from}`);
  return text.slice(a, b);
};
/**
 * ONE FUNCTION'S BODY, AND NOT THE FOUR THAT FOLLOW IT.
 *
 * `slice(worker, 'async function tick(', 'async function idle(')` reads like
 * tick's body and is not: tick starts at line 992, `async function idle(` is
 * at 1814, and everything between — plan(), applied(), sweepStranded(),
 * hhmmOf() — came along for the ride. That made the ordering test below
 * hollow, because a call's POSITION IN THE TEXT stopped implying its position
 * at runtime: plan() is defined 500 lines after the gates but CALLED nine
 * lines before them, so moving `await coveragePass()` into plan() left every
 * assertion passing while a paused queue no longer stopped a real search from
 * being queued against the owner's account.
 *
 * So the body ends where the function ends: the first line that is exactly a
 * closing brace at column zero.
 */
const fnBody = (text: string, signature: string) => {
  const a = text.indexOf(signature);
  assert.ok(a >= 0, `${signature} is still in the file`);
  /*
   * The closing brace at column zero — found with an `m` anchor and NOT a
   * literal '\n}', because the Windows runner that builds the installer reads
   * these files with CRLF line endings and a bare newline never matches
   * there. worker/test/package.test.ts refuses the literal form for exactly
   * that reason, and it caught this function on its first run.
   */
  const close = /^\}/m.exec(text.slice(a + signature.length));
  assert.ok(close, `${signature} still closes at column zero`);
  return text.slice(a, a + signature.length + (close?.index ?? 0));
};

const searchFn = slice(client, 'export async function searchCatalog', 'export async function catalogStats');
const statsFn = slice(client, 'export async function catalogStats', 'export async function catalogFacets');
const adoptFn = slice(client, 'export async function adoptCatalogGroups', 'export async function requestGroupRefresh');
const addFn = slice(client, 'export async function addGroup', 'export const addManualGroup');
const syncFn = slice(worker, 'async function catalogSync(', 'async function withdrawRefusedMemberships');
const factsFn = slice(worker, 'async function catalogFacts(', 'async function catalogSync(');

/* ══════════════════ §3 ONE LANGUAGE RULE, WRITTEN TWICE ══════════════════ */
/*
 * The seeding SQL classifies the rows that already existed; catalogLanguage()
 * classifies every row written after that. They are two implementations of
 * one rule, and a disagreement means the same group is filed differently
 * depending on which of them saw it first — so they are run over the same
 * names, in Postgres and in TypeScript, and compared.
 */
const LANGUAGE_CASES: [string, string][] = [
  ['Беэр-Шева объявления и реклама', 'ru'],
  ['АРАД НАШ И РЕШАЕМ МЫ', 'ru'],
  ['Арад — наші', 'ru'],
  ['באר שבע ביחד', 'he'],
  ['לוח מודעות באר שבע', 'he'],
  ['مجموعة رهط للبيع والشراء', 'ar'],
  ['Arad Community Board', ''],
  ['Беэр-Шева — באר שבע', 'ru'],
  /* A single Cyrillic look-alike in a Hebrew name is a keyboard in the wrong
     layout, and this is the case the two-letter rule exists for. */
  ['בАד', ''],
  ['Аrad', ''],
  ['', ''],
];

for (const [name, want] of LANGUAGE_CASES) {
  eq(catalogLanguage(name), want, `catalogLanguage(${JSON.stringify(name)}) is ${want || 'unknown'}`);
}

/* ══════════ §5 THE DATABASE DOES THE WORK, NOT AN ARRAY IN THE BROWSER ═══ */

is(/\.ilike\(/.test(searchFn), 'the name search is an ilike in the query');
is(/count: 'exact'/.test(searchFn), 'the count comes back from the same query as the page');
is(/\.range\(/.test(searchFn), 'the page is a range, so a page is a page and not a slice of everything');
is(/\.order\(/.test(searchFn), 'and it is ordered in the database, so page 2 cannot repeat page 1');
for (const col of ['city', 'language', 'category']) {
  is(new RegExp(`\\.eq\\('${col}'`).test(searchFn), `${col} is filtered in the query`);
}
/*
 * THE ORDER IS THE DATABASE'S TOO, all three of them — "מיון", the control
 * גילוי קבוצות carries. Sorting the sixty rows on screen would be an order
 * over a page.
 */
for (const sort of ['name', 'new']) {
  is(new RegExp(`query\\.sort === '${sort}'`).test(searchFn), `the "${sort}" order is decided in the query`);
}
is(/\.order\('external_id'/.test(searchFn),
  'and every order ends in a tie-break, or paging can repeat or skip a row with the same size');
/*
 * AND THE SCREEN DOES NOT SECOND-GUESS IT. `.filter(` on the rows would be a
 * filter over one page, drawn beside a count of the whole match — the shape
 * of the bug this whole design exists to avoid.
 */
is(!/rows\.filter\(/.test(screen), 'the catalog screen never filters the page it was given');
is(!/rows\.length\.toLocaleString/.test(screen), 'and never prints the length of a page as a count of results');
is(/total\.toLocaleString/.test(screen), 'the number of results shown is the one the database returned');
/*
 * ONE REQUEST WINS AND IT IS THE LAST ONE TYPED: without a ticket, "באר"
 * landing after "באר שבע" replaces a narrow list with a wide one under the
 * owner's hands.
 */
is(/ticket\.current/.test(screen), 'a stale search answer cannot overwrite a newer one');

/* ══════════ §6 THE SCREEN OPENS NOTHING AND SCANS NOTHING ════════════════ */
/*
 * "אין לבצע חיפוש חיצוני בכל כניסה למסך" — a property of what the component
 * is able to do, not a promise in a comment. Nothing here may queue a worker
 * command or start a discovery run.
 */
for (const forbidden of ['startDiscovery', 'requestGroupRefresh', 'social_commands', 'queueCommand', 'fetch(']) {
  is(!screen.includes(forbidden), `the catalog screen does not call ${forbidden}`);
}
is(/searchCatalog|catalogStats|catalogFacets/.test(screen), 'it reads the catalog, and that is all it does');

/* ══════════ 6b. THE ROW IS גילוי קבוצות' ROW, NOT A COPY OF IT ═══════════ */
/*
 * "במאגר הארצי שיהיה כמו עיצוב של גילוי קבוצות אם אותם אופציות."
 *
 * THE COMPONENT, NOT THE MARKUP. A second copy of that card would drift from
 * it within a week — and the point of the request is that the two screens
 * look the same, which only a shared component keeps true.
 */
is(/import \{ Figure, GroupRow \} from '\.\/Discovery'/.test(screen), 'the catalog draws the discovery row and the discovery figures');
is(/<GroupRow/.test(screen), 'every result is one of those rows');
/*
 * AND IT TELLS THAT ROW ONLY WHAT IT KNOWS. The catalog knows a group
 * EXISTS; it has never known whether this account is a member, so the row is
 * handed 'unknown' and no badge claims otherwise.
 */
/*
 * ─── "לראות אם אני חבר", AND WHERE THAT ANSWER MAY COME FROM ────────────
 *
 * He asked for the discovery screen's membership mark on the catalog too.
 * The catalog cannot supply it: one shared table with no tenant column, and
 * "I am a member" is a fact about one Facebook account — written there it
 * would be one customer's membership shown to another.
 *
 * So the answer comes from HIS OWN rows (social_discovery_groups, tenant
 * scoped by RLS), is handed to the row as a parameter, and defaults to
 * 'unknown' — which draws no badge at all — wherever he has not looked.
 */
is(/membership: DiscoveredGroupRow\['membership'\] = 'unknown'/.test(screen),
  'a catalog row is given its membership, and defaults to knowing nothing');
is(/membership,/.test(screen) && !/membership: g\./.test(screen),
  'and never reads one off the catalog row');
is(/listMembershipByExternalId/.test(screen), 'the answer comes from his own searches');
is(/social_discovery_groups/.test(slice(client, 'export async function listMembershipByExternalId', 'export async function listTargetExternalIds')),
  'which is his own tenant-scoped table, not the shared catalog');
/* AND THE CATALOG IS NOT EVEN ASKED FOR IT: the column is not in the select. */
is(!/membership/.test(searchFn), 'the catalog read does not even ask for a membership column');
/* A group his own search says he is NOT in is not offered for the publishing
   list — his rule, now kept on this screen too. */
is(/!\['none', 'requested'\]\.includes\(member\.get\(g\.external_id\) \?\? 'unknown'\)/.test(screen),
  'a group he is not in is never offered for the publishing list');
is(/offerAdd=\{Boolean\(onAdd\)/.test(screen), 'the add action is turned on explicitly, because the discovery rule is "only where Facebook said חבר"');
/* NO ⋮: hiding a row would hide it for every other user of the app. */
is(!/onHide=/.test(screen), 'the catalog never offers to hide a row from a table it shares with everyone');
/* The mark comes from his own list, read once for the screen. */
is(/listTargetExternalIds/.test(screen), '"כבר במערכת" is read from his publishing list');
is(/already=\{Boolean\(mine\?\.has\(g\.external_id\)\)\}/.test(screen), 'and it is that list the badge is drawn from');
/* `mine` is null until the read lands — an empty set would draw a confident
   "no, none of these are yours" over a list of 293. */
is(/useState<Set<string> \| null>\(null\)/.test(screen), 'and "not read yet" is a state of its own, not an empty answer');
/*
 * ─── WHAT THE SHARED ROW WOULD OTHERWISE NOT KNOW ───────────────────────
 *
 * Moving onto גילוי קבוצות' row dropped three things the catalog stores and
 * used to draw, and each one is a real loss on screen: the city, the
 * language, and — the one that changes what he does — that a group is no
 * longer available. An unavailable group drawn like any other is a group he
 * adds to his publishing list for nothing.
 */
is(/extraFacts=\{\[g\.city/.test(screen), "the row keeps the catalog's own city");
is(/CATALOG_LANGUAGE_LABEL\[g\.language\]/.test(screen), 'and its language');
is(/mark=\{g\.status === 'unavailable'/.test(screen), 'and a group marked unavailable says so');
/*
 * AND THE OPEN ACTION. A group already in his publishing list opens; it does
 * not "join". That is passed explicitly rather than derived from `already`
 * inside the row — see below for why.
 */
is(/openAsMember=\{Boolean\(mine\?\.has\(g\.external_id\)\) && member\.get\(g\.external_id\) !== 'none'\}/.test(screen),
  'a group he already has opens rather than offering to join it — unless Facebook has since refused him');
is(/refused=\{Boolean\(mine\?\.has\(g\.external_id\)\) && member\.get\(g\.external_id\) === 'none'\}/.test(screen),
  'and such a row says why it stopped claiming one');
/*
 * THE BULK ADD MARKS THEM HIS. Without this the rows he just added go on
 * offering "הוסף לרשימה" and the "כבר אצלי" tile keeps its old number — the
 * screen contradicting a write it just made.
 */
/*
   * ─── NOT FROM THE SELECTION — FROM THE DATABASE ───────────────────────
   *
   * The writer returns added / existed / FAILED and the callers fold that
   * into one boolean, so marking every selected id as his was wrong for
   * every row the write refused: it lost its add button, took the member
   * skin, could not be retried, and the tile counted it. One re-read says
   * what really landed.
   */
  const bulk = slice(screen, "onAdd(chosenList, 'bulk')", '</Button>');
is(/refreshMine\(\)/.test(bulk), 'a bulk add re-reads his list rather than assuming the selection landed');
is(!/for \(const g of chosenList\) next\.add/.test(screen), 'and nothing adds the selection to that set by hand');
/* And a row's own button must not close a sheet he is still picking in. */
is(/source === 'bulk'/.test(editor), "the campaign sheet closes on a deliberate bulk add, never after one row");

/* The discovery screen's own rule is untouched by the new prop. */
const rowFn = slice(code('src/components/social/Discovery.tsx'), 'export function GroupRow', 'export function WalkThrough');
is(/offerAdd = false/.test(rowFn), 'the add-anyway prop is OFF by default, so גילוי קבוצות keeps its membership rule');
is(/!already && \(offerAdd \|\| membership === 'member'\)/.test(rowFn), 'and a group already in the list is never offered for adding, on either screen');
/*
 * ─── AND THE ONE THAT ALREADY BIT ONCE ──────────────────────────────────
 *
 * The open action's wording must still be decided by `membership` (plus the
 * catalog's explicit prop) and NEVER by `already`. A group Facebook has
 * refused is usually still in the publishing list — `already` is true for it
 * — so keying on `already` moved "פתח להצטרפות" to "פתח קבוצה" on exactly
 * the rows discovery-row.test.ts exists to protect: telling him he is inside
 * a group that just refused him is the desync he reported.
 */
is(/const asMember = membership === 'member' \|\| openAsMember;/.test(rowFn),
  'the open action reads membership and the explicit prop — never `already`');
is(!/already \? 'פתח קבוצה'|membership === 'member' \|\| already/.test(rowFn),
  'and `already` is nowhere in that decision');
/* first_seen_at is when it entered the catalog; last_seen_at is when it was
   last refreshed, which the weekly pass moves on months-old rows. */
is(/sort === 'new'\) res = res\.order\('first_seen_at'/.test(searchFn),
  '"נוספו לאחרונה" orders by when the group entered the catalog');

/* The tab strip, with his words in his order — TWO of them since 11.12.2026. */
const strip = slice(groups, "variant=\"tabs\"", '/>');
for (const label of ['מאגר ארצי', 'הקבוצות שלי']) {
  is(strip.includes(label), `the tab strip has "${label}"`);
}
is(strip.indexOf('מאגר ארצי') < strip.indexOf('הקבוצות שלי'), 'and they are in the order he wrote them');
/*
 * ─── "תמחק את הדורשות טיפול בדף הזה" ────────────────────────────────────
 *
 * THE THIRD TAB IS GONE, AND THE FILTER IT SHOWED IS NOT. It was never a
 * third list — it was this screen's own "לא ניתן לפרסם" filter wearing a
 * tab — so what has to be asserted here is both halves: no tab, and the two
 * doors to that filter still open. The chip and the card are pinned in
 * unpostable-groups.test.ts; this says the strip has stopped offering a
 * third way in, and that nothing derives a tab from the filter any more.
 */
is(!strip.includes('דורשות טיפול'), 'and no third tab beside them');
is(!/'care'/.test(groups), "nothing on the screen still answers to 'care'");
is(/tabShown\s*=\s*tab === 'catalog' \? 'catalog' : 'mine'/.test(groups),
  'the lit tab is the strip\'s own state and nothing else, so it cannot contradict the list');
is(/const showBlocked = useCallback\(/.test(groups) && /setStatus\('blocked'\)/.test(groups),
  'and the groups that cannot publish are still one tap away, from the card that counts them');
/* The header line he asked for: how many, and when it was last updated. */
is(screen.includes('מאגר ארצי') && screen.includes('עודכן לאחרונה'), 'the header line says the size of the catalog and when it changed');
is(/updatedAt/.test(statsFn) && /last_seen_at/.test(statsFn), 'and "עודכן לאחרונה" is read from the rows, not from a clock');

/* ══════════ §7 ADDING FROM THE CATALOG WRITES THE SAME ROW ═══════════════ */
/*
 * THE FIELD SETS MUST MATCH. adoptCatalogGroups exists for speed — sixty
 * groups in one statement instead of sixty round trips — and the moment its
 * row drifts from addGroup's, a group added from the catalog is a different
 * kind of row from one added by link: a missing permission_status or
 * can_api_publish is a group the worker treats as API-publishable, which it
 * is not.
 */
const fieldsOf = (fn: string) =>
  [...fn.matchAll(/^\s{4,}(channel|external_id|name|url|city|notes|permission_status|can_api_publish|enabled):/gm)]
    .map((m) => m[1])
    .sort();
eq(fieldsOf(adoptFn), fieldsOf(addFn), 'a catalog adoption writes exactly the fields addGroup writes');
is(/permission_status: 'browser'/.test(adoptFn), 'and publishing is still the browser on his PC');
is(/can_api_publish: false/.test(adoptFn), 'no API publishing is claimed for a catalog group');
/* "בחירת קבוצה אינה מקנה הרשאה לפרסום" — nothing here writes `enabled` on a
   campaign, a membership, or a permission; it adds a target row and stops. */
is(!/membership|permission:|approved/.test(adoptFn), 'selecting a group grants nothing');
/*
 * THE LINK IS PARSED, NOT TRUSTED — and this pin exists because the first
 * version of adoptCatalogGroups inserted the catalog's url verbatim while
 * addGroup has always normalized it. The catalog is filled from discovery
 * rows and from other people's targets, so it can hold a share link whose
 * group id is not known yet; inserted raw, that is a target the worker cannot
 * publish to. The field-name comparison above passed straight over it.
 */
is(/parseGroupUrl\(.*\)\s*\?\?\s*parseGroupShareUrl\(/.test(adoptFn), 'the catalog link goes through the same parser addGroup uses');
is(/parsed\.url/.test(adoptFn), 'and the NORMALIZED link is what is stored');
is(/parsed\.externalId/.test(adoptFn), 'with the id that came out of the link, not the catalog column alone');
is(/unparsed/.test(adoptFn), 'a link that does not parse is counted, not adopted');

/* A duplicate is a sentence, not an error — and a refusal is NOT a duplicate. */
is(/23505/.test(adoptFn), 'only Postgres’ duplicate code is counted as "already in the list"');
is(/failed/.test(adoptFn), 'anything else is reported as a failure, not hidden in a reassuring number');

/* ══════════ §8 THE WEEKLY SYNC, ON HIS PC, WITH NO BROWSER ═══════════════ */

/*
 * HOURLY, and the brief's "אחת ל-7 ימים" is the floor that clause sets rather
 * than the ceiling somebody read it as. Weekly produced exactly the complaint
 * it should have: groups landed in his own discovery table and the national
 * catalog went on showing yesterday's number for six more days. The pass
 * opens no browser window and costs a handful of statements.
 */
is(/const CATALOG_SYNC_EVERY_MS = 60 \* 60_000;/.test(worker), 'the sync runs hourly, not weekly');
is(/CATALOG_READ_MAX/.test(worker), 'and the read is bounded, now that it runs every hour');
is(/CATALOG_SYNC_EVERY_MS/.test(syncFn), 'and the sync is the thing that reads it');
/* STAMPED BEFORE THE WORK: a failing write must cost a week, not a retry
   every five seconds for ever. */
is(syncFn.indexOf('catalogSyncAt:') < syncFn.indexOf('catalogFacts(db)'),
  'the stamp is written before the work, so a failure waits a week instead of retrying for ever');
/* A FUTURE STAMP IS "NEVER", not "done" — the same rule nightlyDue() applies
   to a machine whose clock is wrong. */
is(/last <= nowMs \? last : 0/.test(syncFn), 'a stamp in the future is treated as never, not as done');
/* IT OPENS NO FACEBOOK PAGE. This is the whole reason it may run outside the
   chore window, so it is a property, not a note. */
for (const forbidden of ['openPage', 'newPage', 'browser', 'goto', 'logPageOpen', 'sessionReady']) {
  is(!syncFn.includes(forbidden) && !factsFn.includes(forbidden), `the weekly sync never touches ${forbidden}`);
}
/* …and it is NOT one of the chores, which are all paced against the
   publishing gap precisely because they do open windows. */
const choreTable = slice(worker, 'const chores: {', '];');
is(!choreTable.includes('catalogSync'), 'the sync is not in the chore table — it costs the account nothing');
/*
 * ─── IN FRONT OF EVERY PUBLISHING GATE ──────────────────────────────────
 *
 * "מספר קבוצות לא השתנה, אותו דבר."
 *
 * This pass used to sit after four gates — paused, rate-limited, an
 * attention message waiting for a human, disconnected — all of which are
 * gates on PUBLISHING. It posts nothing and opens no window: it carries rows
 * this computer already has from one of its own tables into another. Behind
 * those gates, a paused queue or one unread notice froze the national
 * catalog at yesterday's number with nothing on screen connecting the two.
 */
{
  const tick = fnBody(worker, 'async function tick(');
  /* The slice really is one function now: nothing else opens inside it. */
  is(!/^async function /m.test(tick.slice(1)), 'the tick slice is tick alone, not the four functions that follow it');
  const syncAt = tick.indexOf('await catalogSync();');
  const cityAt = tick.indexOf('await catalogCityPass();');
  const coverAt = tick.indexOf('await coveragePass();');
  is(syncAt > 0 && cityAt > 0 && coverAt > 0, 'all three passes run inside the tick itself');
  for (const gate of ['if (control.paused) return idle(', 'if (state.attention) return idle(', "if (state.browserState === 'disconnected') return idle("]) {
    const at = tick.indexOf(gate);
    is(at > 0, `the gate ${gate.slice(0, 28)} is still there`);
    is(syncAt < at, `the catalog sync runs BEFORE ${gate.slice(0, 28)} — it publishes nothing`);
    is(cityAt < at, `and so does the city repair`);
    /*
     * AND THE COVERAGE DOES NOT. It queues a real Facebook search, so a
     * machine that is paused, rate-limited or waiting for a human must not
     * start new work with the owner's account.
     */
    is(coverAt > at, `the national coverage stays BEHIND ${gate.slice(0, 28)} — it queues a real search`);
  }

  /*
   * ─── AND THE GATE THAT ACTUALLY HOLDS THE SEARCH IS NOT THIS ONE ───────
   *
   * Position behind the gates stops coveragePass from QUEUEING a row. It does
   * not stop the row from RUNNING: runCommands is the first statement of this
   * tick, above every gate, and it had no paused check, no freeze check, no
   * attention check and no age filter. A tick that queued a search and then
   * hit Facebook's rate limit in the same tick opened a fresh thirty-pass
   * search on the next one — and a row queued a second before the app closed
   * ran days later with the queue still paused. The comment in the worker
   * claimed the gates covered this. They did not.
   */
  const runAt = tick.indexOf('await runCommands(');
  is(runAt >= 0 && runAt < tick.indexOf('if (control.paused) return idle('),
    'the command loop still runs above every gate — which is WHY it needs its own');
  const loop = fnBody(worker, 'async function runCommands(');
  is(/cmd\.payload\?\.auto === 'coverage'/.test(loop), 'so the command loop looks for the automatic mark');
  is(/const held = await autoCommandHold\(state, control\);/.test(loop), 'and asks whether it may run at all');
  is(/if \(held\) \{/.test(loop) && /continue;/.test(loop),
    'and HOLDS the row rather than failing it — the step is already spent, so dropping it would lose that city');
  const hold = fnBody(worker, 'async function autoCommandHold(');
  for (const [why, probe] of [
    ['a paused queue', /if \(control\.paused\) return/],
    ['a rate-limit freeze', /control\.rateLimitedUntil/],
    ['a freeze still held in memory', /state\.freezeHold/],
    ['something waiting for a human', /state\.attention/],
    ['no Facebook connection', /state\.browserState === 'disconnected'/],
    ['a publication already due', /\.eq\('status', 'scheduled'\)/],
  ] as const) {
    is(probe.test(hold), `an automatic search waits for ${why}`);
  }
  /* A failed count holds the command: the cheap answer is the safe one. */
  is(/if \(error\) return/.test(hold), 'and a count it could not read holds it too');
  /*
   * AND IT COUNTS THE SAME ROWS THE PUBLISHER WOULD CLAIM.
   *
   * The first version asked only status and scheduled_at, while tick's due
   * query also filters the channel and, once a second account exists,
   * queueScope. Two queries that disagree about "a publication is due" give a
   * brake that engages on rows its own publisher would never take — and a row
   * belonging to another account then holds the automatic search for ever.
   * Silent, one-directional, and the exact complaint this feature answers.
   */
  is(/\.eq\('target\.channel', 'facebook_group'\)/.test(hold),
    'the hold counts only the groups this worker publishes to');
  is(/const scope = queueScope\(state\);/.test(hold) && /referencedTable: 'target'/.test(hold),
    'and only this account\u2019s rows once a second account exists — the same scope the due query uses');
  for (const probe of [/\.eq\('status', 'scheduled'\)/, /\.lte\('scheduled_at'/, /\.eq\('target\.channel', 'facebook_group'\)/, /queueScope\(state\)/]) {
    is(probe.test(tick), `and tick\u2019s own due query still uses ${String(probe).slice(0, 34)}`);
  }
  /* THE OWNER'S OWN SEARCH IS NOT HELD BY ANY OF THIS. He asked for it. */
  is(!/payload\?\.auto === 'coverage'/.test(hold), 'the hold itself does not re-test the mark — the loop does, once');
}
/* It reads what the PC already knows and nothing else. */
is(/social_discovery_groups/.test(factsFn), 'it carries over what discovery already found');
is(/social_targets/.test(factsFn), 'and what his own groups already know');
is(!/search|discover\(/.test(syncFn), 'it starts no search of its own');
/* NO SILENT CAP: a bounded pass says what it left for next week. */
is(/CATALOG_SYNC_MAX_UPDATES/.test(syncFn) && /left/.test(syncFn), 'a bounded pass reports what it did not reach');
is(/last_seen_at/.test(syncFn), 'and only a real change moves "עודכן לאחרונה"');
/* THE REGION FOLLOWS THE CITY, by the same table v49 fills the old rows
   from — so a group this PC adds next week is filed the same way as the
   1,354 that were there before. */
/* The city it was filed under, or the one its name says — and the region
   follows whichever of the two it ended up with. */
is(/region: regionOf\(f\.city \|\| detectCity\(f\.name \|\| ''\)\)/.test(syncFn),
  'a group the computer adds gets its region from its city, including a city read off its name');
is(/regionOf\(\(patch\.city as string\) \?\? String\(row\.city \?\? ''\)\)/.test(syncFn),
  'and a row seeded before the country list existed gets one on the next pass');

/* ══════════ §8b THE CITY A GROUP'S OWN NAME SAYS ════════════════════════ */
/*
 * v49 fills the region FROM THE CITY — and most catalog rows have no city:
 * a row that came from a discovery search carries a name, a link and a member
 * count and nothing else. Seeded as they were, 1,354 groups gave a region
 * filter with almost nothing behind it.
 *
 * So the name is read. It is good evidence, and detectCity now knows all 413
 * localities and both of the ways a name is really written.
 */
const cityFn = slice(worker, 'async function fillCatalogCities(', 'async function catalogSync(');
const cityPass = slice(worker, 'async function catalogCityPass(', 'async function fillCatalogCities(');
is(/detectCity\(r\.name\)/.test(cityFn), "a city-less row is read from the group's own name");
is(/city === OTHER_CITY\) continue/.test(cityFn), '"could not tell" is never written as if it were a city');
is(/\.eq\('city', ''\)/.test(cityFn), 'and only an EMPTY city is filled — a city somebody checked is never written over');
/* The condition is repeated in the UPDATE, because another machine may have
   filled the same row between the read and the write. */
is(cityFn.lastIndexOf(".eq('city', '')") > cityFn.indexOf('.update('), 'the condition is repeated in the write, not only in the read');
is(/byCity/.test(cityFn), 'the rows are grouped by what was found — one statement per city, not per row');
is(/regionOf\(city\)/.test(cityFn), 'and the region follows from it in the same write');
/*
 * NOT ON THE WEEKLY CLOCK. This is a one-time repair of rows already in the
 * table; making him wait a week for a screen that is already on his phone is
 * the wrong answer. Hourly, and free once there is nothing left: one head
 * count that sends no rows.
 */
is(/60 \* 60_000/.test(worker) && /CATALOG_CITY_EVERY_MS/.test(cityPass), 'the repair runs hourly, not weekly');
is(/head: true/.test(cityPass), 'it asks with a head count, so a finished catalog costs one number');
is(/if \(!count\) return;/.test(cityPass), 'and stops entirely once there is nothing left to fill');
is(cityPass.indexOf('catalogCityAt:') < cityPass.indexOf('fillCatalogCities(db)'), 'stamped before the work, like every other pass here');
for (const forbidden of ['openPage', 'newPage', 'browser', 'goto']) {
  is(!cityFn.includes(forbidden) && !cityPass.includes(forbidden), `the city repair never touches ${forbidden}`);
}
is(/await catalogSync\(\);\s*\n?\s*await catalogCityPass\(\);/.test(worker.replace(/\s+/g, ' ').replace(/ /g, ' ')) || /await catalogCityPass\(\);/.test(worker),
  'and it runs beside the weekly sync, which is the other database-only pass');

/* AND IT REALLY READS REAL NAMES. Twenty names of the shape a discovery
   search returns; seventeen of them name a place, and the three that do not
   must stay unfiled rather than be guessed at. */
{
  const named = [
    ['דירות להשכרה בתל אביב', 'תל אביב-יפו'],
    ['יד שנייה חיפה והסביבה', 'חיפה'],
    ['לוח מודעות קריית שמונה', 'קריית שמונה'],
    ['דרושים עובדים באשדוד', 'אשדוד'],
    ['Квартиры в Хайфе', 'חיפה'],
    ['Объявления Ашдода', 'אשדוד'],
    ['מכירות ברמת גן', 'רמת גן'],
    ['בית שמש - לוח', 'בית שמש'],
    ['נדלן ברהט', 'רהט'],
    ['עסקים בכרמיאל', 'כרמיאל'],
    ['הכל על פתח תקווה', 'פתח תקווה'],
    ['אילת - לוח מודעות', 'אילת'],
    ['דרושים בנצרת', 'נצרת'],
    ['הורים בגבעתיים', 'גבעתיים'],
  ] as const;
  for (const [name, want] of named) eq(detectCity(name), want, `"${name}" names ${want}`);
  for (const name of ['קבוצת רכישה ארצית', 'מתכונים וטיפים', 'ל״ג בעומר שמח']) {
    eq(detectCity(name), 'אחר', `"${name}" names no place, and none is invented`);
  }

  /*
   * ═══ 23.11.2026 · "שיחפש לי גם קבוצות ברוסית לפי ערים" ══════════════════
   *
   * The request was for a Russian SEARCH; the first thing the research found
   * was that Russian groups the Hebrew searches ALREADY bring back were being
   * read wrong. Every row below was measured with this same detectCity before
   * it was fixed, and every one is cheaper than a search: nothing here costs
   * the owner's account anything.
   */
  const ruNames = [
    /* READ AS אחר — the name the city is really written by was not stored. */
    ['Объявления Тель-Авив', 'תל אביב-יפו'],
    ['Квартиры в Тель-Авиве', 'תל אביב-יפו'],
    ['Нетания объявления', 'נתניה'],
    ['Нетанья работа', 'נתניה'],
    ['Натания работа', 'נתניה'],
    /* Нацрат-Илит is what its Russian speakers still call Nof HaGalil, and
       'Ноф-ха-Галиль' could not even reach "Ноф а-Галиль". */
    ['Нацрат-Илит объявления', 'נוף הגליל'],
    ['Ноф а-Галиль чат', 'נוף הגליל'],
    ['Ноф-ха-Галиль', 'נוף הגליל'],
    ['Кфар-Саба объявления', 'כפר סבא'],
    /* Arad: the owner's own city, first in the table, and its Cyrillic
       alternative had no guards at all. */
    ['Арад объявления', 'ערד'],
    ['Работа в Араде', 'ערד'],
    ['Лехавим объявления', 'להבים'],
    ['в Омере', 'עומר'],
    ['Мицпе-Рамон тур', 'מצפה רמון'],
    /* And the declension handling that already worked, so it stays working. */
    ['Хайфа', 'חיפה'],
    ['Беэр-Шева объявления', 'באר שבע'],
    ['в Ашдоде', 'אשדוד'],
    ['в Димоне', 'דימונה'],
    ['Лод объявления', 'לוד'],
    ['Акко старый город', 'עכו'],
  ] as const;
  for (const [name, want] of ruNames) eq(detectCity(name), want, `"${name}" names ${want}`);

  /*
   * ─── AND A WRONG CITY IS WORSE THAN NONE ───────────────────────────────
   *
   * Each of these was read as a REAL city before 23.11.2026, because the
   * suffix allowance was a flat three letters for every Cyrillic form and
   * three letters is most of a short word:
   *
   *   "Лодка напрокат" → לוד   ·  "Лодзь Польша" → לוד   ·  "Аккорд" → עכו
   *   "тир" → טירה  ·  "явно" → יבנה  ·  "ярко" → ירכא  ·  "шломо" → שלומי
   *   "лаки" → לקיה  ·  "Мицпе-Йерихо" → מצפה רמון  ·  "парад" → ערד
   *
   * "אחר" is a question somebody can still answer. A wrong city is an answer
   * nobody will think to re-ask.
   */
  for (const word of [
    'Лодка напрокат', 'Лодзь Польша', 'Аккорд гитара', 'тираж лотереи', 'тир',
    'явный обман', 'явно', 'яркий свет', 'ярко', 'хурма сладкая', 'шломо', 'шломит',
    'лаки', 'лакировка', 'Номер телефона', 'номера домов', 'парад в городе', 'барада',
    'Мицпе-Йерихо группа', 'рахат-лукум', 'ремонт квартир', 'работа в Израиле',
  ]) {
    eq(detectCity(word), 'אחר', `"${word}" is not a city, and none is invented for it`);
  }
}

/* ══════════ §6 PICKING FROM THE CATALOG INSIDE A CAMPAIGN ════════════════ */
/*
 * "בעת יצירת קמפיין חדש... יש לאפשר בחירת קבוצות מתוך המאגר הקיים בלבד, בלי
 *  צורך בסריקה חדשה."
 */
const sheet = slice(editor, 'Sheet open={catalogOpen}', '</Sheet>');
is(/GroupCatalog/.test(sheet), 'the campaign editor picks groups from the catalog component itself');
/* NO SCAN — the same property the screen section proves, now at the campaign
   creation point, which is where the brief puts the clause. */
for (const forbidden of ['startDiscovery', 'requestGroupRefresh', 'queueCommand']) {
  is(!sheet.includes(forbidden), `picking inside a campaign does not call ${forbidden}`);
}
is(/adoptCatalogGroups/.test(sheet), 'what it does is add the groups to his own list');
is(/listTargets\(\)/.test(sheet), 'and then re-read that list rather than patch it');
/*
 * SELECTION IS NOT PERMISSION, in the words on the screen and in the code:
 * the rows are added through the same writer "+ הוסף" uses, and nothing here
 * writes a permission, a membership or an approval.
 */
is(sheet.includes('לא מקנה הרשאה לפרסם'), 'the sheet says that choosing a group is not permission to publish in it');
for (const forbidden of ['permission_status', 'can_api_publish', 'membership', 'approval:']) {
  is(!sheet.includes(forbidden), `the sheet never writes ${forbidden}`);
}
/* The groups he picked are ticked for this post — including ones already in
   his list, which is an answer about the list and not about what he meant. */
is(/setSelectedTargets\(\(prev\) => \[\.\.\.new Set\(\[\.\.\.prev, \.\.\.r\.ids\]\)\]\)/.test(sheet),
  'the adopted groups are added to the selection without dropping what was already chosen');
is(/ids: string\[\]/.test(adoptFn) || /ids/.test(adoptFn), 'and the writer returns the ids that makes that possible');
/* TEST MODE CAPS THE SELECTION AT ONE GROUP, and a bulk pick must not slip
   past that cap from a different screen. */
is(/testMode/.test(sheet), 'test mode is honoured by the catalog hand-off too');

/* ══════════ §8 THE ADMIN PANEL, AND ONLY FOR AN ADMIN ════════════════════ */
/*
 * "לוח בקרה (למנהל בלבד): מספר קבוצות במאגר, התפלגות לפי עיר/אזור/קטגוריה,
 *  קבוצות שנמצאו לאחרונה, קבוצות שהפכו ללא זמינות, תאריך סנכרון אחרון."
 */
const coverageFn = slice(client, 'export async function catalogCoverage', 'export async function catalogFacets');
is(/head: true/.test(client), 'the panel asks for counts, not for rows');
is(!/\.limit\(1000\)/.test(coverageFn), 'and it never tallies a page of a thousand rows in the browser');
for (const field of ['withCity', 'withLanguage', 'withCategory', 'addedThisWeek', 'unavailable', 'topCities', 'byLanguage']) {
  is(coverageFn.includes(field), `the coverage answers "${field}"`);
}
/* THE GATE. The panel is drawn inside the admin tab, which the settings
   screen only shows when the server said this user is a platform admin —
   `presence.admin`, decided by an environment allowlist that fails closed
   (see admin-panel.test.ts). The read is not even issued otherwise. */
is(/if \(!isAdmin \|\| tab !== 'admin' \|\| coverage\) return;/.test(settings),
  'the coverage is not even read unless an admin opened the admin tab');
const adminTab = slice(settings, "tab === 'admin' && isAdmin && presence", 'מי מחובר עכשיו');
is(/catalogCoverage|coverage/.test(adminTab), 'and the panel itself is inside the admin-only branch');
/* NOT ON THE TEN-SECOND POLL: presence changes while you watch, a catalog of
   groups changes once a week. */
/* The property is what is INSIDE the ten-second interval, not what happens to
   sit near it in the file — the first version of this pin failed because the
   two effects are written one after the other. */
const poll = slice(settings, 'const id = setInterval(', 'clearInterval(id)');
is(poll.includes('loadAdminPresence'), 'the ten-second poll asks who is connected');
is(!poll.includes('catalogCoverage'), 'and never re-counts the catalog, which changes once a week');
/* AND IT SAYS WHAT IS NOT IN THE TABLE, which is the private half. */
is(settings.includes('מי חבר בקבוצה ומי מפרסם אליה אינו נשמר כאן בכלל'),
  'the panel states that membership and who publishes where are not in the catalog');

/* ══════════ §2b כל הערים של כל הארץ, והאזור שלהן ════════════════════════ */
/*
 * "במאגר הארצי להוסיף את כל הערים של כל הארץ כולל צפון מרכז דרום ואילת."
 *
 * The list is data (src/lib/social/cities-data.ts) and the logic that reads
 * it is cities.ts. What matters here is that it really covers the country,
 * that nothing invented a fifth region, and — the part that rots silently —
 * that the SQL which fills the column was generated from the SAME list.
 */
import { CITY_REGION, REGIONS } from '../../src/lib/social/cities-data';
import { cityInRegion, detectCity, regionOf } from '../../src/lib/social/cities';

const localities = Object.keys(CITY_REGION);
is(localities.length > 350, `the list covers the country (${localities.length} localities)`);
eq([...REGIONS], ['צפון', 'מרכז', 'דרום', 'אילת'], 'four regions, in the order he named them');
/* Nothing filed under a region that does not exist. */
for (const [city, region] of Object.entries(CITY_REGION)) {
  if (!REGIONS.includes(region)) is(false, `${city} is filed under "${region}", which is not one of the four`);
}
checks += 1;
/* EVERY REGION REALLY HAS LOCALITIES — a filter value with nothing behind it
   is a chip that empties the screen. */
for (const region of REGIONS) {
  is(localities.some((c) => CITY_REGION[c] === region), `${region} has localities in it`);
}
/* The cities this business actually works in, each in the right region. */
for (const [city, region] of [
  ['ערד', 'דרום'],
  ['באר שבע', 'דרום'],
  ['תל אביב-יפו', 'מרכז'],
  ['ירושלים', 'מרכז'],
  ['חיפה', 'צפון'],
  ['קריית שמונה', 'צפון'],
  ['אילת', 'אילת'],
] as const) {
  eq(regionOf(city), region, `${city} is in ${region}`);
  is(cityInRegion(city, region), `and the catalog's city filter agrees`);
}

/*
 * ─── THE NAME IS HOW PEOPLE WRITE IT ─────────────────────────────────────
 *
 * A group is called "דירות להשכרה בתל אביב", not "תל אביב". Hebrew attaches
 * its prepositions, Russian declines its nouns, and a guard that ignores both
 * reads almost no real group name. Each of these is a shape that was broken
 * at some point while this was written.
 */
for (const [name, want] of [
  ['דירות להשכרה בתל אביב', 'תל אביב-יפו'],
  ['יד שנייה בחיפה והקריות', 'חיפה'],
  ['לוח מודעות קריית שמונה', 'קריית שמונה'],
  ['דרושים באשדוד', 'אשדוד'],
  ['Квартиры в Хайфе', 'חיפה'],
  ['Объявления Ашдода', 'אשדוד'],
  ['Беэр-Шева объявления и реклама', 'באר שבע'],
  /* AND THE ONES THAT MUST NOT MATCH. "אזור" is a town and also the word for
     an area; "ל״ג בעומר" is a holiday and עומר is a town. */
  ['קבוצת מכירות אזור המרכז', 'אחר'],
  ['ל״ג בעומר שמח', 'אחר'],
] as const) {
  eq(detectCity(name), want, `"${name}" reads as ${want}`);
}
/* The fifteen tuned by hand still win: ערד and באר שבע keep their own rules. */
eq(detectCity('לוח ב"ש'), 'באר שבע', 'the hand-tuned abbreviation still works');

/* ══════════════════════ THE DATABASE ITSELF ══════════════════════════════ */

if (!available()) {
  skip(NAME);
  console.log(`${NAME} OK — ${checks} assertions (source only; no database reachable)`);
  process.exit(0);
}

resetSchema();
applySchema(repoRoot);
/*
 * v48 AGAIN, ON PURPOSE. applySchema() ends with grantLikeSupabase(), which
 * grants everything on every table to `authenticated` — that is what Supabase
 * itself does, and it would hide the narrow grants this table is built with.
 * Re-running the migration restores them, and is also a second proof that the
 * file is idempotent.
 */
applyFile(repoRoot, 'social-schema-v48.sql');

/* ── §1 the table, as the repo's SQL builds it ───────────────────────────── */
eq(one(`select to_regclass('public.social_group_catalog') is not null`), 't', 'the catalog table exists');

const columns = Object.fromEntries(
  rows(`select column_name, data_type || '|' || is_nullable || '|' || coalesce(column_default, '-')
          from information_schema.columns
         where table_name = 'social_group_catalog'`).map((r) => [r[0], r[1]]),
);
for (const [col, want] of [
  ['external_id', 'text|NO|-'],
  ['name', "text|NO|''::text"],
  ['url', "text|NO|''::text"],
  ['members', 'integer|YES|-'],
  ['privacy', "text|NO|'unknown'::text"],
  ['city', "text|NO|''::text"],
  ['region', "text|NO|''::text"],
  ['language', "text|NO|''::text"],
  ['category', "text|NO|''::text"],
  ['status', "text|NO|'active'::text"],
] as const) {
  eq(columns[col], want, `${col} is ${want}`);
}
is(columns.first_seen_at?.startsWith('timestamp with time zone|NO|now()'), 'first_seen_at defaults to now()');
is(columns.last_seen_at?.startsWith('timestamp with time zone|NO|now()'), 'last_seen_at defaults to now()');

/* The identity is the primary key: one row per group for the whole country,
   which is what "מאגר אחד משותף" means in a table. */
eq(
  one(`select a.attname from pg_index i join pg_class c on c.oid = i.indrelid
        join pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
       where c.relname = 'social_group_catalog' and i.indisprimary`),
  'external_id',
  'the group id is the primary key — one row per group, shared',
);

/* Both CHECKs, by what they refuse rather than by their text. refusedQuiet
   rather than a try/catch of our own: Postgres prints the violation on
   stderr, and a suite whose PASSING output contains two ERROR lines is a
   suite nobody reads. */
is(
  refusedQuiet(`insert into public.social_group_catalog (external_id, status) values ('chk1', 'whatever')`),
  'an invented status is refused',
);
is(
  refusedQuiet(`insert into public.social_group_catalog (external_id, privacy) values ('chk2', 'whatever')`),
  'an invented privacy is refused',
);
eq(one(`insert into public.social_group_catalog (external_id, status) values ('chk3', 'unavailable') returning status`), 'unavailable', 'and "unavailable" is accepted');

/* The six indexes the "within a second" promise rests on. */
const indexes = rows(`select indexname from pg_indexes where tablename = 'social_group_catalog' order by 1`).map((r) => r[0]);
is(indexes.length >= 6, `six indexes or more carry the search (found ${indexes.length})`);
is(indexes.some((i) => i.includes('name')), 'a trigram index on the name, for the search box');
eq(
  one(`select indexdef like '%gin%' from pg_indexes where tablename='social_group_catalog' and indexname like '%name%'`),
  't',
  'and it really is a GIN trigram index, not a btree that cannot answer a contains-search',
);
for (const col of ['city', 'language', 'category']) {
  is(indexes.some((i) => i.includes(col)), `an index for the ${col} filter`);
}
is(indexes.some((i) => i.includes('rank')), 'and one for the order the list is drawn in');

/* ── §2 shared, append-and-correct, never deletable ─────────────────────── */
const policies = rows(`select policyname, cmd, qual from pg_policies where tablename = 'social_group_catalog' order by 1`);
eq(policies.length, 3, 'three policies: read, add, correct');
eq(
  policies.map((p) => p[1]).sort(),
  ['INSERT', 'SELECT', 'UPDATE'],
  'and NO delete policy at all — "אסור למחוק מידע" is the table’s shape, not a rule somebody has to remember',
);
/*
 * NOT `true`. supabase/social-tenant-lock-strays.sql automatically locks any
 * social_* table whose policy qual is literally true — it is the guard that
 * stops a new table leaking across businesses — and this table is shared ON
 * PURPOSE, so it says what it means: a signed-in user, any signed-in user.
 */
for (const p of policies) {
  if (p[2]) is(p[2].includes('auth.uid()'), `policy "${p[0]}" is written as a signed-in check, not as true`);
}
eq(one(`select relrowsecurity from pg_class where relname = 'social_group_catalog'`), 't', 'row level security is on');

/* The grants: the facts may be corrected, the identity may not be rewritten. */
const updatable = rows(
  `select column_name from information_schema.column_privileges
    where table_name = 'social_group_catalog' and grantee = 'authenticated' and privilege_type = 'UPDATE' order by 1`,
).map((r) => r[0]);
is(updatable.includes('name') && updatable.includes('members') && updatable.includes('status'), 'the facts about a group can be corrected');
is(!updatable.includes('external_id'), 'but its id can never be rewritten — that would be a different group');
is(!updatable.includes('url'), 'and neither can its link');
is(!updatable.includes('first_seen_at'), 'nor when it was first seen');
eq(
  one(`select count(*) from information_schema.table_privileges
        where table_name = 'social_group_catalog' and grantee = 'authenticated' and privilege_type = 'DELETE'`),
  '0',
  'and nobody is granted DELETE',
);

/* ── §3 the SQL half of the language rule ───────────────────────────────── */
for (const [name, want] of LANGUAGE_CASES) {
  const got = one(`select case
      when $x$${name}$x$ ~ '[Ѐ-ԯ]{2}' then 'ru'
      when $x$${name}$x$ ~ '[؀-ۿ]{2}' then 'ar'
      when $x$${name}$x$ ~ '[֐-׿]{2}' then 'he'
      else '' end`);
  eq(got, want, `Postgres agrees with catalogLanguage on ${JSON.stringify(name)}`);
}
/* And the rule in the file is the rule that was just tested. */
is(v48.includes("'[Ѐ-ԯ]{2}'") && v48.includes("'[؀-ۿ]{2}'") && v48.includes("'[֐-׿]{2}'"),
  'the ranges in the migration are the ones proved above');
is(v48.indexOf("'[؀-ۿ]{2}'") < v48.indexOf("'[֐-׿]{2}'"),
  'and Arabic is decided before Hebrew, as catalogLanguage does — a mixed name must not change answer by writer');

/* ── the seeding really collapses two tenants' sightings into one row ───── */
rows(`
  insert into public.social_targets (channel, external_id, name, url, city, permission_status, can_api_publish, enabled)
  values ('facebook_group', 'seed-1', 'Беэр-Шева объявления', 'https://facebook.com/groups/seed-1', 'באר שבע', 'browser', false, true)
  on conflict do nothing;
  insert into public.social_discovery_groups (external_id, name, url, members, privacy, last_seen_at)
  values ('seed-1', 'Беэр-Шева объявления и реклама', 'https://facebook.com/groups/seed-1', 5600, 'public', now())
  on conflict do nothing;
`);
applyFile(repoRoot, 'social-schema-v48.sql');
eq(one(`select count(*) from public.social_group_catalog where external_id = 'seed-1'`), '1', 'one group, one row, however many tenants have seen it');
eq(one(`select language from public.social_group_catalog where external_id = 'seed-1'`), 'ru', 'and the seeding filed it under the language of its name');
eq(one(`select city from public.social_group_catalog where external_id = 'seed-1'`), 'באר שבע', 'with the city somebody verified, pulled across from the target row');

/* ── §4 "תוך שנייה", MEASURED ───────────────────────────────────────────── */
/*
 * Twenty thousand groups — more than the real catalog will hold for a long
 * while — and the four questions the screen actually asks. The budget is his
 * own: one second. The numbers printed below are the whole point of the
 * trigram index and the rank index, and if an index is ever dropped this is
 * the test that notices.
 */
rows(`
  insert into public.social_group_catalog (external_id, name, url, members, privacy, city, language, category, status)
  select 'perf-' || g,
         case g % 4 when 0 then 'קבוצת מודעות ' || g when 1 then 'Объявления ' || g when 2 then 'יד שנייה ' || g else 'דרושים ' || g end,
         'https://facebook.com/groups/perf-' || g,
         (g * 7) % 50000,
         case when g % 3 = 0 then 'public' else 'private' end,
         case g % 5 when 0 then 'באר שבע' when 1 then 'תל אביב' when 2 then 'ירושלים' when 3 then 'אשדוד' else 'ערד' end,
         case g % 3 when 0 then 'he' when 1 then 'ru' else '' end,
         case g % 4 when 0 then 'יד שנייה' when 1 then 'דרושים' else '' end,
         'active'
    from generate_series(1, 20000) g
  on conflict (external_id) do nothing;
  analyze public.social_group_catalog;
`);
eq(one(`select count(*) >= 20000 from public.social_group_catalog`), 't', 'twenty thousand groups are in the table');

const ms = (sql: string): number => {
  const out = rows(`explain (analyze, timing off, summary on) ${sql}`)
    .map((r) => r[0])
    .find((l) => l.includes('Execution Time'));
  return Number(/([\d.]+) ms/.exec(out ?? '')?.[1] ?? NaN);
};
const BUDGET = 1000;
const first = ms(`select * from public.social_group_catalog order by status, members desc nulls last limit 60`);
const filtered = ms(`select * from public.social_group_catalog where city = 'באר שבע' and language = 'ru' order by status, members desc nulls last limit 60`);
const search = ms(`select count(*) from public.social_group_catalog where name ilike '%מודעות%'`);
const deep = ms(`select * from public.social_group_catalog order by status, members desc nulls last limit 60 offset 6000`);
for (const [what, took] of [['first page', first], ['city + language', filtered], ['name search with a true count', search], ['page 100', deep]] as const) {
  is(Number.isFinite(took), `${what} was measured`);
  is(took < BUDGET, `${what} answers inside a second (${took}ms of ${BUDGET})`);
}
/* The load rows go again: this is a schema test, not a seeded database. */
rows(`delete from public.social_group_catalog where external_id like 'perf-%'`);

/* ── v49: the region column, filled from the SAME list the app reads ────── */
/*
 * TWO COPIES OF ONE TABLE IS HOW THEY DRIFT. The SQL that fills `region` for
 * the rows already in the catalog is GENERATED from cities-data.ts, and this
 * runs the generator in --check mode: if somebody edits either side by hand,
 * this fails rather than the database and the app quietly disagreeing about
 * which region חיפה is in.
 */
{
  const { status, stderr } = spawnSync('node', ['scripts/build-regions-sql.mjs', '--check'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  is(status === 0, `social-schema-v49.sql is what cities-data.ts produces${status === 0 ? '' : ` — ${stderr.trim()}`}`);
}
const v49 = src('supabase/social-schema-v49.sql');
is(/create or replace function public\.social_catalog_facets\(\)/.test(v49), 'v49 adds the function the filter list is read from');
is(/security invoker/.test(v49), 'which runs as the caller, so the catalog\u2019s own RLS still decides what it can see');
is(/grant execute on function public\.social_catalog_facets\(\) to authenticated/.test(v49), 'and every signed-in user may call it');
is(latest.includes('social_catalog_facets'), 'and social-latest.sql carries it, so one file still builds everything');

applyFile(repoRoot, 'social-schema-v49.sql');
rows(`insert into public.social_group_catalog (external_id, name, url, city) values
        ('reg-1','a','https://facebook.com/groups/reg-1','תל אביב-יפו'),
        ('reg-2','b','https://facebook.com/groups/reg-2','ערד'),
        ('reg-3','c','https://facebook.com/groups/reg-3','חיפה'),
        ('reg-4','d','https://facebook.com/groups/reg-4','אילת')
      on conflict (external_id) do nothing`);
applyFile(repoRoot, 'social-schema-v49.sql');
for (const [id, region] of [['reg-1', 'מרכז'], ['reg-2', 'דרום'], ['reg-3', 'צפון'], ['reg-4', 'אילת']] as const) {
  eq(one(`select region from public.social_group_catalog where external_id = '${id}'`), region, `${id} was filled as ${region}`);
}
/* The facets function answers with values AND counts, from the whole table. */
const facetRows = rows(`select kind, value, groups from public.social_catalog_facets() order by kind, value`);
is(facetRows.some((r) => r[0] === 'city'), 'the function returns the cities');
is(facetRows.some((r) => r[0] === 'region'), 'and the regions');
is(
  facetRows.filter((r) => r[0] === 'region').every((r) => Number(r[2]) > 0),
  'every value it returns has groups behind it',
);
rows(`delete from public.social_group_catalog where external_id like 'reg-%'`);

/* ── v50 · AND THE COUNTS NARROW WITH THE SEARCH ───────────────────────── */
/*
 *   "בקטגוריות זה לא משקף לי את המספר האמיתי של הערך חיפוש שאני מחפש
 *    בקבוצות." — 30.11.2026
 *
 * v49's function takes no arguments, so with 38 rows on screen the dropdown
 * still said "נדל״ן (2,324)". That was not catchable here: a function with
 * no parameters cannot be asked a narrowed question, so the bug had nowhere
 * to fail. v50 adds a second function that takes the filters, and this block
 * is the proof that it narrows AND that it refuses to narrow a list by the
 * very filter that list is for.
 */
const v50 = src('supabase/social-schema-v50.sql');
is(
  /create or replace function public\.social_catalog_facets_for\(/.test(v50),
  'v50 adds the filtered facets function',
);
is(/security invoker/.test(v50), 'which runs as the caller, so the catalog\u2019s own RLS still decides what it can see');
is(
  /grant execute on function public\.social_catalog_facets_for\(text, text, text, text, text\) to authenticated/.test(v50),
  'and every signed-in user may call it',
);
/* The OLD one must survive untouched: an account that has not run v50 falls
   back to it, and client.ts depends on that fallback existing. */
is(
  !/drop function if exists public\.social_catalog_facets\(\)/.test(v50),
  'v50 does not remove the function v49 added — a database one migration behind must keep working',
);
const v50Rollback = src('supabase/social-schema-v50-rollback.sql');
is(
  /drop function if exists public\.social_catalog_facets_for\(/.test(v50Rollback),
  'the rollback removes exactly the function v50 added',
);
is(
  !/social_group_catalog/.test(v50Rollback.replace(/--[^\n]*/g, '')),
  'and it touches no table — there is nothing to restore',
);

applyFile(repoRoot, 'social-schema-v50.sql');
rows(`insert into public.social_group_catalog (external_id, name, url, city, region, language, category) values
        ('fac-1','נדלן באר שבע','https://facebook.com/groups/fac-1','באר שבע','דרום','he','נדל״ן'),
        ('fac-2','נדלן תל אביב','https://facebook.com/groups/fac-2','תל אביב-יפו','מרכז','he','נדל״ן'),
        ('fac-3','דרושים באר שבע','https://facebook.com/groups/fac-3','באר שבע','דרום','he','דרושים'),
        ('fac-4','Работа Беэр-Шева','https://facebook.com/groups/fac-4','באר שבע','דרום','ru','דרושים')
      on conflict (external_id) do nothing`);
const cat = (q: string, city = '', region = '', language = '', category = '') =>
  Object.fromEntries(
    rows(
      `select value, groups from public.social_catalog_facets_for('${q}','${city}','${region}','${language}','${category}')
         where kind = 'category'`,
    ).map((r) => [r[0], Number(r[1])]),
  );
{
  const all = cat('');
  eq(all['נדל״ן'], 2, 'with no filter the category count is the whole catalog, exactly as v49 answered');
  eq(all['דרושים'], 2, 'and so is the other one');
  /* THE OWNER'S CASE. The phrase matches three of the four rows — the
     Russian one is not called "באר שבע" — so the counts must fall. */
  const searched = cat('באר שבע');
  eq(searched['נדל״ן'], 1, 'a phrase narrows the category count');
  eq(searched['דרושים'], 1, 'every category, not only the first');
  /* A LIST NEVER NARROWS BY ITSELF. If it did, choosing "דרושים" would leave
     "דרושים" as the only option in the dropdown he chose it from, and he
     could not switch back without clearing the filter. */
  const picked = cat('', '', '', '', 'דרושים');
  eq(picked['נדל״ן'], 2, 'choosing a category leaves the other categories countable');
  eq(picked['דרושים'], 2, 'and does not shrink its own');
  /* But the OTHER kinds do narrow by it — that is what makes it a filter. */
  const langs = Object.fromEntries(
    rows(`select value, groups from public.social_catalog_facets_for('','','','','נדל״ן') where kind = 'language'`).map((r) => [
      r[0],
      Number(r[1]),
    ]),
  );
  eq(langs['ru'], undefined, 'a category with no Russian group offers no Russian in the language list');
  eq(langs['he'], 2, 'and the Hebrew count is the two that are really in it');
}
rows(`delete from public.social_group_catalog where external_id like 'fac-%'`);

/* ── v51 · AND THE GROUPS NOBODY COULD ASK FOR ──────────────────────────── */
/*
 *   "תוסיף גם קטגוריה כללי - הקבוצות הגדולות של התושבי עיר בדרך
 *    כלל שלא מתשייך ליד 2 דירות וכוֳ"   — 30.11.2026
 *
 * The facets functions skip an empty category (`where category <> ''`), so a
 * row with no category appeared under NO option at all — not as a small
 * number in the dropdown, but as rows no filter on the screen could ask for.
 * detectTopic now files them "כללי" as they are scanned; this migration is for
 * the rows the worker will never look at again, because v48 seeded them
 * straight into the database and they are in no computer's source tables.
 */
const v51 = src('supabase/social-schema-v51.sql');
is(/update public\.social_group_catalog/.test(v51), 'v51 backfills the catalog it already has');
is(!/alter table|drop |create table/.test(v51.replace(/--[^\n]*/g, '')), 'and changes no structure — it is data, not schema');
is(/where category = ''/.test(v51), 'it touches only the rows that carry no category at all');
is(/btrim\(name\) <> ''/.test(v51), "and only the ones with a name to read, the same trim detectTopic runs");
const v51Rollback = src('supabase/social-schema-v51-rollback.sql');
is(/set category = ''/.test(v51Rollback), 'the rollback empties exactly what v51 wrote');
is(!/delete from/.test(v51Rollback.replace(/--[^\n]*/g, '')), 'and deletes nothing — no group is ever removed by it');

rows(`insert into public.social_group_catalog (external_id, name, url, city, region, language, category) values
        ('gen-1','באר שבע והסביבה','https://facebook.com/groups/gen-1','באר שבע','דרום','he',''),
        ('gen-2','תושבי באר שבע מדברים','https://facebook.com/groups/gen-2','באר שבע','דרום','he',''),
        ('gen-3','דירות להשכרה בבאר שבע','https://facebook.com/groups/gen-3','באר שבע','דרום','he','נדלִן'),
        ('gen-4','','https://facebook.com/groups/gen-4','','','',''),
        ('gen-5','   ','https://facebook.com/groups/gen-5','','','','')
      on conflict (external_id) do nothing`);
const catOf = (id: string) => one(`select category from public.social_group_catalog where external_id = '${id}'`);
eq(catOf('gen-1'), '', 'before the migration the big city group has no category');
eq(Object.keys(cat('')).includes(GENERAL_CATEGORY), false, 'and no option in the dropdown reaches it');
/* Counted through the phrase, not over the whole table: earlier sections of
   this file left their own uncategorised rows behind and the migration is
   right to fix those too, so an absolute count here would be asserting their
   fixtures instead of v51. The Hebrew phrase reaches these three rows and
   nothing else in the table. */
eq(Object.keys(cat('באר שבע')).includes(GENERAL_CATEGORY), false, 'nor does it reach them through the search he actually types');

applyFile(repoRoot, 'social-schema-v51.sql');
eq(catOf('gen-1'), GENERAL_CATEGORY, 'after it the big city group is filed "כללי" — the one he was pointing at');
eq(catOf('gen-2'), GENERAL_CATEGORY, 'and so is the other city-wide group');
eq(catOf('gen-3'), 'נדלִן', 'a row that already said what it is keeps its own category — nothing is overwritten');
eq(catOf('gen-4'), '', 'a nameless row stays empty: there is nothing to read, so nothing to say');
eq(catOf('gen-5'), '', 'and a name that is only spaces counts as no name, exactly as detectTopic reads it');
eq(cat('באר שבע')[GENERAL_CATEGORY], 2, 'the dropdown now offers "כללי", and it reaches both city-wide groups');
eq(cat('באר שבע')['נדלִן'], 1, 'beside the one category that was already there — the eleven are not disturbed');
/* AND IT NARROWS WITH THE SEARCH, like every other option — v50's rule applies
   to the new category without a line of new code. */
eq(cat('באר שבע והסביבה')[GENERAL_CATEGORY], 1, 'and the count falls with the phrase, same as the eleven before it');
/* RUNNING IT TWICE CHANGES NOTHING — he may paste it again. */
applyFile(repoRoot, 'social-schema-v51.sql');
eq(cat('באר שבע')[GENERAL_CATEGORY], 2, 'running v51 a second time files nothing new');
eq(catOf('gen-3'), 'נדלִן', 'and still does not touch a row that has a category');

applyFile(repoRoot, 'social-schema-v51-rollback.sql');
eq(catOf('gen-1'), '', 'the rollback puts the column back the way it was');
eq(Object.keys(cat('באר שבע')).includes(GENERAL_CATEGORY), false, 'and the option is gone from the dropdown again');
eq(catOf('gen-3'), 'נדלִן', 'and leaves every other category alone');
eq(one(`select count(*) from public.social_group_catalog where external_id like 'gen-%'`), '5',
  'with all five groups still in the catalog — a rollback never deletes a row');
rows(`delete from public.social_group_catalog where external_id like 'gen-%'`);

/* ── the rollback really is a rollback ──────────────────────────────────── */
is(/drop table if exists public\.social_group_catalog/.test(rollback), 'the rollback drops the table it created');
is(/pg_trgm/.test(v48), 'and the extension the search needs is created by the migration, not assumed');
is(latest.includes('social_group_catalog'), 'and social-latest.sql carries the whole thing, so one file still builds everything');
/* INCLUDING THE TWO MIGRATIONS AFTER v49. v50 was written as a numbered file
   and never folded in, so a database built from social-latest.sql alone had
   the old zero-argument function only: the client falls back to it, nothing
   breaks, and the counts quietly stop narrowing — the exact bug v50 fixed,
   back again on a fresh install. This is why that is checked here. */
is(/create or replace function public\.social_catalog_facets_for\(/.test(latest),
  'social-latest.sql carries v50’s filtered facets function, so a fresh install narrows the counts too');
is(latest.includes(`set category = '${GENERAL_CATEGORY}'`),
  'and v51’s backfill, so a fresh install files the city-wide groups under "כללי" as well');
applyFile(repoRoot, 'social-schema-v48-rollback.sql');
eq(one(`select to_regclass('public.social_group_catalog') is null`), 't', 'after the rollback the table is gone and nothing else broke');
eq(one(`select to_regclass('public.social_targets') is not null`), 't', 'the groups he publishes to are untouched by the rollback');

console.log(`${NAME} OK — ${checks} assertions · first page ${first}ms, city+language ${filtered}ms, name search ${search}ms, page 100 ${deep}ms over 20,000 groups`);
