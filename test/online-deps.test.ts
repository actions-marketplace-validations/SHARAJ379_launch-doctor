import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseVersion, lockVersions } from '../src/deps-online.js';
import { runDoctor } from '../src/index.js';
import { makeProject } from './helpers.js';

// 0.4.13: --online. Every test uses a fake network; nothing here talks to OSV.dev or npm.

const lock = (v: Record<string, string>) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': {},
      ...Object.fromEntries(Object.entries(v).map(([n, ver]) => [`node_modules/${n}`, { version: ver }])),
    },
  });
const app = (
  extra: Record<string, string> = {},
  deps: Record<string, string> = { express: '^4.17.1', lodash: '^4.17.0' },
) => ({
  'package.json': JSON.stringify({ name: 'secret-project-name', dependencies: deps }),
  'package-lock.json': lock({ express: '4.17.1', lodash: '4.17.11', 'unused-pkg': '1.0.0' }),
  'server.js': "const express = require('express');\nconst _ = require('lodash');\nexpress().listen(3000);\n",
  ...extra,
});

interface Call {
  url: string;
  method: string;
  body?: string;
}
function fakeNet(opts: { vulnerable?: Record<string, string[]>; missing?: string[]; down?: boolean } = {}) {
  const calls: Call[] = [];
  const fetcher = async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body as string | undefined });
    if (opts.down) throw new TypeError('fetch failed');
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (url.endsWith('/v1/querybatch')) {
      const q = JSON.parse(String(init.body)).queries as { package: { name: string } }[];
      return json(200, {
        results: q.map((x) => ({ vulns: (opts.vulnerable?.[x.package.name] ?? []).map((id) => ({ id })) })),
      });
    }
    if (url.includes('/v1/vulns/')) {
      const id = decodeURIComponent(url.split('/v1/vulns/')[1]!);
      return json(200, {
        id,
        summary: 'Prototype pollution in lodash',
        database_specific: { severity: id === 'GHSA-crit' ? 'CRITICAL' : 'HIGH' },
        affected: [
          {
            package: { name: 'lodash', ecosystem: 'npm' },
            ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.17.21' }] }],
          },
        ],
      });
    }
    const name = decodeURIComponent(url.split('registry.npmjs.org/')[1]!);
    return opts.missing?.includes(name) ? json(404, {}) : json(200, { name });
  };
  return { calls, fetcher };
}
const all = (r: Awaited<ReturnType<typeof runDoctor>>) => r.categories.flatMap((c) => c.findings);

test('default scans never touch the network for dependencies', async () => {
  const net = fakeNet({ vulnerable: { lodash: ['GHSA-x'] } });
  const r = await runDoctor(makeProject(app()), { offline: true, onlineFetch: net.fetcher });
  assert.equal(net.calls.length, 0);
  assert.ok(!r.categories.some((c) => c.id === 'dependencies'));
});

test('a vulnerable imported package is reported with the fixed version and a fix prompt', async () => {
  const net = fakeNet({ vulnerable: { lodash: ['GHSA-aaaa-bbbb-cccc'] } });
  const r = await runDoctor(makeProject(app()), { offline: true, online: true, onlineFetch: net.fetcher });
  const f = all(r).find((x) => x.id === 'dependency-vulnerable');
  assert.ok(f, JSON.stringify(all(r).map((x) => x.id)));
  assert.match(f.title, /lodash 4\.17\.11/);
  assert.match(f.why, /Fixed in 4\.17\.21/);
  assert.match(f.fixPrompt, /update lodash to 4\.17\.21/);
  assert.equal(f.severity, 'warning');
});

test('a CRITICAL-rated advisory stays a warning and says so, malware is critical, and unimported packages are never reported', async () => {
  const net = fakeNet({ vulnerable: { lodash: ['GHSA-crit'], 'unused-pkg': ['GHSA-zzz'] } });
  const files = app({}, { express: '^4.17.1', lodash: '^4.17.0', 'unused-pkg': '^1.0.0' });
  const r = await runDoctor(makeProject(files), { offline: true, online: true, onlineFetch: net.fetcher });
  const vulns = all(r).filter((x) => x.id === 'dependency-vulnerable');
  assert.deepEqual(
    vulns.map((v) => v.severity),
    ['warning'],
  );
  assert.match(vulns[0]!.why, /rated CRITICAL, but whether it affects your app depends/);
  const malware = fakeNet({ vulnerable: { lodash: ['MAL-2024-1'] } });
  const mal = await runDoctor(makeProject(app()), { offline: true, online: true, onlineFetch: malware.fetcher });
  assert.deepEqual(
    all(mal)
      .filter((x) => x.id === 'dependency-vulnerable')
      .map((v) => v.severity),
    ['critical'],
  );
  const sent = net.calls.find((c) => c.url.endsWith('/v1/querybatch'))!.body!;
  assert.ok(!sent.includes('unused-pkg'), 'a package nothing imports is not even sent');
});

test('only package names and versions are sent', async () => {
  const net = fakeNet({ vulnerable: { lodash: ['GHSA-x'] } });
  const dir = makeProject(app({ '.env': 'API_KEY=should-never-leave\n' }));
  await runDoctor(dir, { offline: true, online: true, onlineFetch: net.fetcher });
  const body = net.calls.find((c) => c.url.endsWith('/v1/querybatch'))!.body!;
  const q = JSON.parse(body) as { queries: Record<string, unknown>[] };
  for (const item of q.queries) {
    assert.deepEqual(Object.keys(item).sort(), ['package', 'version']);
    assert.deepEqual(Object.keys(item.package as object).sort(), ['ecosystem', 'name']);
  }
  const everything = JSON.stringify(net.calls);
  assert.ok(!everything.includes('secret-project-name'), 'the project name is not sent');
  assert.ok(!everything.includes('should-never-leave'));
  assert.ok(!everything.includes(dir.replace(/\\/g, '/').split('/').at(-1)!), 'no folder name');
  for (const c of net.calls) assert.match(c.url, /^https:\/\/(api\.osv\.dev|registry\.npmjs\.org)\//);
});

test('a name that does not exist on npm is flagged; scoped and workspace names are not asked about', async () => {
  const net = fakeNet({ missing: ['react-quick-toast-pro'] });
  const files = app(
    {},
    { express: '^4.17.1', 'react-quick-toast-pro': '^1.0.0', '@mycorp/private': '^1.0.0', local: 'workspace:*' },
  );
  const r = await runDoctor(makeProject(files), { offline: true, online: true, onlineFetch: net.fetcher });
  const f = all(r).filter((x) => x.id === 'dependency-not-on-npm');
  assert.deepEqual(
    f.map((x) => x.title),
    ['"react-quick-toast-pro" does not exist on npm'],
  );
  assert.ok(!net.calls.some((c) => /mycorp|local/.test(c.url)));
});

test('when the network fails the scan finishes and says the check was not done, never passed', async () => {
  const net = fakeNet({ down: true });
  const r = await runDoctor(makeProject(app()), { offline: true, online: true, onlineFetch: net.fetcher });
  const cat = r.categories.find((c) => c.id === 'dependencies')!;
  assert.equal(cat.notChecked, true);
  assert.equal(cat.grade, null);
  assert.deepEqual(cat.passed, []);
  assert.ok(cat.manual.some((m) => m.id === 'dependencies-not-checked' && /could not reach OSV\.dev/.test(m.how)));
});

test('a clean result says what was checked', async () => {
  const net = fakeNet();
  const r = await runDoctor(makeProject(app()), { offline: true, online: true, onlineFetch: net.fetcher });
  const cat = r.categories.find((c) => c.id === 'dependencies')!;
  assert.ok(cat.passed.some((p) => /No known vulnerabilities \(OSV\.dev\) in the 2 imported packages/.test(p)));
  assert.equal(cat.findings.length, 0);
});

test('baseVersion and lockVersions', () => {
  assert.equal(baseVersion('^4.17.1'), '4.17.1');
  assert.equal(baseVersion('~1.2.3-beta.1'), '1.2.3-beta.1');
  assert.equal(baseVersion('latest'), null);
  assert.equal(baseVersion('*'), null);
  assert.equal(lockVersions(JSON.parse(lock({ '@a/b': '1.0.0' }))).get('@a/b'), '1.0.0');
});
