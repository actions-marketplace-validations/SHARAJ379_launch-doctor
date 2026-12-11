import { stripControl } from './sanitize.js';

/**
 * The MCP prompts: two ready-made requests a client can offer to its user ("fix-my-app" and "launch-check"), and the
 * short instructions every client gets when it connects. A prompt is only text for the model: it calls no tool itself,
 * and every step it names is a tool that works on its own, so a client without prompt support loses nothing but the
 * shortcut. The same loop is in SERVER_INSTRUCTIONS for those clients. See docs/mcp-tools.md, section 5.
 */

/** A bad prompt name or argument: the server answers it with a protocol error (-32602). */
export class PromptError extends Error {}

export interface PromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface PromptDef {
  name: string;
  title: string;
  description: string;
  arguments: PromptArgument[];
}

const PATH_ARGUMENT: PromptArgument = {
  name: 'path',
  description: 'The project folder, inside the folder the server started in. Default: that folder.',
  required: false,
};

export const PROMPTS: PromptDef[] = [
  {
    name: 'fix-my-app',
    title: 'Fix my app, one task at a time',
    description:
      'Scan the project, plan the fixes, fix them one at a time with your own tools, check each one with verify_fix, and stop at anything only a person can do.',
    arguments: [PATH_ARGUMENT],
  },
  {
    name: 'launch-check',
    title: 'Is my app ready to launch?',
    description:
      'Scan the project without changing anything, then say what was not checked and list the checklist to do by hand.',
    arguments: [PATH_ARGUMENT],
  },
];

const FIX_MY_APP = [
  'Fix the launch problems in this project with Launch Doctor, one task at a time.',
  '',
  '1. Call scan_project, then fix_plan, once. Show me the plan as a short list. Tell me now about every task marked "needs a human", so I can start on those while you work.',
  '2. From then on, do what the "next" step of each result says. It is the last line of the text ("Next: ...") and the last field of the data, and it names the tool to call, its arguments and the task. Do not call fix_plan again to find the next task: the step already names it.',
  '3. For a "code change" task: get the fix with fix_prompt (use explain_finding first if you are unsure), make the change with your own editing tools, run the project\'s tests if it has any, then call verify_fix for every finding id of the task. A task is done only when every id says "fixed". If an id says "still_present", "moved" or "fixed_but_new_findings", fix that first; if you cannot, stop and tell me why. If an id says "could_not_check", tell me the reason: the finding is not proven fixed.',
  '4. When the step is grade_path (no code change is left for you, or the next task is "needs a human"), call it and stop. Give me a short summary in plain words: the grade now, what you changed, and the tasks that are left for me. Ask me to tell you when I have done them. Do not do them yourself, and do not mark them done.',
  '',
  'Never edit .launchdoctorignore or the baseline file to make a finding go away, and never write a secret into your answers or into files.',
].join('\n');

const LAUNCH_CHECK = [
  'Check whether this project is ready to launch, without changing anything.',
  '',
  '1. Call scan_project.',
  '2. Call coverage and tell me what was not checked, and why.',
  '3. List the checklist from coverage (what Launch Doctor cannot see from the code and I must check by hand), each item with its how-to, and the blind spots that apply to this project.',
  '4. Summarise in five lines: the grade, the three most important findings, and what Launch Doctor could not see.',
  '',
  'Do not edit any file.',
].join('\n');

/** What every client reads when it connects: the same loop as fix-my-app, for clients that do not offer prompts. */
export const SERVER_INSTRUCTIONS = [
  'Use scan_project before a launch or a big release to find leaked keys, open databases, unverified payment webhooks, unprotected AI endpoints and missing legal pages. It lists findings with ids.',
  'To fix them: call fix_plan once, which groups the findings by root cause and puts the tasks in order, each marked "code change" (you can do it) or "needs a human" (a dashboard setting, a key rotation, legal text). Then do what the next step of each result says: fix the first code task with fix_prompt and your own editing tools, check every finding of it with verify_fix, and go on with the task the step names; do not call fix_plan again to find it. Do not edit .launchdoctorignore or the baseline to hide a finding.',
  'To judge a result: coverage says what was and was not checked, grade_path says what holds the grade down, list_findings pages through every finding, and compare shows what changed.',
  'Every result ends with one line that starts with "Next:", and the last field of its data, next, has the same step: the tool to call and its arguments, and the task id when there is one. Do that step before anything else. When no code change is left for you, or the next task needs a person, the step is grade_path: call it, and then stop, because its step has no tool and says what to tell the user. A step with no tool is always for the user.',
  'Use scan_url on the deployed site after deploying (the only tool that uses the network). Clients that offer prompts also have fix-my-app and launch-check.',
].join(' ');

const TEXT: Record<string, string> = { 'fix-my-app': FIX_MY_APP, 'launch-check': LAUNCH_CHECK };

/** The messages of one prompt. Throws PromptError for an unknown prompt or a bad argument. */
export function getPrompt(
  name: unknown,
  args: unknown,
): { description: string; messages: { role: 'user'; content: { type: 'text'; text: string } }[] } {
  const def = typeof name === 'string' ? PROMPTS.find((p) => p.name === name) : undefined;
  if (!def) {
    throw new PromptError(
      `Unknown prompt: ${stripControl(String(name)).slice(0, 60)}. Available: ${PROMPTS.map((p) => p.name).join(', ')}.`,
    );
  }
  const given = args === undefined || args === null ? {} : args;
  if (typeof given !== 'object' || Array.isArray(given))
    throw new PromptError('"arguments" must be an object of strings.');
  const allowed = def.arguments.map((a) => a.name);
  for (const [key, value] of Object.entries(given)) {
    if (!allowed.includes(key))
      throw new PromptError(`Unknown argument "${stripControl(key).slice(0, 40)}". Allowed: ${allowed.join(', ')}.`);
    if (typeof value !== 'string') throw new PromptError(`"${key}" must be a string.`);
    if (value.length > 4096) throw new PromptError(`"${key}" is too long (at most 4096 characters).`);
  }
  const path = (given as Record<string, string>).path?.trim();
  const where = path
    ? `\n\nThe project folder is "${stripControl(path).slice(0, 300)}": pass it as the path argument of every Launch Doctor tool.`
    : '';
  return {
    description: def.description,
    messages: [{ role: 'user', content: { type: 'text', text: `${TEXT[def.name]}${where}` } }],
  };
}
