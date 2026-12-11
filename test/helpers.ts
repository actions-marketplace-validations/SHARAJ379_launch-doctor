import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Report } from '../src/types.js';

// On GitHub Actions these point at the real job summary, the real step outputs and the event of the run, and the CLI
// writes to the first two. Importing this file takes them out of this process, so a test that spreads process.env
// into a child process does not pass them on. A test file that does not import this one is covered by setup.ts, which
// npm test loads into every test file: it hands out stand-in files and fails the file if anything writes to them.
// Do not rely on either for a test that is about these variables: build its environment with cliEnv().
delete process.env.GITHUB_STEP_SUMMARY;
delete process.env.GITHUB_OUTPUT;
delete process.env.GITHUB_EVENT_NAME;

/**
 * The environment to run the CLI with from a test: this process's, without anything GitHub Actions adds
 * (GITHUB_STEP_SUMMARY, GITHUB_OUTPUT, GITHUB_EVENT_NAME, GITHUB_ACTIONS and the rest) and without FORCE_COLOR and
 * NO_COLOR, with `extra` on top.
 * A test of the job summary or the step outputs passes its own temp files in `extra`, for both variables, because one
 * scan writes both. A test never uses the runner's files.
 */
export function cliEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!/^(?:GITHUB_|(?:FORCE|NO)_COLOR$)/i.test(name)) env[name] = value;
  }
  return { ...env, ...extra };
}

/** Create a throwaway project folder from a { path: content } map. */
export function makeProject(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'launch-doctor-'));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

/**
 * Build a realistic-looking fake key at runtime, so no secret-shaped string
 * is ever committed to this repo (GitHub push protection would block it).
 */
export function fakeKey(prefix: string, length = 32, seed = 7): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let x = seed >>> 0 || 1;
  let out = '';
  for (let i = 0; i < length; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out += chars[x % chars.length];
  }
  return prefix + out;
}

export function fakeJwt(payload: Record<string, unknown>): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}.${fakeKey('', 43, 99)}`;
}

export function ids(report: Report): string[] {
  return report.categories.flatMap((c) => c.findings.map((f) => f.id));
}

export function manualIds(report: Report): string[] {
  return report.categories.flatMap((c) => c.manual.map((m) => m.id));
}

export function category(report: Report, id: string) {
  const c = report.categories.find((x) => x.id === id);
  if (!c) throw new Error(`no category ${id}`);
  return c;
}

export function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore' });
}

/** Run git with a throwaway identity (so commits work on any machine) and return its output. */
export function gitOut(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  ).trim();
}

/** A git repository with one commit holding `files`. */
export function makeRepo(files: Record<string, string>): string {
  const dir = makeProject(files);
  gitOut(dir, 'init', '-q');
  gitOut(dir, 'add', '-A');
  gitOut(dir, 'commit', '-q', '-m', 'base');
  return dir;
}
