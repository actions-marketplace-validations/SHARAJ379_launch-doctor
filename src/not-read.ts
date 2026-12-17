import type { NotRead, NotReadReason, Report } from './types.js';
import { plural } from './util.js';

/**
 * Not read means not passed. The file walk notes every path it should have looked at and did not; this module turns
 * those notes into the list in Report.notRead and into the sentences that every output shows, so the terminal,
 * --json, the Markdown files and the MCP server cannot disagree about it.
 */

/** Source code Launch Doctor does not read at all, by extension. */
const UNREAD_LANGUAGES: Record<string, string> = {
  '.rs': 'Rust',
  '.swift': 'Swift',
  '.kt': 'Kotlin',
  '.kts': 'Kotlin',
  '.java': 'Java',
  '.scala': 'Scala',
  '.clj': 'Clojure',
  '.cs': 'C#',
  '.fs': 'F#',
  '.c': 'C',
  '.h': 'C',
  '.cpp': 'C++',
  '.cc': 'C++',
  '.cxx': 'C++',
  '.hpp': 'C++',
  '.m': 'Objective-C',
  '.mm': 'Objective-C',
  '.dart': 'Dart',
  '.ex': 'Elixir',
  '.exs': 'Elixir',
  '.erl': 'Erlang',
  '.lua': 'Lua',
  '.pl': 'Perl',
  '.r': 'R',
  '.jl': 'Julia',
  '.zig': 'Zig',
  '.sol': 'Solidity',
  '.sh': 'shell',
  '.bash': 'shell',
  '.zsh': 'shell',
  '.ps1': 'PowerShell',
  '.gradle': 'Gradle',
  '.tf': 'Terraform',
};

/** Read for keys and a few patterns only: their frameworks and the other checks are not understood. */
const PARTLY_READ: Record<string, string> = { '.go': 'Go', '.rb': 'Ruby', '.php': 'PHP' };

export const unreadLanguage = (ext: string): string | undefined => UNREAD_LANGUAGES[ext];
export const partlyReadLanguage = (ext: string): string | undefined => PARTLY_READ[ext];

/** One path the walk did not (fully) look at. A folder's path ends with "/". */
export interface NotReadEntry {
  reason: NotReadReason;
  language?: string;
  path: string;
}

/** The order the reasons are listed in: what the user can fix first. */
const ORDER: NotReadReason[] = [
  'unreadable',
  'vanished',
  'undecodable',
  'damaged',
  'too-large',
  'language',
  'partly-read',
  'keys-only',
  'ignored',
];

/** Paths named for each reason; the count says how many there are. */
const MAX_PATHS = 5;

export function groupNotRead(entries: readonly NotReadEntry[]): NotRead[] {
  const groups = new Map<string, NotRead>();
  for (const e of [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) {
    const key = `${e.reason}\0${e.language ?? ''}`;
    let g = groups.get(key);
    if (!g) {
      g = { reason: e.reason, ...(e.language ? { language: e.language } : {}), count: 0, paths: [] };
      groups.set(key, g);
    }
    g.count++;
    if (g.paths.length < MAX_PATHS) g.paths.push(e.path);
  }
  return [...groups.values()].sort((a, b) => ORDER.indexOf(a.reason) - ORDER.indexOf(b.reason) || b.count - a.count);
}

/** "2 Rust files", "1 unreadable file or folder": for the short places. */
export function notReadLabel(n: NotRead): string {
  const things = n.count === 1 ? 'file or folder' : 'files or folders';
  switch (n.reason) {
    case 'language':
      return plural(n.count, `${n.language} file`);
    case 'partly-read':
      return `${plural(n.count, `${n.language} file`)} (keys only)`;
    case 'keys-only':
      return `${plural(n.count, 'folder')} checked for keys only`;
    case 'too-large':
      return `${plural(n.count, 'file')} over 1 MB`;
    case 'unreadable':
      return `${n.count} unreadable ${things}`;
    case 'vanished':
      return `${n.count} ${things} that disappeared`;
    case 'ignored':
      return `${n.count} ignored ${things}`;
    case 'undecodable':
      return `${plural(n.count, 'file')} that could not be decoded`;
    case 'damaged':
      return `${plural(n.count, 'damaged file')}`;
  }
}

export const notReadLabels = (report: Pick<Report, 'notRead'>): string[] => (report.notRead ?? []).map(notReadLabel);

function named(n: NotRead): string {
  const more = n.count - Math.min(n.paths.length, 3);
  return `${n.paths.slice(0, 3).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/** A file Launch Doctor reads that is not valid JSON. The baseline file is ignored; package.json leaves checks undone. */
function damagedSentence(n: NotRead): string {
  const baseline = n.paths.filter((p) => p === '.launchdoctor-baseline.json');
  const others = n.paths.filter((p) => p !== '.launchdoctor-baseline.json');
  const out: string[] = [];
  if (others.length)
    out.push(
      `Not checked: ${others.join(', ')} ${others.length === 1 ? 'is' : 'are'} not valid JSON, so some checks did not run. Fix ${others.length === 1 ? 'it' : 'them'} and run again.`,
    );
  if (baseline.length)
    out.push(
      'Your baseline file (.launchdoctor-baseline.json) is damaged and was ignored, so problems it hid are listed again. Run --update-baseline to recreate it.',
    );
  return out.join(' ');
}

function sentence(n: NotRead): string {
  const things = n.count === 1 ? 'file or folder' : 'files or folders';
  switch (n.reason) {
    case 'language':
      return `Not checked: ${plural(n.count, `${n.language} file`)} (${named(n)}). Launch Doctor does not read ${n.language} code.`;
    case 'partly-read':
      return `Only partly checked: ${plural(n.count, `${n.language} file`)} (${named(n)}), for keys and a few patterns only.`;
    case 'keys-only':
      return `Only partly checked: ${plural(n.count, 'folder')} that usually ${n.count === 1 ? 'holds' : 'hold'} generated code (${named(n)}), for keys only. The other checks did not look inside.`;
    case 'too-large':
      return `Not checked: ${plural(n.count, 'file')} over 1 MB (${named(n)}).`;
    case 'unreadable':
      return `Not checked: ${n.count} ${things} could not be read (${named(n)}). Check the permissions and run again.`;
    case 'vanished':
      return `Not checked: ${n.count} ${things} disappeared while the scan ran (${named(n)}). Run again when nothing is changing them.`;
    case 'undecodable':
      return `Not checked: ${plural(n.count, 'file')} that could not be decoded as text (${named(n)}). Save ${n.count === 1 ? 'it' : 'them'} as UTF-8 and run again.`;
    case 'damaged':
      return damagedSentence(n);
    case 'ignored':
      return `Not checked: ${n.count} ${things} left out by .launchdoctorignore (${named(n)}).`;
  }
}

/** One plain sentence for each reason something was not read. */
export const notReadLines = (report: Pick<Report, 'notRead'>): string[] => (report.notRead ?? []).map(sentence);

/**
 * For a folder where no file was read at all: when files are there but were left out, say so, instead of "no project
 * files". Null when the folder really has nothing.
 */
export function nothingReadMessage(report: Pick<Report, 'notRead'>, root: string): string | null {
  const labels = notReadLabels(report);
  return labels.length
    ? `Files are here, but none of them were read in ${root}: ${labels.join(', ')}. Check .launchdoctorignore and the permissions.`
    : null;
}

/** The verdict when nothing was found but something was not read. */
export const NOT_ALL_READ_VERDICT = 'No problems found in the files that were read, but some were not checked';

/** Added to a "passed" line when something was not read, so it never reads as a statement about all the code. */
export const READ_ONLY_SUFFIX = ' (only in the files that were read)';
