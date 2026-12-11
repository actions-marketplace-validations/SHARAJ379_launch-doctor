import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileIgnore, matchesGitignore, matchesIgnore } from '../src/ignore.js';
import { runDoctor } from '../src/index.js';
import { MAX_IGNORE_LINES } from '../src/project.js';
import { makeProject } from './helpers.js';

test('ignore globs keep their meaning', () => {
  const cases: [string, string, boolean][] = [
    ['legacy/', 'legacy/a.ts', true], // matches the "legacy" folder name in the path
    ['legacy', 'legacy', true],
    ['*.ts', 'src/a.ts', true],
    ['*.ts', 'src/a.tsx', false],
    ['src/*.ts', 'src/a.ts', true],
    ['src/*.ts', 'src/x/a.ts', false],
    ['src/**/*.ts', 'src/x/y/a.ts', true],
    ['src/**', 'src/x/y/a.ts', true],
    ['**/*.fixture.ts', 'a/b/c.fixture.ts', true],
    ['**/.env', '.env', true],
    ['**/.env', 'apps/web/.env', true],
    ['a?c.ts', 'abc.ts', true],
    ['a?c.ts', 'a/c.ts', false],
    ['/root.ts', 'root.ts', true],
    ['/root.ts', 'x/root.ts', false],
    ['a.b', 'axb', false], // "." is a plain character
    ['src/***.ts', 'src/x/a.ts', true], // three stars are "**"
    ['a/**/**/b', 'a/x/y/b', true],
  ];
  for (const [glob, path, expected] of cases) {
    assert.equal(matchesGitignore(glob, path), expected, `${glob} vs ${path}`);
  }
  assert.equal(matchesGitignore('*.ts\n!keep.ts', 'keep.ts'), false, 'a later ! rule un-ignores');
  assert.equal(matchesGitignore('*.ts\n!keep.ts\n*.ts', 'keep.ts'), true, 'the last matching rule wins');
});

/** The regex-based matcher used before 0.4.0, kept here to check the new one gives the same answers. */
function oldMatches(gitignore: string, path: string): boolean {
  const toRe = (glob: string) => {
    let re = '';
    for (let i = 0; i < glob.length; i++) {
      const ch = glob[i]!;
      if (ch === '*') {
        if (glob[i + 1] === '*') {
          re += '.*';
          i++;
        } else re += '[^/]*';
      } else if (ch === '?') re += '[^/]';
      else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}$`);
  };
  let ignored = false;
  const name = path.split('/').at(-1)!;
  for (const raw of gitignore.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    if (negate) line = line.slice(1);
    line = line.replace(/\/+$/, '');
    let anyDepth = false;
    while (line.startsWith('**/')) {
      line = line.slice(3);
      anyDepth = true;
    }
    const anchored = line.startsWith('/') || line.includes('/');
    line = line.replace(/^\//, '');
    if (!line) continue;
    const re = toRe(line);
    const segments = path.split('/');
    const hit = !anchored
      ? re.test(name) || segments.some((s) => re.test(s))
      : anyDepth
        ? segments.some((_, i) => re.test(segments.slice(i).join('/')))
        : re.test(path);
    if (hit) ignored = !negate;
  }
  return ignored;
}

test('the new matcher gives the same answers as the old one on ordinary globs', () => {
  const globs = [
    'legacy/',
    '*.ts',
    '*.test.*',
    'src/*.ts',
    'src/**/*.ts',
    'src/**',
    '**/*.fixture.ts',
    '**/.env',
    '**/node_modules',
    'a?c.ts',
    '/root.ts',
    'docs/**/*.md',
    '*.min.js',
    'scripts',
    '!keep.ts',
    'app/(marketing)/**',
    'x*y*z',
    '**/generated/*.ts',
  ];
  const paths = [
    'legacy/a.ts',
    'src/a.ts',
    'src/x/a.ts',
    'src/x/y/a.tsx',
    'a/b/c.fixture.ts',
    '.env',
    'apps/web/.env',
    'abc.ts',
    'a/c.ts',
    'root.ts',
    'x/root.ts',
    'docs/a/b.md',
    'public/app.min.js',
    'scripts/seed.ts',
    'keep.ts',
    'app/(marketing)/page.tsx',
    'xaybz',
    'lib/generated/types.ts',
    'a.test.js',
  ];
  for (const g of globs) {
    for (const p of paths) assert.equal(matchesGitignore(g, p), oldMatches(g, p), `${g} vs ${p}`);
  }
  const combined = globs.join('\n');
  for (const p of paths) assert.equal(matchesGitignore(combined, p), oldMatches(combined, p), `all rules vs ${p}`);
});

test('globs that made the old regex matcher backtrack match in linear time', () => {
  const globs = [
    '**/**/**/**/*',
    `${'**/'.repeat(40)}x`,
    `${'*'.repeat(60)}.ts`,
    `${'a*'.repeat(40)}b`,
    `${'?*'.repeat(40)}z`,
    '[[[[[[[[',
    `${'(a|a)*'.repeat(10)}`,
  ];
  const rules = compileIgnore(globs.join('\n'));
  const paths = [`${'a'.repeat(200)}`, `${'a/'.repeat(100)}c`, `src/${'sub/'.repeat(12)}${'a'.repeat(60)}.tsx`];
  const started = Date.now();
  for (let i = 0; i < 200; i++) for (const p of paths) matchesIgnore(rules, p);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test(`only the first ${MAX_IGNORE_LINES} lines of .launchdoctorignore are used, and the report says so`, async () => {
  const lines = Array.from({ length: MAX_IGNORE_LINES + 250 }, (_, i) => `src/missing${i}/**/*.ts`);
  const dir = makeProject({
    'package.json': '{"name":"x"}',
    'index.js': 'x\n',
    '.launchdoctorignore': lines.join('\n'),
  });
  const report = await runDoctor(dir, { offline: true });
  assert.equal(report.ignoreLinesSkipped, 250);
  const small = makeProject({ 'package.json': '{"name":"x"}', '.launchdoctorignore': 'src/a.ts\n' });
  assert.equal((await runDoctor(small, { offline: true })).ignoreLinesSkipped, undefined);
});

test('a 100,000-line ignore file and 1,500 files scan in seconds', async () => {
  const files: Record<string, string> = { 'package.json': '{"name":"x"}' };
  for (let i = 0; i < 1500; i++) files[`src/m${i}.ts`] = `export const a${i} = 1;\n`;
  const lines: string[] = [];
  for (let i = 0; i < 100_000; i++) lines.push(i % 2 ? `src/missing${i}/**/*.ts` : `**/dir${i}/*`);
  files['.launchdoctorignore'] = lines.join('\n');
  const dir = makeProject(files);
  const started = Date.now();
  await runDoctor(dir, { offline: true });
  assert.ok(Date.now() - started < 20_000, `took ${Date.now() - started} ms`);
});
