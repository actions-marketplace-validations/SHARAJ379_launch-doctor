import { shortWhere } from './checks/common.js';
import { orderedFindings } from './fixes.js';
import { needsScopeLine, SECURITY_GRADE_LABEL, securityScopeLine } from './coverage-blind-spots.js';
import { CLEAN_VERDICT, GRADE_GROUPS, uncheckedSecurity, warningsVerdict } from './grade.js';
import { notReadLabels, nothingReadMessage } from './not-read.js';
import { bannerLines, bold, dim, gradeColor, green, noticeLines, red, wrap, yellow } from './report.js';
import type { CategoryResult, Finding, GroupGrade, Report } from './types.js';
import { ISSUES_LIST_URL, plural } from './util.js';

/** How many findings "FIX THESE FIRST" shows. */
export const TOP_FINDINGS = 3;

export interface ShortReportOptions {
  /** Where LAUNCH_FIXES.md was written, if it was. */
  fixFile?: string;
  /** Where --report wrote .launchdoctor/report.md, if it did. */
  reportFile?: string;
  /** The last recorded overall grade ("B (82) on 30 Nov 2026"). */
  lastRecorded?: string;
  banner?: boolean;
  /**
   * What to type after `npx launch-doctor` to scan the same project again: "", " ./my-app" or " --demo".
   * Used in the "Next" commands.
   */
  target?: string;
  /** The built-in demo: LAUNCH_FIXES.md is never written for it. */
  demo?: boolean;
}

/** Short names for the "Checked ..." line of a clean report. */
const SHORT_NAMES: Record<string, string> = {
  secrets: 'secrets',
  database: 'database',
  access: 'access control',
  payments: 'payments',
  costs: 'AI costs',
  email: 'email',
  monitoring: 'monitoring',
  legal: 'legal pages',
  'first-impressions': 'first impressions',
};

/**
 * Every number the short report shows, worked out in one place so they always add up.
 * Baseline findings (already accepted) are left out, as in the full report.
 */
export interface ShortCounts {
  /** New critical findings: the verdict's number, and the sum of the critical counts on the two grade rows. */
  critical: number;
  security: { critical: number; warning: number };
  launch: { critical: number; warning: number };
  /** The findings under FIX THESE FIRST, with their fix-prompt numbers. */
  top: { finding: Finding; n: number }[];
  /** What the "Also:" line counts: everything not shown under FIX THESE FIRST. */
  also: { critical: number; warning: number; polish: number; manual: number };
  baseline: number;
}

export function shortCounts(report: Report): ShortCounts {
  const ordered = orderedFindings(report);
  const fresh = ordered.filter((f) => !f.baseline);
  const inGroup = (ids: readonly string[]) => {
    const cats = report.categories.filter((c) => ids.includes(c.id));
    return new Set(cats.flatMap((c) => c.findings));
  };
  const security = inGroup(GRADE_GROUPS.security);
  const launch = inGroup(GRADE_GROUPS.launch);
  const count = (set: Set<Finding>, severity: string, list: Finding[] = fresh) =>
    list.filter((f) => set.has(f) && f.severity === severity).length;

  const top = fresh.slice(0, TOP_FINDINGS).map((finding) => ({ finding, n: ordered.indexOf(finding) + 1 }));
  const rest = fresh.slice(TOP_FINDINGS);
  return {
    critical: fresh.filter((f) => f.severity === 'critical').length,
    security: { critical: count(security, 'critical'), warning: count(security, 'warning') },
    launch: { critical: count(launch, 'critical'), warning: count(launch, 'warning') },
    top,
    also: {
      critical: rest.filter((f) => f.severity === 'critical').length,
      warning: count(security, 'warning', rest),
      polish: count(launch, 'warning', rest),
      manual: report.categories.reduce((sum, c) => sum + c.manual.length, 0),
    },
    baseline: ordered.length - fresh.length,
  };
}

function gradeRow(
  label: string,
  g: GroupGrade | undefined,
  parts: string[],
  hidden = 0,
  unchecked: string[] = [],
  unread: string[] = [],
  noA: string[] = [],
): string {
  const letter = g?.grade ? bold(gradeColor(g.grade)(g.grade)) : dim('-');
  // "all good" only next to an A: a lower grade with nothing listed means its findings are in the baseline.
  const missed = [...unchecked, ...unread];
  const quiet =
    g?.grade === 'A'
      ? missed.length
        ? dim(`nothing found (not checked: ${missed.join(', ')})`)
        : green('all good')
      : dim(hidden ? `${plural(hidden, 'finding')} in your baseline` : 'see --verbose');
  const summary = !g?.grade
    ? dim('not checked')
    : parts.length
      ? parts.join(dim(' · '))
      : g.grade === 'B' && !hidden && noA.length
        ? yellow(`nothing found, but not checked: ${[...new Set([...noA, ...missed])].join(', ')}`)
        : quiet;
  return `  ${label.padEnd(18)}${letter}   ${summary}`;
}

/** "a, b and c" */
function list(items: string[]): string {
  return items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** The first sentence of a longer explanation, for findings that have no short reason of their own. */
function firstSentence(text: string): string {
  const m = /^(.+?[.!?])(?:\s|$)/.exec(text.trim());
  return (m ? m[1]! : text.trim()).replace(/\.$/, '');
}

/** "Launch Doctor v0.4.1 · my-app · 13 files · Vite, React, Supabase +2", with the stack shortened to fit. */
function headerLine(report: Report, width: number): string {
  const base = `Launch Doctor v${report.version} · ${report.projectName} · ${plural(report.filesScanned, 'file')}`;
  let stack = report.stack;
  const text = (items: string[], more: number) =>
    items.length ? ` · ${items.join(', ')}${more ? ` +${more}` : ''}` : more ? ` · +${more}` : '';
  while (stack.length && 2 + base.length + text(stack, report.stack.length - stack.length).length > width) {
    stack = stack.slice(0, -1);
  }
  const rest = text(stack, report.stack.length - stack.length);
  return `  ${bold(`Launch Doctor v${report.version}`)}${dim(base.slice(`Launch Doctor v${report.version}`.length) + rest)}`;
}

function findingLines(f: Finding, n: number, width: number): string[] {
  const indent = ' '.repeat(5);
  const title = f.display?.title ?? f.title;
  const [first, ...more] = wrap(title, width - indent.length, '');
  const lines = [`  ${bold(`${n}.`.padEnd(3))}${bold(first ?? '')}`, ...more.map((l) => `${indent}${bold(l)}`)];
  const reason = f.display?.reason ?? firstSentence(f.why);
  const where = f.location ? shortWhere(f.location) : '';
  if (where && indent.length + where.length + 2 + reason.length <= width) {
    lines.push(`${indent}${where}  ${dim(reason)}`);
  } else {
    if (where) lines.push(`${indent}${where}`);
    lines.push(...wrap(reason, width - indent.length, indent).map(dim));
  }
  if (f.display?.rotate) lines.push(`${indent}${yellow('Rotate the key first:')} ${f.display.rotate}`);
  return lines;
}

/** Rows of "command   what it does", with the descriptions lined up and wrapped to the width. */
function commandRows(rows: [string, string][], width: number): string[] {
  const col = Math.max(...rows.map(([cmd]) => cmd.length));
  const descIndent = 4 + col + 3;
  const out: string[] = [];
  for (const [cmd, desc] of rows) {
    if (width - descIndent < 24) {
      out.push(`    ${cmd}`, ...wrap(desc, width - 6, '      ').map(dim));
      continue;
    }
    const [first, ...more] = wrap(desc, width - descIndent, '');
    out.push(`    ${cmd.padEnd(col)}   ${dim(first ?? '')}`, ...more.map((l) => ' '.repeat(descIndent) + dim(l)));
  }
  return out;
}

/** Optional extras this run did not look at, for the clean verdict. */
function notChecked(report: Report): string[] {
  const out: string[] = [];
  const byId = new Map(report.categories.map((c) => [c.id, c] as [string, CategoryResult]));
  // Email is named below, with what to do about it.
  for (const c of report.categories)
    if (c.notChecked && c.id !== 'email') out.push((SHORT_NAMES[c.id] ?? c.name).toString());
  for (const c of report.categories) if (c.skipped) out.push(`${SHORT_NAMES[c.id] ?? c.name} (skipped)`);
  const email = byId.get('email');
  const dns = email?.manual.find((m) => m.id === 'email-dns');
  if (email?.applicable && dns) out.push(`email DNS (${/--domain/.test(dns.how) ? 'add --domain' : 'run online'})`);
  const secrets = byId.get('secrets');
  const history =
    secrets?.findings.some((f) => f.id === 'secret-in-history') ||
    secrets?.passed.some((p) => /git history/i.test(p) && !/not checked/i.test(p));
  if (report.historyCut) out.push('older git history');
  else if (secrets?.applicable && !history) out.push('git history (add --history)');
  out.push(...notReadLabels(report));
  out.push('your live site (launch-doctor scan <url>)');
  return out;
}

/**
 * The default terminal report: the verdict, two grades, the three things to fix first and what to do next.
 * `--verbose` (and --ci, --changed, --staged, --pr-comment and live scans) print the full report instead.
 */
export function renderShortReport(report: Report, opts: ShortReportOptions = {}): string {
  const width = Math.max(60, Math.min(100, process.stdout.columns || 80));
  const counts = shortCounts(report);
  const lines: string[] = [''];
  if (opts.banner) lines.push(...bannerLines());
  lines.push(headerLine(report, width), ...noticeLines(report), '');

  // 1. Verdict
  // Problems hidden by the baseline still count in the grades, so they count here too.
  const all = orderedFindings(report);
  const hidden = all.filter((f) => f.baseline);
  const hiddenCritical = hidden.filter((f) => f.severity === 'critical').length;
  const warnings = all.filter((f) => f.severity === 'warning').length;
  const baselineNote = () =>
    wrap(
      'The baseline (.launchdoctor-baseline.json) hides problems you accepted earlier; they still count in the grades. List them with --no-baseline.',
      width - 2,
      '  ',
    ).map(dim);
  if (counts.critical) {
    lines.push(`  ${bold(red(`NOT READY TO LAUNCH: ${plural(counts.critical, 'critical problem')}`))}`);
  } else if (hiddenCritical) {
    // Before the warnings: a hidden critical problem is still an F.
    const verb = hiddenCritical === 1 ? 'is' : 'are';
    lines.push(
      `  ${bold(red(`NOT READY TO LAUNCH: ${plural(hiddenCritical, 'critical problem')} ${verb} in your baseline`))}`,
    );
    lines.push(...baselineNote());
  } else if (warnings) {
    const grades = [report.grades?.security.grade, report.grades?.launch.grade];
    lines.push(`  ${bold(yellow(warningsVerdict(warnings, grades, report.categories)))}`);
    if (hidden.length) lines.push(...baselineNote());
  } else {
    lines.push(`  ${bold(report.ungraded || report.notRead ? yellow(report.verdict) : green(CLEAN_VERDICT))}`);
    const ran = report.categories
      .filter((c) => c.applicable && !c.skipped && !c.notChecked)
      .map((c) => SHORT_NAMES[c.id] ?? c.name);
    const checked = ran.length
      ? `Checked ${list(ran)} in ${plural(report.filesScanned, 'file')}.`
      : `Checked ${plural(report.filesScanned, 'file')}.`;
    lines.push(...wrap(checked, width - 2, '  ').map(dim));
    lines.push(
      ...wrap(
        "Can't check: your dashboard settings (Supabase, Stripe, hosting), backups, real sign-ins.",
        width - 2,
        '  ',
      ).map(dim),
    );
    lines.push(...wrap(`Not checked: ${notChecked(report).join(', ')}.`, width - 2, '  ').map(dim));
  }
  lines.push('');

  // 2. The two grades
  const parts = (c: { critical: number; warning: number }, warningWord: string) => [
    ...(c.critical ? [red(`${c.critical} critical`)] : []),
    ...(c.warning ? [yellow(plural(c.warning, warningWord))] : []),
  ];
  const hiddenIn = (ids: readonly string[]) =>
    report.categories
      .filter((c) => ids.includes(c.id))
      .reduce((n, c) => n + c.findings.filter((f) => f.baseline).length, 0);
  const uncheckedIn = (ids: readonly string[]) =>
    report.categories
      .filter((c) => ids.includes(c.id) && (c.notChecked || c.skipped))
      .map((c) => SHORT_NAMES[c.id] ?? c.name);
  lines.push(
    gradeRow(
      SECURITY_GRADE_LABEL,
      report.grades?.security,
      parts(counts.security, 'warning'),
      hiddenIn(GRADE_GROUPS.security),
      uncheckedIn(GRADE_GROUPS.security),
      notReadLabels(report),
      uncheckedSecurity(report.categories).map((c) => SHORT_NAMES[c.id] ?? c.name),
    ),
  );
  lines.push(
    gradeRow(
      'Launch readiness',
      report.grades?.launch,
      parts(counts.launch, 'warning'),
      hiddenIn(GRADE_GROUPS.launch),
      uncheckedIn(GRADE_GROUPS.launch),
      report.notRead ? ['some files'] : [],
    ),
  );
  if (needsScopeLine(report.grades?.security.grade)) {
    lines.push(...wrap(securityScopeLine(report), width - 2, '  ').map(dim));
  }
  if (opts.lastRecorded) {
    lines.push(
      `  ${dim(`Overall grade ${report.ungraded ? '-' : `${report.grade} (${report.score})`}. Last recorded grade: ${opts.lastRecorded}`)}`,
    );
  }
  lines.push('');

  // 3. The three things to fix first
  if (counts.top.length) {
    lines.push(`  ${bold('FIX THESE FIRST')}`, '');
    for (const { finding, n } of counts.top) lines.push(...findingLines(finding, n, width), '');
  }

  // 4. Everything else, counted
  const also = [
    ...(counts.also.critical ? [red(`${counts.also.critical} more critical`)] : []),
    ...(counts.also.warning + counts.also.polish
      ? [yellow(plural(counts.also.warning + counts.also.polish, 'warning'))]
      : []),
    ...(counts.also.manual ? [`${counts.also.manual} to check yourself`] : []),
  ];
  if (also.length) lines.push(`  Also: ${also.join(dim(' · '))}`);
  if (counts.baseline) {
    lines.push(
      `  ${dim(`${plural(counts.baseline, 'existing issue')} (baseline) not shown. Use --no-baseline to list them.`)}`,
    );
  }
  if (report.ignored) {
    lines.push(
      `  ${dim(`${plural(report.ignored, 'item')} hidden by .launchdoctorignore or launch-doctor-ignore comments`)}`,
    );
  }
  for (const id of report.unknownIgnoreIds) {
    lines.push(`  ${dim(`Warning: "${id}" in .launchdoctorignore doesn't match any check (typo?)`)}`);
  }
  if (also.length || counts.baseline || report.ignored || report.unknownIgnoreIds.length) lines.push('');

  // 5. What to do next
  const target = opts.target ?? '';
  const rows: [string, string][] = [];
  const first = counts.top[0];
  if (first) rows.push([`npx launch-doctor prompt ${first.n}${target} --copy`, `copy the fix prompt for ${first.n}`]);
  if (opts.fixFile) {
    const anyCritical = orderedFindings(report).some((f) => f.severity === 'critical');
    rows.push([
      opts.fixFile,
      anyCritical ? 'every fix prompt, starting with one for all critical problems' : 'every fix prompt',
    ]);
  }
  rows.push([`npx launch-doctor${target} --verbose`, 'the full report']);
  // The demo's folder is deleted after the scan, so it has nowhere to write a report.
  if (opts.reportFile) rows.push([opts.reportFile, 'every finding explained']);
  else if (!opts.demo)
    rows.push([`npx launch-doctor${target} --report`, 'every finding explained, in .launchdoctor/report.md']);
  lines.push(`  ${bold('Next')}`, ...commandRows(rows, width));
  if (opts.demo && !opts.fixFile)
    lines.push(`    ${dim('On your own project, every fix prompt is saved to LAUNCH_FIXES.md.')}`);
  lines.push('');

  lines.push(`  ${dim(`Wrong finding? ${ISSUES_LIST_URL}`)}`, '');
  if (opts.demo) lines.push('  This was a built-in sample app, not your project.', '');
  return `${lines.join('\n')}\n`;
}

function messageWidth(): number {
  return Math.max(60, Math.min(100, process.stdout.columns || 80));
}

/** First run in a folder with nothing to read: an explanation instead of a grade. */
export function renderEmptyFolder(report: Report, root: string): string {
  const width = messageWidth();
  const unread = nothingReadMessage(report, root);
  if (unread) {
    const title = `  ${bold('Launch Doctor')} ${dim(`v${report.version}`)}`;
    return ['', title, '', ...wrap(unread, width - 2, '  '), '', ''].join('\n');
  }
  return [
    '',
    `  ${bold('Launch Doctor')} ${dim(`v${report.version}`)}`,
    '',
    ...wrap(`Nothing to check here: no project files were found in ${root}.`, width - 2, '  '),
    ...wrap(
      "Run it inside your app's folder (the one with package.json, requirements.txt or similar), or try it on a built-in sample app: npx launch-doctor --demo",
      width - 2,
      '  ',
    ),
    '',
    '',
  ].join('\n');
}

/** A project in a language whose code the checks don't read: an explanation instead of a meaningless grade. */
export function renderOtherLanguage(report: Report, found: { language: string; marker: string }): string {
  const width = messageWidth();
  return [
    '',
    `  ${bold('Launch Doctor')} ${dim(`v${report.version} · ${report.projectName}`)}`,
    '',
    ...wrap(
      `This looks like a ${found.language} project (${found.marker}). Launch Doctor's checks are written for JavaScript, TypeScript and Python apps, so it can't give this project a grade.`,
      width - 2,
      '  ',
    ),
    ...wrap('It can still check your deployed site from the outside:', width - 2, '  '),
    '    npx launch-doctor scan https://your-site.com',
    '',
    '',
  ].join('\n');
}
