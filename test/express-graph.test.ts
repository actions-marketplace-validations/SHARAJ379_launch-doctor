import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { makeProject } from './helpers.js';

const WRITE = 'await prisma.note.create({ data: req.body }); res.json({ ok: true });';
const AUTHED = `if (!req.user) return res.status(401).end(); ${WRITE}`;
const express = "import express from 'express';\nconst app = express();\n";
const router = (body = WRITE, name = 'router') =>
  `import { Router } from 'express';\nconst ${name} = Router();\n${name}.post('/notes', async (req, res) => { ${body} });\nexport default ${name};\n`;

async function scan(files: Record<string, string>) {
  const dir = makeProject({
    'package.json': JSON.stringify({ dependencies: { express: '4', '@prisma/client': '5', passport: '0.7' } }),
    ...files,
  });
  const report = await runDoctor(dir, { offline: true });
  const access = report.categories.find((c) => c.id === 'access')!;
  return {
    open: access.findings.filter((f) => f.id === 'api-write-no-auth'),
    manual: access.manual.find((m) => m.id === 'express-unresolved'),
    passed: access.passed,
  };
}

const where = (r: Awaited<ReturnType<typeof scan>>) => r.open.map((f) => f.location?.file);

test('a named handler in the same file is analysed', async () => {
  const r = await scan({
    'src/server.js': `${express}async function createNote(req, res) { ${WRITE} }\napp.post('/api/notes', createNote);\n`,
  });
  assert.deepEqual(where(r), ['src/server.js']);
  assert.equal(r.open[0]!.location?.line, 3);
});

test('a named handler that checks sign-in is not reported', async () => {
  const r = await scan({
    'src/server.js': `${express}const createNote = async (req, res) => { ${AUTHED} };\napp.post('/api/notes', createNote);\n`,
  });
  assert.deepEqual(r.open, []);
  assert.equal(r.manual, undefined);
});

test('imported handlers: named, renamed default, member, require, wrapper and barrel', async () => {
  const fn = (body: string) => `async (req, res) => { ${body} }`;
  const cases: [string, string, Record<string, string>][] = [
    [
      'named',
      "import { createNote } from './h/notes.js';\napp.post('/a', createNote);",
      {
        'src/h/notes.js': `export const createNote = ${fn(WRITE)};\n`,
      },
    ],
    [
      'renamed default',
      "import make from './h/notes.js';\napp.post('/a', make);",
      {
        'src/h/notes.js': `export default async function somethingElse(req, res) { ${WRITE} }\n`,
      },
    ],
    [
      'member of a required module',
      "const notes = require('./h/notes');\napp.post('/a', notes.create);",
      {
        'src/h/notes.js': `exports.create = ${fn(WRITE)};\n`,
      },
    ],
    [
      'member of an exported object',
      "const notes = require('./h/notes');\napp.post('/a', notes.create);",
      {
        'src/h/notes.js': `const create = ${fn(WRITE)};\nmodule.exports = { create };\n`,
      },
    ],
    [
      'wrapped by a helper',
      "import { create } from './h/notes.js';\napp.post('/a', catchAsync(create));",
      {
        'src/h/notes.js': `export const create = catchAsync(${fn(WRITE)});\n`,
      },
    ],
    [
      'barrel',
      "import { create, other } from './h';\napp.post('/a', create);",
      {
        'src/h/index.js': "export * from './notes.js';\nexport { default as other } from './other.js';\n",
        'src/h/notes.js': `export const create = ${fn(WRITE)};\n`,
        'src/h/other.js': 'export default () => {};\n',
      },
    ],
    [
      'barrel of a default',
      "import { make } from './h';\napp.post('/a', make);",
      {
        'src/h/index.js': "export { default as make } from './notes.js';\n",
        'src/h/notes.js': `const impl = ${fn(WRITE)};\nexport default impl;\n`,
      },
    ],
  ];
  for (const [name, server, files] of cases) {
    const r = await scan({ 'src/server.js': `${express}${server}\n`, ...files });
    assert.equal(r.open.length, 1, name);
    assert.match(r.open[0]!.location!.file, /^src\/h\/notes\.js$/, name);
    assert.equal(r.manual, undefined, name);
  }
});

test("a sibling handler's sign-in check does not cover this one", async () => {
  const r = await scan({
    'src/server.js': `${express}import { create } from './h.js';\napp.post('/a', create);\n`,
    'src/h.js': `export async function create(req, res) { ${WRITE} }\nexport async function mine(req, res) { ${AUTHED} }\n`,
  });
  assert.equal(r.open.length, 1);
});

test('mount-level sign-in reaches a router in another file', async () => {
  const mounts = [
    "app.use('/api', requireAuth, router);",
    "app.use('/api', requireAuth);\napp.use('/api', router);",
    "app.use('/api', passport.authenticate('jwt'), router);",
    "app.use('/api', cors(), requireAuth, router);",
  ];
  for (const mount of mounts) {
    const r = await scan({
      'src/server.js': `${express}import router from './routes/notes.js';\n${mount}\n`,
      'src/routes/notes.js': router(),
    });
    assert.deepEqual(r.open, [], mount);
  }
});

test('a router mounted without sign-in is reported, with its full path', async () => {
  const r = await scan({
    'src/server.js': `${express}import notes from './routes/index.js';\napp.use('/api', notes);\n`,
    'src/routes/index.js':
      "import { Router } from 'express';\nimport sub from './notes.js';\nconst router = Router();\nrouter.use('/v1', sub);\nexport default router;\n",
    'src/routes/notes.js': router(),
  });
  assert.equal(r.open.length, 1);
  assert.match(r.open[0]!.title, /\/api\/v1\/notes/);
});

test('sign-in on the parent reaches a nested router', async () => {
  const r = await scan({
    'src/server.js': `${express}import api from './routes/index.js';\napp.use('/api', requireAuth, api);\n`,
    'src/routes/index.js':
      "import { Router } from 'express';\nimport sub from './notes.js';\nconst router = Router();\nrouter.use('/v1', sub);\nexport default router;\n",
    'src/routes/notes.js': router(),
  });
  assert.deepEqual(r.open, []);
});

test('a router mounted once with and once without sign-in is reported', async () => {
  const r = await scan({
    'src/server.js': `${express}import router from './routes/notes.js';\napp.use('/a', requireAuth, router);\napp.use('/b', router);\n`,
    'src/routes/notes.js': router(),
  });
  assert.equal(r.open.length, 1);
});

test('what cannot be followed needs manual review: no finding and no pass', async () => {
  const cases: Record<string, Record<string, string>> = {
    'handler from a factory': { 'src/server.js': `${express}const h = makeHandler(db);\napp.post('/a', h);\n` },
    'handler from a missing file': {
      'src/server.js': `${express}import { h } from './gone.js';\napp.post('/a', h);\n`,
    },
    'router from a missing file': {
      'src/server.js': `${express}import router from './gone.js';\napp.use('/api', requireAuth, router);\n`,
    },
    'a lost sign-in mount': {
      'src/server.js': `${express}app.use('/api', requireAuth, createRouter());\n`,
      'src/routes/notes.js': router(),
    },
  };
  for (const [name, files] of Object.entries(cases)) {
    const r = await scan(files);
    assert.deepEqual(r.open, [], name);
    assert.match(r.manual!.title, /^Needs manual review: /, name);
    assert.ok(!r.passed.some((p) => /sign-in|calling|signed-in|Request bodies/.test(p)), `${name}: ${r.passed}`);
  }
});

test('package handlers and middleware are not reported as unresolved', async () => {
  const r = await scan({
    'src/server.js': `${express}import helmet from 'helmet';\nimport { errorHandler } from './errors.js';\napp.use(helmet());\napp.use(errorHandler);\napp.get('/docs', express.static('docs'));\napp.get('/login', passport.authenticate('google'));\n`,
    'src/errors.js': 'export function errorHandler(err, req, res, next) { res.status(500).end(); }\n',
  });
  assert.equal(r.manual, undefined);
});

test('a chained Router().use() mount is followed, and an Oak router is not flagged for review', async () => {
  const chained = await scan({
    'src/main.js': `${express}import routes from './routes.js';\napp.use(routes);\n`,
    'src/routes.js':
      "import { Router } from 'express';\nimport notes from './notes.js';\nconst api = Router().use(notes);\nexport default Router().use('/api', api);\n",
    'src/notes.js': router(),
  });
  assert.equal(chained.manual, undefined);
  assert.equal(chained.open.length, 1);
  const oak = await scan({
    'src/server.js': "import { Router } from 'oak';\nconst router = new Router();\napp.use(router.routes());\n",
  });
  assert.equal(oak.manual, undefined);
});

test("a shared record is not another user's; one owned through its parent is", async () => {
  const run = async (files: Record<string, string>) => {
    const dir = makeProject({
      'package.json': JSON.stringify({ dependencies: { express: '4', sequelize: '6' } }),
      'src/server.js': `${express}import r from './r.js';\napp.use('/api', requireAuth, r);\n`,
      ...files,
    });
    const report = await runDoctor(dir, { offline: true });
    const access = report.categories.find((c) => c.id === 'access')!;
    return access.findings.filter((f) => f.id === 'missing-ownership-check').length;
  };
  const route = (model: string, extra = '') =>
    `import { Router } from 'express';\nconst router = Router();\n${extra}router.delete('/:id', async (req, res) => { await ${model}.destroy({ where: { id: req.params.id } }); res.end(); });\nexport default router;\n`;
  const define = (name: string, fields: string) => `export const ${name} = db.define('${name}', { ${fields} });\n`;
  assert.equal(await run({ 'src/r.js': route('Item'), 'src/m.js': define('Item', 'title: STRING') }), 0);
  assert.equal(await run({ 'src/r.js': route('Item'), 'src/m.js': define('Item', 'userId: INTEGER') }), 1);
  const owned = `${define('Board', 'userId: INTEGER')}${define('Task', 'boardId: INTEGER')}`;
  assert.equal(await run({ 'src/r.js': route('Task'), 'src/m.js': owned }), 1);
  for (const guard of [
    "router.use(authorize(['admin']));\n",
    "router.use((req, res, next) => { if (req.user.role !== 'admin') return res.status(403).end(); next(); });\n",
  ]) {
    const files = { 'src/r.js': route('Item', guard), 'src/m.js': define('Item', 'userId: INTEGER') };
    assert.equal(await run(files), 0, guard);
  }
});

test('require().name handlers are followed; a Vue app.use(router) is left alone', async () => {
  const r = await scan({
    'src/server.js': `${express}app.post('/a', require('./h').create);\n`,
    'src/h.js': `exports.create = async (req, res) => { ${WRITE} };\n`,
    'client/main.js':
      "import { createApp } from 'vue';\nimport router from './router';\nconst app = createApp({});\napp.use(router);\n",
  });
  assert.equal(r.open.length, 1);
  assert.equal(r.manual, undefined);
});
