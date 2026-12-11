import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pinnedPackage } from '../src/hooks-setup.js';
import { mcpSetupText, windowsPackage } from '../src/init.js';
import { callTool, mcpTools } from '../src/mcp.js';
import { fakeKey } from './helpers.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('MCP tools refuse a path that is a link to a folder outside the server folder', async () => {
  const server = mkdtempSync(join(tmpdir(), 'launch-doctor-mcp-'));
  const outside = mkdtempSync(join(tmpdir(), 'launch-doctor-outside-'));
  writeFileSync(join(server, 'package.json'), '{"name":"inside"}\n');
  writeFileSync(join(outside, 'package.json'), '{"name":"outside","dependencies":{"next":"15.0.0"}}\n');
  writeFileSync(join(outside, 'leak.js'), `export const k = "${fakeKey('sk-proj-', 40)}";\n`);
  // A junction on Windows (no admin rights needed); an ordinary symlink elsewhere.
  symlinkSync(outside, join(server, 'linked'), 'junction');

  // Every tool that takes a path, so a tool added later cannot be left out of this check.
  assert.deepEqual(
    mcpTools()
      .filter((t) => !('path' in t.inputSchema.properties))
      .map((t) => t.name)
      .sort(),
    ['list_checks', 'scan_url'],
  );
  const needed: Record<string, unknown> = { id: '1', ref: 'abcd1234', since: 'session' };
  for (const tool of mcpTools().filter((t) => 'path' in t.inputSchema.properties)) {
    const required = Object.fromEntries((tool.inputSchema.required ?? []).map((k) => [k, needed[k] ?? 'x']));
    const r = await callTool(tool.name, { path: 'linked', ...required }, server);
    assert.equal(r.isError, true, `${tool.name} read the folder the link points to`);
    assert.match(r.content[0]!.text, /outside the project folder/, tool.name);
  }
  // A real folder inside the server folder still works.
  const ok = await callTool('scan_project', {}, server);
  assert.notEqual(ok.isError, true);
});

test('mcp --help lists every tool and the pinned setup commands', () => {
  const r = spawnSync(process.execPath, [cli, 'mcp', '--help'], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  for (const t of mcpTools()) assert.ok(r.stdout.includes(t.name), `mcp --help leaves out ${t.name}`);
  assert.ok(r.stdout.includes(`npx -y "${pinnedPackage()}" mcp`));
  assert.ok(r.stdout.includes(`cmd /c npx -y ${windowsPackage(pinnedPackage())} mcp`));
});

test('init --mcp on Windows starts npx through cmd /c, with a version range cmd.exe cannot mangle', () => {
  assert.equal(windowsPackage('launch-doctor@^0.4.0'), 'launch-doctor@0.4');
  assert.equal(windowsPackage('launch-doctor@^1.2.0'), 'launch-doctor@1');
  const win = mcpSetupText('C:\\app', 'launch-doctor@^0.4.0', 'win32');
  assert.match(win, /claude mcp add launch-doctor -- cmd \/c npx -y launch-doctor@0\.4 mcp/);
  assert.doesNotMatch(win.split('\n').find((l) => l.includes('claude mcp add'))!, /\^/);
  const mac = mcpSetupText('/app', 'launch-doctor@^0.4.0', 'darwin');
  assert.match(mac, /claude mcp add launch-doctor -- npx -y "launch-doctor@\^0\.4\.0" mcp/);
});
