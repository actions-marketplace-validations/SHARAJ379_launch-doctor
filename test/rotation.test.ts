import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allKeyPatterns, KEY_PROVIDERS, leakPlaybook, rotateHint } from '../src/checks/secrets.js';
import { createDemoProject } from '../src/demo.js';
import { renderFixes } from '../src/fixes.js';
import { runDoctor } from '../src/index.js';
import { fakeKey, makeProject } from './helpers.js';

const opts = { offline: true, useGit: false };

test('every kind of key has an entry in the provider table, and every link is https', () => {
  for (const p of allKeyPatterns()) {
    assert.ok(KEY_PROVIDERS.display[p.id], `${p.id} has no display entry`);
    assert.ok(rotateHint(p).length > 0, `${p.id} has nowhere to rotate it`);
  }
  const links = [
    ...Object.values(KEY_PROVIDERS.display).flatMap((d) => (d.url ? [d.url] : [])),
    ...Object.values(KEY_PROVIDERS.usage),
  ];
  assert.ok(links.length > 20);
  for (const url of links) assert.match(url, /^https:\/\/[^\s]+$/, url);
  // A usage link is only listed for a kind of key the checks can report.
  const ids = new Set([...allKeyPatterns().map((p) => p.id), 'supabase-service-role-key']);
  for (const id of Object.keys(KEY_PROVIDERS.usage)) assert.ok(ids.has(id), id);
});

test('the playbook points to the usage log, --history and scan <url>, leaving out where the finding came from', () => {
  const all = leakPlaybook({ usage: 'https://dashboard.stripe.com/logs' });
  assert.match(all, /check https:\/\/dashboard\.stripe\.com\/logs for activity I don't recognise/);
  assert.match(all, /npx launch-doctor --history/);
  assert.match(all, /npx launch-doctor scan https:\/\/my-site\.com/);
  const general = leakPlaybook({});
  assert.match(general, /check the provider's usage or activity log/);
  assert.doesNotMatch(leakPlaybook({ from: 'history' }), /--history/);
  assert.doesNotMatch(leakPlaybook({ from: 'live' }), /launch-doctor scan/);
});

test('leaked-key fix prompts end with the playbook, and LAUNCH_FIXES.md shows the links', async () => {
  const report = await runDoctor(createDemoProject(), opts);
  const key = report.categories.flatMap((c) => c.findings).find((f) => f.id === 'stripe-live-key')!;
  assert.match(key.fixPrompt, /After that, remind me to:\n- check https:\/\/dashboard\.stripe\.com\/logs/);
  assert.equal(key.display?.usage, 'https://dashboard.stripe.com/logs');
  const md = renderFixes(report);
  assert.ok(md.includes('**Rotate the key first:** <https://dashboard.stripe.com/apikeys>'));
  assert.ok(md.includes('**Check whether someone used it:** <https://dashboard.stripe.com/logs>'));
  // The public variable gets the provider guessed from its name.
  const pub = report.categories.flatMap((c) => c.findings).find((f) => f.id === 'public-secret-variable')!;
  assert.equal(pub.display?.usage, 'https://platform.openai.com/usage');
  assert.match(pub.fixPrompt, /check https:\/\/platform\.openai\.com\/usage/);
});

test('a key with no known usage page gets the general pointer', async () => {
  const report = await runDoctor(
    makeProject({
      'package.json': '{"name":"g","dependencies":{"groq-sdk":"1"}}',
      'src/ai.ts': `export const k = "${fakeKey('gsk_', 52)}";\n`,
    }),
    opts,
  );
  const f = report.categories.flatMap((c) => c.findings).find((x) => x.id === 'groq-key')!;
  assert.ok(f, 'groq key found');
  assert.equal(f.display?.usage, undefined);
  assert.equal(f.display?.rotate, 'https://console.groq.com/keys');
  assert.match(f.fixPrompt, /check the provider's usage or activity log/);
});
