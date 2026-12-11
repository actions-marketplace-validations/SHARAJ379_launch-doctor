/**
 * Loaded into every test file by `npm test` (node --test --import ./dist/test/setup.js), before the file itself.
 *
 * GitHub Actions gives each step the file behind the job summary page (GITHUB_STEP_SUMMARY) and the file the step
 * outputs go to (GITHUB_OUTPUT). The CLI appends to them when they are set, so a test that runs it with the
 * environment it inherited writes the demo's report into the real job summary of the run. That happened: the release
 * run showed the demo app's "grade F" table six times.
 *
 * So every test file gets stand-in files instead of the real ones, on a runner and on a laptop alike, and the file
 * fails when anything writes to them. A test that wants the CLI to write a summary or outputs builds the child's
 * environment with cliEnv() from helpers.ts and passes its own temp files.
 *
 * test/setup.test.ts checks that this file is loaded and that it fails a file that writes.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after } from 'node:test';

// The test runner sets FORCE_COLOR for each test file when it runs in a terminal. That would put colour codes in the
// reports a test renders and in the output of the CLI it spawns, which inherits this environment. A test that wants
// colour, or none, sets the variable itself.
delete process.env.FORCE_COLOR;
delete process.env.NO_COLOR;

const VARIABLES = ['GITHUB_STEP_SUMMARY', 'GITHUB_OUTPUT'] as const;

const dir = mkdtempSync(join(tmpdir(), 'launch-doctor-runner-files-'));
const standIns = new Map<string, string>();
for (const name of VARIABLES) {
  const file = join(dir, name.toLowerCase());
  writeFileSync(file, '');
  process.env[name] = file;
  standIns.set(name, file);
}

// test/setup.test.ts looks for this, to know the file reached the test process. It is not an environment variable:
// the CLI that tests spawn should not see it.
(globalThis as Record<symbol, unknown>)[Symbol.for('launch-doctor.test-setup')] = true;

after(() => {
  const written: string[] = [];
  let firstLine = '';
  for (const [name, file] of standIns) {
    if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) === 0) continue;
    written.push(name);
    firstLine ||= readFileSync(file, 'utf8').split('\n', 1)[0]!.slice(0, 100);
  }
  rmSync(dir, { recursive: true, force: true });
  if (written.length === 0) return;
  const testFile = process.argv[1] ? relative(process.cwd(), process.argv[1]) : 'a test file';
  assert.fail(
    `${testFile} wrote to ${written.join(' and ')} (first line: "${firstLine}"). It ran a program with the ` +
      `environment it inherited. On GitHub Actions that is the real job summary of the run. Build the environment ` +
      `with cliEnv() from test/helpers.ts, and give a test of the summary or the outputs its own temp files.`,
  );
});
