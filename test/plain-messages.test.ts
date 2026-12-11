import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeProject } from './helpers.js';

// 0.4.12 (QA 1.2, 4.3, 4.5, 4.14, 4.15): plain sentences instead of ENOENT, and exit 2 when a file you asked for
// could not be written.

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args: string[], cwd?: string) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    timeout: 120_000,
  });
const app = () =>
  makeProject({
    'package.json': JSON.stringify({ name: 'x', dependencies: { next: '15.0.0', react: '19.0.0' } }),
    'app/page.tsx': 'export default function Page() { return <main>hi</main>; }\n',
  });

test('--out into a folder that does not exist says so and exits 2', () => {
  const dir = app();
  const r = run([dir, '--out', join(dir, 'no', 'such', 'x.md')]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /the folder .*no[\\/]such does not exist\. Create it first\./);
  assert.doesNotMatch(r.stderr, /ENOENT|\.tmp/);
});

test('--out . says it is a folder', () => {
  const dir = app();
  const r = run([dir, '--out', dir]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /it is a folder\. Give a file name/);
});

test('--sarif into a missing folder says so, without a temp file name', () => {
  const dir = app();
  const r = run([dir, '--sarif', join(dir, 'gone', 's.sarif')]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /does not exist\. Create it first\./);
  assert.doesNotMatch(r.stderr, /ENOENT|\.tmp/);
});

test('prompt -1 and the words version and help are explained', () => {
  const dir = app();
  assert.match(run(['prompt', '-1', dir]).stderr, /Prompt numbers start at 1/);
  const v = run(['version'], dir);
  assert.equal(v.status, 2);
  assert.match(v.stderr, /Did you mean --version\?/);
  assert.match(run(['help'], dir).stderr, /Did you mean --help\?/);
});
