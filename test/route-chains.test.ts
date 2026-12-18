import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { category, makeProject } from './helpers.js';

// router.route('/notes').get(...).post(...): one path, a handler per chained method.

const open = async (body: string, before = '') => {
  const r = await runDoctor(
    makeProject({
      'package.json': JSON.stringify({
        name: 'api',
        dependencies: { express: '^5', '@prisma/client': '^6', jsonwebtoken: '^9' },
      }),
      'src/session.ts':
        "import jwt from 'jsonwebtoken';\nexport const who = (t: string) => jwt.verify(t, process.env.JWT_SECRET!);\n",
      'src/routes/notes.ts': `import express from 'express';
import { prisma } from '../db';
const router = express.Router();
${before}
${body}
export default router;
`,
    }),
    { offline: true, useGit: false },
  );
  return category(r, 'access').findings.filter((f) => f.id === 'api-write-no-auth');
};

const write = 'async (req, res) => { await prisma.note.create({ data: { title: "x" } }); res.json({}); }';
const read = 'async (req, res) => { res.json([]); }';

test('a write in a chained route with no sign-in is reported, with its method and path', async () => {
  const found = await open(`router.route('/notes').post(${write});`);
  assert.equal(found.length, 1);
  assert.match(found[0]!.title, /POST \/notes/);
});

test('a later method in the chain is read too, across lines', async () => {
  const found = await open(`router\n  .route('/notes')\n  .get(${read})\n  .post(${write});`);
  assert.equal(found.length, 1);
  assert.match(found[0]!.title, /POST \/notes/);
});

test('a handler passed by name is followed', async () => {
  const found = await open("router.route('/notes').post(createNote);", `const createNote = ${write};`);
  assert.equal(found.length, 1);
});

test('sign-in middleware on the method is accepted', async () => {
  assert.deepEqual(await open(`router.route('/notes').get(${read}).post(requireAuth, ${write});`), []);
});

test('sign-in given with .all() covers the methods after it', async () => {
  assert.deepEqual(await open(`router.route('/notes').all(requireAuth).post(${write});`), []);
});

test('sign-in on one method does not cover the next', async () => {
  const found = await open(`router.route('/notes').get(requireAuth, ${read}).post(${write});`);
  assert.equal(found.length, 1);
});

test('an earlier router.use(requireAuth) covers the chain', async () => {
  assert.deepEqual(await open(`router.route('/notes').post(${write});`, 'router.use(requireAuth);'), []);
});

test('a read-only chain is not reported', async () => {
  assert.deepEqual(await open(`router.route('/notes').get(${read});`), []);
});
