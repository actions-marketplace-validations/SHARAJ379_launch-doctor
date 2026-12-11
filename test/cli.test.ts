import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cliEnv, hasGit, makeProject } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

/** Run the CLI without anything GitHub Actions adds to the environment; `env` is what a test adds on top. */
function run(args: string[], cwd?: string, env: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: cliEnv({ NO_COLOR: '1', FORCE_COLOR: '0', ...env }),
  });
}

const leaky = () =>
  makeProject({
    'package.json': '{"name":"cli-app","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
    'src/pay.ts': `export const k = "${'sk_' + 'live_' + 'Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd'}";\n`,
    'index.html': '<title>Vite + React</title>',
  });

test('prints a readable report and writes LAUNCH_FIXES.md', () => {
  const dir = leaky();
  const res = run([dir, '--offline']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /Launch Doctor/);
  // The default is the short report: verdict, two grades, the first three fixes, next steps.
  assert.match(res.stdout, /NOT READY TO LAUNCH: \d+ critical problems?/);
  assert.match(res.stdout, /Security basics\s+F/);
  assert.match(res.stdout, /FIX THESE FIRST/);
  assert.match(res.stdout, /Anyone can use your Stripe account: the live secret key is in your code/);
  assert.match(res.stdout, /Rotate the key first: https:\/\/dashboard\.stripe\.com\/apikeys/);
  assert.match(res.stdout, /LAUNCH_FIXES\.md\s+every fix prompt/);
  assert.doesNotMatch(res.stdout, /MUST FIX BEFORE LAUNCH/);

  // --verbose is the full report.
  const full = run([dir, '--offline', '--no-file', '--verbose']).stdout;
  assert.match(full, /Overall grade/);
  assert.match(full, /MUST FIX BEFORE LAUNCH/);
  assert.match(full, /Stripe live secret key/);

  const fixes = join(dir, 'LAUNCH_FIXES.md');
  assert.ok(existsSync(fixes));
  const md = readFileSync(fixes, 'utf8');
  assert.match(md, /# Launch Doctor fixes for cli-app/);
  assert.match(md, /Prompt to paste/);
  assert.match(md, /Or fix everything in one go/);
  assert.ok(md.indexOf('## Fix the critical problems first') < md.indexOf('## How to use this file'));
  assert.match(md, /Fix them one at a time, then tell me what you changed/);
  assert.ok(!md.includes('Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd'), 'full secret must not be written to the fixes file');
});

test('--json prints valid JSON', () => {
  const res = run([leaky(), '--offline', '--json', '--no-file']);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.tool, 'launch-doctor');
  assert.equal(report.categories.length, 9);
});

test('--domain accepts full URLs in both forms', () => {
  for (const flag of [
    ['--domain', 'https://www.Example-App.com/pricing'],
    ['--domain=https://www.Example-App.com/pricing'],
  ]) {
    const res = run([leaky(), '--offline', '--json', '--no-file', ...flag]);
    assert.equal(res.status, 0, res.stderr);
  }
});

test('--ci exits with 1 when there are critical issues', () => {
  const res = run([leaky(), '--offline', '--ci', '--no-file']);
  assert.equal(res.status, 1);
});

test('--no-file does not write anything', () => {
  const dir = leaky();
  run([dir, '--offline', '--no-file']);
  assert.ok(!existsSync(join(dir, 'LAUNCH_FIXES.md')));
});

test('--demo scans the built-in sample app and cleans up after itself', () => {
  const res = run(['--demo', '--json']);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.projectName, 'my-weekend-saas');
  assert.equal(report.grade, 'F');
  assert.ok(!existsSync(report.root), 'demo folder should be deleted');
  const found = report.categories.flatMap((c: { findings: { id: string }[] }) => c.findings.map((f) => f.id));
  for (const id of [
    'stripe-live-key',
    'public-secret-variable',
    'supabase-rls-missing',
    'stripe-webhook-unverified',
    'ai-in-browser',
  ]) {
    assert.ok(found.includes(id), `demo should show ${id}`);
  }
});

test('helpful errors for bad input', () => {
  assert.equal(run(['/definitely/not/a/folder']).status, 2);
  const unknown = run(['--wat']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /Unknown option/);
  assert.match(run(['--help']).stdout, /Usage/);
  assert.equal(run(['--domain', 'not a domain']).status, 2);
  assert.match(run(['--version']).stdout, /^\d+\.\d+\.\d+/);
});

test('--fail-on picks which severity fails a --ci run', () => {
  const warningsOnly = () =>
    makeProject({
      'package.json': '{"name":"w","dependencies":{"react":"^19","vite":"^7"}}',
      'index.html': '<title>Vite + React</title>',
    });
  assert.equal(run([warningsOnly(), '--offline', '--ci']).status, 0, 'warnings alone pass by default');
  assert.equal(run([warningsOnly(), '--offline', '--ci', '--fail-on', 'warning']).status, 1);
  assert.equal(run([warningsOnly(), '--offline', '--ci', '--fail-on=critical']).status, 0);
  assert.equal(run([leaky(), '--offline', '--ci', '--fail-on', 'critical']).status, 1);
  const bad = run([warningsOnly(), '--fail-on', 'info']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--fail-on must be "critical" or "warning"/);
  assert.match(run(['--help']).stdout, /--fail-on <level>/);
});

test('--only and --skip choose categories; skipped ones do not count toward the grade', () => {
  const only = JSON.parse(run([leaky(), '--offline', '--json', '--only', 'first-impressions']).stdout);
  const byId = (r: { categories: { id: string; skipped?: boolean; grade: string | null }[] }, id: string) =>
    r.categories.find((c) => c.id === id)!;
  assert.equal(byId(only, 'secrets').skipped, true);
  assert.equal(byId(only, 'secrets').grade, null);
  assert.equal(byId(only, 'first-impressions').skipped, undefined);
  assert.notEqual(
    only.grade,
    'F',
    'the critical Stripe key is in a skipped category, so it must not drag the grade down',
  );

  const skip = JSON.parse(run([leaky(), '--offline', '--json', '--skip=secrets,payments']).stdout);
  assert.equal(byId(skip, 'secrets').skipped, true);
  assert.equal(byId(skip, 'payments').skipped, true);
  assert.equal(byId(skip, 'database').skipped, undefined);

  const text = run([leaky(), '--offline', '--no-file', '--verbose', '--only', 'secrets']).stdout;
  assert.match(text, /Payments\s+skipped/);

  const bad = run([leaky(), '--only', 'secrets,nope']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /unknown category "nope"/);
  assert.match(run(['--help']).stdout, /--only <ids>[\s\S]*first-impressions/);
});

test('writes a Markdown summary when GITHUB_STEP_SUMMARY is set', () => {
  // Its own temp files for both variables: one scan writes the summary and the step outputs.
  const dir = mkdtempSync(join(tmpdir(), 'ld-summary-'));
  const summary = join(dir, 'summary.md');
  const outputs = join(dir, 'outputs.txt');
  writeFileSync(summary, '# Earlier step\n');
  const res = run([leaky(), '--offline', '--no-file'], undefined, {
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_OUTPUT: outputs,
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(readFileSync(outputs, 'utf8'), /^grade=F$/m);
  const md = readFileSync(summary, 'utf8');
  assert.match(md, /^# Earlier step/, 'appends instead of overwriting');
  assert.match(md, /## Launch Doctor: grade F/);
  assert.match(md, /\| Category \| Grade \| Critical \| Warnings \| To check \|/);
  assert.match(md, /\| Secrets & keys \| F \| 1 \|/);
  assert.match(md, /### Critical \(1\)/);
  assert.match(md, /Stripe live secret key is written directly in your code \(`src\/pay\.ts:1`\)/);
  assert.match(md, /### Warnings/);
});

test('no summary or step outputs are written when GITHUB_STEP_SUMMARY and GITHUB_OUTPUT are not set', () => {
  // A file that cannot be written is reported on stderr, so a run that says nothing made no attempt.
  const missing = join(mkdtempSync(join(tmpdir(), 'ld-summary-')), 'no-such-folder', 'file');
  const tried = run([leaky(), '--offline', '--no-file'], undefined, {
    GITHUB_STEP_SUMMARY: missing,
    GITHUB_OUTPUT: missing,
  });
  assert.match(tried.stderr, /Couldn't write the GitHub step summary/);
  assert.match(tried.stderr, /Couldn't write the GitHub step outputs/);

  const env = cliEnv();
  assert.equal(env.GITHUB_STEP_SUMMARY, undefined, 'cliEnv() must not pass on the real job summary');
  assert.equal(env.GITHUB_OUTPUT, undefined, 'cliEnv() must not pass on the real step outputs');
  const res = run([leaky(), '--offline', '--no-file']);
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stderr, /GitHub step/);
});

test('--sarif writes SARIF 2.1.0 with one rule per finding id and one result per finding', () => {
  const dir = leaky();
  const sarifPath = join(dir, 'out.sarif');
  const res = run([dir, '--offline', '--no-file', '--sarif', sarifPath]);
  assert.equal(res.status, 0, res.stderr);
  const sarif = JSON.parse(readFileSync(sarifPath, 'utf8'));
  assert.equal(sarif.version, '2.1.0');
  assert.match(sarif.$schema, /sarif-2\.1\.0/);
  const runEntry = sarif.runs[0];
  assert.equal(runEntry.tool.driver.name, 'Launch Doctor');
  const ruleIds = runEntry.tool.driver.rules.map((r: { id: string }) => r.id);
  assert.equal(new Set(ruleIds).size, ruleIds.length, 'rule ids are unique');

  const report = JSON.parse(run([dir, '--offline', '--json']).stdout);
  const findings = report.categories.flatMap((c: { findings: unknown[] }) => c.findings);
  assert.equal(runEntry.results.length, findings.length);

  const key = runEntry.results.find((r: { ruleId: string }) => r.ruleId === 'stripe-live-key');
  assert.equal(key.level, 'error');
  assert.equal(key.locations[0].physicalLocation.artifactLocation.uri, 'src/pay.ts');
  assert.equal(key.locations[0].physicalLocation.region.startLine, 1);
  assert.equal(runEntry.tool.driver.rules[key.ruleIndex].id, 'stripe-live-key');
  const rule = runEntry.tool.driver.rules[key.ruleIndex];
  assert.match(rule.shortDescription.text, /Stripe live secret key/);
  assert.match(rule.help.text, /Prompt to paste/);
  assert.ok(runEntry.results.some((r: { level: string }) => r.level === 'warning'));
  for (const r of runEntry.results)
    assert.ok(r.locations[0].physicalLocation.artifactLocation.uri, 'every result has a location');
  assert.match(run(['--help']).stdout, /--sarif <file>/);
});

test('--update-baseline records findings; later runs only fail on new ones', async () => {
  const { writeFileSync } = await import('node:fs');
  const dir = leaky();
  const update = run([dir, '--offline', '--no-file', '--update-baseline']);
  assert.equal(update.status, 0, update.stderr);
  assert.match(update.stdout, /Saved \d+ findings to \.launchdoctor-baseline\.json/);
  const saved = JSON.parse(readFileSync(join(dir, '.launchdoctor-baseline.json'), 'utf8'));
  assert.ok(saved.findings.length > 0);
  assert.ok(
    saved.findings.every((f: { fingerprint: string }) => /^[a-z0-9-]+\|[^|]*\|[0-9a-f]{16}$/.test(f.fingerprint)),
  );

  // Same problems: CI passes, findings are marked and collapsed.
  assert.equal(run([dir, '--offline', '--ci']).status, 0);
  const json = JSON.parse(run([dir, '--offline', '--json']).stdout);
  const key = json.categories
    .flatMap((c: { findings: { id: string; baseline?: boolean }[] }) => c.findings)
    .find((f: { id: string }) => f.id === 'stripe-live-key');
  assert.equal(key.baseline, true);
  assert.ok(json.counts.baseline > 0);
  assert.match(run([dir, '--offline', '--no-file']).stdout, /existing issues? \(baseline\)/);

  // The key moves down two lines: still the same finding.
  const pay = readFileSync(join(dir, 'src/pay.ts'), 'utf8');
  writeFileSync(join(dir, 'src/pay.ts'), `// payments\n\n${pay}`);
  assert.equal(run([dir, '--offline', '--ci']).status, 0, 'moved lines still match the baseline');

  // A new critical problem fails CI again.
  writeFileSync(join(dir, 'src/new.ts'), `export const k2 = "${'sk_' + 'live_' + 'Zx8Kq2Wm5Np7Rt3Vb6Yc9Hd4'}";\n`);
  assert.equal(run([dir, '--offline', '--ci']).status, 1);

  // --no-baseline ignores the file entirely.
  writeFileSync(join(dir, 'src/new.ts'), '');
  assert.equal(run([dir, '--offline', '--ci']).status, 0);
  assert.equal(run([dir, '--offline', '--ci', '--no-baseline']).status, 1);
  assert.match(run(['--help']).stdout, /--update-baseline[\s\S]*--no-baseline/);
});

test('init creates the starter files once and never overwrites them', async () => {
  const { WORKFLOW_TEMPLATE } = await import('../src/init.js');
  const { writeFileSync } = await import('node:fs');
  const dir = makeProject({ 'package.json': '{}' });
  const first = run(['init', dir]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /created\s+\.launchdoctorignore/);
  assert.match(first.stdout, /created\s+\.github\/workflows\/launch-doctor\.yml/);
  assert.equal(readFileSync(join(dir, '.github/workflows/launch-doctor.yml'), 'utf8'), WORKFLOW_TEMPLATE);
  assert.match(readFileSync(join(dir, '.launchdoctorignore'), 'utf8'), /^# \.launchdoctorignore/);

  writeFileSync(join(dir, '.launchdoctorignore'), 'my-own-rules\n');
  const second = run(['init', dir]);
  assert.equal(second.status, 0);
  assert.match(second.stdout, /skipped\s+\.launchdoctorignore/);
  assert.match(second.stdout, /skipped\s+\.github\/workflows\/launch-doctor\.yml/);
  assert.equal(readFileSync(join(dir, '.launchdoctorignore'), 'utf8'), 'my-own-rules\n', 'existing file untouched');
  assert.equal(run(['init', dir, '--force']).status, 2);
  assert.match(run(['--help']).stdout, /launch-doctor init/);
});

test('the init workflow matches the CI example in docs/ci.md', async () => {
  const { WORKFLOW_TEMPLATE } = await import('../src/init.js');
  const readme = readFileSync(new URL('../../docs/ci.md', import.meta.url), 'utf8');
  assert.ok(readme.includes(WORKFLOW_TEMPLATE.trimEnd()), 'docs/ci.md example and init template drifted apart');
});

test('init --monitor adds only the weekly workflow, once', async () => {
  const { MONITOR_WORKFLOW, monitorTemplate } = await import('../src/init.js');
  const dir = makeProject({ 'package.json': '{}' });
  const first = run(['init', '--monitor', dir]);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /created\s+\.github\/workflows\/launch-doctor-monitor\.yml/);
  // Not a git repository, so the badge address has placeholders for the repository.
  assert.match(
    first.stdout,
    /!\[Launch Doctor grade\]\(https:\/\/raw\.githubusercontent\.com\/<owner>\/<repo>\/launch-doctor-grades\/badge\.svg\)/,
  );
  assert.match(first.stdout, /never on your default branch/);
  assert.ok(!existsSync(join(dir, '.launchdoctorignore')), 'only the monitor workflow is created');
  assert.equal(readFileSync(join(dir, MONITOR_WORKFLOW), 'utf8'), monitorTemplate());

  const second = run(['init', dir, '--monitor']);
  assert.equal(second.status, 0);
  assert.match(second.stdout, /skipped\s+\.github\/workflows\/launch-doctor-monitor\.yml/);
  assert.equal(run(['init', '--monitor', '--hooks', dir]).status, 2);
});

test('the monitor workflow is pinned, scheduled, and never pastes the site address into the script', async () => {
  const { monitorTemplate } = await import('../src/init.js');
  const { version } = await import('../src/version.js');
  const yml = monitorTemplate();
  assert.match(yml, /schedule:\n\s+- cron: '17 6 \* \* 1'/);
  assert.match(yml, /workflow_dispatch:/);
  assert.match(yml, /permissions:\n\s+contents: write/);
  // Pinned to this exact version (it knows --record), never a range.
  const pins = [...yml.matchAll(/npx --yes "(launch-doctor@[^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(pins, [`launch-doctor@${version()}`, `launch-doctor@${version()}`]);
  assert.match(yml, /--record --ci/);
  // A ${{ }} expression inside `run:` would be pasted into the shell script before it runs.
  for (const block of yml.split(/\n\s+- name: /)) {
    const runPart = block.slice(block.indexOf('run:'));
    if (block.includes('run:')) assert.doesNotMatch(runPart, /\$\{\{/, block);
  }
  assert.match(yml, /LAUNCH_DOCTOR_URL: \$\{\{ vars\.LAUNCH_DOCTOR_URL \}\}/);
  assert.match(yml, /scan "\$LAUNCH_DOCTOR_URL"/);
  // The only push goes to the grades branch, never to the branch that was checked out.
  const pushes = [...yml.matchAll(/git[^\n]*\bpush\b[^\n]*/g)].map((m) => m[0]);
  assert.deepEqual(pushes, ['git -C "$dir" push --quiet origin "HEAD:refs/heads/$GRADES_BRANCH"']);
  assert.match(yml, /GRADES_BRANCH: launch-doctor-grades/);
});

test('the badge address is built from a GitHub remote', async () => {
  const { badgeUrl, githubRepo } = await import('../src/init.js');
  assert.equal(githubRepo('https://github.com/acme/shop.git'), 'acme/shop');
  assert.equal(githubRepo('git@github.com:acme/my.app.git\n'), 'acme/my.app');
  assert.equal(githubRepo('https://gitlab.com/acme/shop.git'), null);
  assert.equal(githubRepo(null), null);
  assert.equal(badgeUrl('acme/shop'), 'https://raw.githubusercontent.com/acme/shop/launch-doctor-grades/badge.svg');
});

/** Git Bash on Windows (not WSL's bash.exe), bash elsewhere. */
function findBash(): string | null {
  if (process.platform !== 'win32') return 'bash';
  const candidates = [
    join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Git', 'bin', 'bash.exe'),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

/** The shell script of the monitor step called `name` (its `run: |` block, unindented). */
function stepScript(yml: string, name: string): string {
  const lines = yml.split('\n');
  const start = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(start >= 0, `no step called ${name}`);
  const runAt = lines.findIndex((l, i) => i > start && l.trim() === 'run: |');
  const body: string[] = [];
  for (const line of lines.slice(runAt + 1)) {
    if (line.trim() && !line.startsWith('          ')) break;
    body.push(line.slice(10));
  }
  return body.join('\n');
}

const bash = findBash();

test('the monitor keeps the history on an orphan branch and never commits to the default branch', {
  skip: !bash || !hasGit() ? 'needs bash and git' : false,
}, async () => {
  const { monitorTemplate } = await import('../src/init.js');
  const { execFileSync, spawnSync: spawn } = await import('node:child_process');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const yml = monitorTemplate();
  const load = stepScript(yml, 'Load the grade history');
  const save = stepScript(yml, 'Save the grade history to its branch');

  const base = mkdtempSync(join(tmpdir(), 'ld-monitor-'));
  const g = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim();
  const origin = join(base, 'origin.git');
  g(base, 'init', '-q', '--bare', '-b', 'main', origin);
  const work = join(base, 'work');
  g(base, 'clone', '-q', origin, work);
  g(work, 'checkout', '-q', '-b', 'main');
  writeFileSync(join(work, 'app.ts'), 'export const a = 1;\n');
  g(work, 'add', '.');
  g(work, 'commit', '-q', '-m', 'app');
  g(work, 'push', '-q', 'origin', 'main');
  const mainBefore = g(origin, 'rev-parse', 'main');

  const step = (script: string, runnerTemp: string) => {
    const r = spawn(bash!, ['-e', '-c', script], {
      cwd: work,
      encoding: 'utf8',
      env: {
        ...process.env,
        GRADES_BRANCH: 'launch-doctor-grades',
        RUNNER_TEMP: runnerTemp,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.com',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.com',
      },
    });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    return r.stdout;
  };
  const record = (grade: string) => {
    mkdirSync(join(work, '.launchdoctor'), { recursive: true });
    const history = existsSync(join(work, '.launchdoctor', 'grades.json'))
      ? JSON.parse(readFileSync(join(work, '.launchdoctor', 'grades.json'), 'utf8'))
      : { entries: [] };
    history.entries.push({ grade });
    writeFileSync(join(work, '.launchdoctor', 'grades.json'), JSON.stringify(history));
    writeFileSync(join(work, '.launchdoctor', 'badge.svg'), `<svg>${grade}</svg>`);
  };

  // First run: no branch yet, so it is created as an orphan with only the two files.
  assert.match(step(load, join(base, 't1')), /starts the history/);
  record('B');
  step(save, join(base, 't1'));
  const files = g(origin, 'ls-tree', '--name-only', 'launch-doctor-grades').split('\n');
  assert.deepEqual(files.sort(), ['badge.svg', 'grades.json']);
  assert.equal(g(origin, 'rev-list', '--count', 'launch-doctor-grades'), '1');
  assert.equal(g(origin, 'rev-list', '--max-parents=0', 'launch-doctor-grades').split('\n').length, 1);
  // No shared history with the default branch: merge-base finds nothing and exits with 1.
  assert.equal(spawn('git', ['merge-base', 'main', 'launch-doctor-grades'], { cwd: origin }).status, 1);

  // Next week, in a fresh checkout: the history is loaded, extended, and pushed on top.
  rmSync(join(work, '.launchdoctor'), { recursive: true, force: true });
  step(load, join(base, 't2'));
  assert.deepEqual(JSON.parse(readFileSync(join(work, '.launchdoctor', 'grades.json'), 'utf8')).entries, [
    { grade: 'B' },
  ]);
  record('A');
  step(save, join(base, 't2'));
  assert.equal(g(origin, 'rev-list', '--count', 'launch-doctor-grades'), '2');
  assert.equal(g(origin, 'show', 'launch-doctor-grades:badge.svg'), '<svg>A</svg>');

  // Nothing changed: no new commit. And the default branch was never touched.
  step(save, join(base, 't3'));
  assert.equal(g(origin, 'rev-list', '--count', 'launch-doctor-grades'), '2');
  assert.equal(g(origin, 'rev-parse', 'main'), mainBefore);
  assert.equal(
    g(origin, 'for-each-ref', '--format=%(refname)').split('\n').sort().join(' '),
    ['refs/heads/launch-doctor-grades', 'refs/heads/main'].join(' '),
  );
});
