import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isWeakSecretValue } from '../src/checks/secrets.js';
import { runDoctor } from '../src/index.js';
import { makeProject } from './helpers.js';

// 0.4.14: guessable secrets (supersecretkey, changeme, keyboard cat...). Critical only when the value signs tokens or
// sessions in server code; a warning in a Compose file; never in tests, docs, examples or templates.

const pkg = (deps: Record<string, string>) => JSON.stringify({ name: 'x', dependencies: deps });
const run = async (files: Record<string, string>) => {
  const r = await runDoctor(makeProject(files), { offline: true });
  return r.categories
    .flatMap((c) => c.findings)
    .filter((f) => f.id === 'hardcoded-fallback-secret' || f.id === 'weak-secret-value');
};
const express = pkg({ express: '4', jsonwebtoken: '9' });

test('the wordlist', () => {
  for (const w of [
    'supersecretkey',
    'super-secret-key',
    'SuperSecretJWT',
    'changeme',
    'keyboard cat',
    'password123',
    'secret',
    'your-secret-key',
    'mysecretkey2024',
  ])
    assert.ok(isWeakSecretValue(w), w);
  for (const w of [
    'f3a9c1d27b8e4a60b5d1c9e2',
    'pk_live_abc',
    'correct horse battery staple long phrase here',
    'a'.repeat(64),
  ])
    assert.ok(!isWeakSecretValue(w), w);
});

test('a weak literal passed to jwt.sign is critical; the fixed version is quiet', async () => {
  const bad = await run({
    'package.json': express,
    'server.js':
      "const jwt = require('jsonwebtoken');\nconst t = jwt.sign({ id: 1 }, 'supersecretkey', { expiresIn: '1h' });\n",
  });
  assert.deepEqual(
    bad.map((f) => f.severity),
    ['critical'],
  );
  const good = await run({
    'package.json': express,
    'server.js':
      "const jwt = require('jsonwebtoken');\nconst t = jwt.sign({ id: 1 }, process.env.JWT_SECRET, { expiresIn: '1h' });\n",
  });
  assert.deepEqual(good, []);
});

test('a weak fallback is a warning, and the text says it only matters if the variable is unset in production', async () => {
  const signs = await run({
    'package.json': express,
    'auth.js':
      "const jwt = require('jsonwebtoken');\nconst JWT_SECRET = process.env.JWT_SECRET || 'changeme';\nexports.make = (u) => jwt.sign(u, JWT_SECRET);\n",
  });
  assert.deepEqual(
    signs.map((f) => f.severity),
    ['warning'],
  );
  assert.match(signs[0]!.why, /only exploitable if JWT_SECRET is not set in production/);
  assert.match(signs[0]!.why, /If it is set, the fallback is never used/);
  // The same value handed straight to the signing call is critical.
  const direct = await run({
    'package.json': express,
    'auth.js': "const jwt = require('jsonwebtoken');\nexports.make = (u) => jwt.sign(u, 'changeme');\n",
  });
  assert.deepEqual(
    direct.map((f) => f.severity),
    ['critical'],
  );
  assert.match(direct[0]!.why, /written straight into the call that signs/);
  const idle = await run({
    'package.json': express,
    'config.js': "module.exports = { SESSION_SECRET: process.env.SESSION_SECRET || 'changeme' };\n",
  });
  assert.deepEqual(
    idle.map((f) => f.severity),
    ['warning'],
  );
});

test('a weak admin password or API key fallback in a file that also signs tokens stays a warning', async () => {
  const r = await run({
    'package.json': express,
    'auth.js':
      "const jwt = require('jsonwebtoken');\nconst ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'adminpassword';\nconst API_KEY = process.env.DEFAULT_ADMIN_API_KEY || 'supersecretapikey';\nexports.t = (u) => jwt.sign(u, process.env.JWT_SECRET);\n",
  });
  assert.ok(r.length > 0 && r.every((f) => f.severity === 'warning'), JSON.stringify(r.map((f) => f.severity)));
});

test('express-session with "keyboard cat" and Python jwt.encode with "secret" are critical', async () => {
  const js = await run({
    'package.json': pkg({ express: '4', 'express-session': '1' }),
    'app.js':
      "const session = require('express-session');\napp.use(session({ secret: 'keyboard cat', resave: false }));\n",
  });
  assert.deepEqual(
    js.map((f) => f.severity),
    ['critical'],
  );
  const py = await run({
    'requirements.txt': 'flask\npyjwt\n',
    'app.py': 'import jwt\ntoken = jwt.encode({"sub": 1}, "secret", algorithm="HS256")\n',
  });
  assert.deepEqual(
    py.map((f) => f.severity),
    ['critical'],
  );
});

test('tests, docs, examples and templates are never reported', async () => {
  const code = "const jwt = require('jsonwebtoken');\nconst t = jwt.sign({ id: 1 }, 'supersecretkey');\n";
  const r = await run({
    'package.json': express,
    'src/auth.test.js': code,
    'examples/basic/server.js': code,
    'docs/jwt.md': 'Use `jwt.sign(payload, "supersecretkey")` in your app.\n',
    '.env.example': 'JWT_SECRET=supersecretkey\n',
    'index.js': 'console.log("hi");\n',
  });
  assert.deepEqual(r, []);
});

test('a weak secret in docker-compose is a warning; a variable reference or a docs copy is not', async () => {
  const compose = 'services:\n  api:\n    environment:\n      JWT_SECRET: supersecretjwt\n      NODE_ENV: production\n';
  const bad = await run({ 'package.json': express, 'index.js': 'console.log(1);\n', 'docker-compose.yml': compose });
  assert.deepEqual(
    bad.map((f) => `${f.id}:${f.severity}`),
    ['weak-secret-value:warning'],
  );
  const good = await run({
    'package.json': express,
    'index.js': 'console.log(1);\n',
    'docker-compose.yml': 'services:\n  api:\n    environment:\n      JWT_SECRET: ${JWT_SECRET}\n',
  });
  assert.deepEqual(good, []);
  const dbPassword = await run({
    'package.json': express,
    'index.js': 'console.log(1);\n',
    'docker-compose.yml': 'services:\n  db:\n    environment:\n      MYSQL_PASSWORD: password\n',
  });
  assert.deepEqual(dbPassword, [], 'database passwords are a different rule');
  const local = await run({
    'package.json': express,
    'index.js': 'console.log(1);\n',
    'docker/development/compose.yml': compose,
  });
  assert.deepEqual(local, []);
  const docs = await run({
    'package.json': express,
    'index.js': 'console.log(1);\n',
    'docs/docker-compose.yml': compose,
  });
  assert.deepEqual(docs, []);
});

const inServer = (code: string) => run({ 'package.json': express, 'server.js': code });
const LIB = "const jwt = require('jsonwebtoken');\n";

test('code that signs no token is not reported, even beside jsonwebtoken', async () => {
  for (const code of [
    "const argon2 = require('argon2');\nexports.f = (h) => argon2.verify(h, 'password123');\n",
    "const b = new TextEncoder().encode('test');\n",
    "mock.verify(x, 'secret');\n",
    "const field = { type: 'password', secret: 'default' };\njwt.verify(t, process.env.JWT_SECRET);\n",
    "const o = { clientId: 'a', secret: 'changeme' };\n",
    "jwt.verify(token, 'secret');\n",
    "queue.session({ secret: 'changeme' });\n",
    "jwt.sign({ note: 'secret' }, process.env.JWT_SECRET);\n",
  ])
    assert.deepEqual(await inServer(LIB + code), [], code);
});

test('a weak literal in a real signing call is critical', async () => {
  for (const code of [
    `${LIB}jwt.sign(\n  { user: { id: 1 } },\n  'secret',\n);\n`,
    "new SignJWT({ a: 1 }).setProtectedHeader({ alg: 'HS256' }).sign(new TextEncoder().encode('secret'));\n",
    "fastify.register(require('@fastify/jwt'), { secret: 'supersecret' });\n",
    "fastify.register(jwt, { secret: 'supersecret' });\n",
    "app.use(expressjwt({ secret: 'secret', algorithms: ['HS256'] }));\n",
    "JwtModule.register({ secret: 'secretKey' });\n",
    "passport.use(new JwtStrategy({ secretOrKey: 'secret' }, done));\n",
    "const auth = require('express-jwt');\napp.use(auth({ secret: 'secret' }));\n",
    "import { jwt } from 'hono/jwt';\napp.use('/api/*', jwt({ secret: 'supersecretkey' }));\n",
    "const jwtLib = require('jsonwebtoken');\njwtLib.sign({ a: 1 }, 'secret');\n",
    "require('jsonwebtoken').sign({ a: 1 }, 'secret');\n",
    "const sess = require('express-session');\napp.use(sess({ secret: 'keyboard cat' }));\n",
    "app.use(require('express-session')({ secret: 'keyboard cat' }));\n",
    "import cookieSession from 'cookie-session';\napp.use(cookieSession({ keys: ['secret'] }));\n",
    "const cookieParser = require('cookie-parser');\napp.use(cookieParser('secret'));\n",
  ])
    assert.deepEqual(
      (await inServer(code)).map((f) => f.severity),
      ['critical'],
      code,
    );
});

test('a weak fallback inside a signing call stays a warning or unreported, never critical', async () => {
  const r = await inServer(`${LIB}jwt.sign({ a: 1 }, process.env.JWT_SECRET || 'secret');\n`);
  assert.deepEqual(
    r.map((f) => f.severity),
    ['warning'],
  );
});
