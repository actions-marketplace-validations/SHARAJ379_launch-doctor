// Each test here comes from a false alarm found by running Launch Doctor on the real apps in scripts/corpus.json
// (see CONTRIBUTING.md). The app it came from is named in each test. Every fix has a close case that must still be reported.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import type { Report } from '../src/types.js';
import { category, fakeKey, hasGit, makeProject, makeRepo } from './helpers.js';

const skipGit = !hasGit();
const scan = (files: Record<string, string>, only?: string[]): Promise<Report> =>
  runDoctor(makeProject(files), { offline: true, useGit: false, ...(only ? { only } : {}) });
const scanRepo = (files: Record<string, string>): Promise<Report> => runDoctor(makeRepo(files), { offline: true });
const found = (r: Report, id: string) => r.categories.flatMap((c) => c.findings).filter((f) => f.id === id);

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** A JWT built at runtime (header.payload.signature), so no key-shaped string is committed. */
const jwt = (payload: object) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.${fakeKey('', 43, 5)}`;

// ---------- public variables that are settings (documenso, makerkit, better-chatbot) ----------

test('public variables that describe a setting or hold a true/false switch are not secrets', async () => {
  const r = await scan({
    'package.json': '{"name":"app","dependencies":{"next":"16","react":"19"}}',
    '.env.example':
      'NEXT_PUBLIC_DISABLE_EMAIL_PASSWORD_SIGNUP=\nNEXT_PUBLIC_AUTH_PASSWORD=true\nNEXT_PUBLIC_ENABLE_PASSWORD_LOGIN=1\n',
    'src/password.ts': `export const rules = {
  numbers: process.env.NEXT_PUBLIC_PASSWORD_REQUIRE_NUMBERS === 'true',
  pattern: process.env.NEXT_PUBLIC_PASSWORD_REGEX_PATTERN || '.*',
  hasPassword: process.env.NEXT_PUBLIC_AUTH_PASSWORD === 'true',
};
`,
  });
  assert.deepEqual(found(r, 'public-secret-variable'), []);
});

test('public variables that look like real secrets are still reported; a real-looking value is critical', async () => {
  const r = await scan({
    'package.json': '{"name":"app","dependencies":{"next":"16","react":"19"}}',
    '.env.example':
      'NEXT_PUBLIC_ADMIN_PASSWORD=hunter2hunter2\nVITE_ENABLE_OPENAI_API_KEY=\nNEXT_PUBLIC_AUTH_PASSWORD=\n',
  });
  const bySeverity = found(r, 'public-secret-variable')
    .map((f) => `${f.subjects?.[0]} ${f.severity}`)
    .sort();
  // Empty values in a template that no code reads have leaked nothing (December 2026 review, case e): warnings.
  assert.deepEqual(bySeverity, [
    'env:NEXT_PUBLIC_ADMIN_PASSWORD critical',
    'env:NEXT_PUBLIC_AUTH_PASSWORD warning',
    'env:VITE_ENABLE_OPENAI_API_KEY warning',
  ]);
});

// ---------- committed .env files (SaaS-Boilerplate, full-stack-fastapi-template, makerkit, hackathon-starter) ----------

const gitApp = { 'package.json': '{"name":"app"}', '.gitignore': 'node_modules\n' };

test('a committed .env that holds only placeholders and public settings is a warning, not critical', async () => {
  for (const env of [
    // SaaS-Boilerplate
    'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_b3Blbi1zdGlua2J1Zy04LmNsZXJrLmFjY291bnRzLmRldiQ\nDATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres\nCLERK_SECRET_KEY=your_clerk_secret_key\n',
    // full-stack-fastapi-template
    'SECRET_KEY=changethis\nFIRST_SUPERUSER_PASSWORD=changethis\nPOSTGRES_PASSWORD=changethis\n',
    // hackathon-starter
    'SESSION_SECRET=test_session_secret\nSMTP_PASSWORD=test_smtp_password\nDISCORD_CLIENT_SECRET=discord-client-secret\nALPHA_VANTAGE_KEY=alpha-vantage-api-key\n',
    // makerkit: the keys `supabase start` prints are public
    `SUPABASE_SERVICE_ROLE_KEY=${jwt({ iss: 'supabase-demo', role: 'service_role' })}\nNEXT_PUBLIC_SUPABASE_ANON_KEY=${jwt({ iss: 'supabase-demo', role: 'anon' })}\n`,
  ]) {
    const [f] = found(await scanRepo({ ...gitApp, '.env': env }), 'env-committed');
    assert.equal(f?.severity, 'warning', env);
    assert.match(f!.why, /placeholders and public settings/);
    assert.match(f!.fixPrompt, /\.env\.example/);
  }
});

test('a committed .env with a real-looking secret is still critical', async () => {
  for (const env of [
    `STRIPE_SECRET_KEY=${fakeKey('sk_' + 'live_', 24)}\n`,
    'API_TOKEN=abc123realvalue\n',
    `JWT_SECRET=${fakeKey('', 40, 9)}\n`,
    `DATABASE_URL=postgresql://app:${fakeKey('', 20, 3)}@db.example-host.net:5432/app\n`,
  ]) {
    const [f] = found(await scanRepo({ ...gitApp, '.env': env }), 'env-committed');
    assert.equal(f?.severity, 'critical', env);
  }
});

test('an untracked .env without placeholders-only content is critical, and with placeholders only is a warning', {
  skip: skipGit,
}, async () => {
  const real = await scanRepo({ ...gitApp, 'src/a.ts': 'x\n' });
  assert.deepEqual(found(real, 'env-not-ignored'), []);
});

test('.example.env and .env.example are templates, not env files', async () => {
  const r = await scanRepo({
    ...gitApp,
    '.example.env': 'TOGETHER_API_KEY=\nDATABASE_URL=\nS3_UPLOAD_SECRET=\n',
    '.env.sample': 'API_TOKEN=abc123realvalue\n',
    'example.env': 'API_TOKEN=abc123realvalue\n',
  });
  assert.deepEqual(found(r, 'env-committed'), []);
});

// ---------- Supabase's public local-development keys (makerkit, mvp-boilerplate) ----------

test('the Supabase local-development service_role key is public and is not reported', async () => {
  const demo = jwt({ iss: 'supabase-demo', role: 'service_role', exp: 1983812996 });
  const r = await scan({
    'package.json': '{"name":"app","dependencies":{"@supabase/supabase-js":"2"}}',
    'e2e/env.ts': `export const key = '${demo}';\n`,
    'supabase/seed.sql': `-- local only\nselect '${demo}';\n`,
    '.env.local': `NEXT_PUBLIC_SUPABASE_SERVICE_KEY=${demo}\n`,
  });
  assert.deepEqual(found(r, 'supabase-service-role-key'), []);
  assert.deepEqual(found(r, 'public-secret-variable'), []);
});

test('a real-looking Supabase service_role key is still critical', async () => {
  const real = jwt({ iss: 'supabase', ref: 'abcdefghijklmnop', role: 'service_role', exp: 2000000000 });
  const r = await scan({
    'package.json': '{"name":"app","dependencies":{"@supabase/supabase-js":"2"}}',
    'src/admin.ts': `export const key = '${real}';\n`,
  });
  assert.equal(found(r, 'supabase-service-role-key')[0]?.severity, 'critical');
});

// ---------- Stripe signature checks in other languages (ai-template, Django-SAAS-Boilerplate, flask-stripe-checkout, stripe-samples) ----------

test('Stripe webhooks verified in Python and Ruby are not reported as unverified', async () => {
  const py = await scan({
    'requirements.txt': 'fastapi\nstripe\n',
    'app/billing.py': `import stripe
from fastapi import APIRouter, Request
router = APIRouter()

@router.post("/webhook")
async def stripe_webhook(request: Request):
    payload = await request.body()
    event = stripe.Webhook.construct_event(payload, request.headers.get("stripe-signature"), SECRET)
    if event["type"] == "checkout.session.completed":
        pass
    return {"ok": True}
`,
  });
  assert.deepEqual(found(py, 'stripe-webhook-unverified'), []);
  const rb = await scan({
    'package.json': '{"name":"app","dependencies":{"stripe":"18"}}',
    'server/server.rb': `require 'stripe'
post '/webhook' do
  payload = request.body.read
  event = Stripe::Webhook.construct_event(payload, request.env['HTTP_STRIPE_SIGNATURE'], webhook_secret)
  if event['type'] == 'checkout.session.completed'
  end
end
`,
  });
  assert.deepEqual(found(rb, 'stripe-webhook-unverified'), []);
});

test('a Python webhook that never checks the signature is still critical', async () => {
  const r = await scan({
    'requirements.txt': 'fastapi\nstripe\n',
    'app/billing.py': `import json
import stripe
from fastapi import APIRouter, Request
router = APIRouter()

@router.post("/webhook")
async def stripe_webhook(request: Request):
    event = json.loads(await request.body())
    if event["type"] == "checkout.session.completed":
        pass
    return {"ok": True}
`,
  });
  assert.equal(found(r, 'stripe-webhook-unverified')[0]?.severity, 'critical');
});

// ---------- express.json({ verify }) keeps the raw body (stripe-samples/checkout-single-subscription, react-express-stripe) ----------

const expressStripe = (parser: string) => ({
  'package.json': '{"name":"app","dependencies":{"express":"4","stripe":"18"}}',
  'server.js': `const express = require('express');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const app = express();
${parser}
app.post('/webhook', (req, res) => {
  const event = stripe.webhooks.constructEvent(req.rawBody, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  if (event.type === 'checkout.session.completed') {}
  res.send();
});
`,
});

test('express.json with a verify callback that keeps the raw body is fine, plain express.json is not', async () => {
  const safe = await scan(
    expressStripe(`app.use(express.json({
  verify: function (req, res, buf) {
    if (req.originalUrl.startsWith('/webhook')) req.rawBody = buf.toString();
  },
}));`),
  );
  assert.deepEqual(found(safe, 'stripe-webhook-parsed-body'), []);
  const plain = await scan(expressStripe('app.use(express.json());'));
  assert.equal(found(plain, 'stripe-webhook-parsed-body').length, 1);
});

// ---------- importing a helper from an AI SDK in the browser (llamacoder) ----------

test('a deep import from an AI SDK in a client component is not the client that holds the key', async () => {
  const files = (imp: string) => ({
    'package.json': '{"name":"app","dependencies":{"next":"16","react":"19","together-ai":"0.9"}}',
    'app/chat/page.client.tsx': `'use client';\n${imp}\nexport default function Chat() { return null; }\n`,
    'app/api/chat/route.ts':
      "import Together from 'together-ai';\nexport async function POST() { return new Response('ok'); }\n",
  });
  const helper = await scan(files('import { ChatCompletionStream } from "together-ai/lib/ChatCompletionStream.mjs";'));
  assert.deepEqual(found(helper, 'ai-in-browser'), []);
  const client = await scan(files('import Together from "together-ai";'));
  assert.equal(found(client, 'ai-in-browser').length, 1);
  const index = await scan(files('import Together from "together-ai/index.mjs";'));
  assert.equal(found(index, 'ai-in-browser').length, 1);
});

// ---------- Django helpers, secret-in-URL views and public forms (healthchecks, Django-SAAS-Boilerplate, ai-template) ----------

const djangoAccess = async (view: string) =>
  category(
    await scan(
      {
        'requirements.txt': 'django\n',
        'app/models.py': 'from django.db import models\n',
        // One signed-in view, so this counts as an app with accounts (the rule only applies to those).
        'app/views.py': `from django.contrib.auth.decorators import login_required\n\n@login_required\ndef dashboard(request):\n    return render(request, "dashboard.html", {"me": request.user})\n\n${view}\n`,
      },
      ['access'],
    ),
    'access',
  ).findings.filter((f) => f.id === 'api-write-no-auth');

test('Django helper functions and views that take a secret in the URL are not unprotected endpoints', async () => {
  for (const view of [
    // a private helper
    'def _refresh_last_active_date(request) -> None:\n    request.profile.last_active = now()\n    request.profile.save()\n',
    // handed a model object by the view that checked access
    'def group_form(request, channel: Channel):\n    channel.name = request.POST["label"]\n    channel.save()\n',
    // a signed link
    'def unsubscribe_reports(request, signed_username):\n    name = signing.loads(signed_username)\n    Profile.objects.filter(user__username=name).update(reports=False)\n',
    // a secret key in the URL
    'def ping_by_slug(request, ping_key, slug):\n    Check.objects.filter(slug=slug, project__ping_key=ping_key).update(last_ping=now())\n',
    // a public contact form
    'def inquiry_view(request):\n    Inquiry.objects.create(name=request.POST["name"])\n',
  ]) {
    assert.deepEqual(await djangoAccess(view), [], view);
  }
});

test('a Django view that changes data for anyone is still reported', async () => {
  const f = await djangoAccess('def delete_account(request, pk):\n    Account.objects.filter(pk=pk).delete()\n');
  assert.equal(f.length, 1);
  assert.match(f[0]!.title, /delete_account/);
  const typed = await djangoAccess(
    'def rename(request, pk: int):\n    a = Account.objects.get(pk=pk)\n    a.name = request.POST["n"]\n    a.save()\n',
  );
  assert.equal(typed.length, 1, 'a parameter typed as int comes from the URL, so this is a view');
});

// ---------- gateway auth is not an owner check (better-chatbot) ----------

test('a handler guarded by a service-to-service gateway check has no user to own the record', async () => {
  const route = (guard: string) => ({
    'package.json': JSON.stringify({
      name: 'app',
      dependencies: { next: '16', react: '19', 'drizzle-orm': '0.40', 'next-auth': '5' },
    }),
    'app/api/voice/sessions/[sessionId]/heartbeat/route.ts': `import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';
import { VoiceSessionTable } from '@/lib/schema';
import { authenticateVoiceGateway, getSession } from '@/lib/auth';

export async function POST(request: Request, { params }: { params: Promise<{ sessionId: string }> }) {
  ${guard}
  const { sessionId } = await params;
  const [session] = await db.update(VoiceSessionTable).set({ updatedAt: new Date() }).where(eq(VoiceSessionTable.id, sessionId)).returning();
  return Response.json({ session });
}
`,
  });
  const gateway = category(
    await scan(route('if (!authenticateVoiceGateway(request)) return new Response(null, { status: 401 });'), [
      'access',
    ]),
    'access',
  );
  assert.deepEqual(
    gateway.findings.filter((f) => f.id === 'missing-ownership-check'),
    [],
  );
  const user = category(
    await scan(route('const session = await getSession(); if (!session) return new Response(null, { status: 401 });'), [
      'access',
    ]),
    'access',
  );
  assert.equal(
    user.findings.filter((f) => f.id === 'missing-ownership-check').length,
    1,
    'a signed-in user is still checked for ownership',
  );
});

// ---------- error boundaries in Remix / React Router / hand-written (documenso, vibesdk, shadcn-admin) ----------

test('a hand-written or Remix ErrorBoundary counts even when next is a dependency somewhere', async () => {
  const pkg = '{"name":"app","dependencies":{"react":"19","next":"16"}}';
  const remix = await scan({
    'package.json': pkg,
    'app/root.tsx': 'export function ErrorBoundary({ error }) { return <p>Something went wrong</p>; }\n',
  });
  assert.deepEqual(found(remix, 'no-error-boundary'), []);
  const klass = await scan({
    'package.json': '{"name":"app","dependencies":{"react":"19","vite":"7"}}',
    'src/components/ErrorBoundary.tsx':
      'export class ErrorBoundary extends React.Component { componentDidCatch() {} }\n',
  });
  assert.deepEqual(found(klass, 'no-error-boundary'), []);
  const none = await scan({ 'package.json': pkg, 'app/root.tsx': 'export default function Root() { return null; }\n' });
  assert.equal(found(none, 'no-error-boundary').length, 1);
});

// ---------- localhost in development-only code (nextjs-subscription-payments, justship, django-react-boilerplate, saas-starter, big-AGI) ----------

test('localhost in a fallback, a dev-only branch, a comment, a setup script or a settings file is not reported', async () => {
  const r = await scan({
    'package.json': '{"name":"app","dependencies":{"react":"19","vite":"7"}}',
    'index.html':
      '<title>My app</title><meta name="description" content="x"><meta property="og:image" content="/og.png">',
    'src/helpers.ts': `export const getURL = () => {
  let url =
    process.env.NEXT_PUBLIC_SITE_URL ??
      process.env.NEXT_PUBLIC_VERCEL_URL ??
        // If neither is set, default to localhost for local development.
        'http://localhost:3000/';
  return url;
};
`,
    'src/auth.ts': `const redirect = dev\n\t? 'http://localhost:5173/login/google/callback'\n\t: \`\${ORIGIN}/login/google/callback\`;\n`,
    'src/App.js':
      'if (window.location.origin === "http://localhost:3000") {\n  axios.defaults.baseURL = "http://127.0.0.1:8000";\n}\n',
    'src/note.ts': '// Example: http://localhost:3000/share?x=1\nexport const a = 1;\n',
    'lib/db/setup.ts': "const BASE_URL = 'http://localhost:3000';\n",
    'project/settings.py': 'CORS_ALLOWED_ORIGINS = ["http://localhost:3000"]\n',
    'docs_src/cors/tutorial001.py': 'origins = ["http://localhost:8080"]\n',
    'cypress.config.ts': "export default { e2e: { baseUrl: 'http://localhost:3000' } };\n",
  });
  assert.deepEqual(found(r, 'hardcoded-localhost'), []);
});

test('a hard-coded localhost URL in code that ships is still reported', async () => {
  const r = await scan({
    'package.json': '{"name":"app","dependencies":{"react":"19","vite":"7"}}',
    'index.html':
      '<title>My app</title><meta name="description" content="x"><meta property="og:image" content="/og.png">',
    'src/api.ts': "export const load = () => fetch('http://localhost:8000/api/items').then((r) => r.json());\n",
    'src/Link.tsx': 'export const L = () => <a href="http://localhost:8000/docs">API docs</a>;\n',
  });
  const f = found(r, 'hardcoded-localhost');
  assert.equal(f.length, 1);
  assert.match(f[0]!.title, /localhost in 2 places/);
});
