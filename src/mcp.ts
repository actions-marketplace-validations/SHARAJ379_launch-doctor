import { realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { checkArgs, type ToolDef } from './args.js';
import { shortWhere } from './checks/common.js';
import {
  CoreError,
  type CompareItem,
  type CompareResult,
  type CompareSince,
  compareRecorded,
  compareScans,
  coverageNotes,
  coverageReport,
  findFinding,
  findingDetails,
  fixPlan,
  type GradeScope,
  gradeHistory,
  gradePath,
  listFindings,
  loadBaselineEntries,
  normalizeRelative,
  projectRoot,
  promptNumber,
  rescan,
  scan,
  sessionStart,
  verifyFinding,
} from './core.js';
import { needsScopeLine, SECURITY_GRADE_LABEL, securityScopeLine } from './coverage-blind-spots.js';
import { orderedFindings } from './fixes.js';
import { gradeAndScore } from './grade.js';
import { describeEntry } from './grades.js';
import { CHECKS, categoriesLeft } from './index.js';
import { CancelledError, checkpoint, ledgerFor, type Snapshot, sharedScan } from './ledger.js';
import { runLiveScan } from './live.js';
import { getPrompt, PROMPTS, PromptError, SERVER_INSTRUCTIONS } from './mcp-prompts.js';
import { closeText, errorNext, isNextStep, type NextStep, nextFor, planNext, tidy, verifyNext } from './next-step.js';
import { nestedReposNote } from './report.js';
import { nothingReadMessage, notReadLines } from './not-read.js';
import { stripControl } from './sanitize.js';
import { fenceUntrusted, neutralise, neutraliseDeep, UNTRUSTED_NOTE } from './untrusted.js';
import type { Finding, Report } from './types.js';
import { plural } from './util.js';
import { version } from './version.js';

/**
 * A Model Context Protocol server over stdio, so AI coding tools (Claude Code, Cursor, ...)
 * can run Launch Doctor themselves. One JSON-RPC 2.0 message per line on stdin and stdout.
 * Nothing else may be written to stdout: it is the protocol channel.
 *
 * Every tool goes through the shared core (src/core.ts), like the CLI. The server only reads the project: it
 * writes nothing, and it makes no network request except for scan_url, with the address the caller gives.
 */

/** Protocol versions this server speaks, newest first. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
/** Offered when a client asks for a version this server doesn't know. */
const DEFAULT_PROTOCOL = '2025-06-18';
/** Findings listed in a scan result; the rest are counted. Each entry is one line, so this caps the size. */
export const MAX_LISTED = 25;
/** The most text one tool result may hold, so a big app can't flood the model's context. */
export const MAX_TEXT = 12_000;
/** The most structured data (as JSON text) one tool result may hold. */
export const MAX_STRUCTURED = 60_000;

interface RpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

interface ToolResult {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** What a tool call may be given besides its arguments. */
export interface ToolContext {
  /** Aborted when the client cancels the request. */
  signal?: AbortSignal;
  /** The scan function: replaced in tests (to count scans, or to hand back a made-up report). */
  scan?: typeof scan;
}

/** What a scan may be asked besides the usual: used by verify_fix. Such a scan never renumbers the last scan_project. */
interface ScanExtra {
  probe?: string[];
  reportSilenced?: boolean;
}

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

const UNKNOWN_METHOD = Symbol('unknown method');

/** Text from a caller, cut and cleaned, for an error message. */
const short = (text: string, max = 100): string => stripControl(text.length > max ? `${text.slice(0, max)}...` : text);

const PATH_PROP = {
  type: 'string',
  description: 'Project folder inside the folder the server started in (the default). Paths outside it are refused.',
};
const ID_PROP = {
  type: 'string',
  description:
    'A finding id from scan_project (8 hexadecimal characters, 0-9 and a-f, like "3f9a1c2b"), or its number in that list.',
};
const READ_ONLY = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };

/** The tools this server offers, with JSON Schemas for their arguments. */
export function mcpTools(): ToolDef[] {
  const categories = CHECKS.map((c) => c.id);
  return [
    {
      name: 'scan_project',
      title: 'Check a project before launch',
      description:
        'Runs Launch Doctor on a project folder: Security basics and Launch readiness grades, counts, and a short list of the problems (critical first), each with an id, the rule, file and line. ' +
        'Use explain_finding for what a finding means and fix_prompt for the change to make, then rescan. Only reads files, and makes no network requests.',
      inputSchema: {
        type: 'object',
        properties: {
          path: PATH_PROP,
          only: {
            type: 'array',
            items: { type: 'string', enum: categories },
            description: 'Check only these categories.',
          },
          skip: {
            type: 'array',
            items: { type: 'string', enum: categories },
            description: 'Leave out these categories.',
          },
          offline: {
            type: 'boolean',
            description: 'Accepted for compatibility: the server never makes network requests for a project scan.',
          },
          history: {
            type: 'boolean',
            description: 'Also look for API keys still in git history (local git only). Slower.',
          },
          includeBaseline: {
            type: 'boolean',
            description: 'Also list findings accepted in .launchdoctor-baseline.json.',
          },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'explain_finding',
      title: 'Explain one finding',
      description:
        'What one finding means: why it matters (what an attacker or a surprise bill looks like), how to confirm it by hand, how to fix it, and when it is a false alarm. Secret values are never included.',
      inputSchema: {
        type: 'object',
        properties: { id: ID_PROP, path: PATH_PROP },
        required: ['id'],
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'fix_prompt',
      title: 'Get the fix prompt for one finding',
      description:
        'The step-by-step fix for one finding, written as instructions for an AI coding assistant. Apply it, then call rescan.',
      inputSchema: {
        type: 'object',
        properties: { id: ID_PROP, path: PATH_PROP },
        required: ['id'],
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'rescan',
      title: 'Check again after a fix',
      description:
        'Checks only some files again and says which of the given findings are gone: the files of the given finding ids, the given paths, or (with neither) the files changed since the last git commit. The whole project is still read so checks across files keep working. ' +
        'It reports only on those files, so it can miss a problem that moved to another file; to confirm that one finding is fixed, use verify_fix.',
      inputSchema: {
        type: 'object',
        properties: {
          path: PATH_PROP,
          ids: { type: 'array', items: { type: 'string' }, description: 'Finding ids from scan_project.' },
          paths: { type: 'array', items: { type: 'string' }, description: 'Files inside the project, relative to it.' },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'grade_history',
      title: 'Grade history',
      description:
        'The grades saved with "launch-doctor --record" (newest first): date, grade, score, counts and commit.',
      inputSchema: { type: 'object', properties: { path: PATH_PROP }, additionalProperties: false },
      annotations: READ_ONLY,
    },
    {
      name: 'scan_url',
      title: 'Check a deployed site',
      description:
        'Checks a live website from the outside, the way an attacker would: downloadable .env, .git and backup files, public source maps, API keys in the JavaScript, Supabase tables readable with the public key, and HTTPS and security headers. ' +
        'The only tool that uses the network: it sends ordinary GET requests to the address given, and only to public sites.',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The site to check, for example https://myapp.com.' },
          skipDatabase: {
            type: 'boolean',
            description: "Don't test Supabase tables with the public key found in the page. Default false.",
          },
        },
        required: ['url'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    },
    {
      name: 'list_checks',
      title: 'List the checks',
      description:
        'Lists the categories and every finding and checklist id, for the only and skip options and for .launchdoctorignore.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: READ_ONLY,
    },
    {
      name: 'list_findings',
      title: 'List findings a page at a time',
      description:
        'Use this to see every finding when scan_project shows only the first 25, a page at a time. Returns ids, titles, file:line and severity only, critical first (the order of the fix prompts), with a cursor for the next page. ' +
        'Filter by severity, category, or a file or folder. Reads the last scan of the folder (refresh: true scans again). To decide what to fix first, use fix_plan.',
      inputSchema: {
        type: 'object',
        properties: {
          path: PATH_PROP,
          severity: { type: 'string', enum: ['critical', 'warning'], description: 'Only findings of this severity.' },
          category: {
            type: 'string',
            enum: categories,
            description: 'Only findings of this category (see list_checks).',
          },
          pathPrefix: {
            type: 'string',
            description: 'Only findings in this file or folder, relative to the project (whole path segments).',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 50,
            description: 'How many findings to return. Default 10, at most 50.',
          },
          cursor: {
            type: 'string',
            description: 'The nextCursor of the previous page, with the same filters. Not valid after a new scan.',
          },
          includeBaseline: {
            type: 'boolean',
            description: 'Also list findings accepted in .launchdoctor-baseline.json (they count toward the grade).',
          },
          refresh: { type: 'boolean', description: 'Scan the project again instead of using the last scan.' },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'fix_plan',
      title: 'Plan the fixes in order',
      description:
        'Use this to decide what to fix first. Groups the findings by root cause into tasks (the same key in several files is one task; Row Level Security off plus a policy on the same table is one task), puts them in the order they must be done (rotate a leaked key before removing it from the code; server-side checks before a browser-only check is relaxed), ' +
        'and marks each task "code change" (an AI coding tool can do it) or "needs a human" (a dashboard setting, a key rotation, legal text), with an effort band and the finding ids it covers. ' +
        'Scans the project again on every call. Do the tasks in order; at a "needs a human" task, stop and tell the user what to do. After each fix, check it with verify_fix.',
      inputSchema: {
        type: 'object',
        properties: {
          path: PATH_PROP,
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 30,
            description: 'How many tasks to return. Default 10, at most 30.',
          },
          offset: { type: 'integer', minimum: 0, description: 'Skip this many tasks, to read the rest of the plan.' },
          includeBaseline: {
            type: 'boolean',
            description: 'Also plan findings accepted in .launchdoctor-baseline.json (they count toward the grade).',
          },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'coverage',
      title: 'What the scan checked and could not see',
      description:
        'Use this to know how far to trust a result: which categories ran, were skipped or could not run (with the reason), the detected stack, how many files were read and left out and why, which limits were hit, which network checks were not made, ' +
        'the blind spots that apply to this project (the "What it cannot do" list in docs/limits.md), and the checklist of things to verify by hand. A clean scan is not "everything is fine". Reads the last scan of the folder (refresh: true scans again).',
      inputSchema: {
        type: 'object',
        properties: {
          path: PATH_PROP,
          refresh: { type: 'boolean', description: 'Scan the project again instead of using the last scan.' },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'verify_fix',
      title: 'Check that one fix worked',
      description:
        'Use this after fixing one finding. Scans the whole project again and answers: fixed, still_present, moved (the same problem at another line or in another file), fixed_but_new_findings (lists them), ' +
        'or could_not_check (the rule did not run on it: its check was skipped or no longer applies, its file was not read, or the finding is now silenced; that is not proof of a fix). ' +
        'Takes the finding id from scan_project, fix_plan or list_findings, not its number. Unlike rescan, it reads and judges the whole project.',
      inputSchema: {
        type: 'object',
        properties: {
          ref: {
            type: 'string',
            description:
              'The finding id (8 hexadecimal characters, 0-9 and a-f, like "3f9a1c2b"), as given by an earlier scan of this folder.',
          },
          path: PATH_PROP,
        },
        required: ['ref'],
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'grade_path',
      title: 'What holds the grade down, and the cheapest way up',
      description:
        'Use this to see what is holding the grade down (a critical finding keeps it at F; any warning keeps it from reaching A) and the fewest findings to fix to reach each better grade, with the resulting score. ' +
        'The grade is worked out by the same code that grades the scan, and every answer is checked against it. Findings accepted in the baseline are included, because they count toward the grade. ' +
        'Scans the project again on every call. scope: overall (the default), security or launch.',
      inputSchema: {
        type: 'object',
        properties: {
          path: PATH_PROP,
          scope: {
            type: 'string',
            enum: ['overall', 'security', 'launch'],
            description: 'Which grade: the overall one (default), Security basics (security), or Launch readiness.',
          },
        },
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
    {
      name: 'compare',
      title: 'What changed since the start, or since the last recorded grade',
      description:
        'Use this to see what changed. since "session": a new scan against the first scan this server made for the folder (kept in memory only). since "recorded": against what the project itself recorded, the newest grade in .launchdoctor/grades.json (grade and counts) and the findings accepted in .launchdoctor-baseline.json. ' +
        'Returns new, fixed and unchanged findings; findings that are gone only because their check did not run are not counted as fixed. Says plainly when nothing is recorded. Scans the project again on every call.',
      inputSchema: {
        type: 'object',
        properties: {
          since: {
            type: 'string',
            enum: ['session', 'recorded'],
            description: 'What to compare with: the first scan of this session, or what the project recorded.',
          },
          path: PATH_PROP,
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 50,
            description: 'How many new and how many fixed findings to list. Default 10, at most 50.',
          },
        },
        required: ['since'],
        additionalProperties: false,
      },
      annotations: READ_ONLY,
    },
  ];
}

let toolTable: Map<string, ToolDef> | undefined;
/** The tool definitions by name (built once). */
function toolDefs(): Map<string, ToolDef> {
  toolTable ??= new Map(mcpTools().map((t) => [t.name, t]));
  return toolTable;
}

// ---------- tool results ----------

/** Text for the model: control characters removed, and cut at MAX_TEXT with a note. */
export function capText(text: string, max = MAX_TEXT): string {
  const clean = stripControl(text);
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max)}\n...(cut at ${max} characters; ask about one finding with explain_finding)`;
}

/** Room kept free at the end of the text for the closing "Next:" line, so that the line is never cut off. */
export const NEXT_ROOM = 600;

function result(text: string, data: Record<string, unknown>): ToolResult {
  return { content: [{ type: 'text', text: capText(text, MAX_TEXT - NEXT_ROOM) }], structuredContent: data };
}

function toolError(message: string): ToolResult {
  return { content: [{ type: 'text', text: stripControl(message).slice(0, 1000) }], isError: true };
}

/**
 * A result whose structured data is too big to send keeps its text and loses the data, with a note saying so.
 * Text is capped by capText, so the whole result is bounded.
 */
const TOO_BIG_NOTE = '\n(The structured data was too large to send. Ask for less, for example one finding at a time.)';

export function capStructured(r: ToolResult): ToolResult {
  if (!r.structuredContent || JSON.stringify(r.structuredContent).length <= MAX_STRUCTURED) return r;
  const { structuredContent: _tooBig, ...rest } = r;
  // The body is cut first, so that neither this note nor the closing "Next:" line (NEXT_ROOM) is cut off.
  const body = capText(r.content[0]?.text ?? '', MAX_TEXT - NEXT_ROOM - TOO_BIG_NOTE.length);
  return { ...rest, content: [{ type: 'text', text: `${body}${TOO_BIG_NOTE}` }] };
}

/** One line per finding: no fix prompt and no long explanation, so the list stays small. */
function shortFinding(report: Report, f: Finding) {
  return {
    id: f.ref ?? '',
    number: promptNumber(report, f),
    rule: f.id,
    severity: f.severity,
    title: f.display?.title ?? f.title,
    ...(f.location?.file ? { file: f.location.file } : {}),
    ...(f.location?.line ? { line: f.location.line } : {}),
    ...(f.baseline ? { baseline: true } : {}),
  };
}

const NOT_ONLINE = 'This scan made no network requests (no email DNS lookups); scan_url checks the live site.';

/** A folder where nothing was read: say whether there was nothing, or things that were left out. */
function noFilesError(report: Report, root: string): ToolResult {
  return toolError(nothingReadMessage(report, root) ?? `No project files found in ${root}.`);
}

/** A scan as a short summary (text) and data, with at most MAX_LISTED findings. */
export function scanResult(report: Report, includeBaseline = false, extra: string[] = []): ToolResult {
  const all = orderedFindings(report);
  const listed = all.filter((f) => includeBaseline || !f.baseline);
  const hiddenBaseline = all.length - listed.length;
  const shown = listed.slice(0, MAX_LISTED).map((f) => shortFinding(report, f));
  const notes = [...coverageNotes(report), ...(report.mode === 'live' ? [] : [NOT_ONLINE])];
  const grades = report.grades;
  const lines = [
    `Launch Doctor ${report.version}: ${report.projectName}. ${report.verdict}.`,
    // A partial scan (rescan) grades only the files it read, so no grade is shown for it: scan_project gives that.
    ...(report.partial
      ? ['No project grade for a scan of only some files: call scan_project for the grade.']
      : report.ungraded
        ? ['This project has no grade.']
        : [
            grades
              ? `${SECURITY_GRADE_LABEL} ${grades.security.grade ?? '-'}, Launch readiness ${grades.launch.grade ?? '-'} (overall ${report.grade}, ${report.score}/100).`
              : `Grade ${report.grade} (${report.score}/100).`,
            ...(grades && needsScopeLine(grades.security.grade) ? [securityScopeLine(report)] : []),
          ]),
    `${plural(report.counts.critical, 'critical problem')}, ${plural(report.counts.warning, 'warning')}, ${report.counts.manual} to check by hand.`,
    ...extra,
    '',
    ...(shown.length
      ? shown.map(
          (f) =>
            `${f.number}. [${f.severity}] ${f.title}${f.file ? ` (${shortWhere({ file: f.file, line: f.line })})` : ''} · id ${f.id} · rule ${f.rule}${f.baseline ? ' · in baseline' : ''}`,
        )
      : [
          hiddenBaseline
            ? `No new problems found. The grade still counts the ${plural(hiddenBaseline, 'known finding')} accepted in .launchdoctor-baseline.json (set includeBaseline to list them).`
            : report.ungraded
              ? report.verdict
              : 'No problems found in what was checked.',
        ]),
    ...(listed.length > shown.length
      ? [`...and ${listed.length - shown.length} more (fix these first, then rescan).`]
      : []),
    '',
    'Coverage:',
    ...notes.map((n) => `- ${n}`),
    ...(report.nestedRepos?.length ? [`- ${nestedReposNote(report.nestedRepos)}`] : []),
  ];
  return result(lines.join('\n'), {
    grade: report.grade,
    score: report.score,
    ...(grades ? { grades } : {}),
    verdict: report.verdict,
    projectName: report.projectName,
    counts: report.counts,
    findings: shown,
    listed: shown.length,
    total: listed.length,
    coverage: notes,
    ...(report.notRead ? { notRead: report.notRead } : {}),
    manual: report.categories.flatMap((c) => c.manual.map((m) => ({ id: m.id, category: c.id, title: m.title }))),
  });
}

/** The project folder for a call: the server's folder, or a folder inside it. Never outside. */
function rootFor(args: Record<string, unknown>, cwd: string): string {
  const base = projectRoot(cwd);
  const path = args.path as string | undefined;
  if (!path || path === '.') return base;
  const root = projectRoot(`${base}/${normalizeRelative(base, path)}`);
  // normalizeRelative compares the paths as text. A link inside the folder (a symlink, or a junction on Windows)
  // could still lead outside it, so the real paths are compared too.
  const rel = relative(realpathSync.native(base), realpathSync.native(root));
  if (rel.startsWith('..') || isAbsolute(rel))
    throw new CoreError('usage', `${short(path)} is outside the project folder`);
  return root;
}

/**
 * A scan of a folder. Calls that ask for the same scan while one is running share it, and every finished scan goes
 * into the folder's ledger (src/ledger.ts). Only a scan without `only` or `skip` becomes the one that the ids and
 * numbers of explain_finding, fix_prompt and rescan refer to, so numbers keep meaning what the last scan_project said;
 * `rescan` does not change it.
 */
async function fullScan(
  root: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
  extra: ScanExtra = {},
): Promise<Report> {
  const only = args.only as string[] | undefined;
  const skip = args.skip as string[] | undefined;
  if ((only || skip) && !categoriesLeft(only, skip).length) {
    throw new CoreError(
      'usage',
      'Nothing to check: "only" and "skip" leave no category to run, so there would be no grade. Name at least one category in "only" that "skip" does not remove.',
    );
  }
  const history = args.history === true;
  const key = `${root}\n${JSON.stringify([only ?? null, skip ?? null, history, extra])}`;
  const run = ctx.scan ?? scan;
  return sharedScan(
    key,
    async (signal) => {
      const report = await run({
        root,
        offline: true,
        only,
        skip,
        history,
        ...extra,
        checkpoint: () => checkpoint(signal),
      });
      const ledger = ledgerFor(root);
      ledger.record(report, !only && !skip && !history);
      if (!only && !skip && !extra.probe) ledger.lastShown = report;
      return report;
    },
    ctx.signal,
  );
}

/** A finding by id or number: from the last scan if it is there, otherwise from a fresh one. */
async function lookup(root: string, id: string, ctx: ToolContext): Promise<{ report: Report; finding: Finding }> {
  for (const report of [ledgerFor(root).lastShown, undefined]) {
    const r = report ?? (await fullScan(root, {}, ctx));
    const finding = findFinding(r, id);
    if (finding) return { report: r, finding };
    if (!report) break;
  }
  throw new CoreError('usage', `No finding with id ${short(id, 40)}. Run scan_project to get the current ids.`);
}

async function scanProject(args: Record<string, unknown>, cwd: string, ctx: ToolContext): Promise<ToolResult> {
  const root = rootFor(args, cwd);
  const report = await fullScan(root, args, ctx);
  if (report.filesScanned === 0) return noFilesError(report, root);
  return scanResult(report, args.includeBaseline === true);
}

async function explainFinding(args: Record<string, unknown>, cwd: string, ctx: ToolContext): Promise<ToolResult> {
  const { report, finding } = await lookup(rootFor(args, cwd), args.id as string, ctx);
  const d = findingDetails(report, finding);
  const e = d.explanation;
  const where = d.file ? shortWhere({ file: d.file, line: d.line }) : 'the whole project';
  const lines = [
    `${d.number}. ${d.title} [${d.severity}] · id ${d.ref} · rule ${d.rule}`,
    `Where: ${where}`,
    `This finding: ${d.why}`,
    ...(e
      ? [
          `Why it matters: ${e.whyItMatters}`,
          `How to confirm: ${e.howToConfirm}`,
          `How to fix: ${e.howToFix}`,
          `False alarm? ${e.falsePositiveHint}`,
        ]
      : []),
    ...(d.rotate ? [`Rotate the key first: ${d.rotate}`] : []),
    ...(d.usage ? [`Check whether someone used it: ${d.usage}`] : []),
  ];
  return result(lines.join('\n'), { ...d });
}

async function fixPrompt(args: Record<string, unknown>, cwd: string, ctx: ToolContext): Promise<ToolResult> {
  const { report, finding } = await lookup(rootFor(args, cwd), args.id as string, ctx);
  const d = findingDetails(report, finding);
  return result(`Fix prompt ${d.number} (${d.title}, id ${d.ref}):\n\n${finding.fixPrompt}`, {
    id: d.ref,
    number: d.number,
    rule: d.rule,
    title: d.title,
    fixPrompt: finding.fixPrompt,
  });
}

async function rescanTool(args: Record<string, unknown>, cwd: string, ctx: ToolContext): Promise<ToolResult> {
  const root = rootFor(args, cwd);
  const ids = (args.ids as string[] | undefined) ?? [];
  // Numbers are positions in the last scan: turn them into ids first.
  const previous = ledgerFor(root).lastShown ?? (ids.length ? await fullScan(root, {}, ctx) : undefined);
  const refs = ids.map((id) => (previous ? (findFinding(previous, id)?.ref ?? id) : id));
  const { report, files, fixed } = await rescan({
    root,
    offline: true,
    checkpoint: () => checkpoint(ctx.signal),
    ...(refs.length ? { refs, previous } : {}),
    ...(args.paths ? { paths: args.paths as string[] } : {}),
  });
  if (!files.length) {
    // Nothing differs from the last commit: say so and give the last full result, never a grade of zero files.
    const last = ledgerFor(root).lastShown ?? (await fullScan(root, {}, ctx));
    const out = scanResult(last, false);
    const first = out.content[0]!;
    first.text = `Nothing changed since the last scan: no file differs from the last commit, so nothing was rescanned. This is the result of the last full scan.\n\n${first.text}`;
    out.structuredContent = { ...out.structuredContent, files: [], fixed: [], unchanged: true };
    return out;
  }
  const extra = [
    `Rescanned ${plural(files.length, 'file')}: ${files.slice(0, 10).join(', ')}${files.length > 10 ? ', ...' : ''}.`,
    ...(refs.length
      ? [
          `Fixed: ${fixed.length ? fixed.join(', ') : 'none of the given ids'}. Still there: ${refs.filter((r) => !fixed.includes(r)).join(', ') || 'none'}.`,
        ]
      : []),
  ];
  const out = scanResult(report, false, extra);
  out.structuredContent = { ...out.structuredContent, files, fixed };
  return out;
}

function gradesTool(args: Record<string, unknown>, cwd: string): ToolResult {
  const entries = gradeHistory(rootFor(args, cwd)).slice().reverse();
  const text = entries.length
    ? entries
        .slice(0, 20)
        .map((e) => `- ${describeEntry(e)}${e.commit ? ` (commit ${e.commit.slice(0, 7)})` : ''}`)
        .join('\n')
    : 'No grades recorded yet. Run "npx launch-doctor --record" to save one.';
  return result(text, { entries: entries.slice(0, 50) });
}

async function scanUrl(args: Record<string, unknown>): Promise<ToolResult> {
  if (typeof args.url !== 'string' || !args.url.trim())
    return toolError('"url" is required, for example https://myapp.com.');
  // An AI tool decides what to scan here, and a prompt injection could aim it at your network, so only public
  // sites are allowed. The CLI (where you type the address yourself) also accepts your own dev server.
  const report = await runLiveScan(args.url, { skipDatabase: args.skipDatabase === true, allowPrivateTarget: false });
  return scanResult(report);
}

function listChecks(): ToolResult {
  const categories = CHECKS.map((c) => ({ id: c.id, name: c.name, ids: [...c.ids] }));
  const text = categories.map((c) => `${c.id} (${c.name}): ${c.ids.join(', ')}`).join('\n');
  return result(text, { categories });
}

/** The newest full scan of the folder: the one the ledger holds, or a new one (with `refresh`, or when there is none). */
async function snapshotFor(root: string, ctx: ToolContext, refresh: boolean): Promise<Snapshot> {
  const have = ledgerFor(root).latest;
  if (have && !refresh) return have;
  await fullScan(root, {}, ctx);
  return ledgerFor(root).latest as Snapshot;
}

/** A path prefix as the project sees it: an absolute path inside the folder becomes a relative one. */
function prefixInside(root: string, prefix: string): string {
  if (!isAbsolute(prefix)) return prefix;
  const rel = relative(root, resolve(root, prefix));
  if (rel === '') return '';
  if (rel.startsWith('..') || isAbsolute(rel))
    throw new CoreError('usage', `${short(prefix)} is outside the project folder`);
  return rel;
}

async function listFindingsTool(args: Record<string, unknown>, cwd: string, ctx: ToolContext): Promise<ToolResult> {
  const root = rootFor(args, cwd);
  const snapshot = await snapshotFor(root, ctx, args.refresh === true);
  if (snapshot.report.filesScanned === 0) return noFilesError(snapshot.report, root);
  const filter = {
    ...(args.severity ? { severity: args.severity as Finding['severity'] } : {}),
    ...(args.category ? { category: args.category as string } : {}),
    ...(args.pathPrefix !== undefined ? { pathPrefix: prefixInside(root, args.pathPrefix as string) } : {}),
    includeBaseline: args.includeBaseline === true,
  };
  const page = listFindings(snapshot.report, snapshot.id, filter, {
    limit: args.limit as number | undefined,
    cursor: args.cursor as string | undefined,
    ignoreCase: process.platform === 'win32',
  });
  const range = page.total ? `${page.offset + 1} to ${page.offset + page.returned} of ${page.total}` : 'none';
  const lines = [
    `Findings ${range}, critical first, from the scan of ${snapshot.at}.`,
    ...(page.findings.length
      ? page.findings.map(
          (f) =>
            `${f.id} [${f.severity}] ${f.title}${f.file ? ` (${shortWhere({ file: f.file, line: f.line })})` : ''}${f.baseline ? ' · in baseline' : ''}`,
        )
      : ['No findings match.']),
    ...(page.hiddenBaseline
      ? [
          '',
          `${plural(page.hiddenBaseline, 'finding')} accepted in .launchdoctor-baseline.json left out (set includeBaseline to list them; they still count toward the grade).`,
        ]
      : []),
  ];
  return result(lines.join('\n'), {
    scan: { id: snapshot.id, at: snapshot.at },
    filters: filter,
    total: page.total,
    hiddenBaseline: page.hiddenBaseline,
    offset: page.offset,
    returned: page.returned,
    findings: page.findings,
    ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}),
  });
}

async function fixPlanTool(args: Record<string, unknown>, cwd: string, ctx: ToolContext): Promise<ToolResult> {
  const root = rootFor(args, cwd);
  // The plan decides what to do next, so it never uses an old scan.
  const report = await fullScan(root, {}, ctx);
  if (report.filesScanned === 0) return noFilesError(report, root);
  const snapshot = ledgerFor(root).latest;
  const plan = fixPlan(report, { includeBaseline: args.includeBaseline === true });
  const limit = (args.limit as number | undefined) ?? 10;
  const offset = (args.offset as number | undefined) ?? 0;
  const page = plan.tasks.slice(offset, offset + limit);
  const end = offset + page.length;
  const orderOf = new Map(plan.tasks.map((t) => [t.id, t.order]));
  const lines = [
    `Fix plan for ${report.projectName}: ${report.ungraded ? 'not graded' : `grade ${report.grade}`}. ${plural(plan.tasks.length, 'task')}: ${plan.codeTasks} for an AI coding tool, ${plan.humanTasks} for a person.`,
    ...(plan.notInPlan.baseline
      ? [
          `${plural(plan.notInPlan.baseline, 'finding')} accepted in .launchdoctor-baseline.json are not in the plan (they still count toward the grade).`,
        ]
      : []),
    '',
    ...(page.length
      ? page.flatMap((t) => [
          `${t.order}. [${t.kind}] ${t.title} · ${t.effort} · ${t.severity} · task ${t.id}`,
          `   findings: ${t.refs.slice(0, 4).join(', ')}${t.refs.length > 4 || t.refsOmitted ? ', ...' : ''}${t.dependsOn.length ? ` · after task ${t.dependsOn.map((d) => orderOf.get(d)).join(', ')}` : ''}`,
        ])
      : [
          plan.tasks.length
            ? `Offset ${offset} is past the last task (${plan.tasks.length}): use an offset below ${plan.tasks.length}.`
            : 'Nothing to plan: no findings.',
        ]),
    ...(end < plan.tasks.length
      ? ['', `${plan.tasks.length - end} more tasks: call fix_plan with offset ${end}.`]
      : []),
    ...plan.notes.map((n) => `Note: ${n}`),
  ];
  return result(lines.join('\n'), {
    ...(snapshot ? { scan: { id: snapshot.id, at: snapshot.at } } : {}),
    grade: report.grade,
    score: report.score,
    counts: report.counts,
    totalTasks: plan.tasks.length,
    codeTasks: plan.codeTasks,
    humanTasks: plan.humanTasks,
    offset,
    returned: page.length,
    ...(end < plan.tasks.length ? { nextOffset: end } : {}),
    tasks: page,
    notInPlan: plan.notInPlan,
    notes: plan.notes,
    // The one next step is always the first task of the whole plan, whatever page was asked for.
    next: planNext(plan, pathArg(args)),
  });
}

async function coverageTool(args: Record<string, unknown>, cwd: string, ctx: ToolContext): Promise<ToolResult> {
  const root = rootFor(args, cwd);
  const snapshot = await snapshotFor(root, ctx, args.refresh === true);
  const report = snapshot.report;
  if (report.filesScanned === 0) return noFilesError(report, root);
  const c = coverageReport(report);
  const ran = c.categories.filter((x) => x.status === 'ran');
  const files = c.files;
  const notRead = files
    ? (
        [
          [files.skipped.tooLarge, 'over 1 MB'],
          [files.skipped.notText, 'not text (images, minified files, source maps, lock files)'],
          [files.skipped.special, 'links or special files'],
          [files.skipped.ignoredByFile, 'left out by .launchdoctorignore'],
          [files.skipped.pastByteLimit, 'past the 128 MB limit'],
          [files.skipped.unreadable, 'could not be read'],
        ] as const
      )
        .filter(([n]) => n > 0)
        .map(([n, why]) => `${n} ${why}`)
    : [];
  const hit = c.limits.filter((l) => l.hit);
  const lines = [
    `Coverage of the scan from ${snapshot.at}: ${ran.length} of ${c.categories.length} categories ran.`,
    ...(ran.length ? [`Ran: ${ran.map((x) => `${x.name} (${plural(x.findings, 'finding')})`).join('; ')}.`] : []),
    ...c.categories
      .filter((x) => x.status !== 'ran')
      .map((x) => `Did not run: ${x.name} (${x.status.replace('_', ' ')}: ${x.reason}).`),
    ...(files
      ? [
          `Files: ${files.filesRead} read of ${files.pathsSeen} found${notRead.length ? `; not read: ${notRead.join(', ')}` : ''}.`,
          ...notReadLines(report),
          ...(files.foldersLeftOut.count
            ? [`Folders left out: ${files.foldersLeftOut.count} (${files.foldersLeftOut.names.join(', ')}).`]
            : []),
        ]
      : []),
    `Stack: ${c.stack.length ? c.stack.join(', ') : 'none detected'}.`,
    hit.length ? `Limits hit: ${hit.map((l) => `${l.name} (${l.limit})`).join(', ')}.` : 'No scan limit was hit.',
    `Network: this scan made no requests.${c.network.skipped.length ? ` Not done: ${c.network.skipped.join('; ')}.` : ''} Not run: ${c.network.notRun.join('; ')}.`,
    ...(c.partial ? [`Only ${plural(c.partial.files, 'changed file')} were reported on, not the whole project.`] : []),
    '',
    `What it cannot see (${c.blindSpots.length} that apply to this project):`,
    ...c.blindSpots.map((b) => `- ${b.text}`),
    ...(c.checklist.length
      ? [
          '',
          `To check by hand (${c.checklist.length + c.checklistOmitted}):`,
          ...c.checklist.map((m) => `- ${m.title}`),
        ]
      : []),
  ];
  // It leads back to fix_plan only while there is a code change left to make; otherwise it leads to grade_path, the end.
  const next = nextFor('coverage', args, {}, fixPlan(report));
  return result(lines.join('\n'), { scan: { id: snapshot.id, at: snapshot.at }, ...c, next });
}

const VERIFY_HEADLINE: Record<string, string> = {
  fixed: 'FIXED',
  still_present: 'STILL PRESENT',
  moved: 'MOVED, NOT FIXED',
  fixed_but_new_findings: 'FIXED, BUT NEW PROBLEMS',
  could_not_check: 'COULD NOT CHECK (not proof of a fix)',
};

async function verifyFixTool(args: Record<string, unknown>, cwd: string, ctx: ToolContext): Promise<ToolResult> {
  const root = rootFor(args, cwd);
  const ref = String(args.ref).trim().toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(ref)) {
    return toolError(
      /^\d{1,4}$/.test(ref)
        ? `verify_fix needs the finding id, not its number (${ref}): numbers change after every fix. Use the id (8 hexadecimal characters, 0-9 and a-f, like "3f9a1c2b") from scan_project, fix_plan or list_findings.`
        : '"ref" must be a finding id: 8 hexadecimal characters (0-9 and a-f), like "3f9a1c2b", from scan_project, fix_plan or list_findings.',
    );
  }
  const ledger = ledgerFor(root);
  const issued = ledger.issued.get(ref);
  if (!issued) {
    return toolError(
      `Unknown id ${ref}: it is not from a scan this server made for this folder, so nothing can be said about it. Run scan_project or fix_plan first.`,
    );
  }
  const base = ledger.latest?.report;
  // The whole project again, asking which files were read and which findings were silenced, so "gone" can be told from "not looked at".
  const after = await fullScan(root, {}, ctx, { probe: issued.file ? [issued.file] : [], reportSilenced: true });
  if (after.filesScanned === 0) return noFilesError(after, root);
  const v = verifyFinding({ issued, base, after });
  const where = (p: { file?: string; line?: number }) =>
    p.file ? shortWhere({ file: p.file, line: p.line }) : 'the whole project';
  const lines = [
    `verify_fix ${ref}: ${VERIFY_HEADLINE[v.status]}. ${v.was.title} (${where(v.was)}).`,
    ...(v.reason ? [`Why: ${v.reason}.`] : []),
    ...(v.now ? [`Now at: ${where(v.now)} (id ${v.now.ref}).`] : []),
    ...(v.newFindings.length
      ? [
          'New findings that may come from this fix:',
          ...v.newFindings.map((f) => `- ${f.id} [${f.severity}] ${f.title}${f.file ? ` (${where(f)})` : ''}`),
          ...(v.newFindingsOmitted ? [`...and ${v.newFindingsOmitted} more.`] : []),
        ]
      : []),
    ...(v.otherNewFindings
      ? [
          `${plural(v.otherNewFindings, 'other new finding')} elsewhere in the project (not blamed on this fix): run list_findings.`,
        ]
      : []),
    `Check "${v.ran.category}": ${v.ran.status.replace('_', ' ')}. Grade ${v.grade.before ? `${v.grade.before} -> ` : ''}${v.grade.after ?? 'not graded'}.`,
  ];
  // What to do next comes from a plan of the scan that was just made, so it is never out of date.
  const next = verifyNext(v, ref, fixPlan(after), pathArg(args));
  return result(lines.join('\n'), { ref, ...v, next });
}

async function gradePathTool(args: Record<string, unknown>, cwd: string, ctx: ToolContext): Promise<ToolResult> {
  const root = rootFor(args, cwd);
  // What it takes to reach a grade depends on the project as it is now, so it never uses an old scan.
  const report = await fullScan(root, {}, ctx);
  if (report.filesScanned === 0) return noFilesError(report, root);
  const scope = (args.scope as GradeScope | undefined) ?? 'overall';
  const path = gradePath(report, scope);
  const snapshot = ledgerFor(root).latest;
  const lines = [
    `Grade path (${scope}) for ${report.projectName}: ${path.current ? `${path.current.grade} (${path.current.score}/100)` : report.ungraded ? 'no grade' : 'no grade, nothing in this group applies'}.`,
    ...path.cappedBy.map(
      (c) =>
        `${c.binding ? 'Holding the grade down' : 'Also'}: ${plural(c.count, `${c.reason} finding`)}; the best grade while any is left is ${c.bestGradeWhileAny}.`,
    ),
    '',
    ...(path.targets.length
      ? path.targets.flatMap((t) => [
          `To reach ${t.grade}: fix ${plural(t.fixes, 'finding')} (${t.includes.critical} critical, ${t.includes.warning} warning${t.includes.baseline ? `, ${t.includes.baseline} in the baseline` : ''}), giving ${t.resultingGrade} (${t.resultingScore}/100).`,
          `   ids: ${t.refs.slice(0, 8).join(', ')}${t.refs.length > 8 || t.refsOmitted ? ', ...' : ''}`,
        ])
      : [path.current?.grade === 'A' ? 'Already an A.' : 'No better grade could be confirmed.']),
    '',
    ...path.notes.map((n) => `Note: ${n}`),
  ];
  // The end of the flow: with no code change left its step has no tool, and tells the user the grade and what is theirs.
  const next = nextFor('grade_path', args, { grade: path.current?.grade, score: path.current?.score }, fixPlan(report));
  return result(lines.join('\n'), {
    ...(snapshot ? { scan: { id: snapshot.id, at: snapshot.at } } : {}),
    ...path,
    next,
  });
}

async function compareTool(args: Record<string, unknown>, cwd: string, ctx: ToolContext): Promise<ToolResult> {
  const root = rootFor(args, cwd);
  const since = args.since as CompareSince;
  const limit = (args.limit as number | undefined) ?? 10;
  // The first scan of this folder that the server made before this call, if any, is the starting point.
  const before = ledgerFor(root).first;
  const report = await fullScan(root, {}, ctx);
  if (report.filesScanned === 0) return noFilesError(report, root);
  const out: CompareResult =
    since === 'session'
      ? before
        ? compareScans(before.report, report, limit)
        : sessionStart(report)
      : compareRecorded(gradeHistory(root).at(-1), loadBaselineEntries(root), report, limit);
  const now = out.now;
  const place = (i: { file?: string; line?: number }) =>
    i.file ? ` (${shortWhere({ file: i.file, line: i.line })})` : '';
  const itemLine = (i: CompareItem) =>
    `- ${i.id ? `${i.id} ` : ''}${i.severity ? `[${i.severity}] ` : ''}${i.title ?? i.rule}${place(i)}`;
  const nowLine = `now ${gradeAndScore(now)}, ${now.counts.critical} critical, ${now.counts.warning} warnings`;
  const lines: string[] = [];
  if (out.status !== 'compared') {
    lines.push(
      `compare (${since}): ${out.status === 'nothing_recorded' ? 'nothing is recorded' : 'nothing to compare yet'}.`,
      ...out.notes,
      `Now: ${now.grade === null ? '' : 'grade '}${gradeAndScore(now)}, ${plural(now.counts.critical, 'critical problem')}, ${plural(now.counts.warning, 'warning')}.`,
    );
  } else {
    const b = out.base;
    const from = b
      ? since === 'session'
        ? `since the first scan of this session: ${gradeAndScore(b)}, ${b.counts.critical} critical, ${b.counts.warning} warnings`
        : `since the grade recorded on ${b.at.slice(0, 10)}${b.commit ? ` (commit ${b.commit.slice(0, 7)})` : ''}: ${gradeAndScore(b)}, ${b.counts.critical} critical, ${b.counts.warning} warnings`
      : `against the ${plural(out.baseline?.entries ?? 0, 'finding')} accepted in .launchdoctor-baseline.json`;
    lines.push(`compare (${since}): ${from}; ${nowLine}.`);
    if (out.newTotal !== undefined)
      lines.push(`New: ${out.newTotal}. Fixed: ${out.fixedTotal}. Unchanged: ${out.unchanged}.`);
    if (out.new?.length) {
      lines.push('New findings:', ...out.new.map(itemLine));
      if ((out.newTotal ?? 0) > out.new.length)
        lines.push(`...and ${(out.newTotal ?? 0) - out.new.length} more: list_findings shows them all.`);
    }
    if (out.fixed?.length) {
      lines.push('Fixed:', ...out.fixed.map(itemLine));
      if ((out.fixedTotal ?? 0) > out.fixed.length)
        lines.push(`...and ${(out.fixedTotal ?? 0) - out.fixed.length} more.`);
    }
    for (const n of out.notChecked ?? [])
      lines.push(`Not checked, so not counted as fixed: ${plural(n.count, 'finding')} (${n.reason}).`);
    lines.push(...out.notes.map((n) => `Note: ${n}`));
  }
  const snapshot = ledgerFor(root).latest;
  const next = nextFor('compare', args, { status: out.status }, fixPlan(report));
  return result(lines.join('\n'), {
    ...(snapshot ? { scan: { id: snapshot.id, at: snapshot.at } } : {}),
    ...out,
    next,
  });
}

/**
 * What to tell the model about an error. A usage error (a folder that isn't there, an id that doesn't exist) is
 * shown as it is. A program error or a failed file operation is shown with a prefix, so it is clear that it isn't
 * something the model did wrong.
 */
function describeError(err: unknown): string {
  if (err instanceof CancelledError) return err.message;
  const e = err as { message?: unknown; code?: unknown } | null;
  const message = typeof e?.message === 'string' ? e.message : String(err);
  const unexpected =
    err instanceof TypeError ||
    err instanceof RangeError ||
    err instanceof ReferenceError ||
    err instanceof SyntaxError ||
    (typeof e?.code === 'string' && /^E[A-Z]+$/.test(e.code));
  return unexpected ? `Launch Doctor hit an unexpected problem: ${message}` : message;
}

/** The folder argument to carry into the next call, when the caller gave one. */
const pathArg = (args: Record<string, unknown>): string | undefined =>
  typeof args.path === 'string' && args.path !== '' && args.path !== '.' ? args.path : undefined;

/** A failed call: the plain message, then one line that says to correct the call and try again. */
function failure(tool: string, message: string): ToolResult {
  return closeError(tool, toolError(neutralise(message)));
}

function closeError(tool: string, r: ToolResult): ToolResult {
  return { ...r, content: [{ type: 'text', text: closeText(r.content[0]?.text ?? '', errorNext(tool), MAX_TEXT) }] };
}

/**
 * Every tool result ends with one plain line, "Next: ...", and carries the same step as the last key of its structured
 * data, `next` (src/next-step.ts). In the recorded run of the real-client check the model was given only the structured
 * data of each result, so the step has to be in both. fix_plan, verify_fix, coverage, grade_path and compare make their
 * own step; the other tools get one from the shape of their result. The line is never cut: if the whole were longer
 * than MAX_TEXT, the body is cut instead.
 */
function finish(tool: string, params: Record<string, unknown>, raw: ToolResult, capped: ToolResult): ToolResult {
  if (raw.isError) return closeError(tool, raw);
  const data = raw.structuredContent ?? {};
  const next: NextStep = tidy(isNextStep(data.next) ? data.next : nextFor(tool, params, data));
  // Every result passes here: names from the project are fenced, labelled, and cannot read as instructions.
  const files = new Set<string>();
  JSON.stringify(capped.structuredContent ?? {}, (key, value) => {
    if (key === 'file' && typeof value === 'string') files.add(neutralise(value));
    return value;
  });
  let body = neutralise(capped.content[0]?.text ?? '');
  // A fix prompt is for the model to act on and carries its own label; everything else is a report about the project.
  if (files.size && tool !== 'fix_prompt') {
    // The first line is the headline of the result; what follows lists names and paths.
    const [headline, ...lines] = capText(body, MAX_TEXT - NEXT_ROOM - 300).split('\n');
    body = [headline, UNTRUSTED_NOTE, ...(lines.length ? [fenceUntrusted(lines.join('\n'))] : [])].join('\n');
  }
  const out: ToolResult = { content: [{ type: 'text', text: closeText(body, next, MAX_TEXT) }] };
  if (capped.structuredContent) {
    const { next: _own, ...rest } = capped.structuredContent;
    out.structuredContent = { ...neutraliseDeep(rest), next };
  }
  return out;
}

/**
 * Run one tool. An unknown tool name is a protocol error; anything wrong with the arguments, the folder or the ids is
 * a tool error with a plain message the model can fix. Nothing a tool throws escapes as a protocol error.
 */
export async function callTool(
  name: unknown,
  args: unknown,
  cwd = process.cwd(),
  ctx: ToolContext = {},
): Promise<ToolResult> {
  const a = args === undefined || args === null ? {} : args;
  if (typeof a !== 'object' || Array.isArray(a)) {
    // The name is echoed in the closing line only when it is a tool of this server, never as the client wrote it.
    const known = typeof name === 'string' && toolDefs().has(name) ? name : 'the tool';
    return failure(known, 'Arguments must be an object.');
  }
  const params = a as Record<string, unknown>;
  const def = typeof name === 'string' ? toolDefs().get(name) : undefined;
  if (!def) throw new RpcError(-32602, `Unknown tool: ${short(String(name), 60)}`);
  const problem = checkArgs(def.inputSchema, params);
  if (problem) return failure(def.name, problem);
  const tools: Record<string, () => Promise<ToolResult> | ToolResult> = {
    scan_project: () => scanProject(params, cwd, ctx),
    explain_finding: () => explainFinding(params, cwd, ctx),
    fix_prompt: () => fixPrompt(params, cwd, ctx),
    rescan: () => rescanTool(params, cwd, ctx),
    grade_history: () => gradesTool(params, cwd),
    scan_url: () => scanUrl(params),
    list_checks: () => listChecks(),
    list_findings: () => listFindingsTool(params, cwd, ctx),
    fix_plan: () => fixPlanTool(params, cwd, ctx),
    coverage: () => coverageTool(params, cwd, ctx),
    verify_fix: () => verifyFixTool(params, cwd, ctx),
    grade_path: () => gradePathTool(params, cwd, ctx),
    compare: () => compareTool(params, cwd, ctx),
  };
  try {
    const raw = await tools[def.name]!();
    return finish(def.name, params, raw, capStructured(raw));
  } catch (err) {
    return failure(def.name, describeError(err));
  }
}

// ---------- JSON-RPC ----------

function negotiate(params: Record<string, unknown>) {
  const asked = params.protocolVersion;
  const protocolVersion = typeof asked === 'string' && PROTOCOL_VERSIONS.includes(asked) ? asked : DEFAULT_PROTOCOL;
  return {
    protocolVersion,
    capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
    serverInfo: { name: 'launch-doctor', title: 'Launch Doctor', version: version() },
    instructions: SERVER_INSTRUCTIONS,
  };
}

async function dispatch(
  method: string,
  params: Record<string, unknown>,
  cwd: string,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  switch (method) {
    case 'initialize':
      return negotiate(params);
    case 'ping':
      return {};
    case 'tools/list':
      return { tools: mcpTools() };
    case 'tools/call':
      return callTool(params.name, params.arguments, cwd, { signal });
    case 'prompts/list':
      return { prompts: PROMPTS };
    case 'prompts/get':
      try {
        return getPrompt(params.name, params.arguments);
      } catch (err) {
        if (err instanceof PromptError) throw new RpcError(-32602, err.message);
        throw err;
      }
    default:
      return UNKNOWN_METHOD;
  }
}

const rpcError = (id: string | number | null, code: number, message: string) => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

/** A request id must be a string or a number. */
const validId = (id: unknown): id is string | number =>
  typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));

/**
 * The requests being worked on for one client, so `notifications/cancelled` can stop one. The answer to a cancelled
 * request is not sent. A scan can only stop at its next checkpoint (its file walk can't be interrupted).
 */
export class McpSession {
  readonly inFlight = new Map<string, AbortController>();

  static key(id: string | number): string {
    return `${typeof id}:${id}`;
  }

  cancel(requestId: unknown): void {
    if (validId(requestId)) this.inFlight.get(McpSession.key(requestId))?.abort();
  }
}

async function handleOne(msg: unknown, cwd: string, session?: McpSession): Promise<object | null> {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return rpcError(null, -32600, 'Invalid Request');
  const { id, method, params } = msg as RpcMessage;
  // A message without an id is a notification (like notifications/initialized): never answered.
  const notification = id === undefined;
  if (!notification && !validId(id)) return rpcError(null, -32600, 'Invalid Request');
  const replyId = notification ? null : (id as string | number);
  if (typeof method !== 'string') return notification ? null : rpcError(replyId, -32600, 'Invalid Request');
  if (params !== undefined && (typeof params !== 'object' || params === null)) {
    return notification ? null : rpcError(replyId, -32602, 'params must be an object');
  }
  const p = (params ?? {}) as Record<string, unknown>;
  if (notification) {
    if (method === 'notifications/cancelled') session?.cancel(p.requestId);
    return null;
  }
  // The client may not cancel initialize, so it gets no controller.
  const controller = method === 'initialize' ? undefined : new AbortController();
  const key = McpSession.key(replyId as string | number);
  if (controller) session?.inFlight.set(key, controller);
  try {
    const result = await dispatch(method, p, cwd, controller?.signal);
    if (controller?.signal.aborted) return null;
    if (result === UNKNOWN_METHOD) return rpcError(replyId, -32601, `Method not found: ${short(method)}`);
    return { jsonrpc: '2.0', id: replyId, result };
  } catch (err) {
    if (controller?.signal.aborted) return null;
    if (err instanceof RpcError) return rpcError(replyId, err.code, err.message);
    return rpcError(replyId, -32603, `Internal error: ${short(String((err as Error)?.message ?? err), 200)}`);
  } finally {
    if (controller && session?.inFlight.get(key) === controller) session.inFlight.delete(key);
  }
}

/** Handle one parsed message (or a batch). Returns what to send back, or null for nothing. */
export async function handleMessage(msg: unknown, cwd = process.cwd(), session?: McpSession): Promise<object | null> {
  if (Array.isArray(msg)) {
    if (!msg.length) return rpcError(null, -32600, 'Invalid Request');
    const replies = (await Promise.all(msg.map((m) => handleOne(m, cwd, session)))).filter((r) => r !== null);
    return replies.length ? replies : null;
  }
  return handleOne(msg, cwd, session);
}

/** Serve MCP on stdin/stdout until stdin closes. */
export function runMcpServer(
  input: Readable = process.stdin,
  output: Writable = process.stdout,
  cwd = process.cwd(),
): Promise<void> {
  const send = (msg: object) => output.write(`${JSON.stringify(msg)}\n`);
  const lines = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
  const session = new McpSession();
  const pending = new Set<Promise<void>>();
  // If the client has gone away there is nobody to answer: stop quietly instead of crashing on a closed pipe.
  output.on('error', () => lines.close());
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      send(rpcError(null, -32700, 'Parse error'));
      return;
    }
    const job = handleMessage(msg, cwd, session)
      .then((reply) => {
        if (reply) send(reply);
      })
      .catch(() => undefined);
    pending.add(job);
    void job.finally(() => pending.delete(job));
  });
  return new Promise((done) => {
    lines.on('close', () => {
      void Promise.allSettled([...pending]).then(() => done());
    });
  });
}
