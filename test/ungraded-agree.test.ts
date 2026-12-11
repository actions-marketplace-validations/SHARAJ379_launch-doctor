import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resetLedgers } from '../src/ledger.js';
import { callTool } from '../src/mcp.js';
import { cliEnv, fakeKey, makeProject } from './helpers.js';

// The terminal, --json and MCP agree when a project cannot be graded (QA 7.1, 7.4).

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (dir: string, ...args: string[]) =>
  spawnSync(process.execPath, [cli, dir, '--offline', ...args], { encoding: 'utf8', env: cliEnv({ NO_COLOR: '1' }) });
const flat = (text: string) => text.replace(/\s+/g, ' ');
const text = (r: { content: { text: string }[] }) => flat(r.content[0]!.text);

const rust = () =>
  makeProject({
    'Cargo.toml': '[package]\nname = "tool"\nversion = "0.1.0"\n',
    'src/main.rs': `const KEY: &str = "${fakeKey(`${'sk_'}${'live_'}`, 40)}";\n`,
  });
const tiny = () => makeProject({ 'a.js': 'module.exports = 1;\n' });

const GRADE_CLAIM = /grade [A-F]\b|\b[A-F] \(\d+\/100\)|100\/100|nothing is left to fix/i;

for (const [name, make, flags] of [
  ['a Rust project', rust, []],
  ['a Rust project with --only secrets', rust, ['--only', 'secrets']],
  ['a folder with next to no code', tiny, []],
] as const) {
  test(`${name} has no grade in the terminal, --json, report.md or MCP`, async () => {
    const dir = make();
    for (const args of [[], ['--verbose'], ['--ci', '--report']]) {
      const out = flat(run(dir, ...flags, ...args).stdout);
      assert.doesNotMatch(out, GRADE_CLAIM, args.join(' '));
      assert.doesNotMatch(out, /all good|Nice work/, args.join(' '));
    }
    const json = JSON.parse(run(dir, ...flags, '--json').stdout);
    assert.equal(json.ungraded, true);
    assert.equal(json.grade, null);
    assert.equal(json.score, null);
    assert.equal(json.grades.security.grade, null);
    // A folder with next to no code may still list what passed: its files were read. A Rust project may not.
    if (make === rust) {
      for (const c of json.categories) assert.deepEqual(c.passed, [], c.id);
      assert.equal(run(dir, ...flags, '--ci').stdout.includes('[PASS]'), false);
    }

    const md = readFileSync(join(dir, '.launchdoctor/report.md'), 'utf8');
    assert.doesNotMatch(md, GRADE_CLAIM);

    resetLedgers();
    const toolArgs = flags.length ? { only: ['secrets'] } : {};
    const scanned = await callTool('scan_project', toolArgs, dir);
    assert.doesNotMatch(text(scanned), GRADE_CLAIM);
    assert.match(text(scanned), /no grade/i);
    const data = scanned.structuredContent as { grade: unknown; score: unknown };
    assert.equal(data.grade, null);
    assert.equal(data.score, null);

    for (const tool of ['fix_plan', 'grade_path', 'coverage']) {
      resetLedgers();
      assert.doesNotMatch(text(await callTool(tool, {}, dir)), GRADE_CLAIM, tool);
    }
    resetLedgers();
    const path = await callTool('grade_path', {}, dir);
    assert.match(text(path), /could not be graded/);
  });
}

test('a category with nothing verified is not reported as "ran" by coverage (QA 7.4)', async () => {
  const dir = tiny();
  resetLedgers();
  const covered = await callTool('coverage', {}, dir);
  const cats = (covered.structuredContent as { categories: { status: string }[] }).categories;
  assert.ok(cats.some((c) => c.status === 'not_checked'));
  assert.ok(!cats.some((c) => c.status === 'ran'));
});
