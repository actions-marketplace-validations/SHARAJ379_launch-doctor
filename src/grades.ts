import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './git.js';
import { CONFIG_FILE_MAX_BYTES } from './project.js';
import { entryKind, readRegularFile, writeRegularFile } from './safe-fs.js';
import type { Grade, Report } from './types.js';

/**
 * Grade history and the README badge (`--record`).
 *
 * Each recorded scan adds one line to .launchdoctor/grades.json (the date, grade, score, counts, the Launch Doctor
 * version and the commit), and redraws .launchdoctor/badge.svg. Both are meant to be committed, so the history and
 * the badge travel with the repository and nothing is sent anywhere. (history.ts is the git history secret scan.)
 */

export const STATE_DIR = '.launchdoctor';
export const GRADES_FILE = `${STATE_DIR}/grades.json`;
export const BADGE_FILE = `${STATE_DIR}/badge.svg`;
/** Older entries are dropped, so the file stays small however often it is recorded. */
export const MAX_GRADE_ENTRIES = 200;

export interface GradeEntry {
  /** When the scan ran (ISO 8601). */
  date: string;
  grade: Grade;
  score: number;
  critical: number;
  warning: number;
  manual: number;
  /** The Launch Doctor version that produced it: grades from different versions aren't always comparable. */
  version: string;
  /** The commit that was scanned (short hash), when the folder is a git repository. */
  commit?: string;
}

interface GradesFile {
  tool: 'launch-doctor';
  version: 1;
  entries: GradeEntry[];
}

const GRADES = new Set(['A', 'B', 'C', 'D', 'F']);
const count = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000;

/** The file is in a repository that may not be yours, so every field is checked and anything odd is dropped. */
function validEntry(e: unknown): GradeEntry | null {
  if (!e || typeof e !== 'object') return null;
  const r = e as Record<string, unknown>;
  if (typeof r.grade !== 'string' || !GRADES.has(r.grade)) return null;
  if (!count(r.score) || (r.score as number) > 100) return null;
  if (!count(r.critical) || !count(r.warning) || !count(r.manual)) return null;
  if (typeof r.date !== 'string' || r.date.length > 40 || Number.isNaN(Date.parse(r.date))) return null;
  if (typeof r.version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/.test(r.version))
    return null;
  if (r.commit !== undefined && (typeof r.commit !== 'string' || !/^[0-9a-f]{7,40}$/.test(r.commit))) return null;
  return {
    date: new Date(r.date).toISOString(),
    grade: r.grade as Grade,
    score: r.score as number,
    critical: r.critical as number,
    warning: r.warning as number,
    manual: r.manual as number,
    version: r.version,
    ...(r.commit ? { commit: r.commit as string } : {}),
  };
}

/** Recorded grades, oldest first. Empty when there is no file or it can't be read. */
export function loadGrades(root: string): GradeEntry[] {
  // Only a regular file in the project: a symlink or a FIFO counts as no history.
  const raw = readRegularFile(join(root, GRADES_FILE), CONFIG_FILE_MAX_BYTES);
  if (raw === null) return [];
  try {
    const data = JSON.parse(raw) as Partial<GradesFile>;
    if (!Array.isArray(data.entries)) return [];
    return data.entries
      .map(validEntry)
      .filter((e): e is GradeEntry => e !== null)
      .slice(-MAX_GRADE_ENTRIES);
  } catch {
    return [];
  }
}

export function entryFor(report: Report, commit?: string): GradeEntry {
  return {
    date: report.generatedAt,
    // Only a graded report is recorded.
    grade: report.grade!,
    score: report.score!,
    critical: report.counts.critical,
    warning: report.counts.warning,
    manual: report.counts.manual,
    version: report.version,
    ...(commit ? { commit } : {}),
  };
}

/** The short hash of HEAD, or undefined outside a git repository (or when git can't run safely there). */
export function headCommit(root: string): string | undefined {
  const out = git(root, ['rev-parse', '--short=12', 'HEAD'])?.trim();
  return out && /^[0-9a-f]{7,40}$/.test(out) ? out : undefined;
}

/** Make .launchdoctor/ if needed. A symlink or special file in its place is refused, like every file we write. */
function stateDir(root: string): string {
  const dir = join(root, STATE_DIR);
  const kind = entryKind(dir);
  if (kind === 'missing') mkdirSync(dir);
  else if (kind !== 'dir')
    throw new Error(`${STATE_DIR} is a link or a special file, not a folder, so nothing was written`);
  return dir;
}

/** Add `entry` to the history and redraw the badge. Returns the history, oldest first, with the new entry last. */
/** True when the grades file is there but is not a grades file (not JSON, or no list of entries). */
export function gradesFileDamaged(root: string): boolean {
  const raw = readRegularFile(join(root, GRADES_FILE), CONFIG_FILE_MAX_BYTES);
  if (raw === null) return false;
  try {
    return !Array.isArray((JSON.parse(raw) as Partial<GradesFile>).entries);
  } catch {
    return true;
  }
}

export const DAMAGED_GRADES_FILE = `${GRADES_FILE}.damaged`;

export function recordGrade(root: string, entry: GradeEntry): GradeEntry[] {
  // A damaged history is kept next to the new one, not overwritten without a word.
  if (gradesFileDamaged(root)) {
    const raw = readRegularFile(join(root, GRADES_FILE), CONFIG_FILE_MAX_BYTES);
    stateDir(root);
    if (raw !== null) writeRegularFile(join(root, DAMAGED_GRADES_FILE), raw);
  }
  const entries = [...loadGrades(root), entry].slice(-MAX_GRADE_ENTRIES);
  stateDir(root);
  const file: GradesFile = { tool: 'launch-doctor', version: 1, entries };
  writeRegularFile(join(root, GRADES_FILE), `${JSON.stringify(file, null, 2)}\n`);
  writeRegularFile(join(root, BADGE_FILE), renderBadge(entry.grade));
  return entries;
}

// ---------------------------------------------------------------------------
// The badge
// ---------------------------------------------------------------------------

const BADGE_COLORS: Record<Grade, string> = {
  A: '#1a7f37',
  B: '#4d7c0f',
  C: '#9a6700',
  D: '#c2410c',
  F: '#b91c1c',
};

/**
 * A small SVG in the usual "label | value" badge shape, drawn locally: no badge service is asked, so the README
 * shows the grade that was last recorded and committed. Every color has at least 4.5:1 contrast with white text.
 */
export function renderBadge(grade: Grade): string {
  const label = 'launch doctor';
  const labelWidth = 96;
  const valueWidth = 24;
  const width = labelWidth + valueWidth;
  const color = BADGE_COLORS[grade];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${label}: ${grade}">
  <title>${label}: ${grade}</title>
  <clipPath id="r"><rect width="${width}" height="20" rx="3"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${labelWidth}" height="20" fill="#444d56"/>
    <rect x="${labelWidth}" width="${valueWidth}" height="20" fill="${color}"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">
    <text x="${labelWidth / 2}" y="14">${label}</text>
    <text x="${labelWidth + valueWidth / 2}" y="14" font-weight="bold">${grade}</text>
  </g>
</svg>
`;
}

// ---------------------------------------------------------------------------
// Showing the history
// ---------------------------------------------------------------------------

/** "B (82) on 30 Nov 2026" for the line under the overall grade. */
export function describeEntry(e: GradeEntry): string {
  const day = new Date(e.date).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `${e.grade} (${e.score}) on ${day}`;
}

/** The table `launch-doctor grades` prints, newest first. */
export function renderGradeTable(entries: GradeEntry[], limit = 20): string {
  if (!entries.length) {
    return `\n  No grades recorded yet. Run "launch-doctor --record" to save one to ${GRADES_FILE}.\n\n`;
  }
  const shown = entries.slice(-limit).reverse();
  const lines = ['', '  Date         Grade  Score  Critical  Warnings  Commit        Version'];
  for (const e of shown) {
    lines.push(
      `  ${e.date.slice(0, 10)}   ${e.grade.padEnd(5)}  ${String(e.score).padStart(5)}  ${String(e.critical).padStart(8)}  ${String(e.warning).padStart(8)}  ${(e.commit ?? '-').padEnd(12)}  ${e.version}`,
    );
  }
  if (entries.length > shown.length) lines.push('', `  ${entries.length - shown.length} older entries not shown.`);
  return `${lines.join('\n')}\n\n`;
}
