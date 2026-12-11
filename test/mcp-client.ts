import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

export interface Msg {
  jsonrpc?: string;
  id?: number | string | null;
  // biome-ignore lint/suspicious/noExplicitAny: each test checks the fields of the JSON-RPC result it expects
  result?: any;
  error?: { code: number; message: string };
}

/** Every server a test started: a failed assertion skips its close(), so they are killed when the file ends. */
const spawned: ChildProcessWithoutNullStreams[] = [];
after(() => {
  for (const c of spawned) if (c.exitCode === null) c.kill();
});

/** Start `launch-doctor mcp` and talk JSON-RPC to it, one message per line. Lines that are not JSON go to `invalid`. */
export function startMcp(cwd?: string) {
  const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [CLI, 'mcp'], {
    cwd,
    env: { ...process.env, NO_COLOR: '1' },
  });
  spawned.push(child);
  const received: Msg[] = [];
  const invalid: string[] = [];
  const waiting = new Map<string, (m: Msg) => void>();
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      try {
        const parsed = JSON.parse(line) as Msg | Msg[];
        for (const msg of Array.isArray(parsed) ? parsed : [parsed]) {
          received.push(msg);
          waiting.get(String(msg.id))?.(msg);
          waiting.delete(String(msg.id));
        }
      } catch {
        invalid.push(line.slice(0, 200));
      }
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
    child,
    received,
    invalid,
    /** Write text as it is (a newline is added). Use "\n" inside it to send several lines in one write. */
    raw: (text: string) => child.stdin.write(`${text}\n`),
    bytes: (data: Buffer) => child.stdin.write(data),
    notify: (method: string, params?: object) => send({ jsonrpc: '2.0', method, params }),
    request: (id: number | string, method: string, params?: object) => {
      send({ jsonrpc: '2.0', id, method, params });
      return reply(id);
    },
    reply,
    /** End stdin and wait for the server to finish what it was doing and exit. Returns its exit code. */
    close: () =>
      new Promise<number | null>((resolve) => {
        child.on('close', (code) => resolve(code));
        child.stdin.end();
      }),
  };
}

export const initializeParams = (protocolVersion = '2025-06-18') => ({
  protocolVersion,
  capabilities: {},
  clientInfo: { name: 'test-client', version: '1.0.0' },
});
