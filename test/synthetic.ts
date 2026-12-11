import { createHash } from 'node:crypto';
import { GRADE_GROUPS, groupGrade, overall, scoreCategory, toGrade } from '../src/grade.js';
import { CHECKS } from '../src/index.js';
import type { CategoryResult, Finding, Report, Severity } from '../src/types.js';

/** How many findings each category has. A category left out has none; `applicable: false` marks it as not used. */
export type Spec = Record<string, { critical?: number; warning?: number; applicable?: boolean }>;

/**
 * A report built from counts, for tests that need more findings than a real project can produce (the rules cap their
 * own findings). The scores, grades and counts come from the real grading functions, so the report is consistent.
 */
export function syntheticReport(spec: Spec): Report {
  const categories: CategoryResult[] = CHECKS.map((check) => {
    const s = spec[check.id] ?? {};
    const applicable = s.applicable ?? true;
    const findings: Finding[] = [];
    const add = (severity: Severity, n: number) => {
      for (let i = 0; i < n; i++) {
        const idx = findings.length;
        const file = `src/${check.id}/file${idx % 40}.ts`;
        const rule = `${check.id}-rule-${idx % 7}`;
        const hash = createHash('sha256').update(`${check.id}:${severity}:${idx}`).digest('hex');
        findings.push({
          id: rule,
          severity,
          title: `${check.id} ${severity} ${idx}`,
          why: 'A made-up finding.',
          fixPrompt: 'A made-up fix.',
          location: { file, line: idx + 1 },
          ref: hash.slice(0, 8),
          fingerprint: `${rule}|${file}|${hash.slice(8, 24)}`,
        });
      }
    };
    add('critical', s.critical ?? 0);
    add('warning', s.warning ?? 0);
    const out = { applicable, findings: applicable ? findings : [], passed: [], manual: [] };
    const score = applicable ? scoreCategory(out) : null;
    return {
      ...out,
      id: check.id,
      name: check.name,
      weight: check.weight,
      score,
      grade: score === null ? null : toGrade(score),
    };
  });
  const summary = overall(categories);
  return {
    tool: 'launch-doctor',
    version: '0.0.0-test',
    root: '/synthetic',
    projectName: 'synthetic',
    stack: [],
    filesScanned: 1,
    truncated: false,
    ignored: 0,
    unknownIgnoreIds: [],
    ...summary,
    grades: {
      security: groupGrade(categories, GRADE_GROUPS.security),
      launch: groupGrade(categories, GRADE_GROUPS.launch),
    },
    categories,
    generatedAt: '2026-12-05T00:00:00.000Z',
  };
}

export interface FindingSpec {
  category: string;
  id: string;
  severity?: Severity;
  file?: string;
  line?: number;
  subjects?: string[];
  baseline?: boolean;
}

/** A report with exactly these findings (refs and fingerprints are made up and unique), graded by the real functions. */
export function reportFromFindings(specs: FindingSpec[]): Report {
  const byCategory = new Map<string, Finding[]>();
  specs.forEach((s, i) => {
    const hash = createHash('sha256')
      .update(`spec:${i}:${s.id}:${s.file ?? ''}`)
      .digest('hex');
    const finding: Finding = {
      id: s.id,
      severity: s.severity ?? 'warning',
      title: `${s.id} finding ${i}`,
      why: 'A made-up finding.',
      fixPrompt: 'A made-up fix.',
      ...(s.file ? { location: { file: s.file, ...(s.line ? { line: s.line } : {}) } } : {}),
      ref: hash.slice(0, 8),
      fingerprint: `${s.id}|${s.file ?? ''}|${hash.slice(8, 24)}`,
      ...(s.subjects ? { subjects: s.subjects } : {}),
      ...(s.baseline ? { baseline: true } : {}),
    };
    byCategory.set(s.category, [...(byCategory.get(s.category) ?? []), finding]);
  });
  const categories: CategoryResult[] = CHECKS.map((check) => {
    const out = { applicable: true, findings: byCategory.get(check.id) ?? [], passed: [], manual: [] };
    const score = scoreCategory(out);
    return { ...out, id: check.id, name: check.name, weight: check.weight, score, grade: toGrade(score) };
  });
  const summary = overall(categories);
  return {
    tool: 'launch-doctor',
    version: '0.0.0-test',
    root: '/synthetic',
    projectName: 'synthetic',
    stack: [],
    filesScanned: 1,
    truncated: false,
    ignored: 0,
    unknownIgnoreIds: [],
    ...summary,
    grades: {
      security: groupGrade(categories, GRADE_GROUPS.security),
      launch: groupGrade(categories, GRADE_GROUPS.launch),
    },
    categories,
    generatedAt: '2026-12-05T00:00:00.000Z',
  };
}
