// The git hook blocks a commit only for problems Launch Doctor found. When it could not run, it says so and lets the
// commit through. The block is run by a real shell, with npx replaced by a shell function, so nothing is downloaded.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PRE_COMMIT_EXIT_CODE,
  pinnedPackage,
  preCommitBlock,
  setupHooks,
  shellQuote,
  upgradeHooks,
} from '../src/hooks-setup.js';
import { cliEnv, fakeKey, git, hasGit, makeProject, makeRepo } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const BIN = fileURLToPath(new URL('../src/bin.cjs', import.meta.url));
const noShell = spawnSync('sh', ['-c', 'exit 0']).status !== 0;
const SKIPPED = /Launch Doctor check skipped: could not run \(exit code (\d+)\)/;
const FOUND = /Launch Doctor found critical problems/;

/** Run the hook block after `before` (which usually defines npx), then say that the commit went ahead. */
const hook = (before: string, cwd = makeProject({}), block = preCommitBlock('')) =>
  spawnSync('sh', ['-c', `${before}\n${block}\necho COMMITTED`], { cwd, encoding: 'utf8', env: cliEnv() });

const fakeNpx = (message: string, status: number) => `npx() { echo ${shellQuote(message)} >&2; return ${status}; }`;

test('only the dedicated exit code stops the commit', { skip: noShell }, () => {
  const r = hook(fakeNpx('the report', PRE_COMMIT_EXIT_CODE));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /the report/);
  assert.match(r.stderr, FOUND);
  assert.doesNotMatch(r.stdout, /COMMITTED/);
});

test('every other failure lets the commit through and says why', { skip: noShell }, () => {
  for (const [what, message, status] of [
    ['npm cannot fetch the package', 'npm error code ENOTCACHED', 1],
    ['Launch Doctor crashed', 'launch-doctor crashed: Error: boom', 2],
    ['npx was killed', '', 137],
  ] as const) {
    for (const before of [fakeNpx(message, status), `set -e\n${fakeNpx(message, status)}`]) {
      const r = hook(before);
      assert.equal(r.status, 0, `${what}: ${r.stderr}`);
      assert.match(r.stdout, /COMMITTED/, what);
      assert.equal(SKIPPED.exec(r.stderr)?.[1], String(status), what);
      assert.ok(r.stderr.includes(message), what);
      assert.doesNotMatch(r.stderr, FOUND, what);
    }
  }
});

test('npx not on PATH: the commit goes ahead and says why', { skip: noShell }, () => {
  const r = hook('PATH=/no-such-folder');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(SKIPPED.exec(r.stderr)?.[1], '127');
  assert.match(r.stderr, /npx.*not found/);
});

test('Node.js older than 22: the commit goes ahead and says why', { skip: noShell }, () => {
  // The real entry point, told it is running on Node.js 20.
  const script = `Object.defineProperty(process.versions, 'node', { value: '20.11.0' }); require(process.argv[1]);`;
  const r = hook(`npx() { ${shellQuote(process.execPath)} -e ${shellQuote(script)} ${shellQuote(BIN)}; }`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(SKIPPED.exec(r.stderr)?.[1], '1');
  assert.match(r.stderr, /needs Node\.js 22/);
});

/** npx as the real CLI: drop "--yes" and the package, keep the rest. */
const realCli = `npx() { shift 2; ${shellQuote(process.execPath)} ${shellQuote(CLI)} "$@"; }`;

test('with the real CLI: a staged key blocks, a clean commit is quiet', { skip: noShell || !hasGit() }, () => {
  const dir = makeRepo({ 'package.json': '{"name":"app"}' });
  writeFileSync(join(dir, 'ok.js'), 'export const a = 1;\n');
  git(dir, 'add', '-A');
  const clean = hook(realCli, dir);
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(clean.stderr, '');
  writeFileSync(join(dir, 'pay.js'), `export const key = "${fakeKey('sk_live_')}";\n`);
  git(dir, 'add', '-A');
  const bad = hook(realCli, dir);
  assert.equal(bad.status, 1, bad.stderr);
  assert.match(bad.stderr, FOUND);
  // --ci on its own still exits 1.
  const ci = spawnSync(process.execPath, [CLI, dir, '--staged', '--ci', '--no-file'], { env: cliEnv() });
  assert.equal(ci.status, 1);
});

// ---------- init --hooks --upgrade ----------

/** The block 0.4.10 wrote, for a project in the folder "web". */
const OLD_BLOCK = [
  '# >>> launch-doctor (added by "launch-doctor init --hooks") >>>',
  '# Quiet when everything is fine: the report is only shown if something is wrong.',
  `launch_doctor_output=$(npx --yes "launch-doctor@0.4.10" 'web' --staged --ci --no-file 2>&1)`,
  'launch_doctor_status=$?',
  'if [ "$launch_doctor_status" -ne 0 ]; then',
  '  printf "%s\\n" "$launch_doctor_output" >&2',
  'fi',
  'if [ "$launch_doctor_status" -eq 1 ]; then',
  '  echo "Launch Doctor found critical problems in the files you are committing. Fix them, or commit anyway with: git commit --no-verify" >&2',
  '  exit 1',
  'fi',
  '# <<< launch-doctor <<<',
];

const BEFORE = ['#!/bin/sh', '# mine, before: launch-doctor@0.1.0', 'export FOO=1'];
const AFTER = ['# mine, after', 'npx --yes "launch-doctor@0.4.10" --ci', 'exit 0', ''];
const HOOK = '.git/hooks/pre-commit';

function withHook(text: string): string {
  const dir = makeRepo({ 'package.json': '{"name":"app"}' });
  writeFileSync(join(dir, HOOK), text);
  return dir;
}

test('--upgrade rewrites only what is between the markers', { skip: !hasGit() }, () => {
  for (const eol of ['\n', '\r\n']) {
    const dir = withHook([...BEFORE, ...OLD_BLOCK, ...AFTER].join(eol));
    const r = upgradeHooks(dir);
    assert.deepEqual(
      r.changed.map((c) => c.file),
      [HOOK],
    );
    const text = readFileSync(join(dir, HOOK), 'utf8');
    const head = [...BEFORE, OLD_BLOCK[0]].join(eol);
    const tail = [OLD_BLOCK.at(-1), ...AFTER].join(eol);
    assert.ok(text.startsWith(`${head}${eol}`), text);
    assert.ok(text.endsWith(`${eol}${tail}`), text);
    // The folder is kept, and the block is the one a fresh install writes.
    const fresh = preCommitBlock('web').trimEnd().split('\n').join(eol);
    assert.equal(text, [...BEFORE, fresh, ...AFTER].join(eol));
    assert.ok(r.changed[0]!.before.some((l) => l.includes('-eq 1')));
    assert.ok(r.changed[0]!.after.some((l) => l.includes(pinnedPackage())));
    // A second run has nothing to do.
    assert.deepEqual(upgradeHooks(dir).changed, []);
    assert.deepEqual(upgradeHooks(dir).current, [[HOOK, pinnedPackage()]]);
  }
});

test('--upgrade leaves a hook it did not write, or one that was edited, and says so', { skip: !hasGit() }, () => {
  const edited = [OLD_BLOCK[0], 'my_wrapper launch-doctor', OLD_BLOCK.at(-1)];
  for (const [text, why] of [
    ['#!/bin/sh\nnpx launch-doctor --staged --ci --no-file\n', /no markers/],
    ['#!/bin/sh\nnpm test\n', /no launch-doctor hook/],
    [['#!/bin/sh', ...OLD_BLOCK.slice(0, -1)].join('\n'), /no end marker/],
    [['#!/bin/sh', ...edited].join('\n'), /was edited/],
  ] as const) {
    const dir = withHook(text);
    const r = upgradeHooks(dir);
    assert.equal(readFileSync(join(dir, HOOK), 'utf8'), text);
    assert.match(r.skipped.find(([f]) => f === HOOK)![1], why);
  }
});

/** Windows needs developer mode or admin rights for a file symlink. */
function canSymlink(): boolean {
  const dir = makeProject({ a: 'x' });
  try {
    symlinkSync(join(dir, 'a'), join(dir, 'b'), 'file');
    return true;
  } catch {
    return false;
  }
}

test('--upgrade never writes through a symlinked hook', { skip: !hasGit() || !canSymlink() }, () => {
  const original = ['#!/bin/sh', ...OLD_BLOCK, ''].join('\n');
  const target = join(makeProject({ 'script.sh': original }), 'script.sh');
  const dir = makeRepo({ 'package.json': '{"name":"app"}' });
  symlinkSync(target, join(dir, HOOK), 'file');
  const r = upgradeHooks(dir);
  assert.equal(readFileSync(target, 'utf8'), original);
  assert.match(r.skipped.find(([f]) => f === HOOK)![1], /link or a special file/);
});

test('a fresh install writes the new block', { skip: !hasGit() }, () => {
  const dir = makeRepo({ 'package.json': '{"name":"app"}' });
  setupHooks(dir);
  const text = readFileSync(join(dir, HOOK), 'utf8');
  assert.ok(text.includes(`-eq ${PRE_COMMIT_EXIT_CODE} ]`));
  assert.deepEqual(upgradeHooks(dir).changed, []);
});
