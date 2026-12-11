import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { linkSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { coverageNotes } from '../src/core.js';
import { renderFixes } from '../src/fixes.js';
import { HISTORY_BYTE_CAP } from '../src/history.js';
import { runDoctor } from '../src/index.js';
import { renderReportMd } from '../src/report-md.js';
import { writeRegularFile } from '../src/safe-fs.js';
import { renderStepSummary } from '../src/summary.js';
import { gitOut, hasGit, makeProject, makeRepo } from './helpers.js';

const src = fileURLToPath(new URL('../../src/', import.meta.url));

test('a file is replaced by renaming a temp file over it, never rewritten in place', () => {
  const dir = makeProject({ 'a.md': 'old content\n' });
  linkSync(join(dir, 'a.md'), join(dir, 'same-file.md'));
  writeRegularFile(join(dir, 'a.md'), 'new content\n');
  assert.equal(readFileSync(join(dir, 'a.md'), 'utf8'), 'new content\n');
  // Writing in place would have changed the other name of the old file too, and a reader could see half of it.
  assert.equal(readFileSync(join(dir, 'same-file.md'), 'utf8'), 'old content\n');
  assert.deepEqual(readdirSync(dir).sort(), ['a.md', 'same-file.md']);
});

test('only safe-fs writes files', () => {
  const offenders = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && f !== 'safe-fs.ts')
    .filter((f) => /\b(?:writeFileSync|writeFile|createWriteStream)\s*\(/.test(readFileSync(join(src, f), 'utf8')));
  assert.deepEqual(offenders, []);
});

test('a history scan cut short says so everywhere and never says no keys were found', { skip: !hasGit() }, async () => {
  const dir = makeRepo({
    'package.json': JSON.stringify({ name: 'app', dependencies: { express: '^5' } }),
    'index.js': 'console.log(1);\n',
  });
  // More added text than the byte cap, in files that are not scanned as code.
  const line = `${'x'.repeat(1023)}\n`;
  writeFileSync(join(dir, 'big.dat'), line.repeat(Math.ceil(HISTORY_BYTE_CAP / line.length) + 16));
  gitOut(dir, 'add', '-A');
  gitOut(dir, 'commit', '-q', '-m', 'big');
  execFileSync('git', ['gc', '-q'], { cwd: dir, stdio: 'ignore' });

  const report = await runDoctor(dir, { offline: true, history: { depth: 500 } });
  const everything = [
    JSON.stringify(report),
    coverageNotes(report).join('\n'),
    renderStepSummary(report),
    renderReportMd(report),
    renderFixes(report),
  ];
  for (const output of everything) {
    assert.match(output, /stopped early/i);
    assert.doesNotMatch(output, /No removed keys found/i);
  }
});
