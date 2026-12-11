import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import type { Report } from '../src/types.js';
import { hasGit, makeProject, makeRepo } from './helpers.js';

// The 7 false alarms measured in docs/accuracy.md (0.4.7), each with the case that must stay a finding. Every test
// fails on 0.4.7.

type Files = Record<string, string>;
const NEXT = (files: Files = {}, deps: Record<string, string> = {}): Files => ({
  'package.json': JSON.stringify({ name: 'app', dependencies: { next: '^16.0.0', react: '^19.0.0', ...deps } }),
  'app/page.tsx': 'export default function P() { return <main>Hi</main>; }\n',
  ...files,
});
const scan = (dir: string) => runDoctor(dir, { offline: true, useGit: hasGit() });
const of = (r: Report, id: string) => r.categories.flatMap((c) => c.findings).filter((f) => f.id === id);
// Stripe's sample test key from its own documentation, built at run time so the key is not in this file.
const STRIPE_SAMPLE = ['sk', 'test', 'BQokikJOvBiI2HlWgH4olfQ2'].join('_');

test('jwt-not-verified: decoding a token the server stored itself is not flagged; one from the request still is', async () => {
  const api = (body: string): Files => ({
    'package.json': JSON.stringify({ name: 'api', dependencies: { express: '^5', jsonwebtoken: '^9' } }),
    'routes/users.ts': `import { decode } from 'jsonwebtoken';\nimport { tokenOf } from '../lib/store';\n${body}`,
  });
  const stored = await scan(
    makeProject(
      api(
        'export function lastLogin(user) {\n  const t = tokenOf(user);\n  return decode(t, { json: true })?.iat;\n}\n',
      ),
    ),
  );
  assert.deepEqual(of(stored, 'jwt-not-verified'), []);
  const fromRequest = await scan(
    makeProject(
      api(
        "export function me(req, res) {\n  const t = req.headers.authorization.split(' ')[1];\n  res.json(decode(t));\n}\n",
      ),
    ),
  );
  assert.equal(of(fromRequest, 'jwt-not-verified').length, 1);
});

test('hardcoded-localhost: a URL being replaced, compared or used as an overridden default is not a call', async () => {
  const quiet = await scan(
    makeProject(
      NEXT({
        'lib/setup.ts':
          "export function fix(f: string, base: string) { return replaceInFile(f, 'http://localhost:3000', base); }\nexport const isLocal = (u: string) => u === 'http://localhost:3000';\n",
        'components/Email.tsx':
          "export const Email = ({\n  assetBaseUrl = 'http://localhost:3002',\n}: { assetBaseUrl?: string }) => <img src={assetBaseUrl + '/logo.png'} />;\n",
        'src/environments/environment.ts':
          "export const environment = { production: false, host: 'http://localhost:4200' };\n",
      }),
    ),
  );
  assert.deepEqual(of(quiet, 'hardcoded-localhost'), []);
  // Real uses stay findings: a link, an assignment, a call.
  for (const code of [
    'export const Docs = () => <a\n  href="http://localhost:8000/docs"\n>Docs</a>;\n',
    "export function go() {\n  const domain_url = 'http://127.0.0.1:5000/';\n  return fetch(domain_url);\n}\n",
    "export const load = () => fetch('http://localhost:3000/api/items');\n",
  ]) {
    const r = await scan(makeProject(NEXT({ 'app/real.tsx': code })));
    assert.equal(of(r, 'hardcoded-localhost').length, 1, code);
  }
});

test('no-description: a description set through a variable or the shorthand counts', async () => {
  for (const layout of [
    "const description = 'Notes for busy teams';\nexport const metadata = { title: 'Acme', description: description };\n",
    "const description = 'Notes for busy teams';\nexport const metadata = { title: 'Acme', description };\n",
  ]) {
    const r = await scan(makeProject(NEXT({ 'app/layout.tsx': layout })));
    assert.deepEqual(of(r, 'no-description'), [], layout);
  }
  const none = await scan(makeProject(NEXT({ 'app/layout.tsx': "export const metadata = { title: 'Acme' };\n" })));
  assert.equal(of(none, 'no-description').length, 1);
});

test("stripe-test-key: Stripe's published sample key is not reported; another test key still is", async () => {
  const sample = await scan(makeProject(NEXT({ '.env.example': `STRIPE_SECRET_KEY=${STRIPE_SAMPLE}\n` })));
  assert.deepEqual(of(sample, 'stripe-test-key'), []);
  const other = ['sk', 'test', 'Zq9Xw2Lr7Tb4Nm8Kp3Vh6Yd1'].join('_');
  const real = await scan(makeProject(NEXT({ 'lib/pay.ts': `export const key = "${other}";\n` })));
  assert.equal(of(real, 'stripe-test-key').length, 1);
});

test("env-committed: a committed .env whose only key is Stripe's published sample is a warning, not critical", {
  skip: !hasGit(),
}, async () => {
  const dir = makeRepo(NEXT({ '.env': `STRIPE_SECRET_KEY=${STRIPE_SAMPLE}\nSITE_URL=https://acme.app\n` }));
  // makeRepo commits every file, .env included (there is no .gitignore).
  const [f] = of(await scan(dir), 'env-committed');
  assert.equal(f?.severity, 'warning');
});

test('no-social-preview: og:image in a Pug template counts', async () => {
  const express = (head: string): Files => ({
    'package.json': JSON.stringify({ name: 'site', dependencies: { express: '^5', pug: '^3' } }),
    'app.js':
      "const express = require('express');\nconst app = express();\napp.set('view engine', 'pug');\napp.get('/', (req, res) => res.render('home'));\napp.listen(3000);\n",
    // A static page makes it a web app, as in hackathon-starter; it has no og:image of its own.
    'public/index.html': '<!doctype html><html><head><title>Acme</title></head><body></body></html>',
    'views/home.pug': `doctype html\nhtml\n  head\n    title Acme\n${head}  body\n    h1 Hi\n`,
  });
  const withImage = await scan(
    makeProject(express("    meta(property='og:image', content='https://acme.app/og.png')\n")),
  );
  assert.deepEqual(of(withImage, 'no-social-preview'), []);
  const without = await scan(makeProject(express('')));
  assert.equal(of(without, 'no-social-preview').length, 1);
});
