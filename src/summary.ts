import { shortWhere } from './checks/common.js';
import { gradeText } from './grade.js';
import { needsScopeLine, SECURITY_GRADE_LABEL, securityScopeLine } from './coverage-blind-spots.js';
import { notReadLines } from './not-read.js';
import { md, mdCode } from './sanitize.js';
import type { Finding, Report } from './types.js';

/**
 * Text for one line of Markdown (a list item or a table cell): text from scanned files can't add links, HTML or
 * @mentions, and "|" and line breaks can't break a table. See src/sanitize.ts.
 */
export function escapeCell(text: string): string {
  return md(text);
}

function findingLine(f: Finding): string {
  const where = f.location ? ` (${mdCode(shortWhere(f.location))})` : '';
  return `- ${md(f.title)}${where}`;
}

/** The per-category Markdown table shared by the job summary and the pull request comment. */
export function categoryTable(report: Report): string[] {
  const out = ['| Category | Grade | Critical | Warnings | To check |', '|---|:---:|---:|---:|---:|'];
  for (const c of report.categories) {
    if (c.skipped || !c.applicable || c.notChecked) {
      out.push(
        `| ${c.name} | - | | | ${c.skipped ? 'skipped' : c.notChecked ? 'not checked' : escapeCell(c.note ?? 'not used')} |`,
      );
      continue;
    }
    const crit = c.findings.filter((f) => f.severity === 'critical').length;
    const warn = c.findings.filter((f) => f.severity === 'warning').length;
    out.push(`| ${c.name} | ${c.grade ?? '-'} | ${crit} | ${warn} | ${c.manual.length} |`);
  }
  return out;
}

/**
 * The two grades as Markdown, with the scope line under an A or B security grade (an A there is not "secure").
 * Nothing for a live site scan, which has one grade.
 */
export function gradeLines(report: Report): string[] {
  const g = report.grades;
  if (!g) return [];
  const out = [
    `**${SECURITY_GRADE_LABEL}:** ${g.security.grade ?? '-'} · **Launch readiness:** ${g.launch.grade ?? '-'}`,
    '',
  ];
  if (needsScopeLine(g.security.grade)) out.push(securityScopeLine(report, md, mdCode), '');
  return out;
}

/** What was not checked, as Markdown (the job summary, the pull request comment and LAUNCH_FIXES.md). */
export function notReadMd(report: Report): string[] {
  const lines = notReadLines(report);
  return lines.length ? [...lines.map((l) => `**${md(l)}**  `), ''] : [];
}

/**
 * Markdown for the GitHub Actions job summary page (the GITHUB_STEP_SUMMARY file):
 * the grade, a category table, and the critical and warning titles with file:line.
 */
export function renderStepSummary(report: Report): string {
  const all = report.categories.flatMap((c) => c.findings);
  const critical = all.filter((f) => f.severity === 'critical');
  const warnings = all.filter((f) => f.severity === 'warning');

  const out: string[] = [
    `## Launch Doctor: grade ${gradeText(report)}`,
    '',
    `**${escapeCell(report.verdict)}** · ${md(report.projectName)} · ${report.filesScanned} ${report.mode === 'live' ? 'requests' : 'files'} checked`,
    '',
    ...(report.historyCut ? [`**${md(report.historyCut)}**`, ''] : []),
    ...notReadMd(report),
    ...gradeLines(report),
    ...categoryTable(report),
    '',
  ];

  if (critical.length) {
    out.push(`### Critical (${critical.length})`, '', ...critical.map(findingLine), '');
  }
  if (warnings.length) {
    out.push(`### Warnings (${warnings.length})`, '', ...warnings.map(findingLine), '');
  }
  if (!critical.length && !warnings.length && !report.ungraded) out.push('No problems found in what was checked.', '');
  return out.join('\n');
}
