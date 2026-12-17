#!/usr/bin/env node
import { appendFileSync, existsSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { shouldShowBanner } from './banner.js';
import { applyBaseline, BASELINE_FILE, loadBaseline, writeBaseline } from './baseline.js';
import type { ChangeMode } from './changed.js';
import { shortWhere } from './checks/common.js';
import {
  CoreError,
  changedPaths,
  findFinding,
  findingDetails,
  gradeHistory,
  projectRoot,
  promptNumber,
  scan as scanProject,
  withDemo,
} from './core.js';
import { removeOnSignal } from './demo.js';
import { doctorLines, renderDoctor } from './doctor.js';
import { orderedFindings, renderFixes } from './fixes.js';
import { git } from './git.js';
import { explainGitHubError, postPrFeedback, prContextFromEnv } from './github.js';
import { failingFindings, gradeText } from './grade.js';
import {
  BADGE_FILE,
  DAMAGED_GRADES_FILE,
  describeEntry,
  entryFor,
  GRADES_FILE,
  gradesFileDamaged,
  headCommit,
  loadGrades,
  recordGrade,
  renderGradeTable,
} from './grades.js';
import { falseAlarmUrl } from './false-alarm.js';
import { DEFAULT_HISTORY_DEPTH } from './history.js';
import { type HookKind, runHook } from './hook.js';
import { PRE_COMMIT_EXIT_CODE, pinnedPackage, setupHooks, upgradeHooks } from './hooks-setup.js';
import { CATEGORY_IDS, categoriesLeft } from './index.js';
import {
  badgeUrl,
  ensureGitignore,
  FIXES_FILE,
  GRADES_BRANCH,
  githubRepo,
  INIT_IGNORES,
  keepOutOfGit,
  LIVE_FIXES_FILE,
  mcpSetupText,
  runInit,
  windowsPackage,
} from './init.js';
import { runLiveScan } from './live.js';
import { runMcpServer } from './mcp.js';
import { nothingReadMessage } from './not-read.js';
import { assertConfigRef, findGitRoot } from './project.js';
import { copyToClipboard, separateProjects, separateProjectsNote } from './prompt.js';
import { bold, dim, renderReport, wrap } from './report.js';
import { REPORT_FILE, renderReportMd } from './report-md.js';
import { writeInside, writeRegularFile } from './safe-fs.js';
import { renderSarif } from './sarif.js';
import { renderEmptyFolder, renderOtherLanguage, renderShortReport } from './short-report.js';
import { renderStepSummary } from './summary.js';
import type { Report, Severity } from './types.js';
import { version } from './version.js';

const HELP = `
  ${bold('Launch Doctor')} - a pre-launch checkup for vibe-coded apps

  ${bold('Usage')}
    npx launch-doctor [folder] [options]
    npx launch-doctor init [folder]     Create .launchdoctorignore and a GitHub Actions workflow
    npx launch-doctor init --hooks      Set up checks for Claude Code, Cursor and git commits
    npx launch-doctor init --hooks --upgrade
                                        Move those hooks onto this version (only the launch-doctor command changes)
    npx launch-doctor init --monitor    Add a GitHub Actions workflow that re-checks the project every week
    npx launch-doctor init --mcp        Print the setup for Claude Code, Cursor and Claude Desktop (changes nothing)
    npx launch-doctor grades [folder]   Show the grades saved with --record
    npx launch-doctor doctor [folder]   Check that Launch Doctor works in this folder (reads only, writes nothing)
    npx launch-doctor explain <n> [folder]
                                        What finding n means: why it matters, how to confirm and fix it
    npx launch-doctor prompt <n> [folder] [--copy]
                                        Print fix prompt n (the numbers in the report and LAUNCH_FIXES.md)
    npx launch-doctor report-false-alarm [finding id] [folder]
                                        Print a link to a prefilled GitHub issue (nothing is sent)
    npx launch-doctor scan <url>        Check your deployed site (exposed files, source maps, open Supabase tables, headers)
    npx launch-doctor mcp               Start an MCP server so Claude Code, Cursor and other AI tools can run checks

  ${bold('Options')}
    --domain <domain>     Domain you send email from (checks SPF / DKIM / DMARC)
    --out <file>          Where to save the fix prompts (default: LAUNCH_FIXES.md in the project)
    --no-file             Don't write the fix prompts file
    --json                Print the full report as JSON (no fix file unless --out is given)
    --sarif <file>        Also write a SARIF 2.1.0 file (for GitHub code scanning)
    --pr-comment          On a GitHub pull request, post a summary comment and inline fix prompts
    --offline             Skip network checks (email DNS)
    --online              Also check dependencies against OSV.dev and npm (sends package names and versions)
    --ci                  Exit with code 1 on findings at or above --fail-on (no fix file unless --out)
    --fail-on <level>     With --ci, the lowest severity that fails: critical (default) or warning
    --only <ids>          Run only these categories (comma-separated)
    --skip <ids>          Skip these categories (comma-separated)
    --history             Also look for keys still in git history
    --history-depth <n>   How many commits --history reads (default 500)
    --update-baseline     Save today's findings to .launchdoctor-baseline.json as accepted
    --no-baseline         Ignore .launchdoctor-baseline.json and show every finding
    --record              Save the grade to .launchdoctor/grades.json and redraw .launchdoctor/badge.svg
    --config-from <ref>   Read .launchdoctorignore and the baseline from this git ref (a branch,
                          tag or commit) instead of the folder, and ignore inline ignore comments on
                          lines changed since then. The GitHub Action uses it so a pull request
                          can't silence its own findings
    --changed             Only report on files changed since the last commit (fast, for hooks)
    --staged              Only report on files staged for the next commit (for a pre-commit hook)
    --pre-commit          With --ci, exit 42 (not 1) for problems, so a hook can tell them from a failure to run
    --demo                Scan a built-in sample app full of mistakes
    --verbose             Show the full report: every category and every finding
    --report              Also write .launchdoctor/report.md: every finding explained, with its fix prompt number
    --copy                With prompt <n>, copy the fix prompt to the clipboard
    --no-banner           Don't print the ASCII banner (it only shows in an interactive terminal)
    -h, --help            Show this help
    -v, --version         Show the version
    --                    End of the options: what follows is the folder, even if its name starts with "-"

  ${bold('Live site')}
    npx launch-doctor scan <url> --no-db   Run "launch-doctor scan --help" for the options

  ${bold('Categories')}
    ${CATEGORY_IDS().join(', ')}

  ${bold('Ignoring findings')}
    .launchdoctorignore            one finding id or path per line
    // launch-doctor-ignore <id>   comment on (or above) a line to silence one finding there

  ${bold('GitHub Actions')}
    When GITHUB_STEP_SUMMARY is set, a Markdown summary is added to the job summary page.
    When GITHUB_OUTPUT is set, the grade, score and counts are saved as step outputs.
    --pr-comment needs GITHUB_TOKEN and "permissions: pull-requests: write".

  ${bold('Examples')}
    npx launch-doctor
    npx launch-doctor ./my-app --domain myapp.com
    npx launch-doctor --ci --fail-on warning
`;

interface Args {
  path?: string;
  domain?: string;
  out?: string;
  writeFile: boolean;
  json: boolean;
  offline: boolean;
  online: boolean;
  ci: boolean;
  preCommit: boolean;
  failOn: Severity;
  /** --fail-on was given (it only changes anything with --ci). */
  failOnSet: boolean;
  only?: string[];
  skip?: string[];
  sarif?: string;
  prComment: boolean;
  updateBaseline: boolean;
  baseline: boolean;
  changeMode?: ChangeMode;
  configFrom?: string;
  history: boolean;
  historyDepth: number;
  record: boolean;
  demo: boolean;
  banner: boolean;
  verbose: boolean;
  report: boolean;
  help: boolean;
  version: boolean;
}

function setChangeMode(current: ChangeMode | undefined, next: ChangeMode): ChangeMode {
  if (current && current !== next) fail('Use either --changed or --staged, not both');
  return next;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    writeFile: true,
    json: false,
    offline: false,
    online: false,
    ci: false,
    preCommit: false,
    failOn: 'critical',
    failOnSet: false,
    prComment: false,
    updateBaseline: false,
    baseline: true,
    history: false,
    historyDepth: DEFAULT_HISTORY_DEPTH,
    record: false,
    demo: false,
    banner: true,
    verbose: false,
    report: false,
    help: false,
    version: false,
  };
  let optionsEnded = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (!v || v.startsWith('--')) fail(`${a} needs a value`);
      return v!;
    };
    // After "--" everything is the folder, even a name that starts with "-".
    if (optionsEnded || a === '--') {
      if (!optionsEnded) optionsEnded = true;
      else if (!args.path) args.path = a;
      else fail(`Unexpected argument ${a}`);
      continue;
    }
    if (a === '-h' || a === '--help') args.help = true;
    else if (a === '-v' || a === '--version') args.version = true;
    else if (a === '--json') args.json = true;
    else if (a === '--offline') args.offline = true;
    else if (a === '--online') args.online = true;
    else if (a === '--ci') args.ci = true;
    else if (a === '--pre-commit') args.preCommit = true;
    else if (a === '--demo') args.demo = true;
    else if (a === '--no-banner') args.banner = false;
    else if (a === '--verbose') args.verbose = true;
    else if (a === '--report') args.report = true;
    else if (a === '--pr-comment') args.prComment = true;
    else if (a === '--no-file') args.writeFile = false;
    else if (a === '--update-baseline') args.updateBaseline = true;
    else if (a === '--no-baseline') args.baseline = false;
    else if (a === '--record') args.record = true;
    else if (a === '--changed') args.changeMode = setChangeMode(args.changeMode, 'changed');
    else if (a === '--staged') args.changeMode = setChangeMode(args.changeMode, 'staged');
    else if (a === '--config-from') args.configFrom = value();
    else if (a.startsWith('--config-from=')) args.configFrom = a.slice(14);
    else if (a === '--history') args.history = true;
    else if (a === '--history-depth') args.historyDepth = depthArg(value());
    else if (a.startsWith('--history-depth=')) args.historyDepth = depthArg(a.slice(16));
    else if (a === '--domain') args.domain = cleanDomain(value());
    else if (a.startsWith('--domain=')) args.domain = cleanDomain(a.slice(9));
    else if (a === '--fail-on' || a.startsWith('--fail-on=')) {
      args.failOn = severityArg(a === '--fail-on' ? value() : a.slice(10));
      args.failOnSet = true;
    } else if (a === '--only') args.only = categoriesArg(a, value());
    else if (a.startsWith('--only=')) args.only = categoriesArg('--only', a.slice(7));
    else if (a === '--skip') args.skip = categoriesArg(a, value());
    else if (a.startsWith('--skip=')) args.skip = categoriesArg('--skip', a.slice(7));
    else if (a === '--sarif') args.sarif = value();
    else if (a.startsWith('--sarif=')) args.sarif = a.slice(8);
    else if (a === '--out') args.out = value();
    else if (a.startsWith('--out=')) args.out = a.slice(6);
    else if (a.startsWith('-')) fail(`Unknown option ${a}. Run with --help to see the options.`);
    else if (!args.path) args.path = a;
    else fail(`Unexpected argument ${a}`);
  }
  if ((args.only || args.skip) && !categoriesLeft(args.only, args.skip).length) {
    fail(
      '--only and --skip leave no category to check, so there would be no grade. Name at least one category in --only that --skip does not remove.',
    );
  }
  // Machine-readable and CI runs shouldn't leave files behind unless asked to.
  if ((args.json || args.ci) && !args.out) args.writeFile = false;
  if (args.failOnSet && !args.ci) {
    process.stderr.write(
      'launch-doctor: --fail-on only changes the exit code together with --ci, so it was ignored.\n',
    );
  }
  const ignored: [boolean, string][] = [
    [args.historyDepth !== DEFAULT_HISTORY_DEPTH && !args.history, '--history-depth only works with --history'],
    [Boolean(args.out) && args.writeFile === false && !args.json && !args.ci, '--no-file means --out is not written'],
    [Boolean(args.domain) && Boolean(args.offline), '--offline skips the email DNS check that --domain is for'],
  ];
  for (const [when, why] of ignored) if (when) process.stderr.write(`launch-doctor: ${why}, so it was ignored.\n`);
  if (args.online && args.offline) fail('--online and --offline contradict each other: choose one');
  if (args.online && (args.only || args.skip))
    fail('--online checks the whole project, so leave out --only and --skip');
  if (args.updateBaseline && args.baseline === false) fail('Use either --update-baseline or --no-baseline, not both');
  for (const [flag, value] of [
    ['--sarif', args.sarif],
    ['--out', args.out],
  ] as const) {
    if (value === '-')
      fail(`${flag} -: standard output is not supported here, give a file name (for example ${flag} report.out)`);
  }
  return args;
}

function categoriesArg(flag: string, input: string): string[] {
  const ids = input
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const unknown = ids.filter((id) => !CATEGORY_IDS().includes(id));
  if (!ids.length || unknown.length) {
    fail(`${flag}: unknown category "${unknown.join('", "') || input}". Use: ${CATEGORY_IDS().join(', ')}`);
  }
  return ids;
}

/** The `--only`/`--skip` a scan used, to repeat after `prompt <n>` so the number means the same finding. */
function scopeFlags(only?: string[], skip?: string[]): string {
  return `${only ? ` --only ${only.join(',')}` : ''}${skip ? ` --skip ${skip.join(',')}` : ''}`;
}

function depthArg(input: string): number {
  const n = Number(input);
  if (!Number.isInteger(n) || n < 1)
    fail(`--history-depth must be a whole number of commits (1 or more), not "${input}"`);
  return n;
}

function severityArg(input: string): Severity {
  if (input === 'critical' || input === 'warning') return input;
  fail(`--fail-on must be "critical" or "warning", not "${input}"`);
}

/** "https://www.MyApp.com/pricing" -> "myapp.com" */
function cleanDomain(input: string): string {
  const domain = input
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .replace(/^www\./i, '')
    .toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) fail(`"${input}" doesn't look like a domain (example: myapp.com)`);
  return domain;
}

/** Run a core call; a CoreError (folder not found, not a git repository...) becomes the usual usage error. */
function core<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof CoreError) fail(err.message);
    throw err;
  }
}

/** Notes about a written file go to stderr, so they never mix into --json output. */
function tell(notes: string[]): void {
  // A warning about a tracked file, and the lines after it, are not dimmed: they need to be read.
  const warning = notes.findIndex((n) => n.startsWith('WARNING'));
  for (const [i, note] of notes.entries()) {
    process.stderr.write(`  ${warning >= 0 && i >= warning ? note : dim(note)}\n`);
  }
}

/** A file we could not write, in a sentence a person can act on instead of "ENOENT ... .tmp". */
function writeProblem(target: string, err: unknown): string {
  const code = (err as NodeJS.ErrnoException).code;
  const name = relative(process.cwd(), target) || target;
  try {
    if (statSync(target).isDirectory())
      return `Couldn't write ${name}: it is a folder. Give a file name, for example --out fixes.md.`;
  } catch {
    // Not there yet: the usual case.
  }
  if (code === 'ENOENT')
    return `Couldn't write ${name}: the folder ${dirname(target)} does not exist. Create it first.`;
  if (code === 'EPERM' || code === 'EACCES' || code === 'EROFS')
    return `Couldn't write ${name}: no permission to save files in ${dirname(target)}. Use --no-file, or --out with a folder you can write to.`;
  return `Couldn't write ${name}: ${(err as Error).message}`;
}

function fail(message: string): never {
  process.stderr.write(`launch-doctor: ${message}\n`);
  process.exit(2);
}

function init(argv: string[]): void {
  const hooks = argv.includes('--hooks');
  const monitor = argv.includes('--monitor');
  const upgrade = argv.includes('--upgrade');
  const mcpSetup = argv.includes('--mcp');
  const rest = argv.filter((a) => a !== '--hooks' && a !== '--monitor' && a !== '--upgrade' && a !== '--mcp');
  const extra = rest.filter((a) => a.startsWith('-'));
  if (extra.length) fail(`init only takes --hooks, --hooks --upgrade, --monitor or --mcp (got ${extra.join(' ')})`);
  if ([hooks, monitor, mcpSetup].filter(Boolean).length > 1) {
    fail('Run "init --hooks", "init --monitor" and "init --mcp" one at a time');
  }
  if (upgrade && !hooks) fail('--upgrade goes with --hooks: launch-doctor init --hooks --upgrade');
  if (rest.length > 1) fail('init takes at most one folder');
  const root = resolve(rest[0] ?? '.');
  if (existsSync(root) && !statSync(root).isDirectory())
    fail(`${root} is a file, not a folder: give the folder that contains it`);
  if (!existsSync(root)) fail(`Folder not found: ${root}`);
  if (mcpSetup) {
    // Printed only: the user's Claude Code, Cursor and Claude Desktop settings are never edited.
    process.stdout.write(mcpSetupText(root, pinnedPackage()));
    return;
  }
  if (hooks && upgrade) {
    upgradeHooksCommand(root);
    return;
  }
  if (hooks) {
    const result = setupHooks(root);
    for (const f of result.created)
      process.stdout.write(`  created  ${f}
`);
    for (const f of result.updated)
      process.stdout.write(`  updated  ${f} ${dim('(a launch-doctor hook was added; your other settings are untouched)')}
`);
    for (const [f, why] of result.skipped)
      process.stdout.write(`  skipped  ${f} ${dim(`(${why})`)}
`);
    return;
  }
  const { created, skipped } = runInit(root, { monitor });
  for (const f of created) process.stdout.write(`  created  ${f}\n`);
  for (const f of skipped) process.stdout.write(`  skipped  ${f} ${dim('(already exists)')}\n`);
  if (!monitor) {
    const results = INIT_IGNORES.map((line) => [line, ensureGitignore(root, line)] as const);
    const added = results.filter(([, r]) => r === 'created' || r === 'updated').map(([line]) => line);
    if (added.length) {
      const how = results.some(([, r]) => r === 'created') ? 'created' : 'updated';
      process.stdout.write(`  ${how}  .gitignore ${dim(`(added ${added.join(', ')}: these stay on your computer)`)}\n`);
    } else if (results.some(([, r]) => r === 'skipped')) {
      process.stdout.write(
        `  skipped  .gitignore ${dim(`(a link or special file: add ${INIT_IGNORES.join(', ')} to it yourself)`)}\n`,
      );
    }
    for (const file of [FIXES_FILE, LIVE_FIXES_FILE]) {
      // The lines are in place now, so this only has something to say when git already tracks the file.
      for (const note of keepOutOfGit(root, file).filter((n) => !n.startsWith('Left '))) {
        process.stdout.write(`  ${note}\n`);
      }
    }
  }
  if (monitor && created.length) {
    const repo = githubRepo(git(root, ['remote', 'get-url', 'origin'])) ?? undefined;
    process.stdout.write(
      `\n  It runs every Monday and keeps grades.json and badge.svg on the ${GRADES_BRANCH} branch\n` +
        `  (never on your default branch). Show the grade in your README:\n` +
        `    ![Launch Doctor grade](${badgeUrl(repo)})\n` +
        `  ${dim('To check your deployed site too, add a repository variable named LAUNCH_DOCTOR_URL.')}\n`,
    );
  }
}

/** `init --hooks --upgrade`: show the lines that change, then write them. */
function upgradeHooksCommand(root: string): void {
  const result = upgradeHooks(root);
  const out = (line: string) => process.stdout.write(`${line}\n`);
  for (const c of result.changed) {
    out(`  ${c.file}`);
    for (const line of c.before) out(`    - ${line}`);
    for (const line of c.after) out(`    + ${line}`);
    const what = c.file.endsWith('pre-commit')
      ? "the lines between Launch Doctor's markers"
      : 'the launch-doctor command';
    out(`  upgraded  ${c.file} ${dim(`(only ${what} changed)`)}`);
  }
  for (const [f, spec] of result.current) out(`  up to date  ${f} ${dim(`(${spec})`)}`);
  for (const f of result.unpinned) {
    out(
      `  not changed  ${f} ${dim('(a launch-doctor hook without a version, which always runs the newest release; to pin it, remove that hook and run "init --hooks")')}`,
    );
  }
  for (const [f, why] of result.skipped) out(`  skipped  ${f} ${dim(`(${why})`)}`);
  if (!result.changed.length && !result.current.length && !result.unpinned.length) {
    out(`  ${dim(`No launch-doctor hooks found. Set them up with: npx "${pinnedPackage()}" init --hooks`)}`);
  }
}

/** `launch-doctor doctor [folder]`: is Launch Doctor working in this folder? Read only. */
async function doctor(argv: string[]): Promise<void> {
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(
      '\n  launch-doctor doctor [folder]  Check that Launch Doctor works in this folder. It only reads: nothing is written.\n\n',
    );
    return;
  }
  const extra = argv.filter((a) => a.startsWith('-'));
  if (extra.length) fail(`doctor takes only a folder (got ${extra.join(' ')})`);
  if (argv.length > 1) fail('doctor takes at most one folder');
  const root = core(() => projectRoot(argv[0] ?? '.'));
  const report = await scanProject({ root, offline: true, baseline: false });
  const lines = doctorLines(root, report);
  process.stdout.write(renderDoctor(lines));
  if (lines.some((l) => l.level === 'problem')) process.exitCode = 1;
}

/** `launch-doctor report-false-alarm [finding id] [folder]`: print a prefilled issue link. Sends nothing. */
async function reportFalseAlarm(argv: string[]): Promise<void> {
  const usage = 'launch-doctor report-false-alarm [finding id] [folder]';
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write(
      `\n  ${usage}\n\n  Prints a link to a prefilled GitHub issue. It opens nothing and sends nothing.\n  The finding id is the 8 characters "launch-doctor explain <n>" shows after "id".\n\n`,
    );
    return;
  }
  const [id, folder, more] = argv;
  if (argv.some((a) => a.startsWith('-')) || more !== undefined) fail(`Usage: ${usage}`);
  let finding: ReturnType<typeof findFinding> = null;
  if (id !== undefined) {
    // Ids only: this scan is offline, so a report's numbers could point at another finding here.
    if (!/^[0-9a-f]{8}$/i.test(id))
      fail('report-false-alarm takes a finding id (8 characters), which "launch-doctor explain <n>" shows');
    const root = core(() => projectRoot(folder ?? '.'));
    finding = findFinding(await scanProject({ root, offline: true }), id);
    if (!finding)
      fail(`No finding ${id} in this folder. Run "launch-doctor report-false-alarm" without an id for a blank form.`);
  }
  process.stdout.write(
    `\nOpen this link to report a false alarm. Nothing has been sent.\n\n${falseAlarmUrl(version(), finding ?? undefined)}\n\n` +
      'In the form, say what was wrong in your own words, and remove anything private before you submit: the issue is public.\n',
  );
}

/** `launch-doctor grades [folder] [--json]`: the grades saved with --record, newest first. */
function grades(argv: string[]): void {
  const json = argv.includes('--json');
  const rest = argv.filter((a) => a !== '--json');
  const extra = rest.filter((a) => a.startsWith('-'));
  if (extra.length) fail(`grades only takes --json (got ${extra.join(' ')})`);
  if (rest.length > 1) fail('grades takes at most one folder');
  const entries = core(() => gradeHistory(rest[0] ?? '.'));
  if (!entries.length && core(() => gradesFileDamaged(projectRoot(rest[0] ?? '.')))) {
    fail(
      `${GRADES_FILE} is damaged, so the grade history can't be shown. Fix or delete it. The next --record keeps a copy as ${DAMAGED_GRADES_FILE} and starts a new history.`,
    );
  }
  if (json) process.stdout.write(`${JSON.stringify(entries, null, 2)}\n`);
  else process.stdout.write(renderGradeTable(entries));
}

/** The JSON an AI tool sends to a hook on stdin. A terminal has nothing to send. */
async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

async function hook(argv: string[]): Promise<void> {
  const kind = argv[0];
  if (kind !== 'claude' && kind !== 'cursor') {
    fail(
      'hook needs the tool it runs for: "launch-doctor hook claude" or "launch-doctor hook cursor". Set both up with "launch-doctor init --hooks".',
    );
  }
  const result = await runHook(kind as HookKind, await readStdin());
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
}

const MCP_HELP = `
  ${bold('launch-doctor mcp')} - an MCP server for Claude Code, Cursor and other AI coding tools

  ${bold('Usage')}
    npx launch-doctor mcp [folder]   Your AI tool starts this itself and talks to it over stdin and stdout.
                                     The tools read only that folder (default: the one it starts in).
    npx launch-doctor init --mcp     Print the exact setup commands and JSON for your tools

  ${bold('Tools it offers')}
    scan_project      Check a project folder: the grades and a short list of findings, each with an id
    explain_finding   What one finding means, how to confirm it and how to fix it
    fix_prompt        The fix prompt for one finding
    rescan            Check again after a fix, and say which findings are gone
    grade_history     The grades saved with --record
    scan_url          Check a deployed site from the outside (the only tool that uses the network)
    list_checks       List the categories and finding ids
    list_findings     Every finding, a page at a time (ids, titles, file:line, severity)
    fix_plan          What to fix first: findings grouped by root cause, in order, code change or needs a human
    coverage          What the scan checked and could not see: categories, files, limits, blind spots
    verify_fix        Check that one fix worked: fixed, still there, moved, new problems, or could not check
    grade_path        What holds the grade down, and the fewest fixes that reach each better grade
    compare           What changed since the first scan of the session, or since the last recorded grade

  ${bold('Set it up')}
    Claude Code    claude mcp add launch-doctor -- npx -y "${pinnedPackage()}" mcp
    On Windows     claude mcp add launch-doctor -- cmd /c npx -y ${windowsPackage(pinnedPackage())} mcp
    Cursor         add to .cursor/mcp.json:
                   { "mcpServers": { "launch-doctor": { "command": "npx", "args": ["-y", "${pinnedPackage()}", "mcp"] } } }
    "launch-doctor init --mcp" prints the exact setup for this folder.
`;

async function mcp(argv: string[]): Promise<void> {
  if (argv.some((a) => a === '-h' || a === '--help')) {
    process.stdout.write(MCP_HELP);
    return;
  }
  const options = argv.filter((a) => a.startsWith('-'));
  if (options.length || argv.length > 1) {
    fail(`mcp takes only a project folder (got ${argv.join(' ')}). Run "launch-doctor mcp --help" for setup.`);
  }
  // The project the tools read: the given folder, or the folder the AI tool started the server in.
  await runMcpServer(
    process.stdin,
    process.stdout,
    core(() => projectRoot(argv[0] ?? '.')),
  );
}

const SCAN_HELP = `
  ${bold('launch-doctor scan')} - check your deployed site from the outside

  ${bold('Usage')}
    npx launch-doctor scan <url> [options]

  ${bold('Options')}
    --out <file>          Where to save the fix prompts (default: LAUNCH_FIXES_LIVE.md in the current folder)
    --no-file             Don't write the fix prompts file
    --json                Print the full report as JSON
    --ci                  Exit with code 1 on findings at or above --fail-on
    --fail-on <level>     With --ci, the lowest severity that fails: critical (default) or warning
    --no-db               Don't test Supabase tables with the public key found in the page
    --no-banner           Don't print the ASCII banner (it only shows in an interactive terminal)
    -h, --help            Show this help

  Only scan sites you own or are allowed to test. The scan makes a few dozen ordinary GET requests
  and never changes anything. Database rows are never saved or shown.
`;

async function scan(argv: string[]): Promise<void> {
  let url: string | undefined;
  let out: string | undefined;
  let writeFile = true;
  let json = false;
  let ci = false;
  let failOn: Severity = 'critical';
  let skipDatabase = false;
  let banner = true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (!v || v.startsWith('--')) fail(`${a} needs a value`);
      return v!;
    };
    if (a === '-h' || a === '--help') {
      process.stdout.write(SCAN_HELP);
      return;
    }
    if (a === '--json') json = true;
    else if (a === '--ci') ci = true;
    else if (a === '--no-file') writeFile = false;
    else if (a === '--no-db') skipDatabase = true;
    else if (a === '--no-banner') banner = false;
    else if (a === '--out') out = value();
    else if (a.startsWith('--out=')) out = a.slice(6);
    else if (a === '--fail-on') failOn = severityArg(value());
    else if (a.startsWith('--fail-on=')) failOn = severityArg(a.slice(10));
    else if (a.startsWith('-')) fail(`Unknown option ${a}. Run "launch-doctor scan --help" to see the options.`);
    else if (!url) url = a;
    else fail(`Unexpected argument ${a}`);
  }
  if (!url) fail('scan needs a web address, for example: npx launch-doctor scan https://myapp.com');
  if ((json || ci) && !out) writeFile = false;

  let report: Report;
  try {
    report = await runLiveScan(url!, { skipDatabase });
  } catch (err) {
    fail((err as Error).message);
  }

  let fixFile: string | undefined;
  const hasSomething = report.counts.critical + report.counts.warning > 0;
  if (writeFile && hasSomething) {
    const target = out ? resolve(process.cwd(), out) : resolve(process.cwd(), LIVE_FIXES_FILE);
    try {
      writeRegularFile(target, renderFixes(report));
      const rel = relative(process.cwd(), target);
      fixFile = rel && !rel.startsWith('..') ? rel : target;
      // The live scan writes into whatever folder you are in: only a project's .gitignore is touched.
      const here = process.cwd();
      if (!out && (findGitRoot(here) || existsSync(join(here, '.gitignore'))))
        tell(keepOutOfGit(here, LIVE_FIXES_FILE));
    } catch (err) {
      process.stderr.write(`${dim(writeProblem(target, err))}
`);
      if (out) process.exitCode = 2;
    }
  }

  const stepSummary = process.env.GITHUB_STEP_SUMMARY;
  if (stepSummary) {
    try {
      appendFileSync(
        stepSummary,
        `${renderStepSummary(report)}
`,
      );
    } catch {
      // the summary is optional
    }
  }
  writeStepOutputs(report);

  if (json)
    process.stdout.write(`${JSON.stringify(report, null, 2)}
`);
  else {
    const showBanner = shouldShowBanner({
      wanted: banner && !ci && !out,
      isTTY: !!process.stdout.isTTY,
      columns: process.stdout.columns,
      env: process.env,
    });
    process.stdout.write(renderReport(report, { fixFile, banner: showBanner }));
  }
  if (ci && failingFindings(report, failOn).length > 0) process.exitCode = 1;
}

/** On GitHub Actions, save the grade and counts as step outputs (steps.<id>.outputs.grade and so on). */
function writeStepOutputs(report: Report): void {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const lines = [
    `grade=${gradeText(report)}`,
    `score=${report.score ?? ''}`,
    `critical=${report.counts.critical}`,
    `warnings=${report.counts.warning}`,
  ];
  try {
    appendFileSync(file, `${lines.join('\n')}\n`);
  } catch (err) {
    process.stderr.write(`${dim(`Couldn't write the GitHub step outputs: ${(err as Error).message}`)}\n`);
  }
}

/** --pr-comment: post the results to the pull request. Never fails the run; problems are explained on stderr. */
async function commentOnPr(report: Report, root: string): Promise<void> {
  const ctx = prContextFromEnv(root);
  if (typeof ctx === 'string') {
    process.stderr.write(`\n  ${dim(`--pr-comment: skipped, ${ctx}.`)}\n`);
    return;
  }
  try {
    const r = await postPrFeedback(report, ctx);
    const parts = [`summary comment ${r.summary}`, `${r.posted} new inline comment${r.posted === 1 ? '' : 's'}`];
    if (r.alreadyPosted) parts.push(`${r.alreadyPosted} already posted earlier`);
    if (r.overLimit) parts.push(`${r.overLimit} more listed in the summary only`);
    process.stderr.write(`\n  ${dim(`Pull request #${ctx.number}: ${parts.join(', ')}.`)}\n`);
    if (r.inlineError) process.stderr.write(`  ${dim(r.inlineError)}\n`);
  } catch (err) {
    process.stderr.write(`\n  ${dim(explainGitHubError(err))}\n`);
  }
}

/** A path as it would be typed in a shell: quoted when it has spaces or other special characters. */
function shellArg(s: string): string {
  return /^[\w./:\\-]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`;
}

/**
 * "Checking Secrets & keys..." on one terminal line while a long scan runs. Nothing for the first second,
 * so quick scans never show it, and the line is cleared before the report is printed.
 */
function progressLine(): { update: (step: string) => void; clear: () => void } {
  const start = Date.now();
  let shown = 0;
  return {
    update(step) {
      if (Date.now() - start < 1000) return;
      const text = `  Checking ${step}...`;
      process.stdout.write(`\r${text.padEnd(shown)}`);
      shown = text.length;
    },
    clear() {
      if (shown) process.stdout.write(`\r${' '.repeat(shown)}\r`);
      shown = 0;
    },
  };
}

const PROMPT_HELP = `
  ${bold('launch-doctor prompt')} - print one fix prompt, or copy it to the clipboard

  ${bold('Usage')}
    npx launch-doctor prompt <n> [folder] [options]

  The numbers are the ones in the report and in LAUNCH_FIXES.md: critical problems first, then the rest.

  ${bold('Options')}
    --copy                Copy the prompt to the clipboard (clip, pbcopy, wl-copy or xclip)
    --only <ids>, --skip <ids>  Use the same categories as the scan that printed the number
    --demo                Use the built-in sample app
    --offline             Skip network checks (email DNS)
    --domain <domain>     Domain you send email from
    -h, --help            Show this help
`;

/** For prompt and explain in a folder with nothing to check: usually the wrong folder, not a clean app. */
function noProjectFiles(report: Report): string {
  const root = report.root;
  const unread = nothingReadMessage(report, root);
  if (unread) return unread;
  return `No project files were found in ${root}. Run this inside your app's folder (the one with package.json, requirements.txt or similar), or try npx launch-doctor --demo`;
}

/** `launch-doctor prompt <n> [folder] [--copy]`: print (or copy) one fix prompt. */
async function prompt(argv: string[]): Promise<void> {
  let n: string | undefined;
  let folder: string | undefined;
  let copy = false;
  let demo = false;
  let offline = false;
  let domain: string | undefined;
  let only: string[] | undefined;
  let skip: string[] | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '-h' || a === '--help') {
      process.stdout.write(PROMPT_HELP);
      return;
    }
    if (a === '--only' || a === '--skip') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) fail(`${a} needs a value`);
      if (a === '--only') only = categoriesArg(a, v!);
      else skip = categoriesArg(a, v!);
    } else if (a.startsWith('--only=')) only = categoriesArg('--only', a.slice(7));
    else if (a.startsWith('--skip=')) skip = categoriesArg('--skip', a.slice(7));
    else if (a === '--copy') copy = true;
    else if (a === '--demo') demo = true;
    else if (a === '--offline') offline = true;
    else if (a === '--domain') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) fail('--domain needs a value');
      domain = cleanDomain(v!);
    } else if (a.startsWith('--domain=')) domain = cleanDomain(a.slice(9));
    else if (/^-\d+$/.test(a)) fail('Prompt numbers start at 1. Run "launch-doctor" to see the numbers.');
    else if (a.startsWith('-')) fail(`Unknown option ${a}. Run "launch-doctor prompt --help" to see the options.`);
    else if (n === undefined) {
      // A fix-prompt number (1, 2...) or a finding's id from the report (8 hexadecimal characters).
      if (!(/^\d+$/.test(a) && Number(a) >= 1) && !/^[0-9a-f]{8}$/i.test(a)) {
        fail(`prompt needs a prompt number (1 or more) or a finding id, not "${a}"`);
      }
      n = a;
    } else if (!folder) folder = a;
    else fail(`Unexpected argument ${a}`);
  }
  if (n === undefined) fail('prompt needs a number, for example: npx launch-doctor prompt 1 --copy');
  if (demo && folder) fail('--demo uses a built-in sample app, so leave out the folder');

  const request = (root: string) => scanProject({ root, offline: demo || offline, domain, only, skip });
  const report = demo ? await withDemo(request) : await request(core(() => projectRoot(folder ?? '.')));
  if (report.filesScanned === 0) fail(noProjectFiles(report));
  // The numbers prompt <n> accepts: every finding in report order, baseline ones included (counts already include them).
  const total = orderedFindings(report).length;
  const finding = findFinding(report, n!);
  if (!finding) {
    fail(
      !/^\d+$/.test(n!)
        ? `No finding with id ${n} in this project (ids come from the report; they change when the line changes).`
        : total
          ? `There ${total === 1 ? 'is only 1 fix prompt' : `are only ${total} fix prompts`}, so there is no prompt ${n}.`
          : 'There are no fix prompts: Launch Doctor found nothing to fix.',
    );
  }
  n = String(promptNumber(report, finding!));
  const title = finding!.display?.title ?? finding!.title;
  if (copy) {
    if (copyToClipboard(finding!.fixPrompt)) {
      process.stdout.write(`Copied fix prompt ${n}: ${title}\n`);
      return;
    }
    process.stdout.write(
      'No clipboard tool was found (clip, pbcopy, wl-copy or xclip), so here is the prompt to copy yourself.\n\n',
    );
  }
  process.stdout.write(`Fix prompt ${n}: ${title}\n\n${finding!.fixPrompt}\n`);
}

/** `launch-doctor explain <n|id> [folder] [--demo]`: what one finding means, from the same core as the MCP tool. */
async function explain(argv: string[]): Promise<void> {
  let demo = false;
  let offline = false;
  let domain: string | undefined;
  let only: string[] | undefined;
  let skip: string[] | undefined;
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--only' || a === '--skip') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) fail(`${a} needs a value`);
      if (a === '--only') only = categoriesArg(a, v!);
      else skip = categoriesArg(a, v!);
    } else if (a.startsWith('--only=')) only = categoriesArg('--only', a.slice(7));
    else if (a.startsWith('--skip=')) skip = categoriesArg('--skip', a.slice(7));
    else if (a === '--demo') demo = true;
    else if (a === '--offline') offline = true;
    else if (a === '--domain') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) fail('--domain needs a value');
      domain = cleanDomain(v!);
    } else if (a.startsWith('--domain=')) domain = cleanDomain(a.slice(9));
    else if (a.startsWith('-')) fail(`explain only takes --demo, --offline, --domain, --only and --skip (got ${a})`);
    else rest.push(a);
  }
  const [key, folder, more] = rest;
  if (!key || more)
    fail('explain needs one finding: a number from the report or its id, for example: launch-doctor explain 1');
  if (demo && folder) fail('--demo uses a built-in sample app, so leave out the folder');
  // The same scan as the report and `prompt` (with the email DNS check unless --offline), so n is the same finding.
  const request = (root: string) => scanProject({ root, offline: demo || offline, domain, only, skip });
  const report = demo ? await withDemo(request) : await request(core(() => projectRoot(folder ?? '.')));
  if (report.filesScanned === 0) fail(noProjectFiles(report));
  const finding = findFinding(report, key!);
  if (!finding) fail(`No finding ${key} in this project. Run launch-doctor first to see the numbers and ids.`);
  const d = findingDetails(report, finding!);
  const e = d.explanation;
  const out = [
    '',
    `  ${bold(`${d.number}. ${d.title}`)}`,
    `  ${dim(`${d.severity} · id ${d.ref} · rule ${d.rule}${d.file ? ` · ${shortWhere({ file: d.file, line: d.line })}` : ''}`)}`,
    '',
    ...wrap(d.why, 76, '  '),
    ...(e
      ? [
          ['Why it matters', e.whyItMatters],
          ['How to confirm', e.howToConfirm],
          ['How to fix', e.howToFix],
          ['False alarm?', e.falsePositiveHint],
        ].flatMap(([label, text]) => ['', `  ${bold(label!)}`, ...wrap(text!, 76, '  ')])
      : []),
    ...(d.rotate ? ['', `  ${bold('Rotate the key first:')} ${d.rotate}`] : []),
    ...(d.usage ? [`  ${bold('Check whether someone used it:')} ${d.usage}`] : []),
    '',
    `  ${dim(`The fix prompt: npx launch-doctor prompt ${d.number}${demo ? ' --demo' : folder ? ` ${shellArg(folder)}` : ''}${scopeFlags(only, skip)} --copy`)}`,
    '',
  ];
  process.stdout.write(`${out.join('\n')}\n`);
}

async function main(): Promise<void> {
  if (process.argv[2] === 'init') {
    // A file init can't write (a read-only folder, a file where a folder should be) is explained, not a crash.
    try {
      return init(process.argv.slice(3));
    } catch (err) {
      fail(`init couldn't write its files: ${(err as Error).message}`);
    }
  }
  if (process.argv[2] === 'scan') return scan(process.argv.slice(3));
  if (process.argv[2] === 'mcp') return mcp(process.argv.slice(3));
  if (process.argv[2] === 'hook') return hook(process.argv.slice(3));
  if (process.argv[2] === 'grades') return grades(process.argv.slice(3));
  if (process.argv[2] === 'doctor') return doctor(process.argv.slice(3));
  if (process.argv[2] === 'prompt') return prompt(process.argv.slice(3));
  if (process.argv[2] === 'explain') return explain(process.argv.slice(3));
  if (process.argv[2] === 'report-false-alarm') return reportFalseAlarm(process.argv.slice(3));
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  if (args.version) {
    process.stdout.write(`${version()}\n`);
    return;
  }

  if (args.demo) {
    if (args.path) fail('--demo scans a built-in sample app, so leave out the folder');
    if (args.online) fail('--demo never uses the network, so leave out --online');
    args.offline = true;
    if (!args.out) args.writeFile = false;
  }

  // The demo's folder is only known once the core creates it.
  let root = args.demo ? '' : core(() => projectRoot(args.path ?? '.'));

  if (args.report) {
    // The report describes the whole project, in the project's own .launchdoctor/ folder.
    if (args.demo) fail('--report writes to the project folder, so it needs a real project, not --demo');
    if (args.changeMode) fail(`--report describes the whole project, so it can't be used with --${args.changeMode}`);
  }

  if (args.record) {
    // A recorded grade is compared with the next one, so it has to be for the whole project.
    if (args.demo) fail('--record needs a real project folder, not --demo');
    if (args.only || args.skip) fail('--record saves the grade for the whole project, so leave out --only and --skip');
  }

  if (args.configFrom) {
    if (args.demo) fail('--config-from needs a real project folder, not --demo');
    if (args.updateBaseline)
      fail('--config-from reads the baseline from git, so it cannot be used with --update-baseline');
    try {
      assertConfigRef(root, args.configFrom);
    } catch (err) {
      fail((err as Error).message);
    }
  }

  let onlyFiles: string[] | undefined;
  if (args.changeMode) {
    const flag = `--${args.changeMode}`;
    if (args.demo) fail(`${flag} needs a real project folder, not --demo`);
    for (const [on, name] of [
      [args.updateBaseline, '--update-baseline'],
      [args.prComment, '--pr-comment'],
      [args.history, '--history'],
      [args.record, '--record'],
      [args.online, '--online'],
    ] as const) {
      if (on) fail(`${flag} reports on some files only, so it can't be used with ${name}`);
    }
    const mode = args.changeMode;
    onlyFiles = core(() => changedPaths(root, mode));
    // A partial report must not overwrite LAUNCH_FIXES.md, which describes the whole project.
    if (!args.out) args.writeFile = false;
  }

  // The short report is the default for a person at a terminal; CI, hooks and pull requests keep the full one.
  const short = !args.verbose && !args.json && !args.ci && !args.changeMode && !args.prComment;
  const progress = short && process.stdout.isTTY ? progressLine() : undefined;

  const request = (dir: string) =>
    scanProject({
      root: dir,
      onProgress: progress?.update,
      offline: args.offline,
      online: args.online,
      domain: args.domain,
      only: args.only,
      skip: args.skip,
      // When updating, start from scratch so every current finding is saved.
      baseline: args.baseline && !args.updateBaseline,
      configFrom: args.configFrom,
      history: args.history ? args.historyDepth : undefined,
      onlyFiles,
    });
  let report: Report;
  // Ctrl+C mid-scan would otherwise leave the demo folder in the temp directory, so the handler goes in first.
  let demoDir: string | undefined;
  const stopDemoCleanup = args.demo ? removeOnSignal(() => demoDir) : undefined;
  try {
    report = args.demo
      ? await withDemo(request, (dir) => {
          root = demoDir = dir;
          if (!args.json)
            process.stdout.write(
              `\n  ${dim('Demo: scanning a sample app with the usual weekend-project mistakes…')}\n`,
            );
        })
      : await request(root);
  } finally {
    progress?.clear();
    stopDemoCleanup?.();
  }

  if (report.gitSkipped) process.stderr.write(`Checks that need git were skipped: ${report.gitSkipped}.\n`);

  if (report.filesScanned === 0) {
    if (!short)
      fail(nothingReadMessage(report, root) ?? `No project files found in ${root}. Run this inside your app's folder.`);
    process.stdout.write(renderEmptyFolder(report, root));
    process.exit(2);
  }

  // A project in a language the checks don't read gets an explanation instead of a meaningless grade.
  const otherLanguage =
    short && !args.updateBaseline && !args.record && !args.sarif && !args.out ? report.otherLanguage : null;
  if (otherLanguage) {
    process.stdout.write(renderOtherLanguage(report, otherLanguage));
    return;
  }

  if (args.updateBaseline) {
    if (args.demo) fail('--update-baseline needs a real project folder, not --demo');
    let saved = 0;
    try {
      saved = writeBaseline(root, report);
    } catch (err) {
      fail(`Couldn't write ${BASELINE_FILE}: ${(err as Error).message}`);
    }
    applyBaseline(report, loadBaseline(root) ?? new Set());
    const msg = `Saved ${saved} finding${saved === 1 ? '' : 's'} to ${BASELINE_FILE}. Future runs (and --ci) only report new problems.`;
    (args.json ? process.stderr : process.stdout).write(`\n  ${dim(msg)}\n`);
  }

  let fixFile: string | undefined;
  const hasSomething = report.counts.critical + report.counts.warning + report.counts.manual > 0;
  const target = args.out
    ? isAbsolute(args.out)
      ? args.out
      : resolve(process.cwd(), args.out)
    : join(root, FIXES_FILE);
  // Rewrite an existing file even when everything passes, so old problems don't linger in it.
  if (args.writeFile && (hasSomething || existsSync(target))) {
    try {
      writeRegularFile(target, renderFixes(report));
      const rel = relative(process.cwd(), target);
      fixFile = rel && !rel.startsWith('..') ? rel : target;
      if (!args.out && !args.demo) tell(keepOutOfGit(root, FIXES_FILE));
    } catch (err) {
      process.stderr.write(`${dim(writeProblem(target, err))}\n`);
      if (args.out) process.exitCode = 2;
    }
  }

  let reportFile: string | undefined;
  if (args.report) {
    const path = join(root, REPORT_FILE);
    try {
      // Never through a .launchdoctor that is a link to another folder: writeInside refuses one.
      writeInside(
        root,
        REPORT_FILE,
        renderReportMd(report, {
          target: `${args.path ? ` ${shellArg(args.path)}` : ''}${scopeFlags(args.only, args.skip)}`,
        }),
      );
      const rel = relative(process.cwd(), path);
      reportFile = rel && !rel.startsWith('..') ? rel.replace(/\\/g, '/') : path;
    } catch (err) {
      process.stderr.write(`${dim(writeProblem(path, err))}
`);
    }
  }

  if (args.sarif) {
    const sarifPath = isAbsolute(args.sarif) ? args.sarif : resolve(process.cwd(), args.sarif);
    const fallbackUri = ['package.json', 'pyproject.toml', 'requirements.txt', 'README.md'].find((f) =>
      existsSync(join(root, f)),
    );
    try {
      writeRegularFile(sarifPath, renderSarif(report, { fallbackUri }));
    } catch (err) {
      fail(writeProblem(sarifPath, err));
    }
  }

  // On GitHub Actions, add a summary to the job's summary page.
  const stepSummary = process.env.GITHUB_STEP_SUMMARY;
  if (stepSummary) {
    try {
      appendFileSync(stepSummary, `${renderStepSummary(report)}\n`);
    } catch (err) {
      process.stderr.write(`${dim(`Couldn't write the GitHub step summary: ${(err as Error).message}`)}\n`);
    }
  }
  writeStepOutputs(report);

  if (args.prComment) await commentOnPr(report, root);

  // The last recorded grade, read before this run adds one. Not for a partial report or the demo.
  const last = args.demo || onlyFiles || args.only || args.skip ? undefined : loadGrades(root).at(-1);
  let recorded: string | undefined;
  if (args.record) {
    try {
      if (report.ungraded) throw new Error(report.verdict);
      const wasDamaged = gradesFileDamaged(root);
      recordGrade(root, entryFor(report, headCommit(root)));
      if (wasDamaged)
        process.stderr.write(
          `\n  ${dim(`${GRADES_FILE} was damaged. A copy is kept as ${DAMAGED_GRADES_FILE}; a new history was started.`)}\n`,
        );
      recorded = `Recorded grade ${report.grade} in ${GRADES_FILE} and ${BADGE_FILE}.`;
    } catch (err) {
      process.stderr.write(`\n  ${dim(`Couldn't record the grade: ${(err as Error).message}`)}\n`);
      process.exitCode = 2;
    }
  }

  if (args.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    const showBanner = shouldShowBanner({
      wanted: args.banner && !args.ci && !args.out && !args.sarif && !args.prComment && !args.changeMode,
      isTTY: !!process.stdout.isTTY,
      columns: process.stdout.columns,
      env: process.env,
    });
    const lastRecorded = last && describeEntry(last);
    const target = `${args.demo ? ' --demo' : args.path ? ` ${shellArg(args.path)}` : ''}${scopeFlags(args.only, args.skip)}`;
    process.stdout.write(
      short
        ? renderShortReport(report, { fixFile, reportFile, lastRecorded, banner: showBanner, target, demo: args.demo })
        : renderReport(report, { fixFile, lastRecorded, banner: showBanner }),
    );
    // Run in the wrong folder (a home folder, the Desktop), the scan mixes several projects into one grade.
    const projects = short && !args.demo ? separateProjects(root) : null;
    if (projects) process.stdout.write(separateProjectsNote(root, projects));
  }
  if (recorded) (args.json ? process.stderr : process.stdout).write(`  ${dim(recorded)}\n\n`);

  if (args.ci && failingFindings(report, args.failOn).length > 0) {
    process.exitCode = args.preCommit ? PRE_COMMIT_EXIT_CODE : 1;
  }
}

main().catch((err) => {
  process.stderr.write(`launch-doctor crashed: ${(err as Error).stack ?? err}\n`);
  process.exit(2);
});
