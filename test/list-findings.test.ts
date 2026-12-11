import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { FindingsListError, listFindings, normalizePrefix } from '../src/core.js';
import { orderedFindings } from '../src/fixes.js';
import { resetLedgers } from '../src/ledger.js';
import { callTool, mcpTools } from '../src/mcp.js';
import { makeProject } from './helpers.js';
import { syntheticReport } from './synthetic.js';

const text = (r: { content: { text: string }[] }) => r.content[0]!.text;
// biome-ignore lint/suspicious/noExplicitAny: the shape of each result is asserted by the test
const data = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent as Record<string, any>;

const leaky = () =>
  makeProject({
    'package.json': '{"name":"list-app","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
    'src/pay.ts': `export const k = "${`${'sk_'}${'live_'}Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd`}";\n`,
    'index.html': '<title>Vite + React</title>',
  });

test('a path prefix is normalised to "a/b" and may not climb out of the project', () => {
  for (const [input, want] of [
    ['src/a', 'src/a'],
    ['./src//a/', 'src/a'],
    ['src\\a\\', 'src/a'],
    ['.\\src\\a.ts', 'src/a.ts'],
    ['.', ''],
    ['', ''],
  ] as const)
    assert.equal(normalizePrefix(input), want, input);
  for (const bad of ['../x', 'a/../b', '..\\x', 'a\\..\\..\\b'])
    assert.throws(() => normalizePrefix(bad), FindingsListError, bad);
});

test('pages walk the whole list once, critical first, in the order of the fix prompts', () => {
  const report = syntheticReport({ secrets: { critical: 12, warning: 13 }, database: { warning: 20 } });
  const all = orderedFindings(report).map((f) => f.ref);
  assert.equal(all.length, 45);
  const seen: string[] = [];
  const sizes: number[] = [];
  let cursor: string | undefined;
  do {
    const page = listFindings(report, 'scan-1', {}, { limit: 10, cursor });
    assert.equal(page.total, 45);
    sizes.push(page.returned);
    seen.push(...page.findings.map((f) => f.id));
    cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(sizes, [10, 10, 10, 10, 5]);
  assert.deepEqual(seen, all);
  assert.ok(
    listFindings(report, 'scan-1')
      .findings.slice(0, 10)
      .every((f) => f.severity === 'critical'),
  );
  assert.equal(listFindings(report, 'scan-1').returned, 10, 'the default page is 10');
  assert.equal(listFindings(report, 'scan-1', {}, { limit: 500 }).returned, 45, 'at most 50 are returned');
  assert.equal(listFindings(report, 'scan-1', {}, { limit: 0 }).returned, 1, 'at least 1');
});

test('a listed finding has an id, a severity, a title, a place and nothing else', () => {
  const report = syntheticReport({ secrets: { critical: 1 } });
  const f = listFindings(report, 's').findings[0]!;
  assert.deepEqual(Object.keys(f).sort(), ['file', 'id', 'line', 'severity', 'title']);
  assert.match(f.id, /^[0-9a-f]{8}$/);
});

test('filters: severity, category, and a file or folder on whole path segments', () => {
  const report = syntheticReport({ secrets: { critical: 12, warning: 13 }, database: { warning: 20 } });
  const total = (filter: Parameters<typeof listFindings>[2], ignoreCase = false) =>
    listFindings(report, 's', filter, { limit: 50, ignoreCase }).total;
  assert.equal(total({ severity: 'critical' }), 12);
  assert.equal(total({ severity: 'warning' }), 33);
  assert.equal(total({ category: 'database' }), 20);
  assert.equal(total({ category: 'database', severity: 'critical' }), 0);
  assert.equal(total({ pathPrefix: 'src/database' }), 20);
  assert.equal(total({ pathPrefix: 'src/data' }), 0, 'a prefix is whole segments');
  assert.equal(total({ pathPrefix: 'src' }), 45);
  assert.equal(total({ pathPrefix: '.' }), 45, 'the project root is no filter');
  assert.equal(total({ pathPrefix: 'src\\database\\file1.ts' }), 1, 'file1.ts is not file10.ts');
  assert.equal(total({ pathPrefix: 'SRC/Database' }), 0);
  assert.equal(total({ pathPrefix: 'SRC/Database' }, true), 20, 'Windows ignores case');
});

test('findings with no file never match a path prefix', () => {
  const report = syntheticReport({ secrets: { warning: 2 } });
  delete report.categories.find((c) => c.id === 'secrets')!.findings[0]!.location;
  assert.equal(listFindings(report, 's', { pathPrefix: 'src' }).total, 1);
  assert.equal(listFindings(report, 's').total, 2);
  assert.equal(listFindings(report, 's').findings.filter((f) => !f.file).length, 1);
});

test('a cursor from another scan, for other filters, or made up is refused', () => {
  const report = syntheticReport({ secrets: { warning: 30 } });
  const first = listFindings(report, 'scan-1', { severity: 'warning' }, { limit: 10 });
  assert.ok(first.nextCursor);
  assert.equal(listFindings(report, 'scan-1', { severity: 'warning' }, { cursor: first.nextCursor }).offset, 10);
  const stale = /That cursor is not valid any more/;
  assert.throws(() => listFindings(report, 'scan-2', { severity: 'warning' }, { cursor: first.nextCursor }), stale);
  assert.throws(() => listFindings(report, 'scan-1', { severity: 'critical' }, { cursor: first.nextCursor }), stale);
  assert.throws(() => listFindings(report, 'scan-1', {}, { cursor: first.nextCursor }), stale);
  const forged = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  for (const bad of [
    'garbage',
    '',
    forged({ v: 2, s: 'scan-1', o: 0, f: 'warning|||' }),
    forged({ v: 1, s: 'scan-1', o: -1, f: 'warning|||' }),
    forged({ v: 1, s: 'scan-1', o: 1.5, f: 'warning|||' }),
    forged({ v: 1, s: 1, o: 0, f: 'warning|||' }),
    forged(null),
    forged([1, 2]),
    forged('text'),
  ])
    assert.throws(
      () => listFindings(report, 'scan-1', { severity: 'warning' }, { cursor: bad }),
      stale,
      bad.slice(0, 30),
    );
});

test('findings in the baseline are left out, counted, and listed with includeBaseline', () => {
  const report = syntheticReport({ secrets: { critical: 2, warning: 3 } });
  for (const f of report.categories.find((c) => c.id === 'secrets')!.findings.slice(0, 2)) f.baseline = true;
  const hidden = listFindings(report, 's');
  assert.equal(hidden.total, 3);
  assert.equal(hidden.hiddenBaseline, 2);
  const shown = listFindings(report, 's', { includeBaseline: true });
  assert.equal(shown.total, 5);
  assert.equal(shown.hiddenBaseline, 0);
  assert.equal(shown.findings.filter((f) => f.baseline).length, 2);
});

test('list_findings: pages of a real scan, the last scan is reused, refresh scans again', async () => {
  resetLedgers();
  const dir = leaky();
  let scans = 0;
  const ctx = {
    scan: async (req: Parameters<typeof import('../src/core.js').scan>[0]) => {
      scans++;
      return (await import('../src/core.js')).scan(req);
    },
  };
  await callTool('scan_project', {}, dir, ctx);
  assert.equal(scans, 1);
  const one = await callTool('list_findings', { limit: 1 }, dir, ctx);
  assert.equal(scans, 1, 'the scan of scan_project is reused');
  assert.notEqual(one.isError, true, text(one));
  assert.equal(data(one).returned, 1);
  assert.ok(data(one).total > 3, 'the leaky app has several findings');
  assert.equal(data(one).findings[0].severity, 'critical');
  assert.equal(data(one).findings[0].file, 'src/pay.ts');
  assert.match(text(one), /^Findings 1 to 1 of \d+, critical first, from the scan of /);
  assert.match(
    text(one).split('\n').at(-1)!,
    /^Next: Call list_findings with limit 1 and cursor "[A-Za-z0-9_-]+" for the next page/,
  );
  assert.equal(data(one).next.tool, 'list_findings');
  assert.deepEqual(data(one).next.arguments, { limit: 1, cursor: data(one).nextCursor });

  const two = await callTool('list_findings', { limit: 1, cursor: data(one).nextCursor }, dir, ctx);
  assert.equal(data(two).offset, 1);
  assert.notEqual(data(two).findings[0].id, data(one).findings[0].id);
  assert.equal(scans, 1);

  const refreshed = await callTool('list_findings', { limit: 1, refresh: true }, dir, ctx);
  assert.equal(scans, 2);
  assert.notEqual(data(refreshed).scan.id, data(one).scan.id);
  const stale = await callTool('list_findings', { limit: 1, cursor: data(one).nextCursor }, dir, ctx);
  assert.equal(stale.isError, true);
  assert.match(text(stale), /not valid any more/);

  const filtered = await callTool('list_findings', { severity: 'critical', pathPrefix: 'src', limit: 50 }, dir, ctx);
  assert.ok(
    data(filtered).findings.every(
      (f: { severity: string; file: string }) => f.severity === 'critical' && f.file.startsWith('src/'),
    ),
  );
  assert.equal(
    (await callTool('list_findings', { category: 'legal', pathPrefix: 'src' }, dir, ctx)).structuredContent?.total,
    0,
  );
});

test('list_findings: bad arguments, paths outside the project, and an empty folder are plain tool errors', async () => {
  const dir = leaky();
  for (const [args, pattern] of [
    [{ limit: 0 }, /"limit" must be a whole number from 1 to 50\./],
    [{ limit: 51 }, /"limit" must be a whole number from 1 to 50\./],
    [{ limit: '5' }, /"limit" must be a whole number/],
    [{ severity: 'high' }, /"severity" must be one of: critical, warning\./],
    [{ category: 'nope' }, /"category" must be one of: secrets/],
    [{ cursor: 'garbage' }, /not valid any more/],
    [{ pathPrefix: '../x' }, /must stay inside the project/],
    [{ pathPrefix: join(dir, '..') }, /outside the project folder/],
    [{ path: '..' }, /outside the project folder/],
  ] as const) {
    const r = await callTool('list_findings', args, dir);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(text(r), pattern, JSON.stringify(args));
  }
  const inside = await callTool('list_findings', { pathPrefix: join(dir, 'src'), limit: 50 }, dir);
  assert.notEqual(inside.isError, true, text(inside));
  assert.ok(data(inside).total > 0);
  assert.ok(data(inside).findings.every((f: { file: string }) => f.file.startsWith('src/')));
  const root = await callTool('list_findings', { pathPrefix: dir }, dir);
  assert.ok(data(root).total > 0, 'the project folder itself is no filter');

  const empty = await callTool('list_findings', {}, makeProject({}));
  assert.equal(empty.isError, true);
  assert.match(text(empty), /^No project files found in /);
});

test('list_findings with 5,000 findings: small pages, every finding reachable, quick', async () => {
  resetLedgers();
  const dir = leaky();
  const per = { critical: 280, warning: 280 };
  const big = syntheticReport(
    Object.fromEntries(
      ['secrets', 'database', 'access', 'payments', 'costs', 'email', 'monitoring', 'legal', 'first-impressions'].map(
        (c) => [c, per],
      ),
    ),
  );
  const ctx = { scan: async () => big };
  const started = Date.now();
  let cursor: string | undefined;
  let count = 0;
  let pages = 0;
  do {
    const r = await callTool('list_findings', { limit: 50, ...(cursor ? { cursor } : {}) }, dir, ctx);
    assert.notEqual(r.isError, true, text(r));
    assert.ok(JSON.stringify(r).length < 40_000, `a page is ${JSON.stringify(r).length} characters`);
    count += data(r).returned;
    pages++;
    cursor = data(r).nextCursor;
  } while (cursor);
  assert.equal(count, 5040);
  assert.equal(pages, 101);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});

test('the server offers list_findings, and still at most 13 tools', () => {
  const names = mcpTools().map((t) => t.name);
  assert.ok(names.includes('list_findings'));
  assert.ok(names.length <= 13);
});
