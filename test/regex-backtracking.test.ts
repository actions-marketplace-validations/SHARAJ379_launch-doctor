import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { makeProject } from './helpers.js';

/**
 * The inputs from the stress harness's regex fuzzer (scripts/stress/fuzz.mjs, scenario F01) that made a scan hang
 * before 0.4.0. Each one ran a regular expression in quadratic time on a 100 KB file: minutes, or forever.
 */
const SIZE = 100_000;
const rep = (s: string) => s.repeat(Math.ceil(SIZE / s.length)).slice(0, SIZE);
const HOSTILE: Record<string, string> = {
  'run of letters': rep('a'),
  'run of capitals': rep('A'),
  'run of digits': rep('0'),
  'run of underscores': rep('_'),
  'run of dollar signs': rep('$'),
  'run of newlines': rep('\n'),
  'import then spaces': `import${rep(' ')}`,
  'async function then spaces': `export async function${rep(' ')}`,
  'const then spaces': `const${rep(' ')}`,
  'long url': `https://example.com/${rep('a/')}`,
  'key prefix run': rep(['sk', 'live', 'a'.repeat(24)].join('_')),
  'private key with no end': `${['-----BEGIN', 'PRIVATE KEY-----'].join(' ')}\n${rep('A')}`,
  'trpc procedure run': rep('aProcedure'),
  'toml bucket lines': rep('[storage.buckets.a]\n\n\n'),
};

/** The file types the fuzzer writes each input into, so every check sees it. */
const FILES: [string, (p: string) => string][] = [
  ['app/page.tsx', (p) => p],
  [
    'app/api/items/route.ts',
    (p) => `import { NextResponse } from 'next/server';\nexport async function POST(req: Request) {\n${p}\n}\n`,
  ],
  ['app/actions.ts', (p) => `'use server';\n${p}\n`],
  ['middleware.ts', (p) => `export const config = { matcher: [${p}] };\n${p}`],
  ['lib/server.js', (p) => `const express = require('express');\nconst app = express();\n${p}\n`],
  ['lib/trpc.ts', (p) => `import { initTRPC } from '@trpc/server';\n${p}\n`],
  ['lib/stripe.ts', (p) => `import Stripe from 'stripe';\n${p}\n`],
  ['supabase/migrations/001.sql', (p) => p],
  ['supabase/config.toml', (p) => p],
  ['firestore.rules', (p) => p],
  ['api/main.py', (p) => `from fastapi import FastAPI\nimport jwt\napp = FastAPI()\n${p}\n`],
  ['README.md', (p) => p],
  ['public/index.html', (p) => `<!doctype html><html><head>${p}</head><body>${p}</body></html>`],
  ['app/legal/page.tsx', (p) => `export default function P() { return <div>${p}</div>; }`],
];

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
/** Generous for slow CI machines: every input below scans in about a second on a laptop. Before, each one hung. */
const LIMIT_MS = 30_000;

test('inputs that made a regex backtrack scan in seconds, not minutes', () => {
  const files: Record<string, string> = {
    'package.json': JSON.stringify({
      name: 'fuzz',
      dependencies: { next: '15', '@supabase/supabase-js': '2', stripe: '17', '@trpc/server': '11', express: '4' },
    }),
  };
  Object.values(HOSTILE).forEach((payload, i) => {
    for (const [file, wrap] of FILES) files[`case${i}/${file}`] = wrap(payload);
  });
  const dir = makeProject(files);
  const started = Date.now();
  const r = spawnSync(process.execPath, [cli, dir, '--offline', '--no-file', '--json'], {
    encoding: 'utf8',
    timeout: LIMIT_MS * 2,
    maxBuffer: 64 * 1024 * 1024,
  });
  const ms = Date.now() - started;
  assert.equal(r.error, undefined, `the scan was killed after ${ms} ms (a regex is backtracking again)`);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(ms < LIMIT_MS, `the scan took ${ms} ms`);
});

test('long values in env files scan in seconds, not minutes', () => {
  // A sender address with no "@" (the email check) and a secret-sounding value with a long run of spaces (the comment
  // trimmer): each took quadratic time, so a crafted env file of a few hundred KB kept a scan running for minutes.
  const BIG = 500_000;
  const dir = makeProject({
    'package.json': JSON.stringify({ name: 'env-fuzz', dependencies: { resend: '4', next: '15' } }),
    '.env.example': `EMAIL_FROM=${'a'.repeat(BIG)}\n`,
    '.env': `API_KEY=a${' '.repeat(BIG)}b\n`,
  });
  const started = Date.now();
  const r = spawnSync(process.execPath, [cli, dir, '--offline', '--no-file', '--json'], {
    encoding: 'utf8',
    timeout: LIMIT_MS * 2,
    maxBuffer: 64 * 1024 * 1024,
  });
  const ms = Date.now() - started;
  assert.equal(r.error, undefined, `the scan was killed after ${ms} ms (a regex is backtracking again)`);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(ms < LIMIT_MS, `the scan took ${ms} ms`);
});
