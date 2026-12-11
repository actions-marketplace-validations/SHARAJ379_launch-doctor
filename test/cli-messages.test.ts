import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeProject } from './helpers.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args: string[], cwd?: string) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    timeout: 120_000,
  });

interface JsonFinding {
  severity: string;
  title: string;
  display?: { title: string };
}

test('explain n is finding n of the report, also when the email DNS check adds a finding', () => {
  // The sender's domain can't exist (.invalid), so with DNS the email check adds a finding the offline scan doesn't.
  const dir = makeProject({
    'package.json': JSON.stringify({
      name: 'mailer',
      dependencies: { next: '15.0.0', react: '19.0.0', resend: '4.0.0' },
    }),
    'app/page.tsx': 'export default function Page() { return <main>hi</main>; }\n',
    'lib/email.ts':
      "import { Resend } from 'resend';\nconst resend = new Resend(process.env.RESEND_API_KEY);\nexport const send = (to: string) => resend.emails.send({ from: 'Team <hello@launch-doctor-test.invalid>', to, subject: 'Hi', html: 'Hi' });\n",
  });
  const json = run([dir, '--json', '--no-file']);
  assert.equal(json.status, 0, json.stderr);
  const all = (JSON.parse(json.stdout).categories as { findings: JsonFinding[] }[]).flatMap((c) => c.findings);
  const ordered = [...all.filter((f) => f.severity === 'critical'), ...all.filter((f) => f.severity === 'warning')];
  const n = ordered.length;
  const last = ordered[n - 1]!;
  const explained = run(['explain', String(n), dir]);
  assert.equal(explained.status, 0, explained.stderr);
  assert.ok(explained.stdout.includes(`${n}. ${last.display?.title ?? last.title}`), explained.stdout);
});

test('prompt and explain in a folder with no project files say so, not "nothing to fix"', () => {
  const empty = mkdtempSync(join(tmpdir(), 'launch-doctor-empty-'));
  for (const args of [
    ['prompt', '1', '--copy'],
    ['explain', '1'],
  ]) {
    const r = run(args, empty);
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stderr, /No project files were found in /);
    assert.doesNotMatch(r.stderr, /nothing to fix/);
  }
});

test("explain's hint is a command you can paste: npx, and the folder quoted", () => {
  const parent = mkdtempSync(join(tmpdir(), 'launch-doctor-space-'));
  mkdirSync(join(parent, 'my app'));
  writeFileSync(join(parent, 'my app', 'package.json'), '{"name":"x","dependencies":{"next":"15.0.0"}}\n');
  const r = run(['explain', '1', 'my app', '--offline'], parent);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('npx launch-doctor prompt 1 "my app" --copy'), r.stdout);
});

test('--fail-on without --ci says it changes nothing, and -- ends the options', () => {
  const parent = mkdtempSync(join(tmpdir(), 'launch-doctor-dash-'));
  mkdirSync(join(parent, '-app'));
  writeFileSync(join(parent, '-app', 'package.json'), '{"name":"dash","dependencies":{"next":"15.0.0"}}\n');
  const r = run(['--offline', '--no-file', '--fail-on', 'warning', '--', '-app'], parent);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /--fail-on only changes the exit code together with --ci/);
  assert.match(r.stdout, /Launch Doctor v/);
});

test('a folder that only holds other projects (a home folder, the Desktop) says so under the report', () => {
  const home = makeProject({
    'Documents/notes.md': '# notes\n',
    'Downloads/old-project/package.json': '{"name":"old","dependencies":{"express":"4"}}\n',
    'Downloads/old-project/server.js':
      "const app = require('express')();\napp.post('/api/x', (req, res) => res.json({}));\n",
    'projects/shop/package.json': '{"name":"shop","dependencies":{"next":"15"}}\n',
    'projects/shop/app/page.tsx': 'export default function Page() { return <main>shop</main>; }\n',
  });
  const r = run([home, '--offline', '--no-file']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /2 projects are inside it/);
  assert.ok(r.stdout.includes('Downloads/old-project') && r.stdout.includes('projects/shop'), r.stdout);
  const one = run([join(home, 'projects', 'shop'), '--offline', '--no-file']);
  assert.doesNotMatch(one.stdout, /projects are inside it/);
  const json = run([home, '--offline', '--json']);
  assert.doesNotMatch(json.stdout, /projects are inside it/);
});

test('the home-folder note is not shown in a workspace root (pnpm, turbo, nx, lerna, package.json workspaces)', () => {
  const projects = {
    'packages/web/package.json': '{"name":"web","dependencies":{"next":"15.0.0"}}',
    'packages/web/app/page.tsx': 'export default function Page() { return <main>web</main>; }',
    'packages/api/package.json': '{"name":"api","dependencies":{"express":"4.21.0"}}',
    'packages/api/server.js': "const app = require('express')(); app.post('/api/x', (req, res) => res.json({}));",
  };
  const noted = (root: string) => /2 projects are inside it/.test(run([root, '--offline', '--no-file']).stdout);
  // The control: without a workspace config the note is shown, so the cases below prove something.
  assert.equal(noted(makeProject(projects)), true);
  const configs: Record<string, string> = {
    'pnpm-workspace.yaml': "packages: ['packages/*']",
    'turbo.json': '{"tasks":{}}',
    'nx.json': '{}',
    'lerna.json': '{"packages":["packages/*"]}',
    'package.json': '{"name":"root","private":true,"workspaces":["packages/*"]}',
  };
  for (const [file, text] of Object.entries(configs)) {
    assert.equal(noted(makeProject({ ...projects, [file]: text })), false, `${file} should hide the note`);
  }
});
