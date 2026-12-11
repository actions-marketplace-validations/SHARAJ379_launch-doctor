import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHECKS, runDoctor } from '../src/index.js';
import { CancelledError, checkpoint, Ledger, ledgerFor, MAX_ISSUED, resetLedgers, sharedScan } from '../src/ledger.js';
import { makeProject } from './helpers.js';
import { syntheticReport } from './synthetic.js';

test('the first full scan is kept for good; the latest is replaced; partial scans are neither', () => {
  const ledger = new Ledger();
  const one = ledger.record(syntheticReport({ secrets: { critical: 1 } }), true);
  const two = ledger.record(syntheticReport({ secrets: { critical: 2 } }), true);
  ledger.record(syntheticReport({ database: { warning: 3 } }), false);
  assert.equal(ledger.first, one);
  assert.equal(ledger.latest, two);
  assert.notEqual(one.id, two.id);
  assert.match(one.id, /^1-[0-9a-f]{8}$/);
  // The same findings give the same hash part in the id.
  const again = new Ledger().record(syntheticReport({ secrets: { critical: 1 } }), true);
  assert.equal(again.id, one.id);
});

test('issued ids keep the rule, place and code hash, and nothing from the source', () => {
  const ledger = new Ledger();
  const report = syntheticReport({ secrets: { critical: 1, warning: 1 } });
  ledger.record(report, true);
  const finding = report.categories.find((c) => c.id === 'secrets')!.findings[0]!;
  const issued = ledger.issued.get(finding.ref!)!;
  assert.equal(issued.rule, finding.id);
  assert.equal(issued.category, 'secrets');
  assert.equal(issued.severity, 'critical');
  assert.equal(issued.file, finding.location!.file);
  assert.equal(issued.line, finding.location!.line);
  assert.equal(issued.code, finding.fingerprint!.split('|')[2]);
  assert.deepEqual(Object.keys(issued).sort(), [
    'category',
    'code',
    'file',
    'generation',
    'line',
    'ref',
    'rule',
    'severity',
    'title',
  ]);
});

test('at most MAX_ISSUED ids are kept, newest first', () => {
  const ledger = new Ledger();
  const report = syntheticReport({ secrets: { warning: MAX_ISSUED + 50 } });
  ledger.record(report, true);
  assert.equal(ledger.issued.size, MAX_ISSUED);
  const refs = report.categories.find((c) => c.id === 'secrets')!.findings.map((f) => f.ref!);
  assert.equal(ledger.issued.has(refs[0]!), false);
  assert.equal(ledger.issued.has(refs.at(-1)!), true);
});

test('ledgerFor gives one ledger per folder, and keeps at most eight', () => {
  resetLedgers();
  const dirs = Array.from({ length: 10 }, () => makeProject({ 'a.txt': 'x' }));
  const first = ledgerFor(dirs[0]!);
  assert.equal(ledgerFor(`${dirs[0]}/.`), first);
  for (const d of dirs.slice(1)) ledgerFor(d);
  assert.notEqual(ledgerFor(dirs[0]!), first, 'the oldest folder was forgotten');
});

test('sharedScan runs a scan once for callers that ask while it runs, and again after it ended', async () => {
  resetLedgers();
  let starts = 0;
  const report = syntheticReport({});
  const start = async () => {
    starts++;
    await new Promise((r) => setTimeout(r, 20));
    return report;
  };
  const [a, b, c] = await Promise.all([sharedScan('k', start), sharedScan('k', start), sharedScan('other', start)]);
  assert.equal(a, report);
  assert.equal(b, report);
  assert.equal(c, report);
  assert.equal(starts, 2, 'one scan for key k, one for "other"');
  await sharedScan('k', start);
  assert.equal(starts, 3);
});

test('a waiter that is cancelled leaves; the scan stops only when nobody is waiting', async () => {
  resetLedgers();
  let scanSignal: AbortSignal | undefined;
  let finish: (() => void) | undefined;
  const report = syntheticReport({});
  const start = (signal: AbortSignal) => {
    scanSignal = signal;
    return new Promise<typeof report>((resolve) => {
      finish = () => resolve(report);
    });
  };
  const one = new AbortController();
  const two = new AbortController();
  const a = sharedScan('k', start, one.signal);
  const b = sharedScan('k', start, two.signal);
  one.abort();
  await assert.rejects(a, CancelledError);
  assert.equal(scanSignal?.aborted, false, 'the other waiter still needs the scan');
  finish?.();
  assert.equal(await b, report);

  const three = new AbortController();
  const c = sharedScan('k2', start, three.signal);
  three.abort();
  await assert.rejects(c, CancelledError);
  assert.equal(scanSignal?.aborted, true, 'nobody left, so the scan was told to stop');
  finish?.();
});

test('a failed scan reaches every waiter and is forgotten', async () => {
  resetLedgers();
  let starts = 0;
  const start = async () => {
    starts++;
    await new Promise((r) => setTimeout(r, 10));
    throw new Error('boom');
  };
  const results = await Promise.allSettled([sharedScan('k', start), sharedScan('k', start)]);
  assert.deepEqual(
    results.map((r) => r.status),
    ['rejected', 'rejected'],
  );
  assert.equal(starts, 1);
  await assert.rejects(sharedScan('k', start), /boom/);
  assert.equal(starts, 2);
});

test('a scan calls its checkpoint before the walk and before each category it runs', async () => {
  const dir = makeProject({ 'package.json': '{"name":"cp"}', 'index.html': '<title>x</title>' });
  let calls = 0;
  await runDoctor(dir, { offline: true, useGit: false, checkpoint: () => void calls++ });
  assert.equal(calls, 1 + CHECKS.length);
  calls = 0;
  await runDoctor(dir, { offline: true, useGit: false, only: ['secrets'], checkpoint: () => void calls++ });
  assert.equal(calls, 2, 'skipped categories are not checkpoints');
});

test('a checkpoint that throws stops the scan', async () => {
  const dir = makeProject({ 'package.json': '{"name":"cp"}' });
  const controller = new AbortController();
  let seen = 0;
  await assert.rejects(
    runDoctor(dir, {
      offline: true,
      useGit: false,
      checkpoint: async () => {
        if (++seen === 3) controller.abort();
        await checkpoint(controller.signal);
      },
    }),
    CancelledError,
  );
  assert.equal(seen, 3, 'it stopped at the third checkpoint, not at the end');
});
