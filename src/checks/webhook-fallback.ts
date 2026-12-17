import type { FileFilter, ProjectContext, SourceFile } from '../project.js';
import type { Finding, Location } from '../types.js';
import { where } from './common.js';

/**
 * A webhook that checks the signature and, when the check fails, uses the body anyway:
 *
 *   try { event = stripe.webhooks.constructEvent(body, signature, secret) }
 *   catch { event = JSON.parse(body) }
 *
 * Every message is accepted, so the check protects nothing.
 */

const VERIFY_CALL =
  /\bconstruct_?event(?:async)?\s*\(|\bwebhooks?\.unmarshal\s*\(|\.isSignatureValid\s*\(|\bvalidateWebhookSignature\s*\(|\b(?:wh|webhook|svix)\w*\.verify\s*\(|\bnew\s+Webhook\s*\([^()]{0,200}\)\s*\.verify\s*\(|\bverify_?\w{0,40}?(?:webhook|signature)\w{0,40}\s*\(/i;

/** The request body used as data, without a check. */
const UNVERIFIED_DATA =
  /\bJSON\.parse\s*\(|\b(?:req|request|c\.req)\.json\s*\(|=\s*(?:await\s+)?(?:req|request)\.body\b|\bjson\.loads\s*\(|\brequest\.(?:get_json\s*\(|json\b)|\bbody\s+as\s+(?:unknown\s+as\s+)?(?:Stripe\.)?\w*Event\b/;

/** A fallback that only runs on a developer's machine is not open to anyone. */
const DEV_GUARD =
  /\bif\s*\([^{]{0,200}(?:NODE_ENV\s*(?:===?\s*["'](?:development|test)|!==?\s*["']production)|\bis_?[Dd]ev\w*\b)[^{]{0,100}\{/;

const ERROR_STATUS = /\b[45]\d\d\b|\bBAD_REQUEST\b|\bUNAUTHORIZED\b/;

/** `code` with the insides of strings blanked, so braces and keywords in them don't count. Same length. */
function withoutStrings(code: string): string {
  return code.replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, (s) => s[0] + ' '.repeat(s.length - 2) + s[0]);
}

/** Longer blocks, and try blocks past this many in a file, are not followed, so a hostile file stays cheap. */
const MAX_BLOCK = 20_000;
const MAX_TRIES = 200;

/** The index of the "}" that closes the "{" at `open`, or -1. */
function closing(bare: string, open: number): number {
  let depth = 0;
  for (let i = open; i < Math.min(bare.length, open + MAX_BLOCK); i++) {
    if (bare[i] === '{') depth++;
    else if (bare[i] === '}' && --depth === 0) return i;
  }
  return -1;
}

/** `block` with everything inside nested braces blanked, to see what it does itself. */
function topLevel(bare: string): string {
  let depth = 0;
  let out = '';
  for (const ch of bare) {
    if (ch === '}') depth--;
    out += depth > 0 && ch !== '\n' ? ' ' : ch;
    if (ch === '{') depth++;
  }
  return out;
}

/** Does this failure handler refuse the request? `own` is what it does itself, not in a nested block. */
function refuses(own: string, whole: string): boolean {
  return /\b(?:throw|raise)\b/.test(own) || (/\breturn\b/.test(own) && ERROR_STATUS.test(whole));
}

/** The offset of the unverified data in a JavaScript catch block whose try verifies, or -1. */
function jsFallback(code: string): number {
  const bare = withoutStrings(code);
  for (const m of [...bare.matchAll(/\btry\s*\{/g)].slice(0, MAX_TRIES)) {
    const open = m.index + m[0].length - 1;
    const end = closing(bare, open);
    if (end < 0 || !VERIFY_CALL.test(code.slice(open, end))) continue;
    const handler = /^\s*catch\s*(?:\([^)]*\)\s*)?\{/.exec(bare.slice(end + 1, end + 200));
    if (!handler) continue;
    const from = end + handler[0].length;
    const to = closing(bare, from);
    if (to < 0) continue;
    const block = code.slice(from + 1, to);
    const used = UNVERIFIED_DATA.exec(block);
    if (!used || DEV_GUARD.test(block)) continue;
    if (refuses(topLevel(bare.slice(from + 1, to)), block)) continue;
    return from + 1 + used.index;
  }
  // The promise form: constructEventAsync(...).catch(() => JSON.parse(body))
  const chained =
    /construct_?event(?:async)?\s*\([^;{}]{0,300}\)\s*\.catch\s*\(\s*[^()=]{0,40}(?:\(\s*\w*\s*\))?\s*=>\s*(?=JSON\.parse)/i.exec(
      code,
    );
  return chained ? chained.index + chained[0].length : -1;
}

/** The same for Python: try / except, by indentation. */
function pyFallback(code: string): number {
  const lines = code.split('\n');
  const indentOf = (line: string) => line.length - line.trimStart().length;
  let offset = 0;
  const starts = lines.map((line) => {
    const at = offset;
    offset += line.length + 1;
    return at;
  });
  /** The lines indented under line `i`, and the index of the line after them. */
  const body = (i: number): [string[], number] => {
    const own = indentOf(lines[i]!);
    let j = i + 1;
    while (j < lines.length && j - i < 500 && (!lines[j]!.trim() || indentOf(lines[j]!) > own)) j++;
    return [lines.slice(i + 1, j), j];
  };
  let tries = 0;
  for (let i = 0; i < lines.length && tries < MAX_TRIES; i++) {
    if (!/^\s*try\s*:/.test(lines[i]!)) continue;
    tries++;
    const [tried, after] = body(i);
    if (!VERIFY_CALL.test(tried.join('\n'))) continue;
    for (let k = after; k < lines.length && /^\s*except\b/.test(lines[k]!); ) {
      const [handled, next] = body(k);
      const block = handled.join('\n');
      const used = UNVERIFIED_DATA.exec(block);
      const own = handled.filter((l) => l.trim() && indentOf(l) === indentOf(handled.find((x) => x.trim())!));
      if (used && !/\bDEBUG\b/.test(block) && !refuses(own.join('\n'), block)) return starts[k + 1]! + used.index;
      k = next;
    }
  }
  return -1;
}

function providerOf(code: string): string {
  if (/construct_?event|stripe/i.test(code)) return 'Stripe';
  if (/unmarshal|isSignatureValid|paddle/i.test(code)) return 'Paddle';
  if (/razorpay/i.test(code)) return 'Razorpay';
  if (/lemon[\s_-]?squeezy/i.test(code)) return 'Lemon Squeezy';
  if (/svix|clerk/i.test(code)) return 'Clerk';
  return '';
}

export interface Fallback {
  provider: string;
  finding: Finding;
}

export function verifyFallbacks(ctx: ProjectContext, server: FileFilter): Fallback[] {
  const out: Fallback[] = [];
  for (const file of ctx.files) {
    if (!server(file) || !/\.(?:[cm]?[jt]sx?|py)$/.test(file.path)) continue;
    const code = ctx.codeOf(file);
    if (!VERIFY_CALL.test(code)) continue;
    const index = file.path.endsWith('.py') ? pyFallback(code) : jsFallback(code);
    if (index < 0) continue;
    out.push(fallback(ctx, file, index, providerOf(code)));
  }
  return out;
}

function fallback(ctx: ProjectContext, file: SourceFile, index: number, provider: string): Fallback {
  const loc: Location = { file: file.path, line: ctx.lineOf(file, index) };
  const name = provider ? `${provider} ` : '';
  const sender = provider || 'the sender';
  return {
    provider,
    finding: {
      id: 'webhook-verify-fallback',
      severity: 'critical',
      title: `Your ${name}webhook uses the message even when the signature check fails`,
      display: {
        title: `Anyone can fake a ${name}webhook: a failed signature check is ignored`,
        reason: 'the body is read again without a check',
      },
      why: `When the signature does not match, the code reads the body anyway and carries on. So anyone can send a made-up message (for a payment webhook, "payment succeeded") and your app believes it came from ${sender}.`,
      location: loc,
      fixPrompt:
        `My ${name}webhook (${where(loc)}) falls back to the unverified request body when the signature check fails. Please:\n` +
        `1. Remove the fallback: in the catch (or except) block, return a 400 response and do nothing else.\n` +
        `2. Use only the event returned by the signature check, never the parsed request body.\n` +
        `3. Make sure the webhook signing secret is set in every environment, so the check can pass for real messages.\n` +
        `Tell me how to test that a request with a wrong signature is refused.`,
    },
  };
}

// ---------- no signature header, so no check at all ----------

/** A variable or header that holds the signature the sender attached. */
const SIGNATURE_NAME = /\b\w*sig(?:nature)?(?:_?header)?\b|stripe-signature/i;
const MAX_IFS = 500;

/** The index of the ")" that closes the "(" at `open`, or -1. */
function closingParen(bare: string, open: number): number {
  let depth = 0;
  for (let i = open; i < Math.min(bare.length, open + MAX_BLOCK); i++) {
    if (bare[i] === '(') depth++;
    else if (bare[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/** The body of an if or else that starts at `from`: a braced block, or one statement. Offsets into `bare`. */
function branch(bare: string, from: number): { start: number; end: number } | null {
  let i = from;
  while (i < bare.length && /\s/.test(bare[i]!)) i++;
  if (bare[i] === '{') {
    const end = closing(bare, i);
    return end < 0 ? null : { start: i + 1, end };
  }
  const stop = bare.slice(i, i + 400).search(/[;\n]/);
  return stop < 0 ? null : { start: i, end: i + stop + 1 };
}

/** Is this condition true when the signature is missing ("!sig", "sig == null")? */
function asksForMissing(condition: string): boolean {
  return (
    /!\s*\(?\s*(?:[\w$]+(?:\?\.|\.))*\w*sig(?:nature)?(?:_?header)?\b(?!\s*[.(])/i.test(condition) ||
    /\bsig(?:nature)?(?:_?header)?\w*\s*===?\s*(?:null|undefined|["']{2})/i.test(condition) ||
    /\bnot\s+\w*sig/i.test(condition) ||
    /\bsig\w*\s+is\s+None\b/i.test(condition)
  );
}

/** Is this condition true only when the signature is there ("sig", "sig && secret")? */
function asksForPresent(condition: string): boolean {
  if (/\|\||\bor\b|[=!]==?|[<>]/.test(condition)) return false;
  return condition
    .split(/&&|\band\b/)
    .some((part) => /^\s*\(?\s*(?:[\w$]+(?:\?\.|\.))*\w*sig(?:nature)?(?:_?header)?\s*\)?\s*$/i.test(part));
}

function takesBody(block: string, bareBlock: string): RegExpExecArray | null {
  if (/NODE_ENV|\bDEBUG\b|\bis_?dev\w*/i.test(block)) return null;
  if (VERIFY_CALL.test(block) || refuses(topLevel(bareBlock), block)) return null;
  return UNVERIFIED_DATA.exec(block);
}

/** The offset where the body is used because no signature was sent, in JavaScript, or -1. */
function jsMissingSignature(code: string): number {
  const bare = withoutStrings(code);
  for (const m of [...bare.matchAll(/\bif\s*\(/g)].slice(0, MAX_IFS)) {
    const open = m.index + m[0].length - 1;
    const close = closingParen(bare, open);
    if (close < 0 || close - open > 400) continue;
    const condition = code.slice(open + 1, close);
    if (!SIGNATURE_NAME.test(condition) || /NODE_ENV|\bis_?dev\w*/i.test(condition)) continue;
    const then = branch(bare, close + 1);
    if (!then) continue;
    const thenCode = code.slice(then.start, then.end);
    if (asksForPresent(condition) && VERIFY_CALL.test(thenCode)) {
      const elseWord = /^[\s}]*else\b(?!\s+if\b)/.exec(bare.slice(then.end, then.end + 200));
      const otherwise = elseWord ? branch(bare, then.end + elseWord[0].length) : null;
      if (otherwise) {
        const used = takesBody(code.slice(otherwise.start, otherwise.end), bare.slice(otherwise.start, otherwise.end));
        if (used) return otherwise.start + used.index;
      } else if (!elseWord) {
        // let event = JSON.parse(body); if (sig) event = constructEvent(...)
        const target = /(?:^|[;{}\n])\s*(\w+)\s*=\s*(?:await\s+)?[^;\n]{0,200}construct_?event/i.exec(thenCode)?.[1];
        const from = Math.max(0, m.index - 600);
        const first = target
          ? new RegExp(`\\b${target}\\b(?:\\s*:[^=\\n]{0,80})?\\s*=\\s*JSON\\.parse\\s*\\(`).exec(
              code.slice(from, m.index),
            )
          : null;
        if (first) return from + first.index;
      }
    } else if (asksForMissing(condition)) {
      const used = takesBody(thenCode, bare.slice(then.start, then.end));
      if (used && VERIFY_CALL.test(code.slice(then.end, then.end + 4000))) return then.start + used.index;
    }
  }
  // event = sig ? stripe.webhooks.constructEvent(...) : JSON.parse(body)
  const ternary =
    /\w*sig(?:nature)?(?:_?header)?\s*\?\s*(?:await\s+)?[\w$.]{0,80}construct_?event(?:async)?\s*\([^;{}]{0,300}\)\s*:\s*(?=\(?\s*(?:JSON\.parse|await\s+(?:req|request)\.json))/i.exec(
      code,
    );
  return ternary ? ternary.index + ternary[0].length : -1;
}

/** The same in Python, by indentation. */
function pyMissingSignature(code: string): number {
  const lines = code.split('\n');
  const indentOf = (line: string) => line.length - line.trimStart().length;
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }
  const bodyEnd = (i: number): number => {
    const own = indentOf(lines[i]!);
    let j = i + 1;
    while (j < lines.length && j - i < 500 && (!lines[j]!.trim() || indentOf(lines[j]!) > own)) j++;
    return j;
  };
  let ifs = 0;
  for (let i = 0; i < lines.length && ifs < MAX_IFS; i++) {
    const head = /^\s*if\s+(.{1,300}):\s*(?:#.*)?$/.exec(lines[i]!);
    if (!head) continue;
    ifs++;
    const condition = head[1]!;
    if (!SIGNATURE_NAME.test(condition) || /\bDEBUG\b|\bis_?dev/i.test(condition)) continue;
    const after = bodyEnd(i);
    let from: number;
    let to: number;
    if (asksForMissing(condition) && VERIFY_CALL.test(lines.slice(after, after + 120).join('\n'))) {
      from = i + 1;
      to = after;
    } else if (
      asksForPresent(condition) &&
      VERIFY_CALL.test(lines.slice(i + 1, after).join('\n')) &&
      /^\s*else\s*:/.test(lines[after] ?? '')
    ) {
      from = after + 1;
      to = bodyEnd(after);
    } else continue;
    const block = lines.slice(from, to);
    const text = block.join('\n');
    const first = block.find((l) => l.trim());
    const own = block.filter((l) => l.trim() && indentOf(l) === indentOf(first!)).join('\n');
    const used = UNVERIFIED_DATA.exec(text);
    if (!used || VERIFY_CALL.test(text) || /\bDEBUG\b/.test(text) || refuses(own, text)) continue;
    return starts[from]! + used.index;
  }
  return -1;
}

/** Signature checks that are skipped when the sender leaves out the header. */
export function signatureGaps(ctx: ProjectContext, server: FileFilter): Fallback[] {
  const out: Fallback[] = [];
  for (const file of ctx.files) {
    if (!server(file) || !/\.(?:[cm]?[jt]sx?|py)$/.test(file.path)) continue;
    const code = ctx.codeOf(file);
    if (!VERIFY_CALL.test(code)) continue;
    const python = file.path.endsWith('.py');
    const provider = providerOf(code);
    const missing = python ? pyMissingSignature(code) : jsMissingSignature(code);
    if (missing >= 0) out.push(missingSignature(ctx, file, missing, provider));
  }
  return out;
}

function missingSignature(ctx: ProjectContext, file: SourceFile, index: number, provider: string): Fallback {
  const loc: Location = { file: file.path, line: ctx.lineOf(file, index) };
  const name = provider ? `${provider} ` : '';
  return {
    provider,
    finding: {
      id: 'webhook-missing-signature-fallback',
      severity: 'critical',
      title: `Your ${name}webhook skips the signature check when no signature is sent`,
      display: {
        title: `Anyone can fake a ${name}webhook: leaving out the signature skips the check`,
        reason: 'without the header, the body is used as it is',
      },
      why: 'The signature is only checked if the request has one. When it is missing, the code parses the body and carries on. The sender decides which headers to send, so anyone can post a made-up message (for a payment webhook, "payment succeeded") without one.',
      location: loc,
      fixPrompt:
        `My ${name}webhook (${where(loc)}) uses the unverified request body when the signature header is missing. Please:\n` +
        `1. Return a 400 response when the signature header is missing, before reading the body as data.\n` +
        `2. Always run the signature check, and use only the event it returns.\n` +
        `3. Make sure the webhook signing secret is set in every environment.\n` +
        `Tell me how to test that a request with no signature header is refused.`,
    },
  };
}
