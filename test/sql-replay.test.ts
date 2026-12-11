import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import type { Report } from '../src/types.js';
import { category, makeProject } from './helpers.js';

// 0.4.10: migrations are replayed in file and statement order.

const scan = (...migrations: string[]) =>
  runDoctor(
    makeProject({
      'package.json': JSON.stringify({ name: 'app', dependencies: { '@supabase/supabase-js': '^2' } }),
      ...Object.fromEntries(migrations.map((sql, i) => [`supabase/migrations/2026010100000${i}_m.sql`, sql])),
    }),
    { offline: true, useGit: false },
  );
const of = (r: Report, id: string) => category(r, 'database').findings.filter((f) => f.id === id);
const rlsPass = (r: Report) => category(r, 'database').passed.filter((p) => p.startsWith('Row Level Security is on'));

const TABLE = 'create table public.todos (id uuid primary key, user_id uuid);\n';
const RLS = 'alter table public.todos enable row level security;\n';
const policy = (body: string, name = 'p') => `create policy "${name}" on public.todos ${body};\n`;

test('a table dropped and created again in one file is not hidden', async () => {
  const r = await scan(`drop table if exists public.todos;\n${TABLE}`);
  assert.equal(of(r, 'supabase-rls-missing').length, 1);
  assert.deepEqual(rlsPass(r), []);
});

test('creating a table again loses its old Row Level Security and policies', async () => {
  const r = await scan(TABLE + RLS + policy('for all using (true)'), `drop table public.todos;\n${TABLE}`);
  assert.equal(of(r, 'supabase-rls-missing').length, 1);
  assert.deepEqual(of(r, 'supabase-open-policy'), []);
});

test('DROP POLICY and ALTER POLICY in a later migration are applied', async () => {
  const open = TABLE + RLS + policy('for all using (true) with check (true)');
  const dropped = await scan(open, 'drop policy if exists "p" on public.todos;\n');
  assert.deepEqual(of(dropped, 'supabase-open-policy'), []);
  const altered = await scan(
    open,
    'alter policy "p" on todos using (auth.uid() = user_id) with check (auth.uid() = user_id);\n',
  );
  assert.deepEqual(of(altered, 'supabase-open-policy'), []);
  const closed = TABLE + RLS + policy('for update using (auth.uid() = user_id)');
  const opened = await scan(closed, 'alter policy "p" on public.todos using (true);\n');
  assert.equal(of(opened, 'supabase-open-policy').length, 1);
  assert.match(of(opened, 'supabase-open-policy')[0]!.location!.file, /00001_m\.sql$/);
});

test('signed-in-only conditions and tautologies are treated like (true)', async () => {
  const findingsFor = async (body: string) => category(await scan(TABLE + RLS + policy(body)), 'database').findings;
  for (const body of [
    'for delete using (auth.uid() is not null)',
    'for update using ((select auth.uid()) is not null)',
  ])
    assert.deepEqual(
      (await findingsFor(body)).map((f) => f.id),
      ['supabase-signed-in-write-policy'],
      body,
    );
  for (const body of [
    'for update using (1 = 1)',
    'for delete using ((1=1))',
    'for all using (auth.uid() = user_id or true)',
  ])
    assert.deepEqual(
      (await findingsFor(body)).map((f) => f.id),
      ['supabase-open-policy'],
      body,
    );
  assert.deepEqual(await findingsFor('for delete using (auth.uid() is not null and auth.uid() = user_id)'), []);
});

test("Row Level Security set by dynamic SQL is reported as can't tell, not as a finding or a pass", async () => {
  const loop = `do $$ declare t text; begin
  foreach t in array array['todos'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;\n`;
  const r = await scan(TABLE + loop);
  assert.deepEqual(of(r, 'supabase-rls-missing'), []);
  assert.deepEqual(rlsPass(r), []);
  assert.ok(category(r, 'database').manual.some((m) => /can't tell/i.test(m.title) && /todos/.test(m.title + m.how)));
  // A table that the loop's literal list leaves out is not covered by it.
  const left = await scan(`${TABLE}create table public.backup (id int);\n${loop}`);
  assert.deepEqual(of(left, 'supabase-rls-missing')[0]?.subjects, ['table:backup']);
  // A table made after the loop ran cannot have been covered by it.
  const later = await scan(TABLE + loop, 'create table public.later (id int);\n');
  assert.deepEqual(of(later, 'supabase-rls-missing')[0]?.subjects, ['table:later']);
});

test('statements inside a DO block still count, and a string that only mentions SQL does not', async () => {
  const r = await scan(
    `${TABLE}${RLS}do $$ begin if not exists (select 1) then ${policy('for all using (true)')} end if; end $$;\n`,
    'insert into docs (body) values (\'drop policy "p" on public.todos; drop table public.todos;\');\n',
  );
  assert.equal(of(r, 'supabase-open-policy').length, 1);
});

test('findings that are cut say how many more there are', async () => {
  const sql = TABLE + RLS + [1, 2, 3, 4, 5].map((n) => policy('for insert with check (true)', `p${n}`)).join('');
  const found = of(await scan(sql), 'supabase-open-policy');
  assert.equal(found.length, 3);
  assert.match(found[2]!.title, /and 2 more/);
  assert.match(found[2]!.fixPrompt, /"p4"[\s\S]*"p5"/);
});

test('every database fix prompt asks for a new migration, not an edit to an applied one', async () => {
  const r = await scan(
    `create table public.open_table (id int);
${TABLE}${RLS}${policy('for all using (true)', 'a')}${policy('for update to authenticated using (true)', 'b')}${policy('for select to authenticated using (true)', 'c')}
create table public.orders (id int);
alter table public.orders enable row level security;
create policy "d" on public.orders for select using (true);
insert into storage.buckets (id, name, public) values ('invoices', 'invoices', true);
create policy "e" on storage.objects for delete using (true);
create policy "f" on public.todos for select using ((auth.jwt() -> 'user_metadata' ->> 'role') = 'admin');`,
  );
  const prompts = r.categories.flatMap((c) => c.findings).filter((f) => f.location?.file.endsWith('.sql'));
  assert.ok(prompts.length >= 7, String(prompts.length));
  for (const f of prompts) {
    assert.match(f.fixPrompt, /new (SQL )?migration/i, f.id);
    assert.match(f.fixPrompt, /never edit a migration that (has|may have) already/i, f.id);
  }
});
