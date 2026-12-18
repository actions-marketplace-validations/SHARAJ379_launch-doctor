import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { category, makeProject } from './helpers.js';

// Fastify routes registered on `fastify`, and sign-in added with addHook.

const scan = (files: Record<string, string>) =>
  runDoctor(
    makeProject({
      'package.json': JSON.stringify({
        name: 'api',
        dependencies: { fastify: '^5', '@prisma/client': '^6', jsonwebtoken: '^9' },
      }),
      'src/session.ts':
        "import jwt from 'jsonwebtoken';\nexport const who = (t: string) => jwt.verify(t, process.env.JWT_SECRET!);\n",
      ...files,
    }),
    { offline: true, useGit: false },
  );
const access = async (files: Record<string, string>) => category(await scan(files), 'access');
const open = async (files: Record<string, string>) =>
  (await access(files)).findings.filter((f) => f.id === 'api-write-no-auth');

const plugin = (before: string, options = '') => `import type { FastifyInstance } from 'fastify';
import { prisma } from '../db';
export default async function notes(fastify: FastifyInstance) {
${before}
  fastify.post('/notes', ${options}async (request, reply) => {
    return prisma.note.create({ data: { title: 'x' } });
  });
}
`;

test('a write registered with fastify.post and no sign-in is reported', async () => {
  const found = await open({ 'src/routes/notes.ts': plugin('') });
  assert.deepEqual(
    found.map((f) => f.location?.file),
    ['src/routes/notes.ts'],
  );
});

test('a sign-in preHandler on the route is accepted', async () => {
  assert.deepEqual(await open({ 'src/routes/notes.ts': plugin('', '{ preHandler: [requireAuth] }, ') }), []);
  assert.deepEqual(await open({ 'src/routes/notes.ts': plugin('', '{ onRequest: [fastify.authenticate] }, ') }), []);
});

test('a sign-in hook added earlier in the file is accepted', async () => {
  for (const hook of [
    "  fastify.addHook('onRequest', fastify.authenticate);",
    "  fastify.addHook('preHandler', requireUser);",
    "  fastify.addHook('onRequest', async (request) => {\n    await request.jwtVerify();\n  });",
  ])
    assert.deepEqual(await open({ 'src/routes/notes.ts': plugin(hook) }), [], hook);
});

test('a hook that does not sign anyone in does not hide the finding', async () => {
  const hook = "  fastify.addHook('onRequest', async (request) => {\n    request.log.info('hit');\n  });";
  assert.equal((await open({ 'src/routes/notes.ts': plugin(hook) })).length, 1);
});

test('a sign-in hook added after the route does not cover it', async () => {
  const code = plugin('').replace(/\n}\n$/, "\n  fastify.addHook('onRequest', fastify.authenticate);\n}\n");
  assert.equal((await open({ 'src/routes/notes.ts': code })).length, 1);
});

test('with a sign-in hook in another file, the route is listed as not checked and not reported', async () => {
  const c = await access({
    'src/routes/notes.ts': plugin(''),
    'src/app.ts': `import Fastify from 'fastify';
import notes from './routes/notes';
const app = Fastify();
app.addHook('onRequest', requireAuth);
app.register(notes);
`,
  });
  assert.deepEqual(
    c.findings.filter((f) => f.id === 'api-write-no-auth'),
    [],
  );
  assert.match(c.manual.find((m) => m.id === 'express-unresolved')?.how ?? '', /sign-in for POST \/notes/);
});

test('an object called fastify in a project without Fastify is not read as routes', async () => {
  const r = await runDoctor(
    makeProject({
      'package.json': JSON.stringify({ name: 'api', dependencies: { express: '^5', '@prisma/client': '^6' } }),
      'src/routes/notes.ts':
        "fastify.post('/notes', async (request, reply) => {\n  return prisma.note.create({ data: {} });\n});\n",
    }),
    { offline: true, useGit: false },
  );
  assert.deepEqual(
    r.categories.flatMap((c) => c.findings).filter((f) => f.id === 'api-write-no-auth'),
    [],
  );
});
