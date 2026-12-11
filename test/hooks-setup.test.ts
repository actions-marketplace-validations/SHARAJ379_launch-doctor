import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pinnedPackage, preCommitBlock, setupHooks } from '../src/hooks-setup.js';
import { version } from '../src/version.js';
import { gitOut, hasGit, makeProject, makeRepo } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const skip = !hasGit();
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), 'utf8');
const json = (dir: string, rel: string) => JSON.parse(read(dir, rel));
const write = (dir: string, rel: string, text: string) => {
  mkdirSync(join(dir, rel, '..'), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const PKG = { 'package.json': '{"name":"app"}' };
const PIN = pinnedPackage();
const CLAUDE_CMD = `npx --yes "${PIN}" hook claude`;
const CURSOR_CMD = `npx --yes "${PIN}" hook cursor`;

test('init --hooks creates the Claude Code, Cursor and pre-commit hooks', { skip }, () => {
  const dir = makeRepo(PKG);
  const r = setupHooks(dir);
  assert.deepEqual(r.created, ['.claude/settings.json', '.cursor/hooks.json', '.git/hooks/pre-commit']);
  assert.deepEqual(r.updated, []);
  assert.deepEqual(r.skipped, []);

  const claude = json(dir, '.claude/settings.json');
  assert.deepEqual(claude.hooks.PostToolUse, [
    {
      matcher: 'Write|Edit|MultiEdit',
      hooks: [{ type: 'command', command: CLAUDE_CMD, timeout: 60 }],
    },
  ]);
  assert.deepEqual(json(dir, '.cursor/hooks.json'), {
    version: 1,
    hooks: { stop: [{ command: CURSOR_CMD, timeout: 60 }] },
  });
  const pre = read(dir, '.git/hooks/pre-commit');
  assert.match(pre, /^#!\/bin\/sh\n# >>> launch-doctor/);
  assert.ok(pre.includes(`$(npx --yes "${PIN}" --staged --ci --no-file --pre-commit 2>&1)`));
  assert.match(pre, /-eq 42 ]; then/);
  assert.match(pre, /--no-verify/);
});

test('running it twice changes nothing the second time', { skip }, () => {
  const dir = makeRepo(PKG);
  setupHooks(dir);
  const before = ['.claude/settings.json', '.cursor/hooks.json', '.git/hooks/pre-commit'].map((f) => read(dir, f));
  const again = setupHooks(dir);
  assert.deepEqual(again.created, []);
  assert.deepEqual(again.updated, []);
  assert.equal(again.skipped.length, 3);
  assert.ok(again.skipped.every(([, why]) => why === 'already set up'));
  assert.deepEqual(
    ['.claude/settings.json', '.cursor/hooks.json', '.git/hooks/pre-commit'].map((f) => read(dir, f)),
    before,
  );
});

test('existing Claude Code settings and hooks are kept, and ours is added', { skip }, () => {
  const dir = makeRepo(PKG);
  const existing = {
    permissions: { allow: ['Bash(npm test)'] },
    hooks: {
      PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo hi' }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }],
    },
  };
  write(dir, '.claude/settings.json', JSON.stringify(existing));
  const r = setupHooks(dir);
  assert.ok(r.updated.includes('.claude/settings.json'));
  const merged = json(dir, '.claude/settings.json');
  assert.deepEqual(merged.permissions, existing.permissions);
  assert.deepEqual(merged.hooks.Stop, existing.hooks.Stop);
  assert.equal(merged.hooks.PostToolUse.length, 2);
  assert.deepEqual(merged.hooks.PostToolUse[0], existing.hooks.PostToolUse[0]);
  assert.equal(merged.hooks.PostToolUse[1].hooks[0].command, CLAUDE_CMD);
});

test('existing Cursor hooks are kept, and ours is added', { skip }, () => {
  const dir = makeRepo(PKG);
  write(
    dir,
    '.cursor/hooks.json',
    JSON.stringify({
      version: 1,
      hooks: { stop: [{ command: './mine.sh' }], afterFileEdit: [{ command: './fmt.sh' }] },
    }),
  );
  setupHooks(dir);
  const merged = json(dir, '.cursor/hooks.json');
  assert.deepEqual(merged.hooks.afterFileEdit, [{ command: './fmt.sh' }]);
  assert.equal(merged.hooks.stop.length, 2);
  assert.deepEqual(merged.hooks.stop[0], { command: './mine.sh' });
  assert.equal(merged.version, 1);
});

test('settings files that are not valid JSON, or have an unexpected shape, are left alone', { skip }, () => {
  const dir = makeRepo(PKG);
  write(dir, '.claude/settings.json', '{ // my comment\n "hooks": {} }');
  write(dir, '.cursor/hooks.json', JSON.stringify({ hooks: { stop: 'nope' } }));
  const r = setupHooks(dir);
  assert.equal(read(dir, '.claude/settings.json'), '{ // my comment\n "hooks": {} }');
  assert.equal(read(dir, '.cursor/hooks.json'), JSON.stringify({ hooks: { stop: 'nope' } }));
  assert.deepEqual(
    r.skipped.map(([f]) => f),
    ['.claude/settings.json', '.cursor/hooks.json'],
  );
  assert.ok(r.skipped.every(([, why]) => /left alone/.test(why)));
  assert.deepEqual(r.created, ['.git/hooks/pre-commit'], 'the other hooks are still set up');
});

test('an existing shell pre-commit hook keeps its content and gets the check first', { skip }, () => {
  const dir = makeRepo(PKG);
  const original = '#!/bin/sh\nnpm run lint\nexit 0\n';
  write(dir, '.git/hooks/pre-commit', original);
  const r = setupHooks(dir);
  assert.ok(r.updated.includes('.git/hooks/pre-commit'));
  const pre = read(dir, '.git/hooks/pre-commit');
  assert.ok(pre.startsWith('#!/bin/sh\n# >>> launch-doctor'));
  assert.ok(pre.endsWith('# <<< launch-doctor <<<\nnpm run lint\nexit 0\n'));
  assert.ok(pre.indexOf('launch-doctor --staged') < pre.indexOf('exit 0'), 'before any later exit');
  // Husky-style hooks have no shebang.
  const husky = makeRepo(PKG);
  write(husky, '.git/hooks/pre-commit', 'npm test\n');
  setupHooks(husky);
  assert.ok(read(husky, '.git/hooks/pre-commit').startsWith('# >>> launch-doctor'));
  assert.ok(read(husky, '.git/hooks/pre-commit').endsWith('npm test\n'));
});

test('a pre-commit hook written in another language is not touched', { skip }, () => {
  const dir = makeRepo(PKG);
  const node = '#!/usr/bin/env node\nconsole.log("hi")\n';
  write(dir, '.git/hooks/pre-commit', node);
  const r = setupHooks(dir);
  assert.equal(read(dir, '.git/hooks/pre-commit'), node);
  assert.match(r.skipped.find(([f]) => f === '.git/hooks/pre-commit')![1], /not a shell script/);
});

test('core.hooksPath is respected', { skip }, () => {
  const dir = makeRepo(PKG);
  gitOut(dir, 'config', 'core.hooksPath', '.husky');
  const r = setupHooks(dir);
  assert.ok(r.created.includes('.husky/pre-commit'));
  assert.ok(!existsSync(join(dir, '.git/hooks/pre-commit')));
});

test('outside git, the pre-commit hook is skipped and the others are still set up', () => {
  const dir = makeProject(PKG);
  const r = setupHooks(dir);
  assert.deepEqual(r.created, ['.claude/settings.json', '.cursor/hooks.json']);
  assert.match(r.skipped.find(([f]) => f === 'pre-commit hook')![1], /git repository/);
});

test('a project in a subfolder tells the pre-commit hook which folder to check', { skip }, () => {
  const dir = makeRepo({ 'app/package.json': '{"name":"app"}', 'README.md': 'x\n' });
  setupHooks(join(dir, 'app'));
  assert.ok(
    read(dir, '.git/hooks/pre-commit').includes(
      `$(npx --yes "${PIN}" 'app' --staged --ci --no-file --pre-commit 2>&1)`,
    ),
  );
  assert.ok(existsSync(join(dir, 'app/.claude/settings.json')));
});

const hasSh = spawnSync('sh', ['-c', 'true']).status === 0;

test('a folder name with shell syntax reaches the CLI as one plain argument', { skip: !hasSh }, () => {
  const names = [
    'app$(touch pwned1)',
    'app`touch pwned2`',
    'app"quoted"$(touch pwned3)',
    "it's",
    "a'$(touch pwned4)'b",
    "a'\\''b",
    '-rf',
    '--ci',
    'with space/and $HOME',
  ];
  for (const name of names) {
    const dir = makeProject({});
    // npx is replaced by a function that writes its arguments, one per line, so only the shell's handling of the
    // generated line is tested and nothing is downloaded.
    const script = `npx() { printf '%s\\n' "$@" > args.txt; }\n${preCommitBlock(name)}`;
    const r = spawnSync('sh', ['-c', script], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, `${name}: ${r.stderr}`);
    const args = read(dir, 'args.txt').split('\n');
    const expected = name.startsWith('-') ? `./${name}` : name;
    assert.equal(args[2], expected, `${name} should reach the CLI unchanged`);
    assert.deepEqual(args.slice(3, 6), ['--staged', '--ci', '--no-file']);
    for (const n of [1, 2, 3, 4]) assert.ok(!existsSync(join(dir, `pwned${n}`)), `${name} ran a command`);
  }
});

test('launch-doctor init --hooks prints what it did and leaves the usual init files alone', { skip }, () => {
  const dir = makeRepo(PKG);
  const run = (args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  const first = run(['init', '--hooks', dir]);
  assert.equal(first.status, 0);
  assert.match(first.stdout, /created\s+\.claude\/settings\.json/);
  assert.match(first.stdout, /created\s+\.cursor\/hooks\.json/);
  assert.match(first.stdout, /created\s+\.git\/hooks\/pre-commit/);
  assert.ok(!existsSync(join(dir, '.launchdoctorignore')));
  assert.ok(!existsSync(join(dir, '.github/workflows/launch-doctor.yml')));
  const second = run(['init', dir, '--hooks']);
  assert.match(second.stdout, /skipped\s+\.claude\/settings\.json.*already set up/);
  const bad = run(['init', '--nope']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /init only takes --hooks/);
});

test('every generated hook command is pinned to this exact version, not a range', { skip }, () => {
  const range = `launch-doctor@${version()}`;
  assert.equal(PIN, range);
  assert.ok(!PIN.includes('^') && !PIN.includes('~'), PIN);
  const dir = makeRepo(PKG);
  setupHooks(dir);
  const commands = [
    json(dir, '.claude/settings.json').hooks.PostToolUse[0].hooks[0].command,
    json(dir, '.cursor/hooks.json').hooks.stop[0].command,
    read(dir, '.git/hooks/pre-commit')
      .split('\n')
      .find((l) => l.includes('--staged')) ?? '',
  ];
  assert.equal(commands.length, 3);
  for (const c of commands) {
    assert.ok(c.includes(range), `${c} should contain ${range}`);
    assert.ok(!/launch-doctor(?!@)/.test(c.replace(/^.*npx/, '')), `${c} must not use an unpinned launch-doctor`);
  }
});

test('hooks written by an older release (no version) are left alone, not duplicated', { skip }, () => {
  const dir = makeRepo(PKG);
  const oldClaude = {
    hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ command: 'npx --yes launch-doctor hook claude' }] }] },
  };
  write(dir, '.claude/settings.json', JSON.stringify(oldClaude));
  write(
    dir,
    '.cursor/hooks.json',
    JSON.stringify({ version: 1, hooks: { stop: [{ command: 'npx --yes launch-doctor hook cursor' }] } }),
  );
  const r = setupHooks(dir);
  assert.deepEqual(json(dir, '.claude/settings.json'), oldClaude);
  assert.equal(json(dir, '.cursor/hooks.json').hooks.stop.length, 1);
  assert.deepEqual(r.created, ['.git/hooks/pre-commit']);
});

test('init --hooks run twice through the CLI leaves every file byte-for-byte the same', { skip }, () => {
  const dir = makeRepo(PKG);
  const files = ['.claude/settings.json', '.cursor/hooks.json', '.git/hooks/pre-commit'];
  const run = () =>
    spawnSync(process.execPath, [CLI, 'init', '--hooks', dir], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    });
  assert.equal(run().status, 0);
  const before = files.map((f) => read(dir, f));
  assert.equal(run().status, 0);
  assert.deepEqual(
    files.map((f) => read(dir, f)),
    before,
  );
});
