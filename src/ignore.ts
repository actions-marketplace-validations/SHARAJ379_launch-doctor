import { basename } from 'node:path';

/**
 * Gitignore-style matching for .launchdoctorignore (and for .gitignore when git isn't available).
 *
 * Rules are compiled once. A glob is matched by stepping through the path one character at a time while keeping
 * the set of places in the pattern that could be reached (no backtracking), so the time is at most the path's
 * length times the pattern's length, whatever the glob looks like. A glob turned into a regular expression could
 * take exponential time (`a*a*a*...b`, `**` repeated 40 times), which let a crafted ignore file hang a scan.
 */

type Token = { kind: 'char'; c: string } | { kind: 'one' } | { kind: 'star' } | { kind: 'globstar' };

interface Glob {
  tokens: Token[];
  /** The longest run of plain characters in the glob: a path without it can't match, which is cheap to check. */
  mustContain: string;
}

export interface IgnoreRule {
  glob: Glob;
  negate: boolean;
  anchored: boolean;
  anyDepth: boolean;
}

/** `*` matches inside one folder name, `**` across folders, `?` one character. Runs of stars collapse. */
function compileGlob(text: string): Glob {
  const tokens: Token[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '*') {
      let n = 1;
      while (text[i + 1] === '*') {
        n++;
        i++;
      }
      const tok: Token = { kind: n >= 2 ? 'globstar' : 'star' };
      const prev = tokens.at(-1);
      // "**" next to "*" or "**" (also "**/**", which only adds an optional folder) is just "**".
      if (prev?.kind === 'globstar' || prev?.kind === 'star') {
        if (tok.kind === 'globstar') prev.kind = 'globstar';
        continue;
      }
      if (tok.kind === 'globstar' && prev?.kind === 'char' && prev.c === '/' && tokens.at(-2)?.kind === 'globstar') {
        tokens.pop();
        continue;
      }
      tokens.push(tok);
    } else if (ch === '?') {
      tokens.push({ kind: 'one' });
    } else {
      tokens.push({ kind: 'char', c: ch });
    }
  }
  let mustContain = '';
  let run = '';
  for (const t of [...tokens, { kind: 'one' } as Token]) {
    if (t.kind === 'char') run += t.c;
    else {
      if (run.length > mustContain.length) mustContain = run;
      run = '';
    }
  }
  return { tokens, mustContain };
}

/** Does `s` match the whole glob? */
function globMatch(glob: Glob, s: string): boolean {
  if (glob.mustContain && !s.includes(glob.mustContain)) return false;
  const toks = glob.tokens;
  const m = toks.length;
  let cur = new Uint8Array(m + 1);
  let next = new Uint8Array(m + 1);
  const close = (set: Uint8Array) => {
    // A star can match nothing, so being before it also means being after it.
    for (let i = 0; i < m; i++) {
      const k = toks[i]!.kind;
      if (set[i] && (k === 'star' || k === 'globstar')) set[i + 1] = 1;
    }
  };
  cur[0] = 1;
  close(cur);
  for (let p = 0; p < s.length; p++) {
    const ch = s[p]!;
    next.fill(0);
    let any = false;
    for (let i = 0; i < m; i++) {
      if (!cur[i]) continue;
      const t = toks[i]!;
      if (t.kind === 'char') {
        if (t.c === ch) next[i + 1] = 1;
      } else if (t.kind === 'one') {
        if (ch !== '/') next[i + 1] = 1;
      } else if (t.kind === 'star') {
        if (ch !== '/') next[i] = 1;
      } else {
        next[i] = 1;
      }
    }
    close(next);
    for (let i = 0; i <= m; i++) {
      if (next[i]) {
        any = true;
        break;
      }
    }
    if (!any) return false;
    [cur, next] = [next, cur];
  }
  return cur[m] === 1;
}

/** Parse gitignore-style text into rules. */
export function compileIgnore(text: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    if (negate) line = line.slice(1);
    line = line.replace(/\/+$/, '');
    // "**/x" means "x in any folder".
    let anyDepth = false;
    while (line.startsWith('**/')) {
      line = line.slice(3);
      anyDepth = true;
    }
    const anchored = line.startsWith('/') || line.includes('/');
    line = line.replace(/^\//, '');
    if (!line) continue;
    rules.push({ glob: compileGlob(line), negate, anchored, anyDepth });
  }
  return rules;
}

/** Is `path` (relative, with "/") ignored by these rules? The last matching rule wins, as in git. */
export function matchesIgnore(rules: IgnoreRule[], path: string): boolean {
  let ignored = false;
  let segments: string[] | null = null;
  for (const rule of rules) {
    // A later rule can only change the answer if it is the opposite kind.
    if (rule.negate !== ignored) continue;
    let hit: boolean;
    if (!rule.anchored) {
      segments ??= path.split('/');
      hit = globMatch(rule.glob, basename(path)) || segments.some((seg) => globMatch(rule.glob, seg));
    } else if (rule.anyDepth) {
      segments ??= path.split('/');
      const segs = segments;
      hit = segs.some((_, i) => globMatch(rule.glob, segs.slice(i).join('/')));
    } else {
      hit = globMatch(rule.glob, path);
    }
    if (hit) ignored = !rule.negate;
  }
  return ignored;
}

const compiled = new Map<string, IgnoreRule[]>();

/** Minimal .gitignore matching for one path, used when git isn't available. Compiles each distinct text once. */
export function matchesGitignore(gitignore: string, path: string): boolean {
  let rules = compiled.get(gitignore);
  if (!rules) {
    rules = compileIgnore(gitignore);
    if (compiled.size > 32) compiled.clear();
    compiled.set(gitignore, rules);
  }
  return matchesIgnore(rules, path);
}
