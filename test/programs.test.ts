import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, sep } from 'node:path';
import { test } from 'node:test';
import { findClip, findProgram } from '../src/programs.js';

const onlyWindows = { skip: process.platform !== 'win32' && 'Windows only' };

/** A folder to scan and a folder outside it, both with files named git.exe and clip.exe. */
function setup() {
  const top = realpathSync.native(mkdtempSync(join(tmpdir(), 'launch-doctor-programs-')));
  const scanned = join(top, 'app');
  const safe = join(top, 'safe');
  const folders = [scanned, join(scanned, 'bin'), join(scanned, 'node_modules', '.bin'), safe];
  for (const dir of folders) {
    mkdirSync(dir, { recursive: true });
    for (const name of ['git.exe', 'clip.exe']) writeFileSync(join(dir, name), '');
  }
  return { top, scanned, safe };
}

test('the resolver never returns a path inside the scanned folder', onlyWindows, () => {
  const { top, scanned, safe } = setup();
  const link = join(top, 'link');
  symlinkSync(join(scanned, 'bin'), link, 'junction');
  const unsafe = [
    '',
    '.',
    'bin',
    '.\\bin',
    '\\',
    scanned,
    `"${scanned}"`,
    `${scanned}${sep}`,
    scanned.toUpperCase(),
    scanned.replace(/\\/g, '/'),
    join(scanned, 'bin'),
    join(safe, '..', 'app', 'bin'),
    join(scanned, 'node_modules', '.bin'),
    link,
  ];
  for (const entry of unsafe) {
    assert.equal(findProgram('git', scanned, { Path: entry }), null, entry);
    const found = findProgram('git', scanned, { Path: [entry, safe].join(delimiter) });
    assert.equal(found?.file, join(safe, 'git.exe'), entry);
  }
  assert.equal(findProgram('git', scanned, { Path: unsafe.join(delimiter) }), null);
});

test('when a subfolder of a repository is scanned, the whole repository is excluded', onlyWindows, () => {
  const { scanned, safe } = setup();
  mkdirSync(join(scanned, '.git'));
  const sub = join(scanned, 'web');
  mkdirSync(sub);
  assert.equal(findProgram('git', sub, { Path: join(scanned, 'bin') }), null);
  assert.equal(findProgram('git', sub, { Path: safe })?.file, join(safe, 'git.exe'));
});

test('the current directory is not looked in', onlyWindows, () => {
  const { top, scanned, safe } = setup();
  const elsewhere = join(top, 'elsewhere');
  mkdirSync(elsewhere);
  writeFileSync(join(elsewhere, 'git.exe'), '');
  const before = process.cwd();
  process.chdir(elsewhere);
  try {
    assert.equal(findProgram('git', scanned, { Path: elsewhere }), null);
    assert.equal(findProgram('git', scanned, { Path: [elsewhere, safe].join(delimiter) })?.file, join(safe, 'git.exe'));
  } finally {
    process.chdir(before);
  }
});

test('the child environment has only the safe PATH entries, and no lookup in the working folder', onlyWindows, () => {
  const { scanned, safe } = setup();
  const found = findProgram('git', scanned, { Path: ['.', scanned, safe].join(delimiter), OTHER: 'kept' });
  assert.deepEqual(found?.env, { OTHER: 'kept', PATH: safe, NoDefaultCurrentDirectoryInExePath: '1' });
});

test('clip comes from %SystemRoot%\\System32, whatever PATH says', onlyWindows, () => {
  const { top, scanned } = setup();
  const root = join(top, 'Windows');
  mkdirSync(join(root, 'System32'), { recursive: true });
  assert.equal(findClip({ SystemRoot: root, Path: scanned }), null);
  copyFileSync(join(scanned, 'clip.exe'), join(root, 'System32', 'clip.exe'));
  assert.equal(findClip({ SystemRoot: root, Path: scanned })?.file, join(root, 'System32', 'clip.exe'));
  assert.equal(findClip({ SystemRoot: 'Windows', Path: scanned }), null);
  assert.equal(findClip({ Path: scanned }), null);
});
