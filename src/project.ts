import { gitMissingReason } from './programs.js';
import { type Dirent, existsSync, lstatSync, readdirSync, readFileSync, type Stats, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { stripComments } from './comments.js';
import { decodeText } from './decode.js';
import { git, gitStatus, SAFE_DIFF } from './git.js';
import { compileIgnore, type IgnoreRule, matchesGitignore, matchesIgnore } from './ignore.js';
import { type NotReadEntry, partlyReadLanguage, unreadLanguage } from './not-read.js';
import { entryKind, readRegularFile } from './safe-fs.js';
import type { Options, ScanCoverage } from './types.js';

/** Largest .launchdoctorignore or baseline file read; anything bigger is treated as missing. */
export const CONFIG_FILE_MAX_BYTES = 16 * 1024 * 1024;
/** Lines of .launchdoctorignore used; the rest are skipped and the report says so. */
export const MAX_IGNORE_LINES = 1000;

export interface SourceFile {
  /** Path relative to the project root, always with forward slashes. */
  path: string;
  content: string;
  /** Stored as UTF-16 (git itself cannot read a .gitignore like that). */
  utf16?: true;
}

export interface Match {
  file: SourceFile;
  index: number;
  line: number;
  match: RegExpExecArray;
}

export type FileFilter = (file: SourceFile) => boolean;

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  'vendor',
  'target',
  'venv',
  '__pycache__',
  'generated',
  'Pods',
  'bower_components',
]);

const CODE_EXT = new Set([
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.vue',
  '.svelte',
  '.astro',
  '.html',
  '.htm',
  '.py',
  '.rb',
  '.php',
  '.go',
]);

/** Server-side page templates. Read as text so the meta tags in them count; they are not code files. */
const TEMPLATE_EXT = new Set([
  '.pug',
  '.jade',
  '.ejs',
  '.hbs',
  '.handlebars',
  '.njk',
  '.liquid',
  '.twig',
  '.erb',
  '.jinja',
  '.j2',
]);

/** A server-side page template (Pug, EJS, Handlebars and others). */
export function isTemplateFile(file: SourceFile | string): boolean {
  const p = typeof file === 'string' ? file : file.path;
  return TEMPLATE_EXT.has(extname(p).toLowerCase());
}

const TEXT_EXT = new Set([
  ...CODE_EXT,
  ...TEMPLATE_EXT,
  '.json',
  '.toml',
  '.yaml',
  '.yml',
  '.sql',
  '.rules',
  '.prisma',
  '.md',
  '.mdx',
  '.txt',
  '.xml',
  '.plist',
]);

const SPECIAL_NAMES = new Set([
  'firestore.rules',
  'storage.rules',
  'database.rules.json',
  '.gitignore',
  'dockerfile',
  'procfile',
]);

const SKIP_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'npm-shrinkwrap.json',
  'launch_fixes.md',
  '.launchdoctor-baseline.json',
]);

export const MAX_FILES = 20_000;
export const MAX_FILE_SIZE = 1_000_000;
/** Total size of the text files read in one scan (128 MB). Past it, the rest are skipped and the report says so. */
export const MAX_TOTAL_BYTES = 128 * 1024 * 1024;

/** Built bundles are bigger than source files; past this they are listed as not checked. */
const MAX_ASSET_SIZE = 5_000_000;
const BUILD_OUTPUT = new Set(['build', 'dist', 'out', 'vendor']);
const inPublic = (relPath: string) => /(^|\/)public(\/|$)/.test(relPath);

/**
 * Settings files of AI coding tools, in hidden folders that are otherwise left out. MCP server entries are a common
 * place to paste a live key, so these are read, for keys and nothing else. (.mcp.json is at the root and read anyway.)
 */
const AI_CONFIG_FILES: Record<string, readonly string[]> = {
  '.amazonq': ['mcp.json'],
  '.claude': ['settings.json', 'settings.local.json', 'mcp.json'],
  '.codex': ['config.toml'],
  '.continue': ['config.json', 'config.yaml'],
  '.cursor': ['mcp.json'],
  '.gemini': ['settings.json'],
  '.kiro': ['settings/mcp.json'],
  '.roo': ['mcp.json'],
  '.vscode': ['mcp.json', 'settings.json'],
  '.windsurf': ['mcp.json', 'mcp_config.json'],
};
/** Folders under src/ that are left out as generated code, but are part of the source tree: read for keys only. */
const KEYS_ONLY_DIRS = new Set(['build', 'generated']);
const MAX_KEYS_ONLY_FILES = 2_000;

export function isCodeFile(file: SourceFile | string): boolean {
  const p = typeof file === 'string' ? file : file.path;
  return CODE_EXT.has(extname(p).toLowerCase());
}

export function isEnvPath(p: string): boolean {
  const name = basename(p).toLowerCase();
  return name === '.env' || name.startsWith('.env.') || name.endsWith('.env');
}

export function isExampleEnvPath(p: string): boolean {
  // .env.example, .env.sample, and .example.env (the word can come before or after "env")
  return (
    isEnvPath(p) && /(?:^|[._-])(?:example|sample|template|defaults?|dist|schema|tpl)(?:[._-]|$)/i.test(basename(p))
  );
}

export function isRealEnvPath(p: string): boolean {
  return isEnvPath(p) && !isExampleEnvPath(p);
}

export function isTestPath(p: string): boolean {
  return (
    /(^|\/)(__tests__|tests?|spec|e2e|cypress|fixtures|mocks?|__mocks__|stories)\//i.test(p) ||
    /\.(test|spec|stories)\.[a-z]+$/i.test(p)
  );
}

function shouldRead(name: string): boolean {
  const lower = name.toLowerCase();
  if (SKIP_FILES.has(lower)) return false;
  if (isEnvPath(lower) || SPECIAL_NAMES.has(lower)) return true;
  if (lower.endsWith('.min.js') || lower.endsWith('.map')) return false;
  return TEXT_EXT.has(extname(lower));
}

/** Does this file handle HTTP requests (an API route, server action, edge function, Express/Flask route)? */
export function isRouteLike(f: SourceFile): boolean {
  return (
    /(^|\/)(api|routes?|functions|server|actions?|trpc|handlers?)\//.test(f.path) ||
    /(^|\/)route\.(t|j)s$|\+server\.(t|j)s$|\.server\.(t|j)s$|(^|\/)actions?\.(t|j)s$/.test(f.path) ||
    /["']use server["']/.test(f.content) ||
    /\b(?:app|router)\.(?:post|get|all)\s*\(|Deno\.serve\s*\(|\bserve\s*\(\s*async/.test(f.content) ||
    /@(?:app|router|bp|blueprint|api)\.(?:route|get|post|put|patch|delete)\s*\(|\burlpatterns\s*=/.test(f.content)
  );
}

/** Mobile app frameworks: their code ships inside the app people install. */
const MOBILE_PACKAGES = ['expo', 'react-native'];

/** Web frameworks that make a React Native / Expo project a website too (react and react-dom alone don't). */
const WEB_FRAMEWORKS = [
  'next',
  'vite',
  'react-scripts',
  'vue',
  'svelte',
  'nuxt',
  'astro',
  '@sveltejs/kit',
  'solid-js',
  'preact',
  '@angular/core',
  '@remix-run/react',
  'lit',
];

/** Files in a mobile app's folder that don't ship inside the app. */
const MOBILE_NOT_SHIPPED =
  /(^|\/)(server|api|backend|functions|scripts|supabase|e2e|__tests__)\/|\+api\.[cm]?[jt]sx?$|\.server\.[cm]?[jt]sx?$|(^|\/)(metro|babel|jest|eslint|tailwind|postcss|webpack|vitest)\.config\./;

const FRONTEND_PACKAGES = [
  'react',
  'react-dom',
  'vue',
  'svelte',
  'next',
  'nuxt',
  'astro',
  '@sveltejs/kit',
  'solid-js',
  'preact',
  '@angular/core',
  '@remix-run/react',
  'lit',
];

/** Server frameworks: a command-line tool that depends on one may well be serving a website. */
const SERVER_FRAMEWORKS = ['express', 'fastify', 'hono', '@hono/node-server', 'koa', '@nestjs/core', '@hapi/hapi'];

/** Turn an import specifier into a package name ("@scope/pkg/sub@1" -> "@scope/pkg"). */
export function packageNameOf(spec: string): string | null {
  let s = spec
    .replace(/^npm:/, '')
    .replace(/^jsr:/, '')
    .replace(/^https?:\/\/(?:esm\.sh|cdn\.skypack\.dev|cdn\.jsdelivr\.net\/npm|unpkg\.com)\//, '')
    .replace(/[?#].*$/, '');
  if (!s || s.startsWith('.') || s.startsWith('/') || s.startsWith('node:') || /^[a-z]+:/i.test(s)) return null;
  const parts = s.split('/');
  s = s.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
  s = s.replace(/(?<=.)@.*$/, '');
  return s || null;
}

// "^[ \t]*import", not "^\s*import": with the m flag, \s* ran across every following newline from each line start,
// so a file of blank lines took quadratic time (100 KB of newlines hung the scan).
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^[ \t]*import\s+)["']([^"'\n]+)["']/gm;
const PY_IMPORT_RE = /^[ \t]*(?:from|import)[ \t]+([A-Za-z_][\w.]*)/gm;

/** Python package/module names mapped to the npm names the checks look for. */
const PY_ALIASES: Record<string, string> = {
  fastapi: 'fastapi',
  flask: 'flask',
  django: 'django',
  supabase: '@supabase/supabase-js',
  stripe: 'stripe',
  openai: 'openai',
  anthropic: '@anthropic-ai/sdk',
  razorpay: 'razorpay',
  sentry_sdk: '@sentry/python',
  'sentry-sdk': '@sentry/python',
  resend: 'resend',
  twilio: 'twilio',
  firebase_admin: 'firebase-admin',
  'firebase-admin': 'firebase-admin',
  pymongo: 'mongodb',
  motor: 'mongodb',
  psycopg2: 'pg',
  'psycopg2-binary': 'pg',
  psycopg: 'pg',
  asyncpg: 'pg',
  sqlalchemy: 'sqlalchemy',
  sqlite3: 'sqlite3',
  'google.generativeai': '@google/generative-ai',
  'google-generativeai': '@google/generative-ai',
  'google.genai': '@google/genai',
  'google-genai': '@google/genai',
  groq: 'groq-sdk',
  mistralai: '@mistralai/mistralai',
  replicate: 'replicate',
  sendgrid: '@sendgrid/mail',
  posthog: 'posthog-node',
  langchain: 'langchain',
  flask_limiter: 'limiter',
  'flask-limiter': 'limiter',
  slowapi: 'limiter',
  'django-ratelimit': 'limiter',
  jwt: 'pyjwt',
  pyjwt: 'pyjwt',
  jose: 'python-jose',
  'python-jose': 'python-jose',
};

function pythonDep(name: string): string | null {
  const lower = name.toLowerCase();
  return (
    PY_ALIASES[lower] ?? PY_ALIASES[lower.split('.').slice(0, 2).join('.')] ?? PY_ALIASES[lower.split('.')[0]!] ?? null
  );
}

export class ProjectContext {
  readonly root: string;
  readonly name: string;
  readonly options: Options;
  /** Every file path we saw, including images and other binaries. */
  readonly paths: string[] = [];
  /** Text files we read. */
  readonly files: SourceFile[] = [];
  truncated = false;
  /** Did the scan stop reading files because MAX_TOTAL_BYTES were read? */
  byteLimitReached = false;
  private bytesRead = 0;
  /** What the walk did not read, by reason (for Report.coverage). */
  private readonly skipCounts = {
    tooLarge: 0,
    notText: 0,
    special: 0,
    ignoredByFile: 0,
    pastByteLimit: 0,
    unreadable: 0,
  };
  /** Built JavaScript under public/: served to visitors, so searched for keys and nothing else. */
  readonly builtAssets: SourceFile[] = [];
  /** AI tool settings files and code under src/build and src/generated: searched for keys and nothing else. */
  readonly keyOnlyFiles: SourceFile[] = [];
  private readonly keyOnlyByPath = new Map<string, SourceFile>();
  /** Paths that were not (fully) looked at, for Report.notRead. */
  readonly notRead: NotReadEntry[] = [];
  /** Folders the walk listed, to notice ones that are deleted while the scan runs. */
  private readonly walked: string[] = [];
  /** The names of folders the walk did not enter (dependencies, build output, hidden folders). */
  private readonly foldersLeftOut: string[] = [];
  /** Folders left out because they are separate git repositories (they have their own .git folder). */
  readonly nestedRepos: string[] = [];
  readonly deps = new Set<string>();
  readonly imports = new Set<string>();
  readonly scripts: string[] = [];
  readonly gitRoot: string | null;
  readonly isSpa: boolean;
  /**
   * Is this a web app (a frontend, server routes, or an index.html page)?
   * Monitoring, legal pages and first impressions only matter for web apps.
   */
  readonly isWebApp: boolean;
  /** Is this a React Native / Expo app (or does it contain one)? */
  readonly isMobileApp: boolean;
  /** Every package.json folder ("" for the root), and whether it is a mobile app. */
  private readonly packageDirs: { dir: string; mobile: boolean }[] = [];
  /** Does the root package.json declare a "bin" (is this a command-line tool)? */
  private rootIsCli = false;
  /** Finding / checklist ids silenced in .launchdoctorignore. */
  readonly ignoredIds = new Set<string>();
  /** Lines of .launchdoctorignore past the first MAX_IGNORE_LINES, which were not used. */
  ignoreLinesSkipped = 0;
  private ignoredPathRules: IgnoreRule[] = [];
  private readonly tracked: Set<string> | null;
  private readonly byPath = new Map<string, SourceFile>();
  private readonly clientCache = new Map<string, boolean>();
  private readonly lineStarts = new Map<string, number[]>();
  private readonly codeCache = new Map<string, string>();
  private readonly addedCache = new Map<string, Set<number> | 'all'>();

  private readonly maxFiles: number;
  private readonly maxBytes: number;

  constructor(root: string, options: Options = {}) {
    this.root = resolve(root);
    this.options = options;
    this.maxFiles = options.maxFiles ?? MAX_FILES;
    this.maxBytes = options.maxBytes ?? MAX_TOTAL_BYTES;
    // Known before the walk, so folders that are separate git repositories can be left out.
    this.gitRoot = options.useGit === false ? null : findGitRoot(this.root);
    this.readIgnoreFile();
    this.walk();
    this.readPackages();
    this.collectImports();

    let name = basename(this.root);
    const rootPkg = this.byPath.get('package.json');
    if (rootPkg) {
      try {
        const pkgName = JSON.parse(rootPkg.content).name;
        if (typeof pkgName === 'string' && pkgName) name = pkgName;
      } catch {
        // ignore broken package.json
      }
    }
    this.name = name;

    this.tracked = this.gitRoot ? gitLsFiles(this.root) : null;

    const fullStack = [
      'next',
      'nuxt',
      '@sveltejs/kit',
      'astro',
      '@remix-run/node',
      '@remix-run/react',
      '@react-router/node',
      '@react-router/serve',
      '@tanstack/react-start',
      '@tanstack/start',
      'vike',
    ];
    this.isSpa = (this.uses('vite') || this.uses('react-scripts')) && !fullStack.some((p) => this.uses(p));

    this.isMobileApp = this.packageDirs.some((p) => p.mobile);
    const indexHtml = this.paths.some((p) => /^(?:public\/)?index\.html?$/i.test(p));
    // HTML under docs/ (and coverage/, node_modules/, which are never read) doesn't make a project a website.
    // A React Native app uses react too, and its server folder is the app's backend, not a website.
    // A command-line tool (package.json "bin") often contains route-like text as data, such as
    // regexes or sample code, so that alone doesn't make it a website unless it also depends on a
    // server framework. Frontend packages and an index.html still count.
    const routeEvidence = !this.rootIsCli || this.usesAny(SERVER_FRAMEWORKS);
    this.isWebApp = this.isMobileApp
      ? this.usesAny(WEB_FRAMEWORKS) || indexHtml
      : this.usesAny(FRONTEND_PACKAGES) ||
        (routeEvidence &&
          this.files.some(
            (f) => isCodeFile(f) && !isTestPath(f.path) && !/(^|\/)docs\//.test(f.path) && isRouteLike(f),
          )) ||
        indexHtml;
  }

  // ---------- reading the project ----------

  /**
   * .launchdoctorignore: one entry per line.
   *   no-error-tracking   -> a plain id silences that finding or checklist item
   *   legacy/             -> anything with "/", "*" or "." is a path pattern to skip
   *   scripts             -> a bare word that names an existing file or folder is a path too
   */
  private readIgnoreFile(): void {
    let text: string;
    if (this.options.configFrom) {
      assertConfigRef(this.root, this.options.configFrom);
      const atRef = readAtRef(this.root, this.options.configFrom, '.launchdoctorignore');
      if (atRef === null) return;
      text = atRef;
    } else {
      // Only a regular file in the project: a symlink (to a file outside it, or /dev/zero) or a FIFO is skipped.
      const read = readRegularFile(
        join(this.root, '.launchdoctorignore'),
        CONFIG_FILE_MAX_BYTES,
        (bytes) => decodeText(bytes)?.text ?? null,
      );
      if (read === null) return;
      text = read;
    }
    const pathRules: string[] = [];
    let used = 0;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, '').trim();
      if (!line) continue;
      // Real ignore files are a few dozen lines. A huge one is cut off (and the report says so), so it can't
      // slow every scan down.
      if (used >= MAX_IGNORE_LINES) {
        this.ignoreLinesSkipped++;
        continue;
      }
      used++;
      // A bare word is a finding id, unless a file or folder with that name exists (then it's a path).
      if (/^[a-z0-9-]+$/.test(line) && !existsSync(join(this.root, line))) this.ignoredIds.add(line);
      else pathRules.push(line);
    }
    this.ignoredPathRules = compileIgnore(pathRules.join('\n'));
  }

  private isIgnoredPath(relPath: string): boolean {
    return this.ignoredPathRules.length > 0 && matchesIgnore(this.ignoredPathRules, relPath);
  }

  private walk(): void {
    const stack: string[] = [''];
    scan: while (stack.length) {
      const rel = stack.pop()!;
      const abs = rel ? join(this.root, rel) : this.root;
      let entries: Dirent[];
      try {
        entries = readdirSync(abs, { withFileTypes: true });
      } catch (err) {
        this.skipCounts.unreadable++;
        this.noteFailure(err, `${rel || '.'}/`);
        continue;
      }
      this.walked.push(rel);
      for (const entry of entries) {
        const relPath = rel ? `${rel}/${entry.name}` : entry.name;
        if (this.isIgnoredPath(relPath)) {
          this.skipCounts.ignoredByFile++;
          this.notRead.push({ reason: 'ignored', path: entry.isDirectory() ? `${relPath}/` : relPath });
          continue;
        }
        if (entry.isDirectory()) {
          if (BUILD_OUTPUT.has(entry.name) && inPublic(rel)) {
            this.readBuilt(relPath);
            continue;
          }
          if (SKIP_DIRS.has(entry.name) || (entry.name.startsWith('.') && entry.name !== '.github')) {
            this.foldersLeftOut.push(entry.name);
            if (KEYS_ONLY_DIRS.has(entry.name) && /(^|\/)src(\/|$)/.test(rel)) this.readFolderForKeys(relPath);
            else if (Object.hasOwn(AI_CONFIG_FILES, entry.name))
              for (const name of AI_CONFIG_FILES[entry.name]!) this.readToolConfig(relPath, name);
            continue;
          }
          // Another project cloned inside this one (like a tool you're trying out) isn't part of this app.
          if (this.gitRoot && isSeparateRepo(join(abs, entry.name))) {
            this.nestedRepos.push(relPath);
            continue;
          }
          stack.push(relPath);
          continue;
        }
        if (!entry.isFile()) {
          this.skipCounts.special++;
          continue;
        }
        if (this.paths.length >= this.maxFiles) {
          this.truncated = true;
          break scan; // still sort below
        }
        this.paths.push(relPath);
        const ext = extname(entry.name).toLowerCase();
        if (/\.min\.[cm]?js$/i.test(entry.name) && inPublic(rel)) this.readAsset(relPath);
        if (!shouldRead(entry.name)) {
          this.skipCounts.notText++;
          const language = unreadLanguage(ext);
          if (language) this.notRead.push({ reason: 'language', language, path: relPath });
          continue;
        }
        try {
          const full = join(abs, entry.name);
          const size = statSync(full).size;
          if (size > MAX_FILE_SIZE) {
            this.skipCounts.tooLarge++;
            this.notRead.push({ reason: 'too-large', path: relPath });
            continue;
          }
          // A cap on the total read keeps memory bounded (1 GB of source used about 2 GB). The largest of the 50
          // corpus apps reads 12.7 MB, so real projects are far below it.
          if (this.bytesRead + size > this.maxBytes) {
            this.byteLimitReached = true;
            this.skipCounts.pastByteLimit++;
            continue;
          }
          this.bytesRead += size;
          const decoded = decodeText(readFileSync(full));
          if (!decoded) {
            this.skipCounts.notText++;
            this.notRead.push({ reason: 'undecodable', path: relPath });
            continue;
          }
          const file: SourceFile = { path: relPath, content: decoded.text, ...(decoded.utf16 ? { utf16: true } : {}) };
          this.files.push(file);
          this.byPath.set(relPath, file);
          const language = partlyReadLanguage(ext);
          if (language) this.notRead.push({ reason: 'partly-read', language, path: relPath });
        } catch (err) {
          this.skipCounts.unreadable++;
          this.noteFailure(err, relPath);
        }
      }
    }
    this.paths.sort();
    this.files.sort((a, b) => a.path.localeCompare(b.path));
  }

  private readForKeys(relPath: string): boolean {
    if (this.isIgnoredPath(relPath)) {
      this.notRead.push({ reason: 'ignored', path: relPath });
      return false;
    }
    try {
      const full = join(this.root, relPath);
      const size = statSync(full).size;
      if (size > MAX_FILE_SIZE) {
        this.notRead.push({ reason: 'too-large', path: relPath });
        return false;
      }
      if (this.bytesRead + size > this.maxBytes) {
        this.byteLimitReached = true;
        return false;
      }
      this.bytesRead += size;
      const decoded = decodeText(readFileSync(full));
      if (!decoded) return false;
      const file: SourceFile = { path: relPath, content: decoded.text };
      this.keyOnlyFiles.push(file);
      this.keyOnlyByPath.set(relPath, file);
      return true;
    } catch (err) {
      this.noteFailure(err, relPath);
      return false;
    }
  }

  /** One known settings file in a hidden folder, when it is there as a regular file (no links on the way). */
  private readToolConfig(folder: string, name: string): void {
    let path = folder;
    const parts = name.split('/');
    for (const [i, part] of parts.entries()) {
      path = `${path}/${part}`;
      if (entryKind(join(this.root, path)) !== (i === parts.length - 1 ? 'file' : 'dir')) return;
    }
    this.readForKeys(path);
  }

  private readFolderForKeys(folder: string): void {
    const stack = [folder];
    let read = 0;
    while (stack.length && this.keyOnlyFiles.length < MAX_KEYS_ONLY_FILES) {
      const rel = stack.pop()!;
      let entries: Dirent[];
      try {
        entries = readdirSync(join(this.root, rel), { withFileTypes: true });
      } catch (err) {
        this.noteFailure(err, `${rel}/`);
        continue;
      }
      for (const entry of entries) {
        if (this.keyOnlyFiles.length >= MAX_KEYS_ONLY_FILES) break;
        const relPath = `${rel}/${entry.name}`;
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules' && !entry.name.startsWith('.') && !this.isIgnoredPath(relPath))
            stack.push(relPath);
        } else if (entry.isFile() && shouldRead(entry.name) && this.readForKeys(relPath)) read++;
      }
    }
    if (read) this.notRead.push({ reason: 'keys-only', path: `${folder}/` });
  }

  private readAsset(relPath: string): void {
    try {
      const full = join(this.root, relPath);
      const size = statSync(full).size;
      if (size > MAX_ASSET_SIZE) {
        this.notRead.push({ reason: 'too-large', path: relPath });
        return;
      }
      if (this.bytesRead + size > this.maxBytes) {
        this.byteLimitReached = true;
        return;
      }
      this.bytesRead += size;
      const decoded = decodeText(readFileSync(full));
      if (decoded) this.builtAssets.push({ path: relPath, content: decoded.text });
    } catch (err) {
      this.noteFailure(err, relPath);
    }
  }

  /** The JavaScript in a build folder under public/. */
  private readBuilt(folder: string): void {
    const stack = [folder];
    while (stack.length && this.builtAssets.length < 500) {
      const rel = stack.pop()!;
      let entries: Dirent[];
      try {
        entries = readdirSync(join(this.root, rel), { withFileTypes: true });
      } catch (err) {
        this.noteFailure(err, `${rel}/`);
        continue;
      }
      for (const entry of entries) {
        const relPath = `${rel}/${entry.name}`;
        if (this.isIgnoredPath(relPath)) this.notRead.push({ reason: 'ignored', path: relPath });
        else if (entry.isDirectory() && entry.name !== 'node_modules') stack.push(relPath);
        else if (entry.isFile() && /\.[cm]?js$/i.test(entry.name)) this.readAsset(relPath);
      }
    }
  }

  private noteFailure(err: unknown, path: string): void {
    const gone = (err as NodeJS.ErrnoException).code === 'ENOENT';
    this.notRead.push({ reason: gone ? 'vanished' : 'unreadable', path });
  }

  /** Call when the checks are done: a folder that was listed and is gone now means the result is partial. */
  noteVanished(): void {
    const noted = new Set(this.notRead.map((n) => n.path));
    for (const rel of this.walked) {
      const path = `${rel || '.'}/`;
      if (!noted.has(path) && entryKind(rel ? join(this.root, rel) : this.root) === 'missing')
        this.notRead.push({ reason: 'vanished', path });
    }
  }

  /**
   * Was this path (relative to the project, with "/") read by the scan? If not, why. "missing" means it is not there.
   * It lets a finding that is gone because it was fixed be told from one that is gone because its file was never read.
   */
  readStatus(relPath: string): { status: 'read' | 'missing' | 'not-read'; reason?: string } {
    if (this.byPath.has(relPath) || this.keyOnlyByPath.has(relPath)) return { status: 'read' };
    const parts = relPath.split('/');
    if (!relPath || relPath.startsWith('/') || /^[A-Za-z]:/.test(relPath) || parts.includes('..')) {
      return { status: 'not-read', reason: 'the path is not inside the project' };
    }
    let stat: Stats;
    try {
      stat = lstatSync(join(this.root, relPath));
    } catch {
      return { status: 'missing' };
    }
    for (let i = 1; i <= parts.length; i++) {
      if (this.isIgnoredPath(parts.slice(0, i).join('/')))
        return { status: 'not-read', reason: 'it is left out by .launchdoctorignore' };
    }
    for (const dir of parts.slice(0, -1)) {
      if (SKIP_DIRS.has(dir) || (dir.startsWith('.') && dir !== '.github'))
        return { status: 'not-read', reason: `it is in a folder that is left out (${dir})` };
    }
    if (this.nestedRepos.some((r) => relPath.startsWith(`${r}/`)))
      return { status: 'not-read', reason: 'it is in a separate git repository inside the project' };
    if (!stat.isFile()) return { status: 'not-read', reason: 'it is a link or a special file' };
    if (!shouldRead(parts[parts.length - 1]!))
      return { status: 'not-read', reason: 'its type is not read (images, minified files, source maps, lock files)' };
    if (stat.size > MAX_FILE_SIZE) return { status: 'not-read', reason: 'it is over 1 MB' };
    if (this.truncated) return { status: 'not-read', reason: 'the scan stopped at the file limit' };
    if (this.byteLimitReached) return { status: 'not-read', reason: 'the scan stopped at the size limit' };
    return { status: 'not-read', reason: 'it was not read' };
  }

  /** What the file walk read and left out, as counts (see Report.coverage). */
  coverage(): ScanCoverage {
    const byExt = new Map<string, number>();
    for (const f of this.files) {
      const ext = extname(f.path).toLowerCase() || '(none)';
      byExt.set(ext, (byExt.get(ext) ?? 0) + 1);
    }
    return {
      pathsSeen: this.paths.length,
      filesRead: this.files.length,
      bytesRead: this.bytesRead,
      skipped: { ...this.skipCounts },
      foldersLeftOut: {
        count: this.foldersLeftOut.length,
        names: [...new Set(this.foldersLeftOut)].sort().slice(0, 12),
      },
      languages: [...byExt]
        .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
        .slice(0, 8)
        .map(([ext, files]) => ({ ext, files })),
    };
  }

  private readPackages(): void {
    for (const file of this.files) {
      const name = basename(file.path);
      if (name === 'package.json') {
        try {
          const pkg = JSON.parse(file.content);
          let mobile = false;
          for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
            for (const dep of Object.keys(pkg[field] ?? {})) {
              this.deps.add(dep);
              if (MOBILE_PACKAGES.includes(dep)) mobile = true;
            }
          }
          const dir = dirname(file.path);
          this.packageDirs.push({ dir: dir === '.' ? '' : dir, mobile });
          if (dir === '.' && pkg.bin) this.rootIsCli = true;
          for (const script of Object.values(pkg.scripts ?? {})) {
            if (typeof script === 'string') this.scripts.push(script);
          }
        } catch {
          // Said, not skipped: with no package list, the checks that depend on it did not run.
          this.notRead.push({ reason: 'damaged', path: file.path });
        }
      } else if (/^requirements.*\.txt$/i.test(name)) {
        for (const line of file.content.split(/\r?\n/)) {
          const m = /^\s*([A-Za-z0-9_.-]+)/.exec(line);
          const dep = m && !line.trim().startsWith('#') && !line.trim().startsWith('-') ? pythonDep(m[1]!) : null;
          if (dep) this.deps.add(dep);
        }
      } else if (name === 'pyproject.toml') {
        for (const m of file.content.matchAll(/["']([A-Za-z0-9_.-]+)\s*(?:\[[^\]]*\])?\s*(?:[<>=~!;].*?)?["']/g)) {
          const dep = pythonDep(m[1]!);
          if (dep) this.deps.add(dep);
        }
      } else if (name === 'deno.json' || name === 'import_map.json') {
        try {
          const json = JSON.parse(file.content);
          for (const value of Object.values(json.imports ?? {})) {
            const pkg = typeof value === 'string' ? packageNameOf(value) : null;
            if (pkg) this.deps.add(pkg);
          }
        } catch {
          // ignore
        }
      }
    }
  }

  private collectImports(): void {
    for (const file of this.files) {
      if (!isCodeFile(file)) continue;
      if (file.path.endsWith('.py')) {
        for (const m of file.content.matchAll(PY_IMPORT_RE)) {
          const dep = pythonDep(m[1]!);
          if (dep) this.imports.add(dep);
        }
        continue;
      }
      IMPORT_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = IMPORT_RE.exec(file.content))) {
        if (insideString(file.content, m.index)) continue;
        const pkg = packageNameOf(m[1]!);
        if (pkg) this.imports.add(pkg);
      }
    }
  }

  // ---------- questions checks can ask ----------

  /** Is this package a dependency or imported anywhere? A name ending in "/" matches a scope prefix. */
  uses(name: string): boolean {
    if (name.endsWith('/')) {
      for (const d of this.deps) if (d.startsWith(name)) return true;
      for (const d of this.imports) if (d.startsWith(name)) return true;
      return false;
    }
    return this.deps.has(name) || this.imports.has(name);
  }

  usesAny(names: string[]): boolean {
    return names.some((n) => this.uses(n));
  }

  /** Is this package actually imported in code (not just listed in package.json)? "/" suffix matches a scope. */
  imported(name: string): boolean {
    if (name.endsWith('/')) {
      for (const d of this.imports) if (d.startsWith(name)) return true;
      return false;
    }
    return this.imports.has(name);
  }

  file(path: string): SourceFile | undefined {
    return this.byPath.get(path);
  }

  /** Like file(), and also the files that are only searched for keys: for the line a finding points at. */
  anyFile(path: string): SourceFile | undefined {
    return this.byPath.get(path) ?? this.keyOnlyByPath.get(path);
  }

  /**
   * With `configFrom`: was this line added or changed since that git ref? Used so an inline
   * "launch-doctor-ignore" comment a pull request adds can't silence the pull request's own finding.
   * Without `configFrom` this is always false. If git can't tell (it fails, or the file is new),
   * the answer is true, so the comment is not trusted.
   */
  addedSinceConfigRef(relPath: string, line: number): boolean {
    const ref = this.options.configFrom;
    if (!ref) return false;
    let added = this.addedCache.get(relPath);
    if (!added) {
      added = addedLinesSince(this.root, ref, relPath);
      this.addedCache.set(relPath, added);
    }
    return added === 'all' || added.has(line);
  }

  hasPath(re: RegExp): boolean {
    return this.paths.some((p) => re.test(p));
  }

  /** Find every regex match across files (optionally filtered). */
  find(re: RegExp, filter?: FileFilter, limit = 500): Match[] {
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
    const g = new RegExp(re.source, flags);
    const out: Match[] = [];
    for (const file of this.files) {
      if (filter && !filter(file)) continue;
      g.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = g.exec(file.content))) {
        out.push({ file, index: m.index, line: this.lineOf(file, m.index), match: m });
        if (out.length >= limit) return out;
        if (m[0].length === 0) g.lastIndex++;
      }
    }
    return out;
  }

  /** The file's text with comments replaced by spaces (same length, same line numbers). Cached. */
  codeOf(file: SourceFile): string {
    let code = this.codeCache.get(file.path);
    if (code === undefined) {
      code = stripComments(file.content, file.path);
      this.codeCache.set(file.path, code);
    }
    return code;
  }

  /**
   * Like find(), but ignores matches inside comments. Use it for checks that look for something
   * being present (a rate limiter, an auth check...), so commented-out code doesn't count.
   * Secret scanning keeps using find() on the raw text.
   */
  findCode(re: RegExp, filter?: FileFilter, limit = 500): Match[] {
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
    const g = new RegExp(re.source, flags);
    const out: Match[] = [];
    for (const file of this.files) {
      if (filter && !filter(file)) continue;
      const code = this.codeOf(file);
      g.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = g.exec(code))) {
        out.push({ file, index: m.index, line: this.lineOf(file, m.index), match: m });
        if (out.length >= limit) return out;
        if (m[0].length === 0) g.lastIndex++;
      }
    }
    return out;
  }

  /** 1-based line number of a character index, using cached line starts and a binary search. */
  lineOf(file: SourceFile, index: number): number {
    let starts = this.lineStarts.get(file.path);
    if (!starts) {
      starts = [0];
      const text = file.content;
      for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
      this.lineStarts.set(file.path, starts);
    }
    // Largest start <= index.
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }

  /** Best guess: does this file end up in the browser? */
  isClient(file: SourceFile): boolean {
    const cached = this.clientCache.get(file.path);
    if (cached !== undefined) return cached;
    const result = this.computeIsClient(file);
    this.clientCache.set(file.path, result);
    return result;
  }

  /** Is this file part of a React Native / Expo app (the closest package.json is a mobile one)? */
  isMobileFile(path: string): boolean {
    if (!this.isMobileApp) return false;
    let best: { dir: string; mobile: boolean } | undefined;
    for (const pkg of this.packageDirs) {
      const inside = pkg.dir === '' || path === pkg.dir || path.startsWith(`${pkg.dir}/`);
      if (inside && (!best || pkg.dir.length > best.dir.length)) best = pkg;
    }
    return best?.mobile ?? false;
  }

  private computeIsClient(file: SourceFile): boolean {
    const p = file.path;
    // Everything in a mobile app ships inside the app people install, including Expo's app config ("extra" values).
    if (this.isMobileFile(p)) {
      if (/(^|\/)app\.(?:json|config\.[cm]?[jt]s)$/.test(p)) return true;
      if (isCodeFile(p) && !/\.(py|rb|php|go|html?)$/i.test(p) && !MOBILE_NOT_SHIPPED.test(p) && !isTestPath(p)) {
        return !looksLikeServerCode(file.content);
      }
    }
    if (!isCodeFile(p) || /\.(py|rb|php|go)$/i.test(p)) return false;
    if (/\.html?$/i.test(p)) return !/(^|\/)(server|api|templates?|emails?)\//i.test(p);
    if (/^\s*["']use client["'];?\s*$/m.test(file.content.slice(0, 400))) return true;
    if (/(^|\/)public\//.test(p)) return true;
    if (this.uses('next') && /(^|\/)pages\//.test(p) && !/(^|\/)pages\/api\//.test(p)) return true;
    if (
      this.isSpa &&
      /(^|\/)src\//.test(p) &&
      !/(^|\/)(server|api|backend|functions|scripts)\//.test(p) &&
      !/(^|\/)(server|api|backend|worker)\.[jt]s$/i.test(p) &&
      !/\.(server|config)\.[a-z]+$/i.test(p) &&
      !looksLikeServerCode(file.content)
    ) {
      return true;
    }
    return false;
  }

  isTracked(path: string): boolean {
    return this.tracked?.has(path) ?? false;
  }

  /** Which of these paths would git ignore? */
  ignoredAmong(paths: string[]): Set<string> {
    if (!paths.length) return new Set();
    if (this.gitRoot) {
      const fromGit = gitCheckIgnore(this.root, paths);
      if (fromGit) return fromGit;
    }
    // Git does not read a UTF-16 .gitignore, so nothing listed in one is really ignored.
    const file = this.byPath.get('.gitignore');
    const gitignore = file && !file.utf16 ? file.content : '';
    return new Set(paths.filter((p) => matchesGitignore(gitignore, p)));
  }

  /** Short list of the main tools this project uses, for the report header. */
  stack(): string[] {
    const labels: [string, string][] = [
      ['next', 'Next.js'],
      ['nuxt', 'Nuxt'],
      ['@sveltejs/kit', 'SvelteKit'],
      ['astro', 'Astro'],
      ['@remix-run/react', 'Remix'],
      ['expo', 'Expo'],
      ['react-native', 'React Native'],
      ['vite', 'Vite'],
      ['react', 'React'],
      ['vue', 'Vue'],
      ['svelte', 'Svelte'],
      ['express', 'Express'],
      ['hono', 'Hono'],
      ['fastify', 'Fastify'],
      ['fastapi', 'FastAPI'],
      ['flask', 'Flask'],
      ['django', 'Django'],
      ['@supabase/supabase-js', 'Supabase'],
      ['firebase', 'Firebase'],
      ['@prisma/client', 'Prisma'],
      ['drizzle-orm', 'Drizzle'],
      ['mongoose', 'MongoDB'],
      ['convex', 'Convex'],
      ['stripe', 'Stripe'],
      ['razorpay', 'Razorpay'],
      ['@paddle/paddle-node-sdk', 'Paddle'],
      ['@lemonsqueezy/lemonsqueezy.js', 'Lemon Squeezy'],
      ['appwrite', 'Appwrite'],
      ['node-appwrite', 'Appwrite'],
      ['@clerk/nextjs', 'Clerk'],
      ['next-auth', 'NextAuth'],
      ['openai', 'OpenAI'],
      ['@anthropic-ai/sdk', 'Anthropic'],
      ['@google/genai', 'Gemini'],
      ['@google/generative-ai', 'Gemini'],
      ['ai', 'Vercel AI SDK'],
    ];
    const out: string[] = [];
    for (const [pkg, label] of labels) {
      if (this.uses(pkg) && !out.includes(label)) out.push(label);
      if (out.length >= 7) break;
    }
    if (!out.includes('Prisma') && this.uses('prisma') && out.length < 7) out.push('Prisma');
    return out;
  }
}

/** Is this position inside a template literal or double-quoted string on its line (like help text showing an import)? */
function insideString(text: string, index: number): boolean {
  const before = text.slice(text.lastIndexOf('\n', index - 1) + 1, index);
  return (before.match(/`/g)?.length ?? 0) % 2 === 1 || (before.match(/"/g)?.length ?? 0) % 2 === 1;
}

/** Code that only makes sense on a server, even if it sits in a frontend folder. */
function looksLikeServerCode(content: string): boolean {
  return (
    /(?:from\s*|require\s*\(\s*)["'](?:node:)?(express|fastify|hono|koa|http|https|fs|child_process|@hono\/node-server)["']/.test(
      content,
    ) || /\.listen\s*\(\s*(?:\d|port|process\.env)/i.test(content)
  );
}

// ---------- git helpers ----------

// Every git call goes through src/git.ts, which stops the scanned repository's config from running programs.
export { git, gitArgs } from './git.js';

/** A ref is a branch, tag or commit name. A leading "-" would be read by git as an option. */
const SAFE_REF = /^[\w][\w./@^~-]*$/;

/** Throws unless `ref` names a commit in the git repository that holds `root`. */
export function assertConfigRef(root: string, ref: string): void {
  if (!SAFE_REF.test(ref)) throw new Error(`"${ref}" is not a valid git ref`);
  const gitRoot = findGitRoot(resolve(root));
  if (!gitRoot) {
    const noGit = gitMissingReason(resolve(root));
    throw new Error(
      noGit ? `--config-from can't be used: ${noGit}` : '--config-from needs a folder inside a git repository',
    );
  }
  if (git(gitRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) === null) {
    throw new Error(
      `Git ref "${ref}" was not found. On GitHub Actions, fetch the base commit first (git fetch --depth=1 origin <sha>).`,
    );
  }
}

/**
 * The line numbers (in the working copy) of `file` that were added or changed since git ref `ref`,
 * or 'all' when the file is new or git can't say. `file` is relative to `root`.
 */
export function addedLinesSince(root: string, ref: string, file: string): Set<number> | 'all' {
  const cwd = resolve(root);
  // A file that isn't at the ref is new: every line is added.
  if (git(cwd, ['cat-file', '-e', `${ref}:./${file}`]) === null) return 'all';
  const diff = git(cwd, ['diff', ...SAFE_DIFF, '--no-color', '--unified=0', '--no-renames', ref, '--', file]);
  if (diff === null) return 'all';
  const out = new Set<number>();
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    for (let i = 0; i < count; i++) out.add(start + i);
  }
  return out;
}

/** The text of `file` (a name inside `root`) as it was at git ref `ref`, or null if it didn't exist there. */
export function readAtRef(root: string, ref: string, file: string): string | null {
  // "<ref>:./<file>" is resolved against the folder git runs in, so a project in a subfolder
  // reads its own file, and short Windows paths (C:\Users\NAME~1) don't confuse it.
  // cat-file prints the stored bytes and, unlike git show, applies no filter or textconv.
  return git(resolve(root), ['cat-file', 'blob', `${ref}:./${file}`]);
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/**
 * Does this folder hold a different git repository? A .git folder means a separate clone.
 * A .git file means a submodule (part of this project, so it's scanned) or a worktree
 * (a second checkout of the same code, so it's not).
 */
function isSeparateRepo(dir: string): boolean {
  const dotGit = join(dir, '.git');
  const kind = entryKind(dotGit);
  if (kind === 'missing') return false;
  if (kind === 'dir') return true;
  // Anything but a regular file (a FIFO, a device, a symlink) is never opened: the folder is skipped as if it
  // were another repository. A real .git file is one short line ("gitdir: ...").
  if (kind === 'other') return true;
  const text = readRegularFile(dotGit, 64 * 1024);
  return text === null || /[\\/]worktrees[\\/]/.test(text);
}

export function findGitRoot(root: string): string | null {
  const out = git(root, ['rev-parse', '--show-toplevel']);
  if (!out) return null;
  const top = out.trim();
  // A git repo at the home folder is almost always an accident; don't treat it as the project's repo.
  if (samePath(top, homedir())) return null;
  return top;
}

function gitLsFiles(root: string): Set<string> | null {
  const out = git(root, ['ls-files', '-z']);
  if (out === null) return null;
  return new Set(out.split('\0').filter(Boolean));
}

function gitCheckIgnore(root: string, paths: string[]): Set<string> | null {
  // -z keeps unusual file names (spaces, accents) unquoted in the output.
  const { stdout, status } = gitStatus(root, ['check-ignore', '-z', '--', ...paths]);
  if (stdout !== null) return new Set(stdout.split('\0').filter(Boolean));
  // Exit code 1 means "none of these are ignored".
  return status === 1 ? new Set() : null;
}

/** Minimal .gitignore matching, used when git isn't available (see src/ignore.ts). */
export { matchesGitignore };
