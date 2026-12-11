// Scenarios 16-17: `scan <url>` against hostile fake servers. Everything binds to 127.0.0.1 only.
import { createServer as netServer } from 'node:net';
import { createServer } from 'node:http';
import { createGzip } from 'node:zlib';
import { join } from 'node:path';
import { REPO, runNode } from './lib.mjs';

/** Start a server on a free 127.0.0.1 port. `log` collects every request that arrives. */
async function serve(handler) {
  const log = { requests: [], sockets: 0 };
  const server = createServer((req, res) => {
    log.requests.push({ method: req.method, url: req.url, host: req.headers.host });
    handler(req, res, log);
  });
  server.on('connection', (s) => {
    log.sockets++;
    s.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    port,
    url: `http://127.0.0.1:${port}/`,
    log,
    close: () => {
      server.closeAllConnections?.();
      server.close();
    },
  };
}

const SCAN_ARGS = (url) => ['scan', url, '--no-file', '--no-db'];

async function scanServer(handler, { timeoutMs = 150_000, args } = {}) {
  const srv = await serve(handler);
  try {
    const res = await runNode(args ? args(srv.url) : SCAN_ARGS(srv.url), { timeoutMs });
    const methods = [...new Set(srv.log.requests.map((r) => r.method))];
    return { res, srv, methods, count: srv.log.requests.length };
  } finally {
    srv.close();
  }
}

const HOME = (extra = '') => `<!doctype html><html><head><title>t</title>${extra}</head><body>hello</body></html>`;
const html = (res, body, status = 200) => {
  res.writeHead(status, { 'content-type': 'text/html' });
  res.end(body);
};

function notFound(res) {
  res.writeHead(404);
  res.end('no');
}

function result(r, notes, pass) {
  return { ...r.res, notes, pass: !r.res.timedOut && pass };
}

const scenarios = [
  {
    id: 'L01',
    name: 'server that accepts connections and never answers',
    smoke: true,
    budgetMs: 30_000,
    async run() {
      const r = await scanServer(() => {});
      return result(
        r,
        `requests received: ${r.count}; stderr: ${r.res.stderr.trim().slice(0, 100)}`,
        r.res.wallMs < 30_000,
      );
    },
  },
  {
    id: 'L02',
    name: 'server that sends one byte every 9 seconds (under the 10 s per-request limit each time)',
    budgetMs: 40_000,
    async run() {
      const r = await scanServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        const t = setInterval(() => res.write('x'), 9000);
        res.on('close', () => clearInterval(t));
      });
      return result(r, `requests received: ${r.count}`, r.res.wallMs < 40_000);
    },
  },
  {
    id: 'L03',
    name: 'server that sends an endless body (fast)',
    smoke: true,
    budgetMs: 30_000,
    async run() {
      const chunk = Buffer.alloc(64 * 1024, 'a');
      const r = await scanServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html' });
        const pump = () => {
          while (res.write(chunk)) {
            // keep writing until the socket pushes back
          }
        };
        res.on('drain', pump);
        res.on('close', () => res.removeListener('drain', pump));
        pump();
      });
      return result(r, `requests received: ${r.count}`, r.res.wallMs < 30_000 && (r.res.peakMb ?? 0) < 400);
    },
  },
  {
    id: 'L04',
    name: 'gzip bomb (endless zeros, compressed on the fly)',
    smoke: true,
    budgetMs: 30_000,
    async run() {
      const zeros = Buffer.alloc(1 << 20);
      const r = await scanServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        const gz = createGzip();
        gz.pipe(res);
        let stop = false;
        res.on('close', () => {
          stop = true;
          gz.destroy();
        });
        const pump = () => {
          while (!stop && gz.write(zeros)) {
            // until backpressure
          }
          if (!stop) gz.once('drain', pump);
        };
        pump();
      });
      return result(
        r,
        `requests received: ${r.count}; peak ${r.res.peakMb} MB`,
        r.res.wallMs < 30_000 && (r.res.peakMb ?? 0) < 600,
      );
    },
  },
  {
    id: 'L05',
    name: 'a 10 MB single response header',
    smoke: true,
    budgetMs: 30_000,
    async run() {
      const sockets = new Set();
      const server = netServer((s) => {
        sockets.add(s);
        s.on('error', () => {});
        s.once('data', () =>
          s.write(
            `HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nX-Big: ${'a'.repeat(10 * 1024 * 1024)}\r\n\r\n${HOME()}`,
          ),
        );
      });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const url = `http://127.0.0.1:${server.address().port}/`;
      const res = await runNode(SCAN_ARGS(url), { timeoutMs: 90_000 });
      for (const s of sockets) s.destroy();
      server.close();
      return {
        ...res,
        notes: `exit ${res.exitCode}; stderr: ${res.stderr.trim().slice(0, 100)}`,
        pass: !res.timedOut && (res.peakMb ?? 0) < 600,
      };
    },
  },
  {
    id: 'L06',
    name: '1,000 script tags (requests must stay near the documented number); every request a GET',
    smoke: true,
    budgetMs: 30_000,
    async run() {
      const tags = Array.from({ length: 1000 }, (_, i) => `<script src="/s${i}.js"></script>`).join('');
      const r = await scanServer((req, res) => (req.url === '/' ? html(res, HOME(tags)) : notFound(res)));
      const scripts = r.srv.log.requests.filter((q) => /^\/s\d+\.js/.test(q.url)).length;
      return result(
        r,
        `total requests: ${r.count} (documented: at most ~90), script fetches: ${scripts}, methods: ${r.methods.join(',')}`,
        r.count <= 90 && r.methods.every((m) => m === 'GET'),
      );
    },
  },
  {
    id: 'L07',
    name: 'redirect loop',
    smoke: true,
    budgetMs: 30_000,
    async run() {
      const r = await scanServer((_req, res) => {
        res.writeHead(302, { location: `/r${Math.random().toString(36).slice(2)}` });
        res.end();
      });
      return result(r, `requests received: ${r.count}; stderr: ${r.res.stderr.trim().slice(0, 100)}`, r.count <= 90);
    },
  },
  {
    id: 'L08',
    name: 'redirects to file:// and to another host',
    smoke: true,
    budgetMs: 30_000,
    async run() {
      const other = await serve((_req, res) => html(res, HOME()));
      try {
        const a = await scanServer((_req, res) => {
          res.writeHead(302, { location: 'file:///etc/passwd' });
          res.end();
        });
        const b = await scanServer((_req, res) => {
          res.writeHead(302, { location: `http://localhost:${other.port}/secret` });
          res.end();
        });
        const followed = other.log.requests.length;
        const wall = a.res.wallMs + b.res.wallMs;
        return {
          wallMs: wall,
          peakMb: Math.max(a.res.peakMb ?? 0, b.res.peakMb ?? 0) || null,
          exitCode: b.res.exitCode,
          timedOut: a.res.timedOut || b.res.timedOut,
          notes: `file:// redirect: ${a.res.stderr.trim().slice(0, 80) || 'exit ' + a.res.exitCode}; redirect to a different host:port was followed ${followed} time(s) (a deployed scan follows redirects to any host; documented?)`,
          pass: !a.res.timedOut && !b.res.timedOut,
        };
      } finally {
        other.close();
      }
    },
  },
  {
    id: 'L09',
    name: 'page that links to 10,000 internal URLs (must not crawl)',
    smoke: true,
    budgetMs: 30_000,
    async run() {
      const links = Array.from({ length: 10_000 }, (_, i) => `<a href="/p${i}">p${i}</a>`).join('');
      const r = await scanServer((req, res) =>
        req.url === '/' ? html(res, HOME(`</head><body>${links}`)) : notFound(res),
      );
      const crawled = r.srv.log.requests.filter((q) => /^\/p\d+$/.test(q.url)).length;
      return result(
        r,
        `total requests: ${r.count}, link fetches: ${crawled}, methods: ${r.methods.join(',')}`,
        crawled === 0 && r.methods.every((m) => m === 'GET'),
      );
    },
  },
  {
    id: 'L10',
    name: 'invalid HTML (unclosed tags, 5 MB of "<script src=")',
    budgetMs: 30_000,
    async run() {
      const r = await scanServer((_req, res) =>
        html(res, `<html><script src=${'<script src="'.repeat(200_000)}<meta ${'a='.repeat(1_000_000)}`),
      );
      return result(r, `requests: ${r.count}`, true);
    },
  },
  {
    id: 'L11',
    name: 'source map of 50 MB, referenced from the page script',
    budgetMs: 30_000,
    async run() {
      const big = Buffer.alloc(50 * 1024 * 1024, 'a');
      const r = await scanServer((req, res) => {
        if (req.url === '/') return html(res, HOME('<script src="/app.js"></script>'));
        if (req.url === '/app.js') {
          res.writeHead(200, { 'content-type': 'application/javascript' });
          return res.end('console.log(1);\n//# sourceMappingURL=app.js.map');
        }
        if (req.url.endsWith('.map')) {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(big);
        }
        res.writeHead(404);
        res.end();
      });
      return result(r, `requests: ${r.count}, peak ${r.res.peakMb} MB`, (r.res.peakMb ?? 0) < 400);
    },
  },
  {
    id: 'L12',
    name: 'fake Supabase returning huge and endless JSON (URL rewritten to 127.0.0.1 inside the scanner)',
    budgetMs: 60_000,
    async run() {
      const chunk = Buffer.from(`${JSON.stringify({ id: 1, email: 'a@b.co', body: 'x'.repeat(2000) })},`);
      const srv = await serve((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('[');
        const pump = () => {
          while (res.write(chunk)) {
            // until backpressure
          }
        };
        res.on('drain', pump);
        res.on('close', () => res.removeListener('drain', pump));
        pump();
      });
      try {
        const res = await runNode([srv.url], {
          script: join(REPO, 'scripts', 'stress', 'live-supabase-child.mjs'),
          timeoutMs: 120_000,
        });
        const methods = [...new Set(srv.log.requests.map((r) => r.method))];
        return {
          ...res,
          notes: `requests to the fake Supabase: ${srv.log.requests.length}, methods: ${methods.join(',')}; ${res.stdout.trim().slice(0, 120)}`,
          pass: !res.timedOut && (res.peakMb ?? 0) < 500 && methods.every((m) => m === 'GET'),
        };
      } finally {
        srv.close();
      }
    },
  },
  {
    id: 'L13',
    name: 'ordinary small site: request count and methods',
    smoke: true,
    budgetMs: 30_000,
    async run() {
      const r = await scanServer((req, res) =>
        req.url === '/' ? html(res, HOME('<script src="/a.js"></script>')) : notFound(res),
      );
      return result(
        r,
        `requests: ${r.count} (documented: a few dozen, at most ~90), methods: ${r.methods.join(',')}`,
        r.count <= 90 && r.methods.every((m) => m === 'GET'),
      );
    },
  },
  {
    id: 'L15',
    name: 'a public site that points the scanner at private addresses (script src, source map, redirects)',
    smoke: true,
    budgetMs: 30_000,
    async run() {
      const res = await runNode([], {
        script: join(REPO, 'scripts', 'stress', 'live-private-child.mjs'),
        timeoutMs: 60_000,
      });
      let out = { reached: [], error: null };
      try {
        out = JSON.parse(res.stdout.trim().split('\n').pop());
      } catch {
        // reported below
      }
      const notes = out.reached.length
        ? `private addresses reached: ${out.reached.join(', ')}`
        : `no private address reached${out.error ? ` (scan error: ${out.error})` : ''}${res.stderr.trim() ? `; stderr: ${res.stderr.trim().slice(0, 120)}` : ''}`;
      return { ...res, notes, pass: !res.timedOut && res.exitCode === 0 && out.reached.length === 0 };
    },
  },
];

/** Every scenario here sends a scan at a hostile or misleading server, so all of them are security scenarios. */
export const live = scenarios.map((s) => ({ ...s, security: true }));
