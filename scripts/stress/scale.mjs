// Scenarios 1-9: size and scale.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseProject, cli, fresh, git, put, REPO } from './lib.mjs';

const SCAN = ['--no-file', '--offline'];
const codeLine = (i) => `export const value${i} = process.env.SOME_SETTING ?? 'default-${i}';\n`;
const KEY = `sk_live_${'aB3dE5fG7hJ9kL1mN3pQ5rS7'}`;

/** n small files spread over ~n/50 folders. */
function smallFiles(dir, n) {
  const folders = Math.max(1, Math.floor(n / 50));
  for (let d = 0; d < folders; d++) mkdirSync(join(dir, 'src', `d${d}`), { recursive: true });
  for (let i = 0; i < n; i++) {
    writeFileSync(
      join(dir, 'src', `d${i % folders}`, `m${i}.ts`),
      `${codeLine(i)}export function f${i}(a: number) { return a + ${i}; }\n`,
    );
  }
}

async function projectInfo(dir) {
  const { ProjectContext } = await import(`file://${join(REPO, 'dist', 'src', 'project.js').replace(/\\/g, '/')}`);
  const ctx = new ProjectContext(dir, {});
  const sorted = ctx.paths.every((p, i) => i === 0 || ctx.paths[i - 1] <= p);
  return { count: ctx.paths.length, truncated: ctx.truncated, sorted };
}

/** Build history quickly with git fast-import (5,000 `git commit` calls would take minutes). */
function fastImportFiles(dir, files) {
  let stream = '';
  files.forEach((f, i) => {
    stream += `commit refs/heads/main\ncommitter t <t@example.com> ${1_700_000_000 + i} +0000\ndata 2\nc\n`;
    stream += `M 100644 inline ${f.path}\ndata ${Buffer.byteLength(f.content)}\n${f.content}\n`;
  });
  spawnSync('git', ['fast-import', '--quiet'], { cwd: dir, input: stream, maxBuffer: 1 << 29 });
  git(dir, 'checkout', '-q', '-f', 'main');
}

export const scale = [
  {
    id: 'S01a',
    name: '20,000 small files (the file limit)',
    budgetMs: 60_000,
    async run() {
      const dir = fresh('s01a');
      baseProject(dir);
      smallFiles(dir, 19_998);
      const res = await cli([dir, ...SCAN], { timeoutMs: 120_000 });
      const info = await projectInfo(dir);
      return {
        ...res,
        notes: `files read: ${info.count}, truncated: ${info.truncated}, sorted: ${info.sorted}`,
        pass: !res.timedOut && info.sorted,
      };
    },
  },
  {
    id: 'S01b',
    name: '25,000 files: truncation works and stays sorted',
    budgetMs: 60_000,
    async run() {
      const dir = fresh('s01b');
      baseProject(dir);
      smallFiles(dir, 24_998);
      const res = await cli([dir, ...SCAN], { timeoutMs: 120_000 });
      const info = await projectInfo(dir);
      const said = /Very large project/.test(res.stdout);
      return {
        ...res,
        notes: `files read: ${info.count}, truncated: ${info.truncated}, sorted: ${info.sorted}, report says so: ${said}`,
        pass: !res.timedOut && info.sorted && info.truncated && info.count === 20_000 && said,
      };
    },
  },
  {
    id: 'S02a',
    name: '1,000 files just under the 1 MB size limit',
    budgetMs: 60_000,
    async run() {
      const dir = fresh('s02a');
      baseProject(dir);
      const line = "const apiUrl = fetch('/api/items').then((r) => r.json()); // ordinary looking code line\n";
      const body = line.repeat(Math.floor(990_000 / line.length));
      mkdirSync(join(dir, 'src'), { recursive: true });
      for (let i = 0; i < 1000; i++) writeFileSync(join(dir, 'src', `big${i}.ts`), body);
      const res = await cli([dir, ...SCAN], { timeoutMs: 180_000 });
      return {
        ...res,
        notes: `~${Math.round((body.length * 1000) / 1e6)} MB of source on disk; report mentions the 128 MB read cap: ${/first 128 MB/.test(res.stdout)}`,
        pass: !res.timedOut,
      };
    },
  },
  {
    id: 'S02b',
    name: '200 files just over the size limit (must be skipped quickly)',
    budgetMs: 15_000,
    async run() {
      const dir = fresh('s02b');
      baseProject(dir);
      const body = 'x'.repeat(1_000_001);
      mkdirSync(join(dir, 'src'), { recursive: true });
      for (let i = 0; i < 200; i++) writeFileSync(join(dir, 'src', `over${i}.ts`), body);
      const res = await cli([dir, ...SCAN], { timeoutMs: 60_000 });
      return { ...res, notes: '', pass: !res.timedOut };
    },
  },
  {
    id: 'S03',
    name: 'one minified-style file, a single 900 KB line',
    smoke: true,
    budgetMs: 10_000,
    async run() {
      const dir = fresh('s03');
      baseProject(dir);
      const chunk = 'var a=function(e,t){return e&&t?e+t:fetch("/x").then(function(r){return r.json()})},b="sk_test_";';
      put(dir, 'app/bundle.js', chunk.repeat(Math.floor(900_000 / chunk.length)));
      put(dir, 'app/min.ts', chunk.repeat(Math.floor(900_000 / chunk.length)));
      const res = await cli([dir, ...SCAN], { timeoutMs: 120_000 });
      return { ...res, notes: '', pass: !res.timedOut };
    },
  },
  {
    id: 'S04',
    name: '200 folders deep',
    smoke: true,
    budgetMs: 10_000,
    async run() {
      const dir = fresh('s04');
      baseProject(dir);
      let rel = '';
      let made = 0;
      try {
        for (let i = 0; i < 200; i++) {
          rel = join(rel, 'd');
          mkdirSync(join(dir, rel), { recursive: true });
          made++;
        }
        writeFileSync(join(dir, rel, 'leaf.ts'), codeLine(1));
      } catch (e) {
        return {
          wallMs: 0,
          peakMb: null,
          exitCode: null,
          timedOut: false,
          notes: `could not even create it (${made} levels): ${e.code}`,
          pass: true,
        };
      }
      const res = await cli([dir, ...SCAN], { timeoutMs: 60_000 });
      return { ...res, notes: `${made} levels created`, pass: !res.timedOut && res.exitCode === 0 };
    },
  },
  {
    id: 'S05',
    name: 'monorepo: 50 packages with node_modules, .env and migrations',
    budgetMs: 30_000,
    async run() {
      const dir = fresh('s05');
      put(dir, 'package.json', JSON.stringify({ name: 'mono', private: true, workspaces: ['packages/*'] }));
      for (let p = 0; p < 50; p++) {
        const base = `packages/p${p}`;
        put(
          dir,
          `${base}/package.json`,
          JSON.stringify({ name: `p${p}`, dependencies: { '@supabase/supabase-js': '2', next: '15' } }),
        );
        put(
          dir,
          `${base}/.env`,
          `SUPABASE_URL=https://x${p}.supabase.co\nSTRIPE_SECRET=sk_live_${'a1B2'.repeat(6)}${p}\n`,
        );
        put(dir, `${base}/supabase/migrations/001.sql`, `create table t${p} (id int, user_id uuid);\n`);
        put(dir, `${base}/src/index.ts`, codeLine(p));
        for (let m = 0; m < 200; m++) put(dir, `${base}/node_modules/dep${m}/index.js`, codeLine(m));
      }
      const res = await cli([dir, ...SCAN], { timeoutMs: 120_000 });
      return { ...res, notes: '10,000 files under node_modules should be skipped', pass: !res.timedOut };
    },
  },
  {
    id: 'S06',
    name: '5,000 SQL migrations with tables, policies and RLS changes',
    budgetMs: 30_000,
    async run() {
      const dir = fresh('s06');
      baseProject(dir);
      mkdirSync(join(dir, 'supabase', 'migrations'), { recursive: true });
      for (let i = 0; i < 5000; i++) {
        const sql =
          `create table public.t${i} (id uuid primary key, user_id uuid, body text);\n` +
          `alter table public.t${i} enable row level security;\n` +
          `create policy "p${i}" on public.t${i} for select to authenticated using (auth.uid() = user_id);\n` +
          (i % 3 === 0
            ? `alter table public.t${i} disable row level security;\ncreate policy "w${i}" on public.t${i} for all using (true);\n`
            : '');
        writeFileSync(join(dir, 'supabase', 'migrations', `${String(i).padStart(5, '0')}_m.sql`), sql);
      }
      const res = await cli([dir, ...SCAN], { timeoutMs: 120_000 });
      return { ...res, notes: '', pass: !res.timedOut };
    },
  },
  {
    id: 'S07',
    name: '10,000 references to NEXT_PUBLIC_ variables',
    budgetMs: 30_000,
    async run() {
      const dir = fresh('s07');
      baseProject(dir);
      // Names are built at runtime, so Launch Doctor's scan of this repository doesn't report the harness itself.
      const pub = ['NEXT', 'PUBLIC'].join('_');
      let src = '';
      for (let i = 0; i < 10_000; i++)
        src += `export const v${i} = process.env.${pub}_VAR_${i} ?? process.env.${pub}_SECRET_KEY_${i};\n`;
      put(dir, 'app/vars.ts', src);
      put(dir, '.env', Array.from({ length: 10_000 }, (_, i) => `${pub}_TOKEN_${i}=abc`).join('\n'));
      const res = await cli([dir, ...SCAN], { timeoutMs: 120_000 });
      return { ...res, notes: '', pass: !res.timedOut };
    },
  },
  {
    id: 'S08a',
    name: '--history on 5,000 commits (default depth 500, then depth 5000)',
    budgetMs: 60_000,
    async run() {
      const dir = fresh('s08a');
      baseProject(dir);
      git(dir, 'init', '-q', '-b', 'main');
      fastImportFiles(
        dir,
        Array.from({ length: 5000 }, (_, i) => ({
          path: `src/h${i % 50}.ts`,
          content: `// change ${i}\n${codeLine(i).repeat(40)}`,
        })),
      );
      const a = await cli([dir, ...SCAN, '--history'], { timeoutMs: 180_000 });
      const b = await cli([dir, ...SCAN, '--history', '--history-depth', '5000'], { timeoutMs: 300_000 });
      return {
        wallMs: a.wallMs + b.wallMs,
        peakMb: Math.max(a.peakMb ?? 0, b.peakMb ?? 0) || null,
        exitCode: b.exitCode,
        timedOut: a.timedOut || b.timedOut,
        notes: `default depth ${a.wallMs} ms, depth 5000 ${b.wallMs} ms`,
        pass: !a.timedOut && !b.timedOut,
      };
    },
  },
  {
    id: 'S08b',
    name: '--history over the 64 MB byte cap (must say so, not pass silently)',
    budgetMs: 120_000,
    async run() {
      const dir = fresh('s08b');
      baseProject(dir);
      git(dir, 'init', '-q', '-b', 'main');
      // a leaked key in the oldest commit, then ~100 MB of later diff
      fastImportFiles(dir, [
        { path: 'old.ts', content: `const k = "${KEY}";\n` },
        ...Array.from({ length: 100 }, (_, i) => ({
          path: `big/f${i}.txt`,
          content: `line of text ${i} `.repeat(65_000),
        })),
      ]);
      const res = await cli([dir, ...SCAN, '--history', '--history-depth', '500'], { timeoutMs: 300_000 });
      const foundKey = /sk_live/i.test(res.stdout);
      const warned = /stopped early|too large|very large|could not|couldn't/i.test(res.stdout);
      return {
        ...res,
        notes: `finds the old key: ${foundKey}; says history was cut short: ${warned}`,
        pass: !res.timedOut && (foundKey || warned),
      };
    },
  },
  {
    id: 'S09',
    name: '--changed and --staged on the 20,000-file project with 1 changed file',
    budgetMs: 2_000,
    async run() {
      const dir = fresh('s09');
      baseProject(dir);
      smallFiles(dir, 19_998);
      git(dir, 'init', '-q', '-b', 'main');
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'base');
      writeFileSync(join(dir, 'src', 'd0', 'm0.ts'), `${codeLine(0)}const key = "${KEY}";\n`);
      const changed = [];
      for (let i = 0; i < 3; i++) changed.push(await cli([dir, '--changed', '--no-file'], { timeoutMs: 120_000 }));
      git(dir, 'add', 'src/d0/m0.ts');
      const staged = [];
      for (let i = 0; i < 3; i++) staged.push(await cli([dir, '--staged', '--no-file'], { timeoutMs: 120_000 }));
      const full = await cli([dir, ...SCAN], { timeoutMs: 120_000 });
      const best = (a) => Math.min(...a.map((r) => r.wallMs));
      const found = changed[0].stdout.includes('m0.ts');
      return {
        wallMs: best(staged),
        peakMb: Math.max(...changed.concat(staged).map((r) => r.peakMb ?? 0)) || null,
        exitCode: staged[0].exitCode,
        timedOut: false,
        notes: `--changed best ${best(changed)} ms, --staged best ${best(staged)} ms, full scan ${full.wallMs} ms; finding reported: ${found}`,
        pass: found,
      };
    },
  },
];
