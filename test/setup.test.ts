import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cliEnv } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const SETUP = new URL('./setup.js', import.meta.url).href;

/**
 * Run one test file in a nested `node --test` with setup.js loaded the way npm test loads it, on a pretend runner:
 * GITHUB_STEP_SUMMARY and GITHUB_OUTPUT point at real files, which nothing may write to. The file is written outside
 * dist/test, so the glob that runs the suite does not pick it up.
 */
function runFile(name: string, source: (dir: string) => string) {
  const dir = mkdtempSync(join(tmpdir(), 'ld-setup-'));
  const file = join(dir, name);
  writeFileSync(file, source(dir));
  const real = { GITHUB_STEP_SUMMARY: join(dir, 'real-summary.md'), GITHUB_OUTPUT: join(dir, 'real-output.txt') };
  for (const path of Object.values(real)) writeFileSync(path, '');
  const env = cliEnv({ ...real, NO_COLOR: '1', FORCE_COLOR: '0' });
  delete env.NODE_TEST_CONTEXT; // the runner sets it for this file; a nested run has to report on its own
  // The spec reporter is named because the default one depends on the Node version and on whether stdout is a terminal.
  const res = spawnSync(process.execPath, ['--import', SETUP, '--test', '--test-reporter=spec', file], {
    encoding: 'utf8',
    env,
    timeout: 120_000,
  });
  return { dir, real, status: res.status, output: `${res.stdout}${res.stderr}` };
}

/** A test file that runs the demo through the CLI, with `env` as the environment of the CLI. */
const demoTest = (dir: string, env: string) => `
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('runs the demo', () => {
  const r = spawnSync(process.execPath, [${JSON.stringify(CLI)}, '--demo', '--no-file'], {
    cwd: ${JSON.stringify(dir)},
    env: ${env},
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(r.stderr);
});
`;

test('npm test loads setup.js into every test file', () => {
  const loaded = (globalThis as Record<symbol, unknown>)[Symbol.for('launch-doctor.test-setup')];
  assert.ok(
    loaded,
    'setup.js was not loaded into this test file. Run the tests with npm test, or add --import ./dist/test/setup.js ' +
      'to the node --test command: without it nothing stops a test from writing to the job summary of the run.',
  );
});

test('a test file that writes to the job summary it inherited fails, and the real file is not written', () => {
  // The shape of the bug: the environment is passed on as it came, and the demo is scanned.
  const { real, status, output } = runFile('leak.test.mjs', (dir) =>
    demoTest(dir, "{ ...process.env, NO_COLOR: '1' }"),
  );
  assert.notEqual(status, 0, output);
  assert.match(output, /leak\.test\.mjs wrote to GITHUB_STEP_SUMMARY and GITHUB_OUTPUT/);
  assert.match(output, /first line: "## Launch Doctor: grade F"/);
  assert.equal(statSync(real.GITHUB_STEP_SUMMARY).size, 0, 'the real job summary was written');
  assert.equal(statSync(real.GITHUB_OUTPUT).size, 0, 'the real step outputs were written');
});

test('a test file that gives the CLI its own summary and output files passes', () => {
  const { dir, real, status, output } = runFile('own.test.mjs', (dir) =>
    demoTest(
      dir,
      `{ ...process.env, GITHUB_STEP_SUMMARY: ${JSON.stringify(join(dir, 'own-summary.md'))}, ` +
        `GITHUB_OUTPUT: ${JSON.stringify(join(dir, 'own-output.txt'))} }`,
    ),
  );
  assert.equal(status, 0, output);
  assert.match(readFileSync(join(dir, 'own-summary.md'), 'utf8'), /^## Launch Doctor: grade F$/m);
  assert.match(readFileSync(join(dir, 'own-output.txt'), 'utf8'), /^grade=F$/m);
  assert.equal(statSync(real.GITHUB_STEP_SUMMARY).size, 0, 'the real job summary was written');
  assert.equal(statSync(real.GITHUB_OUTPUT).size, 0, 'the real step outputs were written');
});

test('a test file, and the CLI it spawns, get no colour settings from the environment', () => {
  const env = cliEnv();
  for (const name of ['FORCE_COLOR', 'NO_COLOR']) {
    assert.equal(process.env[name], undefined, `${name} reached the test process`);
    assert.equal(env[name], undefined, `${name} reached a spawned CLI`);
  }
});
