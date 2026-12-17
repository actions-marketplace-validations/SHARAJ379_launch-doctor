import { chmodSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { gitHooksDir } from './git.js';
import { gitMissingReason } from './programs.js';
import { CONFIG_FILE_MAX_BYTES, findGitRoot } from './project.js';
import { entryKind, readRegularFile, writeInside, writeRegularFile } from './safe-fs.js';
import { version } from './version.js';

export interface HookSetupResult {
  created: string[];
  /** Existing files that a launch-doctor hook was added to. */
  updated: string[];
  /** [file, why] for everything left alone. */
  skipped: [string, string][];
}

/**
 * The package spec every generated hook, workflow and MCP setup runs: this exact version ("launch-doctor@0.4.7"),
 * never a range. A hook runs again and again, so a range would run whatever was published to npm
 * next, without anyone looking at it. `init --hooks --upgrade` moves the hooks to a newer version on purpose.
 */
export function pinnedPackage(): string {
  return `launch-doctor@${version()}`;
}

/**
 * `--yes` so npx never stops to ask for permission when an AI tool or git runs it without a terminal. With an exact
 * version that only skips the "install this package?" question; it never picks a different version. The package is
 * in double quotes because the "^" in the ranges older releases wrote means something to cmd.exe and to zsh.
 */
const claudeCommand = () => `npx --yes "${pinnedPackage()}" hook claude`;
const cursorCommand = () => `npx --yes "${pinnedPackage()}" hook cursor`;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Read a JSON file. `null` = it doesn't exist, `'invalid'` = it isn't a JSON object, `'special'` = it is a link,
 * a FIFO or another special file (never opened or written through, see src/safe-fs.ts).
 */
function readJson(path: string): Json | null | 'invalid' | 'special' {
  const kind = entryKind(path);
  if (kind === 'missing') return null;
  const text = kind === 'file' ? readRegularFile(path, CONFIG_FILE_MAX_BYTES) : null;
  if (text === null) return 'special';
  try {
    const v = JSON.parse(text);
    return isObject(v) ? v : 'invalid';
  } catch {
    return 'invalid';
  }
}

const SPECIAL = 'it is a link or a special file, not a regular file, so it was left alone';

/**
 * Write `rel` inside `root`. Returns why it was left alone instead, when its folder is a link (a .claude pointing to
 * ~/.claude, say) or it can't be written: the hook is reported as skipped, and the other hooks are still set up.
 */
function writeJson(root: string, rel: string, data: Json): string | null {
  try {
    writeInside(root, rel, `${JSON.stringify(data, null, 2)}\n`);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/**
 * Does this hook list already run a launch-doctor hook command? Any version counts, including the unpinned commands
 * older releases wrote: re-running init never adds a second hook, and never rewrites one the user already has.
 */
const hasOurCommand = (entries: unknown, tool: 'claude' | 'cursor'): boolean =>
  ourCommand(tool).test(JSON.stringify(entries ?? null));

/** A launch-doctor hook command for this tool, pinned or not, as it appears in JSON text (quotes escaped). */
const ourCommand = (tool: 'claude' | 'cursor'): RegExp =>
  new RegExp(String.raw`\blaunch-doctor(?:@[^\s"\\]+)?\\?"? hook ${tool}\b`);

/** .claude/settings.json: a PostToolUse hook that checks each file Claude Code's Write and Edit tools change. */
function setupClaude(root: string, result: HookSetupResult): void {
  const rel = '.claude/settings.json';
  const path = join(root, rel);
  const settings = readJson(path);
  if (settings === 'special') return void result.skipped.push([rel, SPECIAL]);
  if (settings === 'invalid')
    return void result.skipped.push([rel, "it isn't a valid JSON object, so it was left alone"]);
  const data: Json = settings ?? {};
  const hooks = data.hooks ?? {};
  if (!isObject(hooks)) return void result.skipped.push([rel, '"hooks" has an unexpected shape, so it was left alone']);
  const post = hooks.PostToolUse ?? [];
  if (!Array.isArray(post))
    return void result.skipped.push([rel, '"hooks.PostToolUse" has an unexpected shape, so it was left alone']);
  if (hasOurCommand(post, 'claude')) return void result.skipped.push([rel, 'already set up']);
  post.push({ matcher: 'Write|Edit|MultiEdit', hooks: [{ type: 'command', command: claudeCommand(), timeout: 60 }] });
  const failed = writeJson(root, rel, { ...data, hooks: { ...hooks, PostToolUse: post } });
  if (failed) return void result.skipped.push([rel, failed]);
  (settings === null ? result.created : result.updated).push(rel);
}

/** .cursor/hooks.json: a stop hook that checks the files changed since the last commit when the agent finishes. */
function setupCursor(root: string, result: HookSetupResult): void {
  const rel = '.cursor/hooks.json';
  const path = join(root, rel);
  const config = readJson(path);
  if (config === 'special') return void result.skipped.push([rel, SPECIAL]);
  if (config === 'invalid')
    return void result.skipped.push([rel, "it isn't a valid JSON object, so it was left alone"]);
  const data: Json = config ?? {};
  const hooks = data.hooks ?? {};
  if (!isObject(hooks)) return void result.skipped.push([rel, '"hooks" has an unexpected shape, so it was left alone']);
  const stop = hooks.stop ?? [];
  if (!Array.isArray(stop))
    return void result.skipped.push([rel, '"hooks.stop" has an unexpected shape, so it was left alone']);
  if (hasOurCommand(stop, 'cursor')) return void result.skipped.push([rel, 'already set up']);
  stop.push({ command: cursorCommand(), timeout: 60 });
  const failed = writeJson(root, rel, { version: 1, ...data, hooks: { ...hooks, stop } });
  if (failed) return void result.skipped.push([rel, failed]);
  (config === null ? result.created : result.updated).push(rel);
}

const MARK_START = '# >>> launch-doctor (added by "launch-doctor init --hooks") >>>';
const MARK_END = '# <<< launch-doctor <<<';

/**
 * A value in single quotes for a POSIX shell. Nothing inside single quotes is expanded, so a folder named
 * `app$(curl ...)` stays a folder name; a single quote in the value is written as '\''.
 */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The exit code "--pre-commit" gives for critical problems, in place of the 1 that --ci uses. npm, npx and an old
 * Node.js also exit with 1 when they can't run Launch Doctor at all, so the hook can't read 1 as "problems found".
 */
export const PRE_COMMIT_EXIT_CODE = 42;

/**
 * The block added to the pre-commit hook. Only PRE_COMMIT_EXIT_CODE stops the commit. Any other failure (no network
 * for npx, no npx, an old Node.js, a crash) lets the commit go ahead and says that it was not checked.
 * `args` is what follows the package on the command line.
 */
function hookBlock(args: string): string {
  return [
    MARK_START,
    '# Quiet when everything is fine: something is only printed when the commit has problems or was not checked.',
    'launch_doctor_status=0',
    // "||" keeps a hook that runs with "set -e" from stopping here.
    `launch_doctor_output=$(npx --yes "${pinnedPackage()}"${args} 2>&1) || launch_doctor_status=$?`,
    `if [ "$launch_doctor_status" -eq ${PRE_COMMIT_EXIT_CODE} ]; then`,
    '  printf "%s\\n" "$launch_doctor_output" >&2',
    '  echo "Launch Doctor found critical problems in the files you are committing. Fix them, or commit anyway with: git commit --no-verify" >&2',
    '  exit 1',
    'elif [ "$launch_doctor_status" -ne 0 ]; then',
    '  echo "Launch Doctor check skipped: could not run (exit code $launch_doctor_status). This commit was not checked. Reason:" >&2',
    // biome-ignore lint/suspicious/noTemplateCurlyInString: shell syntax, not a JavaScript template
    '  printf "%s\\n" "${launch_doctor_output:-no output}" >&2',
    'fi',
    MARK_END,
    '',
  ].join('\n');
}

export function preCommitBlock(projectDir: string): string {
  // "./" keeps a folder named like an option ("-x", "--ci") from being read as one.
  const dir = projectDir ? ` ${shellQuote(projectDir.startsWith('-') ? `./${projectDir}` : projectDir)}` : '';
  return hookBlock(`${dir} --staged --ci --no-file --pre-commit`);
}

/** A hook script a POSIX shell can run (so the block can be added to it). */
const SHELL_SHEBANG = /^#!\s*(?:\/usr\/bin\/env\s+(?:-S\s+)?)?(?:\S*\/)?(?:sh|bash|zsh|dash|ash)\b/;

/** .git/pre-commit (or wherever core.hooksPath points): checks the staged files. */
function setupPreCommit(root: string, result: HookSetupResult): void {
  const gitRoot = findGitRoot(root);
  if (!gitRoot) {
    return void result.skipped.push([
      'pre-commit hook',
      gitMissingReason(root) ?? "this folder isn't in a git repository",
    ]);
  }
  const hooksPath = gitHooksDir(root);
  if (!hooksPath) return void result.skipped.push(['pre-commit hook', "couldn't find the git hooks folder"]);
  const file = resolve(root, hooksPath, 'pre-commit');
  const shown = relative(root, file).replace(/\\/g, '/');
  const label = shown.startsWith('..') || isAbsolute(shown) ? file : shown;
  // When the project is a subfolder of the repository, tell the CLI which folder to check.
  // Real paths on both sides: git and the shell may spell the same folder differently (symlinks, Windows short names).
  const projectDir = relative(realpathSync.native(gitRoot), realpathSync.native(root)).replace(/\\/g, '/');
  const block = preCommitBlock(projectDir);

  const kind = entryKind(file);
  if (kind === 'missing') {
    mkdirSync(dirname(file), { recursive: true });
    writeRegularFile(file, `#!/bin/sh\n${block}`);
    try {
      chmodSync(file, 0o755);
    } catch {
      // Windows has no file modes; Git for Windows runs the hook anyway.
    }
    return void result.created.push(label);
  }
  // A hook that is a symlink (to a script kept in the repository, say) is left for you to edit.
  const text = kind === 'file' ? readRegularFile(file, CONFIG_FILE_MAX_BYTES) : null;
  if (text === null) {
    return void result.skipped.push([
      label,
      `${SPECIAL}; add "npx launch-doctor --staged --ci --no-file" to the script it runs yourself`,
    ]);
  }
  if (text.includes(MARK_START)) return void result.skipped.push([label, 'already set up']);
  const lines = text.split('\n');
  const hasShebang = lines[0]!.startsWith('#!');
  if (hasShebang && !SHELL_SHEBANG.test(lines[0]!)) {
    return void result.skipped.push([
      label,
      'it is not a shell script, so add "npx launch-doctor --staged --ci --no-file" to it yourself',
    ]);
  }
  // Right after the shebang, so a later "exit 0" in the existing hook can't skip it.
  const head = hasShebang ? [lines[0]!] : [];
  const rest = hasShebang ? lines.slice(1) : lines;
  writeRegularFile(file, [...head, block.trimEnd(), ...rest].join('\n'));
  result.updated.push(label);
}

/** Set up the Claude Code hook, the Cursor hook and the git pre-commit hook. Existing files are merged into, never replaced. */
export function setupHooks(root: string): HookSetupResult {
  const result: HookSetupResult = { created: [], updated: [], skipped: [] };
  setupClaude(root, result);
  setupCursor(root, result);
  setupPreCommit(root, result);
  return result;
}

export interface HookChange {
  file: string;
  /** The lines that change, before and after. */
  before: string[];
  after: string[];
  /** The new file contents (written by upgradeHooks unless dryRun). */
  text: string;
}

export interface HookUpgradeResult {
  changed: HookChange[];
  /** [file, package spec] already on the current version. */
  current: [string, string][];
  /** Files whose launch-doctor hook has no version: it runs the newest release, so it is reported, not rewritten. */
  unpinned: string[];
  /** [file, why] for files with no launch-doctor hook, or that could not be read. */
  skipped: [string, string][];
}

/**
 * A pinned package spec as init --hooks writes it: launch-doctor@0.4.7 since 0.4.7, and the minor range
 * launch-doctor@^0.4.0 that older releases wrote. Both are upgraded to the exact version.
 */
const PINNED_SPEC = /launch-doctor@\^?\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?/g;

/**
 * Upgrade one file: replace the pinned package spec on the lines `isOurs` accepts. Every other line, and the
 * file's formatting, stays exactly as it was.
 */
function upgradeText(
  file: string,
  text: string,
  isOurs: (line: string, index: number) => boolean,
  result: HookUpgradeResult,
): HookChange | null {
  const target = pinnedPackage();
  const lines = text.split('\n');
  const before: string[] = [];
  const after: string[] = [];
  let ours = 0;
  let pinned = 0;
  const out = lines.map((line, i) => {
    if (!isOurs(line, i)) return line;
    ours++;
    if (!PINNED_SPEC.test(line)) return line;
    PINNED_SPEC.lastIndex = 0;
    pinned++;
    const next = line.replace(PINNED_SPEC, target);
    if (next !== line) {
      before.push(line.trim());
      after.push(next.trim());
    }
    return next;
  });
  if (!ours) {
    result.skipped.push([file, 'no launch-doctor hook in it']);
    return null;
  }
  if (pinned < ours) result.unpinned.push(file);
  if (!before.length) {
    if (pinned) result.current.push([file, target]);
    return null;
  }
  return { file, before, after, text: out.join('\n') };
}

/** The command line of a pre-commit block: the package, then its arguments (the folder and the flags). */
const BLOCK_COMMAND =
  /^launch_doctor_output=\$\(npx (?:--yes )?"?(launch-doctor(?:@[^\s"]+)?)"?(.*) 2>&1\)(?: \|\| launch_doctor_status=\$\?)?\s*$/;

/**
 * Upgrade the pre-commit hook: rewrite the lines between the markers init --hooks added, keeping the folder and flags
 * of the command that is there. Nothing outside the markers changes.
 */
function upgradeBlock(file: string, text: string, result: HookUpgradeResult): HookChange | null {
  const lines = text.split('\n');
  const skip = (why: string) => {
    result.skipped.push([file, why]);
    return null;
  };
  const start = lines.findIndex((l) => l.includes(MARK_START));
  if (start < 0) {
    return skip(
      text.includes('launch-doctor')
        ? 'it mentions launch-doctor but has no markers from "init --hooks", so it was left alone'
        : 'no launch-doctor hook in it',
    );
  }
  const end = lines.findIndex((l, i) => i > start && l.includes(MARK_END));
  if (end < 0) return skip('the launch-doctor block has no end marker, so it was left alone');
  const old = lines.slice(start + 1, end);
  const command = old.map((l) => BLOCK_COMMAND.exec(l)).find((m) => m !== null);
  if (!command) {
    return skip('the launch-doctor block was edited, so it was left alone: delete it and run "init --hooks"');
  }
  const [, spec, args] = command;
  if (!spec!.includes('@')) {
    result.unpinned.push(file);
    return null;
  }
  const eol = lines[start]!.endsWith('\r') ? '\r' : '';
  const fresh = hookBlock(/\s--pre-commit(?:\s|$)/.test(args!) ? args! : `${args} --pre-commit`)
    .split('\n')
    .slice(1, -2)
    .map((l) => `${l}${eol}`);
  if (fresh.join('\n') === old.join('\n')) {
    result.current.push([file, pinnedPackage()]);
    return null;
  }
  const only = (from: string[], other: string[]) => from.filter((l) => !other.includes(l)).map((l) => l.trim());
  lines.splice(start + 1, old.length, ...fresh);
  return { file, before: only(old, fresh), after: only(fresh, old), text: lines.join('\n') };
}

/** The text of a hook file, or a reason it was skipped. */
function readHookFile(path: string, rel: string, result: HookUpgradeResult): string | null {
  const kind = entryKind(path);
  if (kind === 'missing') {
    result.skipped.push([rel, 'not found']);
    return null;
  }
  const text = kind === 'file' ? readRegularFile(path, CONFIG_FILE_MAX_BYTES) : null;
  if (text === null) result.skipped.push([rel, SPECIAL]);
  return text;
}

/**
 * `init --hooks --upgrade`: move the hooks that init --hooks installed onto this exact version
 * (launch-doctor@^0.4.0 or launch-doctor@0.4.7 becomes launch-doctor@0.4.8, say). In the JSON files only the
 * launch-doctor command changes; in the pre-commit hook the whole block between the markers is rewritten. Other
 * hooks, other settings and the files' formatting are left alone. Hooks installed without a version are reported, not
 * rewritten. With dryRun, nothing is written.
 */
export function upgradeHooks(root: string, { dryRun = false } = {}): HookUpgradeResult {
  const result: HookUpgradeResult = { changed: [], current: [], unpinned: [], skipped: [] };
  const changes: [string, HookChange][] = [];

  for (const [rel, tool] of [
    ['.claude/settings.json', 'claude'],
    ['.cursor/hooks.json', 'cursor'],
  ] as const) {
    const path = join(root, rel);
    const text = readHookFile(path, rel, result);
    if (text === null) continue;
    // A JSON line holding our hook command: "command": "npx --yes \"launch-doctor@^0.4.0\" hook claude"
    const ours = ourCommand(tool);
    const change = upgradeText(rel, text, (line) => ours.test(line), result);
    if (!change) continue;
    try {
      JSON.parse(change.text);
    } catch {
      result.skipped.push([rel, 'the upgraded file would not be valid JSON, so it was left alone']);
      continue;
    }
    changes.push([path, change]);
  }

  const gitRoot = findGitRoot(root);
  const hooksPath = gitRoot ? gitHooksDir(root) : null;
  if (!hooksPath) {
    result.skipped.push([
      'pre-commit hook',
      gitRoot ? "couldn't find the git hooks folder" : (gitMissingReason(root) ?? 'not a git repository'),
    ]);
  } else {
    const path = resolve(root, hooksPath, 'pre-commit');
    const shown = relative(root, path).replace(/\\/g, '/');
    const rel = shown.startsWith('..') || isAbsolute(shown) ? path : shown;
    const text = readHookFile(path, rel, result);
    const change = text === null ? null : upgradeBlock(rel, text, result);
    if (change) changes.push([path, change]);
  }

  for (const [path, change] of changes) {
    if (!dryRun) writeRegularFile(path, change.text);
    result.changed.push(change);
  }
  return result;
}
