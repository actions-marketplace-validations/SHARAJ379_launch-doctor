import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { category, makeProject } from './helpers.js';

// 0.4.10: a line in package.json is not error tracking, and not an AI feature.

const scan = (deps: Record<string, string>, files: Record<string, string> = {}) =>
  runDoctor(
    makeProject({
      'package.json': JSON.stringify({ name: 'app', dependencies: { next: '^16', react: '^19', ...deps } }),
      'app/page.tsx': 'export default function P() { return <main>Hi</main>; }\n',
      ...files,
    }),
    { offline: true, useGit: false },
  );
const ids = async (r: ReturnType<typeof scan>, c: string) => category(await r, c).findings.map((f) => f.id);

test('an error tracker only counts once code imports or starts it', async () => {
  const sentry = { '@sentry/nextjs': '^9' };
  assert.ok((await ids(scan(sentry), 'monitoring')).includes('no-error-tracking'));
  for (const files of [
    { 'sentry.client.config.ts': "import * as Sentry from '@sentry/nextjs';\nSentry.init({});\n" },
    { 'public/index.html': '<script src="https://browser.sentry-cdn.com/8.0.0/bundle.min.js"></script>\n' },
  ] as Record<string, string>[])
    assert.ok(!(await ids(scan(sentry, files), 'monitoring')).includes('no-error-tracking'), Object.keys(files)[0]);
});

test('an AI package that nothing imports or calls has no rate limit to ask for', async () => {
  const unused = category(await scan({ openai: '^4' }), 'costs');
  assert.equal(unused.applicable, false);
  assert.deepEqual(unused.findings, []);
  const used = scan(
    { openai: '^4' },
    {
      'app/api/chat/route.ts':
        "import OpenAI from 'openai';\nexport async function POST() { return Response.json(await new OpenAI().chat.completions.create({})); }\n",
    },
  );
  assert.ok((await ids(used, 'costs')).includes('no-rate-limit'));
});
