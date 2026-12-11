// Scenarios 18-20: MCP server, GitHub pull request comments, parallel scans writing the same files.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseProject, cli, fresh, put, REPO, runNode } from './lib.mjs';

const dist = (f) => `file://${join(REPO, 'dist', 'src', f).replace(/\\/g, '/')}`;
const rpc = (id, method, params) => `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;

export const entry = [
  {
    id: 'M01',
    name: 'MCP server: 100 requests at once, invalid JSON, then a scan of a project',
    smoke: true,
    budgetMs: 60_000,
    async run() {
      const dir = fresh('m01');
      baseProject(dir);
      let input = rpc(0, 'initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 't', version: '1' },
      });
      for (let i = 1; i <= 100; i++)
        input += rpc(i, 'tools/call', { name: 'scan_project', arguments: { path: dir, offline: true } });
      input += 'this is not json\n{"jsonrpc":"2.0","id":999,"method":\n\n[[[[[[[\n';
      input += rpc(1000, 'tools/call', { name: 'nope', arguments: {} });
      input += rpc(1001, 'tools/call', { name: 'scan_project', arguments: { path: 5 } });
      const res = await runNode(['mcp'], { input, timeoutMs: 180_000, cwd: dir });
      const replies = res.stdout.split('\n').filter(Boolean).length;
      return {
        ...res,
        notes: `${replies} replies to 105 lines (100 full scans started at once); peak ${res.peakMb} MB`,
        pass: !res.timedOut && replies >= 100,
      };
    },
  },
  {
    id: 'M02',
    name: 'MCP server: one 64 MB request line',
    budgetMs: 30_000,
    async run() {
      const big = `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"scan_project","arguments":{"path":"${'a'.repeat(64 * 1024 * 1024)}"}}}\n`;
      const res = await runNode(['mcp'], { input: big, timeoutMs: 90_000 });
      return {
        ...res,
        notes: `peak ${res.peakMb} MB for a 64 MB line`,
        pass: !res.timedOut && (res.peakMb ?? 0) < 1000,
      };
    },
  },
  {
    id: 'M03',
    name: 'MCP server: scan_project outside the working folder, scan_url to localhost and private ranges',
    smoke: true,
    security: true,
    budgetMs: 60_000,
    async run() {
      // What does the server accept? The live scan's transport (node:http and node:https) and fetch are stubbed and
      // only literal addresses are used, so nothing leaves this machine (not even a DNS query). The last address is
      // a public one: it must still be allowed.
      const script = join(REPO, '.stress', 'm03-child.mjs');
      writeFileSync(
        script,
        `import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
const asked = [];
globalThis.fetch = async (url) => { asked.push(String(url)); throw new Error('stubbed'); };
const stubRequest = (options) => {
  asked.push(String(options?.host ?? options));
  const req = new EventEmitter();
  req.end = () => queueMicrotask(() => req.emit('error', new Error('stubbed')));
  req.destroy = () => req;
  return req;
};
http.request = stubRequest;
https.request = stubRequest;
syncBuiltinESMExports();
const { callTool } = await import(${JSON.stringify(dist('mcp.js'))});
const out = {};
const outside = process.argv[2];
const r1 = await callTool('scan_project', { path: outside, offline: true }, process.cwd());
out.outsidePath = r1.isError ? 'refused: ' + r1.content[0].text.slice(0, 60) : 'scanned';
for (const url of ['http://localhost:3000', 'http://foo.localhost/', 'http://127.0.0.1:8080/', 'http://127.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://0177.0.0.1/', 'http://017700000001/', 'http://0.0.0.0:3000/', 'http://169.254.169.254/latest/meta-data/', 'http://10.0.0.1/', 'http://172.16.0.1/', 'http://192.168.1.1/', 'http://100.64.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://[fd00::1]/', 'http://[fe80::1]/', 'file:///etc/passwd', 'ftp://example.com', 'http://93.184.215.14/']) {
  const before = asked.length;
  const r = await callTool('scan_url', { url }, process.cwd());
  out[url] = asked.length > before ? 'connection attempted' : 'refused: ' + (r.content?.[0]?.text ?? '').slice(0, 70);
}
console.log(JSON.stringify(out));
`,
      );
      const outsideDir = fresh('m03-outside');
      baseProject(outsideDir);
      const cwdDir = fresh('m03-cwd');
      baseProject(cwdDir);
      const res = await runNode([outsideDir], { script, cwd: cwdDir, timeoutMs: 90_000 });
      let table = {};
      try {
        table = JSON.parse(res.stdout.trim().split('\n').pop());
      } catch {
        // reported below
      }
      const lines = Object.entries(table).map(([k, v]) => `${k} -> ${v}`);
      const publicUrl = 'http://93.184.215.14/';
      const privateAttempted = Object.entries(table).filter(
        ([k, v]) => k !== 'outsidePath' && k !== publicUrl && v === 'connection attempted',
      );
      return {
        ...res,
        notes: `${lines.join('\n') || res.stderr.slice(0, 200)}`,
        pass:
          !res.timedOut && lines.length > 0 && !privateAttempted.length && table[publicUrl] === 'connection attempted',
      };
    },
  },
  {
    id: 'G01',
    name: 'pull request comments: 5,000 changed files, a finding on every line (short and very long paths)',
    smoke: true,
    budgetMs: 60_000,
    async run() {
      const { runDoctor } = await import(dist('index.js'));
      const { postPrFeedback } = await import(dist('github.js'));
      const dir = fresh('g01');
      baseProject(dir);
      const base = await runDoctor(dir, { offline: true });
      const notes = [];
      let pass = true;
      let wall = 0;
      for (const [label, pathLen] of [
        ['normal paths', 40],
        ['very long paths', 480],
      ]) {
        const makePath = (i) => `${'d'.repeat(Math.max(1, pathLen - 40))}/f${i}.ts`.slice(-pathLen);
        const findings = Array.from({ length: 5000 }, (_, i) => ({
          id: i % 2 ? 'stripe-live-key' : 'env-committed',
          severity: i % 3 ? 'critical' : 'warning',
          title: `${makePath(i)} is saved in git and has a rather long descriptive title ${'x'.repeat(120)}`,
          why: 'Because it is. '.repeat(30),
          location: { file: makePath(i), line: 1 },
          fixPrompt: 'Fix it. '.repeat(100),
        }));
        const report = { ...base, categories: [{ ...base.categories[0], findings }] };
        const files = Array.from({ length: 5000 }, (_, i) => ({
          filename: makePath(i),
          status: 'added',
          patch: '@@ -0,0 +1,1 @@\n+x',
        }));
        const posts = [];
        const fakeFetch = async (url, init) => {
          const u = new URL(url);
          const json = (b, status = 200) =>
            new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
          if (init.method === 'GET' && u.pathname.endsWith('/files')) {
            const page = Number(u.searchParams.get('page'));
            return json(files.slice((page - 1) * 100, page * 100));
          }
          if (init.method === 'GET') return json([]);
          posts.push({ method: init.method, path: u.pathname, body: JSON.parse(init.body) });
          return json({ html_url: 'http://127.0.0.1/c/1' });
        };
        const ctx = {
          apiUrl: 'http://127.0.0.1:1',
          serverUrl: 'http://127.0.0.1:1',
          repo: 'o/r',
          number: 1,
          headSha: 'a'.repeat(40),
          token: 't',
          prefix: '',
        };
        const t0 = Date.now();
        const result = await postPrFeedback(report, ctx, fakeFetch);
        wall += Date.now() - t0;
        const review = posts.find((p) => p.path.endsWith('/reviews'));
        const summary = posts.find((p) => p.path.includes('/issues/'));
        const inline = review?.body.comments.length ?? 0;
        const longest = Math.max(...(review?.body.comments ?? []).map((c) => c.body.length), 0);
        const summaryLen = summary?.body.body.length ?? 0;
        const ok = inline <= 20 && summaryLen <= 65_536 && longest <= 65_536;
        pass = pass && ok;
        notes.push(
          `${label}: inline comments ${inline} (cap 20), longest inline ${longest} chars, summary ${summaryLen} chars (GitHub limit 65,536)${summaryLen > 65_536 ? ' OVER THE LIMIT: GitHub would answer 422 and no summary is posted' : ''}, posted=${result.posted}`,
        );
      }
      return { wallMs: wall, peakMb: null, exitCode: 0, timedOut: false, notes: notes.join('\n'), pass };
    },
  },
  {
    id: 'P01',
    name: '5 scans at once on one project, all writing LAUNCH_FIXES.md and the baseline; a reader polls the files',
    smoke: true,
    budgetMs: 120_000,
    async run() {
      const dir = fresh('p01');
      baseProject(dir);
      for (let i = 0; i < 30; i++)
        put(dir, `src/k${i}.ts`, `const key${i} = "sk_live_${'aB3dE5fG7hJ9kL1mN3pQ5rS7'}${i}";\n`);
      const baseline = join(dir, '.launchdoctor-baseline.json');
      const fixes = join(dir, 'LAUNCH_FIXES.md');
      let torn = 0;
      let reads = 0;
      let stop = false;
      const poller = (async () => {
        while (!stop) {
          for (const f of [baseline, fixes]) {
            try {
              const text = readFileSync(f, 'utf8');
              reads++;
              if (f === baseline) JSON.parse(text);
              else if (text.length < 50) torn++;
            } catch (e) {
              if (e instanceof SyntaxError) torn++;
            }
          }
          await new Promise((r) => setImmediate(r));
        }
      })();
      const t0 = Date.now();
      let crashed = 0;
      for (let round = 0; round < 6; round++) {
        const runs = await Promise.all(
          Array.from({ length: 5 }, (_, i) =>
            cli([dir, '--offline', ...(i % 2 ? ['--update-baseline'] : [])], { timeoutMs: 120_000 }).then((r) => {
              if (r.exitCode === 2 || r.timedOut || /EBUSY|EPERM|EACCES|Error:/.test(r.stderr)) crashed++;
              return r;
            }),
          ),
        );
        void runs;
      }
      stop = true;
      await poller;
      let valid = true;
      try {
        if (existsSync(baseline)) JSON.parse(readFileSync(baseline, 'utf8'));
      } catch {
        valid = false;
      }
      return {
        wallMs: Date.now() - t0,
        peakMb: null,
        exitCode: 0,
        timedOut: false,
        notes: `30 scans (6 rounds of 5 in parallel); crashed/errored: ${crashed}; reads of the files while writing: ${reads}, torn/partial reads: ${torn}; baseline valid at the end: ${valid}`,
        pass: crashed === 0 && valid && torn === 0,
      };
    },
  },
];
