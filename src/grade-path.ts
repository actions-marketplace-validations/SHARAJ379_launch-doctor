import { FIX_RULES } from './fix-plan-rules.js';
import { GRADE_GROUPS, groupGrade, overall, scoreCategory, toGrade, uncheckedSecurity } from './grade.js';
import type { CategoryResult, Finding, Grade, Report, Severity } from './types.js';

/**
 * What holds the grade down, and the smallest set of findings whose fix reaches each better grade. Every grade and
 * score comes from the real grading code (src/grade.ts: scoreCategory, overall, groupGrade), never from a copy of its
 * numbers, and each answer is checked against it on a copy of the report with those findings removed. A pure function
 * of a report. See docs/mcp-tools.md, section 4.4.
 */

export type GradeScope = 'overall' | 'security' | 'launch';

export interface GradeCap {
  reason: 'critical' | 'warning';
  count: number;
  /** Some of them (at most 10). */
  refs: string[];
  /** The best grade the project can have while any finding of this kind is left (asked from the grading code). */
  bestGradeWhileAny: Grade;
  /** True when this is what holds the grade down now: critical findings first, warnings only when there are none. */
  binding: boolean;
}

export interface GradeTarget {
  grade: Grade;
  fixes: number;
  /** The findings to fix: critical first, then the cheapest to fix (at most 50). */
  refs: string[];
  refsOmitted: number;
  resultingGrade: Grade;
  resultingScore: number;
  includes: { critical: number; warning: number; baseline: number };
}

export interface GradePath {
  scope: GradeScope;
  /** Null when no category of the scope applies to the project (so there is no grade). */
  current: { grade: Grade; score: number } | null;
  cappedBy: GradeCap[];
  targets: GradeTarget[];
  notes: string[];
}

const GRADES: Grade[] = ['F', 'D', 'C', 'B', 'A'];
const rank = (g: Grade) => GRADES.indexOf(g);
const MAX_REFS = 50;
const MAX_CAP_REFS = 10;
/** Kept warnings that are tried one by one when looking for the counts that change a category's score. */
const PROBE = 20;
const EFFORT_COST = { 'about 5 min': 1, 'about 30 min': 2, 'needs a decision': 3 } as const;

interface Scored {
  grade: Grade;
  score: number;
}

const inScope = (c: CategoryResult, scope: GradeScope) =>
  scope === 'overall' || (GRADE_GROUPS[scope] as readonly string[]).includes(c.id);

/** The grade of a list of categories, by the grading code itself. */
function evaluate(categories: CategoryResult[], scope: GradeScope): Scored | null {
  if (scope === 'overall') {
    const o = overall(categories);
    return { grade: o.grade, score: o.score };
  }
  const g = groupGrade(categories, GRADE_GROUPS[scope]);
  return g.grade === null || g.score === null ? null : { grade: g.grade, score: g.score };
}

const dummies = (severity: Severity, n: number): Finding[] =>
  Array.from({ length: n }, () => ({ severity }) as Finding);

/** The category with these findings, scored by the real scoreCategory. */
function withFindings(c: CategoryResult, findings: Finding[]): CategoryResult {
  if (!c.applicable) return { ...c, findings };
  const score = scoreCategory({ ...c, findings });
  return { ...c, findings, score, grade: toGrade(score) };
}

/** How hard a finding is to fix: its effort band, and more when only a person can do it. A rule with no row is a guess. */
function effortCost(f: Finding): number {
  const rule = Object.hasOwn(FIX_RULES, f.id) ? FIX_RULES[f.id] : undefined;
  return rule ? EFFORT_COST[rule.effort] + (rule.kind === 'needs a human' ? 3 : 0) : 4;
}

const byRef = (a: Finding, b: Finding) => ((a.ref ?? '') < (b.ref ?? '') ? -1 : (a.ref ?? '') > (b.ref ?? '') ? 1 : 0);

/** One thing that can be done to a category: remove its critical findings or not, and keep this many warnings. */
interface State {
  critKept: number;
  warnKept: number;
  cost: number;
  effort: number;
  score: number;
  /** Enough findings for the grading code to see that a critical finding or a warning is left. */
  presence: Finding[];
}

const CRIT = dummies('critical', 1);
const WARN = dummies('warning', 1);
const presenceOf = (crit: boolean, warn: boolean): Finding[] => [...(crit ? CRIT : []), ...(warn ? WARN : [])];

interface Variable {
  category: CategoryResult;
  critical: Finding[];
  /** Warnings, cheapest to fix first: the ones removed first. */
  warnings: Finding[];
  states: State[];
}

/**
 * The states of a category that matter. All critical findings are fixed or none are: a part of them changes no better
 * grade (test/grade-path.test.ts checks this against every set of fixes on small reports). For the warnings, only the
 * counts that change the category's score matter, found by asking scoreCategory, never from a rule written here.
 */
function variableOf(c: CategoryResult): Variable {
  const critical = c.findings.filter((f) => f.severity === 'critical');
  const warnings = c.findings
    .filter((f) => f.severity === 'warning')
    .sort((a, b) => effortCost(a) - effortCost(b) || byRef(a, b));
  const warnCosts = warnings.map(effortCost);
  const critEffort = critical.reduce((sum, f) => sum + effortCost(f), 0);
  const scoreOf = (crit: number, warn: number) =>
    scoreCategory({ ...c, findings: [...dummies('critical', crit), ...dummies('warning', warn)] });
  const states: State[] = [];
  for (const critKept of critical.length ? [0, critical.length] : [0]) {
    const probe = Math.min(warnings.length, PROBE);
    const probed = Array.from({ length: probe + 1 }, (_, k) => scoreOf(critKept, k));
    const counts: number[] = [];
    for (let k = 0; k <= probe; k++) if (k === probe || probed[k] !== probed[k + 1]) counts.push(k);
    if (warnings.length > probe) counts.push(warnings.length);
    for (const warnKept of counts) {
      const removed = warnings.length - warnKept;
      states.push({
        critKept,
        warnKept,
        cost: critical.length - critKept + removed,
        effort: (critKept === 0 ? critEffort : 0) + warnCosts.slice(0, removed).reduce((s, n) => s + n, 0),
        score: warnKept > probe ? scoreOf(critKept, warnKept) : probed[warnKept]!,
        presence: presenceOf(critKept > 0, warnKept > 0),
      });
    }
  }
  return { category: c, critical, warnings, states };
}

interface Entry {
  cost: number;
  effort: number;
  /** The state chosen for each variable category. */
  picks: number[];
  sum: number;
  /** 2 when a critical finding is left, 1 when a warning is left. */
  flags: number;
}

const better = (a: Entry, b: Entry): boolean => {
  if (a.cost !== b.cost) return a.cost < b.cost;
  if (a.effort !== b.effort) return a.effort < b.effort;
  for (let i = 0; i < a.picks.length; i++) if (a.picks[i] !== b.picks[i]) return (a.picks[i] ?? 0) < (b.picks[i] ?? 0);
  return false;
};

/** What the grade would be with only a critical finding (or a warning) left in an otherwise perfect project. */
function bestWhileAny(report: Report, scope: GradeScope, severity: Severity): Grade | null {
  const cats = report.categories.map((c) => (inScope(c, scope) ? withFindings(c, []) : c));
  const first = cats.findIndex((c) => inScope(c, scope) && c.applicable && c.score !== null);
  if (first < 0) return null;
  cats[first] = withFindings(cats[first]!, dummies(severity, 1));
  return evaluate(cats, scope)?.grade ?? null;
}

export function gradePath(report: Report, scope: GradeScope = 'overall'): GradePath {
  const notes: string[] = [];
  const current = report.ungraded ? null : evaluate(report.categories, scope);
  if (!current) {
    return {
      scope,
      current: null,
      cappedBy: [],
      targets: [],
      notes: [
        report.ungraded ? report.verdict : 'No category of this group applies to the project, so it has no grade.',
      ],
    };
  }
  const reported = scope === 'overall' ? { grade: report.grade, score: report.score } : report.grades?.[scope];
  if (reported && (reported.grade !== current.grade || reported.score !== current.score))
    notes.push(
      `The report says ${reported.grade} (${reported.score}) but the grading code gives ${current.grade} (${current.score}) for it; the second is used.`,
    );

  const scoped = report.categories.filter((c) => inScope(c, scope) && c.applicable);
  const all = scoped.flatMap((c) => c.findings);
  const caps: GradeCap[] = [];
  for (const severity of ['critical', 'warning'] as const) {
    const of = all.filter((f) => f.severity === severity);
    const best = of.length ? bestWhileAny(report, scope, severity) : null;
    if (best)
      caps.push({
        reason: severity,
        count: of.length,
        refs: of.slice(0, MAX_CAP_REFS).map((f) => f.ref ?? ''),
        bestGradeWhileAny: best,
        binding: false,
      });
  }
  const binding = caps.find((c) => c.reason === 'critical') ?? caps[0];
  if (binding) binding.binding = true;

  const variables = scoped.filter((c) => c.findings.length).map(variableOf);
  const varIndex = new Map(variables.map((v, i) => [v.category.id, i]));

  // The cheapest way to each total: a small dynamic programme over the categories that have findings.
  let table = new Map<string, Entry>([['0|0', { cost: 0, effort: 0, picks: [], sum: 0, flags: 0 }]]);
  for (const v of variables) {
    const next = new Map<string, Entry>();
    for (const e of table.values()) {
      v.states.forEach((s, si) => {
        const flags = e.flags | (s.critKept > 0 ? 2 : 0) | (s.warnKept > 0 ? 1 : 0);
        const entry: Entry = {
          cost: e.cost + s.cost,
          effort: e.effort + s.effort,
          picks: [...e.picks, si],
          sum: e.sum + v.category.weight * s.score,
          flags,
        };
        const key = `${entry.sum}|${flags}`;
        const old = next.get(key);
        if (!old || better(entry, old)) next.set(key, entry);
      });
    }
    table = next;
  }

  // What the grading code says for each of them.
  const graded = [...table.values()].map((e) => {
    const cats = report.categories.map((c) => {
      const i = varIndex.get(c.id);
      if (i === undefined) return c;
      const s = variables[i]!.states[e.picks[i]!]!;
      return { ...c, findings: s.presence, score: s.score, grade: toGrade(s.score) };
    });
    return { entry: e, result: evaluate(cats, scope)! };
  });

  const targets: GradeTarget[] = [];
  for (const target of GRADES.filter((g) => rank(g) > rank(current.grade))) {
    const feasible = graded.filter((g) => rank(g.result.grade) >= rank(target));
    if (!feasible.length) continue;
    const best = feasible.reduce((a, b) => {
      if (a.entry.cost !== b.entry.cost) return a.entry.cost < b.entry.cost ? a : b;
      if (a.result.score !== b.result.score) return a.result.score > b.result.score ? a : b;
      return better(a.entry, b.entry) ? a : b;
    });
    const removed = new Set<Finding>();
    best.entry.picks.forEach((si, i) => {
      const v = variables[i]!;
      const s = v.states[si]!;
      if (s.critKept === 0) for (const f of v.critical) removed.add(f);
      for (const f of v.warnings.slice(0, v.warnings.length - s.warnKept)) removed.add(f);
    });
    // The check that matters: the real grading code, on the real report without these findings.
    const after = report.categories.map((c) =>
      inScope(c, scope)
        ? withFindings(
            c,
            c.findings.filter((f) => !removed.has(f)),
          )
        : c,
    );
    const verified = evaluate(after, scope);
    if (
      !verified ||
      verified.grade !== best.result.grade ||
      verified.score !== best.result.score ||
      rank(verified.grade) < rank(target)
    ) {
      notes.push(`Could not confirm a set of fixes for ${target} with the grading code, so none is offered.`);
      continue;
    }
    const chosen = [...removed].sort(
      (a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || effortCost(a) - effortCost(b) || byRef(a, b),
    );
    targets.push({
      grade: target,
      fixes: chosen.length,
      refs: chosen.slice(0, MAX_REFS).map((f) => f.ref ?? ''),
      refsOmitted: Math.max(0, chosen.length - MAX_REFS),
      resultingGrade: verified.grade,
      resultingScore: verified.score,
      includes: {
        critical: chosen.filter((f) => f.severity === 'critical').length,
        warning: chosen.filter((f) => f.severity === 'warning').length,
        baseline: chosen.filter((f) => f.baseline).length,
      },
    });
  }

  const unchecked = uncheckedSecurity(scoped);
  if (unchecked.length)
    notes.push(
      `No A is possible while the Supabase, Firebase or Appwrite access rules are not checked: the best grade until then is a B, whatever is fixed.`,
    );
  if (current.grade === 'A') notes.push('The grade is already an A: there is nothing left to fix for it.');
  if (all.some((f) => f.baseline))
    notes.push(
      'Findings accepted in .launchdoctor-baseline.json still count toward the grade, so they are included here.',
    );
  notes.push(
    'Some rules show at most a fixed number of findings (for example 10 hard-coded keys), so fixing the listed ones can reveal more: the real grade follows the next scan.',
    'This is the grade of a scan that makes no network requests; the command-line tool can add email DNS findings.',
  );
  return { scope, current, cappedBy: caps, targets, notes };
}

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, warning: 1 };
