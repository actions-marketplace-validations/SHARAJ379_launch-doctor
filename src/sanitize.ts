import type { Report } from './types.js';
import { fenceValues, neutralise, neutraliseDeep, UNTRUSTED_NOTE } from './untrusted.js';

/**
 * Text taken from scanned files (file names, table names, package names, URLs) ends up in finding titles and
 * explanations. Before any of it is shown:
 *
 * - terminal control characters are removed everywhere (sanitizeReport), so a file can't clear the screen, change
 *   the window title or hide text with escape sequences, or reorder text with bidirectional controls;
 * - in Markdown (pull request comments, the job summary, LAUNCH_FIXES.md), it is escaped (md, mdCode), so it can't
 *   mention people (@name notifies them on GitHub), add links or images, or inject HTML.
 */

// C0 controls except tab and newline, DEL, C1 controls, and the Unicode bidirectional controls.
// biome-ignore lint/complexity/useRegexLiterals: kept as a string so no tool turns the escapes into raw characters
const CONTROL = new RegExp(
  '[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]',
  'g',
);
// biome-ignore lint/complexity/useRegexLiterals: as above (the Unicode line and paragraph separators)
const LINE_BREAKS = new RegExp('[\\u2028\\u2029]', 'g');

/** `text` without terminal control characters (tab and newline are kept). */
export function stripControl(text: string): string {
  return text.replace(CONTROL, '').replace(LINE_BREAKS, '\n');
}

/** A copy of `value` with stripControl applied to every string in it. */
function deepStrip<T>(value: T): T {
  if (typeof value === 'string') return stripControl(value) as T;
  if (Array.isArray(value)) return value.map(deepStrip) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = deepStrip(v);
    return out as T;
  }
  return value;
}

/** The report with control characters removed from every string, for every output (terminal, JSON, Markdown). */
export function sanitizeReport(report: Report): Report {
  const clean = deepStrip(report);
  // Prose may quote names from the project. Paths in `location` stay as they are, so files can still be found; the
  // places that print them go through shortWhere() or neutralise their whole output.
  clean.projectName = neutralise(clean.projectName);
  clean.unknownIgnoreIds = clean.unknownIgnoreIds.map(neutralise);
  if (clean.nestedRepos) clean.nestedRepos = clean.nestedRepos.map(neutralise);
  if (clean.notRead) clean.notRead = neutraliseDeep(clean.notRead);
  for (const c of clean.categories) {
    if (c.note) c.note = neutralise(c.note);
    c.passed = c.passed.map(neutralise);
    c.manual = neutraliseDeep(c.manual);
    for (const f of c.findings) {
      f.title = neutralise(f.title);
      f.why = neutralise(f.why);
      if (f.display) f.display = neutraliseDeep(f.display);
      const file = f.location?.file;
      f.fixPrompt = neutralise(f.fixPrompt);
      if (file) f.fixPrompt = `${fenceValues(f.fixPrompt, [neutralise(file)])}\n\n${UNTRUSTED_NOTE}`;
    }
  }
  return clean;
}

/** An @mention can't notify anyone once a zero-width space follows the @. */
function breakMentions(text: string): string {
  return text.replace(/@(?=[A-Za-z0-9])/g, '@​');
}

/** Escape Markdown and HTML in plain text, keeping `code spans` as they are (they render literally anyway). */
function escapePlain(text: string): string {
  return breakMentions(
    text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/[\\*_[\]()!#|~]/g, '\\$&'),
  );
}

/**
 * Markdown-safe inline text: everything outside backtick code spans is escaped, @mentions are broken, and with
 * `oneLine`, line breaks become spaces. A backtick in a file name can end a code span early; whatever follows is
 * then outside one and gets escaped like any other text.
 */
export function md(text: string, { oneLine = true } = {}): string {
  const s = oneLine ? text.replace(/\r?\n/g, ' ') : text;
  let out = '';
  let i = 0;
  while (i < s.length) {
    const open = s.indexOf('`', i);
    if (open < 0) {
      out += escapePlain(s.slice(i));
      break;
    }
    const run = /^`+/.exec(s.slice(open))![0];
    const close = s.indexOf(run, open + run.length);
    if (close < 0) {
      out += escapePlain(s.slice(i, open)) + '\\`'.repeat(run.length);
      i = open + run.length;
      continue;
    }
    out += escapePlain(s.slice(i, open));
    // Inside a code span nothing renders and @names don't notify, but a "|" still ends a table cell.
    out += s.slice(open, close + run.length).replace(/\|/g, '\\|');
    i = close + run.length;
  }
  return out;
}

/** `text` as an inline code span that nothing inside it can end early. */
export function mdCode(text: string): string {
  const s = text.replace(/\r?\n/g, ' ');
  const longest = Math.max(0, ...(s.match(/`+/g) ?? []).map((m) => m.length));
  const ticks = '`'.repeat(longest + 1);
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : '';
  // (No mention-breaking here: @names in code don't notify, and Next.js paths like app/@modal must copy cleanly.)
  return `${ticks}${pad}${s.replace(/\|/g, '\\|')}${pad}${ticks}`;
}

/** Safe inside an HTML comment: "--" and ">" can't end the comment early. */
export function htmlCommentSafe(text: string): string {
  return text.replace(/-(?=-)/g, '-​').replace(/[<>]/g, '');
}
