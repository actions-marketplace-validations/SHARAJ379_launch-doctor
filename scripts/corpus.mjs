#!/usr/bin/env node
// A test set of real, public, open-source apps, used to see what Launch Doctor reports on real code.
//
//   node scripts/corpus.mjs list                 show the apps, their licenses and pinned commits
//   node scripts/corpus.mjs fetch  [name...]     clone the apps at their pinned commits into the corpus folder (.corpus/ by default)
//   node scripts/corpus.mjs snapshot [name...]   scan the apps and save the findings to scripts/corpus-snapshot.json
//   node scripts/corpus.mjs diff   [name...]     scan the apps and show what is new or gone compared with the snapshot
//   node scripts/corpus.mjs review [name...]     print every finding, app by app, for a human to judge
//   node scripts/corpus.mjs reports [--check|--update]  compare report.md of three apps with scripts/corpus-reports/
//
// Options for diff: --check (exit 1 if anything changed), --update (accept the new results as the snapshot).
// Run "npm run build" first: the scan uses the built code in dist/.
// None of these apps' code is stored in this repository. Each is cloned to <corpus folder>/<name> at the commit in
// scripts/corpus.json. The corpus folder is .corpus/ in the repository (git-ignored), or the folder named by the
// LAUNCH_DOCTOR_CORPUS_DIR environment variable (a relative path is taken from the current folder). Scans are offline (no DNS) and ignore any baseline file, so results are repeatable.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const corpusDir = process.env.LAUNCH_DOCTOR_CORPUS_DIR?.trim()
  ? resolve(process.env.LAUNCH_DOCTOR_CORPUS_DIR.trim())
  : join(root, '.corpus');
const manifestPath = join(here, 'corpus.json');
const snapshotPath = join(here, 'corpus-snapshot.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

const [command, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
const wanted = rest.filter((a) => !a.startsWith('--'));
const apps = wanted.length ? manifest.apps.filter((a) => wanted.includes(a.name)) : manifest.apps;
for (const w of wanted)
  if (!manifest.apps.some((a) => a.name === w)) fail(`No app called "${w}" in scripts/corpus.json`);

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const git = (cwd, ...args) =>
  run('git', ['-c', 'core.autocrlf=false', '-c', 'core.longpaths=true', ...args], { cwd, maxBuffer: 64 * 1024 * 1024 });

// ---------- fetch ----------

async function fetchApp(app) {
  const dir = join(corpusDir, app.name);
  if (existsSync(join(dir, '.git'))) {
    const head = (await git(dir, 'rev-parse', 'HEAD').catch(() => ({ stdout: '' }))).stdout.trim();
    if (head === app.sha) return 'already there';
  }
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(dir, '.git'))) {
    await git(dir, 'init', '-q');
    await git(dir, 'remote', 'add', 'origin', `https://github.com/${app.repo}.git`);
  }
  await git(dir, 'fetch', '-q', '--depth', '1', 'origin', app.sha);
  await git(dir, 'checkout', '-q', '--force', 'FETCH_HEAD');
  return 'cloned';
}

/** Run `task` over `items`, `size` at a time. */
async function pool(items, size, task) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await task(items[i], i);
      }
    }),
  );
  return results;
}

async function fetchAll() {
  mkdirSync(corpusDir, { recursive: true });
  let failed = 0;
  await pool(apps, 4, async (app) => {
    try {
      const what = await fetchApp(app);
      process.stdout.write(`  ${what.padEnd(13)} ${app.name} (${app.repo} @ ${app.sha.slice(0, 7)})\n`);
    } catch (err) {
      failed++;
      process.stdout.write(
        `  FAILED        ${app.name}: ${
          String(err.stderr || err.message)
            .trim()
            .split('\n')[0]
        }\n`,
      );
    }
  });
  if (failed) process.exitCode = 1;
}

// ---------- scan ----------

async function loadDoctor() {
  const entry = join(root, 'dist', 'src', 'index.js');
  if (!existsSync(entry)) fail('dist/ is missing. Run "npm run build" first.');
  return import(pathToFileURL(entry).href);
}

/** One line per finding: "severity id file:line | title". The part before " | " is what diff compares. */
function summarise(report) {
  const findings = report.categories
    .flatMap((c) => c.findings)
    .map((f) => {
      const where = f.location ? `${f.location.file}${f.location.line ? `:${f.location.line}` : ''}` : '(project-wide)';
      return `${f.severity} ${f.id} ${where} | ${f.title}`;
    })
    .sort();
  const manual = report.categories.flatMap((c) => c.manual.map((m) => m.id)).sort();
  return {
    grade: report.grade,
    score: report.score,
    stack: report.stack,
    filesScanned: report.filesScanned,
    findings,
    manual: [...new Set(manual)],
  };
}

async function scanAll() {
  const { runDoctor } = await loadDoctor();
  const out = {};
  for (const app of apps) {
    const dir = join(corpusDir, app.name);
    if (!existsSync(join(dir, '.git'))) {
      out[app.name] = { error: 'not fetched (run: node scripts/corpus.mjs fetch)' };
      continue;
    }
    const started = Date.now();
    try {
      const report = await runDoctor(dir, { offline: true, baseline: false });
      out[app.name] = { sha: app.sha, ...summarise(report) };
      const ms = Date.now() - started;
      process.stdout.write(
        `  ${report.grade}  ${app.name.padEnd(44)} ${String(out[app.name].findings.length).padStart(3)} findings  ${ms}ms\n`,
      );
    } catch (err) {
      out[app.name] = { sha: app.sha, error: `crashed: ${err.message}` };
      process.stdout.write(`  !  ${app.name}: crashed: ${err.message}\n`);
    }
  }
  return out;
}

// ---------- snapshot and diff ----------

function readSnapshot() {
  return existsSync(snapshotPath) ? JSON.parse(readFileSync(snapshotPath, 'utf8')) : { apps: {} };
}

function writeSnapshot(results) {
  const snapshot = readSnapshot();
  snapshot.note =
    'Findings Launch Doctor reports on the apps in scripts/corpus.json. Rewrite with: node scripts/corpus.mjs snapshot. Compare with: node scripts/corpus.mjs diff.';
  snapshot.apps = { ...snapshot.apps, ...results };
  // Keep the manifest's order, and drop apps that are no longer in it.
  snapshot.apps = Object.fromEntries(
    manifest.apps.filter((a) => snapshot.apps[a.name]).map((a) => [a.name, snapshot.apps[a.name]]),
  );
  writeFileSync(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`);
}

const keyOf = (line) => line.split(' | ')[0];

function compare(before, after) {
  const was = new Map((before?.findings ?? []).map((l) => [keyOf(l), l]));
  const now = new Map((after.findings ?? []).map((l) => [keyOf(l), l]));
  return {
    added: [...now].filter(([k]) => !was.has(k)).map(([, l]) => l),
    gone: [...was].filter(([k]) => !now.has(k)).map(([, l]) => l),
    manualAdded: (after.manual ?? []).filter((m) => !(before?.manual ?? []).includes(m)),
    manualGone: (before?.manual ?? []).filter((m) => !(after.manual ?? []).includes(m)),
  };
}

async function diff() {
  const snapshot = readSnapshot();
  const results = await scanAll();
  let changedApps = 0;
  let added = 0;
  let gone = 0;
  let notScanned = 0;
  const lines = [];
  for (const app of apps) {
    const after = results[app.name];
    const before = snapshot.apps[app.name];
    if (after.error) {
      lines.push(`\n${app.name}: ${after.error}`);
      notScanned++;
      continue;
    }
    if (!before) {
      lines.push(`\n${app.name}: not in the snapshot yet (${after.findings.length} findings, grade ${after.grade})`);
      changedApps++;
      continue;
    }
    const d = compare(before, after);
    if (
      !d.added.length &&
      !d.gone.length &&
      !d.manualAdded.length &&
      !d.manualGone.length &&
      before.grade === after.grade
    )
      continue;
    changedApps++;
    added += d.added.length;
    gone += d.gone.length;
    lines.push(`\n${app.name}: grade ${before.grade} -> ${after.grade}`);
    for (const l of d.added) lines.push(`  + ${l}`);
    for (const l of d.gone) lines.push(`  - ${l}`);
    for (const m of d.manualAdded) lines.push(`  + checklist: ${m}`);
    for (const m of d.manualGone) lines.push(`  - checklist: ${m}`);
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  process.stdout.write(
    changedApps
      ? `\n${changedApps} of ${apps.length} apps changed: ${added} new findings, ${gone} gone.\n`
      : notScanned
        ? `\nNo difference in the ${apps.length - notScanned} apps that were scanned.\n`
        : `\nNo difference from the snapshot (${apps.length} apps).\n`,
  );
  if (notScanned) {
    // A wrong LAUNCH_DOCTOR_CORPUS_DIR must not look like a clean run, or overwrite the snapshot with errors.
    process.stdout.write(
      `${notScanned} of ${apps.length} apps could not be scanned (corpus folder: ${corpusDir}).\n${
        flags.has('--update') ? 'Snapshot not updated.\n' : ''
      }`,
    );
    if (flags.has('--check') || flags.has('--update')) process.exitCode = 1;
    return;
  }
  if (flags.has('--update')) {
    writeSnapshot(results);
    process.stdout.write('Snapshot updated.\n');
  } else if (flags.has('--check') && changedApps) {
    process.exitCode = 1;
  }
}

// ---------- review ----------

async function review() {
  const results = await scanAll();
  for (const app of apps) {
    const r = results[app.name];
    process.stdout.write(`\n=== ${app.name} (${app.kind}, ${r.grade ?? '?'})\n`);
    if (r.error) process.stdout.write(`  ${r.error}\n`);
    for (const l of r.findings ?? []) process.stdout.write(`  ${l}\n`);
  }
}

// ---------- reports: a snapshot of .launchdoctor/report.md for three apps ----------

/** Three apps with different results: a Firebase app with critical findings, a Python app, and an A. */
const REPORT_APPS = ['codelab-friendlychat-web', 'Django-SAAS-Boilerplate', 'build-a-saas-app-with-flask'];
const reportsDir = join(here, 'corpus-reports');

/**
 * Render report.md for each of REPORT_APPS and compare it with scripts/corpus-reports/<app>.md (--update rewrites
 * them). The snapshots hold only the report text (file paths, titles, explanations, masked hints), never the apps'
 * code. The version and date are normalised so a release doesn't change them.
 */
async function reports() {
  const { runDoctor } = await loadDoctor();
  const { renderReportMd } = await import(pathToFileURL(join(root, 'dist', 'src', 'report-md.js')).href);
  mkdirSync(reportsDir, { recursive: true });
  let changed = 0;
  for (const name of REPORT_APPS) {
    const dir = join(corpusDir, name);
    if (!existsSync(join(dir, '.git'))) fail(`${name} is not fetched (run: node scripts/corpus.mjs fetch ${name})`);
    const report = await runDoctor(dir, { offline: true, baseline: false });
    const text = renderReportMd(report).replace(
      `Launch Doctor ${report.version}, ${report.generatedAt.slice(0, 10)}.`,
      'Launch Doctor 0.0.0, 2026-01-01.',
    );
    const file = join(reportsDir, `${name}.md`);
    const before = existsSync(file) ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null;
    if (flags.has('--update') || before === null) {
      writeFileSync(file, text);
      process.stdout.write(`${name}: ${before === null ? 'written' : 'updated'}\n`);
    } else if (before !== text) {
      changed++;
      process.stdout.write(`${name}: report.md differs from scripts/corpus-reports/${name}.md (--update to accept)\n`);
    } else {
      process.stdout.write(`${name}: same as the snapshot\n`);
    }
  }
  if (changed && flags.has('--check')) process.exit(1);
}

// ---------- main ----------

switch (command) {
  case 'list':
    for (const a of apps)
      process.stdout.write(
        `${a.name.padEnd(46)} ${a.kind.padEnd(10)} ${String(a.license).padEnd(13)} ${a.repo} @ ${a.sha.slice(0, 7)}\n`,
      );
    process.stdout.write(`\n${apps.length} apps\n`);
    break;
  case 'fetch':
    await fetchAll();
    break;
  case 'snapshot':
    writeSnapshot(await scanAll());
    process.stdout.write('Snapshot written to scripts/corpus-snapshot.json\n');
    break;
  case 'diff':
    await diff();
    break;
  case 'review':
    await review();
    break;
  case 'reports':
    await reports();
    break;
  default:
    fail(
      'Usage: node scripts/corpus.mjs <list|fetch|snapshot|diff|review|reports> [app names...] [--check] [--update]',
    );
}
