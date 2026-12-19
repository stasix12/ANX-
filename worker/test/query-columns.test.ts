/*
 * ─── כל עמודה שהקוד מבקש, קיימת באמת ──────────────────────────────────────
 *
 *   "התוכנה לא עולה לי הכל תקוע"                               — 19.12.2026
 *
 * THE LINE THAT PAID FOR THIS FILE. desktop/main.ts asked the activity log
 * for `created_at`. social_activity_log is the one table in this schema whose
 * timestamp is called `at` — so PostgREST answered 42703, "column
 * social_activity_log.created_at does not exist", and went on answering it
 * SIX TIMES A MINUTE for at least sixteen hours: 360 failed requests an hour,
 * burning database CPU to produce nothing, with the activity list on the
 * desktop window simply empty and no error anywhere, because the window
 * checked `queue.error` and never looked at `activity.error`.
 *
 * It is the third time this exact trap has been paid for. plan.ts:50 carries
 * a comment about it from the previous time, where the same wrong column name
 * meant the self-healing that function exists for had never run once.
 *
 * WHY THE EXISTING GUARD DID NOT CATCH IT. schema-columns.test.ts asks a
 * genuinely good question — does every field on every row interface in
 * types.ts exist as a column? — but a `.select('id, created_at')` string is
 * not a row interface, and nothing read those strings against the schema at
 * all. A table's columns were checked; the queries against it were not.
 *
 * So this file reads every `.from('table')` chain in src/, worker/ and
 * desktop/ and asks of every column named in its .select, .order and filters:
 * is it there, in a Postgres built from this repository's own .sql files?
 * Embedded resources are followed to the table they come from, so
 * `target:social_targets!inner(name)` is checked against social_targets and
 * not against the table the chain started on.
 *
 * It is the general form of the bug, not a pin on one column name.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySchema, available, resetSchema, rows, skip } from './db/harness';

const NAME = 'query columns (real postgres)';

if (!available()) {
  skip(NAME);
  process.exit(0);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
let checks = 0;
const is = (cond: boolean, what: string) => {
  checks += 1;
  assert.ok(cond, what);
};

/** Split a select list on the commas that are NOT inside an embedded (…). */
function splitTop(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of list) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

type Ask = { table: string; column: string; how: string };

/**
 * Columns a select list asks for, with the table each one belongs to.
 * Also returns alias → table, because a filter may be written against an
 * embedded resource by its alias ('post.campaign_id').
 */
function askedBySelect(table: string, list: string, aliases: Map<string, string>): Ask[] {
  const out: Ask[] = [];
  for (const token of splitTop(list)) {
    if (token === '*' || token === 'count') continue;
    const emb = /^(?:([a-z_][a-z0-9_]*)\s*:\s*)?([a-z_][a-z0-9_]*)(?:!(?:inner|left))?\s*\((.*)\)$/is.exec(token);
    if (emb) {
      const [, alias, embTable, inner] = emb;
      aliases.set(alias ?? embTable, embTable);
      out.push(...askedBySelect(embTable, inner, aliases));
      continue;
    }
    /* `col->>key` and `col->key` reach INTO a jsonb column; the column is the
       part before the arrow and the key inside it is not ours to check. */
    const bare = token.split('->')[0].split('::')[0].trim();
    if (!/^[a-z_][a-z0-9_]*$/i.test(bare)) continue;
    out.push({ table, column: bare, how: 'select' });
  }
  return out;
}

const FILTERS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'like', 'ilike', 'is', 'in', 'contains', 'overlaps'];

async function main(): Promise<void> {
  resetSchema();
  applySchema(repoRoot);

  const columns = new Map<string, Set<string>>();
  for (const [table, column] of rows(
    `select table_name, column_name from information_schema.columns where table_schema='public' order by 1, 2`,
  )) {
    if (!columns.has(table)) columns.set(table, new Set());
    columns.get(table)!.add(column);
  }
  is(columns.size > 10, `the schema built and has ${columns.size} tables to check against`);

  /* Every .ts/.tsx that talks to the database, test files excluded — a test
     may name a column on purpose to prove it is refused. */
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (!/node_modules|[/\\]test([/\\]|$)|\.next/.test(full)) walk(full);
      } else if (/\.tsx?$/.test(name)) files.push(full);
    }
  };
  for (const root of ['src', 'worker', 'desktop']) walk(path.join(repoRoot, root));
  is(files.length > 100, `${files.length} source files scanned`);

  const asks: (Ask & { where: string })[] = [];
  for (const full of files) {
    const rel = full.slice(repoRoot.length + 1);
    const src = readFileSync(full, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    /*
     * THE CHAIN IS WALKED, NOT WINDOWED.
     *
     * A first attempt took every .eq/.order within 2500 characters of a
     * .from() and attributed it to that table. It reported four bugs that
     * were not bugs: client.ts:298 builds a social_group_catalog query held
     * in a variable, and the window from an earlier .from('social_targets')
     * swallowed its filters whole. A guard that cries wolf gets switched off,
     * so this follows the real chain instead — `.method(` after `.method(`,
     * parentheses balanced — and separately binds a builder kept in a
     * variable (`let req = db().from('x')`, then `req = req.eq(...)`) to its
     * table, which is how half of this codebase writes a conditional query.
     */
    const bind: { name: string; table: string; from: number; to: number }[] = [];

    /** Columns named by the chain that starts at `pos`; returns where it ends. */
    const walk = (table: string, pos: number, where: string): number => {
      const aliases = new Map<string, string>();
      let i = pos;
      for (;;) {
        const rest = src.slice(i);
        const m = /^\s*\.([a-z]+)\s*\(/i.exec(rest);
        if (!m) return i;
        const open = i + m[0].length - 1;
        let depth = 0;
        let j = open;
        for (; j < src.length; j += 1) {
          const ch = src[j];
          if (ch === "'" || ch === '"' || ch === '`') {
            const q = ch;
            j += 1;
            while (j < src.length && src[j] !== q) j += src[j] === '\\' ? 2 : 1;
          } else if (ch === '(') depth += 1;
          else if (ch === ')') {
            depth -= 1;
            if (depth === 0) break;
          }
        }
        const args = src.slice(open + 1, j);
        const fn = m[1];
        const first = /^\s*'([^']*)'/.exec(args);
        if (first) {
          if (fn === 'select') asks.push(...askedBySelect(table, first[1], aliases).map((a) => ({ ...a, where })));
          else if (fn === 'order' || FILTERS.includes(fn)) {
            const dotted = first[1].split('.');
            const onEmbedded = dotted.length > 1 && aliases.has(dotted[0]);
            const t = onEmbedded ? aliases.get(dotted[0])! : table;
            const column = (onEmbedded ? dotted.slice(1).join('.') : first[1]).split('->')[0].split('::')[0].trim();
            if (/^[a-z_][a-z0-9_]*$/i.test(column)) asks.push({ table: t, column, how: fn, where });
          }
        }
        i = j + 1;
      }
    };

    /* Pass 1: every literal .from('t') chain, and what variable holds it. */
    const from = /\.from\(\s*'([a-z_][a-z0-9_]*)'\s*\)/g;
    let m: RegExpExecArray | null;
    while ((m = from.exec(src))) {
      const table = m[1];
      const line = src.slice(0, m.index).split('\n').length;
      const head = src.slice(Math.max(0, m.index - 220), m.index);
      const held = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]*)?=\s*[^;]*$/.exec(head) ?? /([A-Za-z_$][\w$]*)\s*=\s*[^;=]*$/.exec(head);
      /*
       * SCOPED TO ITS OWN FUNCTION, which the second attempt was not: `req`
       * and `res` are the names half this file uses, so a file-wide search
       * bound every one of them to whichever table was seen last and
       * reported thirteen columns of social_group_catalog as missing from
       * social_queue. The end of the enclosing top-level function is the
       * first line that is a lone `}` in column one — approximate, and
       * deliberately so: too small a region loses coverage, while too large
       * a one invents failures, and only one of those two is tolerable.
       */
      const close = src.indexOf('\n}', m.index);
      if (held) bind.push({ name: held[1], table, from: m.index, to: close === -1 ? src.length : close });
      from.lastIndex = walk(table, from.lastIndex, `${rel}:${line}`);
    }

    /* Pass 2: the same builder continued through its variable, in its own
       function only — `req = req.eq('city', …)` is one query, not two. */
    for (const b of bind) {
      const cont = new RegExp(`\\b${b.name.replace(/\$/g, '\\$')}\\s*\\.(?=[a-z]+\\s*\\()`, 'g');
      cont.lastIndex = b.from;
      let c: RegExpExecArray | null;
      while ((c = cont.exec(src)) && c.index < b.to) {
        const line = src.slice(0, c.index).split('\n').length;
        walk(b.table, c.index + c[0].length - 1, `${rel}:${line}`);
      }
    }
  }

  is(asks.length > 400, `${asks.length} column references found across those files`);

  /* A table this repository's .sql files do not create is not this file's
     business — it may belong to another product in the same database. */
  const bad = asks.filter((a) => columns.has(a.table) && !columns.get(a.table)!.has(a.column));
  const shown = [...new Set(bad.map((a) => `${a.where}  ${a.table}.${a.column}  (${a.how})`))];
  assert.deepEqual(shown, [], `a query names a column the schema does not have:\n  ${shown.join('\n  ')}`);
  checks += 1;

  const tables = new Set(asks.filter((a) => columns.has(a.table)).map((a) => a.table));
  console.log(
    `query columns OK — ${checks} assertions, ${asks.length} column references over ${tables.size} tables, every one present in a Postgres built from this repo`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
