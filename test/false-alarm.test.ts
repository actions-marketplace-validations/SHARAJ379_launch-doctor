import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { falseAlarmUrl, NEW_ISSUE_URL } from '../src/false-alarm.js';
import type { Finding } from '../src/types.js';
import { version } from '../src/version.js';
import { cliEnv, makeProject } from './helpers.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args: string[], cwd?: string) =>
  spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: cliEnv(), timeout: 120_000 });

const body = (url: string) => new URL(url).searchParams.get('body')!;

const finding = (over: Partial<Finding>): Finding => ({
  id: 'stripe-live-key',
  severity: 'critical',
  title: 'PRIVATE-TITLE',
  why: 'PRIVATE-WHY',
  fixPrompt: 'PRIVATE-PROMPT',
  location: { file: 'clients/acme-corp/billing.ts', line: 7 },
  ...over,
});

test('the issue text holds only the version, rule, severity and file type', () => {
  const url = falseAlarmUrl('1.2.3', finding({}));
  assert.ok(url.startsWith(`${NEW_ISSUE_URL}?`));
  assert.match(url, /github\.com\/SHARAJ379\/Launch-Doctor\/issues\/new/);
  const text = body(url);
  assert.deepEqual(text.split('\n').slice(0, 5), [
    'Launch Doctor version: 1.2.3',
    'Check id: stripe-live-key',
    'Check title: Stripe live secret key in the code',
    'Severity: critical',
    'Flagged file type: .ts',
  ]);
  assert.match(text, /in your own words/);
  assert.match(text, /remove anything private/);
  assert.doesNotMatch(decodeURIComponent(url), /PRIVATE|acme|billing|clients/);
});

test('an unusual extension or none is not copied into the link', () => {
  const type = (file?: string) =>
    /Flagged file type: (.*)/.exec(body(falseAlarmUrl('1', finding({ location: file ? { file } : undefined }))))![1];
  assert.equal(type('config/prod.hunter2'), 'other');
  assert.equal(type('.env'), 'other');
  assert.equal(type(), 'no file');
});

test('report-false-alarm with a finding id names no code, path or secret, and writes nothing', () => {
  const key = `sk_live_${'4eC39HqLyjWZpT7a9dXq2LmN'}`;
  const dir = makeProject({
    'package.json': '{"name":"secretive-app"}',
    'src/acme-billing.ts': `export const stripeKey = "${key}";\n`,
  });
  const report = JSON.parse(run([dir, '--json', '--no-file', '--offline']).stdout);
  const found = report.categories
    .flatMap((c: { findings: (Finding & { ref: string })[] }) => c.findings)
    .find((f: Finding) => f.id === 'stripe-live-key');
  const before = readdirSync(dir).sort();
  const r = run(['report-false-alarm', found.ref, dir]);
  assert.equal(r.status, 0, r.stderr);
  const url = /https:\S+/.exec(r.stdout)![0];
  assert.match(body(url), /Check id: stripe-live-key\n/);
  assert.match(body(url), /Flagged file type: \.ts\n/);
  const everything = `${r.stdout}${r.stderr}${decodeURIComponent(url)}`;
  assert.ok(!everything.includes(key.slice(0, 12)), everything);
  assert.doesNotMatch(everything, /acme|secretive|stripeKey/);
  assert.deepEqual(readdirSync(dir).sort(), before);
});

test('report-false-alarm without an id prints a blank form', () => {
  const r = run(['report-false-alarm']);
  assert.equal(r.status, 0, r.stderr);
  const text = body(/https:\S+/.exec(r.stdout)![0]);
  assert.ok(text.startsWith(`Launch Doctor version: ${version()}\nCheck id: \n`), text);
});

test('report-false-alarm refuses a number, an unknown id and extra arguments', () => {
  const dir = makeProject({ 'package.json': '{"name":"x"}' });
  for (const args of [['1'], ['00000000', dir], ['00000000', dir, 'more'], ['--open']]) {
    const r = run(['report-false-alarm', ...args]);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}`);
    assert.doesNotMatch(r.stdout, /https:/);
  }
});

test('the command is in --help', () => {
  assert.match(run(['--help']).stdout, /report-false-alarm \[finding id\]/);
});
