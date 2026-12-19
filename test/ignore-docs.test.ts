import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileIgnore, matchesIgnore } from '../src/ignore.js';
import { runDoctor } from '../src/index.js';
import { fakeKey, makeProject } from './helpers.js';

// What docs/configuration.md says about .launchdoctorignore.

const left = (lines: string, path: string) => matchesIgnore(compileIgnore(lines), path);

test('the path patterns in the table leave out what it says', () => {
  assert.ok(left('legacy/', 'legacy/a.ts') && left('legacy/', 'src/legacy/a.ts'));
  assert.ok(left('scripts/seed.ts', 'scripts/seed.ts'));
  assert.ok(!left('scripts/seed.ts', 'app/scripts/seed.ts'));
  assert.ok(left('/notes.txt', 'notes.txt') && !left('/notes.txt', 'src/notes.txt'));
  assert.ok(left('*.fixture.ts', 'a/b/x.fixture.ts'));
  assert.ok(left('**/fixtures/*.ts', 'a/fixtures/x.ts') && !left('**/fixtures/*.ts', 'a/fixtures/deep/x.ts'));
  assert.ok(!left('*.fixture.ts\n!keep.fixture.ts', 'keep.fixture.ts'));
});

test('a path line hides a key in that file, and ! cannot reach into a folder that is left out', async () => {
  const key = `export const k = "${fakeKey(['sk', 'live', ''].join('_'), 28)}";\n`;
  const scan = async (ignore: string) => {
    const files = { 'package.json': '{"name":"a"}', 'legacy/keys.ts': key, '.launchdoctorignore': ignore };
    const r = await runDoctor(makeProject(files), { offline: true, useGit: false });
    return r.categories.flatMap((c) => c.findings).filter((f) => f.location?.file === 'legacy/keys.ts').length;
  };
  assert.ok((await scan('')) > 0);
  assert.equal(await scan('legacy/ # old code\n'), 0);
  assert.equal(await scan('legacy/\n!legacy/keys.ts\n'), 0);
});
