import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { category, makeProject } from './helpers.js';

// 0.4.10: a sign-in middleware that leaves /api out protects no API route. Found on one of the review's apps.

const ROUTE = `import { createClient } from '@supabase/supabase-js';
export async function POST(request: Request) {
  const { userId } = await request.json();
  const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  await supabase.auth.admin.deleteUser(userId);
  return Response.json({ ok: true });
}
`;
const found = async (middleware: string, extra: Record<string, string> = {}) =>
  category(
    await runDoctor(
      makeProject({
        'package.json': JSON.stringify({ name: 'a', dependencies: { next: '^16', '@supabase/supabase-js': '^2' } }),
        'app/api/admin/delete-user/route.ts': ROUTE,
        'middleware.ts': middleware,
        ...extra,
      }),
      { offline: true, useGit: false },
    ),
    'access',
  ).findings.filter((f) => f.id === 'open-admin-endpoint');

const BLOCKS = "return NextResponse.redirect(new URL('/login', request.url));";

test('a matcher or an early return that leaves /api out does not protect an API route', async () => {
  const matcher = `export function middleware(request) { ${BLOCKS} }
export const config = { matcher: ['/((?!api|_next/static|favicon.ico).*)'] };
`;
  assert.equal((await found(matcher))[0]?.severity, 'critical');
  const earlyReturn = `export function middleware(request) {
  const { pathname } = request.nextUrl;
  if (pathname.startsWith('/api/') || pathname.startsWith('/_next/')) {
    return NextResponse.next();
  }
  ${BLOCKS}
}
`;
  assert.equal((await found(earlyReturn))[0]?.severity, 'critical');
  // A middleware that does run on /api still counts.
  const covers = `export function middleware(request) { ${BLOCKS} }
export const config = { matcher: ['/api/:path*'] };
`;
  assert.deepEqual(await found(covers), []);
});

test('a route that checks an API key is not open', async () => {
  const keyed = ROUTE.replace(
    'const { userId }',
    'const auth = await validateApiKey(request);\n  if (!auth.success) return new Response(null, { status: 401 });\n  const { userId }',
  );
  const middleware = "export const config = { matcher: ['/((?!api).*)'] };\n";
  assert.deepEqual(await found(middleware, { 'app/api/admin/delete-user/route.ts': keyed }), []);
});

test('a session helper that is also named middleware.ts protects nothing by itself', async () => {
  const helper = { 'utils/supabase/middleware.ts': `export function updateSession(request) { ${BLOCKS} }\n` };
  const root = `import { updateSession } from '@/utils/supabase/middleware';
export function middleware(request) { return updateSession(request); }
export const config = { matcher: ['/((?!api|_next/static).*)'] };
`;
  assert.equal((await found(root, helper))[0]?.severity, 'critical');
  assert.deepEqual(await found(root.replace('(?!api|', '(?!'), helper), []);
});
