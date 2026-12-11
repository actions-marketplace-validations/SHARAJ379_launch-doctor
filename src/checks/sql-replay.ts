import type { SourceFile } from '../project.js';
import type { Location } from '../types.js';
import { lineAt } from '../util.js';

/**
 * Reads the project's SQL files the way the database would run them: file by file and statement by statement, so a
 * later DROP POLICY, ALTER POLICY, DROP TABLE or DISABLE ROW LEVEL SECURITY changes what an earlier line said.
 */

interface Statement {
  file: string;
  /** The whole file with comments blanked (same length and line numbers as the original). */
  full: string;
  /** This statement's part of `full`. */
  sql: string;
  /** `sql` with the contents of strings blanked too, so text inside a string is never read as a command. */
  code: string;
  start: number;
  /** The DO block this statement is part of, when it is. */
  block: string;
  /** Inside a function body: it only runs if something calls it. */
  inFunction: boolean;
}

/** Blank everything but newlines between two positions. */
function blank(chars: string[], from: number, to: number): void {
  for (let i = from; i < to; i++) if (chars[i] !== '\n') chars[i] = ' ';
}

function statements(file: SourceFile): Statement[] {
  const text = file.content;
  const sqlChars = text.split('');
  const codeChars = text.split('');
  const spans: { start: number; end: number; inFunction: boolean; holes: [number, number][]; block: string }[] = [];

  const walk = (from: number, to: number, inFunction: boolean, block: string): void => {
    let start = from;
    let holes: [number, number][] = [];
    for (let i = from; i < to; i++) {
      const c = text[i];
      if (c === '-' && text[i + 1] === '-') {
        let end = text.indexOf('\n', i);
        if (end < 0 || end > to) end = to;
        blank(sqlChars, i, end);
        blank(codeChars, i, end);
        i = end - 1;
      } else if (c === '/' && text[i + 1] === '*') {
        const close = text.indexOf('*/', i + 2);
        const end = close < 0 || close + 2 > to ? to : close + 2;
        blank(sqlChars, i, end);
        blank(codeChars, i, end);
        i = end - 1;
      } else if (c === "'") {
        const escapes = /\bE$/i.test(text.slice(Math.max(0, i - 2), i));
        let j = i + 1;
        for (; j < to; j++) {
          if (escapes && text[j] === '\\') j++;
          else if (text[j] === "'") {
            if (text[j + 1] === "'") j++;
            else break;
          }
        }
        if (j >= to) continue; // no closing quote: read it as an ordinary character
        blank(codeChars, i + 1, j);
        i = j;
      } else if (c === '"') {
        const close = text.indexOf('"', i + 1);
        if (close > 0 && close < to) i = close;
      } else if (c === '$') {
        const tag = /^\$(?:[A-Za-z_]\w*)?\$/.exec(text.slice(i, i + 64))?.[0];
        if (!tag) continue;
        const close = text.indexOf(tag, i + tag.length);
        if (close < 0 || close >= to) continue;
        const before = codeChars.slice(Math.max(start, i - 80), i).join('');
        const doBlock = /\bdo(?:\s+language\s+\w+)?\s*$/i.test(before);
        const body = doBlock || /\bas\s*$/i.test(before);
        if (body) {
          walk(i + tag.length, close, inFunction || !doBlock, doBlock ? text.slice(i, close) : '');
          holes.push([i + tag.length, close]); // the outer statement must not read the body a second time
        } else blank(codeChars, i + tag.length, close);
        i = close + tag.length - 1;
      } else if (c === ';') {
        spans.push({ start, end: i, inFunction, holes, block });
        start = i + 1;
        holes = [];
      }
    }
    if (start < to) spans.push({ start, end: to, inFunction, holes, block });
  };
  walk(0, text.length, false, '');

  const full = sqlChars.join('');
  // A DO block's own statements are listed before the block ends, which is the order they run in.
  return spans.map(({ start, end, inFunction, holes, block }) => {
    const code = codeChars.slice(start, end);
    for (const [from, to] of holes) blank(code, from - start, to - start);
    return { file: file.path, full, sql: full.slice(start, end), code: code.join(''), start, inFunction, block };
  });
}

/** Who a condition lets through: everyone it applies to, every signed-in user, or only some. */
export type Openness = 'all' | 'signed-in' | null;

function unwrap(expr: string): string {
  let e = expr.trim();
  while (e.startsWith('(') && e.endsWith(')')) {
    let depth = 0;
    let whole = true;
    for (let i = 0; i < e.length - 1; i++) {
      if (e[i] === '(') depth++;
      else if (e[i] === ')' && --depth === 0) {
        whole = false;
        break;
      }
    }
    if (!whole) break;
    e = e.slice(1, -1).trim();
  }
  return e;
}

/** Split on a keyword that is not inside parentheses or a string. */
function splitOn(expr: string, word: 'and' | 'or'): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = false;
  let from = 0;
  for (let i = 0; i < expr.length; i++) {
    const c = expr[i];
    if (c === "'") quote = !quote;
    if (quote) continue;
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && /\s/.test(c!)) {
      const m = new RegExp(`^\\s+${word}(?=[\\s(])`, 'i').exec(expr.slice(i, i + 12));
      if (!m) continue;
      parts.push(expr.slice(from, i));
      from = i + m[0].length;
      i = from - 1;
    }
  }
  parts.push(expr.slice(from));
  return parts;
}

const UID = String.raw`(?:\(\s*select\s+auth\.uid\(\)(?:\s+as\s+\w+)?\s*\)|auth\.uid\(\))`;
const ROLE = String.raw`(?:\(\s*select\s+auth\.role\(\)(?:\s+as\s+\w+)?\s*\)|auth\.role\(\))`;
const AUTHED = String.raw`'authenticated'(?:::\w+)?`;
const SIGNED_IN = new RegExp(
  `^(?:${UID}\\s+is\\s+not\\s+null|${ROLE}(?:::\\w+)?\\s*=\\s*${AUTHED}|${AUTHED}\\s*=\\s*${ROLE})$`,
  'i',
);
/** "auth.role() = 'anon'" is passed by every visitor who is not signed in, so it protects nothing from them. */
export const ANONYMOUS = new RegExp(
  `^(?:${ROLE}(?:::\\w+)?\\s*=\\s*'anon'(?:::\\w+)?|'anon'(?:::\\w+)?\\s*=\\s*${ROLE}|${ROLE}(?:::\\w+)?\\s+in\\s*\\(\\s*[^()]{0,80}'anon'[^()]{0,80}\\))$`,
  'i',
);
const TAUTOLOGY = /^(?:true|(\d+|'[^']*')\s*=\s*\1)$/i;

export function openness(expr: string): Openness {
  const e = unwrap(expr);
  const either = splitOn(e, 'or');
  if (either.length > 1) {
    const parts = either.map(openness);
    return parts.includes('all') ? 'all' : parts.includes('signed-in') ? 'signed-in' : null;
  }
  const both = splitOn(e, 'and');
  if (both.length > 1) {
    const parts = both.map(openness);
    if (parts.includes(null)) return null;
    return parts.includes('signed-in') ? 'signed-in' : 'all';
  }
  if (TAUTOLOGY.test(e) || ANONYMOUS.test(e)) return 'all';
  return SIGNED_IN.test(e) ? 'signed-in' : null;
}

export interface LivePolicy {
  schema: string;
  table: string;
  name: string;
  command: 'all' | 'select' | 'insert' | 'update' | 'delete';
  /** Empty when there is no TO clause, which means everyone. */
  roles: string[];
  using: string | null;
  check: string | null;
  restrictive: boolean;
  /** The statement that last set this policy, and where it is. */
  text: string;
  loc: Location;
}

export interface TableState {
  name: string;
  loc: Location;
  /** Position of the CREATE TABLE in the replay. */
  at: number;
}

export interface Replay {
  tables: Map<string, TableState>;
  rls: Set<string>;
  policies: LivePolicy[];
  /**
   * Row Level Security is also switched by SQL built at run time (EXECUTE, format()), which can't be read. `covers`
   * says whether that could have reached a table: not one created after the last such statement ran.
   */
  dynamicRls: { loc: Location; covers: (table: TableState) => boolean } | null;
}

/** Scripts that undo a migration are not part of what gets applied. */
const ROLLBACK = /(^|\/)(?:down|rollbacks?)\/|(^|\/)(?:down|rollback|revert|undo)[^/]*\.sql$|[._-]down\.sql$/i;
const MIGRATION = /(^|\/)migrations?\//i;

/** Loose scripts first, then migrations, each in name order (migrations are named so that this is run order). */
function runOrder(files: SourceFile[]): SourceFile[] {
  const rank = (f: SourceFile) => (MIGRATION.test(f.path) ? 1 : 0);
  return files
    .filter((f) => f.path.toLowerCase().endsWith('.sql') && !ROLLBACK.test(f.path))
    .sort((a, b) => rank(a) - rank(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

const IDENT = String.raw`(?:"[^"]+"|\w+)`;
const TARGET = String.raw`(?:(${IDENT})\s*\.\s*)?(${IDENT})`;
const COMMAND = new RegExp(
  [
    String.raw`\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?${TARGET}`,
    String.raw`\bdrop\s+table\s+(?:if\s+exists\s+)?(${IDENT}(?:\s*\.\s*${IDENT})?(?:\s*,\s*${IDENT}(?:\s*\.\s*${IDENT})?)*)`,
    String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${TARGET}\s+(?:(enable|disable)\s+row\s+level\s+security|rename\s+to\s+(${IDENT}))`,
    String.raw`\b(create|alter|drop)\s+policy\s+(?:if\s+exists\s+)?(${IDENT})\s+on\s+${TARGET}`,
  ].join('|'),
  'gi',
);

const bare = (ident: string | undefined): string =>
  ident === undefined ? '' : ident.startsWith('"') ? ident.slice(1, -1).toLowerCase() : ident.toLowerCase();
const named = (ident: string): string => (ident.startsWith('"') ? ident.slice(1, -1) : ident.toLowerCase());

/** The text inside "using ( ... )" or "with check ( ... )", found in `code` and read from `sql`. */
function clause(sql: string, code: string, keyword: RegExp): string | null {
  const m = keyword.exec(code);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  let depth = 0;
  for (let j = open; j < code.length; j++) {
    if (code[j] === '(') depth++;
    else if (code[j] === ')' && --depth === 0) return sql.slice(open + 1, j).trim();
  }
  return sql.slice(open + 1).trim();
}

function rolesOf(code: string): string[] {
  // Only the part before the conditions: "to" can also appear inside them.
  const head = code.split(/\busing\s*\(|\bwith\s+check\s*\(/i)[0]!;
  const m = /\bto\s+((?:"?\w+"?\s*,\s*)*"?\w+"?)/i.exec(head);
  return m ? m[1]!.split(',').map((r) => r.replace(/"/g, '').trim().toLowerCase()) : [];
}

export function replaySql(files: SourceFile[]): Replay {
  const tables = new Map<string, TableState>();
  const rls = new Set<string>();
  const policies = new Map<string, LivePolicy>();
  /** Each run of dynamic RLS SQL: the tables it names in a literal list, or null when it could reach any. */
  const dynamic: { loc: Location; at: number; tables: Set<string> | null; inFunction: boolean }[] = [];
  let at = 0;

  const isOpen = (p: LivePolicy) => [p.using, p.check].some((c) => c !== null && openness(c) !== null);
  const policiesOn = (schema: string, table: string) =>
    [...policies].filter(([, p]) => p.schema === schema && p.table === table);

  for (const file of runOrder(files)) {
    for (const s of statements(file)) {
      at++;
      const { sql, code } = s;
      const where = (index: number): Location => ({ file: s.file, line: lineAt(s.full, s.start + index) });

      if (/\b(?:execute|format)\b/i.test(code) && /row\s+level\s+security/i.test(sql)) {
        const inString = !/row\s+level\s+security/i.test(code);
        // In a function it runs whenever the function is called, which may be after any later table is made.
        if (inString) {
          // "foreach t in array array['a','b']" says exactly which tables the loop reaches.
          const list = /\bin\s+array\s+array\s*\[([^\]]*)\]/i.exec(s.block)?.[1];
          const names = list ? [...list.matchAll(/'(?:public\.)?([\w$]+)'/g)].map((x) => x[1]!.toLowerCase()) : [];
          dynamic.push({
            loc: where(code.search(/\S/)),
            at,
            tables: names.length ? new Set(names) : null,
            inFunction: s.inFunction,
          });
        }
      }

      COMMAND.lastIndex = 0;
      const found = [...code.matchAll(COMMAND)];
      for (const [i, m] of found.entries()) {
        const real = sql.slice(m.index, m.index + m[0].length);
        const g = new RegExp(COMMAND.source, 'i').exec(real);
        if (!g) continue;
        const [, cSchema, cName, dropList, aSchema, aName, toggle, renameTo, verb, pName, pSchema, pTable] = g;
        const end = found[i + 1]?.index ?? code.length;

        if (cName) {
          if ((bare(cSchema) || 'public') !== 'public') continue;
          const name = bare(cName);
          const known = tables.get(name);
          if (!known) tables.set(name, { name, loc: where(m.index), at });
          // Point at the migration rather than at a loose setup script that creates the same table.
          else if (!MIGRATION.test(known.loc.file) && MIGRATION.test(s.file))
            tables.set(name, { ...known, loc: where(m.index) });
        } else if (dropList) {
          if (s.inFunction) continue; // may never run: it must not hide anything
          for (const item of dropList.split(',')) {
            const [a, b] = item.split('.').map((x) => bare(x.trim()));
            const schema = b === undefined ? 'public' : a!;
            const name = b ?? a!;
            if (schema === 'public') {
              tables.delete(name);
              rls.delete(name);
            }
            for (const [key] of policiesOn(schema, name)) policies.delete(key);
          }
        } else if (aName) {
          if (s.inFunction || (bare(aSchema) || 'public') !== 'public') continue;
          const name = bare(aName);
          if (toggle) {
            if (toggle.toLowerCase() === 'enable') rls.add(name);
            else rls.delete(name);
          } else {
            const next = bare(renameTo);
            const table = tables.get(name);
            if (table) {
              tables.delete(name);
              tables.set(next, { ...table, name: next });
            }
            if (rls.delete(name)) rls.add(next);
            for (const [key, p] of policiesOn('public', name)) {
              policies.delete(key);
              policies.set(`public.${next}|${p.name}`, { ...p, table: next });
            }
          }
        } else if (verb) {
          const schema = bare(pSchema) || 'public';
          const table = bare(pTable);
          const name = named(pName!);
          const key = `${schema}.${table}|${name}`;
          const action = verb.toLowerCase();
          if (action === 'drop') {
            if (!s.inFunction) policies.delete(key);
            continue;
          }
          const body = sql.slice(m.index + m[0].length, end);
          const bodyCode = code.slice(m.index + m[0].length, end);
          const using = clause(body, bodyCode, /\busing\s*\(/i);
          const check = clause(body, bodyCode, /\bwith\s+check\s*\(/i);
          const roles = rolesOf(body);
          const text = sql.slice(m.index, end);
          const before = policies.get(key);
          if (action === 'alter') {
            const rename = new RegExp(`^\\s*rename\\s+to\\s+(${IDENT})`, 'i').exec(body)?.[1];
            if (!before || s.inFunction) continue;
            if (rename) {
              policies.delete(key);
              policies.set(`${schema}.${table}|${named(rename)}`, { ...before, name: named(rename) });
              continue;
            }
            const next: LivePolicy = {
              ...before,
              roles: roles.length ? roles : before.roles,
              using: using ?? before.using,
              check: check ?? before.check,
              text,
              loc: where(m.index),
            };
            policies.set(key, next);
          } else {
            const command = (/\bfor\s+(all|select|insert|update|delete)\b/i.exec(bodyCode)?.[1]?.toLowerCase() ??
              'all') as LivePolicy['command'];
            const next: LivePolicy = {
              schema,
              table,
              name,
              command,
              roles,
              using,
              check,
              restrictive: /\bas\s+restrictive\b/i.test(bodyCode),
              text,
              loc: where(m.index),
            };
            // Without a DROP in between, Postgres refuses the second CREATE, so an open first version stays.
            if (before && isOpen(before) && !isOpen(next)) continue;
            policies.set(key, next);
          }
        }
      }
    }
  }

  const first = dynamic[0];
  return {
    tables,
    rls,
    policies: [...policies.values()],
    dynamicRls: first
      ? {
          loc: first.loc,
          covers: (t) =>
            dynamic.some((d) => (d.inFunction || t.at < d.at) && (d.tables === null || d.tables.has(t.name))),
        }
      : null,
  };
}
