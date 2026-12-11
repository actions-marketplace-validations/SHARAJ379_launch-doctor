import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { runLiveScan } from '../src/live.js';
import { renderReport } from '../src/report.js';

// 0.4.8, from the December deep review (L1, L2): a URL scan never grades or passes a check it skipped, and never says
// "No API keys found" about a file it only partly read. Both tests fail on 0.4.7.

async function withSite<T>(routes: Record<string, string>, fn: (url: string) => Promise<T>): Promise<T> {
  const server: Server = createServer((req, res) => {
    const body = routes[req.url ?? '/'];
    if (body === undefined) {
      res.writeHead(404).end('not found');
      return;
    }
    const type = req.url?.endsWith('.js') ? 'application/javascript' : 'text/html';
    res.writeHead(200, { 'content-type': type }).end(body);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    return await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

const PAGE = '<!doctype html><html><head><script src="/app.js"></script></head><body>hi</body></html>';

test('L1: a database check skipped with --no-db is shown as skipped, not graded or passed', async () => {
  await withSite({ '/': PAGE, '/app.js': 'const url = "https://abcdefghijklmnopqrst.supabase.co";\n' }, async (url) => {
    const report = await runLiveScan(url, { skipDatabase: true });
    const db = report.categories.find((c) => c.id === 'live-database')!;
    assert.equal(db.grade, null);
    assert.equal(db.skipped, true);
    assert.deepEqual(db.passed, []);
    const text = renderReport(report);
    assert.match(text, /Open database\s+skipped/);
    assert.doesNotMatch(text, /Database check skipped/);
  });
});

test('L2: a script cut at the size limit is named, and "No API keys found" never stands without that note', async () => {
  await withSite({ '/': PAGE, '/app.js': `var a = "${'x'.repeat(2000)}";\n` }, async (url) => {
    const report = await runLiveScan(url, { skipDatabase: true, maxBytes: 1000 });
    const exposure = report.categories.find((c) => c.id === 'live-exposure')!;
    const pass = exposure.passed.find((p) => /No API keys found/.test(p));
    assert.ok(pass, exposure.passed.join(' | '));
    assert.match(pass, /only partly read: http:\/\/127\.0\.0\.1:\d+\/app\.js/);
    assert.ok(exposure.manual.some((m) => m.id === 'live-partly-read' && m.title.includes('/app.js')));
  });
  // A small script is read in full: the plain pass and no note.
  await withSite({ '/': PAGE, '/app.js': 'var a = 1;\n' }, async (url) => {
    const report = await runLiveScan(url, { skipDatabase: true, maxBytes: 1000 });
    const exposure = report.categories.find((c) => c.id === 'live-exposure')!;
    assert.ok(exposure.passed.includes('No API keys found in your live JavaScript'));
    assert.ok(!exposure.manual.some((m) => m.id === 'live-partly-read'));
  });
});

// 0.4.12 (QA 4.7): a page that did not load is never graded, and the message says why.
test('a home page that answers 404 is not graded', async () => {
  const server = createServer((_req, res) => res.writeHead(404).end('nope'));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await assert.rejects(runLiveScan(url), /answered 404 instead of a page, so nothing was checked/);
  } finally {
    server.close();
  }
});

test('a redirect loop says so', async () => {
  const server = createServer((req, res) => res.writeHead(302, { location: req.url === '/' ? '/a' : '/' }).end());
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await assert.rejects(runLiveScan(url), /redirecting in a loop/);
  } finally {
    server.close();
  }
});

test('a server that never answers says it timed out', async () => {
  const server = createServer(() => {});
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await assert.rejects(runLiveScan(url, { timeoutMs: 2000 }), /did not answer within 2 seconds/);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
