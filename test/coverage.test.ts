import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { coverageReport, scan } from '../src/core.js';
import { BLIND_SPOTS } from '../src/coverage-blind-spots.js';
import { runDoctor } from '../src/index.js';
import { resetLedgers } from '../src/ledger.js';
import { callTool } from '../src/mcp.js';
import type { Report, ScanCoverage } from '../src/types.js';
import { makeProject } from './helpers.js';
import { syntheticReport } from './synthetic.js';

const opts = { offline: true, useGit: false } as const;
const KEY = `${'sk_'}${'live_'}Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd`;
const text = (r: { content: { text: string }[] }) => r.content[0]!.text;
// biome-ignore lint/suspicious/noExplicitAny: the shape of each result is asserted by the test
const data = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent as Record<string, any>;

const walkProject = () =>
  makeProject({
    'package.json': '{"name":"cov-app","dependencies":{"react":"^19","vite":"^7"}}',
    'src/a.ts': 'export const a = 1;\n',
    'src/big.js': 'x'.repeat(1_100_000),
    'logo.png': 'not really a picture',
    'node_modules/x/index.js': 'module.exports = 1;\n',
    'dist/out.js': 'console.log(1);\n',
    '.hidden/y.js': 'export {};\n',
    'legacy/old.ts': 'export const old = 1;\n',
    '.launchdoctorignore': 'legacy/\n',
  });

const counters = (
  languages: { ext: string; files: number }[],
  skipped: Partial<ScanCoverage['skipped']> = {},
): ScanCoverage => ({
  pathsSeen: 10,
  filesRead: 10,
  bytesRead: 100,
  skipped: { tooLarge: 0, notText: 0, special: 0, ignoredByFile: 0, pastByteLimit: 0, unreadable: 0, ...skipped },
  foldersLeftOut: { count: 0, names: [] },
  languages,
});
const spotIds = (report: Report) => coverageReport(report).blindSpots.map((b) => b.id);

test('the file walk counts what it read and what it left out, and the counts add up', async () => {
  const report = await runDoctor(walkProject(), opts);
  const c = report.coverage!;
  assert.equal(c.filesRead, 2, 'package.json and src/a.ts');
  assert.equal(c.pathsSeen, 5, 'those two, big.js, logo.png and .launchdoctorignore');
  assert.equal(c.skipped.tooLarge, 1);
  assert.equal(c.skipped.notText, 2, 'the picture and the ignore file');
  assert.equal(c.skipped.special, 0);
  assert.ok(c.skipped.ignoredByFile >= 1, 'legacy/ is ignored by the .launchdoctorignore file');
  assert.equal(c.skipped.pastByteLimit, 0);
  assert.equal(c.skipped.unreadable, 0);
  assert.deepEqual(c.foldersLeftOut, { count: 3, names: ['.hidden', 'dist', 'node_modules'] });
  assert.deepEqual(c.languages, [
    { ext: '.json', files: 1 },
    { ext: '.ts', files: 1 },
  ]);
  assert.ok(c.bytesRead > 0 && c.bytesRead < 1000);
  const { tooLarge, notText, pastByteLimit, unreadable } = c.skipped;
  assert.equal(
    c.pathsSeen,
    c.filesRead + tooLarge + notText + pastByteLimit + unreadable,
    'every file found is read or counted',
  );
});

test('categories: ran, skipped on request, not applicable with the reason, and a check that crashed', async () => {
  const only = await runDoctor(walkProject(), { ...opts, only: ['secrets', 'legal'] });
  const c = coverageReport(only);
  assert.equal(c.categories.length, 9);
  assert.equal(c.categories.filter((x) => x.status === 'skipped').length, 7);
  assert.equal(c.categories.find((x) => x.id === 'secrets')!.status, 'ran');
  assert.equal(c.categories.find((x) => x.id === 'payments')!.reason, 'left out with only or skip');
  const none = coverageReport(await runDoctor(walkProject(), opts)).categories.find((x) => x.id === 'payments')!;
  assert.equal(none.status, 'not_applicable');
  assert.match(none.reason!, /payment/i);

  const report = syntheticReport({});
  const monitoring = report.categories.find((x) => x.id === 'monitoring')!;
  monitoring.applicable = false;
  monitoring.note = 'This check crashed: boom';
  const crashed = coverageReport(report).categories.find((x) => x.id === 'monitoring')!;
  assert.deepEqual([crashed.status, crashed.reason], ['crashed', 'This check crashed: boom']);
});

test('limits that were hit are named', async () => {
  const real = coverageReport(await runDoctor(walkProject(), opts));
  assert.deepEqual(
    real.limits.filter((l) => l.hit).map((l) => l.name),
    ['size of one file'],
  );
  const report = syntheticReport({});
  report.truncated = true;
  report.byteLimitReached = true;
  report.ignoreLinesSkipped = 5;
  assert.deepEqual(
    coverageReport(report).limits.map((l) => [l.name, l.hit]),
    [
      ['files', true],
      ['text read', true],
      ['size of one file', false],
      ['lines of .launchdoctorignore', true],
    ],
  );
  assert.equal(coverageReport(report).limits[0]!.limit, '20,000 files');
});

test('network: the skipped email DNS lookups are named only when the email checks ran', () => {
  const report = syntheticReport({});
  assert.equal(coverageReport(report).network.skipped.length, 1);
  assert.match(coverageReport(report).network.skipped[0]!, /^email DNS lookups/);
  assert.deepEqual(coverageReport(report, { offline: false }).network.skipped, []);
  report.categories.find((x) => x.id === 'email')!.applicable = false;
  assert.deepEqual(coverageReport(report).network.skipped, []);
  assert.equal(coverageReport(report).network.requestsMade, 0);
  assert.match(coverageReport(report).network.notRun[0]!, /scan_url/);
});

test('blind spots: the ones for every project, and the ones for this stack and these categories', () => {
  const always = [
    'production-settings',
    'dashboard-settings',
    'not-run',
    'code-vulnerabilities',
    'dependencies',
    'not-a-pentest',
    'patterns',
    'skipped-folders',
    'skipped-files',
    'skipped-special',
  ];
  const base = syntheticReport({});
  base.filesScanned = 50;
  base.coverage = counters([{ ext: '.ts', files: 10 }]);
  const ids = spotIds(base);
  for (const id of always) assert.ok(ids.includes(id), id);
  for (const id of ['stack-deepest', 'access-depth', 'route-depth', 'api-only-legal']) assert.ok(ids.includes(id), id);
  for (const id of ['fast-mode', 'tiny-project', 'stack-python', 'stack-basic', 'stack-mobile', 'skipped-limits'])
    assert.ok(!ids.includes(id), id);

  const python = structuredClone(base);
  python.coverage = counters([{ ext: '.py', files: 10 }]);
  assert.ok(spotIds(python).includes('stack-python') && !spotIds(python).includes('stack-deepest'));
  const ruby = structuredClone(base);
  ruby.coverage = counters([{ ext: '.rb', files: 3 }]);
  assert.ok(spotIds(ruby).includes('stack-basic'));
  const mobile = structuredClone(base);
  mobile.stack = ['Expo', 'React Native'];
  assert.ok(spotIds(mobile).includes('stack-mobile'));
  const fast = structuredClone(base);
  fast.partial = { files: ['a.ts'] };
  assert.ok(spotIds(fast).includes('fast-mode'));
  assert.equal(coverageReport(fast).partial?.files, 1);
  const tiny = structuredClone(base);
  tiny.filesScanned = 1;
  assert.ok(spotIds(tiny).includes('tiny-project'));
  const limited = structuredClone(base);
  limited.truncated = true;
  assert.ok(spotIds(limited).includes('skipped-limits'));
  const noAccess = structuredClone(base);
  noAccess.categories.find((x) => x.id === 'access')!.applicable = false;
  assert.ok(!spotIds(noAccess).includes('access-depth'));
  const unknownStack = structuredClone(base);
  delete unknownStack.coverage;
  assert.ok(spotIds(unknownStack).includes('stack-python'), 'without counters every stack entry is shown');
});

test('the blind-spot table and the section "What it cannot do" in docs/limits.md say the same things', () => {
  const readme = readFileSync(fileURLToPath(new URL('../../docs/limits.md', import.meta.url)), 'utf8');
  const start = readme.indexOf('## What it cannot do');
  assert.ok(start >= 0, 'docs/limits.md has the section');
  const end = readme.indexOf('\n## ', start + 5);
  const strip = (t: string) => t.replace(/[`*]/g, '');
  const bullets = readme
    .slice(start, end < 0 ? undefined : end)
    .split('\n')
    .filter((l) => l.startsWith('- '))
    .map(strip);
  assert.ok(bullets.length >= 20, `found ${bullets.length} bullets`);
  for (const b of bullets)
    assert.ok(
      BLIND_SPOTS.some((s) => b.includes(strip(s.readme))),
      `no blind-spot entry for the docs/limits.md bullet: ${b.slice(0, 90)}`,
    );
  for (const s of BLIND_SPOTS)
    assert.ok(
      bullets.some((b) => b.includes(strip(s.readme))),
      `docs/limits.md has no bullet with "${s.readme}" (entry ${s.id})`,
    );
  assert.equal(new Set(BLIND_SPOTS.map((s) => s.id)).size, BLIND_SPOTS.length, 'ids are unique');
  for (const s of BLIND_SPOTS) assert.ok(s.text.length > 20 && s.text.length <= 320, s.id);
});

test('the checklist keeps the how-to text short and says how many items were left out', () => {
  const report = syntheticReport({});
  const cat = report.categories.find((x) => x.id === 'legal')!;
  cat.manual = Array.from({ length: 45 }, (_, i) => ({ id: `item-${i}`, title: `Check ${i}`, how: 'h'.repeat(900) }));
  const c = coverageReport(report);
  assert.equal(c.checklist.length, 40);
  assert.equal(c.checklistOmitted, 5);
  assert.ok(c.checklist.every((m) => m.how.length <= 300 && m.category === 'legal'));
});

test('coverage: the last scan is reused, and the answer says what ran, what was left out and what cannot be seen', async () => {
  resetLedgers();
  const dir = makeProject({
    'package.json': '{"name":"cov-mcp","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
    'src/pay.ts': `export const k = "${KEY}";\n`,
    'index.html': '<title>Vite + React</title>',
    'node_modules/x/index.js': 'module.exports = 1;\n',
  });
  let scans = 0;
  const ctx = {
    scan: (req: Parameters<typeof scan>[0]) => {
      scans++;
      return scan(req);
    },
  };
  await callTool('scan_project', {}, dir, ctx);
  const r = await callTool('coverage', {}, dir, ctx);
  assert.notEqual(r.isError, true, text(r));
  assert.equal(scans, 1, 'the scan of scan_project is reused');
  const d = data(r);
  assert.equal(d.categories.length, 9);
  assert.ok(d.files.filesRead >= 3);
  assert.deepEqual(d.files.foldersLeftOut.names, ['node_modules']);
  assert.ok(d.blindSpots.some((b: { id: string }) => b.id === 'production-settings'));
  assert.ok(d.limits.every((l: { hit: boolean }) => l.hit === false));
  assert.equal(d.network.requestsMade, 0);
  assert.ok(d.scan.id && d.scan.at);
  assert.match(text(r), /^Coverage of the scan from \S+: \d+ of 9 categories ran\./);
  assert.match(text(r), /\nFiles: \d+ read of \d+ found/);
  assert.match(text(r), /\nFolders left out: 1 \(node_modules\)\./);
  assert.match(text(r), /\nNo scan limit was hit\./);
  assert.match(text(r), /\nWhat it cannot see \(\d+ that apply to this project\):\n- /);
  assert.ok(!text(r).includes(KEY) && !JSON.stringify(d).includes(KEY), 'no key anywhere');
  await callTool('coverage', { refresh: true }, dir, ctx);
  assert.equal(scans, 2);
});

test('coverage: bad arguments, a path outside the project and an empty folder are plain tool errors', async () => {
  const dir = makeProject({ 'package.json': '{"name":"x"}' });
  const bad = await callTool('coverage', { refresh: 'yes' }, dir);
  assert.equal(bad.isError, true);
  assert.match(text(bad), /"refresh" must be a boolean\./);
  assert.match(text(await callTool('coverage', { path: '..' }, dir)), /outside the project folder/);
  const empty = await callTool('coverage', {}, makeProject({}));
  assert.equal(empty.isError, true);
  assert.match(text(empty), /^No project files found in /);
});

test('coverage with 5,000 findings and a report without counters: still a small answer', async () => {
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
  const r = await callTool('coverage', {}, dir, { scan: async () => big });
  assert.notEqual(r.isError, true, text(r));
  assert.equal(data(r).files, null);
  assert.ok(JSON.stringify(r).length <= 75_000, `the whole result is ${JSON.stringify(r).length} characters`);
  assert.ok(data(r).categories.every((c: { findings: number }) => c.findings === 560));
});
