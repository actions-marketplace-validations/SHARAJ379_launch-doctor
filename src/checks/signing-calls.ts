/**
 * Finds string literals handed straight to a call that signs tokens or sessions. Only the call itself counts as
 * evidence: verifying, encoding bytes, a property merely named "secret", or a JWT library used elsewhere in the
 * file do not.
 */

export interface SigningLiteral {
  /** Where the call starts in the code. */
  index: number;
  value: string;
}

const MAX_CALL = 2000;

/** The top-level, comma-separated parts of the bracket that opens at `open`; empty if it does not close nearby. */
function parts(code: string, open: number): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open; i < code.length && i < open + MAX_CALL; i++) {
    const c = code[i]!;
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < code.length && code[i] !== c && code[i] !== '\n'; i++) if (code[i] === '\\') i++;
    } else if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') {
      if (--depth === 0) {
        out.push(code.slice(start, i).trim());
        return out.filter(Boolean);
      }
    } else if (c === ',' && depth === 1) {
      out.push(code.slice(start, i).trim());
      start = i + 1;
    }
  }
  return [];
}

/** The text of an expression that is only a literal, or a literal turned into key bytes; otherwise nothing. */
function literals(expr: string): string[] {
  const text = expr.trim().replace(/\s+as\s+\w+$/, '');
  if (text.startsWith('[') && text.endsWith(']')) return parts(text, 0).flatMap(literals);
  const m =
    /^b?(["'`])([^"'`\n]{3,40})\1$/.exec(text) ??
    /^(?:new\s+TextEncoder\(\s*\)\s*\.encode|Buffer\.from)\(\s*(["'`])([^"'`\n]{3,40})\1[^()]{0,20}\)$/.exec(text);
  return m ? [m[2]!] : [];
}

/** The literals given to one of the named properties of an object written at the call. */
function propertyLiterals(object: string | undefined, names: RegExp): string[] {
  if (!object?.startsWith('{')) return [];
  return parts(object, 0).flatMap((entry) => {
    const m = /^["']?(\w+)["']?\s*:\s*([\s\S]+)$/.exec(entry);
    return m && names.test(m[1]!) ? literals(m[2]!) : [];
  });
}

/** Local names that hold one of these packages: const s = require("express-session"), import s from "...". */
function boundNames(code: string, pkg: string): string[] {
  const res = [
    new RegExp(`\\b(?:const|let|var)\\s+(\\w+)\\s*=\\s*require\\(\\s*["'](?:${pkg})["']\\s*\\)`, 'g'),
    new RegExp(`\\bimport\\s+(?:\\*\\s+as\\s+)?(\\w+)\\s+from\\s+["'](?:${pkg})["']`, 'g'),
  ];
  const names = res.flatMap((re) => [...code.matchAll(re)].map((m) => m[1]!));
  // const { expressjwt: auth } = require("express-jwt"), import { jwt } from "hono/jwt"
  const braces = new RegExp(`\\{([^{}]{1,120})\\}\\s*(?:=\\s*require\\(\\s*|from\\s*)["'](?:${pkg})["']`, 'g');
  for (const m of code.matchAll(braces))
    for (const entry of m[1]!.split(',')) {
      const local = /(?:\bas\s+|:\s*)?(\w+)\s*$/.exec(entry)?.[1];
      if (local && /\b(?:jwt|expressjwt|sign)\b/.test(entry)) names.push(local);
    }
  return names;
}

/** A pattern for calls of the package, by any local name or by requiring it in place. Each match ends at "(". */
function packageCall(code: string, pkg: string): RegExp {
  const names = boundNames(code, pkg).map((n) => `(?<![.\\w])${n}`);
  const inline = `require\\(\\s*["'](?:${pkg})["']\\s*\\)`;
  return new RegExp(`(?:${[...names, inline].join('|')})\\s*\\(`, 'g');
}

export function signingLiterals(code: string): SigningLiteral[] {
  const out: SigningLiteral[] = [];
  const each = (re: RegExp, values: (args: string[], index: number) => string[]) => {
    for (const m of code.matchAll(re)) {
      const open = m.index + m[0].length - 1;
      for (const value of values(parts(code, open), m.index)) out.push({ index: m.index, value });
    }
  };

  // jsonwebtoken, jwt-simple and PyJWT: the key is the second argument (or key= in Python).
  each(/\b(?:jwt|jsonwebtoken|jsonWebToken|Jwt|JWT)\s*\.\s*(?:sign|encode)\s*\(/g, (args) =>
    args.length > 1 ? literals(args[1]!.replace(/^key\s*=\s*/, '')) : [],
  );

  each(/require\(\s*["'](?:jsonwebtoken|jwt-simple)["']\s*\)\s*\.\s*(?:sign|encode)\s*\(/g, (args) =>
    literals(args[1] ?? ''),
  );

  // jose: new SignJWT(...)....sign(key), in one statement.
  for (const m of code.matchAll(/\bnew\s+(?:jose\.)?SignJWT\b/g)) {
    const chain = code.slice(m.index, m.index + 600).split(';')[0]!;
    const sign = /\.sign\s*\(/.exec(chain);
    if (!sign) continue;
    const open = m.index + sign.index + sign[0].length - 1;
    for (const value of literals(parts(code, open)[0] ?? '')) out.push({ index: m.index, value });
  }

  // Framework JWT set-ups.
  each(
    /\.register\s*\(\s*(?=(?:fastifyJwt|fastifyJWT|jwt|require\(\s*["'](?:@fastify\/jwt|fastify-jwt)["']\s*\))\s*,)/g,
    (args) => propertyLiterals(args[1], /^secret$/),
  );
  each(/(?<![.\w])(?:koaJwt|koajwt|expressjwt|expressJwt|expressJWT)\s*\(/g, (args) =>
    propertyLiterals(args[0], /^secret$/),
  );
  each(/\bJwtModule\s*\.\s*register\s*\(/g, (args) => propertyLiterals(args[0], /^secret$/));
  each(/\bnew\s+(?:passportJwt\.)?(?:JwtStrategy|JWTStrategy|Strategy)\s*\(/g, (args) =>
    propertyLiterals(args[0], /^secretOrKey$/),
  );

  // The same packages under whatever name the file imported them as.
  each(packageCall(code, 'express-jwt|koa-jwt|@koa\\/jwt|hono\\/jwt'), (args) => propertyLiterals(args[0], /^secret$/));
  for (const name of boundNames(code, 'jsonwebtoken|jwt-simple')) {
    each(new RegExp(`(?<![.\\w])${name}\\s*\\.\\s*(?:sign|encode)\\s*\\(`, 'g'), (args) => literals(args[1] ?? ''));
  }

  // Sessions and signed cookies, only through the package that was imported.
  each(packageCall(code, 'express-session'), (args) => propertyLiterals(args[0], /^secret$/));
  each(packageCall(code, 'cookie-session'), (args) => propertyLiterals(args[0], /^(?:secret|keys)$/));
  each(packageCall(code, 'cookie-parser'), (args) => literals(args[0] ?? ''));
  each(/(?<![.\w])cookieParser\s*\(/g, (args) => literals(args[0] ?? ''));

  return out;
}
