import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleMessage, mcpTools } from '../src/mcp.js';
import { getPrompt, PROMPTS, SERVER_INSTRUCTIONS } from '../src/mcp-prompts.js';
import { makeProject } from './helpers.js';
import { initializeParams, startMcp } from './mcp-client.js';

type Reply = {
  // biome-ignore lint/suspicious/noExplicitAny: each test checks the fields of the result it expects
  result?: any;
  error?: { code: number; message: string };
};
const call = async (method: string, params?: unknown): Promise<Reply> =>
  (await handleMessage({ jsonrpc: '2.0', id: 1, method, params })) as Reply;

const toolNames = () => mcpTools().map((t) => t.name);
/** Words like fix_plan or verify_fix: the names of tools, and the answers of verify_fix. */
const snake = (text: string) => [...new Set(text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? [])];
const ANSWERS = ['still_present', 'fixed_but_new_findings', 'could_not_check'];

test('initialize offers prompts as well as tools, and the instructions carry the whole loop', async () => {
  const init = await call('initialize', initializeParams());
  assert.deepEqual(init.result.capabilities, { tools: { listChanged: false }, prompts: { listChanged: false } });
  assert.equal(init.result.instructions, SERVER_INSTRUCTIONS);
  const text: string = init.result.instructions;
  for (const word of [
    'scan_project',
    'fix_plan',
    'fix_prompt',
    'verify_fix',
    'needs a human',
    'coverage',
    'grade_path',
    'list_findings',
    'compare',
    'scan_url',
  ])
    assert.ok(text.includes(word), `the instructions leave out ${word}`);
  assert.ok(text.indexOf('fix_plan') < text.indexOf('verify_fix'));
  assert.ok(text.length < 2500);
});

test('the instructions say to call fix_plan once, to do what each next step says, and that grade_path is the end', () => {
  assert.match(SERVER_INSTRUCTIONS, /call fix_plan once, which groups the findings/);
  assert.match(SERVER_INSTRUCTIONS, /do not call fix_plan again to find it/);
  assert.doesNotMatch(SERVER_INSTRUCTIONS, /call fix_plan again\./, 'no longer says to plan again after each task');
  assert.match(
    SERVER_INSTRUCTIONS,
    /the step is grade_path: call it, and then stop, because its step has no tool and says what to tell the user\. A step with no tool is always for the user\./,
  );
});

test('prompts/list: fix-my-app and launch-check, each with an optional path', async () => {
  const list = await call('prompts/list');
  assert.deepEqual(
    list.result.prompts.map((p: { name: string }) => p.name),
    ['fix-my-app', 'launch-check'],
  );
  for (const p of list.result.prompts) {
    assert.ok(p.title && p.description);
    assert.deepEqual(p.arguments, [
      { name: 'path', description: PROMPTS[0]!.arguments[0]!.description, required: false },
    ]);
  }
  assert.equal((await call('prompts/list', {})).result.prompts.length, 2);
});

test('prompts/get fix-my-app: scan, plan once, follow each next step, verify each fix, stop at grade_path', async () => {
  const r = await call('prompts/get', { name: 'fix-my-app' });
  assert.equal(r.result.messages.length, 1);
  assert.equal(r.result.messages[0].role, 'user');
  assert.equal(r.result.messages[0].content.type, 'text');
  const text: string = r.result.messages[0].content.text;
  const order = ['scan_project', 'fix_plan', 'next', 'fix_prompt', 'verify_fix', 'grade_path', 'needs a human'];
  let at = 0;
  for (const word of order) {
    const found = text.indexOf(word, at);
    assert.ok(found >= at, `${word} comes after the step before it`);
    at = found;
  }
  // The next step of each result is the one source of what to do next: fix_plan is called once, at the start.
  assert.match(text, /1\. Call scan_project, then fix_plan, once\./);
  assert.match(text, /do what the "next" step of each result says/);
  assert.match(text, /Do not call fix_plan again to find the next task: the step already names it\./);
  assert.doesNotMatch(text, /Call fix_plan again/);
  assert.equal(
    text.match(/fix_plan/g)?.length,
    2,
    'fix_plan is named twice: to call it once, and not to call it again',
  );
  assert.match(text, /A task is done only when every id says "fixed"/);
  assert.match(text, /If an id says "could_not_check", tell me the reason/);
  assert.match(
    text,
    /4\. When the step is grade_path \(no code change is left for you, or the next task is "needs a human"\), call it and stop\./,
  );
  assert.match(text, /Do not do them yourself, and do not mark them done\./);
  assert.match(
    text,
    /Never edit \.launchdoctorignore or the baseline file to make a finding go away, and never write a secret/,
  );
  assert.ok(!text.includes('The project folder is'));
  const withPath = (await call('prompts/get', { name: 'fix-my-app', arguments: { path: 'apps/web' } })).result
    .messages[0].content.text;
  assert.match(
    withPath,
    /\n\nThe project folder is "apps\/web": pass it as the path argument of every Launch Doctor tool\.$/,
  );
});

test('prompts/get launch-check: scan, coverage, the checklist, and no edits', async () => {
  const text: string = (await call('prompts/get', { name: 'launch-check' })).result.messages[0].content.text;
  assert.ok(text.indexOf('scan_project') < text.indexOf('coverage'));
  assert.match(text, /checklist/);
  assert.match(text, /blind spots/);
  assert.match(text, /Do not edit any file\.$/);
});

test('every tool a prompt or the instructions name is a real tool, so a client without prompts can follow the same loop', () => {
  const real = toolNames();
  const texts = [SERVER_INSTRUCTIONS, ...PROMPTS.map((p) => getPrompt(p.name, {}).messages[0]!.content.text)];
  for (const t of texts)
    for (const word of snake(t)) assert.ok(real.includes(word) || ANSWERS.includes(word), `"${word}" is not a tool`);
  for (const tool of ['scan_project', 'fix_plan', 'fix_prompt', 'verify_fix', 'grade_path', 'coverage'])
    assert.ok(real.includes(tool), tool);
  assert.ok(real.length <= 13);
});

test('prompts/get: an unknown prompt or a bad argument is a protocol error with a plain message', async () => {
  const cases: [unknown, RegExp][] = [
    [{ name: 'nope' }, /^Unknown prompt: nope\. Available: fix-my-app, launch-check\.$/],
    [{}, /^Unknown prompt: undefined\./],
    [{ name: 5 }, /^Unknown prompt: 5\./],
    [{ name: 'fix-my-app', arguments: [] }, /"arguments" must be an object of strings\./],
    [{ name: 'fix-my-app', arguments: 'path' }, /"arguments" must be an object of strings\./],
    [{ name: 'fix-my-app', arguments: { folder: 'x' } }, /^Unknown argument "folder"\. Allowed: path\./],
    [{ name: 'fix-my-app', arguments: { path: 5 } }, /^"path" must be a string\./],
    [{ name: 'launch-check', arguments: { path: 'x'.repeat(5000) } }, /"path" is too long/],
    [{ name: 'constructor' }, /^Unknown prompt: constructor\./],
  ];
  for (const [params, pattern] of cases) {
    const r = await call('prompts/get', params);
    assert.equal(r.error?.code, -32602, JSON.stringify(params));
    assert.match(r.error!.message, pattern, JSON.stringify(params));
  }
  assert.equal((await call('prompts/get', 'text')).error?.code, -32602);
  assert.equal((await call('prompts/get')).error?.code, -32602);
});

test('prompts/get: control characters in the folder are removed, and the text stays short', () => {
  const text = getPrompt('fix-my-app', { path: `a${String.fromCharCode(27)}[31mb${String.fromCharCode(0x202e)}c` })
    .messages[0]!.content.text;
  assert.match(text, /The project folder is "a\[31mbc"/);
  assert.ok(getPrompt('fix-my-app', { path: 'p'.repeat(4000) }).messages[0]!.content.text.length < 3000);
});

test('over stdio: a client that never asks for prompts still has every tool, and one that does gets them', {
  timeout: 60_000,
}, async () => {
  const dir = makeProject({ 'package.json': '{"name":"p"}', 'index.html': '<title>p</title>' });
  const s = startMcp(dir);
  const init = await s.request(1, 'initialize', initializeParams());
  assert.ok(init.result.capabilities.prompts);
  const tools = await s.request(2, 'tools/list');
  assert.equal(tools.result.tools.length, 13);
  const plan = await s.request(3, 'tools/call', { name: 'fix_plan', arguments: {} });
  assert.equal(plan.result.isError, undefined);
  const prompt = await s.request(4, 'prompts/get', { name: 'launch-check' });
  assert.match(prompt.result.messages[0].content.text, /^Check whether this project is ready to launch/);
  assert.equal((await s.request(5, 'prompts/get', { name: 'nope' })).error?.code, -32602);
  assert.equal(await s.close(), 0);
  assert.deepEqual(s.invalid, []);
});
