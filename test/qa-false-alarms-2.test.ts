// False alarms from the QA report (6.3, 6.7 to 6.16): each from a minimal copy of the pattern found in a real repo.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import type { Report } from '../src/types.js';
import { makeProject } from './helpers.js';

const PKG = '{"name":"app","dependencies":{"next":"15","react":"19"}}';
const scan = (files: Record<string, string>, pkg = PKG): Promise<Report> =>
  runDoctor(makeProject({ 'package.json': pkg, ...files }), { offline: true, useGit: false });
const found = (r: Report) => r.categories.flatMap((c) => c.findings);
const idsOf = (r: Report, ...wanted: string[]) =>
  found(r)
    .filter((f) => wanted.includes(f.id))
    .map((f) => `${f.severity} ${f.id}`);

const SUPABASE = '{"name":"app","dependencies":{"next":"15","@supabase/supabase-js":"2"}}';
const TABLE = 'create table notes (id uuid primary key, body text);\n';

test('6.3: a SQLite Prisma migration in another folder is not a Supabase table', async () => {
  const sqlite = {
    'examples-auth/prisma/schema.prisma': 'datasource db {\n  provider = "sqlite"\n  url = "file:./db"\n}\n',
    'examples-auth/prisma/migrations/1/migration.sql': 'CREATE TABLE "user" ("id" TEXT NOT NULL PRIMARY KEY);\n',
    'examples-auth/package.json': '{"name":"auth-example"}',
    'examples-auth/auth_migrations/1.sql': 'create table "account" ("id" text not null primary key);\n',
  };
  assert.deepEqual(idsOf(await scan(sqlite, SUPABASE), 'supabase-rls-missing'), []);
  // A real Supabase migration next to it is still checked.
  const both = { ...sqlite, 'supabase/migrations/1_notes.sql': TABLE };
  assert.deepEqual(idsOf(await scan(both, SUPABASE), 'supabase-rls-missing'), ['critical supabase-rls-missing']);
});

test('6.13: a SQLite schema inside an examples folder is not the app database', async () => {
  const schema = 'datasource db {\n  provider = "sqlite"\n  url = "file:./db"\n}\n';
  const base = { 'vercel.json': '{}', 'package.json': '{"name":"app","dependencies":{"next":"15","prisma":"6"}}' };
  assert.deepEqual(
    idsOf(await scan({ ...base, 'examples/base/prisma/schema.prisma': schema }), 'sqlite-on-serverless'),
    [],
  );
  assert.deepEqual(idsOf(await scan({ ...base, 'prisma/schema.prisma': schema }), 'sqlite-on-serverless'), [
    'warning sqlite-on-serverless',
  ]);
});

const GETSESSION = 'const { data } = await supabase.auth.getSession();\n';
test('6.9: getSession() in a browser hook is not server code', async () => {
  const hook = `import { useEffect } from 'react';\nexport function useUser() {\n  useEffect(() => { (async () => { ${GETSESSION} })(); }, []);\n}\n`;
  assert.deepEqual(idsOf(await scan({ 'hooks/use-user.ts': hook }, SUPABASE), 'supabase-getsession-server'), []);
  const route = `export async function GET() {\n  ${GETSESSION}  return Response.json(data);\n}\n`;
  assert.deepEqual(idsOf(await scan({ 'app/api/me/route.ts': route }, SUPABASE), 'supabase-getsession-server'), [
    'warning supabase-getsession-server',
  ]);
});

test('6.10: a policy that only allows inserts is described as adding rows, not as editing or deleting them', async () => {
  const sql = (cmd: string) =>
    `${TABLE}alter table notes enable row level security;\ncreate policy "p" on notes for ${cmd} to public with check (true);\n`;
  const insert = await scan({ 'supabase/migrations/1.sql': sql('insert') }, SUPABASE);
  assert.deepEqual(idsOf(insert, 'supabase-open-policy'), ['critical supabase-open-policy']);
  const f = found(insert).find((x) => x.id === 'supabase-open-policy')!;
  assert.match(f.display?.title ?? '', /add rows/);
  assert.doesNotMatch(f.display?.title ?? '', /add, edit or delete/);
  const all = await scan({ 'supabase/migrations/1.sql': sql('all') }, SUPABASE);
  assert.deepEqual(idsOf(all, 'supabase-open-policy'), ['critical supabase-open-policy']);
});

test('6.11: an open admin endpoint that lists rows is not said to delete them', async () => {
  const route =
    "import { createClient } from '@supabase/supabase-js';\n" +
    'const supabaseAdmin = createClient(process.env.URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);\n' +
    'export async function POST(req: Request) {\n  const { name } = await req.json();\n' +
    "  const { data } = await supabaseAdmin.from('profiles').select('username').ilike('username', name);\n" +
    '  return Response.json({ available: !data?.length });\n}\n';
  const f = found(await scan({ 'app/api/username/route.ts': route }, SUPABASE)).find(
    (x) => x.id === 'open-admin-endpoint',
  );
  assert.ok(f, 'still reported: it does list rows with the admin key');
  assert.match(f.display?.title ?? '', /list rows of profiles/);
  assert.doesNotMatch(f.display?.title ?? '', /delete/);
});

const WRAPPER =
  "import { getServerSession } from 'next-auth';\n" +
  'export const withWorkspace = (handler: any) => async (req: Request, ctx: any) => {\n' +
  '  const session = await getServerSession();\n' +
  "  if (!session) return new Response('Unauthorized', { status: 401 });\n" +
  '  return handler({ req, session, workspace: { id: session.workspaceId } });\n};\n';
const PRISMA_PKG = '{"name":"web","dependencies":{"next":"15","next-auth":"4","@prisma/client":"6"}}';
test('6.7/6.8: a wrapper that rejects signed-out callers, and a query scoped by project id', async () => {
  const route =
    "import { withWorkspace } from '@/lib/auth';\nimport { prisma } from '@/lib/prisma';\n" +
    'export const PATCH = withWorkspace(async ({ req, workspace }: any) => {\n' +
    '  const { id } = await req.json();\n' +
    '  const row = await prisma.webhook.delete({ where: { id, projectId: workspace.id } });\n' +
    '  return Response.json(row);\n});\n';
  const files = {
    'apps/web/package.json': PRISMA_PKG,
    'apps/web/lib/auth/index.ts': 'export * from "./workspace";\n',
    'apps/web/lib/auth/workspace.ts': WRAPPER,
    'apps/web/lib/prisma.ts': 'export const prisma = {} as any;\n',
    'apps/web/app/api/endpoints/[id]/route.ts': route,
  };
  assert.deepEqual(idsOf(await scan(files, PRISMA_PKG), 'api-write-no-auth', 'missing-ownership-check'), []);
  // The same route with a wrapper that checks nothing is still reported.
  const weak = {
    ...files,
    'apps/web/lib/auth/workspace.ts':
      'export const withWorkspace = (h: any) => (r: any) => h({ req: r, workspace: { id: "1" } });\n',
  };
  assert.ok(idsOf(await scan(weak, PRISMA_PKG), 'api-write-no-auth').length > 0);
});

test('6.12: a file holding several templates is judged per webhook', async () => {
  const file =
    'export const templates = [\n  { value: "hello", content: `const { name } = await req.json();` },\n' +
    '  { value: "stripe", content: `\nconst body = await req.text();\nconst sig = req.headers.get("stripe-signature")!;\n' +
    'event = await stripe.webhooks.constructEventAsync(body, sig, secret);\n` },\n];\n';
  const pkg = '{"name":"app","dependencies":{"next":"15","stripe":"17"}}';
  assert.deepEqual(idsOf(await scan({ 'app/api/hook/route.ts': file }, pkg), 'stripe-webhook-parsed-body'), []);
  const bad =
    'export async function POST(req: Request) {\n  const body = await req.json();\n  const sig = req.headers.get("stripe-signature")!;\n' +
    '  const event = stripe.webhooks.constructEvent(JSON.stringify(body), sig, secret);\n  return Response.json(event);\n}\n';
  assert.ok(idsOf(await scan({ 'app/api/hook/route.ts': bad }, pkg), 'stripe-webhook-parsed-body').length > 0);
});

test('6.14: an endpoint that looks the bearer token up in the database knows who is calling', async () => {
  const handler = `export default async function handler(req: any, res: any) {
  const authHeader = req.headers.authorization;
  const accessToken = authHeader?.split("Bearer ")[1];
  if (accessToken) {
    const localUser = await prisma.user.findUnique({
      where: {
        accessToken: accessToken as string,
      },
    });
    if (localUser?.refreshToken) {
      const response = await fetch(\`\${process.env.API_URL}/refresh\`, { method: "POST", body: localUser.refreshToken });
      const { access_token: newAccessToken } = await response.json();
      await prisma.user.update({
        data: { accessToken: newAccessToken as string },
        where: { id: localUser.id },
      });
      return res.status(200).json({ accessToken: newAccessToken });
    }
  }
  return res.status(404).json({ accessToken: "" });
}
`;
  const pkg = '{"name":"app","dependencies":{"next":"15","next-auth":"4","@prisma/client":"6"}}';
  assert.deepEqual(idsOf(await scan({ 'pages/api/refresh.ts': handler }, pkg), 'api-write-no-auth'), []);
  const open =
    'export default async function handler(req: any, res: any) {\n' +
    '  await prisma.user.update({ where: { id: req.body.id }, data: { accessToken: "new" } });\n' +
    '  return res.status(200).json({ ok: true });\n}\n';
  assert.ok(idsOf(await scan({ 'pages/api/refresh.ts': open }, pkg), 'api-write-no-auth').length > 0);
});

test('6.15: a router mounted only in development is not part of the deployed app', async () => {
  const route =
    'from fastapi import APIRouter\nrouter = APIRouter()\n\n@router.post("/users/")\ndef create_user(db: Session = Depends(get_db)):\n    db.add(User())\n    db.commit()\n';
  const main = (mount: string) =>
    `from fastapi import FastAPI\nfrom app import private\napp = FastAPI()\n\n@app.get("/me")\ndef me(user: User = Depends(get_current_user)):\n    return user\n\n${mount}\n`;
  const pkg = '{"name":"app"}';
  const base = { 'requirements.txt': 'fastapi\nsqlalchemy\n', 'app/private.py': route };
  const dev = main('if settings.ENV == "development":\n    app.include_router(private.router)');
  assert.deepEqual(idsOf(await scan({ ...base, 'app/main.py': dev }, pkg), 'api-write-no-auth'), []);
  const always = main('app.include_router(private.router)');
  assert.ok(idsOf(await scan({ ...base, 'app/main.py': always }, pkg), 'api-write-no-auth').length > 0);
});

test('6.16: localhost in test configuration or a command-line login callback is not a mistake', async () => {
  const files = {
    'playwright/api/constants.ts': 'export const BASE = "http://localhost:8888";\n',
    'packages/cli/src/login.ts': 'export const redirectUri = "http://localhost:4587/callback";\n',
  };
  assert.deepEqual(idsOf(await scan(files), 'hardcoded-localhost'), []);
  assert.deepEqual(
    idsOf(await scan({ 'lib/api.ts': 'export const API = "http://localhost:3000/api";\n' }), 'hardcoded-localhost'),
    ['warning hardcoded-localhost'],
  );
});
