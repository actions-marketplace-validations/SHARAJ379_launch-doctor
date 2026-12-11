import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import type { Finding, Report } from '../src/types.js';
import { category, makeProject } from './helpers.js';

// 0.4.10: a handler with no sign-in check that uses an admin client, and an open route that mails any address.

const scan = (files: Record<string, string>, deps: Record<string, string> = { '@supabase/supabase-js': '^2' }) =>
  runDoctor(
    makeProject({
      'package.json': JSON.stringify({ name: 'app', dependencies: { next: '^16', ...deps } }),
      'app/page.tsx': 'export default function P() { return <main>Hi</main>; }\n',
      ...files,
    }),
    { offline: true, useGit: false },
  );
const of = (r: Report, id: string): Finding[] => category(r, 'access').findings.filter((f) => f.id === id);

const ADMIN = `import { createClient } from '@supabase/supabase-js';
const admin = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
`;
const route = (body: string, method = 'POST') =>
  `${ADMIN}export async function ${method}(req: Request) {\n  const { id, email } = await req.json();\n${body}\n  return Response.json({ ok: true });\n}\n`;
const one = async (body: string, method?: string) =>
  of(await scan({ 'app/api/thing/route.ts': route(body, method) }), 'open-admin-endpoint');

test('an open route that deletes, updates or lists with the admin client is critical, with no login anywhere', async () => {
  for (const body of [
    '  await admin.auth.admin.deleteUser(id);',
    '  const { data } = await admin.auth.admin.listUsers();',
    "  await admin.from('orders').delete().eq('id', id);",
    "  await admin.from('profiles').update({ plan: 'pro' }).eq('id', id);",
    "  const { data } = await admin.from('customers').select('*');",
  ]) {
    const found = await one(body);
    assert.equal(found.length, 1, body);
    assert.equal(found[0]!.severity, 'critical', body);
  }
});

test("a delete through the signed-in user's client is left to Row Level Security", async () => {
  const body =
    "  const supabase = await createServer();\n  await supabase.from('models').delete().eq('id', id);\n  await admin.storage.from('x').createSignedUploadUrl('a');";
  assert.deepEqual(await one(body), []);
});

test('reading one record is a warning', async () => {
  for (const body of [
    "  const { data } = await admin.from('orders').select('*').eq('id', id).single();",
    '  const { data } = await admin.auth.admin.getUserById(id);',
  ]) {
    const found = await one(body, 'POST');
    assert.equal(found[0]?.severity, 'warning', body);
  }
});

test('a sign-in check, a shared secret or a signed webhook is not flagged', async () => {
  for (const body of [
    "  const { data: { user } } = await admin.auth.getUser(req.headers.get('authorization')!);\n  if (!user) return new Response(null, { status: 401 });\n  await admin.auth.admin.deleteUser(user.id);",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the app code under test
    "  if (req.headers.get('authorization') !== `Bearer ${process.env.ADMIN_API_SECRET}`) return new Response(null, { status: 401 });\n  await admin.auth.admin.deleteUser(id);",
    "  stripe.webhooks.constructEvent(await req.text(), req.headers.get('stripe-signature')!, process.env.STRIPE_WEBHOOK_SECRET!);\n  await admin.from('profiles').update({ plan: 'pro' }).eq('id', id);",
  ])
    assert.deepEqual(await one(body), [], body);
});

test('a Supabase Edge Function counts too', async () => {
  const r = await scan({
    'supabase/functions/remove-user/index.ts': `import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
Deno.serve(async (req) => {
  const { userId } = await req.json();
  const client = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  await client.auth.admin.deleteUser(userId);
  return new Response('ok');
});
`,
  });
  assert.equal(of(r, 'open-admin-endpoint')[0]?.severity, 'critical');
});

test('an open route that emails an address from the request is a warning', async () => {
  const mail = (to: string) => ({
    'app/api/send/route.ts': `import { Resend } from 'resend';
const resend = new Resend(process.env.RESEND_API_KEY);
export async function POST(req: Request) {
  const { email, message } = await req.json();
  await resend.emails.send({ from: 'a@example.com', to: ${to}, subject: 'Hi', html: message });
  return Response.json({ ok: true });
}
`,
  });
  const open = of(await scan(mail('[email]'), { resend: '^4' }), 'open-email-relay');
  assert.equal(open[0]?.severity, 'warning');
  // A rate limit only slows the spam: still flagged. A verified captcha is not.
  const guarded = (line: string) => {
    const files = mail('email');
    files['app/api/send/route.ts'] = files['app/api/send/route.ts'].replace(
      'await resend',
      `${line}
  await resend`,
    );
    return files;
  };
  const limited = await scan(guarded('await ratelimit.limit(ip);'), { resend: '^4' });
  assert.equal(of(limited, 'open-email-relay').length, 1);
  const human = await scan(
    guarded('if (!(await verifyTurnstile(token))) return new Response(null, { status: 400 });'),
    {
      resend: '^4',
    },
  );
  assert.deepEqual(of(human, 'open-email-relay'), []);
  // A contact form that mails its owner is fine.
  assert.deepEqual(of(await scan(mail("'owner@example.com'"), { resend: '^4' }), 'open-email-relay'), []);
});
