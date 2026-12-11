import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { fakeKey, git, hasGit, ids, makeProject } from './helpers.js';

// UTF-16 files are read, and a file that cannot be decoded is not passed (QA 5.2).

const LIVE = fakeKey(`${'sk_'}${'live_'}`, 40);
const BOM = '﻿';

const le = (text: string) => Buffer.from(text, 'utf16le');
const be = (text: string) => Buffer.from(text, 'utf16le').swap16();

const app = () =>
  makeProject({
    'package.json': '{"name":"app","dependencies":{"next":"15","react":"19"}}',
    'app/page.tsx': 'export default function Page() {\n  return <h1>Hi</h1>;\n}\n',
    'lib/a.ts': 'export const a = 1;\n',
    'lib/b.ts': 'export const b = 2;\n',
  });

for (const [name, bytes] of [
  ['little endian with a BOM', le(`${BOM}STRIPE_SECRET_KEY=${LIVE}\r\n`)],
  ['little endian without a BOM', le(`STRIPE_SECRET_KEY=${LIVE}\r\n`)],
  ['big endian with a BOM', be(`${BOM}STRIPE_SECRET_KEY=${LIVE}\n`)],
  ['big endian without a BOM', be(`STRIPE_SECRET_KEY=${LIVE}\n`)],
] as const) {
  test(`a committed .env in UTF-16, ${name}, is read`, { skip: !hasGit() }, async () => {
    const dir = app();
    writeFileSync(join(dir, '.env'), bytes);
    git(dir, 'init', '-q');
    git(dir, 'add', '-A');
    const report = await runDoctor(dir, { offline: true });
    assert.ok(ids(report).includes('env-committed'), ids(report).join(', '));
    assert.equal(report.grade, 'F');
    assert.equal(report.notRead, undefined);
  });
}

test('a key in a UTF-16 source file is found, on the right line', async () => {
  const dir = app();
  writeFileSync(join(dir, 'lib/pay.ts'), le(`${BOM}// payments\r\nexport const key = "${LIVE}";\r\n`));
  const report = await runDoctor(dir, { offline: true, useGit: false });
  const found = report.categories[0]!.findings.find((f) => f.location?.file === 'lib/pay.ts');
  assert.equal(found?.location?.line, 2);
});

test('a text file that cannot be decoded is listed as not checked', async () => {
  const dir = app();
  writeFileSync(join(dir, 'lib/odd.ts'), Buffer.from([0xff, 0xfe, 0, 0, 65, 0, 0, 0]));
  writeFileSync(join(dir, 'lib/binary.json'), Buffer.alloc(64));
  const report = await runDoctor(dir, { offline: true, useGit: false });
  assert.deepEqual(report.notRead, [{ reason: 'undecodable', count: 2, paths: ['lib/binary.json', 'lib/odd.ts'] }]);
  assert.doesNotMatch(report.verdict, /Nice work/);
});

test('a UTF-16 .gitignore hides nothing, as in git', async () => {
  const dir = app();
  writeFileSync(join(dir, '.env'), `STRIPE_SECRET_KEY=${LIVE}\n`);
  writeFileSync(join(dir, '.gitignore'), le(`${BOM}.env\r\n`));
  const report = await runDoctor(dir, { offline: true, useGit: false });
  assert.ok(
    ids(report).some((id) => id.startsWith('env-')),
    ids(report).join(', '),
  );
});

test('a UTF-16 .launchdoctorignore is understood', async () => {
  const dir = app();
  writeFileSync(join(dir, 'lib/k.ts'), `export const key = "${LIVE}";\n`);
  writeFileSync(join(dir, '.launchdoctorignore'), le(`${BOM}lib/k.ts\r\n`));
  const report = await runDoctor(dir, { offline: true, useGit: false });
  assert.deepEqual(report.notRead, [{ reason: 'ignored', count: 1, paths: ['lib/k.ts'] }]);
});
