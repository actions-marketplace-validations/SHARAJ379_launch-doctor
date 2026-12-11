// Live scan of a page that points at a Supabase project, with every *.supabase.co request rewritten to a
// local fake server (argv[2]). Nothing leaves 127.0.0.1. Used by live.mjs scenario L12.
import { runLiveScan } from '../../dist/src/live.js';

const local = new URL(process.argv[2]);
const ref = 'abcdefghijklmno';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const anon = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ iss: 'supabase', ref, role: 'anon', exp: 4102444800 })}.signaturesignaturesignature`;
const script = `const s=createClient("https://${ref}.supabase.co","${anon}");s.from("items").select("*");s.from("users").select("*");`;
const requests = [];

const fakeFetch = (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  requests.push(`${init?.method ?? 'GET'} ${url.hostname}`);
  if (url.hostname === '127.0.0.1' && url.port === local.port && url.pathname === '/') {
    return Promise.resolve(
      new Response(`<html><head><script src="/app.js"></script></head><body>hi</body></html>`, {
        headers: { 'content-type': 'text/html' },
      }),
    );
  }
  if (url.pathname === '/app.js')
    return Promise.resolve(new Response(script, { headers: { 'content-type': 'application/javascript' } }));
  if (url.hostname.endsWith('.supabase.co')) {
    return fetch(`${local.origin}${url.pathname}${url.search}`, init);
  }
  return Promise.resolve(new Response('no', { status: 404 }));
};

// Every host is resolved and checked before a request. The made-up project name gets a made-up public address
// instead of a DNS query, and fakeFetch sends its requests to the local server.
const lookup = async () => [{ address: '93.184.215.14', family: 4 }];
const report = await runLiveScan(local.origin, { fetch: fakeFetch, lookup });
const open = report.categories.flatMap((c) => c.findings).filter((f) => f.id === 'live-supabase-open-table').length;
console.log(
  `scan finished; open-table findings: ${open}; non-GET requests: ${requests.filter((r) => !r.startsWith('GET')).length}; total requests: ${requests.length}`,
);
