import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderFixes } from '../src/fixes.js';
import { runDoctor } from '../src/index.js';
import { renderReport } from '../src/report.js';
import { renderShortReport } from '../src/short-report.js';
import { renderStepSummary } from '../src/summary.js';
import { category, fakeKey, makeProject } from './helpers.js';

// 0.4.10: nothing that was not checked is shown as passed.

const scan = (files: Record<string, string>, options: Parameters<typeof runDoctor>[1] = {}) =>
  runDoctor(makeProject(files), { offline: true, useGit: false, ...options });
// biome-ignore lint/suspicious/noControlCharactersInRegex: strips the terminal colours
const plain = (s: string) => s.replace(/\u001b\[[0-9;]*m/g, '');
const PKG = JSON.stringify({ name: 'app', dependencies: { next: '^16', react: '^19', resend: '^4' } });
const APP = {
  'package.json': PKG,
  'app/page.tsx': 'export default function P() { return <main>Hi</main>; }\n',
  'app/layout.tsx': 'export default function L({ children }) { return <html><body>{children}</body></html>; }\n',
  'app/api/mail/route.ts':
    "import { Resend } from 'resend';\nexport async function GET() { await new Resend(process.env.RESEND_API_KEY).emails.send({ from: 'a@shop.test', to: 'b@shop.test', subject: 's', text: 't' }); }\n",
};

test('email DNS that was not looked up is "not checked", not an A or "all good"', async () => {
  const report = await scan(APP);
  const email = category(report, 'email');
  assert.equal(email.findings.length, 0);
  assert.equal(email.grade, null);
  const line = plain(renderReport(report))
    .split('\n')
    .find((l) => l.includes(email.name))!;
  assert.match(line, /not checked/);
  assert.doesNotMatch(line, /all good/);
  assert.match(renderStepSummary(report), new RegExp(`\\| ${email.name} \\| - \\|.*not checked`));
});

test('the line under the grade names only what ran', async () => {
  const report = await scan(APP, { only: ['secrets'] });
  const text = plain(renderShortReport(report)).replace(/\s+/g, ' ');
  assert.match(text, /It looks for mistakes in keys,? not/);
  assert.doesNotMatch(text, /database rules, access/);
});

test('a folder with too little code says so instead of "Nice work"', async () => {
  const report = await scan({ 'package.json': '{"name":"x"}', 'index.js': 'console.log(1);\n' });
  assert.match(report.verdict, /too little code/i);
  for (const out of [renderShortReport(report), renderReport(report), renderFixes(report), renderStepSummary(report)]) {
    assert.doesNotMatch(plain(out), /Nice work|all good|All clear|grade A\b|Grade: A/i);
  }
});

test('a partial scan never says "all good" where the project has problems outside the changed files', async () => {
  const report = await scan(
    { ...APP, 'lib/keys.ts': `export const k = "${fakeKey('sk_live_')}";\n` },
    { onlyFiles: ['app/page.tsx'] },
  );
  const secrets = category(report, 'secrets');
  const text = plain(renderReport(report));
  assert.doesNotMatch(text, /all good/);
  assert.match(text.split('\n').find((l) => l.includes(secrets.name))!, /in files you did not change/);
});
