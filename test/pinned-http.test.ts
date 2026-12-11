import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { runLiveScan } from '../src/live.js';
import { pinnedGet, pinnedLookup } from '../src/pinned-http.js';

async function withServer<T>(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
  fn: (port: number, hits: string[]) => Promise<T>,
): Promise<T> {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(`${req.headers.host} ${req.url}`);
    handler(req, res);
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    return await fn((server.address() as AddressInfo).port, hits);
  } finally {
    server.close();
  }
}

const callLookup = (lookup: LookupFunction, options: Parameters<LookupFunction>[1]) =>
  new Promise<unknown>((resolve, reject) =>
    lookup('anything.example', options, (err, address, family) =>
      err ? reject(err) : resolve(Array.isArray(address) ? address : { address, family }),
    ),
  );

test('the pinned lookup only ever returns the checked addresses', async () => {
  const lookup = pinnedLookup([
    { address: '93.184.215.14', family: 4 },
    { address: '2606:2800:21f:cb07:6820:80da:af6b:8b2c', family: 6 },
  ]);
  assert.deepEqual(await callLookup(lookup, {}), { address: '93.184.215.14', family: 4 });
  assert.deepEqual(await callLookup(lookup, { all: true }), [
    { address: '93.184.215.14', family: 4 },
    { address: '2606:2800:21f:cb07:6820:80da:af6b:8b2c', family: 6 },
  ]);
  assert.deepEqual(await callLookup(lookup, { family: 6 }), {
    address: '2606:2800:21f:cb07:6820:80da:af6b:8b2c',
    family: 6,
  });
  // Asking for a family that wasn't checked fails instead of falling back to DNS.
  await assert.rejects(callLookup(pinnedLookup([{ address: '93.184.215.14', family: 4 }]), { family: 6 }), {
    code: 'ENOTFOUND',
  });
});

test('a request connects to the checked address, never to whatever DNS says later', async () => {
  await withServer(
    (_req, res) => res.end('hello'),
    async (port, hits) => {
      // ".invalid" names never resolve (RFC 6761), so the only way to reach the server is the pinned address.
      const reply = await pinnedGet({
        url: new URL(`http://rebind.invalid:${port}/path?q=1`),
        addresses: [{ address: '127.0.0.1', family: 4 }],
        headers: {},
        timeoutMs: 5000,
        maxBytes: 1000,
        skipRedirectBody: true,
      });
      assert.equal(reply.status, 200);
      assert.equal(reply.body, 'hello');
      // The host name is kept for the Host header (and for TLS, on https).
      assert.deepEqual(hits, [`rebind.invalid:${port} /path?q=1`]);
    },
  );
});

test('a live scan resolves each request once and connects only to that answer', async () => {
  await withServer(
    (req, res) => {
      if (req.url === '/') {
        res.writeHead(302, { location: '/home' });
        res.end();
      } else if (req.url === '/home') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><body>ok</body></html>');
      } else {
        res.writeHead(404);
        res.end();
      }
    },
    async (port, hits) => {
      // The first answer is a private address (your own dev server), which a scan you start yourself may reach.
      // Every later answer is a different address: if any connection asked DNS again, it would go there instead.
      let calls = 0;
      const lookup = async () => {
        calls++;
        return [{ address: '127.0.0.1', family: 4 }];
      };
      const report = await runLiveScan(`http://rebind.invalid:${port}/`, { lookup, skipDatabase: true });
      assert.equal(report.root, `http://rebind.invalid:${port}`);
      assert.ok(hits.includes(`rebind.invalid:${port} /home`), 'the redirect was followed through the pinned address');
      // One check per request (the first lookup is the scan's own target check), never one per connection attempt.
      assert.equal(calls, report.filesScanned + 1);
    },
  );
});

test('gzip bodies are decoded, and the body cap applies after decoding', async () => {
  const big = 'x'.repeat(50_000);
  await withServer(
    (req, res) => {
      if (req.url === '/gzip') {
        res.writeHead(200, { 'content-encoding': 'gzip' });
        res.end(gzipSync('decoded text'));
      } else {
        res.writeHead(200, { 'content-encoding': 'gzip' });
        res.end(gzipSync(big));
      }
    },
    async (port) => {
      const get = (path: string, maxBytes: number) =>
        pinnedGet({
          url: new URL(`http://127.0.0.1:${port}${path}`),
          addresses: [{ address: '127.0.0.1', family: 4 }],
          headers: {},
          timeoutMs: 5000,
          maxBytes,
          skipRedirectBody: true,
        });
      assert.equal((await get('/gzip', 1000)).body, 'decoded text');
      const capped = await get('/big', 1000);
      assert.ok(capped.body.length >= 1000 && capped.body.length < big.length, `read ${capped.body.length} bytes`);
    },
  );
});

test('a server that never answers is given up on after the timeout', async () => {
  await withServer(
    () => {
      // never responds
    },
    async (port) => {
      const started = Date.now();
      await assert.rejects(
        pinnedGet({
          url: new URL(`http://127.0.0.1:${port}/`),
          addresses: [{ address: '127.0.0.1', family: 4 }],
          headers: {},
          timeoutMs: 300,
          maxBytes: 1000,
          skipRedirectBody: true,
        }),
      );
      assert.ok(Date.now() - started < 5000);
    },
  );
});
