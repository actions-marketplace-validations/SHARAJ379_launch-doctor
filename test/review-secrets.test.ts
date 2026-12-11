import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import type { Finding, Report } from '../src/types.js';
import { fakeKey, makeProject } from './helpers.js';

// Cases the December 2026 review proved wrong (docs/audits and the 0.4.7 CHANGELOG).

const PKG = JSON.stringify({ name: 'app', dependencies: { vite: '^6.0.0', react: '^19.0.0' } });
const scan = (files: Record<string, string>) => runDoctor(makeProject(files), { offline: true, useGit: false });
const findings = (r: Report, id: string): Finding[] =>
  r.categories.flatMap((c) => c.findings).filter((f) => f.id === id);

test('a private key written on one line with escaped \\r\\n (OWASP Juice Shop lib/insecurity.ts) is found', async () => {
  // The source file holds the two characters backslash-r and backslash-n, as a JavaScript string literal would.
  const body = fakeKey('MIICXAIBAAKBgQ', 120, 11);
  const crlf = String.raw`\r\n`;
  const line = `const privateKey = '-----BEGIN RSA PRIVATE KEY-----${crlf}${body}${crlf}-----END RSA PRIVATE KEY-----'\n`;
  const r = await scan({ 'package.json': PKG, 'lib/insecurity.ts': line });
  const hits = r.categories.flatMap((c) => c.findings).filter((f) => f.location?.file === 'lib/insecurity.ts');
  assert.equal(hits.length, 1, JSON.stringify(hits.map((f) => f.id)));
  assert.equal(hits[0]!.severity, 'critical');
  assert.match(hits[0]!.title, /private key/i);
});

test('a public-prefix secret only in .env.example with a placeholder, read by code, is reported at the code without claiming a leak', async () => {
  const r = await scan({
    'package.json': PKG,
    '.env.example': 'VITE_GITHUB_ACCESS_TOKEN=your_github_personal_access_token_here\n',
    'src/github.ts': 'export const token = import.meta.env.VITE_GITHUB_ACCESS_TOKEN;\n',
  });
  const [f, ...rest] = findings(r, 'public-secret-variable');
  assert.ok(f && !rest.length);
  assert.equal(f.location?.file, 'src/github.ts');
  assert.equal(f.severity, 'critical', 'the next deploy with a value would leak it');
  assert.equal(f.display?.rotate, undefined, 'no "rotate first" for a key nothing proves was set');
  assert.doesNotMatch(f.fixPrompt, /has already been public/);
  assert.doesNotMatch(`${f.title} ${f.why} ${f.display?.title}`, /exposed|is public|has leaked|already/i);
  assert.match(f.fixPrompt, /never was, nothing has leaked/);
});

test('a public-prefix secret only in a template, read by nothing, is a warning, not critical', async () => {
  const r = await scan({
    'package.json': PKG,
    '.env.example': 'VITE_GITHUB_ACCESS_TOKEN=your_github_personal_access_token_here\n',
    '.env.production': 'VITE_GITHUB_ACCESS_TOKEN=\n',
    'src/main.ts': 'console.log("hi");\n',
  });
  const [f, ...rest] = findings(r, 'public-secret-variable');
  assert.ok(f && !rest.length);
  assert.equal(f.severity, 'warning');
  assert.equal(f.location?.file, '.env.example');
  assert.match(f.why, /nothing has leaked/);
  assert.equal(f.display?.rotate, undefined);
});

test('a public-prefix variable with a real value in .env is still critical, leaked, with a rotate link', async () => {
  const r = await scan({
    'package.json': PKG,
    '.gitignore': '.env\n',
    '.env': `VITE_OPENAI_API_KEY=${fakeKey('sk-proj-', 48, 5)}\n`,
    'src/ai.ts': 'export const key = import.meta.env.VITE_OPENAI_API_KEY;\n',
  });
  const [f] = findings(r, 'public-secret-variable');
  assert.ok(f);
  assert.equal(f.severity, 'critical');
  assert.equal(f.location?.file, '.env');
  assert.ok(f.display?.rotate, 'rotate first');
  assert.match(f.fixPrompt, /has already been public/);
});
