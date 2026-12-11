import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeBaseline } from '../src/baseline.js';
import { changedFiles } from '../src/changed.js';
import { runDoctor } from '../src/index.js';
import type { Report } from '../src/types.js';
import { fakeKey, gitOut, hasGit, makeProject, makeRepo } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const skip = !hasGit();
const run = (args: string[], cwd?: string) =>
  spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });

const APP = {
  'package.json': '{"name":"app","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
  'index.html': '<title>Vite + React</title>',
  '.gitignore': 'node_modules\nsecret-notes.txt\n',
  'src/old.ts': 'export const old = 1;\n',
  'src/gone.ts': 'export const gone = 1;\n',
};
const leak = (seed = 7) => `// payments\nexport const key = "${fakeKey('sk_' + 'live_', 24, seed)}";\n`;
const findingFiles = (r: Report) => r.categories.flatMap((c) => c.findings).map((f) => f.location?.file);

test('changedFiles lists edited, staged and new files, and leaves out deleted and ignored ones', { skip }, () => {
  const dir = makeRepo(APP);
  writeFileSync(join(dir, 'src/old.ts'), 'export const old = 2;\n');
  rmSync(join(dir, 'src/gone.ts'));
  writeFileSync(join(dir, 'src/new file.ts'), 'export const n = 1;\n');
  writeFileSync(join(dir, 'secret-notes.txt'), 'ignored\n');
  writeFileSync(join(dir, 'src/staged.ts'), 'export const s = 1;\n');
  gitOut(dir, 'add', 'src/staged.ts');
  assert.deepEqual(changedFiles(dir, 'changed'), ['src/new file.ts', 'src/old.ts', 'src/staged.ts']);
  assert.deepEqual(changedFiles(dir, 'staged'), ['src/staged.ts']);
});

test('changedFiles in a repository with no commits lists everything git knows about', { skip }, () => {
  const dir = makeProject(APP);
  gitOut(dir, 'init', '-q');
  gitOut(dir, 'add', 'package.json');
  const files = changedFiles(dir, 'changed') ?? [];
  assert.ok(files.includes('package.json') && files.includes('index.html') && files.includes('src/old.ts'));
  assert.ok(!files.includes('secret-notes.txt'));
  assert.deepEqual(changedFiles(dir, 'staged'), ['package.json']);
});

test('changedFiles is null outside git, and paths are relative to a project subfolder', { skip }, () => {
  assert.equal(changedFiles(makeProject(APP), 'changed'), null);
  const nested = Object.fromEntries(Object.entries(APP).map(([k, v]) => [`app/${k}`, v]));
  const dir = makeRepo({ ...nested, 'other/x.ts': 'x\n' });
  writeFileSync(join(dir, 'app/src/old.ts'), 'export const old = 3;\n');
  writeFileSync(join(dir, 'other/x.ts'), 'changed\n');
  assert.deepEqual(changedFiles(join(dir, 'app'), 'changed'), ['src/old.ts']);
});

test('onlyFiles keeps findings in those files and drops everything else', async () => {
  const dir = makeProject({ ...APP, 'src/pay.ts': leak(1), 'src/other.ts': leak(2) });
  const full = await runDoctor(dir, { offline: true, useGit: false });
  assert.ok(findingFiles(full).includes('src/pay.ts') && findingFiles(full).includes('src/other.ts'));

  const part = await runDoctor(dir, { onlyFiles: ['src/pay.ts'], useGit: false });
  assert.ok(findingFiles(part).length > 0);
  assert.ok(findingFiles(part).every((f) => f === 'src/pay.ts'));
  assert.equal(part.counts.manual, 0, 'the checklist describes the whole project');
  assert.ok(part.categories.every((c) => c.passed.length === 0));
  assert.deepEqual(part.partial, { files: ['src/pay.ts'] });
  assert.equal(part.grade, 'F');
});

test('onlyFiles with a clean file gives an A, even when the project has other problems', async () => {
  const dir = makeProject({ ...APP, 'src/pay.ts': leak(1) });
  const part = await runDoctor(dir, { onlyFiles: ['src/old.ts'], useGit: false });
  assert.equal(part.grade, 'A');
  assert.equal(part.counts.critical + part.counts.warning, 0);
});

test('onlyFiles respects the baseline', async () => {
  const dir = makeProject({ ...APP, 'src/pay.ts': leak(1) });
  writeBaseline(dir, await runDoctor(dir, { offline: true, useGit: false, baseline: false }));
  const part = await runDoctor(dir, { onlyFiles: ['src/pay.ts'], useGit: false });
  const found = part.categories.flatMap((c) => c.findings);
  assert.ok(found.length > 0 && found.every((f) => f.baseline));
  assert.equal(part.counts.baseline, found.length);
});

test('--changed reports on changed files only, never writes LAUNCH_FIXES.md, and --ci fails on them', { skip }, () => {
  // The first leak is already committed; only the new one is "changed".
  const dir = makeRepo({ ...APP, 'src/pay.ts': leak(1) });
  writeFileSync(join(dir, 'src/fresh.ts'), leak(2));
  const json = JSON.parse(run([dir, '--changed', '--json']).stdout) as Report;
  assert.deepEqual(json.partial?.files, ['src/fresh.ts']);
  assert.ok(findingFiles(json).length > 0 && findingFiles(json).every((f) => f === 'src/fresh.ts'));
  assert.ok(!existsSync(join(dir, 'LAUNCH_FIXES.md')));
  assert.equal(run([dir, '--changed', '--ci', '--no-file']).status, 1);
  assert.match(run([dir, '--changed', '--no-file']).stdout, /Only 1 changed file was reported on/);
});

test('--changed passes when the only problems are in files that did not change', { skip }, () => {
  const dir = makeRepo({ ...APP, 'src/pay.ts': leak(1) });
  writeFileSync(join(dir, 'src/old.ts'), 'export const old = 2;\n');
  const r = run([dir, '--changed', '--ci', '--no-file']);
  assert.equal(r.status, 0);
  // A partial scan grades only some files, so it shows no letter for the project (0.4.8).
  assert.match(r.stdout, /Changed files\s+Only 1 changed file checked: this is not a grade for the whole project/);
  assert.doesNotMatch(r.stdout, /Overall grade/);
});

test('--staged checks what is staged, not what is only edited', { skip }, () => {
  const dir = makeRepo(APP);
  writeFileSync(join(dir, 'src/staged.ts'), leak(1));
  writeFileSync(join(dir, 'src/unstaged.ts'), leak(2));
  gitOut(dir, 'add', 'src/staged.ts');
  const json = JSON.parse(run([dir, '--staged', '--json']).stdout) as Report;
  assert.deepEqual(json.partial?.files, ['src/staged.ts']);
  assert.equal(run([dir, '--staged', '--ci', '--no-file']).status, 1);
  gitOut(dir, 'reset', '-q');
  assert.equal(run([dir, '--staged', '--ci', '--no-file']).status, 0, 'nothing staged, nothing to check');
});

test('--changed and --staged refuse options that need the whole project', { skip }, () => {
  const dir = makeRepo(APP);
  const both = run([dir, '--changed', '--staged']);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /either --changed or --staged/);
  for (const flag of ['--update-baseline', '--pr-comment', '--history']) {
    const r = run([dir, '--changed', flag]);
    assert.equal(r.status, 2, flag);
    assert.match(r.stderr, new RegExp(`can't be used with ${flag}`));
  }
  const outside = run([makeProject(APP), '--changed']);
  assert.equal(outside.status, 2);
  assert.match(outside.stderr, /needs a folder inside a git repository/);
});

test('--changed with --out still writes the file you asked for', { skip }, () => {
  const dir = makeRepo(APP);
  writeFileSync(join(dir, 'src/fresh.ts'), leak(2));
  const out = join(dir, 'partial.md');
  run([dir, '--changed', '--out', out]);
  assert.ok(existsSync(out));
});
