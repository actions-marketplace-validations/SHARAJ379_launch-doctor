import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runLiveScan } from '../src/live.js';
import { callTool } from '../src/mcp.js';
import { checkHost, isPublicAddress } from '../src/net-guard.js';

const PRIVATE_URLS = [
  'http://localhost:3000/',
  'http://foo.localhost/',
  'http://127.0.0.1:8080/',
  'http://127.1/',
  'http://2130706433/', // decimal
  'http://0x7f000001/', // hex
  'http://0x7f.0.0.1/',
  'http://0177.0.0.1/', // octal
  'http://017700000001/',
  'http://0.0.0.0:3000/',
  'http://169.254.169.254/latest/meta-data/', // cloud metadata
  'http://10.0.0.1/',
  'http://172.16.0.1/',
  'http://172.31.255.255/',
  'http://192.168.1.1/',
  'http://100.64.0.1/',
  'http://[::1]/',
  'http://[::]/',
  'http://[::ffff:127.0.0.1]/', // IPv4-mapped IPv6
  'http://[::ffff:7f00:1]/',
  'http://[::ffff:10.0.0.1]/',
  'http://[64:ff9b::a9fe:a9fe]/', // NAT64 of 169.254.169.254
  'http://[2002:a00:1::]/', // 6to4 of 10.0.0.1
  'http://[fd00::1]/', // unique local
  'http://[fc00::1]/',
  'http://[fe80::1]/', // link-local
];

test('every private, local and metadata address is recognised, in every spelling', async () => {
  const noDns = async () => {
    throw new Error('literal addresses need no DNS');
  };
  for (const url of PRIVATE_URLS) {
    const host = await checkHost(new URL(url), noDns);
    assert.equal(host.kind, 'private', `${url} should be private`);
  }
  for (const ip of ['93.184.215.14', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isPublicAddress(ip), true, `${ip} is public`);
  }
  assert.equal(isPublicAddress('example.com'), null);
});

test('a name that resolves to a private address is private, even if it also has a public one', async () => {
  const lookup = async () => [
    { address: '93.184.215.14', family: 4 },
    { address: '10.0.0.7', family: 4 },
  ];
  const host = await checkHost(new URL('https://internal.example/'), lookup);
  assert.equal(host.kind, 'private');
  const unresolved = await checkHost(new URL('https://nope.example/'), async () => {
    throw new Error('ENOTFOUND');
  });
  assert.equal(unresolved.kind, 'unresolved');
});

test('MCP scan_url refuses private addresses without sending anything', async () => {
  const asked: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    asked.push(String(url));
    throw new Error('stubbed');
  }) as typeof fetch;
  try {
    for (const url of PRIVATE_URLS) {
      const r = await callTool('scan_url', { url });
      assert.equal(r.isError, true, `${url} should be refused`);
      assert.match(r.content[0]!.text, /Only public sites/);
    }
    assert.deepEqual(asked, []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

/**
 * A public site that points the scanner at private addresses: a script on the LAN, a source map on the metadata
 * address, a script on a name that resolves to a private address, and redirects (directly and after a public hop)
 * from every probed path to loopback and LAN services.
 */
test('a scan that starts on a public site never sends a request to a private address', async () => {
  const PUBLIC = 'public-site.example';
  const page = [
    '<!doctype html><html><head>',
    '<script src="http://10.0.0.5/app.js"></script>',
    '<script src="https://intranet.example/x.js"></script>',
    '<script src="/app.js"></script>',
    '</head><body>hi</body></html>',
  ].join('');
  const sent: string[] = [];
  let n = 0;
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    sent.push(url.href);
    assert.equal(init?.redirect, 'manual', 'redirects must be followed by the scanner, not by fetch');
    if (url.hostname === 'hop.example') {
      return new Response(null, { status: 302, headers: { location: 'http://192.168.1.1/admin' } });
    }
    if (url.pathname === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
    if (url.pathname === '/app.js') {
      return new Response('console.log(1);\n//# sourceMappingURL=http://169.254.169.254/latest/meta-data/', {
        headers: { 'content-type': 'application/javascript' },
      });
    }
    const targets = ['http://127.0.0.1:2375/containers/json', 'http://[::1]:8080/', 'https://hop.example/next'];
    return new Response(null, { status: 302, headers: { location: targets[n++ % targets.length]! } });
  }) as typeof fetch;
  const lookup = async (host: string) => {
    if (host === 'intranet.example') return [{ address: '10.1.2.3', family: 4 }];
    return [{ address: '93.184.215.14', family: 4 }];
  };
  const report = await runLiveScan(`https://${PUBLIC}/`, { fetch: fakeFetch, lookup, skipDatabase: true });
  // (The headers check also asks the public site over plain http.)
  const reached = sent.filter((u) => !/^https?:\/\/(public-site|hop)\.example\//.test(u));
  assert.deepEqual(reached, [], 'no request may go to a private address');
  assert.ok(
    sent.some((u) => u.startsWith('https://hop.example/')),
    'the public redirect hop is still followed',
  );
  const note = report.categories.flatMap((c) => c.passed).find((p) => /Skipped .* private or local/.test(p));
  assert.ok(note, 'the report says requests were skipped');
});

test('a public site that redirects straight to a private address is not scanned', async () => {
  const fakeFetch = (async () =>
    new Response(null, { status: 301, headers: { location: 'http://169.254.169.254/' } })) as unknown as typeof fetch;
  await assert.rejects(
    runLiveScan('https://public-site.example/', {
      fetch: fakeFetch,
      lookup: async () => [{ address: '93.184.215.14', family: 4 }],
      skipDatabase: true,
    }),
    /redirected to 169\.254\.169\.254/,
  );
});

test('the CLI default still scans a private address you give it (your own dev server)', async () => {
  const fakeFetch = (async () =>
    new Response('<!doctype html><html><head></head><body>dev</body></html>', {
      headers: { 'content-type': 'text/html' },
    })) as unknown as typeof fetch;
  const report = await runLiveScan('http://localhost:3000/', { fetch: fakeFetch, skipDatabase: true });
  assert.equal(report.mode, 'live');
  await assert.rejects(
    runLiveScan('http://localhost:3000/', { fetch: fakeFetch, skipDatabase: true, allowPrivateTarget: false }),
    /Only public sites/,
  );
});
