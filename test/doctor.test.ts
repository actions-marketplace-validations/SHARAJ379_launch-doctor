import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeProject } from './helpers.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    timeout: 120_000,
  });
const files = {
  'package.json': JSON.stringify({ name: 'x', dependencies: { next: '15.0.0', react: '19.0.0' } }),
  'app/page.tsx': 'export default function Page() { return <main>hi</main>; }\n',
};

/** Every file under dir with its content, to prove nothing changed. */
function snapshot(dir: string, rel = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(join(dir, rel))) {
    const p = join(rel, name);
    if (statSync(join(dir, p)).isDirectory()) Object.assign(out, snapshot(dir, p));
    else out[p] = readFileSync(join(dir, p), 'utf8');
  }
  return out;
}

test('doctor on a normal project reports ok and writes nothing', () => {
  const dir = makeProject(files);
  const before = snapshot(dir);
  const r = run(['doctor', dir]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /ok +Node\.js/);
  assert.match(r.stdout, /ok +\d+ files read/);
  assert.match(r.stdout, /Nothing to fix\. Nothing was changed\./);
  assert.deepEqual(snapshot(dir), before);
});

test('doctor names a damaged baseline and exits 1, still writing nothing', () => {
  const dir = makeProject({ ...files, '.launchdoctor-baseline.json': '{not json' });
  const before = snapshot(dir);
  const r = run(['doctor', dir]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /PROBLEM +\.launchdoctor-baseline\.json is damaged/);
  assert.deepEqual(snapshot(dir), before);
});

test('doctor rejects options and a missing folder', () => {
  assert.equal(run(['doctor', '--fix']).status, 2);
  const r = run(['doctor', join(makeProject(files), 'nope')]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Folder not found/);
});
