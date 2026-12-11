import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { category, ids, makeProject } from './helpers.js';

// Convex deletes, anon-role write policies, and AI calls without an SDK (QA 5.13, 5.14, 5.15).

const scan = (files: Record<string, string>) => runDoctor(makeProject(files), { offline: true, useGit: false });

for (const [command, clause] of [
  ['delete', "using (auth.role() = 'anon')"],
  ['update', "using ((select auth.role()) = 'anon')"],
  ['insert', "with check ('anon' = auth.role())"],
  ['delete', "using (auth.role() in ('anon', 'authenticated'))"],
] as const) {
  test(`a ${command} policy ${clause} is critical`, async () => {
    const report = await scan({
      'package.json': '{"dependencies":{"@supabase/supabase-js":"2"}}',
      'supabase/migrations/1.sql': `create table p (id int);
alter table p enable row level security;
create policy "a" on p for ${command} ${clause};
`,
    });
    const found = category(report, 'database').findings.find((f) => f.id === 'supabase-open-policy');
    assert.equal(found?.severity, 'critical');
    assert.match(found!.why, /not signed in/);
  });
}

test('a public Convex mutation that deletes with no caller check is flagged, without any sign-in library', async () => {
  const report = await scan({
    'package.json': '{"dependencies":{"convex":"1","react":"19"}}',
    'convex/messages.ts': `import { mutation } from './_generated/server';
export const removeAll = mutation({
  args: {},
  handler: async (ctx) => {
    for (const m of await ctx.db.query('messages').collect()) await ctx.db.delete(m._id);
  },
});
export const send = mutation({
  args: {},
  handler: async (ctx) => {
    await ctx.db.insert('messages', {});
  },
});
`,
  });
  const found = category(report, 'database').findings.find((f) => f.id === 'convex-public-mutation');
  assert.match(found!.title, /1 Convex function .*removeAll/);
});

const route = (body: string, imports = '') => ({
  'package.json': '{"dependencies":{"next":"15","react":"19","replicate":"1"}}',
  'app/api/gen/route.ts': `${imports}
export async function POST(req: Request) {
  const { prompt } = await req.json();
  ${body}
  return Response.json({ out });
}
`,
});

for (const [name, files] of [
  [
    'fetch to OpenAI',
    route(`const out = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', body: prompt });`),
  ],
  [
    'fetch to an Anthropic address held in a constant',
    route(
      `const out = await fetch(URL_, { method: 'POST', body: prompt });`,
      `const URL_ = 'https://api.anthropic.com/v1/messages';`,
    ),
  ],
  [
    'replicate.run',
    route(
      `const out = await replicate.run('owner/model', { input: { prompt } });`,
      `import Replicate from 'replicate';\nconst replicate = new Replicate();`,
    ),
  ],
] as const) {
  test(`an anonymous route that uses ${name} is flagged like an SDK call`, async () => {
    const report = await scan(files);
    assert.ok(ids(report).includes('ai-endpoint-no-auth'), ids(report).join());
  });
}
