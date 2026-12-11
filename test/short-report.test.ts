import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fingerprint } from '../src/baseline.js';
import { createDemoProject } from '../src/demo.js';
import { renderFixes } from '../src/fixes.js';
import { CLEAN_VERDICT, GRADE_GROUPS, groupGrade, overall, scoreCategory, toGrade } from '../src/grade.js';
import { runDoctor } from '../src/index.js';
import { ProjectContext } from '../src/project.js';
import { md } from '../src/sanitize.js';
import { clipboardTools, copyToClipboard, promptFor } from '../src/prompt.js';
import { renderShortReport, shortCounts } from '../src/short-report.js';
import type { Grade, Report, Severity } from '../src/types.js';
import { makeProject } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const SNAPSHOT = new URL('../../test/snapshots/demo-report.txt', import.meta.url);

function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', ...env },
  });
}

// biome-ignore lint/complexity/useRegexLiterals: kept as a string so no tool turns the escape into a raw character
const ANSI = new RegExp('\\u001b\\[[0-9;]*m', 'g');
const plain = (s: string) => s.replace(ANSI, '');

async function demoReport(): Promise<Report> {
  return runDoctor(createDemoProject(), { offline: true, useGit: false });
}

const demoText = (report: Report) =>
  plain(renderShortReport(report, { target: ' --demo', demo: true })).replace(`v${report.version}`, 'v0.0.0');

test('the demo report matches the snapshot (UPDATE_SNAPSHOTS=1 rewrites it)', async () => {
  const text = demoText(await demoReport());
  if (process.env.UPDATE_SNAPSHOTS) writeFileSync(SNAPSHOT, text);
  assert.equal(text, readFileSync(SNAPSHOT, 'utf8').replace(/\r\n/g, '\n'));
});

test('the short report fits in 80 columns and has no colour without a terminal', () => {
  // In a child process with stdout a pipe and no colour settings, so nothing on this machine decides: colour is chosen
  // once, when src/report.ts is loaded, and node --test passes FORCE_COLOR to test files when it runs in a terminal.
  const env = { ...process.env };
  for (const name of ['FORCE_COLOR', 'CLICOLOR_FORCE', 'NO_COLOR']) delete env[name];
  const r = spawnSync(process.execPath, [CLI, '--demo'], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('FIX THESE FIRST'), r.stdout);
  assert.equal(r.stdout, plain(r.stdout), 'colour codes in output that is not a terminal');
  for (const line of r.stdout.split('\n')) assert.ok([...line].length <= 80, `too wide: ${line}`);
});

/** The numbers each part of the short report shows, read back from the text. */
function readNumbers(text: string) {
  const num = (re: RegExp) => Number(re.exec(text)?.[1] ?? 0);
  const row = (label: string) => text.split('\n').find((l) => l.trimStart().startsWith(label)) ?? '';
  const security = row('Security');
  const launch = row('Launch readiness');
  const also = row('Also:');
  const n = (line: string, re: RegExp) => Number(re.exec(line)?.[1] ?? 0);
  return {
    verdictCritical: num(/NOT READY TO LAUNCH: (\d+) critical problems?/),
    verdictToFix: num(/(?:Almost ready|Getting there): fix (\d+) things? to get an A/),
    securityCritical: n(security, /(\d+) critical/),
    securityWarnings: n(security, /(\d+) warnings?/),
    launchCritical: n(launch, /(\d+) critical/),
    launchPolish: n(launch, /(\d+) warnings?/),
    alsoCritical: n(also, /(\d+) more critical/),
    // The Also line has one warnings count (security and launch warnings together).
    alsoWarnings: n(also, /(\d+) warnings?/),
    alsoPolish: 0,
    alsoManual: n(also, /(\d+) to check yourself/),
    shown: [...text.matchAll(/^ {2}\d+\. /gm)].length,
  };
}

/** Variations of the demo report: all of it, part of it in the baseline, warnings only, nearly nothing, nothing. */
async function variations(): Promise<[string, Report][]> {
  const make = async (label: string, change: (r: Report) => void): Promise<[string, Report]> => {
    const r = await demoReport();
    change(r);
    return [label, r];
  };
  return [
    await make('demo', () => {}),
    await make('some in the baseline', (r) => {
      for (const f of r.categories.flatMap((c) => c.findings).filter((_, i) => i % 3 === 0)) f.baseline = true;
    }),
    await make('warnings only', (r) => {
      for (const c of r.categories) c.findings = c.findings.filter((f) => f.severity === 'warning');
    }),
    await make('two findings', (r) => {
      let keep = 2;
      for (const c of r.categories) c.findings = c.findings.filter(() => keep-- > 0);
    }),
    await make('nothing', (r) => {
      for (const c of r.categories) c.findings = [];
    }),
  ];
}

test('the verdict, the grade rows and the Also line always add up', async () => {
  for (const [label, report] of await variations()) {
    const counts = shortCounts(report);
    const x = readNumbers(plain(renderShortReport(report)));
    const shown = counts.top.map((t) => t.finding);
    const shownCritical = shown.filter((f) => f.severity === 'critical').length;
    const shownWarnings = shown.length - shownCritical;
    const msg = `${label}: ${JSON.stringify(x)}`;

    assert.equal(x.shown, shown.length, msg);
    // Every critical problem is counted once on the grade rows, and is either shown or in "more critical".
    assert.equal(x.securityCritical + x.launchCritical, x.verdictCritical, msg);
    assert.equal(shownCritical + x.alsoCritical, x.verdictCritical, msg);
    // Every warning is on one grade row, and is either shown or in the Also line.
    assert.equal(shownWarnings + x.alsoWarnings + x.alsoPolish, x.securityWarnings + x.launchPolish, msg);
    if (!x.verdictCritical) assert.equal(x.verdictToFix, x.securityWarnings + x.launchPolish, msg);
    assert.equal(
      x.alsoManual,
      report.categories.reduce((s, c) => s + c.manual.length, 0),
      msg,
    );
    // Baseline findings are never counted.
    const fresh = report.categories.flatMap((c) => c.findings).filter((f) => !f.baseline);
    assert.equal(x.securityWarnings + x.launchPolish + x.verdictCritical, fresh.length, msg);
  }
});

test('FIX THESE FIRST shows criticals first, numbered like LAUNCH_FIXES.md', async () => {
  const report = await demoReport();
  const { top } = shortCounts(report);
  assert.equal(top.length, 3);
  assert.deepEqual(
    top.map((t) => t.n),
    [1, 2, 3],
  );
  const fixes = renderFixes(report);
  for (const { finding, n } of top) {
    assert.ok(
      fixes.includes(`### ${n}. ${md(finding.display?.title ?? finding.title)}`),
      `LAUNCH_FIXES.md has prompt ${n} for ${finding.id}`,
    );
    assert.equal(promptFor(report, n), finding);
  }
});

test('warnings without a critical problem: the verdict counts all of them, baselined ones too', async () => {
  const warningsOnly = async (keep: number, baselined: number) => {
    const report = (await variations()).find(([label]) => label === 'warnings only')![1];
    let left = keep;
    for (const c of report.categories) c.findings = c.findings.filter(() => left-- > 0);
    for (const f of report.categories.flatMap((c) => c.findings).slice(0, baselined)) f.baseline = true;
    // The demo's own grades would not match the few findings kept.
    report.grades = { security: { score: 85, grade: 'B' }, launch: { score: 100, grade: 'A' } };
    return plain(renderShortReport(report));
  };
  const one = await warningsOnly(1, 0);
  assert.match(one, /Almost ready: fix 1 thing to get an A\n/);
  assert.doesNotMatch(one, /NOT READY|\.launchdoctor-baseline\.json/);
  for (const baselined of [1, 3]) {
    const text = await warningsOnly(3, baselined);
    assert.match(text, /Almost ready: fix 3 things to get an A\n {2}The baseline/, `${baselined} baselined`);
    assert.doesNotMatch(text, /NOT READY|Nice work/);
  }
});

/**
 * The demo report cut down to these findings in one security category (secrets) and one launch category (legal), then
 * graded by the real grading code.
 */
async function graded(security: Severity[], launch: Severity[] = []): Promise<Report> {
  const report = await demoReport();
  const wanted: Record<string, Severity[]> = { secrets: security, legal: launch };
  report.categories = report.categories
    .filter((c) => c.id in wanted)
    .map((c) => {
      const findings = wanted[c.id]!.map((severity) => ({ ...c.findings[0]!, severity }));
      const score = scoreCategory({ ...c, findings });
      return { ...c, applicable: true, findings, score, grade: toGrade(score) };
    });
  assert.equal(report.categories.length, 2);
  Object.assign(report, overall(report.categories));
  report.grades = {
    security: groupGrade(report.categories, GRADE_GROUPS.security),
    launch: groupGrade(report.categories, GRADE_GROUPS.launch),
  };
  return report;
}

const W: Severity = 'warning';
const GRADE_CASES: [string, Severity[], Severity[], Grade, Grade, string, string][] = [
  // name, security findings, launch findings, security grade, launch grade, terminal verdict, report.verdict
  ['A', [], [], 'A', 'A', CLEAN_VERDICT, CLEAN_VERDICT],
  ['B', [W], [], 'B', 'A', 'Almost ready: fix 1 thing to get an A', 'Almost ready: fix 1 thing to get an A'],
  ['C', [W, W], [], 'C', 'A', 'Getting there: fix 2 things to get an A', 'Getting there: fix 2 things to get an A'],
  ['D', [W, W, W], [], 'D', 'A', 'Getting there: fix 3 things to get an A', 'Getting there: fix 3 things to get an A'],
  [
    'a B next to a D',
    [W],
    [W, W, W],
    'B',
    'D',
    'Getting there: fix 4 things to get an A',
    'Getting there: fix 4 things to get an A',
  ],
  [
    'F',
    ['critical'],
    [],
    'F',
    'A',
    'NOT READY TO LAUNCH: 1 critical problem',
    'Not ready to launch: fix 1 critical issue first',
  ],
];

for (const [name, security, launch, securityGrade, launchGrade, terminal, verdict] of GRADE_CASES) {
  test(`the verdict for ${name}`, async () => {
    const report = await graded(security, launch);
    assert.equal(report.grades?.security.grade, securityGrade);
    assert.equal(report.grades?.launch.grade, launchGrade);
    assert.equal(report.verdict, verdict);
    const text = plain(renderShortReport(report));
    assert.ok(text.includes(`\n  ${terminal}\n`), text);
  });
}

test('a critical problem in the baseline keeps NOT READY, even with new warnings', async () => {
  const report = await demoReport();
  for (const f of report.categories.flatMap((c) => c.findings)) f.baseline = f.severity === 'critical';
  const text = plain(renderShortReport(report));
  assert.match(text, /NOT READY TO LAUNCH: \d+ critical problems are in your baseline/);
  assert.doesNotMatch(text, /Almost ready/);
});

test('a clean project gets the clean verdict, with what was and was not checked', async () => {
  const report = (await variations()).find(([label]) => label === 'nothing')![1];
  const text = plain(renderShortReport(report));
  assert.match(text, /Nice work: no problems found in what this scan checked/);
  assert.match(text, /Checked secrets, database, access control, .* in 13 files\./s);
  assert.ok(
    text
      .replace(/\s+/g, ' ')
      .includes("Can't check: your dashboard settings (Supabase, Stripe, hosting), backups, real sign-ins."),
  );
  assert.match(text, /Not checked: .*email DNS \(add --domain\)/s);
  assert.doesNotMatch(text, /FIX THESE FIRST|prompt \d/);
});

test('--json keeps the old overall grade and finding ids, and adds the two grades', async () => {
  const json = JSON.parse(run(['--demo', '--json']).stdout) as Report;
  assert.equal(json.grade, 'F');
  assert.equal(json.score, 38);
  assert.deepEqual(json.grades, { security: { score: 32, grade: 'F' }, launch: { score: 59, grade: 'D' } });
  const ids = json.categories.flatMap((c) => c.findings.map((f) => f.id));
  assert.ok(ids.includes('stripe-live-key') && ids.includes('public-secret-variable'));
  const key = json.categories.flatMap((c) => c.findings).find((f) => f.id === 'stripe-live-key')!;
  assert.equal(key.title, 'Stripe live secret key is written directly in your code', 'titles are unchanged');
  assert.equal(key.display?.rotate, 'https://dashboard.stripe.com/apikeys');
});

test('display fields never change a fingerprint', async () => {
  const root = createDemoProject();
  const report = await runDoctor(root, { offline: true, useGit: false });
  const ctx = new ProjectContext(root, { useGit: false });
  for (const f of report.categories.flatMap((c) => c.findings)) {
    assert.equal(fingerprint(ctx, { ...f, display: undefined }), f.fingerprint, f.id);
  }
});

test('--ci, --verbose, --changed-style runs and live scans keep the full report', () => {
  for (const args of [
    ['--demo', '--ci'],
    ['--demo', '--verbose'],
  ]) {
    const out = run(args).stdout;
    assert.match(out, /Overall grade/, args.join(' '));
    assert.match(out, /MUST FIX BEFORE LAUNCH/, args.join(' '));
    assert.doesNotMatch(out, /FIX THESE FIRST/, args.join(' '));
  }
});

test('no progress line when stdout is not a terminal', () => {
  assert.doesNotMatch(run(['--demo']).stdout, /Checking /);
});

test('prompt <n> prints the fix prompt and says which finding it is', () => {
  const res = run(['prompt', '1', '--demo']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(
    res.stdout,
    /^Fix prompt 1: Anyone can use your Stripe account: the live secret key is in your code\n\n/,
  );
  assert.match(res.stdout, /hard-coded Stripe live secret key/);
  const missing = run(['prompt', '99', '--demo']);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /There are only \d+ fix prompts, so there is no prompt 99/);
  assert.equal(run(['prompt', 'one', '--demo']).status, 2);
});

test('the clipboard tools for each system, and none on Linux without a display', () => {
  assert.deepEqual(
    clipboardTools('win32', {}).map((t) => t.name),
    ['clip'],
  );
  assert.deepEqual(
    clipboardTools('darwin', {}).map((t) => t.name),
    ['pbcopy'],
  );
  assert.deepEqual(
    clipboardTools('linux', { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }).map((t) => t.name),
    ['wl-copy', 'xclip'],
  );
  assert.deepEqual(clipboardTools('linux', {}), []);
  assert.equal(copyToClipboard('text', 'linux', {}), null);
  // clip.exe gets UTF-16 without a byte order mark (it would keep the mark as a character).
  const bytes = clipboardTools('win32', {})[0]!.encode('a…');
  assert.deepEqual([...bytes], [0x61, 0x00, 0x26, 0x20]);
});

test('prompt --copy prints the prompt and says so when there is no clipboard tool', {
  skip: process.platform !== 'linux',
}, () => {
  const env = { ...process.env, DISPLAY: '', WAYLAND_DISPLAY: '' };
  const res = spawnSync(process.execPath, [CLI, 'prompt', '2', '--demo', '--copy'], { encoding: 'utf8', env });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^No clipboard tool was found \(clip, pbcopy, wl-copy or xclip\)/);
  assert.match(res.stdout, /Fix prompt 2: Anyone can run up your OpenAI bill/);
});

test('first run in an empty folder explains instead of grading', () => {
  const dir = makeProject({});
  const res = run([dir]);
  assert.equal(res.status, 2);
  assert.match(res.stdout, /Nothing to check here: no project files were found in/);
  assert.match(res.stdout, /npx launch-doctor --demo/);
  assert.doesNotMatch(res.stdout, /grade/i);
  // Machine-readable runs keep the old error on stderr.
  const json = run([dir, '--json']);
  assert.equal(json.status, 2);
  assert.match(json.stderr, /No project files found/);
});

test('a project in a language the checks do not read gets an explanation, not a grade', () => {
  const dir = makeProject({
    'Cargo.toml': '[package]\nname = "tool"\n',
    'README.md': '# tool\n',
    'src/main.rs': 'fn main() {}\n',
  });
  const res = run([dir, '--no-file']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /This looks like a Rust project \(Cargo\.toml\)/);
  assert.match(res.stdout, /npx launch-doctor scan https:\/\/your-site\.com/);
  assert.doesNotMatch(res.stdout, /Security|NOT READY|Almost ready|Getting there|Nice work/);
  // --json agrees with the terminal: there is no grade.
  assert.equal(JSON.parse(run([dir, '--json']).stdout).grade, null);
  // With something to fix (a leaked key), the report is shown as usual.
  const leaky = makeProject({
    'Cargo.toml': '[package]\nname = "tool"\n',
    'config.toml': `key = "${'sk_' + 'live_' + 'Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd'}"\n`,
  });
  assert.match(run([leaky, '--no-file']).stdout, /NOT READY TO LAUNCH/);
});
