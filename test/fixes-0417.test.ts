import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { gradePath } from '../src/grade-path.js';
import { overall, uncheckedSecurity } from '../src/grade.js';
import { runDoctor } from '../src/index.js';
import { renderShortReport } from '../src/short-report.js';
import type { CategoryResult, Finding } from '../src/types.js';
import { category, fakeKey, makeProject } from './helpers.js';

// The 0.4.17 fixes: an A with a security category unchecked, a webhook bypass, Firebase catch-all rules,
// keys in folders that were skipped, and Supabase users editing their own role.

type Files = Record<string, string>;
const scan = (files: Files) => runDoctor(makeProject(files), { offline: true, useGit: false });
const pkg = (deps: Record<string, string>) => JSON.stringify({ name: 'app', dependencies: deps });
const ids = (findings: Finding[]) => findings.map((f) => f.id);

// ---------- no A while a security category is not checked ----------

const cat = (id: string, extra: Partial<CategoryResult> = {}): CategoryResult => ({
  id,
  name: id,
  weight: 3,
  applicable: true,
  findings: [],
  passed: ['ok'],
  manual: [],
  score: 100,
  grade: 'A',
  ...extra,
});
const unchecked = { notChecked: true as const, passed: [], score: null, grade: null };

const rulesNotSeen = (id: string): Partial<CategoryResult> => ({
  ...unchecked,
  manual: [{ id, title: 'check', how: 'check' }],
});

for (const id of ['supabase-rls-dashboard', 'firebase-rules-console', 'appwrite-permissions-console']) {
  test(`access rules that could not be checked (${id}) cap the grade at B`, () => {
    const result = overall([cat('secrets'), cat('database', rulesNotSeen(id))]);
    assert.equal(result.grade, 'B');
    assert.equal(result.score, 89);
  });
}

test('nothing else that was not checked caps the grade', () => {
  assert.equal(overall([cat('secrets'), cat('database')]).grade, 'A');
  assert.equal(overall([cat('secrets'), cat('database', rulesNotSeen('backups'))]).grade, 'A');
  assert.equal(overall([cat('secrets'), cat('access', unchecked)]).grade, 'A');
  assert.equal(overall([cat('secrets'), cat('payments', unchecked)]).grade, 'A');
  assert.equal(overall([cat('secrets'), cat('email', unchecked)]).grade, 'A');
  assert.equal(
    overall([cat('secrets'), cat('access', { applicable: false, note: 'This check crashed: boom', score: null })])
      .grade,
    'A',
  );
  assert.deepEqual(uncheckedSecurity([cat('database', { applicable: false, skipped: true })]), []);
});

const SUPABASE_DASHBOARD: Files = {
  'package.json': pkg({ vite: '6', react: '19', '@supabase/supabase-js': '2' }),
  'index.html': '<!doctype html><html lang="en"><title>Acme</title><div id="root"></div></html>',
  'src/main.tsx': 'export const n = 1;\n',
  'src/db.ts': "import { createClient } from '@supabase/supabase-js';\nexport const db = createClient(url, anon);\n",
  '.gitignore': '.env\n',
};

test('a Supabase app whose tables were made in the dashboard does not get an A', async () => {
  const report = await scan(SUPABASE_DASHBOARD);
  assert.equal(category(report, 'database').notChecked, true);
  assert.deepEqual(report.grades?.security, { score: 89, grade: 'B' });
  assert.notEqual(report.grade, 'A');
  const text = renderShortReport(report).replace(/\s+/g, ' ');
  assert.match(text, /nothing found, but not checked: database/);
  assert.match(text, /No A while this is not checked: Database & backups/);
  assert.doesNotMatch(text, /to get an A/);
  assert.ok(gradePath(report, 'security').notes.some((n) => n.startsWith('No A is possible')));
});

test('a Firebase app with no rules file does not get an A', async () => {
  const report = await scan({ ...SUPABASE_DASHBOARD, 'package.json': pkg({ vite: '6', react: '19', firebase: '11' }) });
  assert.equal(report.grades?.security.grade, 'B');
});

test('a passed migrations check does not hide Supabase rules that were never seen', async () => {
  const report = await scan({
    ...SUPABASE_DASHBOARD,
    'package.json': pkg({ '@supabase/supabase-js': '2', '@prisma/client': '6', prisma: '6' }),
    'prisma/schema.prisma': 'datasource db {\n  provider = "postgresql"\n}\n',
    'prisma/migrations/1_init/migration.sql': '-- nothing yet\n',
  });
  assert.equal(category(report, 'database').notChecked, true);
  assert.equal(report.grades?.security.grade, 'B');
});

test('an Appwrite app with no permissions in the code does not get an A', async () => {
  const report = await scan({
    ...SUPABASE_DASHBOARD,
    'package.json': pkg({ vite: '6', react: '19', appwrite: '17' }),
    'src/db.ts': '',
  });
  assert.equal(report.grades?.security.grade, 'B');
});

for (const [name, dep] of [
  ['MongoDB', 'mongoose'],
  ['Postgres', 'pg'],
] as const) {
  test(`${name}: the database is named as not checked, and the grade is not capped`, async () => {
    const report = await scan({
      ...SUPABASE_DASHBOARD,
      'package.json': pkg({ vite: '6', react: '19', [dep]: '8' }),
      'src/db.ts': 'export const n = 2;\n',
    });
    assert.equal(category(report, 'database').notChecked, true);
    assert.equal(report.grades?.security.grade, 'A');
    const text = renderShortReport(report).replace(/\s+/g, ' ');
    assert.match(text, /nothing found \(not checked: [^)]*database/);
    assert.doesNotMatch(text, /No A while/);
    assert.ok(!gradePath(report, 'security').notes.some((n) => n.startsWith('No A is possible')));
  });
}

test('silencing the dashboard reminder does not bring the A back', async () => {
  const report = await scan({ ...SUPABASE_DASHBOARD, '.launchdoctorignore': 'supabase-rls-dashboard\n' });
  assert.equal(report.grades?.security.grade, 'B');
});

test('a Supabase app with its tables and policies in SQL still gets an A', async () => {
  const report = await scan({
    ...SUPABASE_DASHBOARD,
    'supabase/migrations/1.sql':
      'create table notes (id uuid primary key, user_id uuid);\nalter table notes enable row level security;\ncreate policy own on notes for all using (auth.uid() = user_id);\n',
  });
  assert.equal(report.grades?.security.grade, 'A');
});

test('a project with no database is not affected', async () => {
  const report = await scan({
    ...SUPABASE_DASHBOARD,
    'package.json': pkg({ vite: '6', react: '19' }),
    'src/db.ts': '',
  });
  assert.equal(report.grades?.security.grade, 'A');
});

// ---------- Stripe webhook: no signature header, so no check ----------

const route = (handler: string): Files => ({
  'package.json': pkg({ next: '15', react: '19', stripe: '17' }),
  'app/api/stripe/webhook/route.ts': `import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
const secret = process.env.STRIPE_WEBHOOK_SECRET!;
export async function POST(req: Request) {
  const raw = await req.text();
  const sig = req.headers.get('stripe-signature');
${handler}
  return new Response('ok');
}
`,
});
const USE = "  if (event.type === 'checkout.session.completed') await grant(event.data.object);";
const VERIFY = 'stripe.webhooks.constructEvent(raw, sig!, secret)';

const MISSING = 'webhook-missing-signature-fallback';
for (const [name, handler] of [
  [
    'if (sig) verify; else parse',
    `  let event;\n  if (sig) {\n    event = ${VERIFY};\n  } else {\n    event = JSON.parse(raw);\n  }\n${USE}`,
  ],
  ['without braces', `  let event;\n  if (sig) event = ${VERIFY};\n  else event = JSON.parse(raw);\n${USE}`],
  [
    'if (sig && secret)',
    `  let event;\n  if (sig && secret) {\n    event = ${VERIFY};\n  } else {\n    event = JSON.parse(raw);\n  }\n${USE}`,
  ],
  [
    'if (!sig) parse first',
    `  let event;\n  if (!sig) {\n    event = JSON.parse(raw);\n  } else {\n    event = ${VERIFY};\n  }\n${USE}`,
  ],
  ['a ternary', `  const event = sig ? ${VERIFY} : JSON.parse(raw);\n${USE}`],
  [
    'parse, then overwrite if there is a header',
    `  let event = JSON.parse(raw);\n  if (sig) {\n    event = ${VERIFY};\n  }\n${USE}`,
  ],
] as const) {
  test(`webhook: ${name} is critical`, async () => {
    const c = category(await scan(route(handler)), 'payments');
    assert.equal(c.findings.find((f) => f.id === MISSING)?.severity, 'critical');
    assert.equal(c.grade, 'F');
    assert.ok(!c.passed.some((p) => /check the signature/.test(p)), c.passed.join('; '));
  });
}

for (const [name, handler] of [
  [
    'refuses when there is no header',
    `  if (!sig) return new Response('no', { status: 400 });\n  const event = ${VERIFY};\n${USE}`,
  ],
  [
    'refuses in the else',
    `  let event;\n  if (sig) {\n    event = ${VERIFY};\n  } else {\n    return new Response('no', { status: 400 });\n  }\n${USE}`,
  ],
  [
    'throws when there is no header',
    `  if (!sig) {\n    console.log(JSON.parse(raw).id);\n    throw new Error('unsigned');\n  }\n  const event = ${VERIFY};\n${USE}`,
  ],
  [
    'falls back only in development',
    `  let event;\n  if (sig) {\n    event = ${VERIFY};\n  } else if (process.env.NODE_ENV === 'development') {\n    event = JSON.parse(raw);\n  } else {\n    return new Response('no', { status: 400 });\n  }\n${USE}`,
  ],
  [
    'branches on something else',
    `  const event = ${VERIFY};\n  let meta = {};\n  if (event.livemode) {\n    meta = {};\n  } else {\n    meta = JSON.parse(raw);\n  }\n${USE}`,
  ],
] as const) {
  test(`webhook: a handler that ${name} is not flagged`, async () => {
    assert.ok(!ids(category(await scan(route(handler)), 'payments').findings).includes(MISSING));
  });
}

const py = (body: string): Files => ({
  'requirements.txt': 'flask\nstripe\n',
  'app.py': `import json, os, stripe
from flask import Flask, request
app = Flask(__name__)

@app.post('/stripe/webhook')
def webhook():
    payload = request.data
    sig = request.headers.get('Stripe-Signature')
${body}
    grant(event)
    return 'ok'
`,
});

test('webhook: the same in Python', async () => {
  const bad = py(
    "    if sig:\n        event = stripe.Webhook.construct_event(payload, sig, os.environ['WH'])\n    else:\n        event = json.loads(payload)",
  );
  assert.ok(ids(category(await scan(bad), 'payments').findings).includes(MISSING));
  const good = py(
    "    if not sig:\n        return 'no', 400\n    event = stripe.Webhook.construct_event(payload, sig, os.environ['WH'])",
  );
  assert.ok(!ids(category(await scan(good), 'payments').findings).includes(MISSING));
});

// ---------- Firebase catch-all rules that only ask for a sign-in ----------

const firestore = (body: string): Files => ({
  'package.json': pkg({ vite: '6', react: '19', firebase: '11' }),
  'firestore.rules': `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n${body}\n  }\n}\n`,
});
const SIGNED = 'firebase-signed-in-rules';

for (const [name, severity, body] of [
  ['read, write', 'critical', '    match /{document=**} {\n      allow read, write: if request.auth != null;\n    }'],
  ['delete only', 'critical', '    match /{x=**} {\n      allow delete: if (request.auth != null);\n    }'],
  [
    'auth.uid != null',
    'critical',
    '    match /{document=**} {\n      allow write: if request.auth != null && request.auth.uid != null;\n    }',
  ],
  [
    'a helper function',
    'critical',
    '    function signedIn() { return request.auth != null; }\n    match /{document=**} {\n      allow read, write: if signedIn();\n    }',
  ],
  ['read only', 'warning', '    match /{document=**} {\n      allow read: if request.auth != null;\n    }'],
] as const) {
  test(`firestore: a catch-all with ${name} for any signed-in user is a ${severity}`, async () => {
    const c = category(await scan(firestore(body)), 'database');
    assert.equal(c.findings.find((f) => f.id === SIGNED)?.severity, severity);
    assert.ok(!c.passed.some((p) => /not wide open/.test(p)));
  });
}

for (const [name, body] of [
  [
    'an owner check',
    '    match /{document=**} {\n      allow write: if request.auth != null && request.auth.uid == resource.data.owner;\n    }',
  ],
  [
    'an admin claim',
    '    match /{document=**} {\n      allow read, write: if request.auth.token.admin == true;\n    }',
  ],
  ['one collection', '    match /posts/{id} {\n      allow create: if request.auth != null;\n    }'],
  [
    'a wildcard under one user',
    '    match /users/{uid}/{rest=**} {\n      allow read: if request.auth != null;\n    }',
  ],
  ['deny all', '    match /{document=**} {\n      allow read, write: if false;\n    }'],
  [
    'a commented-out rule',
    '    // match /{document=**} { allow read, write: if request.auth != null; }\n    match /{document=**} {\n      allow read, write: if false;\n    }',
  ],
] as const) {
  test(`firestore: ${name} is not flagged`, async () => {
    assert.ok(!ids(category(await scan(firestore(body)), 'database').findings).includes(SIGNED));
  });
}

test('firebase storage: a catch-all for any signed-in user is critical', async () => {
  const c = category(
    await scan({
      'package.json': pkg({ vite: '6', react: '19', firebase: '11' }),
      'storage.rules':
        'service firebase.storage {\n  match /b/{bucket}/o {\n    match /{allPaths=**} {\n      allow read, write: if request.auth != null;\n    }\n  }\n}\n',
    }),
    'database',
  );
  assert.match(c.findings.find((f) => f.id === SIGNED)?.title ?? '', /every file/);
});

// ---------- keys in AI tool settings and in src/build, src/generated ----------

const stripeLive = () => ['sk', 'live', fakeKey('', 40, 17)].join('_');
const withFile = (path: string, content: string): Files => ({
  'package.json': pkg({ next: '15', react: '19' }),
  'app/page.tsx': 'export default function P() { return null; }\n',
  [path]: content,
});

for (const path of [
  '.cursor/mcp.json',
  '.mcp.json',
  '.vscode/mcp.json',
  '.vscode/settings.json',
  '.claude/settings.json',
  '.kiro/settings/mcp.json',
  '.windsurf/mcp.json',
  'src/build/config.ts',
  'src/generated/config.ts',
  'apps/web/src/generated/deep/config.ts',
]) {
  test(`a live key in ${path} is found`, async () => {
    const r = await scan(withFile(path, `{ "STRIPE_SECRET_KEY": "${stripeLive()}" }\n`));
    const found = category(r, 'secrets').findings.find((f) => f.location?.file === path);
    assert.equal(found?.severity, 'critical');
    assert.ok(found.fingerprint);
  });
}

test('a database password in .cursor/mcp.json is found', async () => {
  const url = `postgres://admin:${fakeKey('', 20, 23)}@db.acme-prod.net:5432/app`;
  const r = await scan(withFile('.cursor/mcp.json', `{ "args": ["${url}"] }\n`));
  assert.ok(ids(category(r, 'secrets').findings).includes('database-password'));
});

test('a settings file with no key in it raises nothing', async () => {
  const r = await scan(withFile('.cursor/mcp.json', '{ "STRIPE_SECRET_KEY": "read-from-the-environment" }\n'));
  assert.deepEqual(category(r, 'secrets').findings, []);
  assert.equal(r.notRead, undefined);
});

for (const path of ['.cursor/notes/scratch.ts', '.cache/config.ts', 'build/config.ts', 'generated/config.ts']) {
  test(`${path} is still left out`, async () => {
    const r = await scan(withFile(path, `export const k = "${stripeLive()}";\n`));
    assert.deepEqual(category(r, 'secrets').findings, []);
  });
}

test('a settings file that git ignores stays local and is not reported', async () => {
  const dir = makeProject({
    ...withFile('.claude/settings.local.json', `{ "KEY": "${stripeLive()}" }\n`),
    '.gitignore': '.claude/settings.local.json\n',
  });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const r = await runDoctor(dir, { offline: true });
  assert.ok(!category(r, 'secrets').findings.some((f) => f.location?.file === '.claude/settings.local.json'));
});

test('src/generated is listed as checked for keys only, and nothing but keys is checked there', async () => {
  const r = await scan(withFile('src/generated/client.ts', 'export const open = 1;\n'));
  assert.deepEqual(r.notRead, [{ reason: 'keys-only', count: 1, paths: ['src/generated/'] }]);
  assert.doesNotMatch(renderShortReport(r), /all good/);
  assert.match(renderShortReport(r).replace(/\s+/g, ' '), /checked for keys only/);
});

test('no src/build or src/generated means nothing is listed', async () => {
  const r = await scan(withFile('src/lib/client.ts', 'export const open = 1;\n'));
  assert.equal(r.notRead, undefined);
});

test('an inline ignore comment works in a file that is read for keys only', async () => {
  const r = await scan(
    withFile(
      'src/generated/config.ts',
      `// launch-doctor-ignore stripe-live-key\nexport const k = "${stripeLive()}";\n`,
    ),
  );
  assert.deepEqual(category(r, 'secrets').findings, []);
  assert.equal(r.ignored, 1);
});

// ---------- Supabase: users can edit their own role ----------

const supabase = (sql: string): Files => ({
  ...SUPABASE_DASHBOARD,
  'supabase/migrations/1.sql': sql,
});
const table = (name: string, column: string) =>
  `create table public.${name} (\n  id uuid primary key,\n  user_id uuid,\n  ${column},\n  bio text\n);\nalter table public.${name} enable row level security;\n`;
const policy = (name: string, clause: string) => `create policy p on public.${name} for update ${clause};\n`;
const OWN = 'using (auth.uid() = id)';
const ESC = 'supabase-self-escalation-policy';

for (const [name, sql] of [
  ['a role column', table('profiles', "role text default 'user'") + policy('profiles', OWN)],
  ['is_admin', table('profiles', 'is_admin boolean default false') + policy('profiles', OWN)],
  [
    'plan, with (select auth.uid())',
    table('users', 'plan text') + policy('users', 'to authenticated using ((select auth.uid()) = id)'),
  ],
  [
    'credits, by user_id on an account table',
    table('accounts', 'credits int') + policy('accounts', 'using (auth.uid() = user_id)'),
  ],
  [
    'a column added later, for all',
    `${table('profiles', 'name text')}alter table public.profiles add column role text;\ncreate policy p on public.profiles for all ${OWN} with check (auth.uid() = id);\n`,
  ],
  [
    'an updated_at trigger only',
    `${table('profiles', 'role text') + policy('profiles', OWN)}create trigger t before update on public.profiles for each row execute function update_updated_at();\n`,
  ],
] as const) {
  test(`supabase: own-row update with ${name} is a warning`, async () => {
    const c = category(await scan(supabase(sql)), 'database');
    assert.equal(c.findings.find((f) => f.id === ESC)?.severity, 'warning');
  });
}

for (const [name, sql] of [
  ['no privileged column', table('profiles', 'display_name text') + policy('profiles', OWN)],
  [
    'an admin-only policy that looks the admin up by id',
    table('profiles', 'role text') +
      policy('profiles', "using (exists (select 1 from public.profiles where id = auth.uid() and role = 'super'))"),
  ],
  ['select only', `${table('profiles', 'role text')}create policy p on public.profiles for select ${OWN};\n`],
  ['service role only', table('profiles', 'role text') + policy('profiles', `to service_role ${OWN}`)],
  [
    'a with check on the column',
    table('profiles', 'role text') + policy('profiles', `${OWN} with check (auth.uid() = id and role = 'user')`),
  ],
  [
    'update revoked and granted by column',
    `${table('profiles', 'role text') + policy('profiles', OWN)}revoke update on public.profiles from anon, authenticated;\ngrant update (bio) on public.profiles to authenticated;\n`,
  ],
  [
    'a guard trigger',
    `${table('profiles', 'role text') + policy('profiles', OWN)}create trigger keep_role before update on public.profiles for each row execute function protect_role();\n`,
  ],
  [
    'chat messages with a role column',
    table('messages', 'role text') + policy('messages', 'using (auth.uid() = user_id)'),
  ],
  [
    'the column was dropped',
    `${table('profiles', 'role text') + policy('profiles', OWN)}alter table public.profiles drop column role;\n`,
  ],
  [
    'the policy was dropped',
    `${table('profiles', 'role text') + policy('profiles', OWN)}drop policy p on public.profiles;\n`,
  ],
] as const) {
  test(`supabase: ${name} is not flagged as self-escalation`, async () => {
    assert.ok(!ids(category(await scan(supabase(sql)), 'database').findings).includes(ESC));
  });
}
