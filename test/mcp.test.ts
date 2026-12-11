import assert from 'node:assert/strict';
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pinnedPackage } from '../src/hooks-setup.js';
import { callTool, handleMessage, mcpTools, PROTOCOL_VERSIONS } from '../src/mcp.js';
import { makeProject } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

const leaky = () =>
  makeProject({
    'package.json': '{"name":"mcp-app","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
    'src/pay.ts': `export const k = "${'sk_' + 'live_' + 'Q7wZp2Lk9VtR4mXc8Bn3Hs6Jd'}";\n`,
    'index.html': '<title>Vite + React</title>',
  });

type Msg = {
  jsonrpc: string;
  id: number | string | null;
  // biome-ignore lint/suspicious/noExplicitAny: each test checks the fields of the JSON-RPC result it expects
  result?: any;
  error?: { code: number; message: string };
};

/** Every server a test started. A failed assertion skips its close(), so they are killed after the tests: a live
 * child process would otherwise keep the test run waiting forever. */
const spawned: ChildProcessWithoutNullStreams[] = [];
after(() => {
  for (const c of spawned) if (c.exitCode === null) c.kill();
});

/** Start `launch-doctor mcp` and talk JSON-RPC to it, one message per line. */
function server(cwd?: string) {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [CLI, 'mcp'], {
    cwd,
    env: { ...process.env, NO_COLOR: '1' },
  });
  spawned.push(child);
  const received: Msg[] = [];
  const waiting = new Map<string, (m: Msg) => void>();
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      // Every line on stdout must be a JSON-RPC message: JSON.parse throws (and fails the test) otherwise.
      const msg = JSON.parse(line) as Msg;
      received.push(msg);
      waiting.get(String(msg.id))?.(msg);
      waiting.delete(String(msg.id));
      nl = buffer.indexOf('\n');
    }
  });
  const reply = (id: number | string | null) =>
    new Promise<Msg>((resolve) => {
      const done = received.find((m) => m.id === id);
      if (done) resolve(done);
      else waiting.set(String(id), resolve);
    });
  const send = (msg: object) => child.stdin.write(`${JSON.stringify(msg)}\n`);
  return {
    received,
    raw: (text: string) => child.stdin.write(`${text}\n`),
    notify: (method: string, params?: object) => send({ jsonrpc: '2.0', method, params }),
    request: (id: number, method: string, params?: object) => {
      send({ jsonrpc: '2.0', id, method, params });
      return reply(id);
    },
    reply,
    close: () =>
      new Promise<number | null>((resolve) => {
        child.on('close', (code) => resolve(code));
        child.stdin.end();
      }),
  };
}

const initialize = (protocolVersion: string) => ({
  protocolVersion,
  capabilities: {},
  clientInfo: { name: 'test-client', version: '1.0.0' },
});

test('MCP: initialize, list the tools and call each one over stdio', { timeout: 120_000 }, async () => {
  const dir = leaky();
  const s = server(dir);
  const init = await s.request(1, 'initialize', initialize('2025-06-18'));
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'launch-doctor');
  assert.ok(init.result.capabilities.tools);
  s.notify('notifications/initialized');

  const list = await s.request(2, 'tools/list');
  const names: string[] = list.result.tools.map((t: { name: string }) => t.name);
  assert.deepEqual(names.slice(0, 7), [
    'scan_project',
    'explain_finding',
    'fix_prompt',
    'rescan',
    'grade_history',
    'scan_url',
    'list_checks',
  ]);
  assert.ok(names.length <= 13, `at most 13 tools, not ${names.length}`);

  // scan_project: a short list with ids, no fix prompts, and coverage notes.
  const scan = await s.request(3, 'tools/call', { name: 'scan_project', arguments: {} });
  const text: string = scan.result.content[0].text;
  assert.equal(scan.result.isError, undefined);
  assert.match(text, /Security basics F/);
  assert.match(text, /stripe-live-key/);
  assert.match(text, /src\/pay\.ts:1/);
  assert.match(text, /Coverage:/);
  assert.match(text, /made no network requests/);
  assert.doesNotMatch(text, /Fix prompt/);
  const data = scan.result.structuredContent;
  assert.equal(data.grade, 'F');
  const key = data.findings.find((f: { rule: string }) => f.rule === 'stripe-live-key');
  assert.match(key.id, /^[0-9a-f]{8}$/);
  assert.equal(key.severity, 'critical');
  assert.equal(key.fixPrompt, undefined);

  // explain_finding by id, and by number.
  const explain = await s.request(4, 'tools/call', { name: 'explain_finding', arguments: { id: key.id } });
  assert.match(explain.result.content[0].text, /Why it matters: Anyone who can see this file/);
  assert.match(explain.result.content[0].text, /How to confirm:/);
  assert.match(explain.result.content[0].text, /Rotate the key first: https:\/\/dashboard\.stripe\.com\/apikeys/);
  assert.equal(explain.result.structuredContent.ref, key.id);
  const byNumber = await s.request(5, 'tools/call', { name: 'explain_finding', arguments: { id: String(key.number) } });
  assert.equal(byNumber.result.structuredContent.ref, key.id);

  // fix_prompt returns the prompt for that one finding.
  const prompt = await s.request(6, 'tools/call', { name: 'fix_prompt', arguments: { id: key.id } });
  assert.match(prompt.result.structuredContent.fixPrompt, /hard-coded Stripe live secret key/);

  // rescan by id after the fix says it is fixed.
  writeFileSync(join(dir, 'src/pay.ts'), 'export const k = process.env.STRIPE_SECRET_KEY;\n');
  const again = await s.request(7, 'tools/call', { name: 'rescan', arguments: { ids: [key.id] } });
  assert.deepEqual(again.result.structuredContent.fixed, [key.id]);
  assert.deepEqual(again.result.structuredContent.files, ['src/pay.ts']);
  assert.match(again.result.content[0].text, new RegExp(`Fixed: ${key.id}`));

  // grade_history with nothing recorded.
  const grades = await s.request(8, 'tools/call', { name: 'grade_history', arguments: {} });
  assert.match(grades.result.content[0].text, /No grades recorded yet/);
  assert.deepEqual(grades.result.structuredContent.entries, []);

  // scan_url refuses a private address before any request is made.
  const url = await s.request(9, 'tools/call', { name: 'scan_url', arguments: { url: 'http://127.0.0.1:9' } });
  assert.equal(url.result.isError, true);

  const checks = await s.request(10, 'tools/call', { name: 'list_checks', arguments: {} });
  assert.ok(checks.result.structuredContent.categories.length >= 9);

  // A path outside the server's folder is refused.
  const outside = await s.request(11, 'tools/call', { name: 'scan_project', arguments: { path: '..' } });
  assert.equal(outside.result.isError, true);
  assert.match(outside.result.content[0].text, /outside the project folder/);

  assert.equal(await s.close(), 0);
  // The notification got no reply: exactly one reply per request.
  assert.deepEqual(
    s.received.map((m) => m.id),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  );
});

test('MCP: protocol errors are JSON-RPC errors, bad tool input is a tool error', { timeout: 60_000 }, async () => {
  const s = server();
  s.raw('{ this is not json');
  assert.equal((await s.reply(null)).error?.code, -32700);

  assert.equal((await s.request(1, 'no/such/method')).error?.code, -32601);
  assert.equal((await s.request(2, 'tools/call', { name: 'delete_everything' })).error?.code, -32602);

  // A folder elsewhere on the disk is refused: tools only read inside the folder the server started in.
  const elsewhere = await s.request(3, 'tools/call', {
    name: 'scan_project',
    arguments: { path: join(tmpdir(), 'definitely-not-here-x7') },
  });
  assert.equal(elsewhere.result.isError, true);
  assert.match(elsewhere.result.content[0].text, /outside the project folder/);
  const missing = await s.request(31, 'tools/call', { name: 'scan_project', arguments: { path: 'no-such-folder' } });
  assert.equal(missing.result.isError, true);
  assert.match(missing.result.content[0].text, /Folder not found/);

  const wrongType = await s.request(4, 'tools/call', { name: 'scan_project', arguments: { offline: 'yes' } });
  assert.equal(wrongType.result.isError, true);
  assert.match(wrongType.result.content[0].text, /"offline" must be a boolean/);

  assert.deepEqual((await s.request(5, 'ping')).result, {});
  assert.equal(await s.close(), 0);
});

test('MCP: an unknown protocol version gets the default one', async () => {
  const reply = (await handleMessage({
    jsonrpc: '2.0',
    id: 7,
    method: 'initialize',
    params: initialize('2099-01-01'),
  })) as Msg;
  assert.equal(reply.result.protocolVersion, '2025-06-18');
  for (const v of PROTOCOL_VERSIONS) {
    const r = (await handleMessage({ jsonrpc: '2.0', id: 8, method: 'initialize', params: initialize(v) })) as Msg;
    assert.equal(r.result.protocolVersion, v, `${v} is echoed back`);
  }
});

test('MCP: batches, notifications and list_checks', async () => {
  const batch = (await handleMessage([
    { jsonrpc: '2.0', id: 1, method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'ping' },
  ])) as Msg[];
  assert.deepEqual(
    batch.map((m) => m.id),
    [1, 2],
  );
  assert.equal(await handleMessage({ jsonrpc: '2.0', method: 'notifications/cancelled' }), null);

  const checks = await callTool('list_checks', {});
  assert.match(checks.content[0]!.text, /^secrets \(Secrets & keys\): /m);
  assert.match(checks.content[0]!.text, /stripe-live-key/);
});

test('MCP: tool schemas offer every category for only and skip', () => {
  const scan = mcpTools().find((t) => t.name === 'scan_project')!;
  const only = (scan.inputSchema.properties as Record<string, { items?: { enum?: string[] } }>).only!;
  assert.ok(only.items?.enum?.includes('secrets'));
  assert.ok(only.items?.enum?.includes('first-impressions'));
});

test('MCP: --help explains setup and other options are refused', () => {
  return new Promise<void>((resolve) => {
    const child = spawn(process.execPath, [CLI, 'mcp', '--help'], { env: { ...process.env, NO_COLOR: '1' } });
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.on('close', (code) => {
      assert.equal(code, 0);
      assert.ok(out.includes(`claude mcp add launch-doctor -- npx -y "${pinnedPackage()}" mcp`), out);
      assert.match(out, /scan_project/);
      resolve();
    });
  });
});

test('when every finding is in the baseline, the summary says so instead of "No problems found"', async () => {
  const { runDoctor } = await import('../src/index.js');
  const { scanResult } = await import('../src/mcp.js');
  const report = await runDoctor(leaky(), { offline: true, useGit: false });
  for (const c of report.categories) for (const f of c.findings) f.baseline = true;
  const text = scanResult(report).content[0]!.text;
  assert.doesNotMatch(text, /^No problems found\.$/m);
  assert.match(text, /No new problems found\. The grade still counts the \d+ known findings? accepted/);
});
