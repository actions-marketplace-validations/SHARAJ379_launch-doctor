import { isAbsolute, relative, resolve } from 'node:path';
import { changedFiles } from './changed.js';
import { shortWhere } from './checks/common.js';
import { runDoctor } from './index.js';
import { gitMissingReason } from './programs.js';
import type { Finding, Report } from './types.js';
import { fenceUntrusted, neutralise, UNTRUSTED_NOTE } from './untrusted.js';

export type HookKind = 'claude' | 'cursor';

export interface HookResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** How many findings one message carries. More than this is a wall of text the agent skims. */
const MAX_FINDINGS = 5;

const NOTHING: Record<HookKind, HookResult> = {
  claude: { exitCode: 0, stdout: '', stderr: '' },
  cursor: { exitCode: 0, stdout: '{}\n', stderr: '' },
};

/** Findings a hook should bring up: new ones (not in the baseline), worst first. */
export function hookFindings(report: Report): Finding[] {
  return report.categories
    .flatMap((c) => c.findings)
    .filter((f) => !f.baseline)
    .sort((a, b) => Number(b.severity === 'critical') - Number(a.severity === 'critical'));
}

/** The message an AI coding tool reads: what is wrong, where, and the prompt that fixes it. */
export function renderHookMessage(findings: Finding[], scope: string): string {
  const lines = [
    `Launch Doctor found ${findings.length === 1 ? 'a problem' : `${findings.length} problems`} in ${scope}:`,
    '',
  ];
  // What was found and where holds names from the project, so it sits in a labelled fence; the fixes follow it.
  const shown = findings.slice(0, MAX_FINDINGS);
  const found = shown.map((f, i) => {
    const where = f.location ? ` (${shortWhere(f.location)})` : '';
    return `${i + 1}. [${f.severity}] ${f.title}${where} [rule: ${f.id}${f.ref ? ` · id ${f.ref}` : ''}]\n   Why: ${f.why}`;
  });
  lines.push(UNTRUSTED_NOTE, fenceUntrusted(found.join('\n')), '');
  for (const [i, f] of shown.entries()) lines.push(`${i + 1}. Fix: ${f.fixPrompt}`, '');
  if (findings.length > MAX_FINDINGS)
    lines.push(`...and ${findings.length - MAX_FINDINGS} more. Run "npx launch-doctor --changed" to see them all.`, '');
  lines.push(
    'Please fix these. If one is a false alarm, do not silence it yourself: tell the user why, and let them decide whether to add a launch-doctor-ignore comment.',
  );
  return neutralise(lines.join('\n'));
}

function parse(stdin: string): Record<string, unknown> {
  try {
    const v = JSON.parse(stdin);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/**
 * Claude Code PostToolUse hook, run after Claude edits a file. Checks that one file; when it has a
 * problem, exit code 2 sends the message to Claude on stderr (the edit has already happened).
 * Anything unexpected exits 0: a hook must never get in the way of the work.
 */
async function claudeHook(input: Record<string, unknown>, env: NodeJS.ProcessEnv): Promise<HookResult> {
  const toolInput = input.tool_input as Record<string, unknown> | undefined;
  const file = str(toolInput?.file_path);
  if (!file) return NOTHING.claude;
  const root = resolve(env.CLAUDE_PROJECT_DIR || str(input.cwd) || process.cwd());
  const rel = relative(root, resolve(root, file));
  // Outside the project (or on another drive): not ours to check.
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return NOTHING.claude;
  const report = await runDoctor(root, { onlyFiles: [rel.replace(/\\/g, '/')] });
  const findings = hookFindings(report);
  if (!findings.length) return NOTHING.claude;
  return { exitCode: 2, stdout: '', stderr: `${renderHookMessage(findings, rel.replace(/\\/g, '/'))}\n` };
}

/**
 * Cursor stop hook, run when the agent finishes. Checks every file changed since the last commit;
 * a "followup_message" is sent to the agent as its next prompt. (afterFileEdit is not used: Cursor's
 * documentation doesn't say its output reaches the agent.)
 */
async function cursorHook(input: Record<string, unknown>, env: NodeJS.ProcessEnv): Promise<HookResult> {
  if (input.status !== undefined && input.status !== 'completed') return NOTHING.cursor;
  const roots = Array.isArray(input.workspace_roots) ? input.workspace_roots : [];
  const root = resolve(str(roots[0]) || env.CURSOR_PROJECT_DIR || process.cwd());
  const files = changedFiles(root, 'changed');
  if (!files) {
    const noGit = gitMissingReason(root);
    return noGit ? { ...NOTHING.cursor, stderr: `Launch Doctor check skipped: ${noGit}.\n` } : NOTHING.cursor;
  }
  if (!files.length) return NOTHING.cursor;
  const report = await runDoctor(root, { onlyFiles: files });
  const findings = hookFindings(report);
  if (!findings.length) return NOTHING.cursor;
  const scope = files.length === 1 ? files[0]! : `the ${files.length} files you changed`;
  return {
    exitCode: 0,
    stdout: `${JSON.stringify({ followup_message: renderHookMessage(findings, scope) })}\n`,
    stderr: '',
  };
}

/** Run a hook. `stdin` is the JSON the AI tool sent. Never throws. */
export async function runHook(
  kind: HookKind,
  stdin: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<HookResult> {
  try {
    const input = parse(stdin);
    return kind === 'claude' ? await claudeHook(input, env) : await cursorHook(input, env);
  } catch {
    return NOTHING[kind];
  }
}
