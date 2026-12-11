import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { callTool } from '../src/mcp.js';
import { fakeKey, makeProject } from './helpers.js';

// Minor findings from the December 2026 deep review that 0.4.8 fixes (C5, C6, C9, M3). Each fails on 0.4.7.

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args: string[], cwd?: string) =>
  spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
const APP = {
  'package.json': JSON.stringify({ name: 'app', dependencies: { next: '^16.0.0', react: '^19.0.0' } }),
  'src/pay.ts': `export const key = "${fakeKey('sk_' + 'live_', 24, 5)}";\n`,
};

test('C6: a file given as the folder is called a file, not "not found"', () => {
  const dir = makeProject(APP);
  const r = run([join(dir, 'package.json')]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /is a file, not a folder: give the folder that contains it/);
  assert.doesNotMatch(r.stderr, /Folder not found/);
});

test('C5: "-" is refused as a file name instead of creating a file called "-"', () => {
  const dir = makeProject(APP);
  const r = run([dir, '--json', '--sarif', '-'], dir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--sarif -: standard output is not supported here/);
});

test('C9: options that change nothing say so, and contradictory baseline options are refused', () => {
  const dir = makeProject(APP);
  assert.match(
    run([dir, '--history-depth', '5', '--no-file']).stderr,
    /--history-depth only works with --history, so it was ignored/,
  );
  assert.match(run([dir, '--out', join(dir, 'x.md'), '--no-file']).stderr, /--no-file means --out is not written/);
  assert.match(
    run([dir, '--domain', 'example.com', '--offline', '--no-file']).stderr,
    /--offline skips the email DNS check/,
  );
  const both = run([dir, '--no-baseline', '--update-baseline', '--no-file']);
  assert.equal(both.status, 2);
  assert.match(both.stderr, /Use either --update-baseline or --no-baseline, not both/);
});

test('M3: fix_plan with an offset past the last task says so', async () => {
  const dir = makeProject(APP);
  const r = await callTool('fix_plan', { offset: 1000 }, dir);
  const text = r.content.map((c) => c.text).join('\n');
  assert.match(text, /Offset 1000 is past the last task \(\d+\)/);
  assert.doesNotMatch(text, /Nothing to plan: no findings/);
});
