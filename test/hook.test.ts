import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeBaseline } from '../src/baseline.js';
import { hookFindings, renderHookMessage, runHook } from '../src/hook.js';
import { runDoctor } from '../src/index.js';
import type { Finding } from '../src/types.js';
import { fakeKey, gitOut, hasGit, makeProject, makeRepo } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const skip = !hasGit();

const APP = {
  'package.json': '{"name":"app","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
  'index.html': '<title>Vite + React</title>',
  'src/clean.ts': 'export const ok = 1;\n',
  'src/pay.ts': `// payments\nexport const key = "${fakeKey('sk_' + 'live_', 24, 3)}";\n`,
  'src/other.ts': `// more\nexport const k2 = "${fakeKey('sk_' + 'live_', 24, 9)}";\n`,
};

const claude = (dir: string, file: string, extra: Record<string, unknown> = {}) =>
  runHook('claude', JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: file }, ...extra }), {
    CLAUDE_PROJECT_DIR: dir,
  });

test('the Claude hook sends the problems in the edited file back to Claude (exit 2, stderr)', async () => {
  const dir = makeProject(APP);
  const r = await claude(dir, join(dir, 'src', 'pay.ts'));
  assert.equal(r.exitCode, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /Launch Doctor found a problem in src\/pay\.ts/);
  assert.match(r.stderr, /\[critical\] Stripe live secret key/);
  assert.match(r.stderr, /\(src\/pay\.ts:2\)/);
  assert.match(r.stderr, /Fix: /);
  assert.match(r.stderr, /do not silence it yourself/);
  assert.ok(!r.stderr.includes('other.ts'), 'problems in other files are not reported on every edit');
  assert.ok(!/sk_live_[A-Za-z0-9]{20}/.test(r.stderr), 'the key itself is never printed');
});

test('the Claude hook accepts a project-relative path and the Windows project folder from stdin cwd', async () => {
  const dir = makeProject(APP);
  const rel = await runHook('claude', JSON.stringify({ cwd: dir, tool_input: { file_path: 'src/pay.ts' } }), {});
  assert.equal(rel.exitCode, 2);
});

test('the Claude hook stays quiet for a clean file, a file outside the project and bad input', async () => {
  const dir = makeProject(APP);
  for (const r of [
    await claude(dir, join(dir, 'src', 'clean.ts')),
    await claude(dir, join(makeProject({ 'x.ts': 'x\n' }), 'x.ts')),
    await runHook('claude', '', { CLAUDE_PROJECT_DIR: dir }),
    await runHook('claude', 'not json', { CLAUDE_PROJECT_DIR: dir }),
    await runHook('claude', JSON.stringify({ tool_input: {} }), { CLAUDE_PROJECT_DIR: dir }),
    await runHook('claude', '[]', { CLAUDE_PROJECT_DIR: join(dir, 'does-not-exist') }),
  ]) {
    assert.equal(r.exitCode, 0);
    assert.equal(r.stderr, '');
  }
});

test('the Claude hook skips problems that are in the baseline', async () => {
  const dir = makeProject(APP);
  writeBaseline(dir, await runDoctor(dir, { offline: true, useGit: false, baseline: false }));
  const r = await claude(dir, join(dir, 'src', 'pay.ts'));
  assert.equal(r.exitCode, 0);
});

test('the Cursor stop hook asks the agent to fix problems in the files it changed', { skip }, async () => {
  const dir = makeRepo({ ...APP, 'src/pay.ts': 'export const x = 1;\n', 'src/other.ts': 'export const y = 1;\n' });
  writeFileSync(join(dir, 'src/pay.ts'), APP['src/pay.ts']);
  const r = await runHook('cursor', JSON.stringify({ status: 'completed', loop_count: 0, workspace_roots: [dir] }), {});
  assert.equal(r.exitCode, 0);
  const out = JSON.parse(r.stdout) as { followup_message: string };
  assert.match(out.followup_message, /Launch Doctor found a problem in src\/pay\.ts/);
  assert.ok(!out.followup_message.includes('other.ts'));
});

test('the Cursor stop hook says nothing when the agent stopped early, changed nothing or is not in git', {
  skip,
}, async () => {
  const dir = makeRepo(APP);
  const stop = (status: string, root: string) =>
    runHook('cursor', JSON.stringify({ status, workspace_roots: [root] }), {});
  assert.equal((await stop('completed', dir)).stdout, '{}\n', 'nothing changed since the commit');
  writeFileSync(join(dir, 'src/pay.ts'), `${APP['src/pay.ts']}// edited\n`);
  assert.equal((await stop('aborted', dir)).stdout, '{}\n');
  assert.equal((await stop('error', dir)).stdout, '{}\n');
  assert.equal((await stop('completed', makeProject(APP))).stdout, '{}\n', 'not a git repository');
  assert.equal((await runHook('cursor', '', { CURSOR_PROJECT_DIR: makeProject(APP) })).stdout, '{}\n');
});

test('a message lists the worst problems first and caps the list', () => {
  const f = (i: number, severity: 'critical' | 'warning'): Finding => ({
    id: `id-${i}`,
    severity,
    title: `Problem ${i}`,
    why: 'because',
    location: { file: 'a.ts', line: i },
    fixPrompt: `fix ${i}`,
  });
  const findings = [
    f(1, 'warning'),
    f(2, 'warning'),
    f(3, 'critical'),
    f(4, 'warning'),
    f(5, 'warning'),
    f(6, 'warning'),
    f(7, 'warning'),
  ];
  const sorted = hookFindings({ categories: [{ findings }] } as never);
  assert.equal(sorted[0]!.id, 'id-3');
  const text = renderHookMessage(sorted, 'a.ts');
  assert.match(text, /found 7 problems in a\.ts/);
  // The rule is called a rule, so an agent never passes it to verify_fix as an id.
  assert.match(text, /1\. \[critical\] Problem 3 \(a\.ts:3\) \[rule: id-3/);
  assert.match(text, /\.\.\.and 2 more/);
  assert.ok(!text.includes('Problem 7'));
});

test('the hook command reads stdin and sets the exit code (claude), and asks for a tool name', { skip }, () => {
  const dir = makeProject(APP);
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir, NO_COLOR: '1' };
  const payload = JSON.stringify({ tool_input: { file_path: join(dir, 'src', 'pay.ts') } });
  const r = spawnSync(process.execPath, [CLI, 'hook', 'claude'], { input: payload, encoding: 'utf8', env });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /Launch Doctor found a problem/);
  const clean = spawnSync(process.execPath, [CLI, 'hook', 'claude'], {
    input: JSON.stringify({ tool_input: { file_path: join(dir, 'src', 'clean.ts') } }),
    encoding: 'utf8',
    env,
  });
  assert.equal(clean.status, 0);
  const none = spawnSync(process.execPath, [CLI, 'hook'], { encoding: 'utf8', env });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /launch-doctor hook claude/);
});

test('the pre-commit command fails on a critical problem that is staged and passes otherwise', { skip }, () => {
  const dir = makeRepo({ ...APP, 'src/pay.ts': 'export const x = 1;\n', 'src/other.ts': 'export const y = 1;\n' });
  writeFileSync(join(dir, 'src/pay.ts'), APP['src/pay.ts']);
  gitOut(dir, 'add', 'src/pay.ts');
  const blocked = spawnSync(process.execPath, [CLI, '--staged', '--ci', '--no-file'], { cwd: dir, encoding: 'utf8' });
  assert.equal(blocked.status, 1);
  gitOut(dir, 'reset', '-q');
  const ok = spawnSync(process.execPath, [CLI, '--staged', '--ci', '--no-file'], { cwd: dir, encoding: 'utf8' });
  assert.equal(ok.status, 0);
});
