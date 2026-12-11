#!/usr/bin/env node
// Measures Launch Doctor against hand-written labels for a sample of the corpus apps (scripts/ground-truth/*.json).
//
//   npm run build && LAUNCH_DOCTOR_CORPUS_DIR=../ld-corpus node scripts/accuracy.mjs [--json] [--check]
//
// Each label file lists, for one app at the commit pinned in scripts/corpus.json:
//   findings    every critical or warning finding the tool raised there, labelled "real", "false-alarm" or "unsure"
//               (matched by rule id, and by file and line range when the finding has a location)
//   misses      real problems inside what the tool claims to check that it does not report (each names the rule
//               that should have caught it)
//   outOfScope  real problems the tool does not claim to check (injection, vulnerable dependencies, ...), listed so
//               the numbers are not read as "the app is secure"
//
// Precision per category = real / (real + false alarms). Recall = real / (real + misses), so it is recall against the
// problems the labeller knows about, not against every problem in the app. "unsure" labels count in neither.
// --check exits 1 when a finding has no label or a labelled finding is no longer raised, so a rule change that moves
// findings has to update the labels (and docs/accuracy.md) in the same pull request.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const labelsDir = join(here, 'ground-truth');
const corpusDir = process.env.LAUNCH_DOCTOR_CORPUS_DIR?.trim()
  ? resolve(process.env.LAUNCH_DOCTOR_CORPUS_DIR.trim())
  : join(root, '.corpus');
const flags = new Set(process.argv.slice(2));

const entry = join(root, 'dist', 'src', 'index.js');
if (!existsSync(entry)) fail('Run "npm run build" first (dist/src/index.js is missing).');
const { runDoctor } = await import(pathToFileURL(entry).href);

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

/** Does a label describe this finding? Same rule; same file and a line inside the range when the label has them. */
function matches(label, finding) {
  if (label.rule !== finding.id) return false;
  const file = finding.location?.file;
  if (!label.file) return !file;
  if (label.file !== file) return false;
  if (!label.lines) return true;
  const line = finding.location?.line;
  return line !== undefined && line >= label.lines[0] && line <= label.lines[1];
}

const files = readdirSync(labelsDir).filter((f) => f.endsWith('.json'));
if (!files.length) fail(`No label files in ${labelsDir}`);

const totals = new Map(); // category -> { real, falseAlarm, unsure, missed }
const bucket = (category) => {
  if (!totals.has(category)) totals.set(category, { real: 0, falseAlarm: 0, unsure: 0, missed: 0 });
  return totals.get(category);
};
const problems = [];
const missed = [];
const outOfScope = [];
const perApp = [];

for (const file of files.sort()) {
  const labels = JSON.parse(readFileSync(join(labelsDir, file), 'utf8'));
  const dir = join(corpusDir, labels.app);
  if (!existsSync(dir)) fail(`${labels.app} is not in ${corpusDir}: run "node scripts/corpus.mjs fetch ${labels.app}"`);
  const report = await runDoctor(dir, { offline: true, baseline: false });
  const used = new Set();
  const counts = { real: 0, falseAlarm: 0, unsure: 0 };
  for (const category of report.categories) {
    for (const finding of category.findings) {
      if (finding.severity !== 'critical' && finding.severity !== 'warning') continue;
      const i = labels.findings.findIndex((l, n) => !used.has(n) && matches(l, finding));
      if (i < 0) {
        problems.push(
          `${labels.app}: no label for ${finding.id} ${finding.location?.file ?? '(project-wide)'}:${finding.location?.line ?? ''}`,
        );
        continue;
      }
      used.add(i);
      const label = labels.findings[i].label;
      const b = bucket(category.id);
      const key = { real: 'real', 'false-alarm': 'falseAlarm', unsure: 'unsure' }[label];
      if (!key) fail(`${file}: unknown label "${label}"`);
      b[key]++;
      counts[key]++;
    }
  }
  labels.findings.forEach((l, n) => {
    if (!used.has(n))
      problems.push(`${labels.app}: labelled ${l.rule} ${l.file ?? '(project-wide)'} is no longer raised`);
  });
  const categoryOf = (rule) => report.categories.find((c) => c.findings.some((f) => f.id === rule))?.id;
  for (const m of labels.misses) {
    const found = report.categories.flatMap((c) => c.findings).some((f) => matches(m, f));
    if (found) {
      problems.push(`${labels.app}: the miss ${m.rule} ${m.file} is now found; move it to findings`);
      continue;
    }
    bucket(m.category ?? categoryOf(m.rule) ?? 'unknown').missed++;
    missed.push({ app: labels.app, ...m });
  }
  for (const o of labels.outOfScope) outOfScope.push({ app: labels.app, ...o });
  perApp.push({
    app: labels.app,
    security: report.grades?.security.grade ?? null,
    ...counts,
    missed: labels.misses.length,
  });
}

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');
const rows = [...totals.entries()].sort(([a], [b]) => a.localeCompare(b));
const sum = rows.reduce(
  (s, [, b]) => ({
    real: s.real + b.real,
    falseAlarm: s.falseAlarm + b.falseAlarm,
    unsure: s.unsure + b.unsure,
    missed: s.missed + b.missed,
  }),
  { real: 0, falseAlarm: 0, unsure: 0, missed: 0 },
);

if (flags.has('--json')) {
  process.stdout.write(
    `${JSON.stringify({ apps: perApp, categories: Object.fromEntries(rows), total: sum, missed, outOfScope, problems }, null, 2)}\n`,
  );
} else {
  const out = (s = '') => process.stdout.write(`${s}\n`);
  out(`Launch Doctor accuracy on ${files.length} labelled apps (critical and warning findings)`);
  out();
  out('category            real  false alarms  unsure  missed  precision  recall');
  for (const [name, b] of [...rows, ['TOTAL', sum]]) {
    out(
      `${name.padEnd(18)}${String(b.real).padStart(6)}${String(b.falseAlarm).padStart(14)}${String(b.unsure).padStart(8)}${String(b.missed).padStart(8)}` +
        `${pct(b.real, b.real + b.falseAlarm).padStart(11)}${pct(b.real, b.real + b.missed).padStart(8)}`,
    );
  }
  out();
  out('Per app: security grade, real / false alarms / unsure / missed');
  for (const a of perApp)
    out(`  ${a.app.padEnd(32)} ${a.security ?? '-'}  ${a.real} / ${a.falseAlarm} / ${a.unsure} / ${a.missed}`);
  out();
  out(`Misses inside what it claims to check (${missed.length}):`);
  for (const m of missed) out(`  ${m.app}: ${m.rule} ${m.file}:${m.lines?.join('-') ?? ''}  ${m.note}`);
  out();
  out(`Real problems outside what it checks (${outOfScope.length}), not counted above:`);
  for (const o of outOfScope) out(`  ${o.app}: ${o.kind} ${o.file}:${o.lines?.join('-') ?? ''}  ${o.note}`);
  if (problems.length) {
    out();
    out(`Labels out of date (${problems.length}):`);
    for (const p of problems) out(`  ${p}`);
  }
}
if (flags.has('--check') && problems.length) process.exit(1);
