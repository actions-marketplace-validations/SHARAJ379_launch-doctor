import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { stripControl } from '../src/sanitize.js';
import type { Finding } from '../src/types.js';
import { makeProject } from './helpers.js';

const opts = { offline: true, useGit: false } as const;
const KEY = `${'sk_'}${'live_'}Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd`;

const findings = (report: Awaited<ReturnType<typeof runDoctor>>, id: string): Finding[] =>
  report.categories.flatMap((c) => c.findings).filter((f) => f.id === id);

test('the same hard-coded key in two files gives both findings one subject: the masked hint, never the key', async () => {
  const report = await runDoctor(
    makeProject({
      'package.json': '{"name":"s","dependencies":{"stripe":"^18"}}',
      'src/a.ts': `export const k = "${KEY}";\n`,
      'src/b.ts': `export const other = "${KEY}";\n`,
    }),
    opts,
  );
  const found = findings(report, 'stripe-live-key');
  assert.equal(found.length, 2);
  assert.deepEqual(found[0]!.subjects, found[1]!.subjects);
  assert.equal(found[0]!.subjects!.length, 1);
  assert.match(found[0]!.subjects![0]!, /^key:sk_live_…[A-Za-z0-9]{4}$/);
  assert.ok(!JSON.stringify(report).includes(KEY), 'the report holds no key');
});

test('two different keys of one provider have different subjects', async () => {
  const other = `${'sk_'}${'live_'}Zy9xWv8UtSr7QpOn6MlKj5IhGf`;
  const report = await runDoctor(
    makeProject({
      'package.json': '{"name":"s"}',
      'src/a.ts': `export const k = "${KEY}";\n`,
      'src/b.ts': `export const k = "${other}";\n`,
    }),
    opts,
  );
  const found = findings(report, 'stripe-live-key');
  assert.equal(found.length, 2);
  assert.notDeepEqual(found[0]!.subjects, found[1]!.subjects);
});

test('private keys carry their file in the subject, because their masked text is always the same', async () => {
  const pem = (n: string) =>
    [
      `-----BEGIN RSA ${'PRIVATE KEY'}-----`,
      ...Array(6).fill(`MIIEowIBAAKCAQEA${n}Zq9XvT2LkWp8Rm4Bn7Hs3Jd1`),
      `-----END RSA ${'PRIVATE KEY'}-----`,
    ].join('\n');
  const report = await runDoctor(
    makeProject({
      'package.json': '{"name":"s"}',
      'keys/a.ts': `export const a = \`${pem('a')}\`;\n`,
      'keys/b.ts': `export const b = \`${pem('b')}\`;\n`,
    }),
    opts,
  );
  const found = findings(report, 'private-key');
  assert.equal(found.length, 2, 'the fixture must match the private-key rule');
  assert.deepEqual(found.map((f) => f.subjects).sort(), [['key:private-key@keys/a.ts'], ['key:private-key@keys/b.ts']]);
});

test('RLS and policy findings name their tables, so findings about one table can be put together', async () => {
  const report = await runDoctor(
    makeProject({
      'package.json': JSON.stringify({ dependencies: { '@supabase/supabase-js': '2' } }),
      'supabase/migrations/001.sql': [
        'create table orders (id int);',
        'create table profiles (id int);',
        'create table posts (id int, user_id uuid);',
        'alter table posts enable row level security;',
        'create policy "p" on profiles for all using (true);',
        'create policy "w" on posts for update to authenticated using (true);',
        'create policy "r" on posts for select to authenticated using (true);',
      ].join('\n'),
    }),
    opts,
  );
  assert.deepEqual(findings(report, 'supabase-rls-missing')[0]!.subjects, ['table:orders', 'table:profiles']);
  assert.deepEqual(findings(report, 'supabase-open-policy')[0]!.subjects, ['table:profiles']);
  assert.deepEqual(findings(report, 'supabase-signed-in-write-policy')[0]!.subjects, ['table:posts']);
  assert.deepEqual(findings(report, 'supabase-signed-in-read-policy')[0]!.subjects, ['table:posts']);
});

test('a secret behind a public variable names the variable', async () => {
  const report = await runDoctor(
    makeProject({
      'package.json': '{"name":"s","dependencies":{"next":"16"}}',
      'app/page.tsx': 'const a = process.env.NEXT_PUBLIC_LEMONSQUEEZY_API_KEY;\n',
    }),
    opts,
  );
  assert.deepEqual(findings(report, 'public-secret-variable')[0]!.subjects, ['env:NEXT_PUBLIC_LEMONSQUEEZY_API_KEY']);
});

test('subjects are print-safe "kind:key" strings, and rules that do not set them have none', async () => {
  const report = await runDoctor(
    makeProject({
      'package.json': '{"name":"s","dependencies":{"stripe":"^18"}}',
      'src/a.ts': `export const k = "${KEY}";\n`,
      'index.html': '<title>Vite + React</title>',
    }),
    opts,
  );
  const all = report.categories.flatMap((c) => c.findings);
  for (const f of all) {
    for (const s of f.subjects ?? []) {
      assert.match(s, /^(?:key|env|table):.{1,200}$/u, `${f.id}: ${s}`);
      assert.equal(stripControl(s), s, `${f.id}: control characters in a subject`);
    }
  }
  assert.ok(
    all.some((f) => !f.subjects),
    'most rules set no subjects',
  );
  // The ref and the fingerprint are what they were: the subject is not an input to either.
  const key = all.find((f) => f.id === 'stripe-live-key')!;
  assert.match(key.ref!, /^[0-9a-f]{8}$/);
  assert.match(key.fingerprint!, /^stripe-live-key\|src\/a\.ts\|[0-9a-f]{16}$/);
});
