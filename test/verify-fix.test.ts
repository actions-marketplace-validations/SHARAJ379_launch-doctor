import assert from 'node:assert/strict';
import { appendFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { Ledger, resetLedgers } from '../src/ledger.js';
import { callTool } from '../src/mcp.js';
import type { Report } from '../src/types.js';
import { verifyFinding } from '../src/verify.js';
import { makeProject } from './helpers.js';
import { reportFromFindings, syntheticReport } from './synthetic.js';

const opts = { offline: true, useGit: false } as const;
const KEY = `${'sk_'}${'live_'}Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd`;
const OTHER_KEY = `${'sk_'}${'live_'}Zy9xWv8UtSr7QpOn6MlKj5IhGf`;
const text = (r: { content: { text: string }[] }) => r.content[0]!.text;
// biome-ignore lint/suspicious/noExplicitAny: the shape of each result is asserted by the test
const data = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent as Record<string, any>;

const project = (extra: Record<string, string> = {}) =>
  makeProject({
    'package.json': '{"name":"verify-app","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
    'src/pay.ts': `export const k = "${KEY}";\n`,
    'index.html': '<title>Vite + React</title>',
    ...extra,
  });

/** Scan the project (so its ids are issued) and return the id of the finding of a rule. */
async function refOf(dir: string, rule: string): Promise<string> {
  const scanned = await callTool('scan_project', {}, dir);
  const found = (scanned.structuredContent as { findings: { id: string; rule: string }[] }).findings.find(
    (f) => f.rule === rule,
  );
  assert.ok(found, `the scan has a ${rule} finding`);
  return found.id;
}
const verify = (dir: string, ref: string) => callTool('verify_fix', { ref }, dir);
const FIXED_PAY = 'export const k = process.env.STRIPE_SECRET_KEY;\n';

test('verify_fix: fixed when the finding is gone, the check ran and the file was read', async () => {
  resetLedgers();
  const dir = project();
  const ref = await refOf(dir, 'stripe-live-key');
  writeFileSync(join(dir, 'src/pay.ts'), FIXED_PAY);
  const r = await verify(dir, ref);
  assert.notEqual(r.isError, true, text(r));
  const d = data(r);
  assert.equal(d.status, 'fixed');
  assert.deepEqual(d.ran, { category: 'secrets', status: 'ran' });
  assert.equal(d.was.file, 'src/pay.ts');
  assert.equal(d.newFindings.length, 0);
  assert.equal(d.grade.before, 'F');
  assert.notEqual(d.grade.after, 'F');
  assert.match(text(r), new RegExp(`^verify_fix ${ref}: FIXED\\. `));
  assert.match(text(r), /Grade F -> [A-D]\./);
  assert.ok(!text(r).includes(KEY) && !JSON.stringify(d).includes(KEY));
  // The next step: the first task of a plan made from the scan it has just run, and the call works.
  assert.match(d.next.say, /^That finding is fixed\. Do task p[0-9a-f]{7} /);
  assert.equal(d.next.tool, 'fix_prompt');
  assert.equal(Object.keys(d).at(-1), 'next');
  assert.equal(text(r).split('\n').at(-1), `Next: ${d.next.say}`);
  const step = await callTool(d.next.tool, d.next.arguments, dir);
  assert.notEqual(step.isError, true, text(step));
  assert.equal(data(step).id, d.next.arguments.id);
});

test('verify_fix: still_present when nothing changed, and moved when the same line is somewhere else', async () => {
  resetLedgers();
  const dir = project();
  const ref = await refOf(dir, 'stripe-live-key');
  const same = data(await verify(dir, ref));
  assert.equal(same.status, 'still_present');
  assert.equal(same.now.ref, ref);
  assert.equal(same.now.line, 1);
  assert.deepEqual([same.next.tool, same.next.arguments], ['fix_prompt', { id: ref }]);
  assert.match(same.next.say, /^The finding is still there\. Call fix_prompt with id "[0-9a-f]{8}", change the code/);

  writeFileSync(join(dir, 'src/pay.ts'), `\n\n\nexport const k = "${KEY}";\n`);
  const lines = await verify(dir, ref);
  assert.equal(data(lines).status, 'moved');
  assert.equal(data(lines).now.line, 4);
  assert.match(text(lines), /MOVED, NOT FIXED/);
  assert.match(data(lines).reason, /now at line 4/);
  assert.match(data(lines).next.say, /^The problem only moved, so it is not fixed\. Call fix_prompt with id /);

  writeFileSync(join(dir, 'src/pay.ts'), FIXED_PAY);
  writeFileSync(join(dir, 'src/other.ts'), `export const k = "${KEY}";\n`);
  const file = data(await verify(dir, ref));
  assert.equal(file.status, 'moved', 'the same line in another file is not a fix');
  assert.equal(file.now.file, 'src/other.ts');
  assert.match(file.reason, /src\/other\.ts:1/);
  // Moved to another file, the finding has a new id that only the scan of verify_fix has seen. The step names it, and
  // both calls it leads to accept it: the fix prompt (found by a fresh scan) and the check (the ledger issued it).
  assert.notEqual(file.now.ref, ref, 'a finding in another file has another id');
  assert.deepEqual([file.next.tool, file.next.arguments], ['fix_prompt', { id: file.now.ref }]);
  const prompt = await callTool(file.next.tool, file.next.arguments, dir);
  assert.notEqual(prompt.isError, true, text(prompt));
  assert.equal(data(prompt).id, file.now.ref);
  const again = await verify(dir, file.now.ref);
  assert.notEqual(again.isError, true, text(again));
  assert.equal(data(again).status, 'still_present');
});

test('verify_fix: fixed_but_new_findings lists what appeared in the same file, and only counts what appeared elsewhere', async () => {
  resetLedgers();
  const dir = project();
  const ref = await refOf(dir, 'stripe-live-key');
  writeFileSync(join(dir, 'src/pay.ts'), `${FIXED_PAY}export const spare = "${OTHER_KEY}";\n`);
  writeFileSync(join(dir, 'src/x.ts'), "export const api = 'http://localhost:3000/api/data';\n");
  const d = data(await verify(dir, ref));
  assert.equal(d.status, 'fixed_but_new_findings');
  assert.equal(d.newFindings.length, 1);
  assert.equal(d.newFindings[0].severity, 'critical');
  assert.equal(d.newFindings[0].file, 'src/pay.ts');
  assert.ok(d.otherNewFindings >= 1, 'the localhost address in another file is counted, not blamed');
  assert.ok(!JSON.stringify(d).includes(OTHER_KEY));
  // The next step is the finding the fix caused. Its id is only in the scan of verify_fix; both calls accept it.
  assert.equal(d.next.tool, 'fix_prompt');
  assert.deepEqual(d.next.arguments, { id: d.newFindings[0].id });
  assert.match(
    d.next.say,
    /^The finding is gone, but the change caused 1 new finding\. Call fix_prompt with id "[0-9a-f]{8}" and fix it/,
  );
  const prompt = await callTool(d.next.tool, d.next.arguments, dir);
  assert.notEqual(prompt.isError, true, text(prompt));
  assert.equal(data(prompt).id, d.newFindings[0].id);
  const checked = await verify(dir, d.newFindings[0].id);
  assert.notEqual(checked.isError, true, text(checked));
  assert.equal(data(checked).status, 'still_present');

  writeFileSync(join(dir, 'src/pay.ts'), FIXED_PAY);
  writeFileSync(join(dir, 'src/x.ts'), 'export const api = 1;\n');
  assert.equal(data(await verify(dir, ref)).status, 'fixed');
});

test('verify_fix: a finding that is gone because its file was deleted is fixed, and the answer says so', async () => {
  resetLedgers();
  const dir = project();
  const ref = await refOf(dir, 'stripe-live-key');
  rmSync(join(dir, 'src/pay.ts'));
  const d = data(await verify(dir, ref));
  assert.equal(d.status, 'fixed');
  assert.match(d.reason, /file no longer exists/);
});

test('verify_fix: could_not_check, never fixed, when the rule did not look', async () => {
  const cases: { name: string; change: (dir: string) => void; reason: RegExp }[] = [
    {
      name: 'the file grew over 1 MB',
      change: (dir) => appendFileSync(join(dir, 'src/pay.ts'), `// ${'x'.repeat(1_100_000)}\n`),
      reason: /did not read it \(it is over 1 MB\)/,
    },
    {
      name: 'the file is left out by .launchdoctorignore',
      change: (dir) => writeFileSync(join(dir, '.launchdoctorignore'), 'src/pay.ts\n'),
      reason: /left out by \.launchdoctorignore/,
    },
    {
      name: 'the rule is silenced by id',
      change: (dir) => writeFileSync(join(dir, '.launchdoctorignore'), 'stripe-live-key\n'),
      reason: /silenced by \.launchdoctorignore or a launch-doctor-ignore comment: it is hidden, not fixed/,
    },
    {
      name: 'the line has an ignore comment',
      change: (dir) =>
        writeFileSync(join(dir, 'src/pay.ts'), `// launch-doctor-ignore stripe-live-key\nexport const k = "${KEY}";\n`),
      reason: /silenced/,
    },
  ];
  for (const c of cases) {
    resetLedgers();
    const dir = project();
    const ref = await refOf(dir, 'stripe-live-key');
    c.change(dir);
    const r = await verify(dir, ref);
    assert.equal(data(r).status, 'could_not_check', c.name);
    assert.match(data(r).reason, c.reason, c.name);
    assert.match(text(r), /COULD NOT CHECK \(not proof of a fix\)/, c.name);
    // No tool to call: it is not proof of a fix, so the step is to tell the user and ask.
    assert.equal(data(r).next.tool, undefined, c.name);
    assert.match(data(r).next.say, /^Do not count this finding as fixed: the check could not look at it \(/, c.name);
    assert.match(data(r).next.say, /Tell the user why, and ask what to do\.$/, c.name);
  }
});

test('verify_fix: could_not_check when the whole check no longer applies', async () => {
  resetLedgers();
  const dir = project();
  const ref = await refOf(dir, 'stripe-no-webhook');
  writeFileSync(join(dir, 'package.json'), '{"name":"verify-app","dependencies":{"react":"^19","vite":"^7"}}');
  writeFileSync(join(dir, 'src/pay.ts'), 'export const k = 1;\n');
  const d = data(await verify(dir, ref));
  assert.equal(d.status, 'could_not_check');
  assert.equal(d.ran.status, 'not_applicable');
  assert.match(d.reason, /check no longer applies to this project \(.*payment.*\), so its rule did not run/i);
});

test('verify_fix: one finding that covers several tables is still present, with the progress named, until all are fixed', async () => {
  resetLedgers();
  const sql = 'create table a (id int);\ncreate table b (id int);\n';
  const dir = makeProject({
    'package.json': JSON.stringify({ dependencies: { '@supabase/supabase-js': '2' } }),
    'supabase/migrations/001.sql': sql,
  });
  const ref = await refOf(dir, 'supabase-rls-missing');
  writeFileSync(join(dir, 'supabase/migrations/001.sql'), `${sql}alter table a enable row level security;\n`);
  const half = data(await verify(dir, ref));
  assert.equal(half.status, 'still_present');
  assert.notEqual(half.now.ref, ref, 'the finding has a new id now');
  assert.match(half.reason, /^1 of its 2 places are fixed; still open: b$/);
  writeFileSync(
    join(dir, 'supabase/migrations/001.sql'),
    `${sql}alter table a enable row level security;\nalter table b enable row level security;\n`,
  );
  assert.equal(data(await verify(dir, ref)).status, 'fixed');
});

test('verify_fix: bad ids are plain tool errors, and an id the server never issued is never "fixed"', async () => {
  resetLedgers();
  const dir = project();
  const ref = await refOf(dir, 'stripe-live-key');
  const cases: [unknown, RegExp][] = [
    [{}, /^Missing required argument "ref"\./],
    [{ ref: 5 }, /"ref" must be a string/],
    [{ ref: '3' }, /needs the finding id, not its number \(3\)/],
    [{ ref: 'not-an-id' }, /"ref" must be a finding id: 8 hexadecimal characters \(0-9 and a-f\)/],
    [{ ref: 'zzzzzzzz' }, /"ref" must be a finding id: 8 hexadecimal characters/],
    [{ ref: 'deadbeef' }, /^Unknown id deadbeef: it is not from a scan this server made/],
    [{ ref, path: '..' }, /outside the project folder/],
  ];
  for (const [args, pattern] of cases) {
    const r = await callTool('verify_fix', args, dir);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(text(r), pattern, JSON.stringify(args));
  }
  assert.equal(data(await verify(dir, ref.toUpperCase())).status, 'still_present', 'upper case is accepted');
  const empty = await callTool('verify_fix', { ref }, makeProject({}));
  assert.equal(empty.isError, true);
});

test('verify_fix: two checks at once each get their own answer', async () => {
  resetLedgers();
  const dir = project();
  const key = await refOf(dir, 'stripe-live-key');
  const hook = await refOf(dir, 'stripe-no-webhook');
  writeFileSync(join(dir, 'src/pay.ts'), FIXED_PAY);
  const [a, b] = await Promise.all([verify(dir, key), verify(dir, hook)]);
  assert.equal(data(a).status, 'fixed');
  assert.equal(data(b).status, 'still_present');
});

test('verify_fix with 5,000 findings: one answer, small and quick', async () => {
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
  await callTool('scan_project', {}, dir, ctx);
  const started = Date.now();
  const r = await callTool('verify_fix', { ref: big.categories[0]!.findings[0]!.ref! }, dir, ctx);
  assert.equal(data(r).status, 'still_present');
  assert.ok(JSON.stringify(r).length < 5000);
  assert.ok(Date.now() - started < 5000);
});

test('the scan reports which files it read and which findings were silenced only when asked', async () => {
  const dir = makeProject({
    'package.json': '{"name":"p"}',
    'src/a.ts': 'export const a = 1;\n',
    'src/big.js': 'x'.repeat(1_100_000),
    'logo.png': 'not a picture',
    'node_modules/x/index.js': 'module.exports = 1;\n',
    'legacy/old.ts': 'export const old = 1;\n',
    '.launchdoctorignore': 'legacy/\n',
  });
  const plain = await runDoctor(dir, opts);
  assert.ok(!('probed' in plain) && !('silenced' in plain), 'a normal scan has neither field');
  const asked = await runDoctor(dir, {
    ...opts,
    reportSilenced: true,
    probe: [
      'src/a.ts',
      'src/none.ts',
      'src/big.js',
      'logo.png',
      'node_modules/x/index.js',
      'legacy/old.ts',
      '../x',
      '/etc/passwd',
    ],
  });
  const by = Object.fromEntries(asked.probed!.map((p) => [p.path, p]));
  assert.deepEqual(by['src/a.ts'], { path: 'src/a.ts', status: 'read' });
  assert.deepEqual(by['src/none.ts'], { path: 'src/none.ts', status: 'missing' });
  assert.match(by['src/big.js']!.reason!, /over 1 MB/);
  assert.match(by['logo.png']!.reason!, /type is not read/);
  assert.match(by['node_modules/x/index.js']!.reason!, /folder that is left out \(node_modules\)/);
  assert.match(by['legacy/old.ts']!.reason!, /left out by \.launchdoctorignore/);
  assert.match(by['../x']!.reason!, /not inside the project/);
  assert.match(by['/etc/passwd']!.reason!, /not inside the project/);
  assert.deepEqual(asked.silenced, []);
});

// ---------- the decision itself, on made-up reports ----------

const place = { file: 'a.ts', line: 3 };
function issuedFrom(report: Report, index = 0) {
  const ledger = new Ledger();
  ledger.record(report, true);
  const f = report.categories.flatMap((c) => c.findings)[index]!;
  return ledger.issued.get(f.ref!)!;
}
const clean = (report: Report, drop: number[] = []): Report => {
  const after = structuredClone(report);
  for (const c of after.categories) c.findings = c.findings.filter((_, i) => !drop.includes(i));
  after.probed = [{ path: 'a.ts', status: 'read' }];
  after.silenced = [];
  return after;
};

test('verifyFinding: a twin with the same code in the same file is not "moved"; it is its own finding', () => {
  const base = reportFromFindings([
    { category: 'secrets', id: 'stripe-live-key', severity: 'critical', ...place },
    { category: 'secrets', id: 'stripe-live-key', severity: 'critical', ...place },
  ]);
  const findings = base.categories.find((c) => c.id === 'secrets')!.findings;
  findings[1]!.fingerprint = findings[0]!.fingerprint;
  const after = clean(base, [0]);
  const result = verifyFinding({ issued: issuedFrom(base, 0), base, after });
  assert.equal(result.status, 'fixed');
});

test('verifyFinding: no proof that the file was read, or that the finding was not silenced, is no "fixed"', () => {
  const base = reportFromFindings([{ category: 'secrets', id: 'stripe-live-key', severity: 'critical', ...place }]);
  const issued = issuedFrom(base);
  const withProbe = (probed: Report['probed'], silenced?: string[]) => ({ ...clean(base, [0]), probed, silenced });
  const status = (after: Report) => verifyFinding({ issued, base, after });
  assert.equal(status(withProbe(undefined, [])).status, 'could_not_check');
  assert.match(status(withProbe(undefined, [])).reason!, /did not report whether it read/);
  assert.match(
    status(withProbe([{ path: 'a.ts', status: 'not-read', reason: 'it is over 1 MB' }], [])).reason!,
    /over 1 MB/,
  );
  assert.match(
    status(withProbe([{ path: 'a.ts', status: 'read' }], undefined)).reason!,
    /did not report which findings are silenced/,
  );
  assert.match(status(withProbe([{ path: 'a.ts', status: 'read' }], [issued.ref])).reason!, /hidden, not fixed/);
  assert.equal(status(withProbe([{ path: 'a.ts', status: 'read' }], [])).status, 'fixed');
  const missing = status(withProbe([{ path: 'a.ts', status: 'missing' }], []));
  assert.deepEqual([missing.status, missing.reason], ['fixed', 'the file no longer exists']);
});

test('verifyFinding: a check that was skipped, crashed or does not apply is could_not_check', () => {
  const base = reportFromFindings([{ category: 'payments', id: 'stripe-no-webhook', ...place }]);
  const issued = issuedFrom(base);
  for (const [change, status, reason] of [
    [(c: Report['categories'][number]) => (c.skipped = true), 'skipped', /left out of the scan/],
    [
      (c: Report['categories'][number]) => (c.note = 'This check crashed: boom'),
      'crashed',
      /failed \(This check crashed: boom\)/,
    ],
    [
      (c: Report['categories'][number]) => {
        c.applicable = false;
        c.note = 'No payment provider found';
      },
      'not_applicable',
      /no longer applies .*No payment provider found/,
    ],
  ] as const) {
    const after = clean(base, [0]);
    change(after.categories.find((c) => c.id === 'payments')!);
    const result = verifyFinding({ issued, base, after });
    assert.equal(result.status, 'could_not_check');
    assert.equal(result.ran.status, status);
    assert.match(result.reason!, reason);
  }
});

test('verifyFinding: the same subjects in a new place is moved; fewer subjects is still present; new findings are capped', () => {
  const base = reportFromFindings([
    {
      category: 'database',
      id: 'supabase-rls-missing',
      severity: 'critical',
      file: 'm.sql',
      line: 1,
      subjects: ['table:a', 'table:b'],
    },
  ]);
  const issued = issuedFrom(base);
  const movedTo = (subjects: string[], file = 'n.sql') => {
    const after = reportFromFindings([
      { category: 'database', id: 'supabase-rls-missing', severity: 'critical', file, line: 9, subjects },
    ]);
    after.categories.find((c) => c.id === 'database')!.findings[0]!.ref = 'ffffffff';
    return verifyFinding({ issued, base, after });
  };
  assert.equal(movedTo(['table:a', 'table:b']).status, 'moved');
  const part = movedTo(['table:b']);
  assert.equal(part.status, 'still_present');
  assert.equal(part.reason, '1 of its 2 places are fixed; still open: b');

  const specs = Array.from({ length: 14 }, (_, i) => ({
    category: 'secrets',
    id: 'stripe-live-key',
    severity: 'critical' as const,
    file: 'a.ts',
    line: i + 1,
  }));
  const many = reportFromFindings([
    { category: 'secrets', id: 'stripe-live-key', severity: 'critical', file: 'orig.ts', line: 99 },
  ]);
  const afterMany = reportFromFindings([...specs, { category: 'legal', id: 'no-terms' }]);
  afterMany.probed = [{ path: 'orig.ts', status: 'read' }];
  afterMany.silenced = [];
  const manyIssued = { ...issuedFrom(many), ref: 'aaaaaaaa', code: 'nomatch' };
  const result = verifyFinding({ issued: manyIssued, base: many, after: afterMany });
  assert.equal(result.status, 'fixed_but_new_findings');
  assert.equal(result.newFindings.length, 10);
  assert.equal(result.newFindingsOmitted, 4);
  assert.equal(result.otherNewFindings, 1);
  assert.match(result.reason!, /14 new findings appeared/);
});

test('verifyFinding: without an earlier full scan the answer says new problems were not looked for', () => {
  const base = reportFromFindings([{ category: 'secrets', id: 'stripe-live-key', ...place }]);
  const result = verifyFinding({ issued: issuedFrom(base), after: clean(base, [0]) });
  assert.equal(result.status, 'fixed');
  assert.match(result.reason!, /no earlier full scan/);
});
