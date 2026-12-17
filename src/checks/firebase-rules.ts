/**
 * Firestore and Storage rules whose catch-all only asks that the caller is signed in:
 *
 *   match /{document=**} { allow read, write: if request.auth != null; }
 *
 * The catch-all covers every document (or file), so with open sign-up it covers every stranger too.
 */

export interface SignedInWildcard {
  index: number;
  /** The match path, as written. */
  path: string;
  writes: boolean;
  storage: boolean;
}

/** The text with comments blanked (same length). Strings are kept, so a "//" inside one is not a comment. */
function withoutComments(text: string): string {
  return text.replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) =>
    str ? m : m.replace(/[^\n]/g, ' '),
  );
}

const WILDCARD = /^\/\{\w+\s*=\s*\*\*\}$/;
const ROOT = /^\/(?:databases\/\{\w+\}\/documents|b\/\{\w+\}\/o)$/;
const SIGNED_IN = /^(?:request\.auth!=null|request\.auth\.uid!=null|null!=request\.auth)$/;

/** Is this condition true for every signed-in user, and about nothing else? */
function signedInOnly(condition: string, helpers: ReadonlySet<string>): boolean {
  const parts = condition.replace(/[\s()]/g, '').split('&&');
  return parts.every((p) => SIGNED_IN.test(p) || helpers.has(p));
}

export function signedInWildcard(content: string): SignedInWildcard | null {
  const text = withoutComments(content);
  const helpers = new Set<string>();
  for (const f of text.matchAll(/\bfunction\s+(\w+)\s*\(\s*\)\s*\{\s*return\s+([^;{}]{1,200});?\s*\}/g)) {
    if (SIGNED_IN.test(f[2]!.replace(/[\s()]/g, ''))) helpers.add(f[1]!);
  }
  /** The match paths around the current position; null for any other block. */
  const stack: (string | null)[] = [];
  let found: SignedInWildcard | null = null;
  const token = /\bmatch\s+((?:\/(?:\{[^{}]*\}|[^\s{}/]+))+)\s*\{|\{|\}|\ballow\s+([\w\s,]+):\s*if\s+([^;{}]{1,400});/g;
  for (const m of text.matchAll(token)) {
    if (m[1] !== undefined) stack.push(m[1]);
    else if (m[0] === '{') stack.push(null);
    else if (m[0] === '}') stack.pop();
    else {
      const paths = stack.filter((p): p is string => p !== null);
      const own = paths.at(-1);
      if (!own || !WILDCARD.test(own) || !paths.slice(0, -1).every((p) => ROOT.test(p))) continue;
      if (!signedInOnly(m[3]!, helpers)) continue;
      const writes = /\b(?:write|create|update|delete)\b/.test(m[2]!);
      if (found && (found.writes || !writes)) continue;
      found = { index: m.index, path: own, writes, storage: paths.some((p) => p.startsWith('/b/')) };
    }
  }
  return found;
}
