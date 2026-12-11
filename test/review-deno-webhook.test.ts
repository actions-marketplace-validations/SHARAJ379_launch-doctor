import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDemoProject } from '../src/demo.js';
import { runDoctor } from '../src/index.js';
import type { Finding, Report } from '../src/types.js';
import { makeProject } from './helpers.js';

// The December 2026 review: the demo's fix prompt for its Supabase Edge Function webhook said to use the
// synchronous stripe.webhooks.constructEvent with process.env, which throws on Deno.

const unverified = (r: Report): Finding[] =>
  r.categories.flatMap((c) => c.findings).filter((f) => f.id === 'stripe-webhook-unverified');

/** What Supabase's official example (supabase.com/docs/guides/functions/examples/stripe-webhooks) does. */
function assertDenoPrompt(prompt: string): void {
  assert.match(prompt, /constructEventAsync\(/);
  assert.match(prompt, /Stripe\.createSubtleCryptoProvider\(\)/);
  assert.match(prompt, /Deno\.env\.get\('STRIPE_WEBHOOK_SECRET'\)/);
  assert.match(prompt, /await req\.text\(\)/);
  assert.doesNotMatch(prompt, /process\.env/);
  assert.doesNotMatch(prompt, /constructEvent\(/, 'no synchronous constructEvent call');
}

test('the Stripe webhook fix prompt for a Supabase Edge Function follows the Deno example', async () => {
  const r = await runDoctor(createDemoProject(), { offline: true, useGit: false });
  const [f] = unverified(r);
  assert.equal(f?.location?.file, 'supabase/functions/stripe-webhook/index.ts');
  assertDenoPrompt(f.fixPrompt);
  assert.match(f.fixPrompt, /--no-verify-jwt/);
});

test('a Deno webhook outside supabase/functions gets the Deno prompt too; a Node one keeps constructEvent', async () => {
  const handler = (head: string) =>
    `${head}\nexport async function handler(req: Request) {\n  const event = await req.json();\n  if (event.type === 'checkout.session.completed') { /* unlock */ }\n  return new Response('ok');\n}\n`;
  const deno = await runDoctor(
    makeProject({
      'deno.json': '{}',
      'package.json': JSON.stringify({ name: 'app', dependencies: { stripe: '^18.0.0' } }),
      'api/webhook.ts': handler("import Stripe from 'npm:stripe@18';\nDeno.serve(handler);"),
    }),
    { offline: true, useGit: false },
  );
  const [d] = unverified(deno);
  assert.ok(d, 'the Deno webhook is reported');
  assertDenoPrompt(d.fixPrompt);
  assert.doesNotMatch(d.fixPrompt, /--no-verify-jwt/, 'only Supabase Edge Functions need that');

  const node = await runDoctor(
    makeProject({
      'package.json': JSON.stringify({ name: 'app', dependencies: { next: '^16.0.0', stripe: '^18.0.0' } }),
      'app/api/webhook/route.ts': handler("import Stripe from 'stripe';\nexport const POST = handler;"),
    }),
    { offline: true, useGit: false },
  );
  const [n] = unverified(node);
  assert.ok(n);
  assert.match(n.fixPrompt, /stripe\.webhooks\.constructEvent\(rawBody/);
  assert.match(n.fixPrompt, /process\.env\.STRIPE_WEBHOOK_SECRET/);
});
