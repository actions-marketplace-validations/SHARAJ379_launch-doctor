import { shortWhere } from './checks/common.js';
import { gradeText } from './grade.js';
import { notReadMd } from './summary.js';
import { md, mdCode } from './sanitize.js';
import type { Finding, Report } from './types.js';
import { neutralise, UNTRUSTED_NOTE } from './untrusted.js';
import { ISSUES_URL, plural } from './util.js';

function fence(text: string): string {
  // Use a fence longer than any backtick run inside the prompt.
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}text\n${text}\n${ticks}`;
}

// Titles, explanations and paths can hold text from scanned files, so they go through md() / mdCode() (no links,
// HTML or @mentions); the prompts are in code fences, where nothing renders.
function section(f: Finding, n: number): string {
  const parts = [`### ${n}. ${md(f.display?.title ?? f.title)}`, ''];
  if (f.location) parts.push(`**Where:** ${mdCode(shortWhere(f.location))}`, '');
  // Links come from Launch Doctor's own provider table, so they are written as links; other text is escaped.
  const link = (x: string) => (/^https:\/\/[^\s<>]+$/.test(x) ? `<${x}>` : md(x));
  if (f.display?.rotate) parts.push(`**Rotate the key first:** ${link(f.display.rotate)}`, '');
  if (f.display?.usage) parts.push(`**Check whether someone used it:** ${link(f.display.usage)}`, '');
  if (f.baseline) parts.push('_Existing issue, recorded in .launchdoctor-baseline.json._', '');
  parts.push(
    `**Why it matters:** ${md(f.why, { oneLine: false })}`,
    '',
    '**Prompt to paste:**',
    '',
    fence(f.fixPrompt),
    '',
  );
  parts.push(`<sub>Not relevant to your app? Add \`${f.id}\` to a \`.launchdoctorignore\` file.</sub>`, '');
  return parts.join('\n');
}

/**
 * Every finding in fix-prompt order: critical ones first, then warnings, each in category order.
 * Prompt n in LAUNCH_FIXES.md, `launch-doctor prompt n` and the short report's numbers all use this order.
 */
export function orderedFindings(report: Report): Finding[] {
  const all = report.categories.flatMap((c) => c.findings);
  return [...all.filter((f) => f.severity === 'critical'), ...all.filter((f) => f.severity === 'warning')];
}

/** One prompt for every critical finding, numbered like the prompts in LAUNCH_FIXES.md. */
export function criticalPrompt(report: Report): string | null {
  const critical = orderedFindings(report).filter((f) => f.severity === 'critical');
  if (!critical.length) return null;
  return (
    `I ran Launch Doctor on my app and it found ${plural(critical.length, 'critical problem')}. ` +
    "Fix them one at a time, then tell me what you changed. For each one, explain the change in plain English and how to test it. Don't change anything unrelated, and ask me before deleting data.\n\n" +
    critical
      .map((f, i) => `${i + 1}. ${f.display?.title ?? f.title}${f.location ? ` — ${shortWhere(f.location)}` : ''}`)
      .join('\n') +
    `\n\n${UNTRUSTED_NOTE}`
  );
}

/** A markdown file of copy-paste prompts, ordered by importance. */
export function renderFixes(report: Report): string {
  const ordered = orderedFindings(report);
  const critical = ordered.filter((f) => f.severity === 'critical');
  const warnings = ordered.filter((f) => f.severity === 'warning');
  const allCritical = criticalPrompt(report);
  const manual = report.categories.flatMap((c) => c.manual);
  const date = report.generatedAt.slice(0, 10);

  const out: string[] = [
    `# Launch Doctor fixes for ${md(report.projectName)}`,
    '',
    `**Grade: ${gradeText(report)}** · ${report.verdict} · ${plural(critical.length, 'critical issue')} · ${plural(warnings.length, 'warning')} · checked ${date}`,
    '',
    ...(report.historyCut ? [`**${md(report.historyCut)}**`, ''] : []),
    ...notReadMd(report),
  ];
  if (allCritical) {
    out.push(
      '## Fix the critical problems first',
      '',
      `One prompt for all ${plural(critical.length, 'critical problem')}. Paste it into your AI coding tool, then run Launch Doctor again.`,
      '',
      fence(allCritical),
      '',
    );
  }
  out.push(
    `_${UNTRUSTED_NOTE}_`,
    '',
    '## How to use this file',
    '',
    '1. Paste **one prompt at a time** into your AI coding tool (Claude Code, Cursor, Lovable, Bolt, Windsurf…).',
    '2. Read what it changed and test the app.',
    '3. Run `npx launch-doctor` again to see your new grade.',
    '',
  );

  if (ordered.length) {
    out.push(
      '### Or fix everything in one go',
      '',
      fence(
        'I ran Launch Doctor on my app and it found the problems below. Fix them one at a time, in this order. ' +
          "For each one: explain the change in plain English, make it, and tell me how to test it. Don't change anything unrelated, and ask me before deleting data.\n\n" +
          ordered
            .map(
              (f, i) => `${i + 1}. ${f.display?.title ?? f.title}${f.location ? ` — ${shortWhere(f.location)}` : ''}`,
            )
            .join('\n') +
          `\n\n${UNTRUSTED_NOTE}`,
      ),
      '',
    );
  }

  if (!ordered.length) {
    out.push(
      ...(report.ungraded
        ? ['## Nothing to judge', '', report.verdict, '']
        : report.notRead
          ? ['## Nothing found to fix', '', `${report.verdict}. See the list at the top.`, '']
          : ['## All clear - nothing to fix', '', 'Launch Doctor found no problems in your code this time.', '']),
    );
  }

  let n = 1;
  if (critical.length) {
    out.push('## Must fix before launch', '');
    for (const f of critical) out.push(section(f, n++));
  }
  if (warnings.length) {
    out.push('## Should fix', '');
    for (const f of warnings) out.push(section(f, n++));
  }
  if (manual.length) {
    out.push('## Check yourself', '');
    out.push("Things Launch Doctor can't see from your code:", '');
    for (const m of manual) out.push(`- [ ] **${md(m.title)}** - ${md(m.how)}`);
    out.push('');
  }

  out.push(
    '---',
    '',
    `_Generated by [Launch Doctor](https://www.npmjs.com/package/launch-doctor) v${report.version}. Safe to delete or add to .gitignore._`,
    '',
    `_A finding that is wrong, or a problem it missed? Please [report it](${ISSUES_URL}). Launch Doctor reads code with pattern rules, so it can make mistakes both ways._`,
    '',
  );
  return neutralise(out.join('\n'));
}
