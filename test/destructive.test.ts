import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { category, makeProject } from './helpers.js';

// Anonymous deletes, updates and lists of people are flagged, public form or not, sign-in library or not (QA 5.5, 5.6).

const access = async (files: Record<string, string>) =>
  category(await runDoctor(makeProject(files), { offline: true, useGit: false }), 'access');

const pkg = (extra: Record<string, string> = {}) =>
  JSON.stringify({ dependencies: { next: '15', react: '19', '@prisma/client': '6', ...extra } });
const WITH_AUTH = pkg({ 'next-auth': '5' });
const ids = (c: { findings: { id: string }[] }) => c.findings.map((f) => f.id);

const route = (method: string, body: string) => `import { prisma } from '@/lib/prisma';
export async function ${method}(req: Request) {
  const { id, email } = await req.json();
  ${body}
  return Response.json({ ok: true });
}
`;
const DELETE_POST = route('DELETE', 'await prisma.post.delete({ where: { id } });');

test('an anonymous DELETE under /contact is not a contact form', async () => {
  const c = await access({ 'package.json': WITH_AUTH, 'app/api/contact/route.ts': DELETE_POST });
  assert.deepEqual(ids(c), ['api-write-no-auth']);
  assert.ok(!c.passed.includes('Endpoints that change data check who is calling'));
});

test('an anonymous DELETE is flagged in an app with no sign-in library', async () => {
  const c = await access({ 'package.json': pkg(), 'app/api/posts/route.ts': DELETE_POST });
  assert.deepEqual(ids(c), ['api-write-no-auth']);
  assert.match(c.findings[0]!.why, /no sign-in anywhere/);
});

test('an update under /subscribe is flagged, a plain submission is not', async () => {
  const update = route('POST', 'await prisma.user.update({ where: { email }, data: { plan: "pro" } });');
  assert.deepEqual(ids(await access({ 'package.json': WITH_AUTH, 'app/api/subscribe/route.ts': update })), [
    'api-write-no-auth',
  ]);
  const submit = route('POST', 'await prisma.subscriber.create({ data: { email } });');
  for (const p of [WITH_AUTH, pkg()])
    assert.deepEqual(ids(await access({ 'package.json': p, 'app/api/subscribe/route.ts': submit })), []);
});

test('listing every subscriber or user to anyone is flagged; listing products is not', async () => {
  const list = (model: string) => `import { prisma } from '@/lib/prisma';
export async function GET() {
  return Response.json(await prisma.${model}.findMany());
}
`;
  for (const p of [WITH_AUTH, pkg()]) {
    assert.deepEqual(ids(await access({ 'package.json': p, 'app/api/contact/route.ts': list('subscriber') })), [
      'api-list-no-auth',
    ]);
    assert.deepEqual(ids(await access({ 'package.json': p, 'app/api/people/route.ts': list('user') })), [
      'api-list-no-auth',
    ]);
    assert.deepEqual(ids(await access({ 'package.json': p, 'app/api/products/route.ts': list('product') })), []);
  }
});

test('a signed-in or secret-protected handler, and a delete by unsubscribe token, stay quiet', async () => {
  const signedIn = `import { getServerSession } from 'next-auth';
import { prisma } from '@/lib/prisma';
export async function DELETE(req: Request) {
  const session = await getServerSession();
  if (!session) return new Response('no', { status: 401 });
  const { id } = await req.json();
  await prisma.post.delete({ where: { id, userId: session.user.id } });
  return Response.json({ ok: true });
}
`;
  assert.deepEqual(ids(await access({ 'package.json': WITH_AUTH, 'app/api/posts/route.ts': signedIn })), []);
  const secret = route(
    'DELETE',
    `if (req.headers.get('x-key') !== process.env.ADMIN_API_KEY) return new Response('no', { status: 401 });
  await prisma.post.delete({ where: { id } });`,
  );
  assert.deepEqual(ids(await access({ 'package.json': pkg(), 'app/api/posts/route.ts': secret })), []);
  const token = route('POST', 'await prisma.subscriber.delete({ where: { token: id } });');
  assert.deepEqual(ids(await access({ 'package.json': pkg(), 'app/api/unsubscribe/route.ts': token })), []);
});

test('a Python delete with no sign-in anywhere is flagged', async () => {
  const c = await access({
    'requirements.txt': 'fastapi\nsqlalchemy\n',
    'app/main.py': `from fastapi import FastAPI
app = FastAPI()

@app.delete("/items/{item_id}")
def remove(item_id: int, db=Depends(get_db)):
    db.delete(db.get(Item, item_id))
    db.commit()
    return {}
`,
  });
  assert.deepEqual(ids(c), ['api-write-no-auth']);
});
