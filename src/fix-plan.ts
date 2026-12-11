import { createHash } from 'node:crypto';
import { explainRule } from './explanations.js';
import { type Effort, FIX_RULES, type FixRule, type TaskKind, UNKNOWN_RULE } from './fix-plan-rules.js';
import { orderedFindings } from './fixes.js';
import { CHECKS } from './index.js';
import { notReadLabels } from './not-read.js';
import type { Finding, Report, Severity } from './types.js';

export type { Effort, TaskKind } from './fix-plan-rules.js';

/**
 * The fix plan: the findings of a scan grouped by root cause into tasks, put in the order they should be done, each
 * marked as work for an AI coding tool ("code change") or for a person ("needs a human"), with an effort band. A pure
 * function of a report: the same report always gives the same plan. See docs/mcp-tools.md, section 4.3.
 */

export interface PlanTask {
  /** "p" and 7 hex characters, made from the kind and the refs, so the same findings give the same id. */
  id: string;
  /** Position in the plan, from 1. */
  order: number;
  title: string;
  kind: TaskKind;
  effort: Effort;
  severity: Severity;
  category: string;
  /** A short statement of what the findings have in common, for example "rls: orders, profiles". */
  rootCause: string;
  /** Finding ids this task covers (at most 20, sorted). */
  refs: string[];
  refsOmitted: number;
  /** Files of those findings (at most 10, sorted). */
  files: string[];
  filesOmitted: number;
  /** Tasks that must be done first. */
  dependsOn: string[];
  steps: string[];
  /** What to call or say next. */
  next: string;
}

export interface FixPlan {
  tasks: PlanTask[];
  codeTasks: number;
  humanTasks: number;
  /** Findings accepted in the baseline, which are not in the plan (they still count toward the grade). */
  notInPlan: { baseline: number };
  notes: string[];
  /** What the scan did not check ("2 Rust files"), so "nothing is left" never covers it. */
  unread?: string[];
  /** The project has no grade. */
  ungraded?: true;
}

export interface FixPlanOptions {
  includeBaseline?: boolean;
}

const MAX_REFS = 20;
const MAX_FILES = 10;
const MAX_TITLE = 160;
const EFFORTS: Effort[] = ['about 5 min', 'about 30 min', 'needs a decision'];
const SEVERITY_RANK: Record<Severity, number> = { critical: 0, warning: 1 };
const KIND_RANK: Record<TaskKind, number> = { 'code change': 0, 'needs a human': 1 };
const CATEGORY_RANK = new Map(CHECKS.map((c, i) => [c.id, i]));

interface Item {
  finding: Finding;
  category: string;
  rule: FixRule;
  ref: string;
}

interface Draft extends Omit<PlanTask, 'order' | 'dependsOn'> {
  family: string;
  /** Ids of tasks that must come first. */
  after: string[];
}

const cut = (text: string, max = MAX_TITLE) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The keys under which an item joins a group: items that share any key are one group. */
function groupKeys(item: Item): string[] {
  const { rule, finding } = item;
  const file = finding.location?.file ?? '';
  switch (rule.scope) {
    case 'subjects': {
      const subjects = finding.subjects ?? [];
      return subjects.length
        ? subjects.map((s) => `${rule.family}|${s}`)
        : [`${rule.family}|file|${finding.id}|${file}`];
    }
    case 'file':
      return [`${rule.family}|${finding.id}|${file}`];
    case 'provider':
      return [`${rule.family}|${rule.provider ?? finding.id}`];
    default:
      return [`${rule.family}|${finding.id}`];
  }
}

/** Union-find over the items: two items that share a group key end up in one group. Groups keep the item order. */
function groupItems(items: Item[]): Item[][] {
  const parent = items.map((_, i) => i);
  const find = (start: number): number => {
    let i = start;
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]!]!;
      i = parent[i]!;
    }
    return i;
  };
  const seen = new Map<string, number>();
  items.forEach((item, i) => {
    for (const k of groupKeys(item)) {
      const first = seen.get(k);
      if (first === undefined) {
        seen.set(k, i);
        continue;
      }
      const a = find(i);
      const b = find(first);
      if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
    }
  });
  const groups = new Map<number, Item[]>();
  items.forEach((item, i) => {
    const root = find(i);
    const group = groups.get(root);
    if (group) group.push(item);
    else groups.set(root, [item]);
  });
  return [...groups.values()];
}

const taskId = (kind: TaskKind, role: string, refs: string[]) =>
  `p${createHash('sha256')
    .update(`${kind}|${role}|${refs.join(',')}`)
    .digest('hex')
    .slice(0, 7)}`;

const bump = (effort: Effort, files: number): Effort =>
  effort === 'about 5 min' && files > 3 ? 'about 30 min' : effort;

const strongest = (efforts: Effort[]): Effort =>
  EFFORTS[Math.max(...efforts.map((e) => EFFORTS.indexOf(e)))] ?? 'needs a decision';

/** What a key finding is about, without the key: the rule's name and the masked hint it already shows. */
function keyLabel(item: Item): { label: string; hint?: string } {
  const title = explainRule(item.finding.id)?.title ?? item.finding.id;
  const subject = item.finding.subjects?.find((s) => s.startsWith('key:') || s.startsWith('env:'));
  const label =
    item.finding.id === 'ai-in-browser'
      ? 'AI or SMS API key that the browser code uses'
      : title.replace(/ in the code$/, '');
  return { label, ...(subject ? { hint: subject.slice(subject.indexOf(':') + 1) } : {}) };
}

function tableNames(group: Item[]): string[] {
  const names = new Set<string>();
  for (const i of group) for (const s of i.finding.subjects ?? []) if (s.startsWith('table:')) names.add(s.slice(6));
  return [...names].sort();
}

/** The tasks of one group: usually one; a leaked key makes a rotation task for a person and a code task after it. */
function draftsFor(unsorted: Item[]): Draft[] {
  // The most severe finding, then the smallest id, speaks for the group: the plan does not depend on finding order.
  const group = [...unsorted].sort(
    (a, b) =>
      SEVERITY_RANK[a.finding.severity] - SEVERITY_RANK[b.finding.severity] ||
      (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0),
  );
  const first = group[0]!;
  const family = first.rule.family;
  const refs = [...new Set(group.map((i) => i.ref))].sort();
  const allFiles = [...new Set(group.flatMap((i) => (i.finding.location ? [i.finding.location.file] : [])))].sort();
  const severity: Severity = group.some((i) => i.finding.severity === 'critical') ? 'critical' : 'warning';
  const category = first.category;
  const base = {
    family,
    severity,
    category,
    refs: refs.slice(0, MAX_REFS),
    refsOmitted: Math.max(0, refs.length - MAX_REFS),
    files: allFiles.slice(0, MAX_FILES),
    filesOmitted: Math.max(0, allFiles.length - MAX_FILES),
    after: [] as string[],
  };
  const effort = bump(strongest(group.map((i) => i.rule.effort)), allFiles.length);
  const modes = group.map((i) => i.rule.rotate);
  const rotate = modes.includes('first')
    ? 'first'
    : modes.includes('only')
      ? 'only'
      : modes.includes('optional')
        ? 'optional'
        : undefined;
  const howToFix = explainRule(first.finding.id)?.howToFix;
  const firstTitle = cut(first.finding.display?.title ?? first.finding.title);
  const more = group.length > 1 ? ` (and ${plural(group.length - 1, 'more place')} like it)` : '';

  if (rotate) {
    const { label, hint } = keyLabel(first);
    const where = hint ? ` (${hint})` : '';
    const rotateLink = group.find((i) => i.finding.display?.rotate)?.finding.display?.rotate;
    const usageLink = group.find((i) => i.finding.display?.usage)?.finding.display?.usage;
    const copies = allFiles.length > 1 ? ` Remove every hard-coded copy (${plural(allFiles.length, 'file')}).` : '';
    const drafts: Draft[] = [];
    let rotateId: string | undefined;
    if (rotate !== 'optional') {
      rotateId = taskId('needs a human', 'rotate', refs);
      const steps = [
        `Revoke the leaked ${label}${where} and create a new one${rotateLink ? `: ${rotateLink}` : '.'}`,
        ...(usageLink ? [`Check whether someone else used it: ${usageLink}`] : []),
        "Put the new key in your hosting service's environment variables, not in the code, then tell the assistant it is done.",
      ];
      drafts.push({
        ...base,
        id: rotateId,
        title: cut(`Rotate the leaked ${label}${where}`),
        kind: 'needs a human',
        effort: 'about 5 min',
        rootCause: `leaked-key: ${hint ?? first.finding.id}`,
        steps: steps.map((s) => cut(s, 240)),
        next: `Tell the user to do this now, in their own account: ${cut(steps[0]!, 200)} Then ask them to confirm before you go on.`,
      });
    }
    if (rotate !== 'only') {
      drafts.push({
        ...base,
        id: taskId('code change', 'remove', refs),
        title: cut(`Move the ${label}${where} out of the code`),
        kind: 'code change',
        effort,
        rootCause: `leaked-key: ${hint ?? first.finding.id}`,
        after: rotateId ? [rotateId] : [],
        steps: [
          'Put the key in a server-only environment variable and read it only in server code (never in browser code).',
          `Make sure .env is in .gitignore.${copies}`,
          ...(rotate === 'optional'
            ? ['It is a test key, so rotating it is optional; do it too if it was ever shared.']
            : []),
        ].map((s) => cut(s, 240)),
        next: `Call fix_prompt with id ${refs[0]}, make the change, then call verify_fix for each ref.`,
      });
    }
    return drafts;
  }

  if (family === 'rls') {
    const tables = tableNames(group);
    const ids = new Set(group.map((i) => i.finding.id));
    const shown = tables.slice(0, 4).join(', ');
    const list = tables.length > 4 ? `${shown} and ${tables.length - 4} more` : shown;
    const steps = [
      ...(ids.has('supabase-rls-missing')
        ? [`Turn on Row Level Security on: ${list || 'the tables named in the finding'}.`]
        : []),
      'Add policies so people can only read and change their own rows (use auth.uid()).',
      ...(ids.has('supabase-open-policy') ? ['Replace every write policy that uses (true) for everyone.'] : []),
    ];
    return [
      {
        ...base,
        id: taskId('code change', '', refs),
        title: cut(
          tables.length ? `Lock down the ${list} table${tables.length === 1 ? '' : 's'}` : `${firstTitle}${more}`,
        ),
        kind: 'code change',
        effort,
        rootCause: `rls: ${list || first.finding.id}`,
        steps,
        next: `Call fix_prompt with id ${refs[0]}, make the change, then call verify_fix for each ref.`,
      },
    ];
  }

  const kind = first.rule.kind;
  const steps = [cut(howToFix ?? 'Open the finding with explain_finding for what to do.', 240)];
  const descriptor =
    first.rule.scope === 'provider'
      ? (first.rule.provider ?? first.finding.id)
      : first.rule.scope === 'file'
        ? (first.finding.location?.file ?? first.finding.id)
        : first.finding.id;
  return [
    {
      ...base,
      id: taskId(kind, '', refs),
      title: `${firstTitle}${more}`,
      kind,
      effort,
      rootCause: cut(`${family}: ${descriptor}`, 100),
      steps,
      next:
        kind === 'code change'
          ? `Call fix_prompt with id ${refs[0]}, make the change, then call verify_fix for each ref.`
          : `Tell the user what to do (${cut(steps[0]!, 160)}) and ask them to confirm before you go on.`,
    },
  ];
}

/** The best task first: critical before warning, code before people, category order, then the id. */
function compare(a: Draft, b: Draft): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
    (CATEGORY_RANK.get(a.category) ?? 99) - (CATEGORY_RANK.get(b.category) ?? 99) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** Insert into a list sorted from worst to best, so pop() takes the best. */
function insertReady(ready: Draft[], draft: Draft): void {
  let lo = 0;
  let hi = ready.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (compare(ready[mid]!, draft) > 0) lo = mid + 1;
    else hi = mid;
  }
  ready.splice(lo, 0, draft);
}

export function fixPlan(report: Report, options: FixPlanOptions = {}): FixPlan {
  const categoryOf = new Map<Finding, string>();
  for (const c of report.categories) for (const f of c.findings) categoryOf.set(f, c.id);
  const items: Item[] = [];
  const unknown = new Set<string>();
  let baseline = 0;
  for (const finding of orderedFindings(report)) {
    if (finding.baseline && !options.includeBaseline) {
      baseline++;
      continue;
    }
    const known = Object.hasOwn(FIX_RULES, finding.id);
    if (!known) unknown.add(finding.id);
    items.push({
      finding,
      category: categoryOf.get(finding) ?? '',
      rule: known ? FIX_RULES[finding.id]! : UNKNOWN_RULE,
      ref: finding.ref ?? '',
    });
  }

  const drafts = groupItems(items).flatMap(draftsFor);
  // A browser-only check is relaxed only after every server-side check is in place.
  const serverChecks = drafts.filter((d) => d.family === 'server-auth').map((d) => d.id);
  for (const d of drafts) if (d.family === 'client-gate') d.after.push(...serverChecks);

  // Kahn's algorithm: always take the best task whose dependencies are done.
  const byId = new Map(drafts.map((d) => [d.id, d]));
  const waiting = new Map<string, number>();
  const dependents = new Map<string, Draft[]>();
  for (const d of drafts) {
    const deps = [...new Set(d.after)].filter((id) => id !== d.id && byId.has(id));
    d.after = deps;
    waiting.set(d.id, deps.length);
    for (const dep of deps) dependents.set(dep, [...(dependents.get(dep) ?? []), d]);
  }
  const ready: Draft[] = [];
  for (const d of drafts) if (waiting.get(d.id) === 0) insertReady(ready, d);
  const ordered: Draft[] = [];
  const done = new Set<string>();
  const notes: string[] = [];
  while (ordered.length < drafts.length) {
    let next = ready.pop();
    if (!next) {
      // Cannot happen with the dependency rules above; if it ever did, the best remaining task goes first.
      next = drafts.filter((d) => !done.has(d.id)).sort(compare)[0]!;
      notes.push('Some tasks depended on each other; they are listed in the best order that could be found.');
    }
    ordered.push(next);
    done.add(next.id);
    for (const dep of dependents.get(next.id) ?? []) {
      const left = (waiting.get(dep.id) ?? 1) - 1;
      waiting.set(dep.id, left);
      if (left === 0 && !done.has(dep.id)) insertReady(ready, dep);
    }
  }

  const tasks: PlanTask[] = ordered.map((d, i) => {
    const { family: _family, after, ...task } = d;
    return { ...task, order: i + 1, dependsOn: after };
  });
  if (unknown.size)
    notes.push(
      `${plural(unknown.size, 'rule')} not known to the plan (${[...unknown].sort().slice(0, 5).join(', ')}): each is its own task for a person to decide.`,
    );
  return {
    tasks,
    codeTasks: tasks.filter((t) => t.kind === 'code change').length,
    humanTasks: tasks.filter((t) => t.kind === 'needs a human').length,
    notInPlan: { baseline },
    notes,
    ...(report.notRead ? { unread: notReadLabels(report) } : {}),
    ...(report.ungraded ? { ungraded: true as const } : {}),
  };
}
