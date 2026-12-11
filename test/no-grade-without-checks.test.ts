import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../src/index.js';
import { callTool } from '../src/mcp.js';
import { fakeKey, git, hasGit, makeProject, makeRepo } from './helpers.js';

// 0.4.8, from the December deep review: never print a grade, "Ready" or "all good" when nothing was checked or when
// problems are only hidden. Each test here fails on 0.4.7.

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args: string[]) =>
  spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
const APP = {
  'package.json': JSON.stringify({ name: 'app', dependencies: { next: '^16.0.0', react: '^19.0.0' } }),
  'src/pay.ts': `export const key = "${fakeKey('sk_' + 'live_', 24, 3)}";\n`,
};
const text = (r: { content: { text: string }[] }) => r.content.map((c) => c.text).join('\n');
const ALL = 'secrets,database,access,payments,costs,email,monitoring,legal,first-impressions';

test('C1: problems hidden by the baseline are named in the headline, never "Ready" or "all good" below an A', () => {
  const dir = makeProject(APP);
  assert.equal(run([dir, '--update-baseline', '--no-file']).status, 0);
  const r = run([dir, '--no-file']);
  assert.match(r.stdout, /NOT READY TO LAUNCH: 1 critical problem is in your baseline/);
  assert.doesNotMatch(r.stdout, /Nice work|Almost ready|Getting there/);
  for (const line of r.stdout.split('\n').filter((l) => /all good/.test(l))) {
    assert.match(line, /\sA\s+all good/, `"all good" next to a grade below A: ${line}`);
  }
  assert.match(r.stdout, /Security basics\s+F\s+1 finding in your baseline/);
});

test('C2: the prompt count counts each finding once when a baseline exists', () => {
  const dir = makeProject(APP);
  run([dir, '--update-baseline', '--no-file']);
  const all = JSON.parse(run([dir, '--no-baseline', '--json']).stdout);
  const total = all.categories.flatMap((c: { findings: unknown[] }) => c.findings).length;
  const r = run(['prompt', String(total + 1), dir]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, new RegExp(`There are only ${total} fix prompts, so there is no prompt ${total + 1}`));
  assert.equal(run(['prompt', String(total), dir]).status, 0, 'the last one is reachable');
});

test('C3: --only and --skip that leave no category are refused with exit 2', () => {
  const dir = makeProject(APP);
  for (const args of [
    ['--skip', ALL],
    ['--only', 'secrets', '--skip', 'secrets'],
  ]) {
    const r = run([dir, ...args, '--no-file']);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /leave no category to check/);
    assert.doesNotMatch(r.stdout, /Ready/);
  }
});

test('M1: MCP scan_project refuses only/skip that leave no category', async () => {
  const dir = makeProject(APP);
  for (const args of [{ only: [] }, { only: ['secrets'], skip: ['secrets'] }, { skip: ALL.split(',') }]) {
    const r = await callTool('scan_project', args, dir);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(text(r), /leave no category to run/);
    assert.doesNotMatch(text(r), /100\/100|ready to launch|Nice work|Almost ready|Getting there/i);
  }
});

test('M2: rescan with no changed files says nothing changed and shows the last full scan, not a grade of 0 files', {
  skip: !hasGit(),
}, async () => {
  const dir = makeRepo(APP);
  const full = await callTool('scan_project', {}, dir);
  assert.match(text(full), /Security basics F/);
  const r = await callTool('rescan', {}, dir);
  assert.notEqual(r.isError, true);
  assert.match(text(r), /^Nothing changed since the last scan/);
  assert.match(text(r), /Security basics F/, 'the last full result, not A');
  assert.doesNotMatch(text(r), /100\/100|Nice work/);
  assert.equal((r.structuredContent as { unchanged?: boolean }).unchanged, true);
});

test('M2: a rescan of some files never shows a project grade', { skip: !hasGit() }, async () => {
  const dir = makeRepo(APP);
  writeFileSync(join(dir, 'src/ok.ts'), 'export const ok = 1;\n');
  git(dir, 'add', '-A');
  const r = await callTool('rescan', { paths: ['src/ok.ts'] }, dir);
  assert.match(text(r), /Only 1 changed file checked: this is not a grade for the whole project/);
  assert.match(text(r), /No project grade for a scan of only some files/);
  assert.doesNotMatch(text(r), /overall [A-F], \d+\/100/);
});

test('Lb1: runDoctor on a missing folder throws the same error as the CLI', async () => {
  const missing = join(makeProject({}), 'does-not-exist');
  await assert.rejects(runDoctor(missing), (err: Error) => {
    assert.match(err.message, /^Folder not found: /);
    return true;
  });
  const cli = run([missing]);
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /Folder not found: /);
  await assert.rejects(runDoctor(makeProject(APP), { only: ['secrets'], skip: ['secrets'] }), /Nothing to check/);
});
