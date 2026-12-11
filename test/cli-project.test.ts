import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { ids, makeProject } from './helpers.js';

// A command-line tool that scans other people's code carries route-like text as data
// (regexes and samples such as "use server" or app.get(...)). That text is not a website.
const routeLikeSource =
  'export const SAMPLE = \'export async function save() { "use server"; }\';\n' +
  'export const ROUTE = \'app.get("/health", handler)\';\n' +
  'export function main() { console.log(SAMPLE, ROUTE); }\n';

const cliPackage = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'my-cli', version: '1.0.0', bin: { 'my-cli': './dist/cli.js' }, ...extra });

async function findingIds(files: Record<string, string>): Promise<string[]> {
  const report = await runDoctor(makeProject(files), { offline: true, useGit: false });
  return ids(report);
}

test('a command-line tool with route-like text in its source is not treated as a web app', async () => {
  const found = await findingIds({ 'package.json': cliPackage(), 'src/cli.ts': routeLikeSource });
  assert.ok(!found.includes('no-error-tracking'), `unexpected findings: ${found.join(', ')}`);
  assert.ok(!found.includes('no-error-boundary'), `unexpected findings: ${found.join(', ')}`);
});

test('the same source in a project with no bin is still a web app', async () => {
  const found = await findingIds({
    'package.json': JSON.stringify({ name: 'site', version: '1.0.0' }),
    'src/server.ts': routeLikeSource,
  });
  assert.ok(found.includes('no-error-tracking'), `expected no-error-tracking, got: ${found.join(', ')}`);
});

test('a command-line tool that depends on a server framework is still a web app', async () => {
  const found = await findingIds({
    'package.json': cliPackage({ dependencies: { express: '^5.0.0' } }),
    'src/cli.ts': routeLikeSource,
  });
  assert.ok(found.includes('no-error-tracking'), `expected no-error-tracking, got: ${found.join(', ')}`);
});

test('a command-line tool that ships a frontend is still a web app', async () => {
  const found = await findingIds({
    'package.json': cliPackage({ dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0' } }),
    'src/cli.ts': routeLikeSource,
  });
  assert.ok(found.includes('no-error-tracking'), `expected no-error-tracking, got: ${found.join(', ')}`);
});
