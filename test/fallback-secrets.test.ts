import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { category, makeProject } from './helpers.js';

// 0.4.10: secrets written into the code as a fallback or a constant, and a PASS line that claims only what was checked.

const scan = async (path: string, code: string) =>
  category(
    await runDoctor(
      makeProject({ 'package.json': JSON.stringify({ name: 'app', dependencies: { express: '^5' } }), [path]: code }),
      { offline: true, useGit: false },
    ),
    'secrets',
  );
const found = async (path: string, code: string) =>
  (await scan(path, code)).findings.filter((f) => f.id === 'hardcoded-fallback-secret');

test('a literal fallback for a secret is flagged', async () => {
  for (const [path, code] of [
    ['server.js', "const s = process.env.JWT_SECRET || 'supersecret';\n"],
    ['server.js', 'const s = process.env.ADMIN_PASSWORD ?? "admin123";\n'],
    ['server.ts', "const s = process.env['SESSION_SECRET'] || `keyboard cat`;\n"],
    ['app.py', 'import os\nSECRET_KEY = os.getenv("SECRET_KEY", "django-insecure-abc123")\n'],
    ['app.py', "import os\ns = os.environ.get('JWT_SECRET') or 'letmein'\n"],
  ] as const) {
    const hits = await found(path, code);
    assert.equal(hits.length, 1, code);
    assert.equal(hits[0]!.severity, 'warning', code);
    assert.doesNotMatch(JSON.stringify(hits[0]), /supersecret|admin123|keyboard cat|letmein/, 'the value is not shown');
  }
});

test('a literal ADMIN_PASSWORD or JWT_SECRET is critical', async () => {
  for (const code of ["const ADMIN_PASSWORD = 'hunter2222';\n", "export const config = { jwtSecret: 'abc123def' };\n"])
    assert.equal((await found('config.js', code))[0]?.severity, 'critical', code);
});

test('settings, names, placeholders for other services and test files are not flagged', async () => {
  for (const [path, code] of [
    ['server.js', "const a = process.env.PORT || '3000';\nconst b = process.env.JWT_SECRET || '';\n"],
    ['server.js', "const c = process.env.TOKEN_URL || 'https://example.com/token';\n"],
    ['server.js', "const d = process.env.STRIPE_SECRET_KEY || 'sk_test_placeholder';\n"],
    ['server.js', "const JWT_SECRET = 'JWT_SECRET';\nconst PASSWORD_FIELD = 'password';\n"],
    ['test/auth.test.js', "const ADMIN_PASSWORD = 'hunter2222';\n"],
  ] as const)
    assert.deepEqual(await found(path, code), [], code);
});

test('the PASS line says what was looked for, not that nothing is hard-coded', async () => {
  const passed = (await scan('server.js', 'console.log(1);\n')).passed.join('\n');
  assert.doesNotMatch(passed, /No API keys or passwords are hard-coded/);
  assert.match(passed, /No known API key formats/);
});
