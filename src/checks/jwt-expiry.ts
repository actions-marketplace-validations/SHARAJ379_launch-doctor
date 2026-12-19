import { argsOf } from '../express.js';
import type { ProjectContext, SourceFile } from '../project.js';
import { matchBracket } from '../routes.js';
import type { CheckOutput } from '../types.js';
import { noteCut, where } from './common.js';

const MAX = 5;

interface Hit {
  index: number;
  verify: boolean;
}

/** An object literal we can read completely: no spread that could bring the expiry in. */
const readable = (text: string): boolean => text.startsWith('{') && !text.includes('...');
const hasKey = (text: string, key: string): boolean => new RegExp(`[{,]\\s*["']?${key}["']?\\s*[:,}]`).test(text);

function firstHit(code: string): Hit | null {
  const name =
    /import\s+(?:\*\s+as\s+)?([\w$]+)\s+from\s+["']jsonwebtoken["']|(?:const|let|var)\s+([\w$]+)\s*=\s*require\(\s*["']jsonwebtoken["']\s*\)/.exec(
      code,
    );
  if (name) {
    const lib = (name[1] ?? name[2]!).replace(/\$/g, '\\$');
    for (const m of code.matchAll(new RegExp(`(?<![\\w$.])${lib}\\s*\\.\\s*(sign|verify)\\s*\\(`, 'g'))) {
      const open = m.index + m[0].length - 1;
      const close = matchBracket(code, open);
      if (close === -1) continue;
      const args = argsOf(code, open, close);
      const options = args[2]?.text;
      if (m[1] === 'verify') {
        if (options && /\bignoreExpiration\s*:\s*true\b/.test(options)) return { index: m.index, verify: true };
        continue;
      }
      const payload = args[0]?.text ?? '';
      if (args.length < 2 || !readable(payload) || hasKey(payload, 'exp')) continue;
      if (options !== undefined && (!readable(options) || hasKey(options, 'expiresIn'))) continue;
      return { index: m.index, verify: false };
    }
  }
  if (/from\s+["']jose["']|require\(\s*["']jose["']\s*\)/.test(code)) {
    for (const m of code.matchAll(/\bnew\s+(?:jose\.)?SignJWT\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const close = matchBracket(code, open);
      if (close === -1) continue;
      const payload = code.slice(open + 1, close).trim();
      if (!readable(payload) || hasKey(payload, 'exp')) continue;
      // Only a builder that is signed in the same statement can be judged.
      const end = code.indexOf(';', close);
      const chain = code.slice(close, end === -1 ? close + 1500 : Math.min(end, close + 1500));
      if (!/\.\s*sign\s*\(/.test(chain) || /\.\s*setExpirationTime\s*\(/.test(chain)) continue;
      return { index: m.index, verify: false };
    }
  }
  return null;
}

/** Login tokens that never stop working: signed with no expiry, or verified with the expiry check switched off. */
export function jwtExpiry(ctx: ProjectContext, server: (f: SourceFile) => boolean, out: CheckOutput): void {
  const found: { file: SourceFile; hit: Hit }[] = [];
  for (const file of ctx.files) {
    if (!server(file) || !/\.[cm]?[jt]sx?$/.test(file.path)) continue;
    const hit = firstHit(ctx.codeOf(file));
    if (hit) found.push({ file, hit });
  }
  for (const { file, hit } of found.slice(0, MAX)) {
    const l = { file: file.path, line: ctx.lineOf(file, hit.index) };
    out.findings.push({
      id: 'jwt-no-expiry',
      severity: 'warning',
      title: hit.verify
        ? `Expired login tokens are still accepted (${file.path})`
        : `A token is signed with no expiry time (${file.path})`,
      why: hit.verify
        ? 'ignoreExpiration: true switches off the expiry check, so a token that was stolen or should have run out keeps working. If this only reads an expired token in order to refresh it, and checks a refresh token too, you can ignore this.'
        : 'A token with no expiry time works forever. If it leaks from a log, a browser or an old laptop, whoever has it stays signed in until you change your signing secret. If this token is meant to be permanent (an unsubscribe link, say), you can ignore this.',
      location: l,
      fixPrompt: hit.verify
        ? `In ${where(l)} my app verifies JWTs with ignoreExpiration: true. Please remove that option so expired tokens are rejected. If a refresh flow needs to read an expired token, keep that in the refresh endpoint only and require a valid refresh token there.`
        : `In ${where(l)} my app signs a JWT with no expiry time. Please give it one (expiresIn with jsonwebtoken, setExpirationTime with jose) that fits what the token is for, such as 15 minutes to 1 hour for an access token, and make sure the app handles an expired token by refreshing it or asking the user to sign in again.`,
    });
  }
  noteCut(
    out,
    'jwt-no-expiry',
    MAX,
    found.map((x) => x.file.path),
  );
}
