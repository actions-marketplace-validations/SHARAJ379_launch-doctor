import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// The official MCP Registry reads server.json. Its name must equal mcpName in package.json, and its versions must be
// the package's, or `mcp-publisher publish` fails (or publishes the wrong version).

const read = (rel: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../${rel}`, import.meta.url)), 'utf8'));
const pkg = read('package.json') as { name: string; version: string; mcpName?: string; files: string[] };
const server = read('server.json') as {
  $schema: string;
  name: string;
  description: string;
  version: string;
  packages: {
    registryType: string;
    identifier: string;
    version: string;
    transport: { type: string };
    packageArguments?: { type: string; value: string }[];
  }[];
};

test('server.json name equals package.json mcpName', () => {
  assert.equal(server.name, pkg.mcpName);
  assert.match(server.name, /^io\.github\.SHARAJ379\/[A-Za-z0-9._-]+$/);
});

test('server.json versions equal package.json version: bump them together', () => {
  assert.equal(server.version, pkg.version, 'server.json "version"');
  assert.equal(server.packages[0]?.version, pkg.version, 'server.json packages[0].version');
});

test('server.json describes the npm package, run over stdio as `launch-doctor mcp`', () => {
  const p = server.packages[0]!;
  assert.equal(p.registryType, 'npm');
  assert.equal(p.identifier, pkg.name);
  assert.equal(p.transport.type, 'stdio');
  assert.deepEqual(p.packageArguments, [{ type: 'positional', value: 'mcp' }]);
  assert.match(server.$schema, /^https:\/\/static\.modelcontextprotocol\.io\/schemas\/[\d-]+\/server\.schema\.json$/);
  assert.ok(server.description.length > 0 && server.description.length <= 100, 'the registry allows 100 characters');
});

test('the package list does not need server.json, and mcpName ships in package.json', () => {
  assert.ok(pkg.mcpName);
  assert.ok(!pkg.files.includes('server.json'));
});
