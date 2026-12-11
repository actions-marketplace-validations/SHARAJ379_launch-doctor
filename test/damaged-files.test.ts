import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeProject } from './helpers.js';

// 0.4.12 (QA 1.1, 4.1, 4.2): a damaged package.json, baseline or grades file is said out loud, never skipped.

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    timeout: 120_000,
  });

const page = 'export default function Page() { return <main>hi</main>; }\n';
const notRead = (dir: string, extra: string[] = []) => {
  const r = run([dir, '--json', '--no-file', ...extra]);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout).notRead as { reason: string; paths: string[] }[] | undefined;
};

test('a truncated package.json is listed as damaged and the terminal says so', () => {
  const dir = makeProject({ 'package.json': '{"name": "x", "dependencies": {', 'app/page.tsx': page });
  const damaged = notRead(dir)?.find((n) => n.reason === 'damaged');
  assert.deepEqual(damaged?.paths, ['package.json']);
  const text = run([dir, '--verbose', '--no-file']).stdout;
  assert.match(text, /package\.json is not valid JSON, so some checks did not run/);
});

test('a damaged baseline file is listed as damaged, not silently ignored', () => {
  const dir = makeProject({
    'package.json': JSON.stringify({ name: 'x', dependencies: { next: '15.0.0', react: '19.0.0' } }),
    'app/page.tsx': page,
    '.launchdoctor-baseline.json': '{not json',
  });
  assert.deepEqual(notRead(dir)?.find((n) => n.reason === 'damaged')?.paths, ['.launchdoctor-baseline.json']);
  assert.match(
    run([dir, '--verbose', '--no-file']).stdout,
    /baseline file[\s\S]*is damaged and was ignored[\s\S]*--update-baseline/,
  );
  assert.equal(
    notRead(dir, ['--no-baseline'])?.find((n) => n.reason === 'damaged'),
    undefined,
  );
});

test('a damaged grades file is reported, and --record keeps a copy', () => {
  const dir = makeProject({
    'package.json': JSON.stringify({ name: 'x', dependencies: { next: '15.0.0', react: '19.0.0' } }),
    'app/page.tsx': page,
    '.launchdoctor/grades.json': '{not json',
  });
  const shown = run(['grades', dir]);
  assert.notEqual(shown.status, 0);
  assert.match(shown.stderr, /grades\.json is damaged/);
  run([dir, '--record', '--no-file']);
  assert.ok(existsSync(join(dir, '.launchdoctor/grades.json.damaged')));
  assert.equal(readFileSync(join(dir, '.launchdoctor/grades.json.damaged'), 'utf8'), '{not json');
});
