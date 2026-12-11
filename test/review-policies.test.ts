import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import type { Report } from '../src/types.js';
import { makeProject } from './helpers.js';

// Cases the December 2026 review proved wrong: Supabase policies written with auth.role(), and tables anyone can
// read in full being reported as passed.

const PKG = JSON.stringify({ name: 'app', dependencies: { '@supabase/supabase-js': '^2.0.0', next: '^16.0.0' } });
const scan = (sql: string) =>
  runDoctor(makeProject({ 'package.json': PKG, 'supabase/migrations/001_init.sql': sql }), {
    offline: true,
    useGit: false,
  });
const db = (r: Report) => r.categories.find((c) => c.id === 'database')!;
const ids = (r: Report) => db(r).findings.map((f) => `${f.id} ${f.severity} ${f.subjects?.join(',')}`);

const TABLE =
  'create table public.orders (id uuid primary key, user_id uuid, total int);\nalter table public.orders enable row level security;\n';

test('a write policy using auth.role() = \'authenticated\' is treated like "to authenticated using (true)"', async () => {
  for (const rule of [
    "using (auth.role() = 'authenticated')",
    "using ((select auth.role()) = 'authenticated')",
    "with check ('authenticated' = auth.role())",
  ]) {
    const r = await scan(`${TABLE}create policy "write" on public.orders for update ${rule};\n`);
    assert.deepEqual(ids(r), ['supabase-signed-in-write-policy warning table:orders'], rule);
  }
});

test('a read policy using auth.role() = \'authenticated\' is treated like "for select to authenticated using (true)"', async () => {
  const r = await scan(
    `${TABLE}create policy "read" on public.orders for select using (auth.role() = 'authenticated');\n`,
  );
  assert.deepEqual(ids(r), ['supabase-signed-in-read-policy warning table:orders']);
});

test('auth.role() combined with an owner check is not reported', async () => {
  const r = await scan(
    `${TABLE}create policy "own" on public.orders for update using (auth.role() = 'authenticated' and auth.uid() = user_id);\n`,
  );
  assert.deepEqual(ids(r), []);
});

test('"for select using (true)" on a personal-sounding table is a warning, and not passed as "RLS is on for all tables"', async () => {
  const r = await scan(`${TABLE}create policy "read" on public.orders for select using (true);\n`);
  assert.deepEqual(ids(r), ['supabase-public-read-policy warning table:orders']);
  assert.ok(!db(r).passed.some((p) => /Row Level Security is on for all/.test(p)), db(r).passed.join(' | '));
});

test('"for select using (true)" on a catalogue-like table stays a reminder, and is not counted as passed either', async () => {
  const sql =
    'create table public.products (id uuid primary key, name text);\nalter table public.products enable row level security;\n' +
    'create table public.notes (id uuid primary key, user_id uuid);\nalter table public.notes enable row level security;\n' +
    'create policy "own" on public.notes for select using (auth.uid() = user_id);\n' +
    'create policy "catalogue" on public.products for select using (true);\n';
  const r = await scan(sql);
  assert.deepEqual(ids(r), []);
  assert.ok(db(r).manual.some((m) => m.id === 'supabase-public-read' && m.title.includes('products')));
  assert.deepEqual(
    db(r).passed.filter((p) => /Row Level Security/.test(p)),
    ['Row Level Security is on, with no policy that lets anyone read every row, for 1 of 2 tables'],
  );
});
