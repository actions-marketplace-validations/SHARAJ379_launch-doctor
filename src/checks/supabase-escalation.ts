import type { SourceFile } from '../project.js';
import type { Location } from '../types.js';
import { replaySql } from './sql-replay.js';

/**
 * A policy that lets users update their own row, on a table that also holds what they are allowed to do or have paid
 * for. Row Level Security picks rows, not columns, so "using (auth.uid() = id)" lets a user set their own role.
 */

export interface Escalation {
  name: string;
  table: string;
  columns: string[];
  loc: Location;
}

const PRIVILEGED = ['role', 'is_admin', 'plan', 'credits'];
/** Tables where "user_id = auth.uid()" means "my account". On others a "role" or "plan" is usually just data. */
const ACCOUNT_TABLE =
  /^(?:.*_)?(?:profiles?|users?|accounts?|members?|memberships?|subscriptions?|credits?|billing|wallets?)$/;

const UID = String.raw`(?:\(\s*select\s+auth\.uid\(\s*\)(?:\s+as\s+\w+)?\s*\)|auth\.uid\(\s*\))(?:\s*::\s*text)?`;
const column = (name: string) => String.raw`(?:(?:public\s*\.\s*)?"?\w+"?\s*\.\s*)?"?${name}"?(?:\s*::\s*text)?`;
const owns = (name: string) =>
  new RegExp(`(?:^|[\\s(])(?:${UID}\\s*=\\s*${column(name)}|${column(name)}\\s*=\\s*${UID})(?=$|[\\s)])`, 'i');
const OWNS_ID = owns('id');
const OWNS_USER_ID = owns('user_id');

/** The condition without its subqueries: "exists (select 1 from admins where id = auth.uid())" is not an own-row rule. */
function withoutSubqueries(condition: string): string {
  let out = '';
  let depth = 0;
  let skipFrom = -1;
  for (let i = 0; i < condition.length; i++) {
    const c = condition[i];
    if (c === '(') {
      depth++;
      if (skipFrom < 0 && /^\(\s*select\b[\s\S]*\bfrom\b/i.test(condition.slice(i, groupEnd(condition, i))))
        skipFrom = depth;
    }
    if (skipFrom < 0) out += c;
    if (c === ')' && depth-- === skipFrom) skipFrom = -1;
  }
  return out;
}

function groupEnd(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i + 1;
  }
  return text.length;
}

const NAME = String.raw`(?:"?public"?\s*\.\s*)?"?(\w+)"?`;
const CREATE_TABLE = new RegExp(String.raw`\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?${NAME}\s*\(`, 'gi');
const ALTER_TABLE = new RegExp(
  String.raw`\balter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?${NAME}\s+([^;]{1,2000})`,
  'gi',
);
const BEFORE_UPDATE = new RegExp(
  String.raw`\bcreate\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+"?\w+"?\s+before\s+[^;]{0,200}?\bupdate\b[^;]{0,300}?\bon\s+${NAME}([^;]{0,400})`,
  'gi',
);

/** The privileged columns of each table that has any. */
function privilegedColumns(sql: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const of = (table: string) => {
    const key = table.toLowerCase();
    let set = out.get(key);
    if (!set) out.set(key, (set = new Set()));
    return set;
  };
  for (const m of sql.matchAll(CREATE_TABLE)) {
    let depth = 1;
    let part = '';
    const parts: string[] = [];
    for (let i = m.index + m[0].length; i < sql.length && i < m.index + 50_000; i++) {
      const c = sql[i]!;
      if (c === '(') depth++;
      else if (c === ')' && --depth === 0) break;
      if (c === ',' && depth === 1) {
        parts.push(part);
        part = '';
      } else part += c;
    }
    parts.push(part);
    for (const p of parts) {
      const col = /^\s*"?(\w+)"?\s+\S/.exec(p)?.[1]?.toLowerCase();
      if (col && PRIVILEGED.includes(col)) of(m[1]!).add(col);
    }
  }
  for (const m of sql.matchAll(ALTER_TABLE)) {
    for (const c of m[2]!.matchAll(
      /\b(add|drop)\s+(?:column\s+)?(?:if\s+(?:not\s+)?exists\s+)?"?(role|is_admin|plan|credits)"?(?=[\s,]|$)/gi,
    )) {
      if (c[1]!.toLowerCase() === 'add') of(m[1]!).add(c[2]!.toLowerCase());
      else of(m[1]!).delete(c[2]!.toLowerCase());
    }
  }
  return out;
}

/** Tables where something in the SQL may limit what an update can change: a revoke, or a BEFORE UPDATE trigger. */
function guardedTables(sql: string): Set<string> {
  const out = new Set<string>();
  for (const m of sql.matchAll(
    /\brevoke\s+(?:all(?:\s+privileges)?|[^;]{0,120}?\bupdate\b[^;]{0,120}?)\s+on\s+(?:table\s+)?([^;]{1,300}?)\s+from\s+([^;]{1,200})/gi,
  )) {
    if (!/\bauthenticated\b/i.test(m[2]!)) continue;
    for (const t of m[1]!.split(','))
      out.add(
        t
          .replace(/"/g, '')
          .replace(/^\s*public\s*\./i, '')
          .trim()
          .toLowerCase(),
      );
  }
  for (const m of sql.matchAll(BEFORE_UPDATE)) {
    // The usual "set updated_at = now()" trigger stops nothing.
    if (/updated?_?at|moddatetime|timestamp/i.test(m[0])) continue;
    out.add(m[1]!.toLowerCase());
  }
  return out;
}

export function selfEscalations(files: SourceFile[]): Escalation[] {
  const sql = files.map((f) => f.content.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, ' ')).join('\n;\n');
  const columns = privilegedColumns(sql);
  if (!columns.size) return [];
  const guarded = guardedTables(sql);
  const replay = replaySql(files);
  const out: Escalation[] = [];
  const seen = new Set<string>();
  for (const p of replay.policies) {
    if (p.schema !== 'public' || p.restrictive || (p.command !== 'update' && p.command !== 'all')) continue;
    if (p.roles.length && p.roles.every((r) => r === 'service_role')) continue;
    if (!replay.rls.has(p.table) || seen.has(p.table) || guarded.has(p.table)) continue;
    const found = columns.get(p.table);
    if (!found?.size) continue;
    const condition = withoutSubqueries(p.using ?? p.check ?? '');
    if (!condition) continue;
    if (!(OWNS_ID.test(condition) || (ACCOUNT_TABLE.test(p.table) && OWNS_USER_ID.test(condition)))) continue;
    // A WITH CHECK that says something about the column is taken to protect it.
    const open = [...found].filter((c) => !new RegExp(`\\b${c}\\b`, 'i').test(p.check ?? '')).sort();
    if (!open.length) continue;
    // A restrictive policy for updates may be what protects the column.
    if (replay.policies.some((o) => o.restrictive && o.table === p.table && /^(?:update|all)$/.test(o.command)))
      continue;
    seen.add(p.table);
    out.push({ name: p.name, table: p.table, columns: open, loc: p.loc });
  }
  return out;
}
