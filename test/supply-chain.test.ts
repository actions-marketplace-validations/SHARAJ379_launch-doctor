import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pinnedPackage } from '../src/hooks-setup.js';
import { mcpSetupText, monitorPackage, monitorTemplate, WORKFLOW_TEMPLATE, windowsPackage } from '../src/init.js';
import { version } from '../src/version.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const EXACT = `launch-doctor@${version()}`;

test('the init workflow, the monitor and the MCP setup run this exact version', () => {
  assert.equal(pinnedPackage(), EXACT);
  assert.equal(monitorPackage(), EXACT);
  assert.ok(WORKFLOW_TEMPLATE.includes(`npx --yes ${EXACT} --ci`), WORKFLOW_TEMPLATE);
  assert.ok(monitorTemplate().includes(`npx --yes "${EXACT}" --record --ci`));
  for (const platform of ['win32', 'darwin'] as const) {
    const text = mcpSetupText('/app', pinnedPackage(), platform);
    assert.ok(text.includes(EXACT), platform);
    assert.ok(!/launch-doctor@[\^~]/.test(text), `${platform}: no version range`);
  }
  assert.equal(windowsPackage(EXACT), EXACT);
  // Nothing generated runs an unversioned "npx launch-doctor".
  for (const text of [WORKFLOW_TEMPLATE, monitorTemplate()]) {
    assert.ok(!/npx (?:--yes )?"?launch-doctor(?!@)/.test(text), text);
    assert.ok(!/launch-doctor@[\^~]/.test(text), 'no version range');
  }
});

/** Every `uses:` line that names another repository's action must pin a 40-character commit SHA, with its tag in a comment. */
function unpinnedActions(text: string): string[] {
  return text
    .split('\n')
    .filter((l) => /^\s*-?\s*uses:\s*[^.\s]/.test(l))
    .filter((l) => !/uses:\s*[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+(?:\.\d+)*\s*$/.test(l));
}

test('every GitHub Action in .github/workflows, action.yml and the generated workflows is pinned by commit SHA', () => {
  const dir = join(ROOT, '.github/workflows');
  const files = [...readdirSync(dir).map((f) => join(dir, f)), join(ROOT, 'action.yml')];
  for (const f of files) assert.deepEqual(unpinnedActions(readFileSync(f, 'utf8')), [], f);
  assert.deepEqual(unpinnedActions(WORKFLOW_TEMPLATE), []);
  assert.deepEqual(unpinnedActions(monitorTemplate()), []);
  // The check itself catches a tag.
  assert.equal(unpinnedActions('      - uses: actions/checkout@v7').length, 1);
});

test('the release job publishes to npm before it creates the GitHub release and moves v0', () => {
  const yml = readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8');
  const at = (name: string) => {
    const i = yml.indexOf(`- name: ${name}`);
    assert.ok(i >= 0, name);
    return i;
  };
  const publish = at('Publish to npm (trusted publishing)');
  assert.ok(publish < at('Create the GitHub release'), 'a failed publish must leave no GitHub release');
  assert.ok(publish < at('Move the major tag for the GitHub Action'), 'a failed publish must not move v0');
});
