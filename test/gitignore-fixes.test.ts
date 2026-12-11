// LAUNCH_FIXES.md lists the app's weak spots, so writing it also keeps it out of git.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureGitignore } from '../src/init.js';
import { cliEnv, fakeKey, gitOut, hasGit, makeProject, makeRepo } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args: string[]) =>
  spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: cliEnv({ NO_COLOR: '1' }), timeout: 60_000 });

const files = (extra: Record<string, string> = {}) => ({
  'package.json': '{"name":"app"}',
  'index.js': `const key = "${fakeKey('sk_live_')}";\n`,
  ...extra,
});
const read = (dir: string, name = '.gitignore') => readFileSync(join(dir, name), 'utf8');

test('a scan that writes LAUNCH_FIXES.md creates a .gitignore for it', () => {
  const dir = makeProject(files());
  const r = run([dir, '--offline']);
  assert.ok(existsSync(join(dir, 'LAUNCH_FIXES.md')));
  assert.equal(read(dir), 'LAUNCH_FIXES.md\n');
  assert.match(r.stderr, /Added LAUNCH_FIXES\.md to \.gitignore/);
});

test('an existing .gitignore only gains the one line, in its own line endings, and only once', () => {
  const dir = makeProject(files({ '.gitignore': 'node_modules\r\n# mine\r\n*.log' }));
  run([dir, '--offline']);
  const second = run([dir, '--offline', '--report']);
  assert.equal(read(dir), 'node_modules\r\n# mine\r\n*.log\r\nLAUNCH_FIXES.md\r\n');
  assert.doesNotMatch(second.stderr, /gitignore/);
});

test('a line already there, or a "!" line asking to commit the file, is left as it is', () => {
  for (const text of ['LAUNCH_FIXES.md\n', '/LAUNCH_FIXES.md\r\n', '﻿LAUNCH_FIXES.md\n', '!LAUNCH_FIXES.md\n']) {
    const dir = makeProject({ '.gitignore': text });
    assert.equal(ensureGitignore(dir, 'LAUNCH_FIXES.md'), 'present', JSON.stringify(text));
    assert.equal(read(dir), text);
  }
  // A longer name is not the same line.
  assert.equal(ensureGitignore(makeProject({ '.gitignore': 'LAUNCH_FIXES.mdx\n' }), 'LAUNCH_FIXES.md'), 'updated');
});

test('a .gitignore that is not UTF-8 is not rewritten', () => {
  const dir = makeProject({});
  const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
  writeFileSync(join(dir, '.gitignore'), bytes);
  assert.equal(ensureGitignore(dir, 'LAUNCH_FIXES.md'), 'skipped');
  assert.deepEqual(readFileSync(join(dir, '.gitignore')), bytes);
});

test('--no-file writes neither the fix file nor .gitignore', () => {
  const dir = makeProject(files());
  run([dir, '--offline', '--no-file']);
  assert.ok(!existsSync(join(dir, '.gitignore')));
});

test('a tracked LAUNCH_FIXES.md gets a warning with the command to stop tracking it', { skip: !hasGit() }, () => {
  const dir = makeRepo(files({ 'LAUNCH_FIXES.md': 'old\n' }));
  for (const args of [
    [dir, '--offline'],
    ['init', dir],
  ]) {
    const r = run(args);
    assert.match(r.stdout + r.stderr, /already tracked by git/, args.join(' '));
    assert.match(r.stdout + r.stderr, /git rm --cached LAUNCH_FIXES\.md/);
  }
  // The command it prints is the one that works.
  gitOut(dir, 'rm', '-q', '--cached', 'LAUNCH_FIXES.md');
  assert.doesNotMatch(run([dir, '--offline']).stderr, /already tracked/);
});

test('init keeps every file that lists problems out of git', () => {
  const dir = makeProject({ 'package.json': '{"name":"app"}' });
  run(['init', dir]);
  assert.equal(read(dir), '.launchdoctor/\nLAUNCH_FIXES.md\nLAUNCH_FIXES_LIVE.md\n');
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

test('a symlinked .gitignore is never written through', { skip: !canSymlink() }, () => {
  const victim = join(makeProject({ 'victim.txt': 'precious\n' }), 'victim.txt');
  const dir = makeProject(files());
  symlinkSync(victim, join(dir, '.gitignore'), 'file');
  const r = run([dir, '--offline']);
  assert.equal(readFileSync(victim, 'utf8'), 'precious\n');
  assert.match(r.stderr, /add LAUNCH_FIXES\.md to it yourself/);
});
