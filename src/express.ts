/**
 * The parts of an Express-style app that live in more than one place: a handler passed by name, and a router that is
 * mounted from another file. What cannot be followed is returned as "unresolved", so it is never counted as checked.
 */
import { bodyAfterParams } from './access.js';
import type { ProjectContext, SourceFile } from './project.js';
import { matchBracket, resolveImport } from './routes.js';

/** Something that could not be followed. It has not been checked. */
export interface Unresolved {
  file: string;
  line: number;
  what: string;
}

export interface FunctionSource {
  file: SourceFile;
  start: number;
  end: number;
}

/** How a router file is reached: the path in front of its routes, and whether every mount signs the caller in. */
export interface Mount {
  prefix: string;
  authed: boolean;
  adminOnly: boolean;
}

const MAX_HOPS = 6;
const IDENT = /^[A-Za-z_$][\w$]*$/;
const MEMBER = /^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/;
const escapeRe = (s: string): string => s.replace(/\$/g, '\\$');
const isLocalSpec = (spec: string): boolean => /^(?:\.|@\/|~\/)/.test(spec);

// ---------- arguments of a call ----------

export interface Arg {
  text: string;
  /** Index of `text` in the file. */
  at: number;
}

/** The top-level arguments of the call whose "(" is at `open` and ")" at `close`. */
export function argsOf(code: string, open: number, close: number): Arg[] {
  const out: Arg[] = [];
  let depth = 0;
  let from = open + 1;
  const push = (to: number) => {
    const raw = code.slice(from, to);
    const text = raw.trim();
    if (text) out.push({ text, at: from + raw.length - raw.trimStart().length });
  };
  for (let i = open + 1; i < close; i++) {
    const ch = code[i]!;
    if (ch === '"' || ch === "'" || ch === '`') {
      for (i++; i < close && code[i] !== ch; i++) if (code[i] === '\\') i++;
    } else if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) {
      push(i);
      from = i + 1;
    }
  }
  push(close);
  return out;
}

// ---------- imports ----------

export interface Binding {
  spec: string;
  /** The exported name, "default", or "*" for the module as a whole. */
  imported: string;
}

const bindingCache = new Map<string, Map<string, Binding>>();

/** Local names that come from other modules. */
export function bindingsOf(code: string): Map<string, Binding> {
  const cached = bindingCache.get(code);
  if (cached) return cached;
  // Only the last few files are kept: routes of one file ask again and again.
  if (bindingCache.size >= 50) bindingCache.clear();
  const out = new Map<string, Binding>();
  const list = (inner: string, spec: string, separator: RegExp) => {
    for (const entry of inner.split(',')) {
      const [imported, local] = entry.trim().split(separator);
      if (imported && IDENT.test(local ?? imported)) out.set(local ?? imported, { spec, imported });
    }
  };
  for (const m of code.matchAll(
    /\bimport\s+(?!type\b)([\w$*{](?:[\w$*{}\s,]{0,2000}?[\w$*{}])?)\s*\bfrom\s*["']([^"']+)["']/g,
  )) {
    const clause = m[1]!.trim();
    const spec = m[2]!;
    const braces = /\{([^}]*)\}/.exec(clause);
    if (braces) list(braces[1]!, spec, /\s+as\s+/);
    for (const part of clause.replace(/\{[^}]*\}/, '').split(',')) {
      const star = /^\*\s+as\s+([\w$]+)$/.exec(part.trim());
      if (star) out.set(star[1]!, { spec, imported: '*' });
      else if (IDENT.test(part.trim())) out.set(part.trim(), { spec, imported: 'default' });
    }
  }
  for (const m of code.matchAll(
    /\b(?:const|let|var)\s+(?:([\w$]+)|\{([^}]{0,2000})\})\s*=\s*require\(\s*["']([^"']+)["']\s*\)(?:\.([\w$]+))?/g,
  )) {
    if (m[1]) out.set(m[1], { spec: m[3]!, imported: m[4] ?? '*' });
    else list(m[2]!, m[3]!, /\s*:\s*/);
  }
  bindingCache.set(code, out);
  return out;
}

/** resolveImport, plus the TypeScript habit of importing "./x.js" for x.ts. */
export function resolveModule(ctx: ProjectContext, from: SourceFile, spec: string): SourceFile | null {
  return (
    resolveImport(ctx, from, spec) ??
    (/\.[cm]?js$/.test(spec) ? resolveImport(ctx, from, spec.replace(/\.[cm]?js$/, '')) : null)
  );
}

// ---------- finding a function ----------

/** The function that starts at `from`: `function x() {}`, `(a) => ...`, `a => ...` or `wrap(async (a) => ...)`. */
function functionAt(code: string, from: number): { start: number; end: number } | null {
  const head = /^\s*(?:async\b\s*)?(?:function\b\s*\*?\s*[\w$]*\s*)?/.exec(code.slice(from, from + 300))![0];
  const at = from + head.length;
  if (code[at] === '(') {
    const body = bodyAfterParams(code, at);
    return body ? { start: from, end: body.end } : null;
  }
  const single = /^[\w$]+\s*=>\s*/.exec(code.slice(at, at + 200));
  if (single) {
    const open = at + single[0].length;
    const end = code[open] === '{' ? matchBracket(code, open) + 1 : code.indexOf('\n', open);
    return end > 0 ? { start: from, end } : null;
  }
  // A wrapper around an inline function: catchAsync(async (req, res) => ...)
  const wrapper = /^[\w$.]+\s*\(/.exec(code.slice(at, at + 200));
  if (wrapper) {
    const open = at + wrapper[0].length - 1;
    const close = matchBracket(code, open);
    if (close !== -1 && /=>|\bfunction\b/.test(code.slice(open, close))) return { start: from, end: close + 1 };
  }
  return null;
}

/** A function declared in this file under `name`. */
function localFunction(ctx: ProjectContext, file: SourceFile, name: string): FunctionSource | null {
  const code = ctx.codeOf(file);
  const n = escapeRe(name);
  const declared = new RegExp(`(?<![\\w$.])(?:async\\s+)?function\\s*\\*?\\s*${n}\\s*(?=\\()`).exec(code);
  if (declared) {
    const body = bodyAfterParams(code, declared.index + declared[0].length);
    if (body) return { file, start: declared.index, end: body.end };
  }
  const assigned = new RegExp(
    `(?:(?<![\\w$.])(?:const|let|var)\\s+${n}\\b(?:\\s*:[^=\\n]{1,200})?|(?<![\\w$])(?:module\\.)?exports\\.${n})\\s*=(?![=>])`,
  ).exec(code);
  if (!assigned) return null;
  const found = functionAt(code, assigned.index + assigned[0].length);
  return found ? { file, start: assigned.index, end: found.end } : null;
}

/** A method or property `name` inside code[from, to): `name(req, res) {}` or `name: async (req, res) => {}`. */
function memberFunction(
  ctx: ProjectContext,
  file: SourceFile,
  name: string,
  from: number,
  to: number,
  hops: number,
): FunctionSource | null {
  const code = ctx.codeOf(file);
  const slice = code.slice(from, to);
  const n = escapeRe(name);
  const property = new RegExp(`(?<![\\w$.])${n}\\s*[:=](?![=>])\\s*`).exec(slice);
  if (property) {
    const at = from + property.index + property[0].length;
    const found = functionAt(code, at);
    if (found) return { file, start: from + property.index, end: found.end };
    const ref = /^([\w$]+)\s*(?=[,}\n;])/.exec(code.slice(at, at + 200))?.[1];
    return ref ? resolveName(ctx, file, ref, hops + 1) : null;
  }
  const method = new RegExp(`(?<![\\w$.])(?:async\\s+)?${n}\\s*(?=\\([^)]*\\)\\s*(?::[^={;]{1,200})?\\{)`).exec(slice);
  if (method) {
    const body = bodyAfterParams(code, from + method.index + method[0].length);
    if (body) return { file, start: from + method.index, end: body.end };
  }
  // Shorthand: { create, remove }
  return new RegExp(`[{,]\\s*${n}\\s*[,}]`).test(slice) ? resolveName(ctx, file, name, hops + 1) : null;
}

/** The function `name` refers to in `file`, following imports. */
export function resolveName(ctx: ProjectContext, file: SourceFile, name: string, hops = 0): FunctionSource | null {
  if (hops > MAX_HOPS) return null;
  const local = localFunction(ctx, file, name);
  if (local) return local;
  const binding = bindingsOf(ctx.codeOf(file)).get(name);
  if (!binding) return null;
  const target = resolveModule(ctx, file, binding.spec);
  if (!target) return null;
  return exported(ctx, target, binding.imported === '*' ? 'default' : binding.imported, hops + 1);
}

/** The function a module exports as `name`, through barrel files and renamed default exports. */
function exported(ctx: ProjectContext, file: SourceFile, name: string, hops: number): FunctionSource | null {
  if (hops > MAX_HOPS) return null;
  const code = ctx.codeOf(file);
  const from = (spec: string, what: string): FunctionSource | null => {
    const target = resolveModule(ctx, file, spec);
    return target ? exported(ctx, target, what, hops + 1) : null;
  };
  // export { a as name } [from "./x"]
  for (const m of code.matchAll(/\bexport\s*\{([^}]{0,2000})\}(?:\s*from\s*["']([^"']+)["'])?/g)) {
    for (const entry of m[1]!.split(',')) {
      const [local, as] = entry.trim().split(/\s+as\s+/);
      if (!local || (as ?? local) !== name) continue;
      return m[2] ? from(m[2], local) : resolveName(ctx, file, local, hops + 1);
    }
  }
  if (name === 'default') {
    const byDefault = /\bexport\s+default\s+|(?<![\w$.])module\.exports\s*=(?![=>])\s*/.exec(code);
    if (byDefault) {
      const at = byDefault.index + byDefault[0].length;
      const ident = /^([\w$]+)\s*(?:;|\r?\n|$)/.exec(code.slice(at, at + 200))?.[1];
      if (ident) return resolveName(ctx, file, ident, hops + 1);
      const found = functionAt(code, at);
      return found ? { file, start: byDefault.index, end: found.end } : null;
    }
    return null;
  }
  const local = localFunction(ctx, file, name);
  if (local) return local;
  // module.exports = { name, other: fn }
  const object = /(?<![\w$.])module\.exports\s*=\s*(?=\{)/.exec(code);
  if (object) {
    const open = object.index + object[0].length;
    const found = memberFunction(ctx, file, name, open, matchBracket(code, open) + 1, hops);
    if (found) return found;
  }
  for (const m of code.matchAll(/\bexport\s*\*\s*from\s*["']([^"']+)["']/g)) {
    const found = from(m[1]!, name);
    if (found) return found;
  }
  return null;
}

/** `object.name`, where the object is an imported module, or an object literal here or in the module it comes from. */
function resolveMember(
  ctx: ProjectContext,
  file: SourceFile,
  object: string,
  name: string,
  hops = 0,
): FunctionSource | null {
  if (hops > MAX_HOPS) return null;
  const code = ctx.codeOf(file);
  const literal = new RegExp(
    `(?<![\\w$.])(?:const|let|var)\\s+${escapeRe(object)}\\b(?:\\s*:[^=\\n]{1,200})?\\s*=\\s*(?=\\{)`,
  ).exec(code);
  if (literal) {
    const open = literal.index + literal[0].length;
    return memberFunction(ctx, file, name, open, matchBracket(code, open) + 1, hops);
  }
  const binding = bindingsOf(code).get(object);
  if (!binding) return null;
  const target = resolveModule(ctx, file, binding.spec);
  if (!target) return null;
  if (binding.imported === '*') {
    const named = exported(ctx, target, name, hops + 1);
    if (named) return named;
  }
  const targetCode = ctx.codeOf(target);
  const wanted = binding.imported === '*' ? 'default' : binding.imported;
  if (wanted !== 'default') return resolveMember(ctx, target, wanted, name, hops + 1);
  const byDefault = /\bexport\s+default\s+|(?<![\w$.])module\.exports\s*=\s*/.exec(targetCode);
  if (!byDefault) return null;
  const at = byDefault.index + byDefault[0].length;
  if (targetCode[at] === '{') return memberFunction(ctx, target, name, at, matchBracket(targetCode, at) + 1, hops);
  const ident = /^([\w$]+)\s*(?:;|\r?\n|$)/.exec(targetCode.slice(at, at + 200))?.[1];
  return ident ? resolveMember(ctx, target, ident, name, hops + 1) : null;
}

/**
 * The handler a route was given by name. `skip` means it is not the app's own code (express.static(...),
 * passport.authenticate(...), a package's middleware); null means it is, and it could not be followed.
 */
export function resolveHandler(
  ctx: ProjectContext,
  file: SourceFile,
  arg: string,
): { found: FunctionSource; wrapper: string } | 'skip' | null {
  let text = arg.replace(/\s+as\s+[\w$.<>]+$/, '');
  let wrapper = '';
  // catchAsync(userController.create): the function inside is the handler.
  const wrapped = /^([\w$.]+)\(\s*([\w$]+(?:\.[\w$]+)?)\s*\)$/.exec(text);
  if (wrapped) [, wrapper = '', text = ''] = wrapped;
  // require('./auth').register, written where the handler goes.
  const required = /^require\(\s*["']([^"']+)["']\s*\)\.([\w$]+)$/.exec(text);
  if (required) {
    if (!isLocalSpec(required[1]!)) return 'skip';
    const target = resolveModule(ctx, file, required[1]!);
    const inRequired = target ? exported(ctx, target, required[2]!, 1) : null;
    return inRequired ? { found: inRequired, wrapper } : null;
  }
  // An inline function, or something that is not a name at all (an object, a string, a list).
  if (/=>|^(?:async\s+)?function\b|^[{["'`\d]/.test(text)) return 'skip';
  const root = /^[\w$]+/.exec(text)?.[0] ?? '';
  const binding = bindingsOf(ctx.codeOf(file)).get(root);
  if (binding && !isLocalSpec(binding.spec) && !resolveModule(ctx, file, binding.spec)) return 'skip';
  if (/^(?:express|passport|undefined|null|true|false)$/.test(root)) return 'skip';
  const member = MEMBER.exec(text);
  const found = IDENT.test(text)
    ? resolveName(ctx, file, text)
    : member
      ? resolveMember(ctx, file, member[1]!, member[2]!)
      : null;
  return found ? { found, wrapper } : null;
}

// ---------- mounted routers ----------

interface Edge {
  parent: string;
  prefix: string;
  authed: boolean;
  adminOnly: boolean;
}

const ROUTER_NAME = /(?:Routes?|Router|routes?|router|Controller|controller)$/;
/** A middleware that only lets admins past, by its name or, written inline, by refusing everyone else. */
export function isAdminArgument(text: string): boolean {
  if (/=>|^(?:async\s+)?function\b/.test(text)) return /admin/i.test(text) && /\b403\b|forbidden/i.test(text);
  const name = /^[\w$.]+/.exec(text)?.[0] ?? '';
  if (ROUTER_NAME.test(name)) return false;
  return /admin/i.test(name) || /^[\w$.]+\(\s*\[?\s*["']admin["']/i.test(text);
}

const HAS_ROUTES =
  /(?:\b(?:app|router|routes|\w+Router)|\bRouter\s*\(\s*\))\s*\.\s*(?:get|post|put|patch|delete|all|use|route)\s*\(/;

const USE = /(?:\b(?:app|router|routes|server|api|\w+Router|\w+App)|\bRouter\s*\(\s*\))\s*\.use\s*\(/g;
const CHAINED = /^\s*\.use\s*\(/;

/** Every `x.use(` on an app or router, with the calls chained after it: `Router().use(a).use(b)`. */
function useCalls(code: string): { index: number; open: number; close: number }[] {
  const out: { index: number; open: number; close: number }[] = [];
  const seen = new Set<number>();
  for (const m of code.matchAll(USE)) {
    for (let open = m.index + m[0].length - 1; !seen.has(open); ) {
      const close = matchBracket(code, open);
      if (close === -1) break;
      seen.add(open);
      out.push({ index: m.index, open, close });
      const next = CHAINED.exec(code.slice(close + 1, close + 200));
      if (!next) break;
      open = close + next[0].length;
    }
  }
  return out;
}

const joinPath = (a: string, b: string): string => `${a.replace(/\/+$/, '')}/${b.replace(/^\/+/, '')}`;

export interface MountMap {
  /** Router file path -> how it is reached. Only files that something mounts. */
  mounts: Map<string, Mount>;
  unresolved: Unresolved[];
  /** A sign-in middleware was mounted on a router that could not be followed: any unmounted router may be it. */
  lostAuth: boolean;
}

/**
 * Follow every `x.use([path,] ...middleware, router)` whose router is in another file.
 * `isAuth` judges a middleware argument; `localAuth` says whether an earlier app.use in the same file covers a path.
 */
export function mountedRouters(
  ctx: ProjectContext,
  isServer: (f: SourceFile) => boolean,
  isAuth: (middleware: string) => boolean,
  localAuth: (code: string, path: string, at: number) => boolean,
): MountMap {
  const edges = new Map<string, Edge[]>();
  const unresolved: Unresolved[] = [];
  let lostAuth = false;
  for (const file of ctx.files) {
    if (!/\.[cm]?[jt]sx?$/.test(file.path) || !isServer(file)) continue;
    const code = ctx.codeOf(file);
    // app.use(router) in a browser app (Vue Router and the like) is not a server.
    if (/["'](?:vue|vue-router|react|react-dom|pinia|@angular\/core)["']/.test(code)) continue;
    const bindings = bindingsOf(code);
    for (const m of useCalls(code)) {
      const args = argsOf(code, m.open, m.close);
      const path = /^["'`]([^"'`$]*)["'`]$/.exec(args[0]?.text ?? '')?.[1];
      const rest = path === undefined ? args : args.slice(1);
      let authed = localAuth(code, path ?? '', m.index);
      let adminOnly = false;
      for (const arg of rest) {
        const inline = /^require\(\s*["']([^"']+)["']\s*\)(?:\.[\w$]+)?$/.exec(arg.text)?.[1];
        const root = /^[\w$]+/.exec(arg.text)?.[0] ?? '';
        const spec = inline ?? bindings.get(root)?.spec;
        const target = spec ? resolveModule(ctx, file, spec) : null;
        if (target && target.path !== file.path && HAS_ROUTES.test(ctx.codeOf(target))) {
          const list = edges.get(target.path) ?? [];
          list.push({ parent: file.path, prefix: path ?? '', authed, adminOnly });
          edges.set(target.path, list);
          continue;
        }
        // A router we cannot open: a factory, a list built at run time, or an import that leads nowhere.
        const name = arg.text.replace(/\(.*$/s, '').split('.').pop()!;
        const fromPackage = spec !== undefined && !isLocalSpec(spec) && !target && !/^(?:src|app|@app)\//.test(spec);
        const definedHere = new RegExp(
          `(?:const|let|var)\\s+${escapeRe(root)}\\s*=\\s*(?:new\\s+)?(?:\\w+\\.)?Router\\b`,
        );
        if (!fromPackage && ROUTER_NAME.test(name) && !isAuth(arg.text) && !definedHere.test(code)) {
          unresolved.push({ file: file.path, line: ctx.lineOf(file, m.index), what: `router ${name}` });
          if (authed) lostAuth = true;
          continue;
        }
        if (isAuth(arg.text)) authed = true;
        if (isAdminArgument(arg.text)) adminOnly = true;
      }
    }
  }

  const mounts = new Map<string, Mount>();
  const resolve = (path: string, seen: Set<string>): Mount => {
    const incoming = (edges.get(path) ?? []).filter((e) => !seen.has(e.parent));
    if (!incoming.length) return { prefix: '', authed: false, adminOnly: false };
    const all = incoming.map((e) => {
      const up = resolve(e.parent, new Set([...seen, path]));
      return {
        prefix: joinPath(up.prefix, e.prefix),
        authed: up.authed || e.authed,
        adminOnly: up.adminOnly || e.adminOnly,
      };
    });
    // Mounted twice, once without sign-in: it can be called without signing in.
    return {
      prefix: all[0]!.prefix,
      authed: all.every((x) => x.authed),
      adminOnly: all.every((x) => x.adminOnly),
    };
  };
  for (const path of edges.keys()) mounts.set(path, resolve(path, new Set()));
  return { mounts, unresolved, lostAuth };
}
