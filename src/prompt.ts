import { spawnSync } from 'node:child_process';
import { type Dirent, existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { orderedFindings } from './fixes.js';
import { findClip, findProgram } from './programs.js';
import { readRegularFile } from './safe-fs.js';
import type { Finding, Report } from './types.js';

/** Fix prompt n (1-based, in LAUNCH_FIXES.md order), or null when there is no such prompt. */
export function promptFor(report: Report, n: number): Finding | null {
  return orderedFindings(report)[n - 1] ?? null;
}

interface ClipboardTool {
  name: string;
  args: string[];
  /** The bytes to send on stdin. */
  encode: (text: string) => Buffer;
  env?: NodeJS.ProcessEnv;
}

const utf8 = (text: string) => Buffer.from(text, 'utf8');
// clip.exe reads UTF-8 in the console code page (so "…" breaks), but recognises UTF-16. With a byte order mark
// it would keep the mark as a character, so none is sent.
const utf16 = (text: string) => Buffer.from(text, 'utf16le');

/** The clipboard tools to try on this system, in order. None on a Linux machine without a display. */
export function clipboardTools(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): ClipboardTool[] {
  if (platform === 'win32') return [{ name: 'clip', args: [], encode: utf16 }];
  if (platform === 'darwin') {
    return [{ name: 'pbcopy', args: [], encode: utf8, env: { ...env, LANG: env.LANG || 'en_US.UTF-8' } }];
  }
  const tools: ClipboardTool[] = [];
  if (env.WAYLAND_DISPLAY) tools.push({ name: 'wl-copy', args: [], encode: utf8 });
  if (env.DISPLAY) tools.push({ name: 'xclip', args: ['-selection', 'clipboard'], encode: utf8 });
  return tools;
}

/** Put text on the clipboard with the system's own tool. Returns the tool's name, or null if none worked. */
export function copyToClipboard(
  text: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  for (const tool of clipboardTools(platform, env)) {
    const toolEnv = tool.env ?? env;
    const program: { file: string; env: NodeJS.ProcessEnv; cwd?: string } | null =
      platform === 'win32' ? findClip(toolEnv) : findProgram(tool.name, process.cwd(), toolEnv);
    // Not found: this tool is skipped, and the caller prints the prompt instead.
    if (!program) continue;
    const res = spawnSync(program.file, tool.args, {
      input: tool.encode(text),
      stdio: ['pipe', 'ignore', 'ignore'],
      env: program.env,
      cwd: program.cwd,
      timeout: 5000,
      windowsHide: true,
    });
    if (!res.error && res.status === 0) return tool.name;
  }
  return null;
}

/** Files that mark a project in a language whose code Launch Doctor's checks don't read. */
const OTHER_LANGUAGES: [RegExp, string][] = [
  [/^Cargo\.toml$/, 'Rust'],
  [/^(?:pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?)$/, 'Java or Kotlin'],
  [/\.(?:csproj|fsproj|sln)$/, '.NET'],
  [/^pubspec\.yaml$/, 'Flutter (Dart)'],
  [/^Package\.swift$/, 'Swift'],
  [/^mix\.exs$/, 'Elixir'],
  [/^(?:CMakeLists\.txt|meson\.build)$/, 'C or C++'],
];

/** Files that mark a project Launch Doctor does read. */
const SUPPORTED = [
  'package.json',
  'requirements.txt',
  'pyproject.toml',
  'Pipfile',
  'setup.py',
  'manage.py',
  'Gemfile',
  'composer.json',
  'go.mod',
  'index.html',
];

/**
 * { language: 'Rust', marker: 'Cargo.toml' } when the folder is a project in a language Launch Doctor doesn't
 * analyse, with nothing it does (no package.json, no detected stack, no findings to fix). Null otherwise.
 */
export function unsupportedLanguage(
  root: string,
  report: Pick<Report, 'stack' | 'categories'>,
): { language: string; marker: string } | null {
  if (report.stack.length) return null;
  if (report.categories.some((c) => c.findings.length)) return null;
  if (SUPPORTED.some((f) => existsSync(`${root}/${f}`))) return null;
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return null;
  }
  for (const [re, language] of OTHER_LANGUAGES) {
    const marker = names.find((n) => re.test(n));
    if (marker) return { language, marker };
  }
  return null;
}

/** Folders that never hold a project of their own (or are too big to look through). */
const NOT_PROJECTS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'vendor',
  'target',
  'venv',
  '__pycache__',
  'AppData',
  'Library',
  'Applications',
]);

/** Files that make a folder a workspace root (a monorepo), where checking its projects together is the point. */
const WORKSPACE_FILES = ['pnpm-workspace.yaml', 'turbo.json', 'nx.json', 'lerna.json'];

/** Does `root` configure a monorepo: one of the files above, or "workspaces" in its package.json? */
function hasWorkspaceConfig(root: string): boolean {
  if (WORKSPACE_FILES.some((f) => existsSync(join(root, f)))) return true;
  // The project may not be yours, so package.json is read like every file of a project: a regular file, not a huge one.
  const text = readRegularFile(join(root, 'package.json'), 1024 * 1024);
  if (text === null) return false;
  try {
    const workspaces = (JSON.parse(text) as { workspaces?: unknown }).workspaces;
    return Array.isArray(workspaces) || (typeof workspaces === 'object' && workspaces !== null);
  } catch {
    return false;
  }
}

/**
 * Folders below `root` (three levels at most) that hold a project of their own, when `root` itself has no project
 * file. Run in a home folder or on the Desktop, a scan mixes them all into one grade. Null when `root` is a project,
 * or a workspace root (a monorepo, see hasWorkspaceConfig), or when fewer than two are found. Only folder names are
 * read, at most 2,000 folders.
 */
export function separateProjects(root: string): string[] | null {
  if (hasWorkspaceConfig(root) || SUPPORTED.some((f) => existsSync(join(root, f)))) return null;
  const found: string[] = [];
  let visited = 0;
  const visit = (rel: string, depth: number): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || NOT_PROJECTS.has(e.name)) continue;
      if (++visited > 2000 || found.length >= 20) return;
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (SUPPORTED.some((f) => existsSync(join(root, child, f)))) found.push(child);
      else if (depth < 2) visit(child, depth + 1);
    }
  };
  visit('', 0);
  return found.length >= 2 ? found.sort() : null;
}

/** The note under the report for separateProjects: what they are, and how to check one. */
export function separateProjectsNote(root: string, projects: string[], cwd = process.cwd()): string {
  const shown = projects.slice(0, 5);
  const first = relative(cwd, join(root, projects[0]!)).replace(/\\/g, '/') || '.';
  const folder = /^[\w./-]+$/.test(first) ? first : `"${first}"`;
  return [
    `  Note: this folder has no package.json (or similar) of its own, but ${projects.length} projects are inside it:`,
    ...shown.map((p) => `    ${p}`),
    ...(projects.length > shown.length ? [`    and ${projects.length - shown.length} more`] : []),
    '  The grade above mixes them. To check one project, run Launch Doctor in its folder:',
    `    cd ${folder}`,
    '    npx launch-doctor',
    '',
    '',
  ].join('\n');
}
