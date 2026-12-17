import { execFileSync } from 'node:child_process';
import { devNull } from 'node:os';
import { findProgram } from './programs.js';

/**
 * Running git safely inside a folder we don't trust.
 *
 * A project downloaded with its .git folder (a zip, a tarball, a copied folder; a plain `git clone` never copies
 * .git/config) can set git options that run programs: core.fsmonitor, filter drivers (clean, smudge, process),
 * diff drivers (textconv, command), diff.external, the pager, signature checks and hooks. Every git command
 * Launch Doctor runs gets these settings, so none of them can run:
 *
 * - core.fsmonitor=false, no pager, no signature checks, hooks looked up in the null device (except for the one
 *   read-only lookup of the hooks folder that `init --hooks` makes, see gitHooksDir);
 * - every filter driver the configuration names gets an empty clean, smudge and process command (git runs
 *   nothing for an empty one), wherever the attributes that select it come from (.gitattributes,
 *   .git/info/attributes or core.attributesFile);
 * - log and diff calls also pass --no-textconv and --no-ext-diff (see SAFE_DIFF);
 * - and --ignore-submodules=all: otherwise `git diff` runs `git status` inside each checked-out submodule, where the
 *   submodule's own config (.git/modules/<name>/config, which a zip of the project can hold) applies, and its filter
 *   drivers are ones this repository's config doesn't name, so they can't be emptied here.
 *
 * When a driver name can't be overridden on the command line, git is treated as unavailable.
 */

/** Settings every git command gets. */
const FIXED = ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false'];

/** Hooks are looked up in the null device, so none can run (git status-like commands run post-index-change). */
const NO_HOOKS = ['-c', `core.hooksPath=${devNull}`];

/** Flags for every command that prints a diff or compares files (log -p, diff). See the notes above. */
export const SAFE_DIFF = ['--no-textconv', '--no-ext-diff', '--ignore-submodules=all'];

/** No git command we run should take this long; a hang (a FIFO for a config file, for example) is cut off. */
export const GIT_TIMEOUT_MS = 60_000;

const overrideCache = new Map<string, string[] | null>();

/**
 * `-c` settings that empty every filter driver the configuration seen from `cwd` defines, or null when one
 * can't be overridden safely. Reading the configuration runs nothing.
 */
function driverOverrides(cwd: string): string[] | null {
  const cached = overrideCache.get(cwd);
  if (cached !== undefined) return cached;
  // Not cached: see findProgram.
  const program = findProgram('git', cwd);
  if (!program) return null;
  let names: string[];
  try {
    const out = execFileSync(program.file, [...FIXED, 'config', '-z', '--name-only', '--get-regexp', '^filter\\.'], {
      cwd,
      env: program.env,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: 16 * 1024 * 1024,
    }).toString();
    names = out.split('\0').filter(Boolean);
  } catch (err) {
    // Exit code 1 means no filter is configured. Any other failure (no git, a broken config, a timeout) means we
    // can't know which drivers exist, so git isn't run at all.
    if ((err as { status?: number | null }).status !== 1) {
      overrideCache.set(cwd, null);
      return null;
    }
    names = [];
  }
  const drivers = new Set<string>();
  let unsafe = false;
  for (const name of names) {
    const m = /^filter\.(.+)\.[^.]+$/s.exec(name);
    if (!m) continue;
    const driver = m[1]!;
    // "-c" splits the setting at its first "="; such a name can't be overridden, so refuse to run git at all.
    if (/[=\n\0]/.test(driver)) unsafe = true;
    drivers.add(driver);
  }
  const result = unsafe
    ? null
    : [...drivers].flatMap((d) => [
        '-c',
        `filter.${d}.clean=`,
        '-c',
        `filter.${d}.smudge=`,
        '-c',
        `filter.${d}.process=`,
        '-c',
        `filter.${d}.required=false`,
      ]);
  overrideCache.set(cwd, result);
  return result;
}

/**
 * The full argument list for a git command run in `cwd`, or null when it isn't safe to run git there.
 * Every git call goes through here (a test checks this).
 */
export function gitArgs(cwd: string, args: string[], { ownHooks = false } = {}): string[] | null {
  const overrides = driverOverrides(cwd);
  if (overrides === null) return null;
  return [...FIXED, ...(ownHooks ? [] : NO_HOOKS), ...overrides, ...args];
}

/** Run git in `cwd`. Returns stdout, or null when git fails, isn't installed, times out or isn't safe to run. */
export function git(cwd: string, args: string[]): string | null {
  return gitStatus(cwd, args).stdout;
}

/**
 * The repository's own hooks folder (core.hooksPath, or .git/hooks), for `init --hooks`, which you run on your own
 * project to install a hook there. The only git command that sees the repository's hooks setting; it runs nothing.
 */
export function gitHooksDir(cwd: string): string | null {
  return gitStatus(cwd, ['rev-parse', '--git-path', 'hooks'], { ownHooks: true }).stdout?.trim() || null;
}

/** Like git(), but also reports the exit code, for commands where exit code 1 is an answer, not a failure. */
export function gitStatus(
  cwd: string,
  args: string[],
  opts: { ownHooks?: boolean } = {},
): { stdout: string | null; status: number | null } {
  const full = gitArgs(cwd, args, opts);
  const program = findProgram('git', cwd);
  if (!full || !program) return { stdout: null, status: null };
  try {
    const stdout = execFileSync(program.file, full, {
      cwd,
      env: program.env,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
      timeout: GIT_TIMEOUT_MS,
    }).toString();
    return { stdout, status: 0 };
  } catch (err) {
    return { stdout: null, status: (err as { status?: number | null }).status ?? null };
  }
}
