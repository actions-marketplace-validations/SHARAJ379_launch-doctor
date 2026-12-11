import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readFileSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../src/index.js';
import { resetLedgers } from '../src/ledger.js';
import { callTool } from '../src/mcp.js';
import { cliEnv, fakeKey, makeProject } from './helpers.js';

// Not read means not passed (QA 5.1, 5.4, 5.8, 5.9, 5.10, 1.4).

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const opts = { offline: true, useGit: false } as const;
const LIVE = fakeKey(`${'sk_'}${'live_'}`, 40);

const app = (extra: Record<string, string>) =>
  makeProject({
    'package.json': '{"name":"app","dependencies":{"next":"15","react":"19"}}',
    'app/page.tsx': 'export default function Page() {\n  return <h1>Hi</h1>;\n}\n',
    'app/layout.tsx': 'export default function L({ children }) {\n  return <html><body>{children}</body></html>;\n}\n',
    'lib/util.ts': 'export const one = 1;\n',
    ...extra,
  });

const run = (dir: string, ...args: string[]) =>
  spawnSync(process.execPath, [cli, dir, '--offline', ...args], { encoding: 'utf8', env: cliEnv({ NO_COLOR: '1' }) });

const flat = (text: string) => text.replace(/\s+/g, ' ');

/** No output may claim that code which was not read is fine. */
async function noFalseComfort(dir: string, expected: RegExp): Promise<void> {
  const short = flat(run(dir).stdout);
  assert.match(short, expected, 'short report');
  assert.doesNotMatch(short, /all good|Nice work/, 'short report');

  const ci = flat(run(dir, '--ci', '--report').stdout);
  assert.match(ci, expected, '--ci report');
  assert.doesNotMatch(ci, /all good|Nice work|found in your code(?! \(only in the files that were read\))/, '--ci');

  const report = JSON.parse(run(dir, '--json').stdout);
  assert.ok(report.notRead?.length, '--json has notRead');
  assert.doesNotMatch(report.verdict, /Nice work/);
  for (const c of report.categories)
    for (const p of c.passed) assert.match(p, /only in the files that were read/, '--json passed lines');

  for (const file of ['.launchdoctor/report.md', 'LAUNCH_FIXES.md']) {
    const md = flat(readFileSync(join(dir, file), 'utf8').replace(/\\/g, ''));
    assert.match(md, expected, file);
    assert.doesNotMatch(md, /All clear|Nice work/, file);
  }

  resetLedgers();
  const scanned = await callTool('scan_project', {}, dir);
  assert.match(flat(scanned.content[0]!.text), expected, 'MCP scan_project');
  assert.ok((scanned.structuredContent as { notRead?: unknown[] }).notRead?.length, 'MCP data has notRead');
  const covered = await callTool('coverage', {}, dir);
  assert.match(flat(covered.content[0]!.text), expected, 'MCP coverage');
}

test('a key in Rust, Swift or Kotlin code is listed as not checked, never passed', async () => {
  const dir = app({
    'src-tauri/src/main.rs': `const KEY: &str = "${LIVE}";\n`,
    'ios/App.swift': 'let x = 1\n',
    'android/Main.kt': 'val x = 1\n',
  });
  await noFalseComfort(dir, /Not checked: 1 Rust file/);
  const report = await runDoctor(dir, opts);
  assert.deepEqual(report.notRead?.map((n) => n.language).sort(), ['Kotlin', 'Rust', 'Swift']);
});

test('Go is read for keys, and listed as only partly checked', async () => {
  const dir = app({ 'server/main.go': `package main\nvar key = "${LIVE}"\n` });
  const report = await runDoctor(dir, opts);
  assert.ok(report.categories[0]!.findings.length, 'the key in the .go file is found');
  assert.deepEqual(report.notRead, [{ reason: 'partly-read', language: 'Go', count: 1, paths: ['server/main.go'] }]);
});

test('a file over 1 MB is listed as not checked', async () => {
  const dir = app({ 'lib/big.ts': `export const k = "${LIVE}";\n// ${'x'.repeat(1_100_000)}\n` });
  await noFalseComfort(dir, /Not checked: 1 file over 1 MB \(lib\/big\.ts\)/);
});

test('a folder left out by .launchdoctorignore is listed as not checked', async () => {
  const dir = app({ 'secret/k.ts': `export const k = "${LIVE}";\n`, '.launchdoctorignore': 'secret/\n' });
  await noFalseComfort(dir, /left out by \.launchdoctorignore \(secret\/\)/);
});

/** Make readdirSync fail for one folder, the way a missing permission or a deletion does, on any OS. */
async function failing(folder: string, code: string, body: () => Promise<void>): Promise<void> {
  const real = fs.readdirSync;
  fs.readdirSync = ((path: string, ...rest: never[]) => {
    if (String(path).endsWith(`${sep}${folder}`)) throw Object.assign(new Error(code), { code });
    return (real as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof fs.readdirSync;
  syncBuiltinESMExports();
  try {
    await body();
  } finally {
    fs.readdirSync = real;
    syncBuiltinESMExports();
  }
}

test('a folder that cannot be read is listed as not checked, and counted', async () => {
  const dir = app({ 'private/k.ts': `export const k = "${LIVE}";\n` });
  await failing('private', 'EACCES', async () => {
    const report = await runDoctor(dir, opts);
    assert.deepEqual(report.notRead, [{ reason: 'unreadable', count: 1, paths: ['private/'] }]);
    assert.equal(report.coverage!.skipped.unreadable, 1);
    assert.doesNotMatch(report.verdict, /Nice work/);
    resetLedgers();
    const scanned = await callTool('scan_project', {}, dir);
    assert.match(scanned.content[0]!.text, /could not be read \(private\/\)/);
  });
});

test('a folder that disappears mid-scan makes the result partial, not "all good"', async () => {
  const dir = app({ 'gone/k.ts': 'export const k = 1;\n' });
  await failing('gone', 'ENOENT', async () => {
    const report = await runDoctor(dir, opts);
    assert.deepEqual(report.notRead, [{ reason: 'vanished', count: 1, paths: ['gone/'] }]);
  });
  // Deleted after it was read, while the checks were running.
  const later = app({ 'gone/k.ts': 'export const k = 1;\n' });
  const report = await runDoctor(later, {
    ...opts,
    onProgress: () => rmSync(join(later, 'gone'), { recursive: true, force: true }),
  });
  assert.deepEqual(report.notRead, [{ reason: 'vanished', count: 1, paths: ['gone/'] }]);
});

test('when every file is left out, it does not say there are no project files (QA 4.6)', async () => {
  const dir = makeProject({ 'a.ts': 'export {};\n', '.launchdoctorignore': '**\n' });
  for (const args of [[], ['--ci']]) {
    const out = run(dir, ...args);
    const text = flat(out.stdout + out.stderr);
    assert.match(text, /Files are here, but none of them were read/);
    assert.equal(out.status, 2);
  }
  resetLedgers();
  const scanned = await callTool('scan_project', {}, dir);
  assert.match(scanned.content[0]!.text, /Files are here, but none of them were read/);
});

test('a project where everything was read has no notRead list', async () => {
  const report = await runDoctor(app({}), opts);
  assert.equal(report.notRead, undefined);
  for (const c of report.categories) for (const p of c.passed) assert.doesNotMatch(p, /files that were read/);
});
