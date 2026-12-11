import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDemoProject } from '../src/demo.js';
import { orderedFindings } from '../src/fixes.js';
import { pinnedPackage } from '../src/hooks-setup.js';
import { runDoctor } from '../src/index.js';
import { ensureGitignore, mcpSetupText, windowsPackage } from '../src/init.js';
import { REPORT_FILE, renderReportMd } from '../src/report-md.js';
import { fakeKey, makeProject } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const SNAPSHOT = new URL('../../test/snapshots/demo-report.md', import.meta.url);
const run = (args: string[], cwd?: string) =>
  spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });

const SECRET = fakeKey('sk_live_', 30, 31337);
const leaky = () =>
  makeProject({
    'package.json': '{"name":"report-app","dependencies":{"react":"19","vite":"7","stripe":"18"}}',
    'src/pay.ts': `export const k = "${SECRET}";\n`,
    '.env': `VITE_STRIPE_SECRET_KEY=${SECRET}\n`,
  });

test('report.md of the demo matches the snapshot (UPDATE_SNAPSHOTS=1 rewrites it)', async () => {
  const report = await runDoctor(createDemoProject(), { offline: true, useGit: false });
  const text = renderReportMd(report)
    .replace(`Launch Doctor ${report.version}, ${report.generatedAt.slice(0, 10)}.`, 'Launch Doctor 0.0.0, 2026-01-01.')
    .replace(/\b[0-9a-f]{8}\b/g, (ref) => (orderedFindings(report).some((f) => f.ref === ref) ? 'xxxxxxxx' : ref));
  if (process.env.UPDATE_SNAPSHOTS) writeFileSync(SNAPSHOT, text);
  assert.equal(text, readFileSync(SNAPSHOT, 'utf8').replace(/\r\n/g, '\n'));
});

test('report.md explains every finding and points to its fix prompt without copying it', async () => {
  const report = await runDoctor(leaky(), { offline: true, useGit: false });
  const text = renderReportMd(report, { target: ' ./app' });
  for (const [i, f] of orderedFindings(report).entries()) {
    assert.ok(text.includes(`### ${i + 1}. `), `finding ${i + 1} is in the report`);
    assert.ok(text.includes(`npx launch-doctor prompt ${i + 1} ./app --copy`));
    assert.ok(!text.includes(f.fixPrompt.slice(0, 60)), `fix prompt ${i + 1} is not copied`);
  }
  assert.match(text, /\*\*Why it matters:\*\*/);
  assert.match(text, /\*\*How to confirm:\*\*/);
  assert.match(text, /\*\*Rotate the key first:\*\* <https:\/\/dashboard\.stripe\.com\/apikeys>/);
});

test('a secret value never appears in report.md, only a masked hint', async () => {
  const dir = leaky();
  const res = run([dir, '--report', '--offline', '--no-file']);
  assert.equal(res.status, 0, res.stderr);
  const text = readFileSync(join(dir, REPORT_FILE), 'utf8');
  assert.ok(text.includes('sk\\_live\\_'), 'the masked hint is there');
  for (const part of [SECRET, SECRET.slice(0, 20), SECRET.slice(-12)]) assert.ok(!text.includes(part), 'secret leaked');
  // A relative path inside the current folder, or the absolute path (with \ on Windows) outside it.
  assert.match(res.stdout, /\.launchdoctor[\\/]report\.md\s+every finding explained/);
});

test('text from the project is escaped in report.md', async () => {
  const dir = makeProject({
    'package.json': '{"name":"<img src=x onerror=alert(1)> @someone","dependencies":{"stripe":"18"}}',
    'src/pay.ts': `export const k = "${SECRET}";\n`,
  });
  const text = renderReportMd(await runDoctor(dir, { offline: true, useGit: false }));
  assert.ok(!text.includes('<img'));
  assert.ok(!text.includes('@someone'), 'mentions are broken');
});

test('--report is refused for the demo and for --changed, and a normal scan points to it', () => {
  assert.equal(run(['--demo', '--report']).status, 2);
  assert.equal(run([leaky(), '--changed', '--report']).status, 2);
  const res = run([leaky(), '--offline', '--no-file']);
  assert.match(res.stdout, /npx launch-doctor \S+ --report\s+every finding explained, in \.launchdoctor\/report\.md/);
});

test('init adds .launchdoctor/ to .gitignore once, and leaves the rest of the file alone', () => {
  const fresh = makeProject({});
  assert.equal(ensureGitignore(fresh), 'created');
  assert.equal(readFileSync(join(fresh, '.gitignore'), 'utf8'), '.launchdoctor/\n');
  const existing = makeProject({ '.gitignore': 'node_modules\n.env' });
  assert.equal(ensureGitignore(existing), 'updated');
  assert.equal(readFileSync(join(existing, '.gitignore'), 'utf8'), 'node_modules\n.env\n.launchdoctor/\n');
  assert.equal(ensureGitignore(existing), 'present');
  assert.equal(ensureGitignore(makeProject({ '.gitignore': '/.launchdoctor\n' })), 'present');
  const res = run(['init', makeProject({ 'package.json': '{}' })]);
  assert.match(res.stdout, /created {2}\.gitignore/);
});

test('init --mcp prints the setup and writes nothing', () => {
  const dir = makeProject({ 'package.json': '{}' });
  const res = run(['init', dir, '--mcp']);
  assert.equal(res.status, 0, res.stderr);
  // On Windows, Claude Code starts npx through cmd /c, with a version range cmd.exe can't mangle.
  const claude =
    process.platform === 'win32'
      ? `claude mcp add launch-doctor -- cmd /c npx -y ${windowsPackage(pinnedPackage())} mcp`
      : `claude mcp add launch-doctor -- npx -y "${pinnedPackage()}" mcp`;
  assert.ok(res.stdout.includes(claude), res.stdout);
  assert.match(res.stdout, /\.cursor\/mcp\.json/);
  assert.match(res.stdout, /claude_desktop_config\.json/);
  assert.ok(res.stdout.includes(JSON.stringify(dir).slice(1, -1)), 'the Claude Desktop snippet names the folder');
  assert.ok(!existsSync(join(dir, '.gitignore')) && !existsSync(join(dir, '.launchdoctorignore')), 'nothing written');
  // The snippets are valid JSON.
  const blocks = mcpSetupText(dir, 'launch-doctor@^9.9.0').match(/\{[\s\S]*?\n {4}\}/g) ?? [];
  assert.equal(blocks.length, 2);
  for (const b of blocks) assert.ok(JSON.parse(b).mcpServers['launch-doctor']);
});

test('mcp [folder] serves that folder, and refuses options', () => {
  assert.equal(run(['mcp', '--port', '1']).status, 2);
  assert.equal(run(['mcp', 'no-such-folder-x']).status, 2);
});
