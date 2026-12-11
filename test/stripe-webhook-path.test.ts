import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { makeProject } from './helpers.js';

// 0.4.13: a Stripe webhook that never names a Stripe event ("const event = req.body") was reported as
// "No Stripe webhook found" instead of as unverified.

const pkg = (deps: Record<string, string>) => JSON.stringify({ name: 'x', dependencies: deps });
const ids = async (files: Record<string, string>) => {
  const report = await runDoctor(makeProject(files), { offline: true });
  const f = report.categories.flatMap((c) => c.findings);
  return { all: f.map((x) => x.id), titles: f.map((x) => x.title) };
};

const handler = `
  const event = req.body;
  await handle(event);
  res.json({ received: true });
`;
const expressApp = (body: string) =>
  `const express = require('express');\nconst Stripe = require('stripe');\nconst stripe = new Stripe(process.env.STRIPE_SECRET_KEY);\nconst app = express();\napp.use(express.json());\napp.post('/webhook', async (req, res) => {${body}});\napp.listen(3000);\n`;

test('an Express /webhook route that reads req.body with no signature check is flagged', async () => {
  const r = await ids({ 'package.json': pkg({ express: '4', stripe: '17' }), 'server.js': expressApp(handler) });
  assert.ok(r.all.includes('stripe-webhook-unverified'), r.all.join());
  assert.ok(!r.all.includes('stripe-no-webhook'));
});

test('the same app with constructEvent stays quiet', async () => {
  const body = `
    const event = stripe.webhooks.constructEvent(req.body, req.headers['x-sig'], process.env.WH);
    await handle(event);
    res.json({ received: true });
  `;
  const r = await ids({ 'package.json': pkg({ express: '4', stripe: '17' }), 'server.js': expressApp(body) });
  assert.ok(!r.all.includes('stripe-webhook-unverified'), r.all.join());
  assert.ok(!r.all.includes('stripe-no-webhook'));
});

test('a router mounted at /webhook is checked in the router file', async () => {
  const r = await ids({
    'package.json': pkg({ express: '4', stripe: '17' }),
    'server.js': `const express = require('express');\nconst payRouter = require('./routes/pay');\nconst app = express();\napp.use('/webhook', payRouter);\napp.listen(3000);\n`,
    'routes/pay.js': `const router = require('express').Router();\nconst Stripe = require('stripe');\nrouter.post('/', async (req, res) => {${handler}});\nmodule.exports = router;\n`,
  });
  assert.ok(r.all.includes('stripe-webhook-unverified'), r.all.join());
});

test('a Next.js route handler under webhook/ is flagged', async () => {
  const r = await ids({
    'package.json': pkg({ next: '15.0.0', react: '19.0.0', stripe: '17' }),
    'app/page.tsx': 'export default function P() { return <main>hi</main>; }\n',
    'app/api/stripe/webhook/route.ts': `import Stripe from 'stripe';\nexport async function POST(req: Request) {\n  const event = await req.json();\n  await handle(event);\n  return Response.json({ ok: true });\n}\n`,
  });
  assert.ok(r.all.includes('stripe-webhook-unverified'), r.all.join());
});

test('a Hono /webhook route is flagged', async () => {
  const r = await ids({
    'package.json': pkg({ hono: '4', stripe: '17' }),
    'src/index.ts': `import { Hono } from 'hono';\nimport Stripe from 'stripe';\nconst app = new Hono();\napp.post('/webhook', async (c) => {\n  const event = await c.req.json();\n  await handle(event);\n  return c.json({ ok: true });\n});\nexport default app;\n`,
  });
  assert.ok(r.all.includes('stripe-webhook-unverified'), r.all.join());
});

test('a /webhook route in an app without stripe is not a Stripe finding', async () => {
  const r = await ids({
    'package.json': pkg({ express: '4' }),
    'server.js': `const express = require('express');\nconst app = express();\napp.use(express.json());\napp.post('/webhook', async (req, res) => {${handler}});\napp.listen(3000);\n`,
  });
  assert.ok(!r.all.some((id) => id.startsWith('stripe-')), r.all.join());
});

test('a Clerk webhook in a Stripe app is not called an unverified Stripe webhook, and no-webhook is not claimed', async () => {
  const r = await ids({
    'package.json': pkg({ express: '4', stripe: '17' }),
    'server.js': `const express = require('express');\nconst Stripe = require('stripe');\nconst app = express();\napp.post('/webhooks/clerk', async (req, res) => {${handler}});\napp.listen(3000);\n`,
  });
  assert.ok(!r.all.includes('stripe-webhook-unverified'), r.all.join());
  assert.ok(!r.titles.includes('No Stripe webhook found'), r.titles.join());
});

test('a webhook for another service in a Stripe app is not called a Stripe webhook', async () => {
  const r = await ids({
    'package.json': pkg({ next: '15.0.0', react: '19.0.0', stripe: '17' }),
    'app/page.tsx': 'export default function P() { return <main>hi</main>; }\n',
    'lib/stripe.ts':
      "import Stripe from 'stripe';\nexport const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);\n",
    'app/api/hubspot/webhook/route.ts':
      'export async function POST(req: Request) {\n  const event = await req.json();\n  await handle(event);\n  return Response.json({ ok: true });\n}\n',
  });
  assert.ok(!r.all.includes('stripe-webhook-unverified'), r.all.join());
  assert.ok(!r.titles.includes('No Stripe webhook found'), r.titles.join());
});
