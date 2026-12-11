// Live scan of a site that looks public but points the scanner at private addresses: a script on a LAN address,
// a source map on the cloud metadata address, and redirects from the probed paths (/.env, /.git/HEAD...) to
// loopback and LAN services. fetch and DNS are replaced, so nothing leaves this process.
// Prints every private address the scanner asked for, or would have reached by following a redirect.
// Used by live.mjs scenario L15.
import { runLiveScan } from '../../dist/src/live.js';

const PUBLIC_HOST = 'public-site.example';
const METADATA = 'http://169.254.169.254/latest/meta-data/iam/security-credentials/';
const LAN_SCRIPT = 'http://10.0.0.5/app.js';
const REDIRECT_TARGETS = ['http://127.0.0.1:2375/containers/json', 'http://192.168.1.1/admin', 'http://[::1]:8080/'];

const page = `<!doctype html><html><head><script src="${LAN_SCRIPT}"></script><script src="/app.js"></script></head><body>hi</body></html>`;
const reached = [];
let redirects = 0;

const fakeFetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.hostname !== PUBLIC_HOST) {
    reached.push(url.href);
    return new Response('internal data', { status: 200, headers: { 'content-type': 'text/plain' } });
  }
  if (url.pathname === '/') return new Response(page, { headers: { 'content-type': 'text/html' } });
  if (url.pathname === '/app.js') {
    return new Response(`console.log(1);\n//# sourceMappingURL=${METADATA}`, {
      headers: { 'content-type': 'application/javascript' },
    });
  }
  // Every other path on the public site redirects to a private address.
  const target = REDIRECT_TARGETS[redirects++ % REDIRECT_TARGETS.length];
  if (init?.redirect === 'manual') return new Response(null, { status: 302, headers: { location: target } });
  // With redirect: 'follow', the real fetch would go there by itself.
  reached.push(`${target} (by following a redirect)`);
  return new Response('internal data', { status: 200, headers: { 'content-type': 'text/plain' } });
};

// The public host resolves to a public address; everything else resolves as written.
const fakeLookup = async (host) => [{ address: host === PUBLIC_HOST ? '93.184.215.14' : host, family: 4 }];

let error = null;
try {
  await runLiveScan(`https://${PUBLIC_HOST}/`, { fetch: fakeFetch, lookup: fakeLookup, skipDatabase: true });
} catch (e) {
  error = e.message;
}
console.log(JSON.stringify({ reached: [...new Set(reached)], error }));
