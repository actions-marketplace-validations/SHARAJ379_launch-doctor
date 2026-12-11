import type { BaselineEntryInfo } from './baseline.js';
import { orderedFindings } from './fixes.js';
import type { GradeEntry } from './grades.js';
import { CHECKS } from './index.js';
import type { CategoryResult, Finding, Grade, Report, Severity } from './types.js';

/**
 * What changed between two states of a project: the first scan this server made, or what the project itself recorded,
 * and a scan made now. New, fixed and unchanged findings, and findings that are gone only because their check did not
 * run (those are not counted as fixed). A pure function of reports and of what the project recorded. See
 * docs/mcp-tools.md, section 4.6.
 */

export type CompareSince = 'session' | 'recorded';

export interface CompareItem {
  /** The finding id, for a finding of a scan made in this session. */
  id?: string;
  rule: string;
  severity?: Severity;
  title?: string;
  file?: string;
  line?: number;
}

export interface CompareState {
  grade: Grade | null;
  score: number | null;
  counts: { critical: number; warning: number; manual: number };
}

export interface CompareBase extends CompareState {
  kind: 'first_scan' | 'recorded';
  at: string;
  /** Where it comes from. */
  source: string;
  version?: string;
  commit?: string;
}

export interface CompareResult {
  since: CompareSince;
  status: 'compared' | 'nothing_to_compare' | 'nothing_recorded';
  /** The state to compare with: the first scan, or the newest entry of .launchdoctor/grades.json. */
  base?: CompareBase;
  now: CompareState;
  /** now minus base. */
  change?: { score: number; critical: number; warning: number };
  /** Findings in .launchdoctor-baseline.json: how many entries it has. */
  baseline?: { entries: number };
  /** Files read, for since "recorded". */
  sources?: string[];
  new?: CompareItem[];
  newTotal?: number;
  fixed?: CompareItem[];
  fixedTotal?: number;
  unchanged?: number;
  /** Findings that are gone because their check did not run in the new scan: not counted as fixed. */
  notChecked?: { reason: string; count: number }[];
  notes: string[];
}

const cut = (text: string, max = 160) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

/** No change is reported when either side has no grade. */
const scoreChange = (now: number | null, before: number | null): number =>
  now === null || before === null ? 0 : now - before;

const stateOf = (r: Report): CompareState => ({
  grade: r.grade,
  score: r.score,
  counts: { critical: r.counts.critical, warning: r.counts.warning, manual: r.counts.manual },
});

function itemOf(f: Finding): CompareItem {
  return {
    id: f.ref ?? '',
    rule: f.id,
    severity: f.severity,
    title: cut(f.display?.title ?? f.title),
    ...(f.location?.file ? { file: f.location.file } : {}),
    ...(f.location?.line ? { line: f.location.line } : {}),
  };
}

/** Why a category did not run, or null when it did. */
function notRunReason(category: CategoryResult | undefined): string | null {
  if (!category) return 'its check is not in the new scan';
  if (category.skipped) return `the ${category.name} check was left out`;
  if (category.note?.startsWith('This check crashed')) return `the ${category.name} check failed`;
  if (!category.applicable) return `the ${category.name} check no longer applies to this project`;
  return null;
}

function addNotChecked(into: Map<string, number>, reason: string): void {
  into.set(reason, (into.get(reason) ?? 0) + 1);
}

/** The state of a session that has no scan to compare with yet. */
export function sessionStart(now: Report): CompareResult {
  return {
    since: 'session',
    status: 'nothing_to_compare',
    now: stateOf(now),
    notes: [
      'No earlier scan in this session: this scan is now the starting point. Call compare again after you have changed something.',
    ],
  };
}

/** The first scan this server made against a new one. Findings are matched by id, so a line that moved is unchanged. */
export function compareScans(first: Report, now: Report, limit: number): CompareResult {
  const nowRefs = new Set(orderedFindings(now).map((f) => f.ref));
  const baseRefs = new Set(orderedFindings(first).map((f) => f.ref));
  const categoryOfBase = new Map<Finding, CategoryResult>();
  for (const c of first.categories) for (const f of c.findings) categoryOfBase.set(f, c);
  const fixed: Finding[] = [];
  const notChecked = new Map<string, number>();
  for (const f of orderedFindings(first)) {
    if (nowRefs.has(f.ref)) continue;
    const reason = notRunReason(now.categories.find((c) => c.id === categoryOfBase.get(f)?.id));
    if (reason) addNotChecked(notChecked, reason);
    else fixed.push(f);
  }
  const added = orderedFindings(now).filter((f) => !baseRefs.has(f.ref));
  const base: CompareBase = {
    kind: 'first_scan',
    at: first.generatedAt,
    source: 'the first scan this server made for this folder',
    version: first.version,
    ...stateOf(first),
  };
  const notes = notChecked.size
    ? ['Findings whose check did not run in the new scan are not counted as fixed: they are listed under notChecked.']
    : [];
  return {
    since: 'session',
    status: 'compared',
    base,
    now: stateOf(now),
    change: {
      score: scoreChange(now.score, first.score),
      critical: now.counts.critical - first.counts.critical,
      warning: now.counts.warning - first.counts.warning,
    },
    new: added.slice(0, limit).map(itemOf),
    newTotal: added.length,
    fixed: fixed.slice(0, limit).map(itemOf),
    fixedTotal: fixed.length,
    unchanged: orderedFindings(now).length - added.length,
    ...(notChecked.size ? { notChecked: [...notChecked].map(([reason, count]) => ({ reason, count })) } : {}),
    notes,
  };
}

/**
 * A scan made now against what the project recorded. .launchdoctor/grades.json holds only the grade, score and counts
 * of earlier scans (no findings), so it gives the change in grade and counts; the findings that are new, fixed or
 * unchanged can only be told against .launchdoctor-baseline.json, which stores their fingerprints.
 */
export function compareRecorded(
  entry: GradeEntry | undefined,
  baseline: BaselineEntryInfo[] | null,
  now: Report,
  limit: number,
): CompareResult {
  const nowState = stateOf(now);
  if (!entry && !baseline) {
    return {
      since: 'recorded',
      status: 'nothing_recorded',
      now: nowState,
      notes: [
        'Nothing is recorded for this project: there is no .launchdoctor/grades.json and no .launchdoctor-baseline.json. Run "launch-doctor --record" and "launch-doctor --update-baseline" first, or use since: "session".',
      ],
    };
  }
  const notes: string[] = [];
  const sources: string[] = [];
  let base: CompareBase | undefined;
  let change: CompareResult['change'];
  if (entry) {
    sources.push('.launchdoctor/grades.json');
    base = {
      kind: 'recorded',
      at: entry.date,
      grade: entry.grade,
      score: entry.score,
      counts: { critical: entry.critical, warning: entry.warning, manual: entry.manual },
      source: '.launchdoctor/grades.json (the newest entry)',
      version: entry.version,
      ...(entry.commit ? { commit: entry.commit } : {}),
    };
    change = {
      score: scoreChange(now.score, entry.score),
      critical: now.counts.critical - entry.critical,
      warning: now.counts.warning - entry.warning,
    };
    if (entry.version !== now.version)
      notes.push(
        `The recorded grade is from Launch Doctor ${entry.version}; this is ${now.version}. Grades from different versions are not always comparable.`,
      );
    notes.push(
      'A recorded entry may come from a command-line run that also made the email DNS lookups, which this scan does not make, so the counts can differ by those findings.',
    );
  }
  const result: CompareResult = { since: 'recorded', status: 'compared', now: nowState, notes };
  if (base) result.base = base;
  if (change) result.change = change;
  if (baseline) {
    sources.push('.launchdoctor-baseline.json');
    const accepted = new Set(baseline.map((b) => b.fingerprint));
    const list = orderedFindings(now);
    const nowFingerprints = new Set(list.map((f) => f.fingerprint));
    const added = list.filter((f) => !f.fingerprint || !accepted.has(f.fingerprint));
    const categoryOfRule = new Map(CHECKS.flatMap((c) => c.ids.map((id) => [id, c.id] as const)));
    const gone: BaselineEntryInfo[] = [];
    const notChecked = new Map<string, number>();
    for (const b of baseline) {
      if (nowFingerprints.has(b.fingerprint)) continue;
      const reason = notRunReason(now.categories.find((c) => c.id === categoryOfRule.get(b.id)));
      if (reason) addNotChecked(notChecked, reason);
      else gone.push(b);
    }
    result.baseline = { entries: baseline.length };
    result.new = added.slice(0, limit).map(itemOf);
    result.newTotal = added.length;
    result.fixed = gone.slice(0, limit).map((b) => ({ rule: b.id, ...(b.file ? { file: b.file } : {}) }));
    result.fixedTotal = gone.length;
    result.unchanged = list.length - added.length;
    if (notChecked.size) {
      result.notChecked = [...notChecked].map(([reason, count]) => ({ reason, count }));
      notes.push(
        'Findings whose check did not run in the new scan are not counted as fixed: they are listed under notChecked.',
      );
    }
  } else {
    notes.push(
      'The recorded grades hold only the grade, the score and the counts, not the findings, so which findings are new, fixed or unchanged cannot be told. Run "launch-doctor --update-baseline" to save the findings.',
    );
  }
  result.sources = sources;
  return result;
}
