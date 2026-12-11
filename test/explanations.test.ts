import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CHECKLIST_IDS, explainRule, RULE_EXPLANATIONS } from '../src/explanations.js';
import { CHECKS } from '../src/index.js';

const src = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
const checkSources = [
  ...readdirSync(new URL('../../src/checks/', import.meta.url)).map((f) => src(`checks/${f}`)),
  src('history.ts'),
].join('\n');
const liveSource = src('live.ts');

/** Rule ids the live scan reports (its category ids are not rules). */
const liveRules = [...new Set([...liveSource.matchAll(/id: '(live-[a-z0-9-]+)'/g)].map((m) => m[1]!))].filter(
  (id) => !['live-exposure', 'live-database', 'live-headers'].includes(id),
);

/** Is this id ever reported with a severity (a finding), judging by the source around it? */
const hasSeverity = (id: string, source: string) =>
  [...source.matchAll(new RegExp(`id: [\`']${id}[\`'],[\\s\\S]{0,200}?\\n`, 'g'))].some((m) => {
    const after = source.slice(m.index, m.index + 300);
    return /severity:/.test(after.split(/\n\s*(?:id:|\}\);)/)[0] ?? after);
  });

test('every rule has an explanation', () => {
  const rules = [...CHECKS.flatMap((c) => c.ids).filter((id) => !CHECKLIST_IDS.has(id)), ...liveRules];
  assert.ok(rules.length >= 90, `${rules.length} rules`);
  const missing = rules.filter((id) => !RULE_EXPLANATIONS[id]);
  assert.deepEqual(missing, [], `rules without an explanation: ${missing.join(', ')}`);
});

test('the checklist-only ids really are checklist items, not findings', () => {
  const known = new Set(CHECKS.flatMap((c) => c.ids));
  for (const id of CHECKLIST_IDS) {
    assert.ok(known.has(id), `${id} is not an id any check uses`);
    assert.ok(
      !hasSeverity(id, checkSources),
      `${id} is reported with a severity, so it is a rule and needs an explanation`,
    );
  }
});

test('every explanation belongs to a real rule and has every field filled in', () => {
  const rules = new Set([...CHECKS.flatMap((c) => c.ids), ...liveRules]);
  for (const [id, e] of Object.entries(RULE_EXPLANATIONS)) {
    assert.ok(rules.has(id), `${id} is not a rule id`);
    assert.ok(!CHECKLIST_IDS.has(id), `${id} is both a rule and a checklist item`);
    for (const field of ['title', 'whyItMatters', 'howToConfirm', 'howToFix', 'falsePositiveHint'] as const) {
      assert.ok(e[field].trim().length >= 8, `${id}.${field} is empty`);
      assert.doesNotMatch(e[field], /\p{Extended_Pictographic}/u, `${id}.${field} has an emoji`);
    }
  }
  assert.equal(explainRule('stripe-live-key')?.title, 'Stripe live secret key in the code');
  assert.equal(explainRule('no-such-rule'), null);
});

test('explanations are plain data, so they can move into the 0.5.0 rule definitions', () => {
  const copy = JSON.parse(JSON.stringify(RULE_EXPLANATIONS));
  assert.deepEqual(copy, RULE_EXPLANATIONS);
});
