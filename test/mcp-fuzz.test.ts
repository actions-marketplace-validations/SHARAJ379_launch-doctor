import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handleMessage, McpSession } from '../src/mcp.js';
import { makeProject } from './helpers.js';
import { type Msg, startMcp } from './mcp-client.js';

/**
 * Protocol fuzz test: random and malformed JSON-RPC messages must never kill the server, and everything it writes
 * must be valid JSON-RPC 2.0. The generator is seeded; a failure prints the seed, the position and the message.
 */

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

const METHODS = [
  'initialize',
  'ping',
  'tools/list',
  'tools/call',
  'tools/call',
  'tools/call',
  'prompts/list',
  'prompts/get',
  'resources/list',
  'notifications/initialized',
  'notifications/cancelled',
  'logging/setLevel',
  'completion/complete',
  '',
  'x',
  'tools/call\u0000',
  '__proto__',
  'constructor',
];
const TOOLS = [
  'scan_project',
  'explain_finding',
  'fix_prompt',
  'rescan',
  'grade_history',
  'scan_url',
  'list_checks',
  'list_checks',
  'nope',
  '',
  '__proto__',
  'constructor',
  'toString',
];
const WEIRD: unknown[] = [
  null,
  true,
  false,
  0,
  -1,
  1.5,
  1e308,
  'x',
  '',
  '\u{1F600}',
  '\u001b[31m',
  '\u202e',
  {},
  [],
  [[]],
  { a: 1 },
  'a'.repeat(5000),
  '__proto__',
  ['a'],
  [1, 2],
  { path: 1 },
];
const IDS: unknown[] = [
  undefined,
  1,
  2,
  0,
  -5,
  1.5,
  'a',
  '',
  'x'.repeat(100),
  null,
  true,
  false,
  {},
  [],
  [1],
  Number.MAX_SAFE_INTEGER,
];
const PATHS = ['.', 'sub', '..', 'no-such', '', 'a\\b', '../x', '/etc', 'C:\\Windows'];
const URLS = ['x', 'not a url', 'ftp://x', 'http://127.0.0.1:9', 'https://localhost', ''];

type Rand = () => number;
const pick = <T>(r: Rand, list: readonly T[]): T => list[Math.floor(r() * list.length)]!;

function fuzzArgs(r: Rand, tool: string): unknown {
  const roll = r();
  if (roll < 0.1) return pick(r, WEIRD);
  const args: Record<string, unknown> = {};
  const keys = [
    'path',
    'only',
    'skip',
    'offline',
    'history',
    'includeBaseline',
    'id',
    'ids',
    'paths',
    'url',
    'skipDatabase',
    'ref',
    'limit',
  ];
  for (const key of keys) {
    if (r() > 0.25) continue;
    if (key === 'path') args[key] = r() < 0.6 ? pick(r, PATHS) : pick(r, WEIRD);
    else if (key === 'url') args[key] = r() < 0.7 ? pick(r, URLS) : pick(r, WEIRD);
    else if (key === 'id') args[key] = r() < 0.6 ? pick(r, ['deadbeef', '1', '', '0']) : pick(r, WEIRD);
    else args[key] = pick(r, WEIRD);
  }
  if (tool === 'scan_url' && !('url' in args)) args.url = pick(r, URLS);
  return args;
}

function fuzzMessage(r: Rand, depth = 0): unknown {
  const roll = r();
  if (roll < 0.08) return pick(r, [null, 7, 'text', true, [], [[]], [null], {}, '{"jsonrpc":"2.0"}']);
  if (roll < 0.14 && depth === 0) return Array.from({ length: Math.floor(r() * 5) }, () => fuzzMessage(r, 1));
  const method = r() < 0.9 ? pick(r, METHODS) : pick(r, WEIRD);
  const msg: Record<string, unknown> = {};
  if (r() < 0.95) msg.jsonrpc = r() < 0.95 ? '2.0' : pick(r, WEIRD);
  const id = r() < 0.8 ? pick(r, [1, 2, 3, 'a', 'b', 4]) : pick(r, IDS);
  if (id !== undefined) msg.id = id;
  msg.method = method;
  if (method === 'tools/call' && r() < 0.85) {
    const name = r() < 0.9 ? pick(r, TOOLS) : pick(r, WEIRD);
    msg.params = { name, arguments: fuzzArgs(r, String(name)) };
  } else if (method === 'notifications/cancelled') {
    msg.params = { requestId: pick(r, [1, 2, 3, 'a', 'b', ...WEIRD]) };
  } else if (r() < 0.5) {
    msg.params = pick(r, [{}, ...WEIRD, { protocolVersion: pick(r, WEIRD) }]);
  }
  return msg;
}

const isId = (id: unknown): id is string | number | null =>
  id === null || typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));

/** The rules of JSON-RPC 2.0 for what a server writes. */
function assertValidResponse(reply: unknown, where: string): asserts reply is Msg {
  assert.ok(reply && typeof reply === 'object' && !Array.isArray(reply), `${where}: a response is an object`);
  const r = reply as Record<string, unknown>;
  assert.equal(r.jsonrpc, '2.0', `${where}: jsonrpc`);
  assert.ok('id' in r && isId(r.id), `${where}: id is a string, a number or null, not ${JSON.stringify(r.id)}`);
  assert.deepEqual(
    Object.keys(r).filter((k) => !['jsonrpc', 'id', 'result', 'error'].includes(k)),
    [],
    `${where}: extra keys`,
  );
  assert.equal(Number('result' in r) + Number('error' in r), 1, `${where}: exactly one of result and error`);
  if ('error' in r) {
    const e = r.error as { code?: unknown; message?: unknown };
    assert.ok(Number.isInteger(e.code), `${where}: error code`);
    assert.equal(typeof e.message, 'string', `${where}: error message`);
  }
  assert.doesNotThrow(() => JSON.stringify(reply), `${where}: serialisable`);
}

const asList = (reply: object | null): unknown[] => (reply === null ? [] : Array.isArray(reply) ? reply : [reply]);

for (const seed of [1, 2, 3]) {
  test(`fuzz in process: seed ${seed}, 700 messages`, { timeout: 120_000 }, async () => {
    const dir = makeProject({ 'package.json': '{"name":"fuzz"}', 'index.html': '<title>Fuzz</title>' });
    const r = prng(seed);
    const session = new McpSession();
    for (let i = 0; i < 700; i++) {
      const msg = fuzzMessage(r);
      const where = `seed ${seed}, message ${i}: ${JSON.stringify(msg)?.slice(0, 300)}`;
      const reply = await handleMessage(msg, dir, session);
      const replies = asList(reply);
      for (const [n, x] of replies.entries()) assertValidResponse(x, `${where}, reply ${n}`);
      // A single request with a good id gets exactly one answer with that id; a notification gets none.
      if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
        const m = msg as { id?: unknown; method?: unknown; params?: unknown };
        if (m.id === undefined && typeof m.method === 'string')
          assert.equal(replies.length, 0, `${where}: notification answered`);
        const goodId = typeof m.id === 'string' || (typeof m.id === 'number' && Number.isFinite(m.id));
        if (goodId) {
          assert.equal(replies.length, 1, `${where}: one answer`);
          if (
            typeof m.method === 'string' &&
            (m.params === undefined || (typeof m.params === 'object' && m.params !== null))
          )
            assert.equal((replies[0] as Msg).id, m.id, `${where}: same id`);
        }
      }
    }
    // Still alive and well after all of it.
    const ping = (await handleMessage({ jsonrpc: '2.0', id: 'last', method: 'ping' }, dir, session)) as Msg;
    assert.deepEqual(ping.result, {});
  });
}

test('fuzz over stdio: the server never exits or writes anything but JSON-RPC', { timeout: 180_000 }, async () => {
  const dir = makeProject({ 'package.json': '{"name":"fuzz"}', 'index.html': '<title>Fuzz</title>' });
  const s = startMcp(dir);
  const r = prng(7);
  const sentIds: unknown[] = [];
  for (let i = 0; i < 250; i++) {
    const msg = fuzzMessage(r);
    if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
      const m = msg as { id?: unknown };
      if (typeof m.id === 'string' || typeof m.id === 'number') sentIds.push(m.id);
    }
    s.raw(JSON.stringify(msg));
    if (i % 25 === 0) {
      // Junk that is not JSON, empty lines, Windows line ends, bytes that are not UTF-8, and a very long line.
      s.raw(
        pick(r, [
          '{ this is not json',
          '',
          '   ',
          '}{',
          '{"jsonrpc":"2.0","id":1,"method":"ping"',
          'null',
          '\u0000\u0001',
        ]),
      );
      s.bytes(Buffer.from([0xff, 0xfe, 0xfd, 0x0a]));
      s.bytes(Buffer.from('{"jsonrpc":"2.0","id":"crlf","method":"ping"}\r\n'));
    }
  }
  s.raw('x'.repeat(1_000_000));
  const last = await s.request('final-ping', 'ping');
  assert.deepEqual(last.result, {});
  assert.equal(s.child.exitCode, null, 'the server is still running after all of it');
  assert.equal(await s.close(), 0);
  assert.deepEqual(s.invalid, [], 'everything on stdout is JSON');
  for (const [i, m] of s.received.entries())
    assertValidResponse(m, `stdout message ${i}: ${JSON.stringify(m).slice(0, 200)}`);
  assert.ok(
    s.received.some((m) => m.id === 'crlf'),
    'a line ending in CR LF is understood',
  );
  assert.ok(
    s.received.some((m) => m.error?.code === -32700),
    'junk gets a parse error',
  );
});
