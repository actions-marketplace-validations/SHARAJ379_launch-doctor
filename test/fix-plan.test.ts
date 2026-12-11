import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixPlan } from '../src/core.js';
import { FIX_RULES } from '../src/fix-plan-rules.js';
import { CHECKS, runDoctor } from '../src/index.js';
import { resetLedgers } from '../src/ledger.js';
import { callTool } from '../src/mcp.js';
import { makeProject } from './helpers.js';
import { reportFromFindings, syntheticReport } from './synthetic.js';

const opts = { offline: true, useGit: false } as const;
const KEY = `${'sk_'}${'live_'}Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd`;
const text = (r: { content: { text: string }[] }) => r.content[0]!.text;
// biome-ignore lint/suspicious/noExplicitAny: the shape of each result is asserted by the test
const data = (r: { structuredContent?: Record<string, unknown> }) => r.structuredContent as Record<string, any>;

test('every finding and checklist id has a rule in the fix-plan table, and nothing else does', () => {
  const all = CHECKS.flatMap((c) => [...c.ids]);
  assert.deepEqual(
    all.filter((id) => !Object.hasOwn(FIX_RULES, id)),
    [],
    'ids without a rule',
  );
  assert.deepEqual(
    Object.keys(FIX_RULES).filter((id) => !all.includes(id)),
    [],
    'rules for ids that do not exist',
  );
  for (const [id, rule] of Object.entries(FIX_RULES)) {
    assert.ok(['code change', 'needs a human'].includes(rule.kind), id);
    assert.ok(['about 5 min', 'about 30 min', 'needs a decision'].includes(rule.effort), id);
    assert.ok(['subjects', 'file', 'project', 'provider'].includes(rule.scope), id);
    if (rule.scope === 'provider') assert.ok(rule.provider, `${id} needs a provider`);
  }
});

test('one key in three files: one task for a person (rotate) and one code task after it, both with all three findings', async () => {
  const report = await runDoctor(
    makeProject({
      'package.json': '{"name":"p","dependencies":{"stripe":"^18"}}',
      'src/a.ts': `export const a = "${KEY}";\n`,
      'src/b.ts': `export const b = "${KEY}";\n`,
      'src/c.ts': `export const c = "${KEY}";\n`,
    }),
    opts,
  );
  const plan = fixPlan(report);
  const keyTasks = plan.tasks.filter((t) => t.rootCause.startsWith('leaked-key'));
  assert.equal(keyTasks.length, 2);
  const [rotate, remove] = keyTasks as [(typeof keyTasks)[0], (typeof keyTasks)[0]];
  assert.equal(rotate.kind, 'needs a human');
  assert.equal(remove.kind, 'code change');
  assert.equal(rotate.refs.length, 3);
  assert.deepEqual(rotate.refs, remove.refs);
  assert.deepEqual(remove.dependsOn, [rotate.id]);
  assert.deepEqual(rotate.dependsOn, []);
  assert.ok(rotate.order < remove.order, 'rotate before removing it from the code');
  assert.equal(rotate.severity, 'critical');
  assert.deepEqual(remove.files, ['src/a.ts', 'src/b.ts', 'src/c.ts']);
  assert.equal(rotate.title, 'Rotate the leaked Stripe live secret key (sk_live_…s6Jd)');
  assert.match(rotate.steps[0]!, /dashboard\.stripe\.com\/apikeys/);
  assert.equal(rotate.effort, 'about 5 min');
  assert.ok(!JSON.stringify(plan).includes(KEY), 'the plan never holds the key');
  assert.match(rotate.next, /^Tell the user to do this now/);
  assert.match(remove.next, new RegExp(`^Call fix_prompt with id ${remove.refs[0]}`));
});

test('Row Level Security off plus a policy on the same table is one task; another table is another task', async () => {
  const report = await runDoctor(
    makeProject({
      'package.json': JSON.stringify({ dependencies: { '@supabase/supabase-js': '2' } }),
      'supabase/migrations/001.sql': [
        'create table orders (id int);',
        'create table posts (id int, user_id uuid);',
        'alter table posts enable row level security;',
        'create policy "p" on orders for all using (true);',
        'create policy "q" on posts for all using (true);',
      ].join('\n'),
    }),
    opts,
  );
  const rls = fixPlan(report).tasks.filter((t) => t.rootCause.startsWith('rls'));
  const byCause = Object.fromEntries(rls.map((t) => [t.rootCause, t]));
  assert.deepEqual(Object.keys(byCause).sort(), ['rls: orders', 'rls: posts']);
  assert.equal(byCause['rls: orders']!.refs.length, 2, 'the missing RLS and the open policy');
  assert.equal(byCause['rls: posts']!.refs.length, 1);
  assert.match(byCause['rls: orders']!.steps[0]!, /^Turn on Row Level Security on: orders\./);
  assert.match(byCause['rls: posts']!.steps[0]!, /^Add policies/);
  assert.equal(byCause['rls: orders']!.kind, 'code change');
  assert.equal(byCause['rls: orders']!.effort, 'about 30 min');
  assert.equal(byCause['rls: orders']!.title, 'Lock down the orders table');
});

test('server-side checks come before the browser-only check, whatever the ids look like', () => {
  const report = reportFromFindings([
    { category: 'access', id: 'client-only-admin-check', severity: 'critical', file: 'src/admin.tsx' },
    { category: 'access', id: 'api-write-no-auth', severity: 'critical', file: 'app/api/x/route.ts' },
    { category: 'access', id: 'server-action-no-auth', severity: 'critical', file: 'app/actions.ts' },
    { category: 'access', id: 'api-write-no-auth', severity: 'critical', file: 'app/api/y/route.ts' },
  ]);
  const plan = fixPlan(report);
  assert.equal(plan.tasks.length, 4);
  const gate = plan.tasks.at(-1)!;
  assert.match(gate.rootCause, /^client-gate/);
  assert.equal(gate.dependsOn.length, 3, 'it waits for every server-side task');
  for (const dep of gate.dependsOn) assert.ok(plan.tasks.find((t) => t.id === dep)!.order < gate.order);
});

test('order: severity first, then work for an AI tool before a person, then the category', () => {
  const report = reportFromFindings([
    { category: 'secrets', id: 'secret-in-history', severity: 'critical', file: 'old.ts' },
    { category: 'access', id: 'api-write-no-auth', severity: 'critical', file: 'app/api/x/route.ts' },
    { category: 'first-impressions', id: 'default-title', severity: 'warning' },
    { category: 'legal', id: 'no-privacy-policy', severity: 'warning' },
  ]);
  assert.deepEqual(
    fixPlan(report).tasks.map((t) => [t.kind, t.severity, t.category]),
    [
      ['code change', 'critical', 'access'],
      ['needs a human', 'critical', 'secrets'],
      ['code change', 'warning', 'first-impressions'],
      ['needs a human', 'warning', 'legal'],
    ],
  );
});

test('the same report always gives the same plan, whatever order the findings come in', () => {
  const report = reportFromFindings([
    { category: 'secrets', id: 'openai-key', severity: 'critical', file: 'a.ts', subjects: ['key:sk-proj-…abcd'] },
    { category: 'secrets', id: 'openai-key', severity: 'critical', file: 'b.ts', subjects: ['key:sk-proj-…abcd'] },
    {
      category: 'database',
      id: 'supabase-rls-missing',
      severity: 'critical',
      file: 'm.sql',
      subjects: ['table:a', 'table:b'],
    },
    { category: 'database', id: 'supabase-open-policy', severity: 'critical', file: 'm.sql', subjects: ['table:b'] },
    { category: 'access', id: 'api-write-no-auth', severity: 'critical', file: 'x.ts' },
    { category: 'access', id: 'client-only-admin-check', severity: 'warning', file: 'y.ts' },
    { category: 'payments', id: 'stripe-no-webhook', severity: 'warning' },
    { category: 'legal', id: 'no-terms', severity: 'warning' },
    { category: 'first-impressions', id: 'default-title', severity: 'warning', file: 'index.html' },
  ]);
  const plan = fixPlan(report);
  assert.deepEqual(fixPlan(report), plan);
  const reversed = structuredClone(report);
  for (const c of reversed.categories) c.findings.reverse();
  assert.deepEqual(fixPlan(reversed), plan);
  assert.ok(!JSON.stringify(plan).includes('undefined'));
});

test('every finding is in a task, every task has findings and valid fields, and dependencies come first', () => {
  const report = syntheticReport({
    secrets: { critical: 30 },
    access: { warning: 20 },
    legal: { warning: 6 },
    database: { critical: 4 },
  });
  const plan = fixPlan(report);
  const refs = new Set(report.categories.flatMap((c) => c.findings.map((f) => f.ref)));
  assert.deepEqual(new Set(plan.tasks.flatMap((t) => t.refs)), refs);
  assert.equal(new Set(plan.tasks.map((t) => t.id)).size, plan.tasks.length, 'task ids are unique');
  plan.tasks.forEach((t, i) => {
    assert.equal(t.order, i + 1);
    assert.ok(t.refs.length > 0 && t.steps.length > 0 && t.title.length > 0);
    assert.ok(['code change', 'needs a human'].includes(t.kind));
    assert.ok(['about 5 min', 'about 30 min', 'needs a decision'].includes(t.effort));
    for (const d of t.dependsOn) assert.ok(plan.tasks.find((x) => x.id === d)!.order < t.order);
  });
  assert.equal(plan.codeTasks + plan.humanTasks, plan.tasks.length);
});

test('a finding of a rule the plan does not know is its own task for a person to decide, with a note', () => {
  const plan = fixPlan(
    reportFromFindings([{ category: 'secrets', id: 'brand-new-rule', severity: 'critical', file: 'a.ts' }]),
  );
  assert.equal(plan.tasks.length, 1);
  assert.equal(plan.tasks[0]!.kind, 'code change');
  assert.equal(plan.tasks[0]!.effort, 'needs a decision');
  assert.match(plan.notes[0]!, /1 rule not known to the plan \(brand-new-rule\)/);
});

test('findings accepted in the baseline are left out, counted, and planned with includeBaseline', () => {
  const report = reportFromFindings([
    { category: 'first-impressions', id: 'default-title', baseline: true },
    { category: 'first-impressions', id: 'no-description' },
  ]);
  const plan = fixPlan(report);
  assert.equal(plan.tasks.length, 1);
  assert.deepEqual(plan.notInPlan, { baseline: 1 });
  assert.equal(fixPlan(report, { includeBaseline: true }).tasks.length, 2);
});

test('a bundle ID is for the owner to decide, and a contact page is a quick change for an AI tool', () => {
  assert.deepEqual(FIX_RULES['mobile-placeholder-app-id'], {
    family: 'polish',
    kind: 'needs a human',
    effort: 'needs a decision',
    scope: 'project',
  });
  assert.deepEqual(FIX_RULES['no-contact'], {
    family: 'legal-text',
    kind: 'code change',
    effort: 'about 5 min',
    scope: 'project',
  });
  const plan = fixPlan(
    reportFromFindings([
      { category: 'first-impressions', id: 'mobile-placeholder-app-id', file: 'app.json' },
      { category: 'legal', id: 'no-contact' },
    ]),
  );
  const byCause = Object.fromEntries(plan.tasks.map((t) => [t.rootCause, t]));
  assert.deepEqual(
    [byCause['polish: mobile-placeholder-app-id']?.kind, byCause['polish: mobile-placeholder-app-id']?.effort],
    ['needs a human', 'needs a decision'],
  );
  assert.deepEqual(
    [byCause['legal-text: no-contact']?.kind, byCause['legal-text: no-contact']?.effort],
    ['code change', 'about 5 min'],
  );
  assert.deepEqual(
    plan.tasks.map((t) => t.rootCause),
    ['legal-text: no-contact', 'polish: mobile-placeholder-app-id'],
    'the change an AI tool can make comes before the decision for the owner',
  );
  assert.deepEqual([plan.codeTasks, plan.humanTasks], [1, 1]);
});

test('fix_plan: the first tasks of a real project, in order, paged, and the same on every call', async () => {
  resetLedgers();
  const dir = makeProject({
    'package.json': '{"name":"plan-app","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
    'src/pay.ts': `export const k = "${KEY}";\n`,
    'index.html': '<title>Vite + React</title>',
  });
  const first = await callTool('fix_plan', { limit: 2 }, dir);
  assert.notEqual(first.isError, true, text(first));
  const d = data(first);
  assert.equal(d.tasks.length, 2);
  assert.equal(d.tasks[0].kind, 'needs a human');
  assert.match(d.tasks[0].title, /^Rotate the leaked Stripe live secret key/);
  assert.equal(d.tasks[1].kind, 'code change');
  assert.deepEqual(d.tasks[1].dependsOn, [d.tasks[0].id]);
  assert.equal(d.returned, 2);
  assert.ok(d.totalTasks > 2);
  assert.equal(d.nextOffset, 2);
  assert.equal(d.codeTasks + d.humanTasks, d.totalTasks);
  assert.match(
    text(first),
    /^Fix plan for plan-app: grade F\. \d+ tasks: \d+ for an AI coding tool, \d+ for a person\./,
  );
  assert.match(text(first), /1\. \[needs a human\] Rotate the leaked Stripe live secret key/);
  assert.match(text(first), /2\. \[code change\].*\n {3}findings: [0-9a-f]{8} · after task 1/);
  // The one next step: the first task of the plan. The leaked key must be rotated by a person, so the step is that task
  // and grade_path, which ends the flow and hands the task to the user.
  assert.equal(d.next.task, d.tasks[0].id);
  assert.equal(d.next.tool, 'grade_path');
  assert.match(
    d.next.say,
    /^Task p[0-9a-f]{7} \(Rotate the leaked Stripe live secret key.*\) needs a person, not you: do not do it and do not call it done\. Call grade_path now for the grade;/,
  );
  assert.equal(text(first).split('\n').at(-1), `Next: ${d.next.say}`);
  assert.equal(Object.keys(d).at(-1), 'next');
  assert.ok(!text(first).includes(KEY));

  const all = await callTool('fix_plan', { limit: 30 }, dir);
  const again = await callTool('fix_plan', { limit: 30 }, dir);
  assert.deepEqual(data(all).tasks, data(again).tasks, 'same project, same plan');
  const rest = await callTool('fix_plan', { limit: 30, offset: 2 }, dir);
  assert.deepEqual([...d.tasks, ...data(rest).tasks], data(all).tasks);
  assert.equal(data(rest).tasks[0].order, 3);
});

test('fix_plan: bad arguments, paths outside the project and an empty folder are plain tool errors', async () => {
  const dir = makeProject({ 'package.json': '{"name":"x"}', 'index.html': '<title>x</title>' });
  for (const [args, pattern] of [
    [{ limit: 0 }, /"limit" must be a whole number from 1 to 30\./],
    [{ limit: 31 }, /"limit" must be a whole number from 1 to 30\./],
    [{ offset: -1 }, /"offset" must be a whole number of at least 0\./],
    [{ offset: 1.5 }, /"offset" must be a whole number/],
    [{ path: '..' }, /outside the project folder/],
  ] as const) {
    const r = await callTool('fix_plan', args, dir);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(text(r), pattern);
  }
  const empty = await callTool('fix_plan', {}, makeProject({}));
  assert.equal(empty.isError, true);
  assert.match(text(empty), /^No project files found in /);
  const past = await callTool('fix_plan', { offset: 500 }, dir);
  assert.equal(data(past).returned, 0);
});

test('fix_plan with 5,000 findings: every finding is planned, and the answer is small and quick', async () => {
  resetLedgers();
  const dir = makeProject({ 'package.json': '{"name":"x"}' });
  const per = { critical: 280, warning: 280 };
  const big = syntheticReport(
    Object.fromEntries(
      ['secrets', 'database', 'access', 'payments', 'costs', 'email', 'monitoring', 'legal', 'first-impressions'].map(
        (c) => [c, per],
      ),
    ),
  );
  const started = Date.now();
  const plan = fixPlan(big);
  const refs = new Set(big.categories.flatMap((c) => c.findings.map((f) => f.ref)));
  assert.deepEqual(new Set(plan.tasks.flatMap((t) => t.refs)), refs, 'no finding is lost');
  const r = await callTool('fix_plan', { limit: 30 }, dir, { scan: async () => big });
  assert.notEqual(r.isError, true, text(r));
  assert.ok(JSON.stringify(r).length <= 75_000, `the whole result is ${JSON.stringify(r).length} characters`);
  assert.equal(data(r).returned, 30);
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
});
