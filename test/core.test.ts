import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { findingRef } from '../src/baseline.js';
import {
  CoreError,
  findFinding,
  normalizeRelative,
  projectRoot,
  promptNumber,
  rescan,
  scan,
  withDemo,
} from '../src/core.js';
import { orderedFindings } from '../src/fixes.js';
import type { Report } from '../src/types.js';
import { fakeKey, git, hasGit, makeProject, makeRepo } from './helpers.js';

const all = (r: Report) => r.categories.flatMap((c) => c.findings);

const app = () =>
  makeProject({
    'package.json': '{"name":"refs","dependencies":{"stripe":"18","react":"19","vite":"7"}}',
    'src/pay.ts': `export const k = "${fakeKey('sk_live_', 28)}";\n`,
    'src/ai.ts': 'export const key = import.meta.env.VITE_OPENAI_API_KEY;\n',
  });

test('every finding gets a short ref, and refs are unique in a report', async () => {
  const report = await withDemo((root) => scan({ root, offline: true }));
  const refs = all(report).map((f) => f.ref);
  assert.ok(refs.length > 10);
  for (const r of refs) assert.match(r ?? '', /^[0-9a-f]{8}$/);
  assert.equal(new Set(refs).size, refs.length);
});

test('a ref stays the same between scans and when the line moves, and changes when the line changes', async () => {
  const dir = app();
  const before = all(await scan({ root: dir, offline: true }));
  const again = all(await scan({ root: dir, offline: true }));
  assert.deepEqual(
    again.map((f) => f.ref),
    before.map((f) => f.ref),
  );
  const key = before.find((f) => f.id === 'stripe-live-key')!;
  // Two lines added above, and the line re-indented: same finding, same ref.
  const pay = join(dir, 'src/pay.ts');
  writeFileSync(pay, `// payments\n\n   export   const k = "${fakeKey('sk_live_', 28)}";\n`);
  const moved = all(await scan({ root: dir, offline: true })).find((f) => f.id === 'stripe-live-key')!;
  assert.equal(moved.location?.line, 3);
  assert.equal(moved.ref, key.ref);
  // A different key on that line is a different finding.
  writeFileSync(pay, `export const k = "${fakeKey('sk_live_', 28, 99)}";\n`);
  const changed = all(await scan({ root: dir, offline: true })).find((f) => f.id === 'stripe-live-key')!;
  assert.notEqual(changed.ref, key.ref);
  assert.equal(findingRef('a', 'b', 'c'), findingRef('a', 'b', 'c'));
  assert.notEqual(findingRef('a', 'b', 'c'), findingRef('a', 'x', 'c'));
});

test('findFinding takes a fix-prompt number or a ref', async () => {
  const report = await withDemo((root) => scan({ root, offline: true }));
  const ordered = orderedFindings(report);
  assert.equal(findFinding(report, 1), ordered[0]);
  assert.equal(findFinding(report, '2'), ordered[1]);
  assert.equal(findFinding(report, ordered[4]!.ref!), ordered[4]);
  assert.equal(findFinding(report, ordered[4]!.ref!.toUpperCase()), ordered[4]);
  assert.equal(promptNumber(report, ordered[4]!), 5);
  assert.equal(findFinding(report, 999), null);
  assert.equal(findFinding(report, 'ffffffff'), null);
});

test('projectRoot and normalizeRelative keep paths inside the project', () => {
  const dir = app();
  assert.equal(projectRoot(dir), dir);
  assert.throws(() => projectRoot(join(dir, 'missing')), CoreError);
  assert.equal(normalizeRelative(dir, 'src/pay.ts'), 'src/pay.ts');
  assert.equal(normalizeRelative(dir, join(dir, 'src', 'ai.ts')), 'src/ai.ts');
  assert.throws(() => normalizeRelative(dir, '../outside.ts'), /outside the project folder/);
  assert.throws(() => normalizeRelative(dir, '.'), /outside the project folder/);
});

test('rescan by paths or by refs reports only those files, and says which findings are fixed', async () => {
  const dir = app();
  const first = await scan({ root: dir, offline: true });
  const key = all(first).find((f) => f.id === 'stripe-live-key')!;
  const byPath = await rescan({ root: dir, offline: true, paths: ['src/pay.ts'] });
  assert.deepEqual(byPath.files, ['src/pay.ts']);
  assert.ok(all(byPath.report).every((f) => f.location?.file === 'src/pay.ts'));
  writeFileSync(join(dir, 'src/pay.ts'), 'export const k = process.env.STRIPE_SECRET_KEY;\n');
  const byRef = await rescan({ root: dir, offline: true, refs: [key.ref!], previous: first });
  assert.deepEqual(byRef.files, ['src/pay.ts']);
  assert.deepEqual(byRef.fixed, [key.ref]);
  await assert.rejects(rescan({ root: dir, offline: true, refs: ['00000000'], previous: first }), /Unknown finding id/);
  await assert.rejects(rescan({ root: dir, offline: true, paths: ['../x.ts'] }), /outside the project folder/);
});

test('rescan with nothing given uses the --changed files', { skip: !hasGit() }, async () => {
  const dir = makeRepo({ 'package.json': '{"name":"c","dependencies":{"stripe":"18"}}', 'src/ok.ts': 'export {};\n' });
  writeFileSync(join(dir, 'src/new.ts'), `export const k = "${fakeKey('sk_live_', 28)}";\n`);
  git(dir, 'add', '-A');
  const r = await rescan({ root: dir, offline: true });
  assert.deepEqual(r.files, ['src/new.ts']);
  assert.ok(all(r.report).some((f) => f.id === 'stripe-live-key'));
});
