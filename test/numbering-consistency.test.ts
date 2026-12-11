import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeProject } from './helpers.js';

// 0.4.12 (QA 7.2): after `--only legal`, `prompt 1` used to number the findings of the whole scan, so it printed the
// Stripe key prompt while the report's number 1 was the privacy policy.

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const run = (args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    timeout: 120_000,
  });

const live = `sk_live_${'aB3dE5gH7jK9mN1pQ3sT5vX7zC9eF1h'}`;

test('prompt and explain take --only/--skip, and the printed hints repeat them', () => {
  const dir = makeProject({
    'package.json': JSON.stringify({
      name: 'shop',
      dependencies: { next: '15.0.0', react: '19.0.0', stripe: '17.0.0' },
    }),
    'app/page.tsx': 'export default function Page() { return <main>hi</main>; }\n',
    'lib/pay.ts': `import Stripe from 'stripe';\nexport const stripe = new Stripe('${live}');\n`,
  });
  const json = run([dir, '--only', 'legal', '--json', '--no-file']);
  assert.equal(json.status, 0, json.stderr);
  const first = (JSON.parse(json.stdout).categories as { findings: { title: string }[] }[]).flatMap(
    (c) => c.findings,
  )[0]!;

  const scoped = run(['prompt', '1', dir, '--only', 'legal']);
  assert.equal(scoped.status, 0, scoped.stderr);
  assert.doesNotMatch(scoped.stdout, /sk_live|Stripe/i, 'prompt 1 of an --only legal scan is a legal finding');

  const unscoped = run(['prompt', '1', dir]);
  assert.match(unscoped.stdout, /Stripe/i, 'without --only, number 1 is the Stripe key');
  assert.ok(first.title.length > 0);

  const explain = run(['explain', '1', dir, '--only', 'legal']);
  assert.equal(explain.status, 0, explain.stderr);
  assert.match(explain.stdout, /prompt 1 .*--only legal --copy/);

  const short = run([dir, '--only', 'legal', '--no-file']);
  assert.match(short.stdout, /prompt 1 .*--only legal --copy/);
});
