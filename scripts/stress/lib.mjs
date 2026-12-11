// Shared helpers for the stress harness. Everything runs locally; nothing here touches the network
// except 127.0.0.1 fake servers.
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Results and logs (git-ignored). */
export const STRESS = join(REPO, '.stress');
/**
 * Generated projects live outside the repository, so the symlinks some scenarios create (loops, a link to the
 * file system root) can never be walked by tools that scan the repository, such as Biome.
 */
export const WORK = process.env.STRESS_WORK || join(tmpdir(), 'launch-doctor-stress');
export const CLI = join(REPO, 'dist', 'src', 'cli.js');
export const RSS_HOOK = join(REPO, 'scripts', 'stress', 'rss.cjs');

/**
 * Delete a folder without ever following a link inside it: every symlink and junction is removed first, as a
 * link (unlink, or rmdir for directory links and junctions, which removes only the link on Windows).
 */
export function safeRemove(dir) {
  try {
    if (lstatSync(dir).isSymbolicLink()) throw new Error(`${dir} is itself a link; refusing to remove it`);
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  const unlinkAll = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = lstatSync(p);
      if (st.isSymbolicLink()) {
        try {
          unlinkSync(p);
        } catch {
          rmdirSync(p);
        }
      } else if (st.isDirectory()) {
        unlinkAll(p);
      }
    }
  };
  unlinkAll(dir);
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}

/** A fresh, empty folder for one scenario, outside the repository (see WORK). */
export function fresh(name) {
  const dir = join(WORK, name);
  safeRemove(dir);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function put(dir, rel, content) {
  const full = join(dir, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/** Run git with a throwaway identity. Returns stdout. */
export function git(cwd, ...args) {
  const r = spawnSync(
    'git',
    [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      '-c',
      'core.autocrlf=false',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  );
  return r.stdout ?? '';
}

/** A small Next.js + Supabase + Stripe project, so most checks have something to chew on. */
export function baseProject(dir) {
  put(
    dir,
    'package.json',
    JSON.stringify({
      name: 'stress-app',
      dependencies: { next: '15.0.0', react: '19.0.0', '@supabase/supabase-js': '2', stripe: '17', openai: '4' },
    }),
  );
  put(dir, 'app/page.tsx', 'export default function Page() { return <main>hi</main>; }\n');
  put(dir, '.gitignore', 'node_modules\n.env\n');
}

/**
 * Run the CLI (or any node script) in a child process with a hard timeout.
 * Returns wall time, peak memory (MB), exit code and whether it was killed for taking too long.
 */
export function runNode(args, { cwd = REPO, timeoutMs = 120_000, env = {}, input, script = CLI, nodeArgs = [] } = {}) {
  return new Promise((resolveRun) => {
    const rssFile = join(STRESS, `.rss-${process.pid}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(STRESS, { recursive: true });
    const started = performance.now();
    const child = spawn(process.execPath, ['--require', RSS_HOOK, ...nodeArgs, script, ...args], {
      cwd,
      env: { ...process.env, STRESS_RSS_FILE: rssFile, NO_COLOR: '1', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const cap = 4_000_000;
    child.stdout.on('data', (d) => {
      if (stdout.length < cap) stdout += d;
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < cap) stderr += d;
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
      else child.kill('SIGKILL');
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      let rssKb = null;
      try {
        rssKb = Number(readFileSync(rssFile, 'utf8'));
        rmSync(rssFile, { force: true });
      } catch {
        // killed before it could write
      }
      resolveRun({
        wallMs: Math.round(performance.now() - started),
        // maxRSS is in kilobytes
        peakMb: rssKb ? Math.round(rssKb / 1024) : null,
        exitCode: timedOut ? null : code,
        timedOut,
        stdout,
        stderr,
      });
    });
  });
}

export const cli = (args, opts) => runNode(args, opts);
export const exists = existsSync;
