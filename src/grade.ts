import type { CategoryResult, CheckOutput, Finding, Grade, GroupGrade, Report, Severity } from './types.js';
import { plural } from './util.js';

const CRITICAL_COST = 50;
const WARNING_COST = 15;
/** Highest score allowed when there is any critical issue: always an F. */
const CRITICAL_CAP = 39;

export function scoreCategory(out: CheckOutput): number {
  const critical = out.findings.filter((f) => f.severity === 'critical').length;
  const warning = out.findings.filter((f) => f.severity === 'warning').length;
  const score = Math.max(0, 100 - CRITICAL_COST * critical - WARNING_COST * warning);
  // Any critical problem is an F. Without one, lots of small issues bottom out at D.
  return critical > 0 ? Math.min(score, CRITICAL_CAP) : Math.max(score, 40);
}

export function toGrade(score: number): Grade {
  if (score >= 90) return 'A';
  if (score >= 75) return 'B';
  if (score >= 60) return 'C';
  if (score >= 40) return 'D';
  return 'F';
}

/** The verdict when nothing was found: a statement about this scan, not about the app. */
export const CLEAN_VERDICT = 'Nice work: no problems found in what this scan checked';

/** The verdict for a folder with next to no code: finding nothing there means nothing. */
export const TOO_LITTLE_VERDICT = 'Too little code here to judge: finding no problems does not mean the app is ready';

/** "B (82/100)", or "not graded" when there is no grade. */
export const gradeAndScore = (state: { grade: string | null; score: number | null }): string =>
  state.grade === null || state.score === null ? 'not graded' : `${state.grade} (${state.score}/100)`;

/** The overall grade as shown: "-" when the scan had too little to grade. */
export const gradeText = (report: Pick<Report, 'grade' | 'ungraded'>): string =>
  report.ungraded ? '-' : (report.grade ?? '-');

/**
 * The verdict with warnings and no critical issue. An A needs every warning fixed, so that is the number. `grades`
 * are the grades shown with it: "Almost ready" is only for a B, so one C or D among them reads "Getting there".
 */
export function warningsVerdict(
  warnings: number,
  grades: (Grade | null | undefined)[],
  categories: readonly CategoryResult[] = [],
): string {
  const lead = grades.some((g) => g === 'C' || g === 'D') ? 'Getting there' : 'Almost ready';
  // With access rules that could not be checked, fixing the warnings leads to a B, so no A is promised.
  const promise = uncheckedSecurity(categories).length ? '' : ' to get an A';
  return `${lead}: fix ${plural(warnings, 'thing')}${promise}`;
}

/** Checklist items that mean the database's access rules were not in the files, whatever else the check could verify. */
export const RULES_NOT_SEEN: ReadonlySet<string> = new Set([
  'supabase-rls-dashboard',
  'firebase-rules-console',
  'appwrite-permissions-console',
]);

/** Set as the database category's `note` by the scan, so hiding the checklist item does not lift the cap. */
export const RULES_NOT_SEEN_NOTE = 'The Supabase, Firebase or Appwrite access rules could not be checked';

/**
 * The categories that cap the grade at a B: a Supabase, Firebase or Appwrite database whose access rules are not in
 * the files, so the checks we have for them could not run. Any other category that was not checked (including a
 * database we have no access-rule checks for) is named in the report and does not cap the grade.
 */
export function uncheckedSecurity(categories: readonly CategoryResult[]): CategoryResult[] {
  return categories.filter(
    (c) =>
      c.id === 'database' &&
      !c.skipped &&
      (c.note === RULES_NOT_SEEN_NOTE || c.manual.some((m) => RULES_NOT_SEEN.has(m.id))),
  );
}

/** The score of a list of categories and the counts behind it. */
function tally(categories: CategoryResult[]) {
  const scored = categories.filter((c) => c.applicable && c.score !== null);
  const totalWeight = scored.reduce((sum, c) => sum + c.weight, 0);
  let score = totalWeight
    ? Math.round(scored.reduce((sum, c) => sum + (c.score ?? 0) * c.weight, 0) / totalWeight)
    : 100;

  const all = categories.flatMap((c) => c.findings);
  const critical = all.filter((f) => f.severity === 'critical').length;
  const warning = all.filter((f) => f.severity === 'warning').length;
  const manual = categories.reduce((sum, c) => sum + c.manual.length, 0);

  // Any critical issue means "not ready" (an F), whatever the average says.
  // An A means nothing left to fix.
  if (critical > 0) score = Math.min(score, CRITICAL_CAP);
  else if (warning > 0 || uncheckedSecurity(categories).length) score = Math.min(score, 89);

  return { score, grade: toGrade(score), counts: { critical, warning, manual, baseline: 0 } };
}

export function overall(categories: CategoryResult[]) {
  const { score, grade, counts } = tally(categories);
  // A live-site scan has neither of the two groups, so there the overall grade decides.
  const groups = Object.values(GRADE_GROUPS).map((ids) => groupGrade(categories, ids).grade);

  const verdict =
    counts.critical > 0
      ? `Not ready to launch: fix ${plural(counts.critical, 'critical issue')} first`
      : counts.warning > 0
        ? warningsVerdict(counts.warning, [grade, ...groups], categories)
        : CLEAN_VERDICT;

  return { score, grade, verdict, counts };
}

/** The two headline grades: the categories each one covers. */
export const GRADE_GROUPS = {
  security: ['secrets', 'database', 'access', 'payments', 'costs', 'dependencies'],
  launch: ['email', 'monitoring', 'legal', 'first-impressions'],
} as const;

/** One group's grade, with the same rules as the overall grade. Null when none of its categories applied. */
export function groupGrade(categories: CategoryResult[], ids: readonly string[]): GroupGrade {
  const group = categories.filter((c) => ids.includes(c.id));
  if (!group.some((c) => c.applicable && c.score !== null)) return { score: null, grade: null };
  const { score, grade } = tally(group);
  return { score, grade };
}

/** New findings at or above a severity level: the ones that should fail a CI run. Baseline findings don't count. */
export function failingFindings(report: Report, failOn: Severity): Finding[] {
  return report.categories
    .flatMap((c) => c.findings)
    .filter((f) => !f.baseline && (f.severity === 'critical' || failOn === 'warning'));
}
