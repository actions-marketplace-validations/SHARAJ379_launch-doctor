import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../src/index.js';
import { callTool, capText, MAX_LISTED, MAX_TEXT, scanResult } from '../src/mcp.js';
import type { Report } from '../src/types.js';
import { fakeKey, makeProject } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));

/** A real-looking key built at runtime, and a project that leaks it in several ways. */
const SECRET = fakeKey('sk_live_', 30, 4242);
const OPENAI = fakeKey('sk-proj-', 48, 77);
const fixture = () =>
  makeProject({
    'package.json': '{"name":"parity","dependencies":{"react":"19","vite":"7","stripe":"18","openai":"4"}}',
    'src/pay.ts': `export const stripeKey = "${SECRET}";\n`,
    'src/ai.ts': `import OpenAI from 'openai';\nexport const ai = new OpenAI({ apiKey: "${OPENAI}", dangerouslyAllowBrowser: true });\n`,
    '.env': `VITE_OPENAI_API_KEY=${OPENAI}\n`,
    'index.html': '<title>Vite + React</title>',
  });

test('the CLI (--json) and the MCP scan_project tool report the same findings with the same ids', async () => {
  const dir = fixture();
  const cli = JSON.parse(
    spawnSync(process.execPath, [CLI, dir, '--json', '--offline', '--no-file'], { encoding: 'utf8' }).stdout,
  ) as Report;
  const fromCli = cli.categories
    .flatMap((c) => c.findings)
    .map((f) => `${f.ref} ${f.id} ${f.location?.file ?? ''}:${f.location?.line ?? ''}`)
    .sort();
  const mcp = await callTool('scan_project', {}, dir);
  const data = mcp.structuredContent as { findings: { id: string; rule: string; file?: string; line?: number }[] };
  const fromMcp = data.findings.map((f) => `${f.id} ${f.rule} ${f.file ?? ''}:${f.line ?? ''}`).sort();
  assert.ok(fromCli.length >= 5);
  assert.deepEqual(fromMcp, fromCli);
});

test('no MCP tool ever returns a secret value: only file, line and a masked hint', async () => {
  const dir = fixture();
  const results = [await callTool('scan_project', { includeBaseline: true }, dir)];
  const ids = (results[0]!.structuredContent as { findings: { id: string }[] }).findings.map((f) => f.id);
  for (const id of ids) {
    results.push(await callTool('explain_finding', { id }, dir));
    results.push(await callTool('fix_prompt', { id }, dir));
  }
  results.push(await callTool('rescan', { ids }, dir));
  results.push(await callTool('grade_history', {}, dir));
  const everything = JSON.stringify(results);
  assert.ok(everything.includes('sk_live_'), 'the masked hint is there');
  for (const secret of [SECRET, OPENAI, SECRET.slice(0, 20), OPENAI.slice(0, 24)]) {
    assert.ok(!everything.includes(secret), `a secret leaked into MCP output: ${secret.slice(0, 12)}...`);
  }
});

test('a big project cannot flood the model: the scan lists at most MAX_LISTED findings and the text is capped', async () => {
  const report = await runDoctor(fixture(), { offline: true, useGit: false });
  const secrets = report.categories.find((c) => c.id === 'secrets')!;
  const template = secrets.findings[0]!;
  for (let i = 0; i < 60; i++) {
    secrets.findings.push({
      ...template,
      ref: `ff${String(i).padStart(6, '0')}`,
      location: { file: `src/f${i}.ts`, line: 1 },
    });
  }
  const result = scanResult(report);
  const data = result.structuredContent as { findings: unknown[]; total: number; listed: number };
  assert.ok(data.total > MAX_LISTED, `total ${data.total}`);
  assert.equal(data.findings.length, MAX_LISTED);
  assert.equal(data.listed, MAX_LISTED);
  assert.match(result.content[0]!.text, /\.\.\.and \d+ more/);
  assert.ok(result.content[0]!.text.length <= MAX_TEXT + 200);
  assert.ok(capText('x'.repeat(MAX_TEXT * 2)).length < MAX_TEXT + 200);
});

test('MCP text has no terminal control characters, even from file names', async () => {
  const dir = makeProject({
    'package.json': '{"name":"esc\\u001b[31mred","dependencies":{"stripe":"18"}}',
    'src/pay.ts': `export const k = "${SECRET}";\n`,
  });
  const result = await callTool('scan_project', {}, dir);
  const text = JSON.stringify(result.content);
  assert.ok(
    !text.includes(String.fromCharCode(27)) && !text.includes('\\u001b'),
    'an escape character reached the output',
  );
});

test('launch-doctor explain prints the same explanation as the MCP tool', async () => {
  const dir = fixture();
  const cli = spawnSync(process.execPath, [CLI, 'explain', '1', dir], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  assert.equal(cli.status, 0, cli.stderr);
  const mcp = await callTool('explain_finding', { id: '1' }, dir);
  const d = mcp.structuredContent as { ref: string; explanation: { howToConfirm: string } };
  assert.ok(cli.stdout.includes(`id ${d.ref}`));
  assert.ok(cli.stdout.replace(/\s+/g, ' ').includes(d.explanation.howToConfirm.replace(/\s+/g, ' ')));
  assert.equal(spawnSync(process.execPath, [CLI, 'explain'], { encoding: 'utf8' }).status, 2);
});
