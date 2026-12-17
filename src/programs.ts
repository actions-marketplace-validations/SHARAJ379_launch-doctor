import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, posix, resolve, win32 } from 'node:path';

/** How git and the clipboard tools are located. They are started by absolute path. */

export interface Program {
  /** Absolute path of the program. */
  file: string;
  /** The environment to start it with. */
  env: NodeJS.ProcessEnv;
}

const NO_CWD_LOOKUP = 'NoDefaultCurrentDirectoryInExePath';

function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

const fold = (path: string): string => (process.platform === 'win32' ? path.toLowerCase() : path);

function inside(path: string, folder: string): boolean {
  const p = process.platform === 'win32' ? win32 : posix;
  const rel = p.relative(fold(folder), fold(path));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${p.sep}`) && !p.isAbsolute(rel));
}

/** On Windows "\tools" and "C:tools" depend on the current drive or folder, so they don't count as absolute. */
function fullyQualified(path: string): boolean {
  return process.platform === 'win32' ? /^(?:[a-z]:[\\/]|\\\\)/i.test(path) : posix.isAbsolute(path);
}

/** The scanned folder, and the git repository that holds it (found by looking for .git, without running anything). */
function projectFolders(folder: string): string[] {
  const start = real(folder);
  const home = fold(real(homedir()));
  for (let dir = start; ; dir = dirname(dir)) {
    // A git repository at the home folder is almost always an accident (see findGitRoot).
    if (existsSync(resolve(dir, '.git'))) return dir === start || fold(dir) === home ? [start] : [start, dir];
    if (dirname(dir) === dir) return [start];
  }
}

function isProgram(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform !== 'win32') accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function pathValue(env: NodeJS.ProcessEnv): string {
  if (process.platform !== 'win32') return env.PATH ?? '';
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path');
  return (key && env[key]) || '';
}

function childEnv(env: NodeJS.ProcessEnv, path: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  const replaced = new Set(['path', NO_CWD_LOOKUP.toLowerCase()]);
  for (const [key, value] of Object.entries(env)) {
    if (process.platform === 'win32' ? replaced.has(key.toLowerCase()) : key === 'PATH') continue;
    out[key] = value;
  }
  out.PATH = path;
  out[NO_CWD_LOOKUP] = '1';
  return out;
}

const cache = new Map<string, { file: string; path: string } | null>();

/**
 * The program `name`, for work on `folder`, or null when it isn't in any PATH entry that qualifies. The environment
 * it comes with has only the qualifying entries in PATH.
 */
export function findProgram(name: string, folder: string, env: NodeJS.ProcessEnv = process.env): Program | null {
  const raw = pathValue(env);
  const cwd = real(process.cwd());
  const key = [name, resolve(folder), cwd, raw].join('\0');
  let found = cache.get(key);
  if (found === undefined) {
    found = null;
    const excluded = projectFolders(folder);
    const allowed = (path: string) =>
      !excluded.some((f) => inside(path, f)) && !path.split(/[\\/]/).some((s) => s.toLowerCase() === 'node_modules');
    const windows = process.platform === 'win32';
    const entries = raw
      .split(windows ? ';' : ':')
      .map((e) => (windows ? e.replace(/"/g, '') : e))
      .filter((e) => fullyQualified(e))
      .filter((e) => {
        const dir = real(e);
        return fold(dir) !== fold(cwd) && allowed(dir);
      });
    for (const entry of entries) {
      const file = resolve(entry, windows ? `${name}.exe` : name);
      if (isProgram(file) && allowed(real(file))) {
        found = { file, path: entries.join(windows ? ';' : ':') };
        break;
      }
    }
    // Only successful lookups are kept, so a long-running MCP server notices when git is installed.
    if (found) cache.set(key, found);
  }
  return found ? { file: found.file, env: childEnv(env, found.path) } : null;
}

/** clip.exe from %SystemRoot%\System32, or null. PATH plays no part in finding it. */
export function findClip(env: NodeJS.ProcessEnv): (Program & { cwd: string }) | null {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'systemroot');
  const root = key ? env[key] : undefined;
  if (!root || !/^[a-z]:[\\/]/i.test(root)) return null;
  const dir = win32.join(root, 'System32');
  const file = win32.join(dir, 'clip.exe');
  return isProgram(file) ? { file, env: childEnv(env, dir), cwd: dir } : null;
}

/** What to tell the user when git can't be used for `folder` because of where it is (or isn't), else null. */
export function gitMissingReason(folder: string): string | null {
  if (findProgram('git', folder)) return null;
  return 'git was not found in an absolute PATH folder outside the scanned folder';
}
