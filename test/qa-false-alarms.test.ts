// False alarms from the QA report (6.1, 6.2, 6.4, 6.5, 6.6): each from a minimal copy of the pattern found.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import type { Report } from '../src/types.js';
import { fakeKey, makeProject } from './helpers.js';

const PKG = '{"name":"app","dependencies":{"next":"15","react":"19","stripe":"17","openai":"4"}}';
const scan = (files: Record<string, string>): Promise<Report> =>
  runDoctor(makeProject({ 'package.json': PKG, ...files }), { offline: true, useGit: false });
const ids = (r: Report) => r.categories.flatMap((c) => c.findings).map((f) => `${f.severity} ${f.id}`);
const leaks = (r: Report) => ids(r).filter((i) => /whsec|webhook-secret|database-password|private-key/.test(i));

const WHSEC = `whsec_${fakeKey('', 32, 5)}`;
const PRIVATE = `-----BEGIN PRIVATE KEY-----\n${fakeKey('', 64, 9)}\n-----END PRIVATE KEY-----`;
const DB_URL = `postgres://app:${fakeKey('', 20, 3)}@db.prod-host.net:5432/app`;

test('a commented-out webhook secret that is base64 of "an example" is a sample, a random one in a comment is not', async () => {
  const sample = Buffer.from('This is an example of a shorter Base64 string').toString('base64');
  const compose = `services:\n  auth:\n    environment:\n      # HOOK_SECRETS: "v1,whsec_${sample}"\n`;
  assert.deepEqual(leaks(await scan({ 'docker/docker-compose.yml': compose })), []);
  const real = `// const secret = '${WHSEC}';\nexport const x = 1;\n`;
  assert.deepEqual(leaks(await scan({ 'lib/hook.ts': real })), ['critical stripe-webhook-secret']);
});

test('a secret marked "dummy" on its own line is not reported', async () => {
  const code = `export const opts = {\n  secret: '${WHSEC}', // dummy secret\n};\n`;
  assert.deepEqual(leaks(await scan({ 'lib/opts.ts': code })), []);
});

test('a URL template is not a database password', async () => {
  const doc = `/**\n * Format:\n * postgres://[user][:password]@[host][:port]/[dbname]\n */\nexport type Cfg = string;\n`;
  assert.deepEqual(leaks(await scan({ 'lib/config.ts': doc })), []);
  assert.deepEqual(leaks(await scan({ 'lib/db.ts': `export const url = '${DB_URL}';\n` })), [
    'critical database-password',
  ]);
});

for (const path of [
  'tests/db.test.ts',
  'docs/guide.mdx',
  'examples/basic/db.ts',
  'src/__tests__/hook.ts',
  'README.md',
]) {
  test(`passwords, private keys and webhook secrets written in ${path} are samples`, async () => {
    const body = `const a = '${DB_URL}';\nconst b = '${WHSEC}';\nconst c = "${PRIVATE.replace(/\n/g, '\\n')}";\n`;
    assert.deepEqual(leaks(await scan({ [path]: body })), []);
  });
}

test('the same values in app code are still critical', async () => {
  const body = `export const a = '${DB_URL}';\nexport const b = '${WHSEC}';\nexport const c = "${PRIVATE.replace(/\n/g, '\\n')}";\n`;
  assert.deepEqual(leaks(await scan({ 'lib/secrets.ts': body })).sort(), [
    'critical database-password',
    'critical private-key',
    'critical stripe-webhook-secret',
  ]);
});

test('a .d.ts file is a description of code, not a browser calling an AI API', async () => {
  const dts = `export interface Opts { model: import('npm:openai@^4.52.5').OpenAI.Chat.ChatCompletionCreateParams }\n`;
  const r = await scan({ 'public/types/runtime.d.ts': dts });
  assert.ok(!ids(r).includes('critical ai-in-browser'), ids(r).join());
});
