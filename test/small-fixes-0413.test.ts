import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../src/index.js';
import { makeProject } from './helpers.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    timeout: 120_000,
  });
const listUsers = `import { prisma } from '@/lib/db';\nexport async function GET() {\n  const users = await prisma.user.findMany();\n  return Response.json(users);\n}\n`;
const base = {
  'package.json': JSON.stringify({
    name: 'x',
    dependencies: { next: '15.0.0', react: '19.0.0', '@prisma/client': '5' },
  }),
};

test('0.4.13: api-list-no-auth ignores an examples/ folder and still flags the app', async () => {
  const ex = await runDoctor(makeProject({ ...base, 'examples/base/app/api/users/route.ts': listUsers }), {
    offline: true,
  });
  assert.ok(!ex.categories.flatMap((c) => c.findings).some((f) => f.id === 'api-list-no-auth'));
  const app = await runDoctor(makeProject({ ...base, 'app/api/users/route.ts': listUsers }), { offline: true });
  assert.ok(app.categories.flatMap((c) => c.findings).some((f) => f.id === 'api-list-no-auth'));
});

test('0.4.13: --demo ends by saying it was a sample app', () => {
  const r = run(['--demo', '--no-file']);
  assert.match(r.stdout.trimEnd(), /This was a built-in sample app, not your project\.$/);
});

test('0.4.13: the short report says warnings, not polish items, and --json is unchanged', () => {
  const r = run(['--demo', '--no-file']);
  assert.doesNotMatch(r.stdout, /polish item/);
  assert.match(r.stdout, /Launch readiness .*\d+ warnings?/);
  const json = JSON.parse(run(['--demo', '--json', '--no-file']).stdout);
  assert.ok('counts' in json && 'categories' in json && 'grades' in json);
});

test('0.4.13: a finding has one title in the short report and LAUNCH_FIXES.md', () => {
  const dir = makeProject({
    'package.json': JSON.stringify({ name: 'x', dependencies: { next: '15.0.0', react: '19.0.0', stripe: '17' } }),
    'app/page.tsx': 'export default function P() { return <main/>; }\n',
    'lib/pay.ts': `import Stripe from 'stripe';\nexport const s = new Stripe('sk_live_${'aB3dE5gH7jK9mN1pQ3sT5vX7zC9eF1h'}');\n`,
  });
  const short = run([dir]);
  const fixes = run([dir, '--out', `${dir}/fixes.md`]);
  assert.equal(fixes.status, 0, fixes.stderr);
  const md = readFileSync(`${dir}/fixes.md`, 'utf8') as string;
  const title = /1\. (Anyone can use your Stripe account[^\n]*)/.exec(short.stdout)?.[1]?.trim();
  assert.ok(title, short.stdout);
  assert.ok(md.includes(title!), 'LAUNCH_FIXES.md');
});
