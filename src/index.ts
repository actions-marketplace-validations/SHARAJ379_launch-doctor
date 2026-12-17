import { DEPENDENCY_IDS, dependencyCheck } from './deps-online.js';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  applyBaseline,
  assignRefs,
  BASELINE_FILE,
  findingRef,
  fingerprint,
  lineContext,
  readBaseline,
} from './baseline.js';
import { accessCheck } from './checks/access.js';
import { costsCheck } from './checks/costs.js';
import { databaseCheck } from './checks/database.js';
import { emailCheck } from './checks/email.js';
import { firstImpressionsCheck } from './checks/first-impressions.js';
import { legalCheck } from './checks/legal.js';
import { monitoringCheck } from './checks/monitoring.js';
import { paymentsCheck } from './checks/payments.js';
import { secretsCheck } from './checks/secrets.js';
import {
  CLEAN_VERDICT,
  GRADE_GROUPS,
  groupGrade,
  overall,
  RULES_NOT_SEEN,
  RULES_NOT_SEEN_NOTE,
  scoreCategory,
  toGrade,
  TOO_LITTLE_VERDICT,
} from './grade.js';
import { scanHistory } from './history.js';
import { gitMissingReason } from './programs.js';
import { groupNotRead, NOT_ALL_READ_VERDICT, READ_ONLY_SUFFIX } from './not-read.js';
import { ProjectContext, isCodeFile } from './project.js';
import { unsupportedLanguage } from './prompt.js';
import { sanitizeReport } from './sanitize.js';
import type { CategoryResult, Check, CheckOutput, Finding, Options, Report } from './types.js';
import { plural } from './util.js';
import { version } from './version.js';

function notRun(note: string): CheckOutput {
  return { applicable: false, note, findings: [], passed: [], manual: [] };
}

export const CHECKS: Check[] = [
  secretsCheck,
  databaseCheck,
  accessCheck,
  paymentsCheck,
  costsCheck,
  emailCheck,
  monitoringCheck,
  legalCheck,
  firstImpressionsCheck,
];

const INLINE_IGNORE = /(?:\/\/|#|\/\*|<!--|--)\s*launch-doctor-ignore\s+([a-z0-9-]+(?:\s*,\s*[a-z0-9-]+)*)/g;

/** Is there a launch-doctor-ignore comment for this finding on its line or the line just above? */
export function isInlineIgnored(ctx: ProjectContext, f: Finding): boolean {
  const loc = f.location;
  if (!loc?.line) return false;
  const file = ctx.anyFile(loc.file);
  if (!file) return false;
  const lines = file.content.split(/\r?\n/);
  for (const lineNo of [loc.line, loc.line - 1]) {
    const text = lines[lineNo - 1];
    if (!text) continue;
    // With --config-from, a comment on a line added since that ref is not trusted (a pull request could add it).
    if (ctx.addedSinceConfigRef(loc.file, lineNo)) continue;
    for (const m of text.matchAll(INLINE_IGNORE)) {
      if (m[1]!.split(/\s*,\s*/).includes(f.id)) return true;
    }
  }
  return false;
}

/** Category ids accepted by --only / --skip. */
export const CATEGORY_IDS = (): string[] => CHECKS.map((c) => c.id);

/** The categories a run with these only / skip lists would check. Empty means there is nothing to check. */
export function categoriesLeft(only?: readonly string[], skip?: readonly string[]): string[] {
  return CATEGORY_IDS().filter((id) => (!only || only.includes(id)) && !skip?.includes(id));
}

/** Why a run with no category left is refused (CLI exit 2, MCP tool error, library throw). */
export const NO_CATEGORY_LEFT =
  'Nothing to check: the categories chosen with only and skip leave none to run, so there would be no grade. Choose at least one category that skip does not remove.';

/** The verdict of a scan that only reported on some files (--changed, --staged, MCP rescan). */
export function partialVerdict(files: number): string {
  return files
    ? `Only ${plural(files, 'changed file')} checked: this is not a grade for the whole project`
    : 'No changed files to check: this is not a grade for the whole project';
}

/** The verdict of a project in a language that is not read. */
function otherLanguageVerdict(found: { language: string; marker: string }): string {
  return `Not graded: this looks like a ${found.language} project (${found.marker}), and the checks are written for JavaScript, TypeScript and Python apps`;
}

export async function runDoctor(root: string, options: Options = {}): Promise<Report> {
  const unknown = [...(options.only ?? []), ...(options.skip ?? [])].filter((id) => !CATEGORY_IDS().includes(id));
  if (unknown.length)
    throw new Error(`Unknown category: ${unknown.join(', ')}. Use one of: ${CATEGORY_IDS().join(', ')}`);
  if (!categoriesLeft(options.only, options.skip).length) throw new Error(NO_CATEGORY_LEFT);
  // The same check and message as the CLI: a mistyped folder must never come back as an empty, perfect report.
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`Folder not found: ${resolve(root)}`);
  // Reporting on a few files is for quick checks, so it never waits for DNS.
  if (options.onlyFiles) options = { ...options, offline: true };
  const only = options.onlyFiles ? new Set(options.onlyFiles) : null;
  await options.checkpoint?.();
  const ctx = new ProjectContext(root, options);
  const categories: CategoryResult[] = [];
  let ignored = 0;
  /** Findings that an ignore file or comment hid, kept only to report their refs (Options.reportSilenced). */
  const silenced: Finding[] = [];

  let historyCut: string | undefined;
  for (const check of CHECKS) {
    const wanted = (!options.only || options.only.includes(check.id)) && !options.skip?.includes(check.id);
    if (!wanted) {
      categories.push({
        ...notRun('skipped'),
        id: check.id,
        name: check.name,
        weight: check.weight,
        skipped: true,
        score: null,
        grade: null,
      });
      continue;
    }
    await options.checkpoint?.();
    options.onProgress?.(check.name);
    let out: CheckOutput;
    try {
      out = await check.run(ctx);
    } catch (err) {
      out = notRun(`This check crashed: ${(err as Error).message}`);
    }
    // Opt-in: keys that were removed from the code but are still in old commits.
    if (check.id === 'secrets' && options.history && out.applicable) {
      const noGit = ctx.gitRoot ? null : gitMissingReason(ctx.root);
      if (noGit) {
        historyCut = `Git history not checked: ${noGit}.`;
      } else if (!ctx.gitRoot) {
        out.passed.push('Git history not checked (this folder is not a git repo)');
      } else {
        const history = await scanHistory(ctx, options.history.depth);
        out.findings.push(...history.findings);
        // A scan that was cut short has not looked everywhere, so it never says that no keys were found.
        if (history.unread) historyCut = "Git history not checked (this repository's settings make git unsafe to run).";
        else if (history.shallow) {
          historyCut = `This is a shallow clone, so git history holds only the newest ${plural(history.commitsScanned, 'commit')}: older commits were not checked for keys. Run "git fetch --unshallow" and scan again.`;
        } else if (history.truncated) {
          historyCut = `The git history scan stopped early because the history is very large: only the newest ${plural(history.commitsScanned, 'commit')} were checked, some only in part. Older commits were not checked for keys.`;
        } else if (!history.findings.length) {
          out.passed.push(
            `No removed keys found in the last ${plural(history.commitsScanned, 'commit')} of git history`,
          );
        }
      }
    }
    // Applies, but nothing was verified: no problem and no pass, or the DNS lookup that email rests on never ran.
    const unchecked =
      !only &&
      out.applicable &&
      !out.findings.length &&
      (!out.passed.length ||
        (check.id === 'email' && out.manual.some((m) => m.id === 'email-dns')) ||
        // A pass about migrations says nothing about who can read the tables.
        (check.id === 'database' && out.manual.some((m) => RULES_NOT_SEEN.has(m.id))));
    // Noted before ignores are applied: it is what caps the grade, and silencing the reminder must not lift that.
    const rulesNotSeen = !only && check.id === 'database' && out.manual.some((m) => RULES_NOT_SEEN.has(m.id));
    if (rulesNotSeen) out = { ...out, note: RULES_NOT_SEEN_NOTE };
    const outside = only ? out.findings.filter((f) => !f.location || !only.has(f.location.file)).length : 0;
    // Reporting on some files only: keep findings in those files. "Passed" lines and the checklist describe
    // the whole project, so they would mislead here.
    if (only) {
      out = {
        ...out,
        findings: out.findings.filter((f) => f.location && only.has(f.location.file)),
        manual: [],
        passed: [],
      };
    }
    // Inline: a "launch-doctor-ignore <id>" comment on the finding's line or the line above.
    const inline = out.findings.filter((f) => isInlineIgnored(ctx, f));
    if (inline.length) {
      out = { ...out, findings: out.findings.filter((f) => !inline.includes(f)) };
      ignored += inline.length;
      if (options.reportSilenced) silenced.push(...inline);
    }
    if (ctx.ignoredIds.size) {
      if (options.reportSilenced) silenced.push(...out.findings.filter((f) => ctx.ignoredIds.has(f.id)));
      const before = out.findings.length + out.manual.length;
      out = {
        ...out,
        findings: out.findings.filter((f) => !ctx.ignoredIds.has(f.id)),
        manual: out.manual.filter((m) => !ctx.ignoredIds.has(m.id)),
      };
      ignored += before - out.findings.length - out.manual.length;
    }
    const score = out.applicable && !unchecked ? scoreCategory(out) : null;
    categories.push({
      ...out,
      id: check.id,
      name: check.name,
      weight: check.weight,
      score,
      grade: score === null ? null : toGrade(score),
      ...(unchecked ? { notChecked: true as const } : {}),
      ...(outside ? { outside } : {}),
    });
  }

  // Opt-in (--online): the only check that sends anything about the project. Not for a partial report.
  if (options.online && !options.only && !options.onlyFiles && !options.skip?.includes('dependencies')) {
    await options.checkpoint?.();
    options.onProgress?.('Dependencies');
    let out: CheckOutput;
    try {
      out = await dependencyCheck(ctx, options.onlineFetch);
    } catch (err) {
      out = notRun(`This check crashed: ${(err as Error).message}`);
    }
    const failed = out.manual.some((m) => m.id === 'dependencies-not-checked');
    if (ctx.ignoredIds.size) out = { ...out, findings: out.findings.filter((f) => !ctx.ignoredIds.has(f.id)) };
    const unchecked = out.applicable && (failed || (!out.findings.length && !out.passed.length));
    const score = out.applicable && !unchecked ? scoreCategory(out) : null;
    categories.push({
      ...out,
      id: 'dependencies',
      name: 'Dependencies',
      weight: 2,
      score,
      grade: score === null ? null : toGrade(score),
      ...(unchecked ? { notChecked: true as const } : {}),
    });
  }

  for (const c of categories) for (const f of c.findings) f.fingerprint = fingerprint(ctx, f);
  assignRefs(
    categories.flatMap((c) => c.findings),
    (f) => lineContext(ctx, f),
  );

  const silencedRefs = [
    ...new Set(silenced.map((f) => findingRef(f.id, f.location?.file ?? '', lineContext(ctx, f)))),
  ].slice(0, 2000);
  // A folder with next to no code: nothing found there says nothing about an app.
  const tooLittle =
    !options.onlyFiles &&
    !options.only?.length &&
    !categories.some((c) => c.findings.length) &&
    ctx.files.filter(isCodeFile).length < 3;
  ctx.noteVanished();
  // A project in a language whose code is not read: a grade would be about the few other files in it.
  const otherLanguage = options.onlyFiles ? null : unsupportedLanguage(ctx.root, { stack: ctx.stack(), categories });
  if (tooLittle || otherLanguage) {
    for (const c of categories) {
      if (!c.applicable) continue;
      c.notChecked = true;
      c.score = null;
      c.grade = null;
      // Nothing passes in a project whose code was not read.
      if (otherLanguage || ctx.notRead.some((n) => n.reason === 'language')) c.passed = [];
    }
  }
  const baseline =
    options.baseline !== false ? readBaseline(ctx.root, options.configFrom) : { set: null, damaged: false };
  if (baseline.damaged) ctx.notRead.push({ reason: 'damaged', path: BASELINE_FILE });
  // A report on some files only lists what it could not read among those files.
  const notRead = groupNotRead(only ? ctx.notRead.filter((n) => only.has(n.path)) : ctx.notRead);
  // No "passed" line may read as a statement about code that was not read.
  if (notRead.length) {
    for (const c of categories)
      c.passed = c.passed.map((p) => (/git history/i.test(p) ? p : `${p}${READ_ONLY_SUFFIX}`));
  }
  const summary = overall(categories);
  if (notRead.length && summary.verdict === CLEAN_VERDICT) summary.verdict = NOT_ALL_READ_VERDICT;
  const ungraded = !options.onlyFiles && !categories.some((c) => c.score !== null) && !summary.counts.critical;
  const knownIds = new Set([...CHECKS.flatMap((c) => c.ids), ...DEPENDENCY_IDS]);
  const unknownIgnoreIds = [...ctx.ignoredIds].filter((id) => !knownIds.has(id)).sort();
  const gitSkipped = options.useGit === false ? null : gitMissingReason(ctx.root);
  const report: Report = {
    tool: 'launch-doctor',
    version: version(),
    root: ctx.root,
    projectName: ctx.name,
    stack: ctx.stack(),
    filesScanned: ctx.files.length,
    truncated: ctx.truncated,
    ...(ctx.byteLimitReached ? { byteLimitReached: true as const } : {}),
    ...(historyCut ? { historyCut } : {}),
    ...(gitSkipped ? { gitSkipped } : {}),
    ignored,
    unknownIgnoreIds,
    ...(ctx.ignoreLinesSkipped ? { ignoreLinesSkipped: ctx.ignoreLinesSkipped } : {}),
    ...(ctx.nestedRepos.length ? { nestedRepos: ctx.nestedRepos } : {}),
    ...(notRead.length ? { notRead } : {}),
    coverage: ctx.coverage(),
    ...(options.probe ? { probed: options.probe.slice(0, 20).map((path) => ({ path, ...ctx.readStatus(path) })) } : {}),
    ...(options.reportSilenced ? { silenced: silencedRefs } : {}),
    ...(options.onlyFiles ? { partial: { files: options.onlyFiles } } : {}),
    ...summary,
    ...(ungraded
      ? {
          ungraded: true as const,
          grade: null,
          score: null,
          verdict: otherLanguage ? otherLanguageVerdict(otherLanguage) : TOO_LITTLE_VERDICT,
        }
      : {}),
    ...(ungraded && otherLanguage ? { otherLanguage } : {}),
    // A scan of only some files grades those files, not the project, so its verdict never reads as the project's.
    ...(options.onlyFiles ? { verdict: partialVerdict(options.onlyFiles.length) } : {}),
    grades: ungraded
      ? { security: { score: null, grade: null }, launch: { score: null, grade: null } }
      : {
          security: groupGrade(categories, GRADE_GROUPS.security),
          launch: groupGrade(categories, GRADE_GROUPS.launch),
        },
    categories,
    generatedAt: new Date().toISOString(),
  };

  if (baseline.set) applyBaseline(report, baseline.set);
  // Text from the scanned files (names, paths) can hold terminal escape sequences; none reach any output.
  return sanitizeReport(report);
}

export { renderFixes } from './fixes.js';
export { postPrFeedback, prContextFromEnv, renderPrComment } from './github.js';
export { ProjectContext } from './project.js';
export { renderReport } from './report.js';
export type * from './types.js';
