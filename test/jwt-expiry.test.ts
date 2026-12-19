import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { category, makeProject } from './helpers.js';

// jwt-no-expiry: tokens signed with no expiry time, or verified with the expiry check switched off.

const scan = async (code: string, path = 'server/auth.ts') => {
  const r = await runDoctor(
    makeProject({
      'package.json': JSON.stringify({
        name: 'api',
        dependencies: { express: '^5', jsonwebtoken: '^9', jose: '^6' },
      }),
      [path]: code,
    }),
    { offline: true, useGit: false },
  );
  return category(r, 'access').findings.filter((f) => f.id === 'jwt-no-expiry');
};
const jwt = (line: string) =>
  `import jwt from 'jsonwebtoken';\nexport function f(user: any, token: string, options: any, payload: any) {\n  return ${line};\n}\n`;
const jose = (chain: string) =>
  `import { SignJWT } from 'jose';\nexport function f(user: any, key: any) {\n  return ${chain};\n}\n`;

test('jwt.sign with no options is a warning, on its line', async () => {
  const found = await scan(jwt('jwt.sign({ sub: user.id }, process.env.JWT_SECRET!)'));
  assert.equal(found.length, 1);
  assert.equal(found[0]!.severity, 'warning');
  assert.equal(found[0]!.location?.line, 3);
});

test('jwt.sign with options that have no expiresIn is reported', async () => {
  assert.equal((await scan(jwt("jwt.sign({ sub: user.id }, key, { algorithm: 'HS256' })"))).length, 1);
});

test('an expiry in the options or in the payload is accepted', async () => {
  for (const line of [
    "jwt.sign({ sub: user.id }, key, { expiresIn: '1h' })",
    'jwt.sign({ sub: user.id }, key, { expiresIn })',
    'jwt.sign({ sub: user.id, exp: soon() }, key)',
  ])
    assert.deepEqual(await scan(jwt(line)), [], line);
});

test('a payload or options we cannot read is not judged', async () => {
  for (const line of [
    'jwt.sign(payload, key)',
    'jwt.sign({ sub: user.id }, key, options)',
    'jwt.sign({ ...payload }, key)',
    'jwt.sign({ sub: user.id }, key, { ...options })',
  ])
    assert.deepEqual(await scan(jwt(line)), [], line);
});

test('jose without setExpirationTime is reported, with it is not', async () => {
  assert.equal(
    (await scan(jose("new SignJWT({ sub: user.id }).setProtectedHeader({ alg: 'HS256' }).sign(key)"))).length,
    1,
  );
  assert.deepEqual(
    await scan(
      jose("new SignJWT({ sub: user.id }).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('2h').sign(key)"),
    ),
    [],
  );
});

test('a jose builder that is finished in another statement is not judged', async () => {
  assert.deepEqual(await scan(jose('new SignJWT({ sub: user.id });')), []);
});

test('ignoreExpiration: true is reported', async () => {
  const found = await scan(jwt('jwt.verify(token, key, { ignoreExpiration: true })'));
  assert.equal(found.length, 1);
  assert.match(found[0]!.title, /expired/i);
});

test('sign from some other library is not judged', async () => {
  assert.deepEqual(
    await scan("import jwt from './my-signer';\nexport const f = (k: string) => jwt.sign({ sub: 1 }, k);\n"),
    [],
  );
});

test('a test file is not judged', async () => {
  assert.deepEqual(await scan(jwt('jwt.sign({ sub: user.id }, key)'), 'test/auth.test.ts'), []);
});
