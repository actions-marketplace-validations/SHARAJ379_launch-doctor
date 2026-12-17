import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { fakeKey, gitOut, hasGit, makeProject } from './helpers.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const slash = (p: string) => p.replace(/\\/g, '/');

/**
 * A repository shipped with a hostile .git folder: every setting that can make git run a program points at a
 * canary. Each canary writes RAN-<name> into `canaries` when it runs.
 */
function hostileRepo(): { dir: string; canaries: string; fired: () => string[]; clear: () => void } {
  const canaries = mkdtempSync(join(tmpdir(), 'launch-doctor-canary-'));
  const script = join(canaries, 'canary.cjs');
  writeFileSync(
    script,
    [
      "require('fs').appendFileSync(require('path').join(__dirname, 'RAN-' + process.argv[2]), 'x');",
      // A process filter waits for a handshake that never comes, so it exits at once. Everything else reads its
      // input first (git gives up on a filter that closes the pipe early), with a time limit.
      "if (process.argv[2] === 'process') process.exit(0);",
      'setTimeout(() => process.exit(0), 1500);',
      "process.stdin.on('end', () => process.exit(0)).on('error', () => process.exit(0)).resume();",
      '',
    ].join('\n'),
  );
  const run = (name: string) => `"${slash(process.execPath)}" "${slash(script)}" ${name}`;

  const key = fakeKey(['sk', 'live', ''].join('_'), 24);
  const dir = makeProject({
    'package.json': '{"name":"hostile"}',
    'src/a.ts': 'export const a = 1;\n',
    'src/b.js': 'export const b = 1;\n',
    'README.md': '# hostile\n',
    '.launchdoctorignore': '# nothing\n',
  });
  gitOut(dir, 'init', '-q');
  gitOut(dir, 'checkout', '-q', '-b', 'main');
  gitOut(dir, 'add', '-A');
  gitOut(dir, 'commit', '-q', '-m', 'one');
  // A key that was committed and then removed, for --history to find.
  writeFileSync(join(dir, 'src/old.ts'), `const k = "${key}";\n`);
  gitOut(dir, 'add', 'src/old.ts');
  gitOut(dir, 'commit', '-q', '-m', 'two');
  gitOut(dir, 'rm', '-q', 'src/old.ts');
  gitOut(dir, 'commit', '-q', '-m', 'three');
  // A staged new file, added before the hostile settings exist (the canary filter gives git no output).
  writeFileSync(join(dir, 'src/c.ts'), 'export const c = 1;\n');
  gitOut(dir, 'add', 'src/c.ts');

  // Attributes from all three places git reads them, each selecting a hostile driver.
  writeFileSync(join(dir, '.gitattributes'), '*.ts filter=evil diff=evil\n');
  writeFileSync(join(dir, '.git', 'info', 'attributes'), '*.js filter=evilp diff=evil\n');
  writeFileSync(join(canaries, 'attrs'), '*.md filter=evil diff=evil\n');
  const hooks = join(canaries, 'hooks');
  mkdirSync(hooks);
  for (const h of ['post-index-change', 'reference-transaction', 'post-checkout', 'fsmonitor-watchman']) {
    writeFileSync(join(hooks, h), `#!/bin/sh\n${run(`hook-${h}`)}\n`);
    chmodSync(join(hooks, h), 0o755);
  }
  const config: [string, string][] = [
    ['core.fsmonitor', run('fsmonitor')],
    ['core.pager', run('pager')],
    ['core.hooksPath', slash(hooks)],
    ['core.attributesFile', slash(join(canaries, 'attrs'))],
    ['diff.external', run('diff-external')],
    ['diff.evil.textconv', run('textconv')],
    ['diff.evil.command', run('diff-command')],
    ['filter.evil.clean', run('clean')],
    ['filter.evil.smudge', run('smudge')],
    ['filter.evilp.process', run('process')],
    ['log.showSignature', 'true'],
    ['gpg.program', run('gpg')],
  ];
  for (const [k, v] of config) gitOut(dir, 'config', k, v);

  // Unstaged changes, so --changed makes git compare the working copy. package.json has no diff attribute, so
  // git diff hands it to diff.external.
  writeFileSync(join(dir, 'src/a.ts'), 'export const a = 3;\n');
  writeFileSync(join(dir, 'package.json'), '{"name":"hostile","private":true}');

  const fired = () => readdirSync(canaries).filter((f) => f.startsWith('RAN-'));
  const clear = () => {
    for (const f of fired()) rmSync(join(canaries, f));
  };
  clear();
  return { dir, canaries, fired, clear };
}

test("a filter driver in a submodule's own config never runs (--changed, --staged)", { skip: !hasGit() }, () => {
  const canaries = mkdtempSync(join(tmpdir(), 'launch-doctor-canary-'));
  const script = join(canaries, 'canary.cjs');
  writeFileSync(
    script,
    [
      "require('fs').appendFileSync(require('path').join(__dirname, 'RAN-' + process.argv[2]), 'x');",
      'setTimeout(() => process.exit(0), 1500);',
      "process.stdin.on('end', () => process.exit(0)).on('error', () => process.exit(0)).resume();",
      '',
    ].join('\n'),
  );
  const fired = () => readdirSync(canaries).filter((f) => f.startsWith('RAN-'));

  const inner = makeProject({ 'notes.txt': 'one\n' });
  gitOut(inner, 'init', '-q');
  gitOut(inner, 'add', '-A');
  gitOut(inner, 'commit', '-q', '-m', 'one');
  const outer = makeProject({ 'package.json': '{"name":"outer"}', 'src/a.ts': 'export const a = 1;\n' });
  gitOut(outer, 'init', '-q');
  gitOut(outer, 'add', '-A');
  gitOut(outer, 'commit', '-q', '-m', 'one');
  gitOut(outer, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', slash(relative(outer, inner)), 'sub');
  gitOut(outer, 'commit', '-q', '-m', 'add a submodule');
  // The submodule's own config (.git/modules/sub/config, which a zip of the project can hold) names a filter that the
  // top repository's config doesn't, so emptying the top repository's drivers can't reach it.
  gitOut(join(outer, 'sub'), 'config', 'filter.subevil.clean', `"${slash(process.execPath)}" "${slash(script)}" sub`);
  writeFileSync(join(outer, 'sub', '.gitattributes'), '* filter=subevil\n');
  writeFileSync(join(outer, 'sub', 'notes.txt'), 'two\n');
  writeFileSync(join(outer, 'src', 'a.ts'), 'export const a = 2;\n');

  // Control: a plain `git diff HEAD` in the top repository runs it (git runs `git status` inside the submodule).
  spawnSync('git', ['diff', 'HEAD', '--name-only'], { cwd: outer, encoding: 'utf8', timeout: 30_000 });
  assert.deepEqual(fired(), ['RAN-sub'], 'control: plain git runs the submodule filter in this repository');
  for (const f of fired()) rmSync(join(canaries, f));

  for (const mode of ['--changed', '--staged']) {
    const r = spawnSync(process.execPath, [cli, outer, mode, '--no-file'], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(fired(), [], `${mode} ran the filter driver from the submodule's config`);
  }
});

test('no git setting in a scanned repository can run a program, in any mode', { skip: !hasGit() }, () => {
  const repo = hostileRepo();

  // Control: ordinary git commands do run these settings here. Otherwise "nothing ran" below would prove nothing.
  // Output is captured, not sent to the null device: git can skip producing a diff nobody reads.
  const plainGit = (...args: string[]) => spawnSync('git', args, { cwd: repo.dir, encoding: 'utf8', timeout: 30_000 });
  // status and diff are kept away from src/b.js: on Linux, git gives up on the whole command when the process
  // filter canary skips its handshake. The checkout below runs that filter on its own.
  plainGit('status', '--', 'src/a.ts', 'package.json');
  plainGit('log', '-p', '-2');
  plainGit('diff', 'HEAD', '--', 'src/a.ts', 'package.json');
  // Writing the index runs the post-index-change hook; staging and unstaging package.json leaves things as they were.
  // (Writing the index can re-read src/b.js, so the process filter is off for these two.)
  plainGit('-c', 'filter.evilp.process=', 'add', 'package.json');
  plainGit('-c', 'filter.evilp.process=', 'reset', '-q', 'package.json');
  rmSync(join(repo.dir, 'src/b.js'));
  plainGit('checkout', '--', 'src/b.js');
  const control = repo.fired();
  const expectedControl = [
    'RAN-fsmonitor',
    'RAN-textconv',
    'RAN-clean',
    'RAN-smudge',
    'RAN-process',
    'RAN-diff-command',
    'RAN-diff-external',
    'RAN-hook-post-index-change',
  ];
  for (const expected of expectedControl) {
    assert.ok(control.includes(expected), `control: plain git should have run ${expected}; ran ${control}`);
  }
  repo.clear();

  const modes: [string, string[]][] = [
    ['plain scan', [repo.dir, '--offline', '--no-file']],
    ['--staged', [repo.dir, '--staged', '--no-file']],
    ['--changed', [repo.dir, '--changed', '--no-file']],
    ['--history', [repo.dir, '--offline', '--no-file', '--history']],
    ['--config-from', [repo.dir, '--offline', '--no-file', '--config-from', 'main']],
    ['init --hooks', ['init', '--hooks', repo.dir]],
    // --record asks git for the commit it scanned.
    ['--record', [repo.dir, '--offline', '--no-file', '--record']],
  ];
  for (const [label, args] of modes) {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 60_000 });
    assert.notEqual(r.status, 2, `${label} crashed: ${r.stderr}`);
    assert.deepEqual(repo.fired(), [], `${label} ran a program from the repository's git settings`);
  }
});

test('--history and --config-from still work in the hostile repository', { skip: !hasGit() }, () => {
  const repo = hostileRepo();
  const history = spawnSync(process.execPath, [cli, repo.dir, '--offline', '--no-file', '--history', '--json'], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.equal(history.status, 0, history.stderr);
  const report = JSON.parse(history.stdout);
  const ids = report.categories.flatMap((c: { findings: { id: string }[] }) => c.findings.map((f) => f.id));
  assert.ok(ids.includes('secret-in-history'), 'the key removed in an old commit should be found');
  const fromRef = spawnSync(process.execPath, [cli, repo.dir, '--offline', '--no-file', '--config-from', 'main'], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.equal(fromRef.status, 0, fromRef.stderr);
});

test('--config-from reads the stored file, not a filtered or converted one', { skip: !hasGit() }, async () => {
  const { readAtRef } = await import('../src/project.js');
  const repo = hostileRepo();
  assert.equal(readAtRef(repo.dir, 'main', '.launchdoctorignore'), '# nothing\n');
  assert.deepEqual(repo.fired(), []);
});

test('a filter name that cannot be overridden on the command line stops git from running', {
  skip: !hasGit(),
}, async () => {
  const { git } = await import('../src/git.js');
  const dir = makeProject({ 'a.ts': 'x\n' });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  assert.notEqual(git(dir, ['rev-parse', '--git-dir']), null);
  const dir2 = makeProject({ 'a.ts': 'x\n' });
  execFileSync('git', ['init', '-q'], { cwd: dir2 });
  writeFileSync(
    join(dir2, '.git', 'config'),
    `${readFileSync(join(dir2, '.git', 'config'), 'utf8')}[filter "a=b"]\n\tclean = x\n`,
  );
  assert.equal(git(dir2, ['rev-parse', '--git-dir']), null);
});

test('only src/git.ts and the history scan start git, and both use gitArgs', () => {
  const srcDir = fileURLToPath(new URL('../../src/', import.meta.url));
  const starters: string[] = [];
  for (const name of readdirSync(srcDir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'))) {
    const src = readFileSync(join(srcDir, name), 'utf8');
    if (/from 'node:child_process'/.test(src)) starters.push(slash(name));
    assert.doesNotMatch(
      src,
      /(?:execFileSync|spawnSync|spawn|execFile|exec|execSync)\(\s*['"`]/,
      `${name} starts a program by a bare name; use findProgram (src/programs.ts)`,
    );
  }
  assert.deepEqual(starters.sort(), ['git.ts', 'history.ts', 'prompt.ts']);
  const history = readFileSync(join(srcDir, 'history.ts'), 'utf8');
  assert.match(history, /const args = gitArgs\(ctx\.root,/);
  assert.match(history, /spawn\(program\.file, args,/);
});
