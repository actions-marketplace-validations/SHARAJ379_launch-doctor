import { shortWhere } from './checks/common.js';
import { coverageReport } from './coverage.js';
import { needsScopeLine, SECURITY_GRADE_LABEL, securityScopeLine } from './coverage-blind-spots.js';
import { coverageNotes, findingDetails } from './core.js';
import { orderedFindings } from './fixes.js';
import { STATE_DIR } from './grades.js';
import { md, mdCode } from './sanitize.js';
import type { Report } from './types.js';
import { ISSUES_URL, plural } from './util.js';

/** Where `--report` writes, relative to the project. */
export const REPORT_FILE = `${STATE_DIR}/report.md`;

/** A link from Launch Doctor's own tables (rotate and usage pages); anything else is escaped text. */
const link = (x: string) => (/^https:\/\/[^\s<>]+$/.test(x) ? `<${x}>` : md(x));

export interface ReportMdOptions {
  /** What to type after `npx launch-doctor prompt <n>` to reach this project: "" or " ./my-app". */
  target?: string;
}

/**
 * `.launchdoctor/report.md`: every finding explained, built from the same core and explanations as `explain` and the
 * MCP server. Each finding points to its fix prompt (`launch-doctor prompt N`) instead of copying it, and no secret
 * value is written: only the file, the line and the masked hint the finding already holds. All text from the scanned
 * project goes through md() / mdCode(), like LAUNCH_FIXES.md.
 */
export function renderReportMd(report: Report, opts: ReportMdOptions = {}): string {
  const target = opts.target ?? '';
  const ordered = orderedFindings(report);
  const g = report.grades;
  const out: string[] = [
    `# Launch Doctor report for ${md(report.projectName)}`,
    '',
    `Launch Doctor ${report.version}, ${report.generatedAt.slice(0, 10)}. ${md(report.verdict)}.`,
    '',
    g
      ? `**${SECURITY_GRADE_LABEL}:** ${g.security.grade ?? '-'} · **Launch readiness:** ${g.launch.grade ?? '-'} · overall ${report.ungraded ? '-' : `${report.grade} (${report.score}/100)`}`
      : `**Grade:** ${report.grade} (${report.score}/100)`,
    '',
    ...(g && needsScopeLine(g.security.grade) ? [securityScopeLine(report, md, mdCode), ''] : []),
    `${plural(report.counts.critical, 'critical problem')} · ${plural(report.counts.warning, 'warning')} · ${report.counts.manual} to check by hand${report.counts.baseline ? ` · ${report.counts.baseline} in the baseline` : ''}`,
    '',
    '## What was checked',
    '',
    ...coverageNotes(report).map((n) => `- ${md(n)}`),
    '',
    '## What it cannot see',
    '',
    ...coverageReport(report).blindSpots.map((b) => `- ${md(b.text)}`),
    '',
  ];

  for (const [heading, severity] of [
    ['Critical', 'critical'],
    ['Warnings', 'warning'],
  ] as const) {
    const list = ordered.filter((f) => f.severity === severity);
    if (!list.length) continue;
    out.push(`## ${heading} (${list.length})`, '');
    for (const f of list) {
      const d = findingDetails(report, f);
      const e = d.explanation;
      const where = d.file ? mdCode(shortWhere({ file: d.file, line: d.line })) : 'the whole project';
      out.push(
        `### ${d.number}. ${md(d.title)}`,
        '',
        `**Where:** ${where} · **Rule:** \`${d.rule}\` · **Id:** \`${d.ref}\`${d.baseline ? ' · in the baseline' : ''}`,
        '',
        `**This finding:** ${md(d.why, { oneLine: false })}`,
        '',
      );
      if (e) {
        out.push(
          `**Why it matters:** ${md(e.whyItMatters)}`,
          '',
          `**How to confirm:** ${md(e.howToConfirm)}`,
          '',
          `**How to fix:** ${md(e.howToFix)}`,
          '',
          `**False alarm?** ${md(e.falsePositiveHint)}`,
          '',
        );
      }
      if (d.rotate) out.push(`**Rotate the key first:** ${link(d.rotate)}`, '');
      if (d.usage) out.push(`**Check whether someone used it:** ${link(d.usage)}`, '');
      out.push(
        `**Fix prompt:** \`npx launch-doctor prompt ${d.number}${target} --copy\` (also number ${d.number} in LAUNCH_FIXES.md)`,
        '',
      );
    }
  }
  if (!ordered.length)
    out.push(
      ...(report.ungraded
        ? ['## Nothing to judge', '', report.verdict, '']
        : [
            '## No problems found',
            '',
            report.notRead
              ? `${report.verdict}. See "What was checked".`
              : 'None of the problems Launch Doctor looks for were found in what was checked.',
            '',
          ]),
    );

  const manual = report.categories.flatMap((c) => c.manual);
  if (manual.length) {
    out.push(`## Check by hand (${manual.length})`, '', "Things Launch Doctor can't see from your code:", '');
    for (const m of manual) out.push(`- [ ] **${md(m.title)}** - ${md(m.how)}`);
    out.push('');
  }
  out.push(
    '---',
    '',
    `_Written by \`launch-doctor --report\`. It is rewritten on every run with \`--report\`; ${STATE_DIR}/ can go in .gitignore. A wrong finding or a missed problem? Please [report it](${ISSUES_URL})._`,
    '',
  );
  return out.join('\n');
}
