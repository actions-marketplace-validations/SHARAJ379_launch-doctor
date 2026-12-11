import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { runDoctor } from '../src/index.js';
import { category, fakeKey, gitOut, hasGit, makeProject, makeRepo } from './helpers.js';

// Google keys, built files under public/, and shallow clones (QA 5.11, 5.12, 5.16).

const GOOGLE = fakeKey(`AI${'za'}`, 35, 11);
const LIVE = fakeKey(`${'sk_'}${'live_'}`, 40);
const PKG = '{"name":"app","dependencies":{"next":"15","react":"19","@google/genai":"1"}}';

const secrets = async (files: Record<string, string>) =>
  category(
    await runDoctor(makeProject({ 'package.json': PKG, ...files }), { offline: true, useGit: false }),
    'secrets',
  );
const found = (c: { findings: { id: string; severity: string }[] }) => c.findings.map((f) => `${f.severity} ${f.id}`);

test('a Gemini key written next to the client is critical', async () => {
  for (const code of [
    `import { GoogleGenAI } from '@google/genai';\nexport const ai = new GoogleGenAI({ apiKey: '${GOOGLE}' });\n`,
    `const GEMINI_API_KEY = '${GOOGLE}';\nexport default GEMINI_API_KEY;\n`,
    `export const url = 'https://generativelanguage.googleapis.com/v1/models?key=${GOOGLE}';\n`,
  ]) {
    assert.deepEqual(found(await secrets({ 'lib/ai.ts': code })), ['critical google-api-key'], code.slice(0, 60));
  }
});

test('a Firebase web config and a browser Maps key are not a leak, but must be restricted', async () => {
  const firebase = `export const firebaseConfig = {\n  apiKey: '${GOOGLE}',\n  authDomain: 'x.firebaseapp.com',\n  projectId: 'x',\n};\n`;
  const restrict = (c: { manual: { id: string }[] }) => c.manual.some((m) => m.id === 'restrict-google-key');
  const fb = await secrets({ 'lib/firebase.ts': firebase });
  assert.deepEqual(found(fb), []);
  assert.ok(restrict(fb), 'a checklist item says to restrict the key');
  const maps = `'use client';\nexport const MAPS_KEY = '${GOOGLE}';\n`;
  const m1 = await secrets({ 'app/map.tsx': maps });
  assert.deepEqual(found(m1), []);
  assert.ok(restrict(m1));
  const django = `# demo key\nGOOGLE_MAP_API_KEY = "${GOOGLE}"\n`;
  const m2 = await secrets({ 'settings/base.py': django });
  assert.deepEqual(found(m2), []);
  assert.ok(restrict(m2));
  assert.ok(!restrict(await secrets({ 'lib/none.ts': 'export const x = 1;\n' })), 'no key, no checklist item');
});

test('another Google key in server code is critical', async () => {
  const c = await secrets({ 'server/translate.ts': `export const key = '${GOOGLE}';\n` });
  assert.deepEqual(found(c), ['critical google-api-key']);
});

for (const path of ['public/build/app.js', 'public/dist/assets/app.js', 'public/vendor/app.min.js']) {
  test(`a key in ${path} is found: it is served to every visitor`, async () => {
    const c = await secrets({ [path]: `var k="${LIVE}";` });
    assert.deepEqual(found(c), ['critical stripe-live-key']);
    assert.match(c.findings[0]!.why, /served to every visitor/);
    assert.ok(!c.passed.some((p) => /No known API key/.test(p)));
  });
}

test('built folders outside public/ are still not read', async () => {
  assert.deepEqual(found(await secrets({ 'dist/app.js': `var k="${LIVE}";` })), []);
});

test('--history on a shallow clone says older commits were not checked', { skip: !hasGit() }, async () => {
  const origin = makeRepo({ 'package.json': PKG, 'lib/pay.ts': `export const k = '${LIVE}';\n` });
  writeFileSync(join(origin, 'lib/pay.ts'), 'export const k = process.env.KEY;\n');
  gitOut(origin, 'commit', '-qam', 'remove key');
  const shallow = join(mkdtempSync(join(tmpdir(), 'launch-doctor-')), 'clone');
  gitOut(origin, 'clone', '-q', '--depth', '1', pathToFileURL(origin).href, shallow);
  const report = await runDoctor(shallow, { offline: true, history: { depth: 500 } });
  assert.match(report.historyCut ?? '', /shallow clone/);
  const c = category(report, 'secrets');
  assert.ok(!c.passed.some((p) => /No removed keys/.test(p)), c.passed.join('; '));
});
