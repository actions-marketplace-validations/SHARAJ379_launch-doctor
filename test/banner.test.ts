import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BANNER, BANNER_WIDTH, shouldShowBanner } from '../src/banner.js';
import { createDemoProject } from '../src/demo.js';
import { runDoctor } from '../src/index.js';
import { renderReport } from '../src/report.js';
import { cliEnv } from './helpers.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const FIRST_ROW = BANNER[0]!;
const tty = { wanted: true, isTTY: true, columns: 80, env: {} };

test('the banner is two lines of ANSI Shadow letters, no wider than 60 columns', () => {
  assert.ok(BANNER_WIDTH <= 60, `banner is ${BANNER_WIDTH} columns wide`);
  const rows = BANNER.filter(Boolean);
  assert.equal(rows.length, 12, 'six rows for LAUNCH and six for DOCTOR');
  assert.equal(BANNER.indexOf(''), 6, 'a blank line separates LAUNCH from DOCTOR');
  assert.ok(
    rows.every((r) => /^[█╗╝╔║═╚ ]+$/.test(r)),
    'only ANSI Shadow block and box-drawing characters',
  );
});

test('shouldShowBanner: shown on a wide enough interactive terminal', () => {
  assert.equal(shouldShowBanner(tty), true);
  assert.equal(shouldShowBanner({ ...tty, columns: BANNER_WIDTH }), true);
});

test('shouldShowBanner: not shown without a TTY, when too narrow, in CI, or when the caller says no', () => {
  assert.equal(shouldShowBanner({ ...tty, isTTY: false }), false);
  assert.equal(shouldShowBanner({ ...tty, columns: BANNER_WIDTH - 1 }), false);
  assert.equal(shouldShowBanner({ ...tty, columns: undefined }), false);
  assert.equal(shouldShowBanner({ ...tty, env: { CI: 'true' } }), false);
  assert.equal(shouldShowBanner({ ...tty, env: { GITHUB_ACTIONS: 'true' } }), false);
  assert.equal(shouldShowBanner({ ...tty, wanted: false }), false);
});

test('renderReport prints the banner right above the version line, only when asked', async () => {
  const report = await runDoctor(createDemoProject(), { offline: true, useGit: false });
  const plain = renderReport(report);
  assert.ok(!plain.includes(FIRST_ROW));
  const withBanner = renderReport(report, { banner: true });
  const lines = withBanner.split('\n');
  const title = lines.findIndex((l) => l.includes('Launch Doctor') && l.includes(`v${report.version}`));
  assert.ok(lines[title - 1]!.includes(BANNER.at(-1)!), 'the version line is right under the banner');
  assert.ok(withBanner.includes(FIRST_ROW));
  for (const l of lines.slice(0, title)) assert.ok(l.length <= 60, `too wide: ${l}`);
});

// A piped stdout is not a TTY, so none of these may print the banner whatever the flags are.
test('the CLI never prints the banner when stdout is not a terminal, with any of the flags', () => {
  const runs: string[][] = [
    ['--demo'],
    ['--demo', '--json'],
    ['--demo', '--ci'],
    ['--demo', '--out', 'x.md'],
    ['--demo', '--sarif', 'x.sarif'],
    ['--demo', '--no-banner'],
  ];
  for (const args of runs) {
    const res = spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      cwd: createDemoProject(),
      env: cliEnv({ NO_COLOR: '1', COLUMNS: '120' }),
    });
    assert.ok(!res.stdout.includes(FIRST_ROW), `banner printed for ${args.join(' ')}`);
  }
});

test('--no-banner is accepted by the scan, listed in --help and in scan --help', () => {
  for (const args of [['--help'], ['scan', '--help']]) {
    const res = spawnSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      env: cliEnv({ NO_COLOR: '1' }),
    });
    assert.ok(res.stdout.includes('--no-banner'), `${args.join(' ')} should list --no-banner`);
  }
});
