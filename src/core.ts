import { gitMissingReason } from './programs.js';
/**
 * The shared core behind the CLI and the MCP server: scan, rescan, look up a finding, its fix prompt and the grade
 * history. Both wrappers only parse arguments and format output; everything they do with a project goes through here,
 * so the two can't drift apart.
 */
import { existsSync, rmSync, statSync } from 'node:fs';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { type ChangeMode, changedFiles } from './changed.js';
import { createDemoProject } from './demo.js';
import { explainRule, type RuleExplanation } from './explanations.js';
import { orderedFindings } from './fixes.js';
import { notReadLines } from './not-read.js';
import { type GradeEntry, loadGrades } from './grades.js';
import { DEFAULT_HISTORY_DEPTH } from './history.js';
import { runDoctor } from './index.js';
import type { Finding, Options, Report } from './types.js';

export {
  DEFAULT_LIMIT,
  type FindingsFilter,
  FindingsListError,
  type FindingsPage,
  listFindings,
  MAX_LIMIT,
  normalizePrefix,
} from './findings-list.js';
export { type CoverageCategory, type CoverageReport, coverageReport } from './coverage.js';
export {
  type VerifiedFinding,
  type VerifyInput,
  type VerifyResult,
  type VerifyStatus,
  verifyFinding,
} from './verify.js';
export { type Effort, type FixPlan, type FixPlanOptions, fixPlan, type PlanTask, type TaskKind } from './fix-plan.js';
export { type GradeCap, type GradePath, type GradeScope, type GradeTarget, gradePath } from './grade-path.js';
export { type BaselineEntryInfo, loadBaselineEntries } from './baseline.js';
export {
  type CompareBase,
  type CompareItem,
  type CompareResult,
  type CompareSince,
  type CompareState,
  compareRecorded,
  compareScans,
  sessionStart,
} from './compare.js';
export {
  closeText,
  describeCall,
  errorNext,
  gradePathNext,
  isNextStep,
  type Left,
  leftOf,
  type NextStep,
  nextFor,
  planNext,
  tidy,
  verifyNext,
} from './next-step.js';

/** A problem the caller should explain to the user (not a crash). */
export class CoreError extends Error {
  constructor(
    readonly kind: 'not-found' | 'not-git' | 'usage',
    message: string,
  ) {
    super(message);
  }
}

export interface ScanRequest {
  /** Project folder (resolved against the current folder). */
  root: string;
  offline?: boolean;
  /** Also check dependencies against OSV.dev and npm (sends package names and versions). */
  online?: boolean;
  domain?: string;
  only?: string[];
  skip?: string[];
  /** Read this many commits of git history for removed keys (true = the default depth). */
  history?: number | boolean;
  /** Use .launchdoctor-baseline.json (default true). */
  baseline?: boolean;
  configFrom?: string;
  /** Report only on these files (relative paths with "/"). */
  onlyFiles?: string[];
  onProgress?: (step: string) => void;
  /** Awaited before the file walk and before each category (see Options.checkpoint). */
  checkpoint?: () => Promise<void> | void;
  /** Ask whether the scan read these paths (see Options.probe). */
  probe?: string[];
  /** Also list the refs of findings that were silenced (see Options.reportSilenced). */
  reportSilenced?: boolean;
}

/** The folder, resolved, or a CoreError when it isn't a folder. */
export function projectRoot(path: string, cwd = process.cwd()): string {
  const root = resolve(cwd, path);
  if (existsSync(root) && !statSync(root).isDirectory())
    throw new CoreError('not-found', `${root} is a file, not a folder: give the folder that contains it`);
  if (!existsSync(root)) {
    const word = basename(root);
    const hint = word === 'version' || word === 'help' ? ` Did you mean --${word}?` : '';
    throw new CoreError('not-found', `Folder not found: ${root}.${hint}`);
  }
  return root;
}

/** Scan a project folder. A folder with no project files gives a report with filesScanned 0; callers explain it. */
export async function scan(req: ScanRequest): Promise<Report> {
  const root = projectRoot(req.root);
  const depth = req.history === true ? DEFAULT_HISTORY_DEPTH : typeof req.history === 'number' ? req.history : 0;
  const options: Options = {
    offline: req.offline,
    online: req.online,
    domain: req.domain,
    only: req.only,
    skip: req.skip,
    baseline: req.baseline,
    configFrom: req.configFrom,
    onlyFiles: req.onlyFiles,
    onProgress: req.onProgress,
    checkpoint: req.checkpoint,
    probe: req.probe,
    reportSilenced: req.reportSilenced,
    ...(depth ? { history: { depth } } : {}),
  };
  return runDoctor(root, options);
}

/** Run `fn` on a fresh copy of the built-in demo project, and always remove the copy afterwards. */
export async function withDemo<T>(fn: (root: string) => Promise<T>, onCreate?: (root: string) => void): Promise<T> {
  const root = createDemoProject();
  onCreate?.(root);
  try {
    return await fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** Files changed since the last commit (`changed`) or staged (`staged`), the --changed / --staged logic. */
export function changedPaths(root: string, mode: ChangeMode): string[] {
  const files = changedFiles(root, mode);
  if (!files) {
    const noGit = gitMissingReason(root);
    throw new CoreError(
      'not-git',
      noGit ? `--${mode} was skipped: ${noGit}` : `--${mode} needs a folder inside a git repository`,
    );
  }
  return files;
}

export interface RescanRequest extends Omit<ScanRequest, 'onlyFiles'> {
  /** Report on these files. */
  paths?: string[];
  /** Report on the files of these findings (refs from an earlier scan of the same project). */
  refs?: string[];
  /** The earlier report the refs come from. Without it, refs are looked up in a fresh full scan. */
  previous?: Report;
}

/**
 * Check again after a fix: only the given files, the files of the given findings, or (with neither) the files changed
 * since the last commit, exactly like --changed. The whole project is still read, so checks across files keep working.
 */
export async function rescan(req: RescanRequest): Promise<{ report: Report; files: string[]; fixed: string[] }> {
  const root = projectRoot(req.root);
  let files: string[];
  let wanted: string[] = [];
  if (req.refs?.length) {
    const before = req.previous ?? (await scan({ ...req, root }));
    const found = req.refs.map((r) => findFinding(before, r));
    const unknown = req.refs.filter((_, i) => !found[i]);
    if (unknown.length) throw new CoreError('usage', `Unknown finding id: ${unknown.join(', ')}. Run a scan first.`);
    wanted = req.refs;
    files = [...new Set(found.map((f) => f!.location?.file).filter((f): f is string => Boolean(f)))];
    if (!files.length) {
      throw new CoreError(
        'usage',
        'Those findings are about the whole project, not one file: run a full scan instead.',
      );
    }
  } else if (req.paths?.length) {
    files = req.paths.map((p) => normalizeRelative(root, p));
  } else {
    files = changedPaths(root, 'changed');
  }
  const report = await scan({ ...req, root, onlyFiles: files });
  const still = new Set(report.categories.flatMap((c) => c.findings.map((f) => f.ref)));
  return { report, files, fixed: wanted.filter((r) => !still.has(r)) };
}

/** A path inside the project, as a relative path with "/". Paths outside the project are refused. */
export function normalizeRelative(root: string, path: string): string {
  const rel = relative(root, resolve(root, path));
  if (!rel || rel.startsWith('..') || isAbsolute(rel))
    throw new CoreError('usage', `${path} is outside the project folder`);
  return rel.replace(/\\/g, '/');
}

/**
 * A finding by its stable ref ("3f9a1c2b"), or by its fix-prompt number ("2" or 2: the numbers in the report and in
 * LAUNCH_FIXES.md).
 */
export function findFinding(report: Report, key: string | number): Finding | null {
  const ordered = orderedFindings(report);
  const asNumber = typeof key === 'number' ? key : /^\d{1,4}$/.test(key.trim()) ? Number(key) : null;
  if (asNumber !== null) return ordered[asNumber - 1] ?? null;
  const ref = String(key).trim().toLowerCase();
  return ordered.find((f) => f.ref === ref) ?? null;
}

/** The fix-prompt number of a finding (1-based), as in LAUNCH_FIXES.md. */
export function promptNumber(report: Report, f: Finding): number {
  return orderedFindings(report).indexOf(f) + 1;
}

/** The recorded grade history, oldest first. */
export function gradeHistory(root: string): GradeEntry[] {
  return loadGrades(projectRoot(root));
}

/** Everything about one finding, for `explain` (CLI and MCP) and the report file. */
export interface FindingDetails {
  ref: string;
  /** Fix-prompt number, as in the report and LAUNCH_FIXES.md. */
  number: number;
  rule: string;
  severity: Finding['severity'];
  title: string;
  file?: string;
  line?: number;
  /** This finding's own explanation (with masked values only). */
  why: string;
  /** What the rule means in general, from src/explanations.ts. */
  explanation: RuleExplanation | null;
  rotate?: string;
  usage?: string;
  baseline: boolean;
}

export function findingDetails(report: Report, f: Finding): FindingDetails {
  return {
    ref: f.ref ?? '',
    number: promptNumber(report, f),
    rule: f.id,
    severity: f.severity,
    title: f.display?.title ?? f.title,
    ...(f.location?.file ? { file: f.location.file } : {}),
    ...(f.location?.line ? { line: f.location.line } : {}),
    why: f.why,
    explanation: explainRule(f.id),
    ...(f.display?.rotate ? { rotate: f.display.rotate } : {}),
    ...(f.display?.usage ? { usage: f.display.usage } : {}),
    baseline: Boolean(f.baseline),
  };
}

/**
 * What a scan did and did not look at, in plain sentences: limits that were hit, skipped and unused categories,
 * folders left out. Shown with MCP scan results, so the model doesn't read a clean result as "everything is fine".
 */
export function coverageNotes(report: Report): string[] {
  const notes: string[] = [];
  const unit = report.mode === 'live' ? 'request' : 'file';
  notes.push(`${report.filesScanned} ${unit}${report.filesScanned === 1 ? '' : 's'} checked.`);
  if (report.partial)
    notes.push(`Only ${report.partial.files.length} changed file(s) were reported on, not the whole project.`);
  if (report.truncated) notes.push('Very large project: only the first 20,000 files were checked.');
  if (report.byteLimitReached) notes.push('Only the first 128 MB of source files were read.');
  if (report.historyCut) notes.push(report.historyCut);
  if (report.gitSkipped) notes.push(`Checks that need git were skipped: ${report.gitSkipped}.`);
  const skipped = report.categories.filter((c) => c.skipped).map((c) => c.name);
  if (skipped.length) notes.push(`Skipped on request: ${skipped.join(', ')}.`);
  const unused = report.categories
    .filter((c) => !c.skipped && !c.applicable)
    .map((c) => `${c.name} (${c.note ?? 'not used'})`);
  if (unused.length) notes.push(`Not applicable: ${unused.join('; ')}.`);
  if (report.nestedRepos?.length)
    notes.push(
      `Left out ${report.nestedRepos.length} nested git repositor${report.nestedRepos.length === 1 ? 'y' : 'ies'}.`,
    );
  notes.push(...notReadLines(report));
  if (report.mode !== 'live') {
    notes.push(
      'Not checked from the code: dashboard settings (Supabase, Stripe, hosting), production environment variables, backups and real sign-ins.',
    );
  }
  return notes;
}
