import type { ProjectContext, SourceFile } from '../project.js';
import type { Location } from '../types.js';
import { lineAt } from '../util.js';
import { appCode, at } from './common.js';
import { openness, replaySql } from './sql-replay.js';

/** A Supabase Storage bucket that is set to public somewhere in the repo. */
export interface PublicBucket {
  name: string;
  loc: Location;
}

/**
 * A policy on storage.objects that lets signed-out visitors change files, or lets any
 * signed-in user replace or delete every file, with no owner check.
 */
export interface OpenStoragePolicy {
  name: string;
  /** Buckets the policy names (empty when it covers every bucket). */
  buckets: string[];
  /** True when the policy only allows uploads (insert), not replacing or deleting files. */
  insertOnly: boolean;
  /** True when the policy is limited to signed-in users (they can still change everyone's files). */
  signedIn: boolean;
  loc: Location;
}

/**
 * Bucket names that suggest files people expect to stay private. A public bucket serves every
 * file to anyone who has (or guesses) its URL, so these get a warning instead of a checklist item.
 */
export const PRIVATE_BUCKET_NAME =
  /private|invoice|receipt|document|contract|statement|passport|licen[cs]e|id[-_]?cards?|kyc|identit|verification|medical|health|resume|payslip|payroll|tax|bank|backup|export|attachment/i;

/** Remove SQL comments but keep line numbers the same. */
function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/--[^\n]*/g, '');
}

/** Split on commas that are not inside quotes, parentheses or brackets. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "'") {
        // '' is an escaped quote inside a string
        if (text[i + 1] === "'") i++;
        else quote = false;
      }
    } else if (c === "'") quote = true;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

/** The top-level "( ... )" groups in a VALUES list. */
function tuples(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = false;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "'") {
        // '' is an escaped quote inside a string
        if (text[i + 1] === "'") i++;
        else quote = false;
      }
    } else if (c === "'") quote = true;
    else if (c === '(') {
      if (depth === 0) start = i + 1;
      depth++;
    } else if (c === ')') {
      depth--;
      if (depth === 0 && start >= 0) out.push(text.slice(start, i));
    }
  }
  return out;
}

const unquote = (v: string) =>
  v
    .replace(/::\w+$/, '')
    .replace(/^'(.*)'$/s, '$1')
    .trim();

/**
 * Is this policy condition open to anyone? "true" (or a tautology, or only "is signed in"), or only a bucket check
 * like "bucket_id = 'avatars'", says nothing about whose file it is.
 */
function openCondition(cond: string): { open: boolean; signedIn: boolean; buckets: string[] } {
  let c = cond.trim();
  while (/^\(([\s\S]*)\)$/.test(c)) c = c.slice(1, -1).trim();
  const whole = openness(cond);
  if (whole) return { open: true, signedIn: whole === 'signed-in', buckets: [] };
  const buckets: string[] = [];
  let signedIn = false;
  for (const raw of c.split(/\s+and\s+/i)) {
    let p = raw.trim();
    while (/^\(([\s\S]*)\)$/.test(p)) p = p.slice(1, -1).trim();
    const m = /^bucket_id\s*=\s*'([^']+)'(?:::text)?$/i.exec(p);
    if (m) {
      buckets.push(m[1]!);
      continue;
    }
    const part = openness(raw);
    if (!part) return { open: false, signedIn: false, buckets: [] };
    signedIn ||= part === 'signed-in';
  }
  return { open: true, signedIn, buckets };
}

/** create policy "..." on storage.objects for insert to anon with check (bucket_id = 'avatars'); */
function openStoragePolicies(files: SourceFile[]): OpenStoragePolicy[] {
  const out: OpenStoragePolicy[] = [];
  for (const p of replaySql(files).policies) {
    if (p.schema !== 'storage' || p.table !== 'objects' || p.restrictive) continue;
    if (p.command === 'select') continue; // reading files is what a public bucket is for; covered by the bucket item
    const conds = [p.using, p.check].filter((c): c is string => c !== null);
    if (!conds.length) continue;
    const checks = conds.map(openCondition);
    if (!checks.every((c) => c.open)) continue;
    // No "to ..." clause means the policy applies to everyone, signed out too.
    const bySignIn = checks.every((c) => c.signedIn);
    const toEveryone = !bySignIn && (!p.roles.length || p.roles.some((r) => r === 'anon' || r === 'public'));
    const signedIn = !toEveryone && (bySignIn || p.roles.includes('authenticated'));
    if (!toEveryone && !signedIn) continue;
    // Signed-in users uploading files is normal; replacing or deleting everyone's files is not.
    if (signedIn && p.command === 'insert') continue;
    out.push({
      name: p.name,
      buckets: [...new Set(checks.flatMap((c) => c.buckets))],
      insertOnly: p.command === 'insert',
      signedIn,
      loc: p.loc,
    });
  }
  return out;
}

function analyzeSql(file: SourceFile, buckets: PublicBucket[]): void {
  const sql = stripSqlComments(file.content);
  let m: RegExpExecArray | null;

  // insert into storage.buckets (id, name, public) values ('avatars', 'avatars', true), (...);
  const insertRe = /insert\s+into\s+"?storage"?\s*\.\s*"?buckets"?\s*\(([^)]*)\)\s*values\s*([\s\S]*?);/gi;
  while ((m = insertRe.exec(sql))) {
    const cols = m[1]!.split(',').map((c) => c.replace(/"/g, '').trim().toLowerCase());
    const pub = cols.indexOf('public');
    if (pub < 0) continue;
    const nameCol = cols.indexOf('name') >= 0 ? cols.indexOf('name') : cols.indexOf('id');
    const values = m[2]!.replace(/\bon\s+conflict[\s\S]*$/i, '');
    for (const tuple of tuples(values)) {
      const vals = splitTopLevel(tuple);
      if (!/^true$/i.test(unquote(vals[pub] ?? ''))) continue;
      buckets.push({
        name: nameCol >= 0 ? unquote(vals[nameCol] ?? '') : 'bucket',
        loc: { file: file.path, line: lineAt(sql, m.index) },
      });
    }
  }

  // update storage.buckets set public = true where id = 'avatars';
  const updateRe =
    /update\s+"?storage"?\s*\.\s*"?buckets"?\s+set\s+[^;]*?\bpublic\s*=\s*true\b[^;]*?where\s+(?:id|name)\s*=\s*'([^']+)'/gi;
  while ((m = updateRe.exec(sql))) {
    buckets.push({ name: m[1]!, loc: { file: file.path, line: lineAt(sql, m.index) } });
  }
}

/** [storage.buckets.avatars] ... public = true in supabase/config.toml */
function analyzeConfig(file: SourceFile, buckets: PublicBucket[]): void {
  // [ \t]* rather than \s*: with the m flag, \s* runs across every following newline from each line start.
  const re = /^[ \t]*\[storage\.buckets\.([\w-]+)\][ \t]*$([\s\S]*?)(?=^[ \t]*\[|(?![\s\S]))/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(file.content))) {
    const pub = /^[ \t]*public[ \t]*=[ \t]*true\b/m.exec(m[2]!);
    if (!pub) continue;
    buckets.push({ name: m[1]!, loc: { file: file.path, line: lineAt(file.content, m.index + m[0].indexOf('[')) } });
  }
}

/** supabase.storage.createBucket('avatars', { public: true }) and updateBucket(...) in app code. */
const CODE_BUCKET = /\.(?:createBucket|updateBucket)\s*\(\s*(["'`])([^"'`]+)\1\s*,\s*\{[^}]*\bpublic\s*:\s*true\b/g;

/** Does the app use Supabase Storage at all? */
const USES_STORAGE = /\.storage\s*\.\s*(?:from|createBucket|updateBucket|listBuckets|getBucket)\s*\(/;

export function analyzeStorage(ctx: ProjectContext) {
  const buckets: PublicBucket[] = [];
  const policies = openStoragePolicies(ctx.files);
  for (const f of ctx.files) {
    const lower = f.path.toLowerCase();
    if (lower.endsWith('.sql')) analyzeSql(f, buckets);
    else if (/(^|\/)supabase\/config\.toml$/.test(lower)) analyzeConfig(f, buckets);
  }
  for (const m of ctx.findCode(CODE_BUCKET, appCode, 20)) buckets.push({ name: m.match[2]!, loc: at(m) });

  // One entry per bucket name (the first place it is made public).
  const seen = new Set<string>();
  const unique = buckets.filter((b) => !seen.has(b.name) && seen.add(b.name));
  const usesStorage =
    unique.length > 0 ||
    policies.length > 0 ||
    ctx.findCode(USES_STORAGE, appCode, 1).length > 0 ||
    ctx.files.some(
      (f) => f.path.toLowerCase().endsWith('.sql') && /storage\s*\.\s*(?:buckets|objects)/i.test(f.content),
    );
  return { buckets: unique, policies, usesStorage };
}
