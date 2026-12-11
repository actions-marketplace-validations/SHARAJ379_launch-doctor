import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadBaseline } from '../src/baseline.js';
import { runDoctor } from '../src/index.js';
import { readRegularFile, writeRegularFile } from '../src/safe-fs.js';
import { makeProject } from './helpers.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const posix = process.platform !== 'win32';
const hasMkfifo = posix && spawnSync('mkfifo', ['--help'], { stdio: 'ignore' }).error === undefined;

/** Can this machine create a symlink to a file? (Windows needs developer mode or admin rights.) */
function canSymlinkFiles(): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'launch-doctor-link-'));
  writeFileSync(join(dir, 'a'), 'x');
  try {
    symlinkSync(join(dir, 'a'), join(dir, 'b'), 'file');
    return true;
  } catch {
    return false;
  }
}

test('readRegularFile reads only a regular file within the size limit', () => {
  const dir = makeProject({ 'a.txt': 'hello', 'big.txt': 'x'.repeat(100) });
  mkdirSync(join(dir, 'folder'));
  assert.equal(readRegularFile(join(dir, 'a.txt'), 1000), 'hello');
  assert.equal(readRegularFile(join(dir, 'big.txt'), 50), null);
  assert.equal(readRegularFile(join(dir, 'folder'), 1000), null);
  assert.equal(readRegularFile(join(dir, 'missing.txt'), 1000), null);
});

test('writeRegularFile writes a regular file or a new one, and refuses anything else', () => {
  const dir = makeProject({ 'a.txt': 'old' });
  mkdirSync(join(dir, 'folder'));
  writeRegularFile(join(dir, 'a.txt'), 'new');
  writeRegularFile(join(dir, 'b.txt'), 'created');
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'new');
  assert.equal(readFileSync(join(dir, 'b.txt'), 'utf8'), 'created');
  assert.throws(() => writeRegularFile(join(dir, 'folder'), 'x'), /not a regular file/);
});

test('files a scan writes into the project are never written through a planted symlink', {
  skip: !canSymlinkFiles(),
}, () => {
  const outside = makeProject({ 'victim.txt': 'precious\n' });
  const victim = join(outside, 'victim.txt');
  const key = ['sk', 'live', 'aB3dE5fG7hJ9kL1mN3pQ5rS7'].join('_');
  const project = () => {
    const dir = makeProject({ 'package.json': '{"name":"x"}', 'index.js': `const k = "${key}";\n` });
    spawnSync('git', ['init', '-q'], { cwd: dir });
    return dir;
  };
  const run = (args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 60_000 });

  const a = project();
  symlinkSync(victim, join(a, 'LAUNCH_FIXES.md'), 'file');
  const fixes = run([a, '--offline']);
  assert.match(fixes.stderr, /Couldn't write .*LAUNCH_FIXES\.md/);

  const b = project();
  symlinkSync(victim, join(b, '.launchdoctor-baseline.json'), 'file');
  const baseline = run([b, '--offline', '--no-file', '--update-baseline']);
  assert.equal(baseline.status, 2);
  assert.match(baseline.stderr, /Couldn't write \.launchdoctor-baseline\.json/);

  const c = project();
  mkdirSync(join(c, '.claude'));
  symlinkSync(victim, join(c, '.claude', 'settings.json'), 'file');
  symlinkSync(victim, join(c, '.git', 'hooks', 'pre-commit'), 'file');
  const hooks = run(['init', '--hooks', c]);
  assert.equal(hooks.status, 0, hooks.stderr);
  assert.match(hooks.stdout, /skipped\s+\.claude\/settings\.json.*link or a special file/);

  const d = project();
  symlinkSync(victim, join(d, 'out.sarif'), 'file');
  const sarif = run([d, '--offline', '--no-file', '--sarif', join(d, 'out.sarif')]);
  assert.equal(sarif.status, 2);

  assert.equal(readFileSync(victim, 'utf8'), 'precious\n', 'the file outside the project must be untouched');
});

test('a .launchdoctorignore or baseline that links outside the project is not read', {
  skip: !canSymlinkFiles(),
}, async () => {
  const outside = makeProject({
    'notes.txt': 'outside-secret-word\n',
    'base.json': '{"findings":[{"fingerprint":"x"}]}',
  });
  const dir = makeProject({ 'package.json': '{"name":"x"}', 'index.js': 'console.log(1)\n' });
  symlinkSync(join(outside, 'notes.txt'), join(dir, '.launchdoctorignore'), 'file');
  symlinkSync(join(outside, 'base.json'), join(dir, '.launchdoctor-baseline.json'), 'file');
  const report = await runDoctor(dir, { offline: true });
  assert.deepEqual(report.unknownIgnoreIds, [], 'no text from the outside file may reach the report');
  assert.equal(loadBaseline(dir), null);
});

test('FIFOs and links to /dev/zero for config files and nested .git never hang a scan', { skip: !hasMkfifo }, () => {
  const cases: [string, (dir: string) => void][] = [
    ['.launchdoctorignore is a FIFO', (d) => spawnSync('mkfifo', [join(d, '.launchdoctorignore')])],
    ['the baseline is a FIFO', (d) => spawnSync('mkfifo', [join(d, '.launchdoctor-baseline.json')])],
    [
      'a nested .git is a FIFO',
      (d) => {
        mkdirSync(join(d, 'sub'));
        writeFileSync(join(d, 'sub', 'a.js'), 'x\n');
        spawnSync('mkfifo', [join(d, 'sub', '.git')]);
      },
    ],
    ['.launchdoctorignore links to /dev/zero', (d) => symlinkSync('/dev/zero', join(d, '.launchdoctorignore'))],
    ['the baseline links to /dev/zero', (d) => symlinkSync('/dev/zero', join(d, '.launchdoctor-baseline.json'))],
    [
      'a nested .git links to /dev/zero',
      (d) => {
        mkdirSync(join(d, 'sub'));
        symlinkSync('/dev/zero', join(d, 'sub', '.git'));
      },
    ],
  ];
  for (const [label, make] of cases) {
    const dir = makeProject({ 'package.json': '{"name":"x"}', 'index.js': 'console.log(1)\n' });
    spawnSync('git', ['init', '-q'], { cwd: dir });
    make(dir);
    const r = spawnSync(process.execPath, [cli, dir, '--offline', '--no-file'], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(r.error, undefined, `${label}: the scan hung (${r.error?.message})`);
    assert.equal(r.status, 0, `${label}: ${r.stderr}`);
  }
});

test('a nested .git that is not a folder or a regular file makes the folder count as another repository', {
  skip: !posix,
}, async () => {
  const dir = makeProject({ 'package.json': '{"name":"x"}', 'index.js': 'console.log(1)\n', 'sub/a.js': 'x\n' });
  spawnSync('git', ['init', '-q'], { cwd: dir });
  symlinkSync(join(tmpdir(), 'nowhere'), join(dir, 'sub', '.git'));
  const { ProjectContext } = await import('../src/project.js');
  const ctx = new ProjectContext(dir, {});
  assert.deepEqual(ctx.nestedRepos, ['sub']);
  assert.ok(!ctx.paths.includes('sub/a.js'));
});
