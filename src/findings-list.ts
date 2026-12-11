import { orderedFindings } from './fixes.js';
import type { Finding, Report, Severity } from './types.js';

/**
 * A page of the findings of a scan, for the MCP tool list_findings (and anything else that wants one): filtered by
 * severity, category and file or folder, in the order of the fix prompts (critical first), with an opaque cursor for
 * the next page. A pure function of a report, like everything the MCP tools do with a project.
 */

export class FindingsListError extends Error {}

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 50;
const TITLE_MAX = 160;

const STALE_CURSOR =
  'That cursor is not valid any more (the project was scanned again, or the filters changed). Call list_findings again without a cursor.';

export interface FindingsFilter {
  severity?: Severity;
  /** A category id, as in list_checks. */
  category?: string;
  /** A file or a folder inside the project. Matches whole path segments: "src" matches "src/a.ts", not "srcx/a.ts". */
  pathPrefix?: string;
  /** Also list findings accepted in .launchdoctor-baseline.json. They count toward the grade either way. */
  includeBaseline?: boolean;
}

/** One finding as the list shows it: ids, titles, file:line and severity only. */
export interface ListedFinding {
  id: string;
  severity: Severity;
  title: string;
  file?: string;
  line?: number;
  baseline?: true;
}

export interface FindingsPage {
  /** How many findings match the filters. */
  total: number;
  /** Matching findings left out because they are in the baseline (0 with includeBaseline). */
  hiddenBaseline: number;
  offset: number;
  returned: number;
  findings: ListedFinding[];
  nextCursor?: string;
}

/**
 * A path prefix as "a/b": "\" becomes "/", "." and empty parts go, and ".." is refused. An empty result means the
 * whole project.
 */
export function normalizePrefix(prefix: string): string {
  const parts = prefix
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p !== '' && p !== '.');
  if (parts.includes('..')) throw new FindingsListError('"pathPrefix" must stay inside the project (no "..").');
  return parts.join('/');
}

function matchesPrefix(file: string, prefix: string, ignoreCase: boolean): boolean {
  const f = ignoreCase ? file.toLowerCase() : file;
  const p = ignoreCase ? prefix.toLowerCase() : prefix;
  return f === p || f.startsWith(`${p}/`);
}

interface CursorData {
  snapshot: string;
  offset: number;
  filter: string;
}

/** The cursor is opaque to callers: base64url of the snapshot id, the offset and the filters it was made for. */
export function encodeCursor(c: CursorData): string {
  return Buffer.from(JSON.stringify({ v: 1, s: c.snapshot, o: c.offset, f: c.filter })).toString('base64url');
}

export function decodeCursor(text: string): CursorData | null {
  try {
    const data = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Record<string, unknown>;
    const { v, s, o, f } = data;
    if (v !== 1 || typeof s !== 'string' || typeof f !== 'string') return null;
    if (typeof o !== 'number' || !Number.isInteger(o) || o < 0) return null;
    return { snapshot: s, offset: o, filter: f };
  } catch {
    return null;
  }
}

function cut(text: string): string {
  return text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX - 3)}...` : text;
}

function listed(f: Finding): ListedFinding {
  return {
    id: f.ref ?? '',
    severity: f.severity,
    title: cut(f.display?.title ?? f.title),
    ...(f.location?.file ? { file: f.location.file } : {}),
    ...(f.location?.line ? { line: f.location.line } : {}),
    ...(f.baseline ? { baseline: true as const } : {}),
  };
}

export interface ListOptions {
  /** 1 to 50, default 10. */
  limit?: number;
  /** nextCursor of an earlier page of the same list. */
  cursor?: string;
  /** Compare paths without regard to case (Windows). */
  ignoreCase?: boolean;
}

/**
 * A page of the findings of `report`. `snapshotId` names the scan the report came from: a cursor from another scan, or
 * made for other filters, is refused with FindingsListError, so a page never mixes two lists.
 */
export function listFindings(
  report: Report,
  snapshotId: string,
  filter: FindingsFilter = {},
  options: ListOptions = {},
): FindingsPage {
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  const prefix = filter.pathPrefix === undefined ? '' : normalizePrefix(filter.pathPrefix);
  const filterKey = [filter.severity ?? '', filter.category ?? '', prefix, filter.includeBaseline ? 'b' : ''].join('|');
  let offset = 0;
  if (options.cursor !== undefined) {
    const cursor = decodeCursor(options.cursor);
    if (!cursor || cursor.snapshot !== snapshotId || cursor.filter !== filterKey)
      throw new FindingsListError(STALE_CURSOR);
    offset = cursor.offset;
  }

  const categoryOf = new Map<Finding, string>();
  for (const c of report.categories) for (const f of c.findings) categoryOf.set(f, c.id);
  let hiddenBaseline = 0;
  const matching = orderedFindings(report).filter((f) => {
    if (filter.severity && f.severity !== filter.severity) return false;
    if (filter.category && categoryOf.get(f) !== filter.category) return false;
    if (prefix && !(f.location && matchesPrefix(f.location.file, prefix, options.ignoreCase === true))) return false;
    if (f.baseline && !filter.includeBaseline) {
      hiddenBaseline++;
      return false;
    }
    return true;
  });
  const page = matching.slice(offset, offset + limit);
  const end = offset + page.length;
  return {
    total: matching.length,
    hiddenBaseline,
    offset,
    returned: page.length,
    findings: page.map(listed),
    ...(end < matching.length
      ? { nextCursor: encodeCursor({ snapshot: snapshotId, offset: end, filter: filterKey }) }
      : {}),
  };
}
