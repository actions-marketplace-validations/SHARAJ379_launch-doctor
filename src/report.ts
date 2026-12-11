import { BANNER, BANNER_INDENT } from './banner.js';
import { shortWhere } from './checks/common.js';
import { notReadLines } from './not-read.js';
import type { CategoryResult, Finding, Grade, Report } from './types.js';
import { ISSUES_URL, plural } from './util.js';

const useColor =
  !process.env.NO_COLOR && (process.env.FORCE_COLOR ? process.env.FORCE_COLOR !== '0' : !!process.stdout.isTTY);
const paint = (code: string) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);

export const bold = paint('1');
export const dim = paint('2');
export const red = paint('31');
export const green = paint('32');
export const yellow = paint('33');

/** Shown when the scan hit MAX_TOTAL_BYTES (terminal report and MCP). */
export const BYTE_LIMIT_NOTE =
  'Very large project: only the first 128 MB of source files were read, so some files were not checked.';

/** "Left out Twin/: a separate git repository inside this folder. Scan it on its own." */
export function nestedReposNote(repos: string[]): string {
  const names = repos.slice(0, 3).map((p) => `${p}/`);
  const more = repos.length > 3 ? ` and ${repos.length - 3} more` : '';
  return repos.length === 1
    ? `Left out ${names[0]}: a separate git repository inside this folder. Scan it on its own.`
    : `Left out ${repos.length} separate git repositories inside this folder (${names.join(', ')}${more}). Scan them on their own.`;
}

export function gradeColor(grade: Grade): (s: string) => string {
  if (grade === 'A' || grade === 'B') return green;
  if (grade === 'C') return yellow;
  return red;
}

function badge(grade: Grade | null): string {
  if (!grade) return dim('-');
  return bold(gradeColor(grade)(grade));
}

export function wrap(text: string, width: number, indent: string): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    if (current && current.length + 1 + word.length > width) {
      lines.push(indent + current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  if (current) lines.push(indent + current);
  return lines;
}

function categorySummary(c: CategoryResult, partial: boolean, unread: boolean): string {
  if (c.skipped) return dim('skipped');
  if (!c.applicable) return dim(c.note ?? 'not used');
  if (c.notChecked) return dim(c.manual.length ? `not checked · ${c.manual.length} to check` : 'not checked');
  const critical = c.findings.filter((f) => f.severity === 'critical').length;
  const warning = c.findings.filter((f) => f.severity === 'warning').length;
  const parts: string[] = [];
  if (critical) parts.push(red(`${critical} critical`));
  if (warning) parts.push(yellow(`${warning} to fix`));
  if (c.manual.length) parts.push(dim(`${c.manual.length} to check`));
  // A scan of changed files never says "all good": it did not look at the rest.
  if (partial && c.outside) parts.push(yellow(`${plural(c.outside, 'problem')} in files you did not change`));
  else if (!critical && !warning) {
    // "all good" only when everything was read.
    const quiet = partial ? dim('nothing in the changed files') : unread ? dim('nothing found') : green('all good');
    parts.unshift(quiet);
  }
  return parts.join(dim(' · '));
}

const DETAIL_INDENT = '      ';

function findingBlock(f: Finding, width: number): string[] {
  const label = f.severity === 'critical' ? bold(red('[CRITICAL]')) : bold(yellow('[WARN]'));
  const lines = [`  ${label} ${bold(f.title)}`];
  if (f.location) lines.push(`${DETAIL_INDENT}${shortWhere(f.location)}`);
  lines.push(...wrap(f.why, width - DETAIL_INDENT.length, DETAIL_INDENT));
  lines.push('');
  return lines;
}

/** The banner rows, indented, in no colour. */
export function bannerLines(): string[] {
  return BANNER.map((row) => (row ? `${BANNER_INDENT}${row}` : ''));
}

/** Notes under the header: partial report, size limits, a long ignore file, nested repositories. */
export function noticeLines(report: Report): string[] {
  const lines: string[] = [];
  if (report.partial) {
    const n = report.partial.files.length;
    lines.push(
      `  ${yellow(`Only ${plural(n, 'changed file')} ${n === 1 ? 'was' : 'were'} reported on, not the whole project. Run without --changed or --staged for the full grade.`)}`,
    );
  }
  if (report.truncated) lines.push(`  ${yellow('Very large project: only the first 20,000 files were checked.')}`);
  if (report.byteLimitReached) lines.push(`  ${yellow(BYTE_LIMIT_NOTE)}`);
  if (report.historyCut) lines.push(`  ${yellow(report.historyCut)}`);
  if (report.ignoreLinesSkipped) {
    lines.push(
      `  ${yellow(`.launchdoctorignore is very long: only its first 1,000 lines were used (${plural(report.ignoreLinesSkipped, 'line')} skipped).`)}`,
    );
  }
  if (report.nestedRepos?.length) lines.push(`  ${dim(nestedReposNote(report.nestedRepos))}`);
  const width = Math.max(60, Math.min(100, process.stdout.columns || 80));
  for (const line of notReadLines(report)) lines.push(...wrap(line, width - 2, '  ').map(yellow));
  return lines;
}

export function renderReport(
  report: Report,
  opts: {
    fixFile?: string;
    /** The last recorded grade ("B (82) on 30 Nov 2026"), shown under the overall grade. */
    lastRecorded?: string;
    /** Print the ASCII banner above the title. The caller decides (TTY, full scan, width); see shouldShowBanner. */
    banner?: boolean;
  } = {},
): string {
  const width = Math.max(60, Math.min(100, process.stdout.columns || 80));
  const lines: string[] = [''];

  if (opts.banner) lines.push(...bannerLines());
  lines.push(`  ${bold('Launch Doctor')} ${dim(`v${report.version}`)}`);
  const stack = report.stack.length ? ` · ${report.stack.join(', ')}` : '';
  const unit = report.mode === 'live' ? 'request' : 'file';
  lines.push(`  ${dim(`Checked ${report.projectName} · ${plural(report.filesScanned, unit)}${stack}`)}`);
  lines.push(...noticeLines(report));
  lines.push('');
  // A partial scan (--changed, --staged) grades only some files, so it shows no letter for the project.
  lines.push(
    report.partial
      ? `  ${bold('Changed files')}  ${report.verdict}`
      : `  ${bold('Overall grade')}  ${badge(report.ungraded ? null : report.grade)}   ${report.verdict}`,
  );
  if (opts.lastRecorded) lines.push(`  ${dim(`Last recorded grade: ${opts.lastRecorded}`)}`);
  lines.push('');

  const nameWidth = Math.max(...report.categories.map((c) => c.name.length)) + 2;
  for (const c of report.categories) {
    lines.push(
      `  ${badge(report.partial ? null : c.grade)}  ${c.name.padEnd(nameWidth)}${categorySummary(c, Boolean(report.partial), Boolean(report.notRead))}`,
    );
  }
  lines.push('');

  // Baseline findings (already known and accepted) are collapsed into one line.
  const all = report.categories.flatMap((c) => c.findings);
  const fresh = all.filter((f) => !f.baseline);
  const existing = all.length - fresh.length;
  const critical = fresh.filter((f) => f.severity === 'critical');
  const warnings = fresh.filter((f) => f.severity === 'warning');

  if (critical.length) {
    lines.push(`  ${bold(red(`MUST FIX BEFORE LAUNCH (${critical.length})`))}`, '');
    for (const f of critical) lines.push(...findingBlock(f, width));
  }
  if (warnings.length) {
    lines.push(`  ${bold(yellow(`SHOULD FIX (${warnings.length})`))}`, '');
    for (const f of warnings) lines.push(...findingBlock(f, width));
  }
  if (existing) {
    lines.push(
      `  ${dim(`${plural(existing, 'existing issue')} (baseline) not shown. Use --no-baseline to list them.`)}`,
      '',
    );
  }

  const passed = report.categories.flatMap((c) => c.passed);
  if (passed.length) {
    lines.push(`  ${bold(green(`LOOKS GOOD (${passed.length})`))}`);
    for (const p of passed) lines.push(`  ${green('[PASS]')} ${p}`);
    lines.push('');
  }

  const manual = report.categories.flatMap((c) => c.manual);
  if (manual.length) {
    lines.push(`  ${bold(`CHECK YOURSELF (${manual.length})`)}  ${dim("- things we can't see from your code")}`);
    for (const m of manual) {
      lines.push(`  [ ] ${m.title}`);
      lines.push(...wrap(m.how, width - DETAIL_INDENT.length, DETAIL_INDENT).map(dim));
    }
    lines.push('');
  }

  if (report.ignored) {
    lines.push(
      `  ${dim(`${plural(report.ignored, 'item')} hidden by .launchdoctorignore or launch-doctor-ignore comments`)}`,
      '',
    );
  }
  if (report.unknownIgnoreIds.length) {
    for (const id of report.unknownIgnoreIds) {
      lines.push(`  ${dim(`Warning: "${id}" in .launchdoctorignore doesn't match any check (typo?)`)}`);
    }
    lines.push('');
  }

  if (opts.fixFile) {
    lines.push(`  ${bold('Fix prompts saved to')} ${opts.fixFile}`);
    lines.push(
      `  ${dim('Paste them one at a time into Claude Code, Cursor, Lovable or Bolt, then run launch-doctor again.')}`,
    );
    lines.push('');
  }

  lines.push(`  ${dim(`Wrong finding or a missed problem? Please report it: ${ISSUES_URL}`)}`, '');

  return `${lines.join('\n')}\n`;
}
