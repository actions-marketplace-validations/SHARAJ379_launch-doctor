import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { category, makeProject } from './helpers.js';

// Ways of accepting unsigned tokens that are not written as `algorithms: ['none']`.

const none = async (code: string, path = 'server/auth.ts') => {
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
  return category(r, 'access').findings.filter((f) => f.id === 'jwt-none-algorithm');
};

test("jose's UnsecuredJWT.decode is reported, on its line", async () => {
  const found = await none(`import { UnsecuredJWT } from 'jose';
export function who(token: string) {
  return UnsecuredJWT.decode(token).payload.sub;
}
`);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.severity, 'critical');
  assert.equal(found[0]!.location?.line, 3);
});

test('a list of algorithms kept in a constant is read', async () => {
  const found = await none(`import jwt from 'jsonwebtoken';
const ALLOWED = ['HS256', 'none'];
export const who = (t: string) => jwt.verify(t, key, { algorithms: ALLOWED });
`);
  assert.equal(found.length, 1);
});

test('the shorthand { algorithms } is read', async () => {
  const found = await none(`import jwt from 'jsonwebtoken';
const algorithms = ['none'] as const;
export const who = (t: string) => jwt.verify(t, key, { algorithms });
`);
  assert.equal(found.length, 1);
});

test('a constant without "none" is fine', async () => {
  assert.deepEqual(
    await none(`import jwt from 'jsonwebtoken';
const ALLOWED = ['HS256'];
export const who = (t: string) => jwt.verify(t, key, { algorithms: ALLOWED });
`),
    [],
  );
});

test('a list of algorithms to refuse is fine', async () => {
  assert.deepEqual(
    await none(`import jwt from 'jsonwebtoken';
const BLOCKED = ['none'];
export function who(t: string, alg: string) {
  if (BLOCKED.includes(alg)) throw new Error('unsigned');
  return jwt.verify(t, key, { algorithms: ['HS256'] });
}
`),
    [],
  );
});

test('UnsecuredJWT used only to create a token is fine', async () => {
  assert.deepEqual(
    await none(`import { UnsecuredJWT } from 'jose';
export const sample = () => new UnsecuredJWT({ sub: 'demo' }).encode();
`),
    [],
  );
});

test('UnsecuredJWT.decode in a comment is fine', async () => {
  assert.deepEqual(
    await none(`import { jwtVerify } from 'jose';
// never use UnsecuredJWT.decode(token) here
export const who = (t: string) => jwtVerify(t, key);
`),
    [],
  );
});
