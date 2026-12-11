import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  type GradeEntry,
  loadGrades,
  MAX_GRADE_ENTRIES,
  recordGrade,
  renderBadge,
  renderGradeTable,
} from '../src/grades.js';
import { hasGit, makeProject, makeRepo } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

function run(args: string[]) {
  return spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
}

const entry = (over: Partial<GradeEntry> = {}): GradeEntry => ({
  date: '2026-11-30T10:00:00.000Z',
  grade: 'B',
  score: 82,
  critical: 0,
  warning: 2,
  manual: 4,
  version: '0.4.1',
  ...over,
});

const CLEAN = {
  'package.json': '{"name":"graded-app","dependencies":{"react":"^19"}}',
  'src/index.ts': 'export const hello = 1;\n',
};

test('--record saves the grade and the badge, and the next run shows it', () => {
  const dir = makeProject(CLEAN);
  const first = run([dir, '--offline', '--no-file', '--record']);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Recorded grade [A-F] in \.launchdoctor\/grades\.json and \.launchdoctor\/badge\.svg/);
  assert.doesNotMatch(first.stdout, /Last recorded grade/, 'nothing was recorded before the first run');

  const saved = loadGrades(dir);
  assert.equal(saved.length, 1);
  assert.equal(
    saved[0]!.version,
    JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version,
  );
  const badge = readFileSync(join(dir, '.launchdoctor', 'badge.svg'), 'utf8');
  assert.match(badge, new RegExp(`aria-label="launch doctor: ${saved[0]!.grade}"`));

  const second = run([dir, '--offline', '--no-file']);
  assert.match(second.stdout, new RegExp(`Last recorded grade: ${saved[0]!.grade} \\(${saved[0]!.score}\\) on `));
  assert.equal(loadGrades(dir).length, 1, 'only --record adds to the history');

  const table = run(['grades', dir]);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /Date\s+Grade\s+Score/);
  const json = run(['grades', dir, '--json']);
  assert.equal(JSON.parse(json.stdout).length, 1);
});

test('the recorded files are not scanned as part of the project', () => {
  const dir = makeProject(CLEAN);
  run([dir, '--offline', '--no-file', '--record']);
  const before = JSON.parse(run([dir, '--offline', '--json']).stdout).filesScanned;
  writeFileSync(join(dir, '.launchdoctor', 'notes.md'), '# notes\n');
  assert.equal(JSON.parse(run([dir, '--offline', '--json']).stdout).filesScanned, before);
});

test('--record refuses partial scans and the demo', () => {
  const dir = makeProject(CLEAN);
  for (const args of [
    ['--only', 'secrets'],
    ['--skip', 'legal'],
  ]) {
    const res = run([dir, '--offline', '--no-file', '--record', ...args]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /whole project/);
  }
  assert.match(run(['--demo', '--record']).stderr, /real project folder/);
  assert.ok(!existsSync(join(dir, '.launchdoctor')));
});

test('--record with --changed is refused', { skip: !hasGit() }, () => {
  const dir = makeRepo(CLEAN);
  const res = run([dir, '--changed', '--record']);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /--changed .* can't be used with --record/);
});

test('the commit is recorded in a git repository', { skip: !hasGit() }, () => {
  const dir = makeRepo(CLEAN);
  run([dir, '--offline', '--no-file', '--record']);
  assert.match(loadGrades(dir)[0]!.commit ?? '', /^[0-9a-f]{12}$/);
});

test('the history keeps the newest entries only', () => {
  const dir = makeProject(CLEAN);
  for (let i = 0; i < MAX_GRADE_ENTRIES + 5; i++) recordGrade(dir, entry({ score: i % 101 }));
  const saved = loadGrades(dir);
  assert.equal(saved.length, MAX_GRADE_ENTRIES);
  assert.equal(saved.at(-1)!.score, (MAX_GRADE_ENTRIES + 4) % 101);
});

test('a hostile grades.json is read safely: bad entries are dropped, text is never trusted', () => {
  const dir = makeProject(CLEAN);
  mkdirSync(join(dir, '.launchdoctor'));
  writeFileSync(
    join(dir, '.launchdoctor', 'grades.json'),
    JSON.stringify({
      tool: 'launch-doctor',
      version: 1,
      entries: [
        entry(),
        entry({ grade: '<script>' as never }),
        entry({ score: 1000 }),
        entry({ commit: '$(touch pwned)' }),
        entry({ version: '\u001b[31mred' }),
        entry({ date: 'yesterday' }),
        { ...entry(), critical: -1 },
        'not an entry',
        null,
      ],
    }),
  );
  const saved = loadGrades(dir);
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0], entry());

  writeFileSync(join(dir, '.launchdoctor', 'grades.json'), '{ not json');
  assert.deepEqual(loadGrades(dir), []);
});

test('a symlinked .launchdoctor folder or grades file is never written through', (t) => {
  const dir = makeProject(CLEAN);
  const outside = makeProject({ 'keep.txt': 'keep' });
  try {
    symlinkSync(outside, join(dir, '.launchdoctor'), 'junction');
  } catch {
    t.skip('symlinks are not available here');
    return;
  }
  assert.throws(() => recordGrade(dir, entry()), /link or a special file/);
  assert.ok(!existsSync(join(outside, 'grades.json')));
  assert.ok(!existsSync(join(outside, 'badge.svg')));
});

test('the badge is a self-contained SVG with the grade, and text contrast is enough', () => {
  for (const grade of ['A', 'B', 'C', 'D', 'F'] as const) {
    const svg = renderBadge(grade);
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svg, new RegExp(`<title>launch doctor: ${grade}</title>`));
    assert.doesNotMatch(svg, /https?:\/\/(?!www\.w3\.org)/, 'no external references');

    // White text needs at least 4.5:1 against the grade's color (WCAG AA).
    const hex = /<rect x="\d+" width="\d+" height="20" fill="#([0-9a-f]{6})"/.exec(svg)![1]!;
    const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const [r, g, b] = [0, 2, 4].map((i) => lin(Number.parseInt(hex.slice(i, i + 2), 16) / 255));
    const luminance = 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    assert.ok(1.05 / (luminance + 0.05) >= 4.5, `grade ${grade} (#${hex})`);
  }
});

test('the grades table lists the newest first', () => {
  const out = renderGradeTable([entry({ date: '2026-11-01T00:00:00Z', grade: 'D' }), entry({ grade: 'A', score: 95 })]);
  assert.ok(out.indexOf('2026-11-30') < out.indexOf('2026-11-01'));
  assert.match(renderGradeTable([]), /No grades recorded yet/);
});
