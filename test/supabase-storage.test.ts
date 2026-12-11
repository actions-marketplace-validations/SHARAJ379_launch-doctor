import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import type { Report } from '../src/types.js';
import { category, makeProject } from './helpers.js';

const PKG = JSON.stringify({ dependencies: { '@supabase/supabase-js': '2' } });

async function storageReport(files: Record<string, string>): Promise<Report> {
  return runDoctor(makeProject({ 'package.json': PKG, ...files }), { offline: true, useGit: false });
}
const findings = (r: Report, id: string) => category(r, 'database').findings.filter((f) => f.id === id);
const manual = (r: Report, id: string) => category(r, 'database').manual.find((m) => m.id === id);
const sql = (body: string) => ({ 'supabase/migrations/001_storage.sql': body });

test('a public bucket for avatars goes on the checklist, not in the findings', async () => {
  const r = await storageReport(
    sql(
      "-- storage\ninsert into storage.buckets (id, name, public) values ('avatars', 'avatars', true) on conflict (id) do nothing;\n",
    ),
  );
  assert.deepEqual(findings(r, 'supabase-public-bucket'), []);
  assert.match(manual(r, 'supabase-storage-dashboard')!.title, /Public Supabase Storage buckets: avatars/);
  assert.match(manual(r, 'supabase-storage-dashboard')!.how, /Supabase → Storage/);
});

test('a public bucket whose name suggests private files is a warning', async () => {
  const r = await storageReport(
    sql(
      "insert into storage.buckets (id, name, public, allowed_mime_types)\nvalues\n  ('logos', 'logos', true, array['image/png', 'image/jpeg']),\n  ('invoices', 'invoices', true, null),\n  ('contracts', 'contracts', false, null);\n",
    ),
  );
  const f = findings(r, 'supabase-public-bucket');
  assert.equal(f.length, 1);
  assert.equal(f[0]!.severity, 'warning');
  assert.match(f[0]!.title, /"invoices" is public/);
  assert.deepEqual(f[0]!.location, { file: 'supabase/migrations/001_storage.sql', line: 1 });
  assert.match(f[0]!.fixPrompt, /createSignedUrl/);
  assert.match(f[0]!.fixPrompt, /`supabase\/migrations\/001_storage\.sql` \(line 1\)/);
  // The public, harmless-looking bucket is listed on the checklist; the private one isn't public at all.
  assert.match(manual(r, 'supabase-storage-dashboard')!.title, /buckets: logos\./);
});

test('buckets made public with update, in supabase/config.toml, or with createBucket are found', async () => {
  const r = await storageReport({
    ...sql("update storage.buckets set public = true where id = 'documents';\n"),
    'supabase/config.toml':
      '[storage]\nenabled = true\n\n[storage.buckets.images]\npublic = false\n\n[storage.buckets.receipts]\npublic = true\nfile_size_limit = "50MiB"\n',
    'src/setup.ts': "await supabase.storage.createBucket('kyc-docs', { public: true, fileSizeLimit: 1024 });\n",
  });
  const names = findings(r, 'supabase-public-bucket').map((f) => /"([^"]+)"/.exec(f.title)![1]);
  assert.deepEqual(names.sort(), ['documents', 'kyc-docs', 'receipts']);
  const toml = findings(r, 'supabase-public-bucket').find((f) => f.title.includes('receipts'))!;
  assert.deepEqual(toml.location, { file: 'supabase/config.toml', line: 7 });
  assert.ok(!findings(r, 'supabase-public-bucket').some((f) => f.title.includes('images')));
});

test('storage policies that let signed-out visitors change files are critical, uploads only a warning', async () => {
  const r = await storageReport(
    sql(
      [
        `create policy "anyone uploads" on storage.objects for insert to anon with check (bucket_id = 'avatars');`,
        `create policy "anyone deletes" on storage.objects for delete to public using ((bucket_id = 'avatars'::text));`,
        'create policy "wide open" on storage.objects using (true);',
      ].join('\n'),
    ),
  );
  const f = findings(r, 'supabase-storage-open-write');
  assert.equal(f.length, 3);
  const by = (name: string) => f.find((x) => x.title.includes(`"${name}"`))!;
  assert.equal(by('anyone uploads').severity, 'warning');
  assert.match(by('anyone uploads').title, /upload files to the "avatars" bucket/);
  assert.equal(by('anyone deletes').severity, 'critical');
  assert.match(by('anyone deletes').title, /replace or delete every file in the "avatars" bucket/);
  assert.equal(by('wide open').severity, 'critical');
  assert.match(by('wide open').title, /every bucket/);
  assert.match(by('wide open').fixPrompt, /storage\.foldername\(name\)/);
  // Storage policies are not reported a second time as table policies.
  assert.deepEqual(findings(r, 'supabase-open-policy'), []);
});

test('storage policies with an owner check, or uploads by signed-in users, are fine', async () => {
  const r = await storageReport(
    sql(
      [
        `create policy "own files" on storage.objects for all to authenticated using (bucket_id = 'docs' and (select auth.uid())::text = (storage.foldername(name))[1]);`,
        `create policy "signed-in upload" on storage.objects for insert to authenticated with check (bucket_id = 'avatars');`,
        `create policy "public read" on storage.objects for select using (bucket_id = 'avatars');`,
      ].join('\n'),
    ),
  );
  assert.deepEqual(findings(r, 'supabase-storage-open-write'), []);
  assert.deepEqual(findings(r, 'supabase-signed-in-read-policy'), []);
});

test('a storage policy that lets any signed-in user delete every file is a warning', async () => {
  const r = await storageReport(
    sql(`create policy "members delete" on storage.objects for delete to authenticated using (bucket_id = 'avatars');`),
  );
  const f = findings(r, 'supabase-storage-open-write');
  assert.equal(f[0]?.severity, 'warning');
  assert.match(f[0]!.title, /any signed-in user replace or delete every file/);
});

test('an app that uses Supabase Storage only from code gets the dashboard checklist item', async () => {
  const r = await storageReport({
    'src/upload.ts': "export const up = (f: File) => supabase.storage.from('avatars').upload(f.name, f);\n",
  });
  assert.equal(manual(r, 'supabase-storage-dashboard')!.title, 'Check your Supabase Storage buckets on the dashboard');
});

test('an app that never uses Supabase Storage gets no storage item', async () => {
  const r = await storageReport({ 'src/db.ts': "export const q = () => supabase.from('posts').select();\n" });
  assert.equal(manual(r, 'supabase-storage-dashboard'), undefined);
});

test('quotes and commas inside bucket values do not confuse the parser', async () => {
  const r = await storageReport(
    sql(
      "insert into storage.buckets (id, name, public) values ('team''s, files', 'backups', true), ('a', 'b', false);\n",
    ),
  );
  assert.match(findings(r, 'supabase-public-bucket')[0]!.title, /"backups"/);
});
