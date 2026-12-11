import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { writeBaseline } from '../src/baseline.js';
import { runDoctor } from '../src/index.js';
import { fakeKey, hasGit, ids, makeProject } from './helpers.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const skip = !hasGit();

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
}

/** A project whose base commit has a leaked Stripe key, plus the id of that finding. */
async function baseCommit(extra: Record<string, string> = {}) {
  const dir = makeProject({
    'package.json': '{"name":"pr-app","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
    'src/pay.ts': `// payments\nexport const k = "${fakeKey('sk_' + 'live_', 24)}";\n`,
    'index.html': '<title>Vite + React</title>',
    '.gitignore': 'node_modules\n',
    ...extra,
  });
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  const sha = git(dir, 'rev-parse', 'HEAD');
  const first = await runDoctor(dir, { offline: true });
  const id = first.categories
    .flatMap((c) => c.findings)
    .find((f) => f.severity === 'critical' && f.location?.file === 'src/pay.ts')?.id;
  assert.ok(id, 'the base project should have a critical finding in src/pay.ts');
  return { dir, sha, id };
}

test('an ignore line added inside the pull request does not hide that pull request finding', { skip }, async () => {
  const { dir, sha, id } = await baseCommit();
  // The pull request adds a .launchdoctorignore that silences the finding.
  writeFileSync(join(dir, '.launchdoctorignore'), `${id}\n`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'pr');

  const trusting = await runDoctor(dir, { offline: true });
  assert.ok(!ids(trusting).includes(id), 'without --config-from the pull request silences its own finding');

  const fromBase = await runDoctor(dir, { offline: true, configFrom: sha });
  assert.ok(ids(fromBase).includes(id), 'with the base branch config the finding is still reported');
  assert.equal(fromBase.ignored, 0);
});

test('a baseline added inside the pull request does not hide that pull request finding', { skip }, async () => {
  const { dir, sha, id } = await baseCommit();
  writeBaseline(dir, await runDoctor(dir, { offline: true, baseline: false }));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'pr');

  const trusting = await runDoctor(dir, { offline: true });
  assert.ok(trusting.categories.flatMap((c) => c.findings).find((f) => f.id === id)?.baseline);

  const fromBase = await runDoctor(dir, { offline: true, configFrom: sha });
  assert.ok(!fromBase.categories.flatMap((c) => c.findings).find((f) => f.id === id)?.baseline);
});

test('ignores that exist on the base branch still apply, even if the pull request deletes the file', {
  skip,
}, async () => {
  const { dir, sha, id } = await baseCommit();
  writeFileSync(join(dir, '.launchdoctorignore'), `${id}\n`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'accept the finding');
  const accepted = git(dir, 'rev-parse', 'HEAD');
  rmSync(join(dir, '.launchdoctorignore'));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'pr deletes the ignore file');

  const report = await runDoctor(dir, { offline: true, configFrom: accepted });
  assert.ok(!ids(report).includes(id));
  assert.ok(report.ignored >= 1);
  // ...and the older base, which had no ignore file, still reports it.
  assert.ok(ids(await runDoctor(dir, { offline: true, configFrom: sha })).includes(id));
});

test('a project in a subfolder reads its config from the same subfolder at the ref', { skip }, async () => {
  const { dir, id } = await baseCommit({
    'app/package.json': '{"name":"sub","dependencies":{"react":"^19","vite":"^7","stripe":"^18"}}',
    'app/src/pay.ts': `export const k = "${fakeKey('sk_' + 'live_', 24, 11)}";\n`,
    'app/index.html': '<title>Vite + React</title>',
    'app/.launchdoctorignore': 'src\n',
  });
  const sub = join(dir, 'app');
  const head = git(dir, 'rev-parse', 'HEAD');
  // The pull request deletes the subfolder's ignore file; the base branch's copy still applies.
  rmSync(join(sub, '.launchdoctorignore'));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'pr');
  const pay = (r: Awaited<ReturnType<typeof runDoctor>>) =>
    r.categories.flatMap((c) => c.findings).some((f) => f.id === id && f.location?.file === 'src/pay.ts');
  assert.ok(pay(await runDoctor(sub, { offline: true })), 'the working folder has no ignore file');
  assert.ok(!pay(await runDoctor(sub, { offline: true, configFrom: head })), 'the base copy skips src/');
});

test('a ref that does not exist is an error, not a silent pass', { skip }, async () => {
  const { dir } = await baseCommit();
  await assert.rejects(runDoctor(dir, { offline: true, configFrom: 'no-such-branch' }), /was not found/);
});

test('a ref that looks like an option is refused', { skip }, async () => {
  const { dir } = await baseCommit();
  await assert.rejects(runDoctor(dir, { offline: true, configFrom: '--output=/tmp/x' }), /not a valid git ref/);
});

test('the CLI explains a missing ref and refuses --update-baseline with --config-from', { skip }, async () => {
  const { dir, sha } = await baseCommit();
  const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' };
  const missing = spawnSync(process.execPath, [CLI, dir, '--offline', '--no-file', '--config-from', 'nope'], {
    encoding: 'utf8',
    env,
  });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /was not found/);

  const both = spawnSync(
    process.execPath,
    [CLI, dir, '--offline', '--no-file', '--update-baseline', '--config-from', sha],
    { encoding: 'utf8', env },
  );
  assert.equal(both.status, 2);
  assert.match(both.stderr, /--update-baseline/);

  const ok = spawnSync(process.execPath, [CLI, dir, '--offline', '--no-file', '--json', `--config-from=${sha}`], {
    encoding: 'utf8',
    env,
  });
  assert.equal(ok.status, 0);
});

test('the GitHub Action passes the pull request base commit to --config-from', () => {
  const action = readFileSync(fileURLToPath(new URL('../../action.yml', import.meta.url)), 'utf8');
  assert.match(action, /github\.event\.pull_request\.base\.sha/);
  assert.match(action, /--config-from "\$LD_BASE_SHA"/);
  assert.match(action, /fetch --no-tags --depth=1 origin "\$LD_BASE_SHA"/);
});

const payPath = (dir: string) => join(dir, 'src', 'pay.ts');
const insertAbove = (file: string, text: string) => writeFileSync(file, text + readFileSync(file, 'utf8'));
/** Put a comment on the line directly above the key. */
const commentAboveKey = (file: string, text: string) =>
  writeFileSync(file, readFileSync(file, 'utf8').replace('// payments\n', `// payments\n${text}\n`));

test('an inline ignore comment added by the pull request does not hide that pull request finding', {
  skip,
}, async () => {
  const { dir, sha, id } = await baseCommit();
  commentAboveKey(payPath(dir), `// launch-doctor-ignore ${id}`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'pr adds an inline ignore');

  const trusting = await runDoctor(dir, { offline: true });
  assert.ok(!ids(trusting).includes(id), 'without --config-from the comment silences the finding');

  const fromBase = await runDoctor(dir, { offline: true, configFrom: sha });
  assert.ok(ids(fromBase).includes(id), 'with --config-from the comment is not trusted');
  assert.equal(fromBase.ignored, 0);
});

test('an inline ignore comment on a line the pull request leaves alone keeps working', { skip }, async () => {
  const { dir, id } = await baseCommit();
  // The comment is accepted on the base branch...
  commentAboveKey(payPath(dir), `// launch-doctor-ignore ${id}`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'accept the finding inline');
  const accepted = git(dir, 'rev-parse', 'HEAD');
  // ...and the pull request adds lines above it, which moves it down, without touching it.
  insertAbove(payPath(dir), '// new header\n// another line\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'pr adds lines above');

  const report = await runDoctor(dir, { offline: true, configFrom: accepted });
  assert.ok(!ids(report).includes(id), 'the existing comment still silences the finding');
  assert.ok(report.ignored >= 1);
});

test('an inline ignore comment in a file the pull request adds is not trusted', { skip }, async () => {
  const { dir, sha } = await baseCommit();
  const key = `export const other = "${fakeKey('sk_' + 'live_', 24, 21)}";\n`;
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'extra.ts'), `// launch-doctor-ignore PLACEHOLDER\n${key}`);
  const before = await runDoctor(dir, { offline: true });
  const extraId = before.categories.flatMap((c) => c.findings).find((f) => f.location?.file === 'src/extra.ts')?.id;
  assert.ok(extraId);
  writeFileSync(join(dir, 'src', 'extra.ts'), `// launch-doctor-ignore ${extraId}\n${key}`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'pr adds a file');
  const found = (r: Awaited<ReturnType<typeof runDoctor>>) =>
    r.categories.flatMap((c) => c.findings).some((f) => f.location?.file === 'src/extra.ts' && f.id === extraId);
  assert.ok(!found(await runDoctor(dir, { offline: true })));
  assert.ok(found(await runDoctor(dir, { offline: true, configFrom: sha })));
});

test('editing an existing inline ignore comment makes it untrusted', { skip }, async () => {
  const { dir, id } = await baseCommit();
  commentAboveKey(payPath(dir), '// launch-doctor-ignore some-other-id');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base has a comment for another id');
  const base = git(dir, 'rev-parse', 'HEAD');
  const text = readFileSync(payPath(dir), 'utf8').replace('some-other-id', `some-other-id, ${id}`);
  writeFileSync(payPath(dir), text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'pr extends the comment');
  assert.ok(ids(await runDoctor(dir, { offline: true, configFrom: base })).includes(id));
});
