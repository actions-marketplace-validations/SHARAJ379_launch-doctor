/**
 * Can a record of this model belong to one user at all? Asked only for the Express routes followed across files, so
 * that a product catalogue or a shared list of leads is not reported as "another user's data".
 */
import type { ProjectContext } from './project.js';

const OWNER_FIELD =
  /\b(?:user_?id|UserId|owner\w*|author\w*|created_?[bB]y\w*|posted_?[bB]y|(?:reporter|assignee|creator|sender|recipient|organi[sz]er|seller|buyer|member|patient|student|tenant)_?[iI]d|assigned_?[tT]o)\b|\bref\s*:\s*["']User["']|belongsTo\(\s*(?:\w+\.)?User\b/;
const MAX_DEPTH = 3;

const escapeRe = (s: string): string => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');

/** The text that declares `model`: a Mongoose or Sequelize file, a Prisma model or a CREATE TABLE. */
function declarationsOf(ctx: ProjectContext, model: string): string[] {
  const n = escapeRe(model);
  const singular = n.replace(/s$/i, '');
  const declares = new RegExp(
    `(?:\\.define|\\bmodel(?:<[^>]{0,100}>)?)\\s*\\(\\s*["'\`]${n}["'\`]|\\bclass\\s+${n}\\s+extends\\b|\\b${n}\\.init\\s*\\(`,
    'i',
  );
  const block = new RegExp(
    `(?:\\bmodel\\s+${singular}s?\\s*\\{|\\bCREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?["'\`]?${singular}s?["'\`]?\\s*\\()`,
    'i',
  );
  const out: string[] = [];
  for (const f of ctx.files) {
    if (!/\.(?:[cm]?[jt]s|sql|prisma)$/.test(f.path)) continue;
    const code = ctx.codeOf(f);
    if (declares.test(code)) out.push(code);
    else {
      const at = block.exec(code);
      if (at) out.push(code.slice(at.index, at.index + 1500).split(/\n\s*(?:\);|\})/)[0]!);
    }
  }
  return out;
}

/** True unless the model is declared here and neither it nor what it belongs to names an owner. */
export function canBeOwned(ctx: ProjectContext, model: string, seen = new Set<string>()): boolean {
  const name = model.toLowerCase().replace(/s$/, '');
  if (name === 'user' || name === 'account' || name === 'profile') return true;
  const declarations = declarationsOf(ctx, model);
  if (!declarations.length) return true; // not found: assume it can
  seen.add(name);
  const n = escapeRe(name);
  const parents = new Set<string>();
  for (const text of declarations) {
    if (OWNER_FIELD.test(text)) return true;
    for (const m of text.matchAll(/\bref\s*:\s*["'](\w+)["']|\bREFERENCES\s+["'`]?(\w+)|\b([a-z]\w*?)_?[iI]d\b/g))
      parents.add((m[1] ?? m[2] ?? m[3])!);
  }
  const associations = new RegExp(
    `\\b${n}s?\\.belongsTo\\(\\s*(?:\\w+\\.)?(\\w+)|\\b(\\w+)\\.has(?:Many|One)\\(\\s*(?:\\w+\\.)?${n}s?\\b`,
    'gi',
  );
  for (const f of ctx.files) {
    if (!/\.[cm]?[jt]s$/.test(f.path)) continue;
    for (const m of ctx.codeOf(f).matchAll(associations)) parents.add((m[1] ?? m[2])!);
  }
  if (seen.size > MAX_DEPTH) return false;
  return [...parents].some((p) => {
    const parent = p.toLowerCase().replace(/s$/, '');
    if (parent === name || seen.has(parent)) return false;
    if (parent === 'user') return true;
    const cap = p.charAt(0).toUpperCase() + p.slice(1);
    return declarationsOf(ctx, cap).length > 0 && canBeOwned(ctx, cap, seen);
  });
}
