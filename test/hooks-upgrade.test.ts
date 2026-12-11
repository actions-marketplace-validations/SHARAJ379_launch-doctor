import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pinnedPackage, setupHooks, upgradeHooks } from '../src/hooks-setup.js';
import { hasGit, makeProject, makeRepo } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const skip = !hasGit();
const PIN = pinnedPackage();
const OLD = 'launch-doctor@^0.3.0';
const FILES = ['.claude/settings.json', '.cursor/hooks.json', '.git/hooks/pre-commit'];
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), 'utf8');
const edit = (dir: string, rel: string, change: (text: string) => string) =>
  writeFileSync(join(dir, rel), change(read(dir, rel)));

/** A repository whose hooks were installed by an older release (pinned to ^0.3.0), next to the user's own hooks. */
function oldInstall(): string {
  const dir = makeRepo({ 'package.json': '{"name":"app"}' });
  setupHooks(dir);
  for (const rel of FILES) edit(dir, rel, (t) => t.split(PIN).join(OLD));
  // The user's own hook and settings, in their own formatting, which must come through byte for byte.
  edit(dir, '.claude/settings.json', (t) =>
    t.replace(
      '"hooks": {',
      '"model": "opus",\n    "hooks": {\n    "Stop": [ { "hooks": [ { "type": "command", "command": "npm run lint" } ] } ],',
    ),
  );
  edit(dir, '.git/hooks/pre-commit', (t) => `${t}\n# my own check\nnpx --yes "${OLD}" --ci\n`);
  return dir;
}

test('init --hooks --upgrade changes only the launch-doctor command in each hook', { skip }, () => {
  const dir = oldInstall();
  const before = Object.fromEntries(FILES.map((f) => [f, read(dir, f)]));
  const r = upgradeHooks(dir);
  assert.deepEqual(
    r.changed.map((c) => c.file),
    FILES,
  );
  assert.deepEqual(r.unpinned, []);
  for (const f of FILES) {
    const after = read(dir, f);
    // The only difference is the package spec on the launch-doctor hook line(s).
    const changedLines = after.split('\n').filter((l, i) => l !== before[f]!.split('\n')[i]);
    assert.ok(changedLines.length >= 1, f);
    for (const l of changedLines) assert.ok(l.includes(PIN), `${f}: ${l}`);
    assert.equal(after.split(PIN).join(OLD), before[f], `${f}: nothing else changed`);
  }
  // The user's own lines are untouched, including one outside the launch-doctor block that mentions launch-doctor.
  assert.match(read(dir, '.claude/settings.json'), /"command": "npm run lint"/);
  assert.ok(read(dir, '.git/hooks/pre-commit').includes(`# my own check\nnpx --yes "${OLD}" --ci`));
  // The before and after lines are reported.
  const claude = r.changed.find((c) => c.file === '.claude/settings.json')!;
  assert.ok(claude.before[0]!.includes(OLD) && claude.after[0]!.includes(PIN));
  assert.ok(JSON.parse(read(dir, '.claude/settings.json')).model === 'opus');
});

test('a second upgrade finds everything up to date and writes nothing', { skip }, () => {
  const dir = oldInstall();
  upgradeHooks(dir);
  const r = upgradeHooks(dir);
  assert.deepEqual(r.changed, []);
  assert.deepEqual(
    r.current.map(([f]) => f),
    FILES,
  );
  assert.ok(r.current.every(([, spec]) => spec === PIN));
});

test('dryRun reports the change without writing', { skip }, () => {
  const dir = oldInstall();
  const before = read(dir, '.cursor/hooks.json');
  const r = upgradeHooks(dir, { dryRun: true });
  assert.equal(r.changed.length, 3);
  assert.equal(read(dir, '.cursor/hooks.json'), before);
});

test('hooks installed without a version are reported, not rewritten', { skip }, () => {
  const dir = oldInstall();
  edit(dir, '.claude/settings.json', (t) => t.split(`\\"${OLD}\\"`).join('launch-doctor'));
  const before = read(dir, '.claude/settings.json');
  const r = upgradeHooks(dir);
  assert.deepEqual(r.unpinned, ['.claude/settings.json']);
  assert.equal(read(dir, '.claude/settings.json'), before);
  assert.ok(!r.changed.some((c) => c.file === '.claude/settings.json'));
});

test('a folder without launch-doctor hooks is left alone', () => {
  const dir = makeProject({ 'package.json': '{"name":"app"}', '.claude/settings.json': '{ "model": "opus" }\n' });
  const r = upgradeHooks(dir);
  assert.deepEqual(r.changed, []);
  assert.deepEqual(r.skipped, [
    ['.claude/settings.json', 'no launch-doctor hook in it'],
    ['.cursor/hooks.json', 'not found'],
    ['pre-commit hook', 'not a git repository'],
  ]);
  assert.equal(read(dir, '.claude/settings.json'), '{ "model": "opus" }\n');
});

test('the CLI shows the lines it changes', { skip }, () => {
  const dir = oldInstall();
  const res = spawnSync(process.execPath, [CLI, 'init', dir, '--hooks', '--upgrade'], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, new RegExp(`- .*${OLD.replace(/[.^]/g, '\\$&')}.*hook claude`));
  assert.match(res.stdout, new RegExp(`\\+ .*${PIN.replace(/[.^]/g, '\\$&')}.*hook claude`));
  assert.match(res.stdout, /upgraded {2}\.git\/hooks\/pre-commit/);
  assert.equal(spawnSync(process.execPath, [CLI, 'init', dir, '--upgrade'], { encoding: 'utf8' }).status, 2);
});

test('hooks pinned to an older exact version (0.4.7 and later) are upgraded too', { skip }, () => {
  const dir = makeRepo({ 'package.json': '{"name":"app"}' });
  setupHooks(dir);
  const older = 'launch-doctor@0.4.7';
  for (const rel of FILES) edit(dir, rel, (t) => t.split(PIN).join(older));
  const r = upgradeHooks(dir);
  assert.deepEqual(
    r.changed.map((c) => c.file),
    FILES,
  );
  for (const c of r.changed) {
    assert.ok(c.before[0]!.includes(older), c.before[0]);
    assert.ok(c.after[0]!.includes(PIN), c.after[0]);
  }
  for (const rel of FILES) assert.ok(!read(dir, rel).includes(older), rel);
});
