import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { BASELINE_FILE, loadBaselineEntries, writeBaseline } from '../src/baseline.js';
import { compareScans, sessionStart } from '../src/core.js';
import { entryFor, recordGrade } from '../src/grades.js';
import { runDoctor } from '../src/index.js';
import { ledgerFor, resetLedgers } from '../src/ledger.js';
import { callTool } from '../src/mcp.js';
import { makeProject } from './helpers.js';
import { syntheticReport } from './synthetic.js';

const opts = { offline: true, useGit: false } as const;
const KEY = `${'sk_'}${'live_'}Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd`;
const FIXED_PAY = 'export const k = process.env.STRIPE_SECRET_KEY;\n';
const text = (r: { content: { text: string }[] }) => r.content[0]!.text;
// biome-ignore lint/suspicious/noExplicitAny: the shape of each result is asserted by the test
const data = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent as Record<string, any>;
const project = () =>
  makeProject({
    'package.json': '{"name":"cmp-app","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
    'src/pay.ts': `export const k = "${KEY}";\n`,
    'index.html': '<title>Vite + React</title>',
  });
const compare = (dir: string, since: 'session' | 'recorded', extra: Record<string, unknown> = {}) =>
  callTool('compare', { since, ...extra }, dir);

test('compare session: the first call is the starting point, then new, fixed and unchanged findings', async () => {
  resetLedgers();
  const dir = project();
  const start = await compare(dir, 'session');
  assert.notEqual(start.isError, true, text(start));
  assert.equal(data(start).status, 'nothing_to_compare');
  assert.match(text(start), /No earlier scan in this session: this scan is now the starting point\./);
  assert.equal(data(start).base, undefined);

  const same = data(await compare(dir, 'session'));
  assert.equal(same.status, 'compared');
  assert.equal(same.base.kind, 'first_scan');
  assert.equal(same.newTotal, 0);
  assert.equal(same.fixedTotal, 0);
  assert.ok(same.unchanged >= 3);
  assert.deepEqual(same.change, { score: 0, critical: 0, warning: 0 });

  writeFileSync(join(dir, 'src/pay.ts'), `\n\n${`export const k = "${KEY}";\n`}`);
  assert.equal(data(await compare(dir, 'session')).fixedTotal, 0, 'a line that moved is unchanged, not fixed and new');

  writeFileSync(join(dir, 'src/pay.ts'), FIXED_PAY);
  writeFileSync(join(dir, 'src/x.ts'), "export const api = 'http://localhost:3000/api/data';\n");
  const r = await compare(dir, 'session');
  const d = data(r);
  assert.deepEqual(
    d.fixed.map((f: { rule: string }) => f.rule),
    ['stripe-live-key'],
  );
  assert.match(d.fixed[0].id, /^[0-9a-f]{8}$/);
  assert.ok(d.new.some((f: { rule: string }) => f.rule === 'hardcoded-localhost'));
  assert.equal(d.change.critical, -1);
  assert.equal(d.unchanged + d.newTotal, d.unchanged + d.new.length);
  assert.match(
    text(r),
    /^compare \(session\): since the first scan of this session: F \(\d+\/100\), 1 critical, \d+ warnings; now [A-D] /,
  );
  assert.match(text(r), /\nNew: \d+\. Fixed: 1\. Unchanged: \d+\./);
  assert.match(text(r), /\nFixed:\n- [0-9a-f]{8} \[critical\] .*\(src\/pay\.ts:1\)/);
  assert.ok(!text(r).includes(KEY));
});

test('compare session: a finding that is gone because its check no longer runs is not counted as fixed', async () => {
  resetLedgers();
  const dir = project();
  await compare(dir, 'session');
  writeFileSync(join(dir, 'package.json'), '{"name":"cmp-app","dependencies":{"react":"^19","vite":"^7"}}');
  writeFileSync(join(dir, 'src/pay.ts'), 'export const k = 1;\n');
  const r = await compare(dir, 'session');
  const d = data(r);
  const fixedRules = d.fixed.map((f: { rule: string }) => f.rule);
  assert.ok(fixedRules.includes('stripe-live-key'), 'the key is really fixed');
  assert.ok(
    !d.fixed.some((f: { rule: string }) => f.rule === 'stripe-no-webhook'),
    'the webhook finding is not "fixed"',
  );
  assert.ok(
    d.notChecked.some((n: { reason: string; count: number }) => /no longer applies/.test(n.reason) && n.count >= 1),
  );
  assert.match(
    text(r),
    /Not checked, so not counted as fixed: 1 finding \(the .* check no longer applies to this project\)\./,
  );
});

test('compare session: the first scan is kept for good, even when calls arrive together', async () => {
  resetLedgers();
  const dir = project();
  const results = await Promise.all([compare(dir, 'session'), compare(dir, 'session'), compare(dir, 'session')]);
  for (const r of results) assert.equal(data(r).status, 'nothing_to_compare');
  const first = ledgerFor(dir).first!;
  assert.equal(first.generation, 1);
  writeFileSync(join(dir, 'src/pay.ts'), FIXED_PAY);
  await compare(dir, 'session');
  assert.equal(ledgerFor(dir).first, first, 'never replaced');
  assert.equal(data(await compare(dir, 'session')).fixedTotal, 1, 'still against the first scan');
});

test('compare recorded: nothing recorded is said plainly, and nothing is written', async () => {
  const dir = project();
  const r = await compare(dir, 'recorded');
  assert.notEqual(r.isError, true, text(r));
  assert.equal(data(r).status, 'nothing_recorded');
  assert.match(
    text(r),
    /Nothing is recorded for this project: there is no \.launchdoctor\/grades\.json and no \.launchdoctor-baseline\.json\./,
  );
  assert.match(text(r), /\nNow: grade F /);
  assert.ok(!existsSync(join(dir, '.launchdoctor')) && !existsSync(join(dir, BASELINE_FILE)));
});

test('compare recorded: with only recorded grades the change in grade and counts is given, and the findings are not guessed', async () => {
  const dir = project();
  const before = await runDoctor(dir, opts);
  recordGrade(dir, { ...entryFor(before, 'abc1234'), version: '0.1.0' });
  writeFileSync(join(dir, 'src/pay.ts'), FIXED_PAY);
  const r = await compare(dir, 'recorded');
  const d = data(r);
  assert.equal(d.status, 'compared');
  assert.equal(d.base.kind, 'recorded');
  assert.equal(d.base.grade, 'F');
  assert.equal(d.base.commit, 'abc1234');
  assert.equal(d.change.critical, -1);
  assert.deepEqual(d.sources, ['.launchdoctor/grades.json']);
  for (const key of ['new', 'fixed', 'unchanged', 'newTotal', 'fixedTotal']) assert.equal(d[key], undefined, key);
  const notes = d.notes.join(' ');
  assert.match(notes, /hold only the grade, the score and the counts, not the findings/);
  assert.match(notes, /recorded grade is from Launch Doctor 0\.1\.0/);
  assert.match(notes, /email DNS lookups/);
  assert.match(text(r), /since the grade recorded on \d{4}-\d\d-\d\d \(commit abc1234\): F \(\d+\/100\), 1 critical/);
});

test('compare recorded: with a baseline the findings are new, fixed or unchanged against it', async () => {
  const dir = project();
  const before = await runDoctor(dir, opts);
  const accepted = writeBaseline(dir, before);
  assert.ok(accepted >= 3);
  const same = data(await compare(dir, 'recorded'));
  assert.equal(same.status, 'compared');
  assert.equal(same.base, undefined, 'no recorded grade, only a baseline');
  assert.deepEqual(same.sources, ['.launchdoctor-baseline.json']);
  assert.equal(same.baseline.entries, accepted);
  assert.deepEqual([same.newTotal, same.fixedTotal, same.unchanged], [0, 0, accepted]);

  writeFileSync(join(dir, 'src/pay.ts'), FIXED_PAY);
  writeFileSync(join(dir, 'src/x.ts'), "export const api = 'http://localhost:3000/api/data';\n");
  recordGrade(dir, entryFor(before));
  const r = await compare(dir, 'recorded');
  const d = data(r);
  assert.deepEqual(d.sources, ['.launchdoctor/grades.json', '.launchdoctor-baseline.json']);
  assert.deepEqual(d.fixed, [{ rule: 'stripe-live-key', file: 'src/pay.ts' }]);
  assert.ok(d.new.some((f: { rule: string }) => f.rule === 'hardcoded-localhost'));
  assert.equal(d.base.grade, 'F');
  assert.match(text(r), /\nFixed:\n- stripe-live-key \(src\/pay\.ts\)/);
});

test('compare: limit caps the lists and names the rest; a hostile baseline file is read safely', async () => {
  const none = syntheticReport({});
  const many = syntheticReport({ legal: { warning: 5 } });
  const r = compareScans(none, many, 2);
  assert.equal(r.new?.length, 2);
  assert.equal(r.newTotal, 5);
  assert.equal(sessionStart(many).status, 'nothing_to_compare');

  const dir = makeProject({
    'package.json': '{"name":"x"}',
    [BASELINE_FILE]: JSON.stringify({
      findings: [
        {
          fingerprint: 'a|b|c',
          id: `stripe-live-key${String.fromCharCode(27)}[31m`,
          file: `a${String.fromCharCode(0x202e)}.ts`,
        },
        'junk',
        null,
        { fingerprint: 5, id: 'x' },
        { fingerprint: 'd'.repeat(700), id: 'x' },
        { fingerprint: 'e|f|g', id: 'no-terms' },
      ],
    }),
  });
  assert.deepEqual(loadBaselineEntries(dir), [
    { fingerprint: 'a|b|c', id: 'stripe-live-key[31m', file: 'a.ts' },
    { fingerprint: 'e|f|g', id: 'no-terms' },
  ]);
  assert.equal(loadBaselineEntries(makeProject({})), null);
  const bad = makeProject({ [BASELINE_FILE]: '{ not json' });
  assert.equal(loadBaselineEntries(bad), null);
  mkdirSync(join(dir, 'sub'));
});

test('compare: bad arguments, a path outside the project and an empty folder are plain tool errors', async () => {
  const dir = project();
  for (const [args, pattern] of [
    [{}, /^Missing required argument "since"\./],
    [{ since: 'yesterday' }, /"since" must be one of: session, recorded\./],
    [{ since: 'session', limit: 0 }, /"limit" must be a whole number from 1 to 50\./],
    [{ since: 'session', limit: 51 }, /"limit" must be a whole number from 1 to 50\./],
    [{ since: 'session', path: '..' }, /outside the project folder/],
  ] as const) {
    const r = await callTool('compare', args, dir);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(text(r), pattern);
  }
  const empty = await callTool('compare', { since: 'session' }, makeProject({}));
  assert.equal(empty.isError, true);
  assert.match(text(empty), /^No project files found in /);
});

test('compare with 5,000 findings: the second call compares them all, small and quick', async () => {
  resetLedgers();
  const dir = makeProject({ 'package.json': '{"name":"x"}' });
  const per = { critical: 280, warning: 280 };
  const big = syntheticReport(
    Object.fromEntries(
      ['secrets', 'database', 'access', 'payments', 'costs', 'email', 'monitoring', 'legal', 'first-impressions'].map(
        (c) => [c, per],
      ),
    ),
  );
  const ctx = { scan: async () => big };
  await callTool('compare', { since: 'session' }, dir, ctx);
  const started = Date.now();
  const r = await callTool('compare', { since: 'session', limit: 50 }, dir, ctx);
  assert.equal(data(r).unchanged, 5040);
  assert.equal(data(r).newTotal, 0);
  assert.ok(JSON.stringify(r).length < 5000);
  assert.ok(Date.now() - started < 5000);
});
