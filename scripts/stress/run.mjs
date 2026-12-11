#!/usr/bin/env node
// Stress harness. Usage:
//   node scripts/stress/run.mjs [--security] [--smoke] [--only S01a,F03] [--list]
// --security runs only the security scenarios (hostile files, git configs, regex backtracking, hostile
// servers, MCP requests to private addresses). It does not build: run "npm run build" first.
// Generated projects go to <temp>/launch-doctor-stress (outside the repository); results go to
// .stress/results.json and .stress/results.md.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { STRESS } from './lib.mjs';

const argv = process.argv.slice(2);
const smoke = argv.includes('--smoke');
const security = argv.includes('--security');
const onlyIdx = argv.indexOf('--only');
const only = onlyIdx >= 0 ? argv[onlyIdx + 1].split(',') : null;

const scenarios = [];
for (const m of ['scale', 'fuzz', 'fs', 'live', 'entry']) {
  const file = join(import.meta.dirname, `${m}.mjs`);
  if (!existsSync(file)) continue;
  const mod = await import(`file://${file.replace(/\\/g, '/')}`);
  scenarios.push(
    ...Object.values(mod)
      .flat()
      .filter((s) => s && typeof s.run === 'function'),
  );
}

if (argv.includes('--list')) {
  for (const s of scenarios)
    console.log(`${s.id}\t${s.smoke ? 'smoke' : '     '}\t${s.security ? 'security' : '        '}\t${s.name}`);
  process.exit(0);
}

mkdirSync(STRESS, { recursive: true });
const resultsFile = join(STRESS, 'results.json');
let results = {};
if (existsSync(resultsFile)) {
  try {
    results = JSON.parse(readFileSync(resultsFile, 'utf8'));
  } catch {
    results = {};
  }
}

for (const s of scenarios) {
  if (smoke && !s.smoke) continue;
  if (security && !s.security) continue;
  if (only && !only.includes(s.id)) continue;
  process.stdout.write(`${s.id} ${s.name} ... `);
  let r;
  try {
    r = await s.run();
  } catch (e) {
    r = {
      wallMs: null,
      peakMb: null,
      exitCode: null,
      timedOut: false,
      notes: `harness error: ${e.stack ?? e}`,
      pass: false,
    };
  }
  const overBudget = !!(s.budgetMs && r.wallMs != null && r.wallMs > s.budgetMs);
  const row = {
    id: s.id,
    name: s.name,
    wallMs: r.wallMs,
    peakMb: r.peakMb,
    exitCode: r.exitCode,
    timedOut: !!r.timedOut,
    budgetMs: s.budgetMs ?? null,
    overBudget,
    pass: !!r.pass && !r.timedOut && !overBudget,
    notes: r.notes ?? '',
  };
  results[s.id] = row;
  console.log(
    `${row.pass ? 'ok' : 'FAIL'}  ${row.wallMs ?? '-'} ms  ${row.peakMb ?? '-'} MB  ${row.notes.split('\n')[0].slice(0, 110)}`,
  );
  writeFileSync(resultsFile, JSON.stringify(results, null, 2));
}

const rows = Object.values(results).sort((a, b) => a.id.localeCompare(b.id));
const cell = (text) => String(text).replace(/\n/g, '<br>').replace(/\|/g, '\\|');
const md = [
  '| # | Scenario | Time (ms) | Peak memory (MB) | Exit | Budget (ms) | Result | Notes |',
  '|---|---|---:|---:|---:|---:|---|---|',
  ...rows.map(
    (r) =>
      `| ${r.id} | ${cell(r.name)} | ${r.wallMs ?? '-'} | ${r.peakMb ?? '-'} | ${r.timedOut ? 'TIMEOUT' : (r.exitCode ?? '-')} | ${r.budgetMs ?? '-'} | ${r.pass ? 'pass' : '**FAIL**'} | ${cell(r.notes)} |`,
  ),
].join('\n');
writeFileSync(join(STRESS, 'results.md'), `${md}\n`);
const failed = rows.filter((r) => !r.pass).length;
console.log(`\n${rows.length} scenarios recorded, ${failed} failing. Table: .stress/results.md`);
process.exit(smoke && failed ? 1 : 0);
