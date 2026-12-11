import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SECURITY_GRADE_LABEL, SEE_BLIND_SPOTS, securityScopeLine } from '../src/coverage-blind-spots.js';
import { createDemoProject } from '../src/demo.js';
import { type PrContext, placeFindings, renderPrComment } from '../src/github.js';
import { runDoctor } from '../src/index.js';
import { renderReportMd } from '../src/report-md.js';
import { wrap } from '../src/report.js';
import { renderShortReport } from '../src/short-report.js';
import { renderStepSummary } from '../src/summary.js';
import type { Report } from '../src/types.js';

const ctx: PrContext = {
  apiUrl: 'https://api.github.test',
  serverUrl: 'https://github.test',
  repo: 'octo/app',
  number: 7,
  headSha: 'abcdef1234567890',
  token: 'test-token',
  prefix: '',
};

// Strip ANSI colours and join wrapped lines, so a check can look for a whole sentence.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ANSI colour codes
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ');

/** The demo report, with its security grade set to `grade` (the renderers only read the report). */
async function demoWith(grade: string): Promise<Report> {
  const report = await runDoctor(createDemoProject(), { offline: true, useGit: false });
  assert.ok(report.grades, 'the demo has two grades');
  report.grades.security.grade = grade as never;
  return report;
}

const renderers: [string, (r: Report) => string][] = [
  ['terminal', (r) => plain(renderShortReport(r))],
  ['report.md', (r) => renderReportMd(r)],
  ['job summary', (r) => renderStepSummary(r)],
  ['PR comment', (r) => renderPrComment(r, placeFindings(r, new Map(), ''), ctx)],
];

test('the security grade is labelled "Security basics" everywhere it is shown', async () => {
  const report = await demoWith('F');
  for (const [name, render] of renderers) {
    const text = render(report);
    assert.ok(text.includes(SECURITY_GRADE_LABEL), `${name} shows the label`);
    assert.ok(!/\bSecurity(?!\s+basics)\b[:*\s]+F\b/.test(text), `${name} has no bare "Security F"`);
  }
});

test('an A or B security grade carries the blind-spot line; C to F do not', async () => {
  for (const grade of ['A', 'B', 'C', 'F']) {
    const report = await demoWith(grade);
    for (const [name, render] of renderers) {
      const text = render(report).split('\\').join('');
      const shown = text.includes('SQL injection') && text.includes(SEE_BLIND_SPOTS);
      assert.equal(shown, grade === 'A' || grade === 'B', `${name} at ${grade}`);
    }
  }
});

test('the blind-spot line names what the grade never covers, from BLIND_SPOTS', () => {
  const line = securityScopeLine();
  for (const phrase of ['not proof your app is secure', 'XSS', 'SQL injection', 'dependencies', SEE_BLIND_SPOTS])
    assert.ok(line.includes(phrase), phrase);
});

test('the blind-spot line fits 3 lines of 80 columns, with the command whole', () => {
  const lines = wrap(securityScopeLine(), 78, '  ');
  assert.ok(lines.length <= 3, lines.join('\n'));
  for (const l of lines) assert.ok(l.length <= 80, `too wide: ${l}`);
  assert.ok(lines.at(-1)?.endsWith(SEE_BLIND_SPOTS), lines.join('\n'));
});

test('--json keeps the grades.security field and its grading', async () => {
  const report = await runDoctor(createDemoProject(), { offline: true, useGit: false });
  const json = JSON.parse(JSON.stringify(report));
  assert.deepEqual(Object.keys(json.grades).sort(), ['launch', 'security']);
  assert.equal(json.grades.security.grade, 'F');
  assert.equal(typeof json.grades.security.score, 'number');
});
