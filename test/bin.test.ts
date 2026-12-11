import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stripComments } from '../src/comments.js';
import { cliEnv } from './helpers.js';

const BIN = fileURLToPath(new URL('../src/bin.cjs', import.meta.url));

/** Run the entry point as if Node reported this version. */
function runAs(nodeVersion: string, args: string[] = []) {
  const script = `Object.defineProperty(process.versions, 'node', { value: ${JSON.stringify(nodeVersion)} }); process.argv.splice(1, 0, ${JSON.stringify(BIN)}); require(${JSON.stringify(BIN)});`;
  return spawnSync(process.execPath, ['-e', script, ...args], { encoding: 'utf8', env: cliEnv() });
}

test('package.json runs the version-checking entry point', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.bin['launch-doctor'], 'dist/src/bin.cjs');
});

test('an old Node gets one clear message and exit code 1', () => {
  for (const old of ['18.19.0', '20.11.1', '21.7.3', '8.17.0']) {
    const res = runAs(old);
    assert.equal(res.status, 1, old);
    assert.equal(res.stdout, '');
    assert.ok(res.stderr.includes(`needs Node.js 22 or newer, but this is Node.js ${old}.`), res.stderr);
    assert.match(res.stderr, /https:\/\/nodejs\.org\/en\/download/);
    assert.match(res.stderr, /nvm install 22 \(or fnm install 22\)/);
  }
});

test('Node 22 and newer start the real program', () => {
  const res = spawnSync(process.execPath, [BIN, '--version'], { encoding: 'utf8', env: cliEnv() });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^\d+\.\d+\.\d+/);
});

test('the entry point uses only old syntax, so it parses on old Node versions', () => {
  // Comments are blanked first: they are allowed to mention anything.
  const code = stripComments(readFileSync(BIN, 'utf8'), 'bin.cjs');
  const banned: [RegExp, string][] = [
    [/=>/, 'arrow function'],
    [/`/, 'template string'],
    [/\b(?:let|const|class|async|await)\b/, 'ES2015+ keyword'],
    [/\?\.|\?\?/, 'optional chaining or ??'],
    [/^\s*import\s|^\s*export\s/m, 'import or export statement'],
    [/,\s*\)/, 'trailing comma in a call'],
  ];
  for (const [re, what] of banned) assert.doesNotMatch(code, re, `bin.cjs uses ${what}`);
});
