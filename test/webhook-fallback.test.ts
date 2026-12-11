import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { category, makeProject } from './helpers.js';

// A failed signature check that is ignored is critical (QA 5.3).

const ROUTE = 'app/api/stripe/webhook/route.ts';

const stripeRoute = (handler: string) =>
  makeProject({
    'package.json': '{"name":"app","dependencies":{"next":"15","react":"19","stripe":"17"}}',
    [ROUTE]: `import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
export async function POST(req: Request) {
  const body = await req.text();
  const signature = req.headers.get('stripe-signature')!;
  let event: Stripe.Event;
${handler}
  if (event.type === 'checkout.session.completed') await grantAccess(event.data.object);
  return new Response('ok');
}
`,
  });

const payments = async (dir: string) => category(await runDoctor(dir, { offline: true, useGit: false }), 'payments');
const VERIFY = 'event = stripe.webhooks.constructEvent(body, signature, process.env.STRIPE_WEBHOOK_SECRET!);';

for (const [name, handler] of [
  ['JSON.parse in the catch', `  try {\n    ${VERIFY}\n  } catch {\n    event = JSON.parse(body);\n  }`],
  [
    'a cast of the parsed body after logging',
    `  try {\n    ${VERIFY}\n  } catch (err) {\n    console.warn('bad signature {', err);\n    event = JSON.parse(body) as Stripe.Event;\n  }`,
  ],
  [
    'a catch that grants access and returns 200',
    `  try {\n    ${VERIFY}\n  } catch {\n    const raw = JSON.parse(body);\n    await grantAccess(raw);\n    return new Response('ok');\n  }`,
  ],
  [
    'a promise catch',
    `  event = await stripe.webhooks\n    .constructEventAsync(body, signature, process.env.STRIPE_WEBHOOK_SECRET!)\n    .catch(() => JSON.parse(body));`,
  ],
] as const) {
  test(`${name} is critical, and the signature is not reported as checked`, async () => {
    const c = await payments(stripeRoute(handler));
    const found = c.findings.find((f) => f.id === 'webhook-verify-fallback');
    assert.equal(found?.severity, 'critical');
    assert.equal(found?.location?.file, ROUTE);
    assert.equal(c.grade, 'F');
    assert.ok(!c.passed.some((p) => /check the signature/.test(p)), c.passed.join('; '));
  });
}

for (const [name, handler] of [
  ['returns 400', `  try {\n    ${VERIFY}\n  } catch (err) {\n    return new Response('bad', { status: 400 });\n  }`],
  [
    'logs the parsed body and then refuses',
    `  try {\n    ${VERIFY}\n  } catch (err) {\n    console.log(JSON.parse(body).id);\n    return new Response('bad', { status: 400 });\n  }`,
  ],
  ['throws', `  try {\n    ${VERIFY}\n  } catch (err) {\n    console.log(JSON.parse(body).id);\n    throw err;\n  }`],
  [
    'falls back only in development',
    `  try {\n    ${VERIFY}\n  } catch (err) {\n    if (process.env.NODE_ENV === 'development') {\n      event = JSON.parse(body);\n    } else {\n      return new Response('bad', { status: 400 });\n    }\n  }`,
  ],
] as const) {
  test(`a catch that ${name} is not flagged`, async () => {
    const c = await payments(stripeRoute(handler));
    assert.ok(!c.findings.some((f) => f.id === 'webhook-verify-fallback'));
    assert.ok(c.passed.some((p) => /check the signature/.test(p)));
  });
}

test('a Python except that parses the payload is critical', async () => {
  const dir = makeProject({
    'requirements.txt': 'fastapi\nstripe\n',
    'app/webhooks.py': `import json, stripe
from fastapi import APIRouter, Request

router = APIRouter()

@router.post("/stripe/webhook")
async def hook(request: Request):
    payload = await request.body()
    try:
        event = stripe.Webhook.construct_event(payload, request.headers["stripe-signature"], SECRET)
    except Exception:
        event = json.loads(payload)
    if event["type"] == "checkout.session.completed":
        grant(event)
    return {"ok": True}
`,
  });
  const c = await payments(dir);
  assert.ok(
    c.findings.some((f) => f.id === 'webhook-verify-fallback'),
    c.findings.map((f) => f.id).join(),
  );
});

test('a Clerk (svix) webhook with a fallback is critical even without a payment provider', async () => {
  const dir = makeProject({
    'package.json': '{"name":"app","dependencies":{"next":"15","react":"19","svix":"1","@clerk/nextjs":"6"}}',
    'app/api/webhooks/clerk/route.ts': `import { Webhook } from 'svix';
export async function POST(req: Request) {
  const body = await req.text();
  let evt;
  try {
    evt = new Webhook(process.env.CLERK_WEBHOOK_SECRET!).verify(body, Object.fromEntries(req.headers));
  } catch {
    evt = JSON.parse(body);
  }
  await saveUser(evt);
  return new Response('ok');
}
`,
  });
  const c = await payments(dir);
  assert.deepEqual(
    c.findings.map((f) => f.id),
    ['webhook-verify-fallback'],
  );
});
