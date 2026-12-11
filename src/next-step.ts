import type { FixPlan } from './fix-plan.js';
import type { VerifyResult } from './verify.js';

/**
 * The one next step. Every MCP tool result ends with one plain line, "Next: ...", that says what to do next, and carries
 * the same step as a `next` field (the last key of its structured data), so a client that skips steps is steered back.
 * Both are needed: in the recorded run of the real-client check (Claude Code 2.1.334; see the note at the end of
 * docs/audits/2026-12-mcp-real-client-check.md) the model was given only the structured data of each result, never the
 * text summary. fix_plan and verify_fix give the richer step, with the task and the tool to call; the other tools give
 * a fixed step from the shape of their own result.
 * Pure functions: the same result always gives the same step. See docs/mcp-tools.md, section 13.
 *
 * The flow ends at grade_path. When no code change is left for an AI coding tool, or the first task of the plan needs a
 * person, every step leads there, and its own step has no tool: it says to stop and tell the user the grade and the
 * tasks that are left for them. So a client that follows each step always arrives there and stops, and the steps never
 * lead round in a circle without work in between. The two other steps with no tool are the ones for the user alone: an
 * error, and a check that could not look at a finding.
 */

export interface NextStep {
  /** One plain sentence: the one thing to do next. It is also the last line of the text of the result, after "Next: ". */
  say: string;
  /**
   * The tool that completes the step: call it once the work the sentence names (if any) is done. Absent when the step is
   * for the user: the end of the flow (grade_path), an error, or a check that could not look at a finding.
   */
  tool?: string;
  /** The arguments to call that tool with. */
  arguments?: Record<string, unknown>;
  /** The fix_plan task this step is about. */
  task?: string;
}

/** What is left for an AI coding tool: the first task of the plan decides. A task for a person stops the work. */
export type Left = 'code' | 'person' | 'none';

/** The longest sentence a step may have; the text of a result keeps room for it (NEXT_ROOM in src/mcp.ts). */
export const SAY_MAX = 480;
/** Room for the parts that come from the project in the sentences of planNext, so that the end of a sentence is never cut. */
const TITLE_MAX = 70;
/** The same for the tasks that gradePathNext lists: three titles and one more fit in a sentence with its ending. */
const LIST_TITLE_MAX = 45;
const LIST_MAX = 3;

const isRef = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{8}$/.test(s);

/** One line, cut: the text of a finding or a task never breaks the line or makes it long. */
const oneLine = (text: string, max: number): string => {
  const flat = text.split(/\s+/).filter(Boolean).join(' ');
  return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
};

/** A title cut to `max` characters with "...", and never with a "(" left open at the end (the key suffix of a title can be cut off). */
function shortTitle(text: string, max: number): string {
  const flat = oneLine(text, Number.MAX_SAFE_INTEGER);
  if (flat.length <= max) return flat;
  let cut = flat.slice(0, max - 3);
  const open = cut.lastIndexOf('(');
  if (open > 0 && !cut.includes(')', open)) cut = cut.slice(0, open);
  return `${cut.trimEnd()}...`;
}

/** The longest value written out in a sentence. A longer one is left to the arguments of the step: a cut value is never shown. */
const VALUE_MAX = 100;

/**
 * A call as a person writes it: fix_prompt with id "3f9a1c2b" and the same path. The folder the caller used is not
 * repeated (it could be long, and the caller knows it); the arguments of the step have it.
 */
export function describeCall(tool: string, args: Record<string, unknown> = {}): string {
  const parts = Object.entries(args)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => {
      if (key === 'path') return 'the same path';
      if (typeof value === 'string' && value.length > VALUE_MAX) return `${key} (the full value is in next.arguments)`;
      return `${key} ${JSON.stringify(value)}`;
    });
  return parts.length ? `${tool} with ${parts.join(' and ')}` : tool;
}

/** The step with its sentence on one line and cut, so the text and the data of a result show the same sentence. */
export function tidy(next: NextStep): NextStep {
  return { ...next, say: oneLine(next.say, SAY_MAX) };
}

export function isNextStep(value: unknown): value is NextStep {
  return typeof value === 'object' && value !== null && typeof (value as NextStep).say === 'string';
}

/**
 * The text of a result with the line "Next: ..." as its last line. When the whole would be longer than `max`, the body
 * is cut, never the line.
 */
export function closeText(text: string, next: NextStep, max = Number.POSITIVE_INFINITY): string {
  const line = `\n\nNext: ${tidy(next).say}`;
  const body = text.trimEnd();
  const room = max - line.length;
  return body.length <= room ? `${body}${line}` : `${body.slice(0, Math.max(0, room - 3))}...${line}`;
}

/** What an error result tells the caller to do: correct the call as its message says, or tell the user why it cannot. */
export function errorNext(tool: string): NextStep {
  return {
    say: `Correct the call as the message above says, then call ${tool} again. If you cannot, tell the user why.`,
  };
}

/** The path argument to carry over to the next call, when the caller used one. */
const pathOf = (params: Record<string, unknown>): string | undefined =>
  typeof params.path === 'string' && params.path !== '' && params.path !== '.' ? params.path : undefined;

const withPath = (path: string | undefined, args: Record<string, unknown> = {}): Record<string, unknown> =>
  path ? { ...args, path } : args;

export function leftOf(plan: FixPlan): Left {
  const first = plan.tasks[0];
  return !first ? 'none' : first.kind === 'code change' ? 'code' : 'person';
}

/**
 * The next step of a fix plan: its first task. A change for an AI coding tool is made and then checked. When there is
 * none left, or the first task needs a person (so the work stops there), the step is grade_path: the client gets the
 * grade, and the step after that one says to stop and hand the tasks for a person to the user (gradePathNext).
 */
export function planNext(plan: FixPlan, path?: string): NextStep {
  const first = plan.tasks[0];
  if (!first) {
    const args = withPath(path);
    return {
      tool: 'grade_path',
      arguments: args,
      say: `There is nothing left to fix. Call ${describeCall('grade_path', args)}, then tell the user the grade now, what you changed and what is left.`,
    };
  }
  const title = shortTitle(first.title, TITLE_MAX);
  if (first.kind === 'needs a human') {
    const args = withPath(path);
    return {
      task: first.id,
      tool: 'grade_path',
      arguments: args,
      say: `Task ${first.id} (${title}) needs a person, not you: do not do it and do not call it done. Call ${describeCall('grade_path', args)} now for the grade; its step tells you to stop and hand the tasks for a person to the user.`,
    };
  }
  const args = withPath(path, { id: first.refs.find(isRef) ?? first.refs[0] ?? '' });
  const ids = first.refs.slice(0, 5).join(', ') + (first.refs.length > 5 || first.refsOmitted ? ', ...' : '');
  return {
    task: first.id,
    tool: 'fix_prompt',
    arguments: args,
    say: `Do task ${first.id} (${title}) now: call ${describeCall('fix_prompt', args)}, make the change with your own tools, then call verify_fix for each id of this task (${ids}) before you start another task.`,
  };
}

/** The next step after a verify_fix answer: fix it again, fix what the fix broke, move on, or stop and ask. */
export function verifyNext(v: VerifyResult, ref: string, plan: FixPlan, path?: string): NextStep {
  // One finding can be in two tasks (a leaked key is rotated by a person and then moved out of the code): the step
  // calls fix_prompt, so it is about the code change.
  const taskOf = (id: string) =>
    (
      plan.tasks.find((t) => t.kind === 'code change' && t.refs.includes(id)) ??
      plan.tasks.find((t) => t.refs.includes(id))
    )?.id;
  switch (v.status) {
    case 'fixed': {
      const next = planNext(plan, path);
      return { ...next, say: `That finding is fixed. ${next.say}` };
    }
    case 'still_present':
    case 'moved': {
      const id = v.now?.ref || ref;
      const task = taskOf(id);
      const fix = describeCall('fix_prompt', withPath(path, { id }));
      const again = describeCall('verify_fix', withPath(path, { ref: id }));
      return {
        ...(task ? { task } : {}),
        tool: 'fix_prompt',
        arguments: withPath(path, { id }),
        say: `${v.status === 'moved' ? 'The problem only moved, so it is not fixed.' : 'The finding is still there.'} Call ${fix}, change the code so the problem is gone, then call ${again} again.`,
      };
    }
    case 'fixed_but_new_findings': {
      const first = v.newFindings[0];
      if (!first) return planNext(plan, path);
      const task = taskOf(first.id);
      const args = withPath(path, { id: first.id });
      const count = v.newFindings.length + v.newFindingsOmitted;
      return {
        ...(task ? { task } : {}),
        tool: 'fix_prompt',
        arguments: args,
        say: `The finding is gone, but the change caused ${count} new finding${count === 1 ? '' : 's'}. Call ${describeCall('fix_prompt', args)} and fix ${count === 1 ? 'it' : 'them'}, then call ${describeCall('verify_fix', withPath(path, { ref: first.id }))}.`,
      };
    }
    default:
      return {
        say: `Do not count this finding as fixed: the check could not look at it (${oneLine(v.reason ?? 'no reason was given', 160)}). Tell the user why, and ask what to do.`,
      };
  }
}

/**
 * The step of grade_path, the end of the flow. With no code change left for an AI coding tool (the plan is empty, or its
 * first task needs a person) it has no tool, so a client that follows each step stops here: the sentence says to tell the
 * user the grade reached and the tasks only they can do, and to ask them to confirm. A task for a person stays in the plan
 * after they have done it (no scan can see that a key was rotated), so the sentence ends with the code change that waits
 * for them, by task id and finding id and with no tool: it is for after the user has answered. When a code change is
 * first (grade_path was called early), the step is that change, the same as after a finding that is fixed.
 */
export function gradePathNext(
  plan: FixPlan | undefined,
  grade: { grade?: unknown; score?: unknown } = {},
  path?: string,
): NextStep {
  const reached =
    typeof grade.grade === 'string'
      ? `the grade (${grade.grade}${typeof grade.score === 'number' ? `, ${grade.score}/100` : ''})`
      : 'the grade';
  if (!plan) return { say: `Stop here. Tell the user ${reached} and what holds it down.` };
  if (plan.tasks[0]?.kind === 'code change') {
    const next = planNext(plan, path);
    return { ...next, say: `Code changes are still waiting for you. ${next.say}` };
  }
  const people = plan.tasks.filter((t) => t.kind === 'needs a human');
  const first = people[0];
  if (!first && plan.ungraded) {
    return { say: 'Stop here. Tell the user that this project could not be graded, and what was not checked.' };
  }
  if (!first) {
    const unread = plan.unread?.length ? ` in what was read (not checked: ${plan.unread.join(', ')})` : '';
    return { say: `Stop here. Tell the user ${reached}, what you changed, and that nothing is left to fix${unread}.` };
  }
  const n = people.length;
  const one = n === 1;
  const list = people
    .slice(0, LIST_MAX)
    .map((t) => shortTitle(t.title, LIST_TITLE_MAX))
    .join('; ');
  // A title that was cut ends with "...", and that is not followed by one more full stop.
  const items = `${list}${n > LIST_MAX ? `; and ${n - LIST_MAX} more` : ''}`;
  const code = plan.tasks.find((t) => t.kind === 'code change');
  const codeRef = code?.refs.find(isRef);
  const go =
    code && codeRef
      ? ` When ${one ? 'it is' : 'they are'} done, go on with task ${code.id}, finding ${codeRef} (${shortTitle(code.title, LIST_TITLE_MAX)}).`
      : '';
  return {
    task: first.id,
    say: `Stop here. Tell the user ${reached}, what you changed, and ${one ? 'the task' : `the ${n} tasks`} only they can do: ${items}${items.endsWith('.') ? '' : '.'} Ask them to tell you when ${one ? 'it is' : 'they are'} done; do not do ${one ? 'it' : 'them'} or call ${one ? 'it' : 'them'} done.${go}`,
  };
}

const number = (value: unknown): number => (typeof value === 'number' ? value : 0);

interface Call {
  tool: string;
  arguments: Record<string, unknown>;
  /** The call as a person writes it. */
  text: string;
}

/**
 * The next step for every tool except fix_plan and verify_fix, from its arguments and its own structured result.
 * `plan` is the fix plan of the project, for the three tools that end a flow (coverage, compare and grade_path): only a
 * code change to make leads back to fix_plan; otherwise coverage and compare lead to grade_path, and grade_path ends the
 * flow (gradePathNext), so the steps never go round.
 */
export function nextFor(
  tool: string,
  params: Record<string, unknown>,
  data: Record<string, unknown>,
  plan?: FixPlan,
): NextStep {
  const path = pathOf(params);
  const left: Left = plan ? leftOf(plan) : 'none';
  const call = (name: string, args: Record<string, unknown> = {}): Call => {
    const full = withPath(path, args);
    return { tool: name, arguments: full, text: describeCall(name, full) };
  };
  const to = (c: Call, say: string): NextStep => ({ tool: c.tool, arguments: c.arguments, say });
  switch (tool) {
    case 'scan_project': {
      if (number(data.total) > 0) {
        const c = call('fix_plan');
        return to(c, `Call ${c.text} to get the tasks in order, each marked as work for you or for a person.`);
      }
      const c = call('coverage');
      return to(c, `No problems were listed. Call ${c.text} to see what this scan could not check.`);
    }
    case 'explain_finding': {
      const c = call('fix_prompt', { id: data.ref });
      return to(c, `Call ${c.text} for the change to make; after you make it, call verify_fix with the same id.`);
    }
    case 'fix_prompt': {
      const c = call('verify_fix', { ref: data.id });
      return to(
        c,
        `Make this change with your own editing tools, then call ${c.text} to check it against the whole project.`,
      );
    }
    case 'rescan': {
      const fixed = Array.isArray(data.fixed) ? data.fixed.filter(isRef) : [];
      const given = Array.isArray(params.ids) ? params.ids.filter(isRef) : [];
      const ref = fixed[0] ?? given[0];
      if (ref) {
        const c = call('verify_fix', { ref });
        return to(
          c,
          `rescan only looked at some files. Call ${c.text}, and the same for each finding you fixed, to check it against the whole project.`,
        );
      }
      const c = call('fix_plan');
      return to(
        c,
        `rescan only looked at some files. Call ${c.text} to see what is left, and call verify_fix for each finding you fix.`,
      );
    }
    case 'grade_history': {
      if (Array.isArray(data.entries) && data.entries.length > 0) {
        const c = call('compare', { since: 'recorded' });
        return to(c, `Call ${c.text} to see what changed since the newest recorded grade.`);
      }
      const c = call('scan_project');
      return to(
        c,
        `Nothing is recorded yet. Tell the user that "npx launch-doctor --record" saves a grade (this server never writes files), and call ${c.text} to see the grade now.`,
      );
    }
    case 'scan_url': {
      if (number(data.total) > 0 && typeof params.url === 'string') {
        const args = { url: params.url, ...(params.skipDatabase === true ? { skipDatabase: true } : {}) };
        return {
          tool: 'scan_url',
          arguments: args,
          say: `Fix what it found in the code or in the settings of the hosting, deploy, then call ${describeCall('scan_url', args)} again to check the deployed site.`,
        };
      }
      return { say: 'The live site has no problems that this check can see, so there is nothing to fix there.' };
    }
    case 'list_checks': {
      const c = call('scan_project');
      return to(
        c,
        `Use these ids with the only and skip options of scan_project, or call ${c.text} to check the project.`,
      );
    }
    case 'list_findings': {
      const cursor = typeof data.nextCursor === 'string' ? data.nextCursor : undefined;
      if (cursor) {
        const { cursor: _old, refresh: _refresh, ...same } = params;
        const args = { ...same, cursor };
        return {
          tool: 'list_findings',
          arguments: args,
          say: `Call ${describeCall('list_findings', args)} for the next page, or call fix_plan to decide what to fix first.`,
        };
      }
      if (number(data.total) > 0) {
        const c = call('fix_plan');
        return to(
          c,
          `Call ${c.text} to decide what to fix first, or explain_finding with an id to understand one finding.`,
        );
      }
      const c = call('coverage');
      return to(c, `No findings match. Change the filters, or call ${c.text} to see what the scan could not check.`);
    }
    case 'coverage': {
      if (left === 'code') {
        const c = call('fix_plan');
        return to(
          c,
          `Tell the user what the scan could not check and the checklist they must do by hand, then call ${c.text} to fix what was found.`,
        );
      }
      const c = call('grade_path');
      return to(
        c,
        `Tell the user what the scan could not check and the checklist they must do by hand, then call ${c.text} for the grade and what is left.`,
      );
    }
    case 'grade_path':
      return gradePathNext(plan, { grade: data.grade, score: data.score }, path);
    case 'compare': {
      if (data.status === 'nothing_to_compare') {
        const c = call('compare', { since: 'session' });
        return to(c, `This scan is now the starting point. Change something, then call ${c.text} again.`);
      }
      if (data.status === 'nothing_recorded') {
        const c = call('compare', { since: 'session' });
        return to(
          c,
          `Nothing is recorded for this project. Tell the user that "npx launch-doctor --record" and "--update-baseline" save it, or change something and call ${c.text} to compare with this session.`,
        );
      }
      if (left === 'code') {
        const c = call('fix_plan');
        return to(c, `Tell the user what changed, then call ${c.text} to see what is left to fix.`);
      }
      const c = call('grade_path');
      return to(c, `Tell the user what changed, then call ${c.text} for the grade and what is left.`);
    }
    default: {
      const c = call('scan_project');
      return to(c, `Call ${c.text} to check the project.`);
    }
  }
}
