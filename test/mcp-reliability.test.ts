import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { scan } from '../src/core.js';
import { writeBaseline } from '../src/baseline.js';
import { entryFor, recordGrade } from '../src/grades.js';
import { runDoctor } from '../src/index.js';
import { MAX_ISSUED, resetLedgers } from '../src/ledger.js';
import { callTool, capStructured, capText, MAX_STRUCTURED, mcpTools } from '../src/mcp.js';
import { makeProject } from './helpers.js';
import { initializeParams, startMcp } from './mcp-client.js';
import { syntheticReport } from './synthetic.js';

/** Reliability of every MCP tool, old and new: the table in docs/mcp-tools.md, section 7. */

const leaky = () =>
  makeProject({
    'package.json': '{"name":"rel-app","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
    'src/pay.ts': `export const k = "${`${'sk_'}${'live_'}Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd`}";\n`,
    'index.html': '<title>Vite + React</title>',
  });

const text = (r: { content: { text: string }[] }) => r.content[0]!.text;
const scanBody = { name: 'scan_project', arguments: {} };

/** Every tool that takes a path, and valid values for the arguments it needs besides, so no tool is left out of a test. */
const pathTools = () => mcpTools().filter((t) => 'path' in t.inputSchema.properties);
const NEEDED: Record<string, unknown> = { id: 'deadbeef', ref: 'abcd1234', since: 'session' };
const requiredFor = (tool: { inputSchema: { required?: readonly string[] } }) =>
  Object.fromEntries((tool.inputSchema.required ?? []).map((k) => [k, NEEDED[k] ?? 'x']));

/** Valid values for the required arguments, so a test of one wrong argument reaches that check. */
const REQUIRED_OK: Record<string, unknown> = {
  id: 'abcd1234',
  url: 'https://example.com',
  ref: 'abcd1234',
  since: 'session',
};
const WRONG_TYPE: Record<string, unknown> = { string: 123, boolean: 'yes', integer: 'many', array: 'not a list' };

test('every tool answers bad arguments with a plain tool error, never a crash', async () => {
  const dir = leaky();
  for (const tool of mcpTools()) {
    const label = (what: string) => `${tool.name}: ${what}`;
    const problem = async (args: unknown, what: string, pattern: RegExp) => {
      const r = await callTool(tool.name, args, dir);
      assert.equal(r.isError, true, label(what));
      assert.match(text(r), pattern, label(what));
      assert.ok(text(r).length < 600, label(`${what}: message is short`));
      assert.doesNotMatch(text(r), /unexpected problem|undefined|\[object/, label(what));
    };

    await problem([], 'arguments is a list', /^Arguments must be an object\./);
    await problem('text', 'arguments is a string', /^Arguments must be an object\./);
    for (const key of ['nope', 'constructor', 'toString', '__proto__'])
      await problem(JSON.parse(`{${JSON.stringify(key)}: 1}`), `unknown argument ${key}`, /^Unknown argument/);

    const required = tool.inputSchema.required ?? [];
    const valid = Object.fromEntries(required.map((k) => [k, REQUIRED_OK[k] ?? 'x']));
    if (required.length) await problem({}, 'nothing given', /^Missing required argument "/);
    for (const [key, prop] of Object.entries(tool.inputSchema.properties)) {
      await problem({ ...valid, [key]: WRONG_TYPE[prop.type] }, `wrong type for ${key}`, new RegExp(`"${key}"`));
      if (prop.type === 'string') await problem({ ...valid, [key]: 'x'.repeat(5000) }, `huge ${key}`, /too long/);
      if (prop.type === 'array') {
        await problem({ ...valid, [key]: Array(300).fill('a') }, `huge list ${key}`, /too many items/);
        await problem({ ...valid, [key]: [1] }, `numbers in ${key}`, /list of strings/);
        if (prop.items?.enum)
          await problem({ ...valid, [key]: ['nope'] }, `bad value in ${key}`, /^Unknown value "nope"/);
      }
    }
  }
});

test('an unknown tool is a JSON-RPC error; null arguments are an empty object', async () => {
  await assert.rejects(callTool('delete_everything', {}), (err: { code?: number }) => err.code === -32602);
  await assert.rejects(callTool(undefined, {}), (err: { code?: number }) => err.code === -32602);
  await assert.rejects(callTool({ a: 1 }, {}), (err: { code?: number }) => err.code === -32602);
  await assert.rejects(callTool('constructor', {}), (err: { code?: number }) => err.code === -32602);
  for (const name of ['list_checks', 'grade_history']) {
    const r = await callTool(name, null, leaky());
    assert.notEqual(r.isError, true, name);
  }
});

test('an id that was never issued, or that an edit made stale, is a tool error', async () => {
  resetLedgers();
  const dir = leaky();
  const first = await callTool('scan_project', {}, dir);
  const key = (first.structuredContent!.findings as { id: string; rule: string }[]).find(
    (f) => f.rule === 'stripe-live-key',
  )!;
  for (const name of ['explain_finding', 'fix_prompt']) {
    const r = await callTool(name, { id: 'deadbeef' }, dir);
    assert.equal(r.isError, true, name);
    assert.match(text(r), /^No finding with id deadbeef\. Run scan_project/, name);
  }
  const unknown = await callTool('rescan', { ids: ['deadbeef'] }, dir);
  assert.equal(unknown.isError, true);
  assert.match(text(unknown), /Unknown finding id: deadbeef/);

  writeFileSync(join(dir, 'src/pay.ts'), 'export const k = process.env.STRIPE_SECRET_KEY;\n');
  await callTool('scan_project', {}, dir);
  const stale = await callTool('explain_finding', { id: key.id }, dir);
  assert.equal(stale.isError, true, 'the id of a finding that is gone is an error, not an answer');
  assert.match(text(stale), /^No finding with id/);
});

test('an empty folder is a plain answer, not a crash', async () => {
  const empty = makeProject({});
  const scanned = await callTool('scan_project', {}, empty);
  assert.equal(scanned.isError, true);
  assert.match(text(scanned), /^No project files found in /);
  for (const name of ['list_checks', 'grade_history']) assert.notEqual((await callTool(name, {}, empty)).isError, true);
  const none = await callTool('explain_finding', { id: 'deadbeef' }, empty);
  assert.equal(none.isError, true);
  const readme = makeProject({ 'README.md': '# only a readme\n' });
  assert.notEqual((await callTool('scan_project', {}, readme)).isError, true);
});

test('a folder deleted between calls is a "Folder not found" error, and the server goes on', async () => {
  const dir = makeProject({ 'app/package.json': '{"name":"gone"}', 'app/index.html': '<title>x</title>' });
  assert.notEqual((await callTool('scan_project', { path: 'app' }, dir)).isError, true);
  rmSync(join(dir, 'app'), { recursive: true });
  for (const tool of pathTools()) {
    const r = await callTool(tool.name, { path: 'app', ...requiredFor(tool) }, dir);
    assert.equal(r.isError, true, tool.name);
    assert.match(text(r), /^Folder not found: /, tool.name);
  }
  assert.notEqual((await callTool('list_checks', {}, dir)).isError, true);
});

test('concurrent calls each get their own correct answer, and one scan serves the calls that ask for the same one', async () => {
  resetLedgers();
  const dir = leaky();
  const other = makeProject({ 'package.json': '{"name":"other"}', 'index.html': '<title>Other</title>' });
  const scans: string[] = [];
  const ctx = {
    scan: (req: Parameters<typeof scan>[0]) => {
      scans.push(req.root);
      return scan(req);
    },
  };
  const results = await Promise.all([
    callTool('scan_project', {}, dir, ctx),
    callTool('scan_project', {}, dir, ctx),
    callTool('scan_project', {}, dir, ctx),
    callTool('scan_project', {}, other, ctx),
    callTool('list_checks', {}, dir, ctx),
    callTool('grade_history', {}, dir, ctx),
  ]);
  for (const r of results) assert.notEqual(r.isError, true);
  assert.equal(scans.filter((s) => s === dir).length, 1, 'three calls for one folder shared one scan');
  assert.equal(scans.filter((s) => s === other).length, 1);
  assert.match(text(results[0]!), /stripe-live-key/);
  assert.doesNotMatch(text(results[3]!), /stripe-live-key/);
  assert.deepEqual(results[0]!.structuredContent, results[2]!.structuredContent);
});

test('a ping is answered while a scan runs, and a cancelled request gets no answer', { timeout: 60_000 }, async () => {
  const dir = leaky();
  const s = startMcp(dir);
  await s.request(1, 'initialize', initializeParams());
  const line = (msg: object) => JSON.stringify({ jsonrpc: '2.0', ...msg });

  // The scan and the ping arrive together. The scan lets other messages through before it starts, so the ping is
  // answered first.
  s.raw(`${line({ id: 10, method: 'tools/call', params: scanBody })}\n${line({ id: 11, method: 'ping' })}`);
  const scanned = await s.reply(10);
  assert.match(scanned.result.content[0].text, /stripe-live-key/);
  const order = s.received.map((m) => m.id);
  assert.ok(order.indexOf(11) >= 0 && order.indexOf(11) < order.indexOf(10), `ping before scan reply: ${order}`);

  // A cancel that arrives with the request stops it: no answer is sent.
  s.raw(
    `${line({ id: 20, method: 'tools/call', params: scanBody })}\n${line({ method: 'notifications/cancelled', params: { requestId: 20 } })}`,
  );
  await s.request(21, 'ping');
  await s.request(22, 'ping');
  assert.equal(
    s.received.some((m) => m.id === 20),
    false,
    'no answer for the cancelled scan',
  );

  // A cancel after the answer, for an id nobody used, or with a nonsense id is ignored. The next request still works.
  s.notify('notifications/cancelled', { requestId: 10 });
  s.notify('notifications/cancelled', { requestId: 'nobody' });
  s.notify('notifications/cancelled', { requestId: { a: 1 } });
  s.notify('notifications/cancelled');
  assert.equal(
    ((await s.request(30, 'tools/call', { name: 'list_checks', arguments: {} })).result as { isError?: boolean })
      .isError,
    undefined,
  );

  // initialize cannot be cancelled.
  s.raw(
    `${line({ id: 40, method: 'initialize', params: initializeParams() })}\n${line({ method: 'notifications/cancelled', params: { requestId: 40 } })}`,
  );
  assert.equal((await s.reply(40)).result.serverInfo.name, 'launch-doctor');

  assert.equal(await s.close(), 0);
  assert.deepEqual(s.invalid, []);
});

/** Every file below `dir` with its content. */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(dir, { recursive: true }) as string[]) {
    const full = join(dir, entry);
    out[entry] = statSync(full).isFile() ? readFileSync(full, 'utf8') : '(folder)';
  }
  return out;
}

test('no tool writes anything into the project', async () => {
  const dir = leaky();
  const scanned = await callTool('scan_project', {}, dir);
  const id = (scanned.structuredContent!.findings as { id: string }[])[0]!.id;
  // What the project itself recorded, so that compare and grade_history have something to read, and not to write.
  const report = await runDoctor(dir, { offline: true, useGit: false });
  writeBaseline(dir, report);
  recordGrade(dir, entryFor(report));
  const before = tree(dir);
  const calls: [string, Record<string, unknown>][] = [
    ['scan_project', {}],
    ['scan_project', { history: true, includeBaseline: true }],
    ['explain_finding', { id }],
    ['fix_prompt', { id }],
    ['rescan', { ids: [id] }],
    ['rescan', { paths: ['src/pay.ts'] }],
    ['grade_history', {}],
    ['list_checks', {}],
    ['scan_url', { url: 'http://127.0.0.1:9' }],
    ['list_findings', {}],
    ['list_findings', { refresh: true, includeBaseline: true }],
    ['fix_plan', {}],
    ['fix_plan', { includeBaseline: true }],
    ['coverage', { refresh: true }],
    ['verify_fix', { ref: id }],
    ['grade_path', {}],
    ['grade_path', { scope: 'security' }],
    ['compare', { since: 'session' }],
    ['compare', { since: 'recorded' }],
  ];
  assert.deepEqual(
    [...new Set(calls.map(([name]) => name))].sort(),
    mcpTools()
      .map((t) => t.name)
      .sort(),
    'every tool is tried',
  );
  for (const [name, args] of calls) {
    await callTool(name, args, dir);
    assert.deepEqual(tree(dir), before, `${name} changed the project folder`);
  }
});

test('a project with 5,000 findings: results stay under the caps and answer fast', async () => {
  const dir = leaky();
  const per = { critical: 280, warning: 280 };
  const big = syntheticReport(
    Object.fromEntries(
      ['secrets', 'database', 'access', 'payments', 'costs', 'email', 'monitoring', 'legal', 'first-impressions'].map(
        (c) => [c, per],
      ),
    ),
  );
  const ctx = { scan: async () => big };
  const started = Date.now();
  for (const [name, args] of [
    ['scan_project', {}],
    ['scan_project', { includeBaseline: true }],
    ['explain_finding', { id: big.categories[0]!.findings[0]!.ref! }],
    ['fix_prompt', { id: '3' }],
    ['list_checks', {}],
  ] as const) {
    const r = await callTool(name, args, dir, ctx);
    assert.notEqual(r.isError, true, `${name}: ${text(r)}`);
    assert.ok(
      JSON.stringify(r).length <= 75_000,
      `${name}: the whole result is ${JSON.stringify(r).length} characters`,
    );
    assert.ok(text(r).length <= 12_100, name);
  }
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  assert.ok(MAX_ISSUED >= 5000);
});

test('structured data that is too big is dropped with a note; text is cut and cleaned', () => {
  const big = {
    content: [{ type: 'text' as const, text: 'summary' }],
    structuredContent: { list: Array.from({ length: 5000 }, (_, i) => ({ id: `id${i}`, title: 'x'.repeat(40) })) },
  };
  assert.ok(JSON.stringify(big.structuredContent).length > MAX_STRUCTURED);
  const capped = capStructured(big);
  assert.equal(capped.structuredContent, undefined);
  assert.match(capped.content[0]!.text, /^summary\n\(The structured data was too large to send/);
  const small = { content: [{ type: 'text' as const, text: 'ok' }], structuredContent: { a: 1 } };
  assert.equal(capStructured(small), small);
  assert.equal(capText('a\u001b[31mb\u202ec\u2028d'), 'a[31mbc\nd');
  assert.ok(capText('x'.repeat(50_000)).length < 12_200);
});

test('Windows-style paths are accepted inside the folder and refused outside it', {
  skip: process.platform !== 'win32',
}, async () => {
  const dir = makeProject({ 'sub/dir/package.json': '{"name":"w"}', 'sub/dir/index.html': '<title>w</title>' });
  for (const path of ['sub\\dir', '.\\sub\\dir', 'sub/dir', 'sub\\..\\sub\\dir', 'SUB\\DIR', 'sub\\dir\\']) {
    for (const tool of pathTools()) {
      const r = await callTool(tool.name, { path, ...requiredFor(tool) }, dir);
      assert.doesNotMatch(text(r), /outside the project folder|Folder not found/, `${tool.name} ${path}: ${text(r)}`);
    }
  }
  for (const path of ['..\\x', '..', 'C:\\Windows', '\\\\server\\share\\x', 'sub\\..\\..\\x', 'C:/Windows/System32']) {
    for (const tool of pathTools()) {
      const r = await callTool(tool.name, { path, ...requiredFor(tool) }, dir);
      assert.equal(r.isError, true, `${tool.name} ${path}`);
      assert.match(text(r), /outside the project folder|Folder not found/, `${tool.name} ${path}`);
    }
  }
});
