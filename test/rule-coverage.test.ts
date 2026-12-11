import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyEmailDns, checkEmailDns } from '../src/checks/email.js';
import { emptyOutput } from '../src/checks/common.js';
import { runDoctor } from '../src/index.js';
import { fakeKey, makeProject } from './helpers.js';

// One positive and one negative example for each of the 27 rules that had no test naming them (December 2026 deep
// review, R4), and for sqlite-on-serverless (R1). Keys are built at run time, so no key-shaped string is committed.

type Files = Record<string, string>;
const pkg = (deps: Record<string, string> = {}, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'app', dependencies: { next: '^16.0.0', react: '^19.0.0', ...deps }, ...extra });
const NEXT = (deps: Record<string, string> = {}, files: Files = {}): Files => ({
  'package.json': pkg(deps),
  'app/layout.tsx':
    "export const metadata = { title: 'Acme', description: 'Notes for teams' };\nexport default function L({ children }: any) { return <html><body>{children}</body></html>; }\n",
  'app/page.tsx': 'export default function P() { return <main>Hi</main>; }\n',
  ...files,
});
const EXPO = (deps: Record<string, string> = {}): Files => ({
  'package.json': JSON.stringify({
    name: 'pocket',
    main: 'expo-router/entry',
    dependencies: { expo: '~54.0.0', 'expo-router': '~6.0.0', react: '19.1.0', 'react-native': '0.81.0', ...deps },
  }),
  'app.json': JSON.stringify({ expo: { name: 'Pocket', ios: { bundleIdentifier: 'com.acme.pocket' } } }),
  'app/index.tsx': "import { Text } from 'react-native';\nexport default function Home() { return <Text>Hi</Text>; }\n",
});

/** Every finding id and checklist id a scan of these files reports, and the finding ids alone. */
async function scan(files: Files) {
  const r = await runDoctor(makeProject(files), { offline: true, useGit: false });
  const findings = new Set(r.categories.flatMap((c) => c.findings.map((f) => f.id)));
  const manual = new Set(r.categories.flatMap((c) => c.manual.map((m) => m.id)));
  return { findings, all: new Set([...findings, ...manual]) };
}
const keyFile = (value: string): Files => NEXT({}, { 'lib/config.ts': `export const KEY = "${value}";\n` });
const x = (n: number) => 'x'.repeat(n);
const UPPER = (n: number) => fakeKey('', n, 11).toUpperCase();

/** [rule, positive files, negative files] for the finding rules. */
const FINDINGS: [string, Files, Files][] = [
  ['anthropic-key', keyFile(`sk-${'ant'}-api03-${fakeKey('', 80, 2)}`), keyFile(`sk-${'ant'}-your-key-here-${x(20)}`)],
  ['openrouter-key', keyFile(`sk-${'or'}-v1-${fakeKey('', 64, 3)}`), keyFile(`sk-${'or'}-v1-${'0'.repeat(64)}`)],
  [
    'supabase-secret-key',
    keyFile(`sb_${'secret'}_${fakeKey('', 32, 4)}`),
    keyFile(`sb_${'secret'}_your_secret_key_here_xxxx`),
  ],
  ['stripe-webhook-secret', keyFile(`wh${'sec'}_${fakeKey('', 32, 5)}`), keyFile(`wh${'sec'}_${x(32)}`)],
  ['huggingface-token', keyFile(`h${'f'}_${fakeKey('', 34, 6)}`), keyFile(`h${'f'}_${x(34)}`)],
  ['aws-key', keyFile(`AK${'IA'}${UPPER(16)}`), keyFile(`AK${'IA'}EXAMPLEEXAMPLE12`)],
  ['github-token', keyFile(`gh${'p'}_${fakeKey('', 36, 7)}`), keyFile(`gh${'p'}_${x(36)}`)],
  [
    'slack-token',
    keyFile(`xo${'xb'}-${fakeKey('', 12, 8)}-${fakeKey('', 24, 9)}`),
    keyFile(`xo${'xb'}-your-token-here`),
  ],
  [
    'sendgrid-key',
    keyFile(`S${'G'}.${fakeKey('', 22, 10)}.${fakeKey('', 43, 12)}`),
    keyFile(`S${'G'}.${x(22)}.${x(43)}`),
  ],
  ['resend-key', keyFile(`r${'e'}_${fakeKey('', 8, 13)}_${fakeKey('', 24, 14)}`), keyFile(`r${'e'}_${x(8)}_${x(24)}`)],
  [
    'database-password',
    NEXT(
      { pg: '^8' },
      { 'lib/db.ts': `export const url = "postgres://app:${fakeKey('', 20, 15)}@db.prod-host.com:5432/app";\n` },
    ),
    NEXT({ pg: '^8' }, { 'lib/db.ts': 'export const url = "postgres://app:password@localhost:5432/app";\n' }),
  ],
  [
    'sqlite-on-serverless',
    NEXT(
      { 'better-sqlite3': '^11' },
      {
        'vercel.json': '{}',
        'lib/db.ts': "import Database from 'better-sqlite3';\nexport const db = new Database('app.db');\n",
      },
    ),
    // A plain Next.js app (R1): it may run with a disk (next start, a Dockerfile), so no finding.
    NEXT(
      { 'better-sqlite3': '^11' },
      { 'lib/db.ts': "import Database from 'better-sqlite3';\nexport const db = new Database('app.db');\n" },
    ),
  ],
  [
    'prisma-db-push',
    {
      ...NEXT({ '@prisma/client': '^6' }),
      'package.json': pkg({ '@prisma/client': '^6' }, { scripts: { build: 'prisma db push && next build' } }),
      'prisma/schema.prisma': 'datasource db { provider = "postgresql" url = env("DATABASE_URL") }\n',
    },
    {
      ...NEXT({ '@prisma/client': '^6' }),
      'package.json': pkg({ '@prisma/client': '^6' }, { scripts: { build: 'prisma migrate deploy && next build' } }),
      'prisma/schema.prisma': 'datasource db { provider = "postgresql" url = env("DATABASE_URL") }\n',
    },
  ],
  [
    'paddle-webhook-parsed-body',
    NEXT(
      { '@paddle/paddle-node-sdk': '^2' },
      {
        'app/api/paddle/route.ts':
          "import { Paddle } from '@paddle/paddle-node-sdk';\nconst paddle = new Paddle(process.env.PADDLE_API_KEY!);\nexport async function POST(req: Request) {\n  const body = await req.json();\n  const event = await paddle.webhooks.unmarshal(JSON.stringify(body), process.env.PADDLE_WEBHOOK_SECRET!, req.headers.get('paddle-signature')!);\n  if (event?.eventType === 'subscription.created') {}\n  return new Response('ok');\n}\n",
      },
    ),
    NEXT(
      { '@paddle/paddle-node-sdk': '^2' },
      {
        'app/api/paddle/route.ts':
          "import { Paddle } from '@paddle/paddle-node-sdk';\nconst paddle = new Paddle(process.env.PADDLE_API_KEY!);\nexport async function POST(req: Request) {\n  const body = await req.text();\n  const event = await paddle.webhooks.unmarshal(body, process.env.PADDLE_WEBHOOK_SECRET!, req.headers.get('paddle-signature')!);\n  if (event?.eventType === 'subscription.created') {}\n  return new Response('ok');\n}\n",
      },
    ),
  ],
  [
    'email-personal-gmail',
    NEXT(
      { nodemailer: '^6' },
      {
        'lib/mail.ts':
          "import nodemailer from 'nodemailer';\nexport const t = nodemailer.createTransport({ service: 'gmail', auth: { user: 'me@gmail.com', pass: process.env.GMAIL_PASS } });\n",
      },
    ),
    NEXT(
      { nodemailer: '^6' },
      {
        'lib/mail.ts':
          "import nodemailer from 'nodemailer';\nexport const t = nodemailer.createTransport({ host: 'smtp.postmarkapp.com', auth: { user: process.env.U, pass: process.env.P } });\n",
      },
    ),
  ],
  [
    'no-refund-policy',
    NEXT(
      { stripe: '^18' },
      {
        'app/api/checkout/route.ts':
          "import Stripe from 'stripe';\nconst s = new Stripe(process.env.STRIPE_SECRET_KEY!);\nexport async function POST() { return Response.json(await s.checkout.sessions.create({ mode: 'payment', line_items: [] })); }\n",
      },
    ),
    NEXT(
      { stripe: '^18' },
      {
        'app/refund/page.tsx': 'export default function R() { return <main>Refund policy: 14 days.</main>; }\n',
        'app/api/checkout/route.ts':
          "import Stripe from 'stripe';\nconst s = new Stripe(process.env.STRIPE_SECRET_KEY!);\nexport async function POST() { return Response.json(await s.checkout.sessions.create({ mode: 'payment', line_items: [] })); }\n",
      },
    ),
  ],
  [
    'lovable-default-meta',
    {
      'package.json': JSON.stringify({ name: 'app', dependencies: { vite: '^6', react: '^19' } }),
      'index.html':
        '<html><head><title>My App</title><meta name="description" content="Lovable Generated Project" /><meta name="author" content="Lovable" /></head><body><div id="root"></div></body></html>\n',
    },
    {
      'package.json': JSON.stringify({ name: 'app', dependencies: { vite: '^6', react: '^19' } }),
      'index.html':
        '<html><head><title>My App</title><meta name="description" content="Notes for teams" /></head><body><div id="root"></div></body></html>\n',
    },
  ],
];

for (const [rule, positive, negative] of FINDINGS) {
  test(`${rule}: found in the positive example, not in the negative one`, async () => {
    assert.ok((await scan(positive)).findings.has(rule), 'positive');
    assert.ok(!(await scan(negative)).all.has(rule), 'negative');
  });
}

/** [rule, positive files, negative files] for checklist ("check yourself") items. */
const CHECKLIST: [string, Files, Files][] = [
  [
    'supabase-rls-dashboard',
    NEXT({ '@supabase/supabase-js': '^2' }),
    NEXT(
      { '@supabase/supabase-js': '^2' },
      {
        'supabase/migrations/1_init.sql':
          'create table public.notes (id uuid primary key);\nalter table public.notes enable row level security;\n',
      },
    ),
  ],
  [
    'firebase-rules-console',
    NEXT({ firebase: '^11' }),
    NEXT(
      { firebase: '^11' },
      {
        'firestore.rules':
          "rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    match /{document=**} { allow read, write: if false; }\n  }\n}\n",
      },
    ),
  ],
  [
    'failed-and-cancelled',
    NEXT(
      { stripe: '^18' },
      {
        'lib/stripe.ts':
          "import Stripe from 'stripe';\nexport const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);\n",
      },
    ),
    NEXT(),
  ],
  [
    'twilio-geo',
    NEXT(
      { twilio: '^5' },
      {
        'lib/sms.ts':
          "import twilio from 'twilio';\nexport const client = twilio(process.env.TWILIO_SID, process.env.TWILIO_TOKEN);\n",
      },
    ),
    NEXT(),
  ],
  [
    'email-real-inbox',
    NEXT(
      { resend: '^4' },
      {
        'lib/mail.ts':
          "import { Resend } from 'resend';\nexport const resend = new Resend(process.env.RESEND_API_KEY);\n",
      },
    ),
    NEXT(),
  ],
  [
    'know-your-logs',
    NEXT(),
    { 'package.json': JSON.stringify({ name: 'lib', main: 'index.js' }), 'index.js': 'module.exports = 1;\n' },
  ],
  [
    'cookie-consent',
    NEXT(
      { 'posthog-js': '^1' },
      { 'lib/analytics.ts': "import posthog from 'posthog-js';\nposthog.init('phc_test');\n" },
    ),
    NEXT(),
  ],
  [
    'not-found-page',
    NEXT(),
    NEXT({}, { 'app/not-found.tsx': 'export default function NotFound() { return <p>Not found</p>; }\n' }),
  ],
  ['store-review-account', EXPO({ '@clerk/clerk-expo': '^2' }), EXPO()],
];

for (const [rule, positive, negative] of CHECKLIST) {
  test(`${rule}: on the checklist for the positive example, not for the negative one`, async () => {
    assert.ok((await scan(positive)).all.has(rule), 'positive');
    assert.ok(!(await scan(negative)).all.has(rule), 'negative');
  });
}

test('separate-keys: always a checklist reminder, never a finding', async () => {
  for (const files of [NEXT(), keyFile(`sk_${'live'}_${fakeKey('', 30, 16)}`)]) {
    const r = await scan(files);
    assert.ok(r.all.has('separate-keys'));
    assert.ok(!r.findings.has('separate-keys'));
  }
});

test('email-no-dmarc: reported without a DMARC record, not with one', async () => {
  const err = (code: string) => Object.assign(new Error(code), { code });
  const resolver = (records: Record<string, string[]>) => ({
    async resolveNs() {
      return ['ns1.example.net'];
    },
    async resolveTxt(name: string) {
      if (records[name]) return records[name]!.map((r) => [r]);
      throw err('ENODATA');
    },
  });
  const spf = { 'acme-notes.app': ['v=spf1 include:amazonses.com ~all'] };
  const ids = async (records: Record<string, string[]>) => {
    const out = emptyOutput();
    applyEmailDns(out, 'acme-notes.app', await checkEmailDns('acme-notes.app', resolver(records)), ['Resend']);
    return out.findings.map((f) => f.id);
  };
  assert.ok((await ids(spf)).includes('email-no-dmarc'));
  assert.ok(!(await ids({ ...spf, '_dmarc.acme-notes.app': ['v=DMARC1; p=quarantine'] })).includes('email-no-dmarc'));
});
