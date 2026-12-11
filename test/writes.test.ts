import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cliEnv, makeProject } from './helpers.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: cliEnv() });

/** A project whose `name` folder is a link (a junction on Windows, a symlink elsewhere) to an empty folder outside it. */
function linkedFolder(name: string) {
  const dir = makeProject({ 'package.json': '{"name":"linked","dependencies":{"next":"15.0.0"}}\n' });
  const outside = mkdtempSync(join(tmpdir(), 'launch-doctor-outside-'));
  symlinkSync(outside, join(dir, name), 'junction');
  return { dir, outside };
}

test('--report never writes through a .launchdoctor folder that is a link', () => {
  const { dir, outside } = linkedFolder('.launchdoctor');
  const r = run([dir, '--offline', '--report', '--no-file']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(outside), [], 'report.md was written outside the project');
  assert.match(r.stderr, /\.launchdoctor is a link or a special file/);
});

test('init never writes through a .github folder that is a link', () => {
  const { dir, outside } = linkedFolder('.github');
  const r = run(['init', dir]);
  assert.deepEqual(readdirSync(outside), [], 'the workflow was written outside the project');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /\.github is a link or a special file/);
});

test('init --hooks never writes through a .claude or .cursor folder that is a link', () => {
  for (const name of ['.claude', '.cursor']) {
    const { dir, outside } = linkedFolder(name);
    const r = run(['init', '--hooks', dir]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readdirSync(outside), [], `${name}: a hook file was written outside the project`);
    assert.ok(r.stdout.includes(`skipped  ${name}/`), r.stdout);
  }
});

test('init explains a file it cannot write instead of crashing', () => {
  const dir = makeProject({ 'package.json': '{"name":"x"}\n', '.github': 'a file where a folder should be\n' });
  const r = run(['init', dir]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^launch-doctor: init couldn't write its files: \.github is a file, not a folder/);
  assert.doesNotMatch(r.stderr, /crashed|\n\s+at /);
  assert.ok(!existsSync(join(dir, '.github', 'workflows')));
});
