/*
 * ─── פוסט אחד ליום בקמפיין, מול פוסטגרס אמיתי ────────────────────────────
 *
 *   "חוק מערכת מחייב: לא ניתן לשייך יותר מפוסט אחד לאותו יום באותו קמפיין...
 *    לבצע אכיפת ייחודיות ברמת מסד הנתונים עבור מזהה קמפיין ויום בשבוע...
 *    לבצע ולידציה גם בצד השרת ולא רק בממשק המשתמש... למנוע התנגשויות גם
 *    כאשר המשתמש מבצע שינויים במקביל ממספר מכשירים." — 11.12.2026
 *
 * WHY THIS FILE EXISTS AND WHY IT IS NOT A SOURCE PIN. There is no server
 * between the browser and the database in this product: every campaign write
 * goes straight from src/lib/social/client.ts to Supabase under RLS. A rule
 * written in TypeScript is therefore a rule two phones can both pass. The
 * only enforcement that cannot be out-raced is the primary key, and the only
 * honest way to assert a primary key is to try to violate it.
 *
 * So every claim here is made against a database built from this repository's
 * own .sql files, in the order a customer runs them.
 *
 *   ANX_TEST_DATABASE_URL=postgresql://…/anxtest npx tsx worker/test/post-days-db.test.ts
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySchema, available, one, race, refusedQuiet, resetSchema, rows, skip } from './db/harness';

const NAME = 'post days (real postgres)';

let checks = 0;
const is = (cond: unknown, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};
const eq = (a: unknown, b: unknown, what: string) => {
  checks += 1;
  assert.deepEqual(a, b, what);
};

if (!available()) {
  skip(NAME);
  process.exit(0);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
resetSchema();
applySchema(repoRoot);

const q = (sql: string) => one(sql);
const tenant = q("insert into social_tenants (name) values ('בדיקה') returning id");
const c1 = q(`insert into social_campaigns (name, tenant_id) values ('סבב א', '${tenant}') returning id`);
const c2 = q(`insert into social_campaigns (name, tenant_id) values ('סבב ב', '${tenant}') returning id`);
const p1 = q(`insert into social_posts (base_text, campaign_id, tenant_id) values ('פוסט 1', '${c1}', '${tenant}') returning id`);
const p2 = q(`insert into social_posts (base_text, campaign_id, tenant_id) values ('פוסט 2', '${c1}', '${tenant}') returning id`);
const p3 = q(`insert into social_posts (base_text, campaign_id, tenant_id) values ('פוסט 3', '${c2}', '${tenant}') returning id`);

const assign = (campaign: string, weekday: number, post: string) =>
  `insert into social_campaign_post_days (campaign_id, weekday, post_id, tenant_id) values ('${campaign}', ${weekday}, '${post}', '${tenant}')`;

/* ══════════ 1. THE RULE ══════════════════════════════════════════════════ */

is(!refusedQuiet(assign(c1, 0, p1)), 'a post takes a free day');
is(refusedQuiet(assign(c1, 0, p2)), 'and a SECOND post cannot take the same day — the rule the whole brief turns on');

/* "ניתן לשייך מספר ימים לאותו פוסט" */
is(!refusedQuiet(assign(c1, 2, p1)), 'one post may hold several days');
is(!refusedQuiet(assign(c1, 1, p2)), 'and another post of the round takes a different day');

/* "ההגבלה היא ברמת הקמפיין בלבד. קמפיינים שונים יכולים לפרסם באותו יום." */
is(!refusedQuiet(assign(c2, 0, p3)), 'a DIFFERENT campaign may use the same weekday — the limit is per campaign, not per day of the week');

/* ══════════ 2. WHAT THE DATABASE REFUSES ON ITS OWN ═════════════════════ */

is(refusedQuiet(assign(c1, 7, p1)), 'there is no eighth day');
is(refusedQuiet(assign(c1, -1, p1)), 'and no day before Sunday');
is(
  refusedQuiet(assign(c1, 3, p3)),
  'a post of ANOTHER campaign cannot be assigned here — the trigger says so, because a foreign key cannot',
);
is(
  refusedQuiet(`insert into social_campaign_post_days (campaign_id, weekday, post_id, tenant_id) values ('${c1}', 4, '${tenant}', '${tenant}')`),
  'and a post id that is not a post at all is refused by the foreign key',
);

/*
 * EVERYTHING BELOW NEEDS await, AND THIS FILE IS CJS. tsx compiles these
 * suites to CommonJS, where top-level await is a build error — so the racing
 * section and what follows it live in main(), exactly as every other
 * browser-driven suite here does.
 */
async function main(): Promise<void> {
/* ══════════ 3. שני מכשירים, אותו יום, באותו רגע ═════════════════════════ */

/*
 * EIGHT CONNECTIONS, NOT EIGHT STATEMENTS. Inside one session the second
 * insert simply sees the first's work; the brief's case is two devices, and
 * only separate connections ask that question. Exactly one may win.
 */
const lanes = await race(assign(c1, 5, p2), 8);
const won = lanes.filter((l) => !l.startsWith('ERROR:')).length;
eq(won, 1, `exactly one device may take a day — ${won} of 8 lanes were accepted`);
eq(
  one(`select count(*) from social_campaign_post_days where campaign_id = '${c1}' and weekday = 5`),
  '1',
  'and the day is held once, not eight times',
);

/* ══════════ 4. מחיקה, כיבוי, והשחרור ════════════════════════════════════ */

/* "מחיקת פוסט ושחרור הימים שלו" */
const beforeDelete = one(`select count(*) from social_campaign_post_days where post_id = '${p1}'`);
eq(beforeDelete, '2', 'the first post holds two days before it is deleted');
q(`delete from social_posts where id = '${p1}'`);
eq(one(`select count(*) from social_campaign_post_days where post_id = '${p1}'`), '0', 'deleting a post frees its days');
is(!refusedQuiet(assign(c1, 0, p2)), 'and the day it held can be given to another post immediately');

/* "כיבוי פוסט יעצור את פרסומו, אך ישמור את שיוך הימים שלו" */
q(`update social_posts set status = 'draft' where id = '${p2}'`);
eq(
  one(`select count(*) from social_campaign_post_days where post_id = '${p2}'`),
  '3',
  'turning a post OFF keeps every day it holds — the switch stops publishing, it does not release days',
);

/*
 * A CAMPAIGN THAT GOES TAKES ITS ASSIGNMENTS AND NOTHING ELSE.
 *
 * Its POSTS stay: social_posts.campaign_id is `on delete set null`
 * (supabase/social-schema.sql), which is this product's own rule — "אסור
 * למחוק מידע" — and it means deleting a round releases its posts back to the
 * library rather than destroying the owner's content. The assignments cannot
 * survive that, because an assignment is a sentence about a campaign.
 */
const postsBefore = one('select count(*) from social_posts');
q(`delete from social_campaigns where id = '${c2}'`);
eq(one(`select count(*) from social_campaign_post_days where campaign_id = '${c2}'`), '0', 'a deleted campaign leaves no orphaned assignments');
eq(one('select count(*) from social_posts'), postsBefore, 'and no post is deleted with it — the round releases them, it does not take them');
eq(one(`select count(*) from social_posts where id = '${p3}' and campaign_id is null`), '1', 'the post it held is simply free again');

/* ══════════ 5. THE SHAPE ITSELF ═════════════════════════════════════════ */

const pk = rows(`select indexdef from pg_indexes where tablename = 'social_campaign_post_days' and indexname = 'social_campaign_post_days_pkey'`);
is(
  (pk[0]?.[0] ?? '').includes('(campaign_id, weekday)'),
  'the rule is the PRIMARY KEY and not an afterthought — a unique index somebody can drop without noticing is a different promise',
);
is(
  rows(`select indexname from pg_indexes where tablename = 'social_campaign_post_days' and indexname = 'social_campaign_post_days_post_idx'`).length === 1,
  '"which days does this post own" has an index — it is asked once per post every time the sheet opens',
);
eq(one("select count(*) from pg_tables where tablename = 'social_campaign_post_days' and rowsecurity"), '1', 'and row level security is on, like every other table');

console.log(`post days OK — ${checks} assertions against a real Postgres built from this repo's own .sql`);
}

void main();
