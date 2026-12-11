import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type GradeScope, gradePath } from '../src/core.js';
import { FIX_RULES } from '../src/fix-plan-rules.js';
import { GRADE_GROUPS, groupGrade, overall, scoreCategory, toGrade } from '../src/grade.js';
import { resetLedgers } from '../src/ledger.js';
import { callTool } from '../src/mcp.js';
import type { CategoryResult, Grade, Report } from '../src/types.js';
import { makeProject } from './helpers.js';
import { type Spec, syntheticReport } from './synthetic.js';

const KEY = `${'sk_'}${'live_'}Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd`;
const GRADES: Grade[] = ['F', 'D', 'C', 'B', 'A'];
const rank = (g: Grade) => GRADES.indexOf(g);
const SCOPES: GradeScope[] = ['overall', 'security', 'launch'];
const CATEGORIES = [
  'secrets',
  'database',
  'access',
  'payments',
  'costs',
  'email',
  'monitoring',
  'legal',
  'first-impressions',
];
const text = (r: { content: { text: string }[] }) => r.content[0]!.text;
// biome-ignore lint/suspicious/noExplicitAny: the shape of each result is asserted by the test
const data = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent as Record<string, any>;

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The grade of a report without some findings, from the real grading functions, written here on its own so it does
 * not share any code with src/grade-path.ts.
 */
function gradeWithout(report: Report, removed: Set<string>, scope: GradeScope): { grade: Grade; score: number } | null {
  const categories: CategoryResult[] = report.categories.map((c) => {
    const findings = c.findings.filter((f) => !removed.has(f.ref ?? ''));
    if (!c.applicable) return { ...c, findings };
    const score = scoreCategory({ ...c, findings });
    return { ...c, findings, score, grade: toGrade(score) };
  });
  if (scope === 'overall') {
    const o = overall(categories);
    return { grade: o.grade, score: o.score };
  }
  const g = groupGrade(categories, GRADE_GROUPS[scope]);
  return g.grade === null || g.score === null ? null : { grade: g.grade, score: g.score };
}

function randomSpec(r: () => number, maxCritical: number, maxWarning: number, categories = CATEGORIES): Spec {
  const spec: Spec = {};
  for (const c of categories)
    spec[c] = { critical: Math.floor(r() * (maxCritical + 1)), warning: Math.floor(r() * (maxWarning + 1)) };
  return spec;
}

test('every answer equals what the real grading functions say for the report without those findings', () => {
  const r = prng(11);
  let checked = 0;
  for (let i = 0; i < 80; i++) {
    const report = syntheticReport(randomSpec(r, 1, 4));
    for (const scope of SCOPES) {
      const path = gradePath(report, scope);
      assert.deepEqual(path.current, gradeWithout(report, new Set(), scope), `current, scope ${scope}`);
      let before = 0;
      for (const t of path.targets) {
        assert.equal(t.refsOmitted, 0);
        assert.equal(t.fixes, t.refs.length);
        assert.equal(new Set(t.refs).size, t.refs.length);
        assert.deepEqual(gradeWithout(report, new Set(t.refs), scope), {
          grade: t.resultingGrade,
          score: t.resultingScore,
        });
        assert.ok(rank(t.resultingGrade) >= rank(t.grade), 'the grade is reached');
        assert.ok(rank(t.grade) > rank(path.current!.grade), 'only better grades are offered');
        assert.ok(t.fixes >= before, 'a better grade never needs fewer fixes');
        assert.equal(t.includes.critical + t.includes.warning, t.fixes);
        before = t.fixes;
        checked++;
      }
    }
  }
  assert.ok(checked > 150, `only ${checked} targets were checked`);
});

test('no smaller set of fixes reaches a grade: checked against every set of fixes on small reports', () => {
  const r = prng(23);
  let compared = 0;
  for (let i = 0; i < 24; i++) {
    const categories = ['secrets', 'access', 'legal', 'email'].filter(() => r() < 0.75);
    const spec = randomSpec(r, 2, 4, categories);
    const report = syntheticReport(spec);
    const refs = report.categories.flatMap((c) => c.findings.map((f) => f.ref!));
    if (refs.length > 10) continue;
    for (const scope of SCOPES) {
      const path = gradePath(report, scope);
      // The fewest fixes for each grade, from the grade of every subset of the findings.
      const fewest = new Map<Grade, number>();
      for (let mask = 0; mask < 1 << refs.length; mask++) {
        const removed = new Set(refs.filter((_, bit) => mask & (1 << bit)));
        const result = gradeWithout(report, removed, scope);
        if (!result) continue;
        for (const g of GRADES)
          if (rank(g) <= rank(result.grade)) fewest.set(g, Math.min(fewest.get(g) ?? 99, removed.size));
      }
      for (const g of GRADES.filter((x) => path.current && rank(x) > rank(path.current.grade))) {
        const offered = path.targets.find((t) => t.grade === g);
        assert.ok(offered, `${scope}: ${g} is reachable but not offered (${JSON.stringify(spec)})`);
        assert.equal(offered.fixes, fewest.get(g), `${scope}: the fewest fixes for ${g} (${JSON.stringify(spec)})`);
        compared++;
      }
    }
  }
  assert.ok(compared > 40, `only ${compared} targets were compared`);
});

test('one critical finding and nothing else: fixing it is the whole way, and it is what holds the grade at F', () => {
  const path = gradePath(syntheticReport({ secrets: { critical: 1 } }));
  assert.deepEqual(path.current?.grade, 'F');
  assert.deepEqual(
    path.targets.map((t) => [t.grade, t.fixes, t.resultingGrade]),
    [
      ['D', 1, 'A'],
      ['C', 1, 'A'],
      ['B', 1, 'A'],
      ['A', 1, 'A'],
    ],
  );
  assert.equal(path.cappedBy.length, 1);
  assert.deepEqual(
    [path.cappedBy[0]!.reason, path.cappedBy[0]!.count, path.cappedBy[0]!.binding, path.cappedBy[0]!.bestGradeWhileAny],
    ['critical', 1, true, 'F'],
  );
});

test('warnings only: any warning keeps the grade from an A, and removing a few from a crowded category gains nothing', () => {
  const crowded = gradePath(syntheticReport({ legal: { warning: 6 } }));
  assert.equal(crowded.cappedBy.length, 1);
  assert.deepEqual(
    [crowded.cappedBy[0]!.reason, crowded.cappedBy[0]!.binding, crowded.cappedBy[0]!.bestGradeWhileAny],
    ['warning', true, 'B'],
  );
  assert.ok(crowded.targets.length > 0);
  assert.ok(
    crowded.targets.every((t) => t.fixes >= 3),
    'fixing one or two of six warnings changes no score',
  );
  const a = crowded.targets.find((t) => t.grade === 'A')!;
  assert.equal(a.fixes, 6);
  assert.equal(a.resultingScore, 100);
});

test('criticals and warnings: both are named, the critical ones are what is binding', () => {
  const path = gradePath(syntheticReport({ secrets: { critical: 2, warning: 3 }, legal: { warning: 2 } }));
  assert.deepEqual(
    path.cappedBy.map((c) => [c.reason, c.count, c.binding]),
    [
      ['critical', 2, true],
      ['warning', 5, false],
    ],
  );
  assert.equal(path.cappedBy[0]!.refs.length, 2);
  const d = path.targets.find((t) => t.grade === 'D')!;
  assert.equal(d.includes.critical, 2, 'every better grade needs every critical finding fixed');
  assert.equal(d.fixes, 2);
});

test('an A needs nothing; a group with no applicable category has no grade; scopes use the group grades', () => {
  const clean = gradePath(syntheticReport({}));
  assert.deepEqual([clean.current?.grade, clean.targets.length], ['A', 0]);
  assert.match(clean.notes.join(' '), /already an A/);

  const report = syntheticReport({ legal: { critical: 1 }, secrets: { warning: 2 } });
  for (const scope of ['security', 'launch'] as const) {
    assert.equal(gradePath(report, scope).current?.grade, report.grades![scope].grade, scope);
    assert.equal(gradePath(report, scope).current?.score, report.grades![scope].score, scope);
  }
  assert.equal(
    gradePath(report, 'security').cappedBy.some((c) => c.reason === 'critical'),
    false,
    'the critical finding is in the launch group',
  );
  const none = syntheticReport({
    secrets: { applicable: false },
    database: { applicable: false },
    access: { applicable: false },
    payments: { applicable: false },
    costs: { applicable: false },
  });
  const noGrade = gradePath(none, 'security');
  assert.equal(noGrade.current, null);
  assert.deepEqual(noGrade.targets, []);
  assert.match(noGrade.notes[0]!, /No category of this group applies/);
});

test('findings in the baseline are included, and said to be', () => {
  const report = syntheticReport({ secrets: { critical: 2, warning: 1 } });
  for (const f of report.categories.find((c) => c.id === 'secrets')!.findings.slice(0, 2)) f.baseline = true;
  const path = gradePath(report);
  const top = path.targets.at(-1)!;
  assert.equal(top.includes.baseline, 2);
  assert.match(path.notes.join(' '), /accepted in \.launchdoctor-baseline\.json still count toward the grade/);
});

test('when several sets of fixes give the same grade, the cheaper ones to do come first, and the answer never changes', () => {
  const ids = [
    'no-privacy-policy',
    'default-title',
    'no-description',
    'email-dkim',
    'default-favicon',
    'stripe-no-webhook',
    'api-write-no-auth',
  ];
  const cost = (id: string) => {
    const rule = FIX_RULES[id]!;
    return (
      { 'about 5 min': 1, 'about 30 min': 2, 'needs a decision': 3 }[rule.effort] +
      (rule.kind === 'needs a human' ? 3 : 0)
    );
  };
  const r = prng(5);
  let partial = 0;
  for (let i = 0; i < 40; i++) {
    const report = syntheticReport(randomSpec(r, 0, 5, ['secrets', 'database', 'access', 'payments', 'costs']));
    let n = 0;
    for (const c of report.categories) for (const f of c.findings) f.id = ids[n++ % ids.length]!;
    const path = gradePath(report);
    assert.deepEqual(gradePath(report), path, 'the same report always gives the same answer');
    for (const t of path.targets) {
      for (const c of report.categories) {
        const removed = c.findings.filter((f) => t.refs.includes(f.ref!));
        if (!removed.length || removed.length === c.findings.length) continue;
        partial++;
        const kept = c.findings.filter((f) => !t.refs.includes(f.ref!));
        const worstRemoved = Math.max(...removed.map((f) => cost(f.id)));
        const bestKept = Math.min(...kept.map((f) => cost(f.id)));
        assert.ok(
          worstRemoved <= bestKept,
          `${c.id}: a finding that costs ${bestKept} was kept while one that costs ${worstRemoved} was fixed`,
        );
      }
    }
  }
  assert.ok(partial > 10, `only ${partial} partial fixes were seen`);
});

test('grade_path: a real project, every scope, and plain errors', async () => {
  resetLedgers();
  const dir = makeProject({
    'package.json': '{"name":"gp-app","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
    'src/pay.ts': `export const k = "${KEY}";\n`,
    'index.html': '<title>Vite + React</title>',
  });
  const scanned = await callTool('scan_project', {}, dir);
  const r = await callTool('grade_path', {}, dir);
  assert.notEqual(r.isError, true, text(r));
  const d = data(r);
  assert.equal(d.scope, 'overall');
  assert.equal(d.current.grade, scanned.structuredContent?.grade);
  assert.equal(d.current.score, scanned.structuredContent?.score);
  assert.equal(d.cappedBy[0].reason, 'critical');
  assert.equal(d.cappedBy[0].binding, true);
  assert.equal(d.targets[0].grade, 'D');
  assert.equal(d.targets[0].fixes, 1, 'the one critical finding');
  const ids = (scanned.structuredContent as { findings: { id: string }[] }).findings.map((f) => f.id);
  assert.ok(d.targets.every((t: { refs: string[] }) => t.refs.every((x) => ids.includes(x))));
  assert.match(text(r), /^Grade path \(overall\) for gp-app: F \(\d+\/100\)\./);
  assert.match(text(r), /\nHolding the grade down: 1 critical finding; the best grade while any is left is F\./);
  assert.match(text(r), /\nTo reach D: fix 1 finding \(1 critical, 0 warning\), giving [A-D] \(\d+\/100\)\./);
  assert.ok(!text(r).includes(KEY) && !JSON.stringify(d).includes(KEY));
  for (const scope of ['security', 'launch']) {
    const s = await callTool('grade_path', { scope }, dir);
    assert.equal(data(s).scope, scope);
    assert.equal(
      data(s).current.grade,
      (scanned.structuredContent as { grades: Record<string, { grade: string }> }).grades[scope]!.grade,
    );
  }
  const bad = await callTool('grade_path', { scope: 'everything' }, dir);
  assert.equal(bad.isError, true);
  assert.match(text(bad), /"scope" must be one of: overall, security, launch\./);
  assert.match(text(await callTool('grade_path', { path: '..' }, dir)), /outside the project folder/);
  const empty = await callTool('grade_path', {}, makeProject({}));
  assert.match(text(empty), /^No project files found in /);
});

test('grade_path with 5,000 findings: the answer is small and quick, and a full fix is the whole list', async () => {
  resetLedgers();
  const dir = makeProject({ 'package.json': '{"name":"x"}' });
  const per = { critical: 280, warning: 280 };
  const big = syntheticReport(Object.fromEntries(CATEGORIES.map((c) => [c, per])));
  const started = Date.now();
  const r = await callTool('grade_path', {}, dir, { scan: async () => big });
  assert.notEqual(r.isError, true, text(r));
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  assert.ok(JSON.stringify(r).length <= 75_000, `the whole result is ${JSON.stringify(r).length} characters`);
  const a = data(r).targets.find((t: { grade: string }) => t.grade === 'A');
  assert.equal(a.fixes, 5040);
  assert.equal(a.refs.length, 50);
  assert.equal(a.refsOmitted, 4990);
  const d = data(r).targets.find((t: { grade: string }) => t.grade === 'D');
  assert.equal(d.fixes, 2520, 'every critical finding, and nothing else');
});
