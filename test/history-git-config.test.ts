import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { scanHistory } from '../src/history.js';
import { ProjectContext } from '../src/project.js';
import { fakeKey, gitOut, hasGit, makeProject } from './helpers.js';

/** A repository where `file` held a key in the first commit and is gone in the second. */
function removedKeyIn(file: string, config: [string, string][] = []): string {
  const dir = makeProject({
    'package.json': '{"name":"history"}',
    [file]: `const k = "${fakeKey(['sk', 'live', ''].join('_'), 24)}";\n`,
  });
  gitOut(dir, 'init', '-q');
  for (const [k, v] of config) gitOut(dir, 'config', k, v);
  gitOut(dir, 'add', '-A');
  gitOut(dir, 'commit', '-q', '-m', 'one');
  rmSync(join(dir, file));
  writeFileSync(join(dir, 'README.md'), '# history\n');
  gitOut(dir, 'add', '-A');
  gitOut(dir, 'commit', '-q', '-m', 'two');
  return dir;
}

const cases: [string, string, [string, string][]][] = [
  ['diff.noprefix', 'lib/pay.ts', [['diff.noprefix', 'true']]],
  ['diff.mnemonicPrefix', 'lib/pay.ts', [['diff.mnemonicPrefix', 'true']]],
  ['a file name outside ASCII', 'lib/café.ts', [['core.quotePath', 'true']]],
  [
    'both together',
    'lib/決済.ts',
    [
      ['diff.noprefix', 'true'],
      ['core.quotePath', 'true'],
    ],
  ],
];

for (const [label, file, config] of cases) {
  test(`--history finds a removed key with ${label}`, { skip: !hasGit() }, async () => {
    const dir = removedKeyIn(file, config);
    const result = await scanHistory(new ProjectContext(dir, {}));
    assert.deepEqual(
      // macOS can store names decomposed; compare them composed.
      result.findings.map((f) => [f.id, f.location?.file.normalize('NFC')]),
      [['secret-in-history', file]],
    );
  });
}
