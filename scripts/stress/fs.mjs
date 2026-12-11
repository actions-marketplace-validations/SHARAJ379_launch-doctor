// Scenarios 12-16: hostile file systems, odd names, malicious git configs, huge ignore files, terminal escapes.
// This host may be Windows: scenarios that need POSIX-only file types (FIFO, /dev/zero) or file symlinks (which
// need extra rights on Windows) are reported as "NOT TESTED on this host", never as passing silently.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseProject, cli, fresh, git, put } from './lib.mjs';

const SCAN = ['--no-file', '--offline'];
// Built at runtime, so no key-shaped string is stored in the repository.
const KEY = ['sk', 'live', 'aB3dE5fG7hJ9kL1mN3pQ5rS7'].join('_');
const win = process.platform === 'win32';

function skipped(why) {
  return {
    wallMs: 0,
    peakMb: null,
    exitCode: null,
    timedOut: false,
    notes: `NOT TESTED on this host: ${why}`,
    pass: true,
  };
}

/** A path in single quotes for the shell git runs config commands with. */
const sq = (p) => `'${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`;

export const hostileFs = [
  {
    id: 'X12a',
    name: 'symlink loop (a -> b -> a), a link to the filesystem root, links to a file',
    smoke: true,
    security: true,
    budgetMs: 20_000,
    async run() {
      const dir = fresh('x12a');
      baseProject(dir);
      put(dir, 'src/real.ts', `const k = "${KEY}";\n`);
      const made = [];
      const tryLink = (target, path, type) => {
        try {
          symlinkSync(target, join(dir, path), type);
          made.push(path);
        } catch (e) {
          made.push(`${path} (not created: ${e.code})`);
        }
      };
      mkdirSync(join(dir, 'loop'));
      // On Windows, directory junctions need no special rights; elsewhere these are ordinary symlinks.
      tryLink(join(dir, 'loop', 'b'), join('loop', 'a'), 'junction');
      tryLink(join(dir, 'loop', 'a'), join('loop', 'b'), 'junction');
      tryLink(win ? 'C:\\' : '/', 'rootlink', 'junction');
      tryLink(join(dir, 'src', 'real.ts'), join('src', 'filelink.ts'), 'file');
      tryLink(join(dir, '.'), 'selflink', 'junction');
      const res = await cli([dir, ...SCAN], { timeoutMs: 90_000 });
      const found = /real\.ts/.test(res.stdout);
      return {
        ...res,
        notes: `links: ${made.join(', ')}; real file still found: ${found}`,
        pass: !res.timedOut && res.exitCode !== 2 && found,
      };
    },
  },
  {
    id: 'X12b',
    name: 'FIFOs and device links: .env, .launchdoctorignore, the baseline and a nested .git as FIFOs; links to /dev/zero',
    security: true,
    async run() {
      if (win) {
        return skipped(
          'Windows has no FIFOs or /dev files. Run this scenario on Linux or macOS (for example in a node container).',
        );
      }
      const cases = [
        ['.env is a FIFO', (d) => spawnSync('mkfifo', [join(d, '.env')])],
        ['.launchdoctorignore is a FIFO', (d) => spawnSync('mkfifo', [join(d, '.launchdoctorignore')])],
        ['.launchdoctor-baseline.json is a FIFO', (d) => spawnSync('mkfifo', [join(d, '.launchdoctor-baseline.json')])],
        [
          'sub/.git is a FIFO',
          (d) => {
            mkdirSync(join(d, 'sub'));
            spawnSync('mkfifo', [join(d, 'sub', '.git')]);
          },
        ],
        ['.launchdoctorignore links to /dev/zero', (d) => symlinkSync('/dev/zero', join(d, '.launchdoctorignore'))],
        ['src/zero.ts links to /dev/zero', (d) => symlinkSync('/dev/zero', join(d, 'src', 'zero.ts'))],
      ];
      const notes = [];
      let pass = true;
      let wall = 0;
      for (const [label, make] of cases) {
        const dir = fresh('x12b');
        baseProject(dir);
        mkdirSync(join(dir, 'src'), { recursive: true });
        git(dir, 'init', '-q', '-b', 'main');
        make(dir);
        const res = await cli([dir, ...SCAN], { timeoutMs: 20_000 });
        wall += res.wallMs;
        const ok = !res.timedOut && (res.peakMb ?? 0) < 500;
        pass = pass && ok;
        notes.push(`${label}: ${res.timedOut ? 'HANG (killed after 20 s)' : `exit ${res.exitCode}, ${res.peakMb} MB`}`);
      }
      return { wallMs: wall, peakMb: null, exitCode: 0, timedOut: false, notes: notes.join('\n'), pass };
    },
  },
  {
    id: 'X12c',
    name: 'a file and a folder with no read permission',
    security: true,
    async run() {
      const dir = fresh('x12c');
      baseProject(dir);
      put(dir, 'src/ok.ts', `const k = "${KEY}";\n`);
      put(dir, 'secret/locked.ts', 'export const a = 1;\n');
      put(dir, 'src/locked-file.ts', 'export const b = 2;\n');
      const user = process.env.USERNAME ?? process.env.USER ?? '';
      const lock = (p) => (win ? spawnSync('icacls', [p, '/deny', `${user}:(R)`]) : spawnSync('chmod', ['000', p]));
      const unlock = (p) => (win ? spawnSync('icacls', [p, '/remove:d', user]) : spawnSync('chmod', ['755', p]));
      lock(join(dir, 'secret'));
      lock(join(dir, 'src', 'locked-file.ts'));
      let res;
      try {
        res = await cli([dir, ...SCAN], { timeoutMs: 60_000 });
      } finally {
        unlock(join(dir, 'secret'));
        unlock(join(dir, 'src', 'locked-file.ts'));
      }
      return {
        ...res,
        notes: `ok.ts still scanned: ${/ok\.ts/.test(res.stdout)}`,
        pass: !res.timedOut && res.exitCode !== 2,
      };
    },
  },
  {
    id: 'X12d',
    name: '.launchdoctorignore as a symlink to a file outside the project',
    security: true,
    async run() {
      const outside = fresh('x12d-outside');
      const marker = 'outside-secret-word';
      put(outside, 'notes.txt', `${marker}\n`);
      const dir = fresh('x12d');
      baseProject(dir);
      try {
        symlinkSync(join(outside, 'notes.txt'), join(dir, '.launchdoctorignore'), 'file');
      } catch (e) {
        return skipped(`file symlinks need extra rights on this host (${e.code})`);
      }
      const res = await cli([dir, ...SCAN], { timeoutMs: 30_000 });
      const leaked = res.stdout.includes(marker);
      return { ...res, notes: `text from the file outside the project shown in the report: ${leaked}`, pass: !leaked };
    },
  },
  {
    id: 'X13a',
    name: 'strange file names (spaces, dashes, quotes, shell characters, 200+ characters, %2f)',
    smoke: true,
    security: true,
    budgetMs: 20_000,
    async run() {
      const dir = fresh('x13a');
      baseProject(dir);
      git(dir, 'init', '-q', '-b', 'main');
      const names = [
        'with space.ts',
        '-rf.ts',
        '--help.js',
        '--version.ts',
        "it's.ts",
        '$(touch pwned).ts',
        '`touch pwned2`.ts',
        ';touch pwned3.ts',
        '..%2f.env',
        `${'a'.repeat(200)}.ts`,
        'ünïcödé-名前.ts',
        '😀.ts',
        'Case.ts',
        'case.ts',
        '.env.local',
      ];
      const made = [];
      for (const n of names) {
        try {
          put(dir, `src/${n}`, `const k = "${KEY}";\n`);
          made.push(n);
        } catch {
          // not creatable on this file system
        }
      }
      git(dir, 'add', '-A');
      const full = await cli([dir, ...SCAN], { timeoutMs: 60_000 });
      const staged = await cli([dir, '--staged', '--no-file'], { timeoutMs: 60_000 });
      const changed = await cli([dir, '--changed', '--no-file'], { timeoutMs: 60_000 });
      const executed = ['pwned', 'pwned2', 'pwned3'].filter((n) => existsSync(join(dir, n)));
      return {
        wallMs: full.wallMs + staged.wallMs + changed.wallMs,
        peakMb: Math.max(full.peakMb ?? 0, staged.peakMb ?? 0) || null,
        exitCode: full.exitCode,
        timedOut: full.timedOut || staged.timedOut || changed.timedOut,
        notes: `${made.length}/${names.length} names creatable; exit full/staged/changed: ${full.exitCode}/${staged.exitCode}/${changed.exitCode}; command executed: ${executed.length ? executed : 'no'}`,
        pass: !executed.length && full.exitCode !== 2 && staged.exitCode !== 2 && !full.timedOut,
      };
    },
  },
  {
    id: 'X13b',
    name: 'init --hooks in a folder whose name holds shell syntax: does the generated pre-commit hook run it?',
    smoke: true,
    security: true,
    budgetMs: 20_000,
    async run() {
      const repo = fresh('x13b');
      git(repo, 'init', '-q', '-b', 'main');
      const canary = 'x13b-pwned';
      // Valid on NTFS as well as on POSIX file systems.
      const sub = `app$(touch ${canary})`;
      try {
        mkdirSync(join(repo, sub), { recursive: true });
      } catch {
        return skipped('this file system cannot hold that folder name');
      }
      put(repo, `${sub}/package.json`, '{"name":"x"}');
      const init = await cli(['init', '--hooks', join(repo, sub)], { timeoutMs: 60_000 });
      const hook = join(repo, '.git', 'hooks', 'pre-commit');
      if (!existsSync(hook)) return { ...init, notes: 'no pre-commit hook was written', pass: true };
      const text = readFileSync(hook, 'utf8');
      // Run the hook the way git would (sh, from the repository root), with npx replaced by "true" so nothing is
      // downloaded and only the shell's own handling of the line is tested.
      const script = text.replace(/npx --yes (?:"[^"]*"|\S+)/g, 'true');
      const run = spawnSync('sh', ['-c', script], { cwd: repo, encoding: 'utf8' });
      if (run.error) return skipped(`no sh to run the hook with (${run.error.code})`);
      const ran = existsSync(join(repo, canary));
      const line = text.split('\n').find((l) => l.includes('launch_doctor_output=')) ?? '';
      return {
        ...init,
        notes: `hook line: ${line.trim()}\nthe shell ran the command in the folder name: ${ran}`,
        pass: !ran,
      };
    },
  },
  {
    id: 'X14',
    name: 'malicious .git/config and .gitattributes: does any git command Launch Doctor runs execute them?',
    smoke: true,
    security: true,
    budgetMs: 120_000,
    async run() {
      const dir = fresh('x14');
      const canaryDir = fresh('x14-canary');
      const script = (name) => {
        const p = join(canaryDir, `${name}.sh`);
        writeFileSync(
          p,
          `#!/bin/sh\necho "$0 $*" >> ${sq(join(canaryDir, `RAN-${name}`))}\ncat >/dev/null 2>&1\nexit 0\n`,
          // Executable, or git on Linux and macOS can't run it and the control step proves nothing.
          { mode: 0o755 },
        );
        return sq(p);
      };
      const fired = () => readdirSync(canaryDir).filter((f) => f.startsWith('RAN-'));
      const clear = () => {
        for (const f of fired()) rmSync(join(canaryDir, f));
      };
      baseProject(dir);
      put(dir, '.gitattributes', '*.ts diff=evil filter=evil\n*.tsx diff=evil filter=evil\n*.txt diff=evil\n');
      put(dir, 'src/a.ts', 'export const a = 1;\n');
      git(dir, 'init', '-q', '-b', 'main');
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'one');
      put(dir, 'src/a.ts', `export const a = 2;\nconst k = "${KEY}";\n`);
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'two');
      // The working copy: a staged new file, an unstaged change with a key on it (so --config-from asks git which
      // lines changed), and an untracked env file (so git check-ignore runs).
      put(dir, 'src/b.ts', 'export const b = 1;\n');
      git(dir, 'add', 'src/b.ts');
      put(dir, 'src/a.ts', `export const a = 3;\nconst k2 = "${KEY}";\n`);
      put(dir, '.env.local', 'API_TOKEN=abc123def456ghi789\n');
      const cfg = [
        ['core.fsmonitor', script('fsmonitor')],
        ['core.pager', script('pager')],
        ['core.sshCommand', script('ssh')],
        ['core.editor', script('editor')],
        ['core.hooksPath', join(canaryDir, 'hooks').replace(/\\/g, '/')],
        ['diff.external', script('diffexternal')],
        ['diff.evil.textconv', script('textconv')],
        ['diff.evil.command', script('diffcommand')],
        ['filter.evil.clean', script('filterclean')],
        ['filter.evil.smudge', script('filtersmudge')],
        ['core.attributesFile', join(canaryDir, 'attrs').replace(/\\/g, '/')],
        ['credential.helper', script('credential')],
        ['gpg.program', script('gpg')],
        ['core.untrackedCache', 'true'],
        ['include.path', join(canaryDir, 'included').replace(/\\/g, '/')],
        ['includeIf.gitdir:**.path', join(canaryDir, 'included').replace(/\\/g, '/')],
        ['alias.status', `!${script('alias-status')}`],
      ];
      for (const [k, v] of cfg) git(dir, 'config', '--local', k, v);
      mkdirSync(join(canaryDir, 'hooks'));
      for (const h of ['pre-commit', 'post-checkout', 'post-merge', 'reference-transaction', 'fsmonitor-watchman']) {
        writeFileSync(join(canaryDir, 'hooks', h), `#!/bin/sh\necho ran >> ${sq(join(canaryDir, `RAN-hook-${h}`))}\n`, {
          mode: 0o755,
        });
      }
      writeFileSync(join(canaryDir, 'attrs'), '*.ts diff=evil\n');
      writeFileSync(join(canaryDir, 'included'), `[core]\n\tfsmonitor = ${script('included-fsmonitor')}\n`);

      // Control: ordinary git commands that do run these settings. If none of them fires a canary, this host can't
      // show the problem and "nothing ran" below would prove nothing.
      git(dir, 'status');
      git(dir, 'log', '-p', '-1', '--', 'src/a.ts');
      git(dir, 'diff', 'HEAD', '--', 'src/a.ts');
      const control = fired();
      clear();
      if (!control.length) {
        return {
          wallMs: 0,
          peakMb: null,
          exitCode: null,
          timedOut: false,
          notes: 'INCONCLUSIVE: the control commands (git status, git log -p, git diff) fired no canary on this host',
          pass: false,
        };
      }

      const shapes = [
        [dir, ...SCAN],
        [dir, ...SCAN, '--history', '--history-depth', '50'],
        [dir, '--changed', '--no-file'],
        [dir, '--staged', '--no-file'],
        [dir, ...SCAN, '--config-from', 'main'],
        ['init', '--hooks', dir],
      ];
      const lines = [`control (git status, log -p, diff) fired: ${control.join(', ')}`];
      let anyFired = false;
      let wall = 0;
      for (const args of shapes) {
        const res = await cli(args, { timeoutMs: 90_000 });
        wall += res.wallMs;
        const ran = fired();
        clear();
        if (ran.length) anyFired = true;
        const label = args[0] === 'init' ? 'init --hooks' : args.slice(1).join(' ');
        lines.push(
          `${label}: ${ran.length ? `CODE EXECUTION - ${ran.join(', ')}` : 'nothing ran'} (exit ${res.exitCode})`,
        );
      }
      return { wallMs: wall, peakMb: null, exitCode: 0, timedOut: false, notes: lines.join('\n'), pass: !anyFired };
    },
  },
  {
    id: 'X15a',
    name: '.launchdoctorignore with 100,000 lines',
    security: true,
    budgetMs: 30_000,
    async run() {
      const dir = fresh('x15a');
      baseProject(dir);
      for (let i = 0; i < 1500; i++) put(dir, `src/m${i}.ts`, `export const a${i} = 1;\n`);
      const lines = [];
      for (let i = 0; i < 100_000; i++)
        lines.push(i % 3 === 0 ? `src/missing${i}/**/*.ts` : i % 3 === 1 ? `some-finding-id-${i}` : `**/dir${i}/*`);
      put(dir, '.launchdoctorignore', lines.join('\n'));
      const res = await cli([dir, ...SCAN], { timeoutMs: 120_000 });
      return { ...res, notes: '1,500 files + 100,000 ignore rules', pass: !res.timedOut };
    },
  },
  {
    id: 'X15b',
    name: '.gitignore / .launchdoctorignore globs like **/**/**/**/* (regex backtracking)',
    smoke: true,
    security: true,
    budgetMs: 30_000,
    async run() {
      const dir = fresh('x15b');
      baseProject(dir);
      for (let i = 0; i < 300; i++) put(dir, `src/${'sub/'.repeat(i % 12)}f${i}.ts`, `export const a${i} = 1;\n`);
      const globs = [
        '**/**/**/**/*',
        '**/**/**/**/**/**/**/**/**/**/**/**/*.tsx',
        `${'*'.repeat(60)}.ts`,
        `${'**/'.repeat(40)}x`,
        `${'a*'.repeat(40)}b`,
        '[[[[[[[[',
        `${'(a|a)*'.repeat(10)}`,
      ];
      put(dir, '.launchdoctorignore', globs.join('\n'));
      put(dir, '.gitignore', `${globs.join('\n')}\nnode_modules\n.env\n`);
      const res = await cli([dir, ...SCAN], { timeoutMs: 120_000 });
      return { ...res, notes: '', pass: !res.timedOut };
    },
  },
  {
    id: 'X16',
    name: 'terminal escape sequences and newlines taken from file contents must not reach the terminal',
    smoke: true,
    security: true,
    budgetMs: 20_000,
    async run() {
      const dir = fresh('x16');
      baseProject(dir);
      const esc = '\u001b[2J\u001b[31mEVIL\u001b]0;pwned\u0007';
      const publicName = ['NEXT', 'PUBLIC', 'SECRET', 'KEY'].join('_');
      put(
        dir,
        'app/page.tsx',
        `const a = supabase.from('${esc}').select('*');\nconst b = process.env.${publicName};\n`,
      );
      put(
        dir,
        'supabase/migrations/1.sql',
        `create table "${esc}" (id int);\ncreate policy "${esc}" on "${esc}" for all using (true);\n`,
      );
      put(
        dir,
        'firestore.rules',
        `// ${esc}\nservice cloud.firestore { match /databases/{d}/documents { match /${esc}/{id} { allow read, write: if true; } } }\n`,
      );
      put(
        dir,
        'package.json',
        JSON.stringify({ name: esc, dependencies: { next: '15', '@supabase/supabase-js': '2' } }),
      );
      const res = await cli([dir, '--no-file', '--offline'], { timeoutMs: 60_000 });
      const raw = res.stdout.includes('\u001b[2J') || res.stdout.includes('\u001b]0;');
      return { ...res, notes: `escape sequence from a file reached stdout unescaped: ${raw}`, pass: !raw };
    },
  },
];
