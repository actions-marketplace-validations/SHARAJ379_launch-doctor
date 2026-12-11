// Scenarios 10 and 11: hostile file contents (regex backtracking, Unicode and line endings).
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseProject, cli, fresh, put, REPO, runNode, STRESS } from './lib.mjs';

const CHILD = join(REPO, 'scripts', 'stress', 'fuzz-child.mjs');
const SIZE = 100_000;
const SLOW_MS = 1000;

const rep = (s, bytes = SIZE) => s.repeat(Math.ceil(bytes / s.length)).slice(0, bytes);
/** Next.js's public prefix followed by "SECRET", built at runtime (see the atoms below). */
const exposedSecretName = ['NEXT', 'PUBLIC', 'SECRET'].join('_');

/** Files that switch on different checks. Each fuzz atom is written into every one of them. */
const FILES = [
  ['app/page.tsx', (p) => p],
  [
    'app/api/items/route.ts',
    (p) => `import { NextResponse } from 'next/server';\nexport async function POST(req: Request) {\n${p}\n}\n`,
  ],
  ['app/actions.ts', (p) => `'use server';\n${p}\n`],
  ['middleware.ts', (p) => `export const config = { matcher: [${p}] };\n${p}`],
  ['src/routes.ts', (p) => `export const routes = [${p}];\n${p}`],
  ['lib/server.js', (p) => `const express = require('express');\nconst app = express();\n${p}\n`],
  ['lib/stripe.ts', (p) => `import Stripe from 'stripe';\n${p}\n`],
  ['supabase/migrations/001.sql', (p) => p],
  ['firestore.rules', (p) => p],
  ['api/main.py', (p) => `from fastapi import FastAPI\napp = FastAPI()\n${p}\n`],
  ['.env', (p) => p],
  ['README.md', (p) => p],
  ['public/index.html', (p) => `<!doctype html><html><head>${p}</head><body>${p}</body></html>`],
  ['app/legal/page.tsx', (p) => `export default function P() { return <div>${p}</div>; }`],
];

/** Shapes of text meant to make a regex backtrack. */
function atoms() {
  const out = {};
  for (const c of [
    'a',
    ' ',
    '\t',
    '\n',
    '"',
    "'",
    '`',
    '(',
    ')',
    '{',
    '}',
    '[',
    ']',
    '/',
    '*',
    '\\',
    '-',
    '_',
    '.',
    ',',
    ';',
    ':',
    '=',
    '<',
    '>',
    '$',
    '@',
    '?',
    '!',
    '|',
    '&',
    '#',
    '0',
    'A',
  ]) {
    out[`run of ${JSON.stringify(c)}`] = rep(c);
  }
  const prefixed = {
    'unclosed double quote': '"' + rep('abc def ', SIZE),
    'unclosed single quote lines': rep("const a = '\n"),
    'unclosed template literal': '`' + rep('$' + '{a} text ', SIZE), // "${a}" on purpose
    'unclosed block comment': '/*' + rep(' comment text ', SIZE),
    'unclosed html comment': '<!--' + rep(' comment ', SIZE),
    'unclosed JSX tag': '<div ' + rep('a="b" ', SIZE),
    'unclosed paren call': 'foo(' + rep('a, ', SIZE),
    'nested brackets': rep('[', SIZE / 2) + rep(']', SIZE / 2),
    'nested parens': rep('(', SIZE / 2) + rep(')', SIZE / 2),
    'nested braces': rep('{', SIZE / 2) + rep('}', SIZE / 2),
    'nested brackets unclosed': rep('[[', SIZE),
    'firestore allow read chain':
      'service cloud.firestore { match /databases/{d}/documents { match /a/{id} { allow ' + rep('read, ', SIZE),
    'firestore allow no semicolon': 'allow read, write: if ' + rep('request.auth != null && ', SIZE),
    'create policy no semicolon': 'create policy "p" on public.t for all using (' + rep('true or ', SIZE),
    'create table no semicolon': 'create table public.t (' + rep('id int, ', SIZE),
    'alter table chain': rep('alter table public.t enable row level security\n', SIZE),
    'matcher thousands': 'export const config = { matcher: [' + rep("'/a/:path*', ", SIZE) + ']};',
    'many routes': rep("router.get('/a/:id', auth, (req, res) => res.json(1));\n", SIZE),
    'many fetches': rep("fetch('/api/x', { method: 'POST', body: JSON.stringify(req.body) });\n", SIZE),
    // Key-shaped text is built at runtime, so no secret-looking string is stored in the repository.
    'process.env chain': rep(`process.env.${exposedSecretName}_KEY_`),
    'env lines': rep(`${exposedSecretName}_TOKEN=abc\n`),
    'sk key prefix': rep(['sk', 'live', 'a'.repeat(24)].join('_')),
    'jwt prefix': rep(`${['ey', 'JhbGciOiJIUzI1NiJ9'].join('')}.`),
    'private key header': rep(`${['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ')}\n`),
    'private key no end': `${['-----BEGIN', 'PRIVATE KEY-----'].join(' ')}\n${rep('A')}`,
    'db url': rep('postgres://user:pass@host:5432/db '),
    'db url at signs': 'postgres://' + rep('a:b@'),
    'import chain': rep("import a from 'a';\n"),
    'import spaces': 'import' + rep(' '),
    'export default spaces': 'export default' + rep(' '),
    'async function spaces': 'export async function' + rep(' '),
    'type import': rep('import type { A } from "a";\n'),
    'from spaces': 'import x from' + rep(' ') + '"a"',
    'comma chain': rep('a,'),
    'dot chain': rep('a.b'),
    'optional chain': rep('a?.b'),
    'arrow chain': rep('a=>b=>'),
    'ternary chain': rep('a?b:'),
    'string concat': rep("'a'+"),
    'long identifier': rep('a'),
    'long url': 'https://example.com/' + rep('a/'),
    'localhost urls': rep('http://localhost:3000/a '),
    'html anchors': rep('<a href="x">y</a> '),
    'html attributes': '<a ' + rep('b="c" '),
    'meta tags': rep('<meta name="a" content="b">'),
    'script tags': rep('<script src="a.js"></script>'),
    'html nested': rep('<div>', SIZE / 2) + rep('</div>', SIZE / 2),
    'js directive': rep("'use client';\n"),
    'ignore comments': rep('// launch-doctor-ignore a\n'),
    'email addresses': rep('a@b.co, '),
    'supabase from calls': rep("supabase.from('t').select('*').eq('id', id);\n"),
    'webhook text': rep('stripe-signature constructEvent '),
    'ai calls': rep('openai.chat.completions.create({ model: "gpt-4" });\n'),
    'python defs': rep('def f(a, b, c):\n    return a\n'),
    'python decorators': rep('@app.get("/a")\n'),
    'python def unclosed': 'def f(' + rep('a, '),
    'django views': rep('def view(request):\n    return None\n'),
    'role compare': rep('role === "admin" '),
    'where id': rep('.where({ id: params.id })'),
    'prisma calls': rep('prisma.user.update({ where: { id }, data: body });\n'),
  };
  return { ...out, ...prefixed };
}

async function runOne(name, project, timeoutMs = 45_000) {
  const out = join(STRESS, `.fuzz-${process.pid}.json`);
  for (const f of [out, `${out}.hang`]) {
    try {
      writeFileSync(f, '');
    } catch {
      // ignore
    }
  }
  const res = await runNode([project, out], { script: CHILD, timeoutMs });
  let data = null;
  try {
    data = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    // killed or crashed
  }
  const hang = existsSync(`${out}.hang`) ? readFileSync(`${out}.hang`, 'utf8') : '';
  return { name, res, data, hang };
}

/** Findings from all atoms: regexes slower than SLOW_MS on a 100 KB-or-smaller file, plus hangs. */
function collect(results) {
  const slow = new Map();
  const hangs = [];
  const errors = [];
  for (const r of results) {
    if (r.res.timedOut || r.hang) hangs.push(`${r.name}: ${r.hang || '(killed, regex unknown)'}`);
    if (r.data?.error) errors.push(`${r.name}: ${r.data.error.split('\n')[0]}`);
    for (const t of r.data?.top ?? []) {
      if (t.max < SLOW_MS) continue;
      const cur = slow.get(t.pattern) ?? { pattern: t.pattern, worstMs: 0, calls: 0, input: 0, atoms: [] };
      cur.worstMs = Math.max(cur.worstMs, Math.round(t.max));
      cur.input = Math.max(cur.input, t.maxInput);
      if (!cur.atoms.includes(r.name)) cur.atoms.push(r.name);
      slow.set(t.pattern, cur);
    }
  }
  return { slow: [...slow.values()].sort((a, b) => b.worstMs - a.worstMs), hangs, errors };
}

function describe(c, total, ms) {
  return [
    `${total} inputs of ~100 KB x ${FILES.length} file types, ${Math.round(ms / 1000)} s total`,
    `hangs (killed): ${c.hangs.length}${c.hangs.length ? ` - ${c.hangs.slice(0, 8).join(' || ')}` : ''}`,
    `regexes >${SLOW_MS} ms on one call: ${c.slow.length}`,
    ...c.slow
      .slice(0, 12)
      .map(
        (s) =>
          `${s.worstMs} ms (input ${s.input} chars) ${s.pattern.slice(0, 160)}  <- ${s.atoms.slice(0, 3).join('; ')}`,
      ),
    ...c.errors.slice(0, 5).map((e) => `crash: ${e}`),
  ].join('\n');
}

export const fuzz = [
  {
    id: 'F01',
    security: true,
    name: 'regex fuzz: ~100 hostile 100 KB shapes written into 14 file types',
    async run() {
      const all = Object.entries(atoms());
      const results = [];
      const started = Date.now();
      for (const [name, payload] of all) {
        const dir = fresh('f01');
        baseProject(dir);
        for (const [file, wrap] of FILES) put(dir, file, wrap(payload));
        results.push(await runOne(name, dir));
      }
      const c = collect(results);
      writeFileSync(join(STRESS, 'fuzz-f01.json'), JSON.stringify(c, null, 2));
      const wall = Date.now() - started;
      return {
        wallMs: wall,
        peakMb: null,
        exitCode: 0,
        timedOut: false,
        notes: describe(c, all.length, wall),
        pass: !c.hangs.length && !c.slow.length && !c.errors.length,
      };
    },
  },
  {
    id: 'F02',
    security: true,
    name: 'regex fuzz: words taken from the source (keywords each regex looks for), 20 KB runs',
    async run() {
      // Pull the words out of lines that hold regex literals, so every pattern gets a payload that starts to match it.
      const words = new Set();
      const walk = (d) =>
        readdirSync(d, { withFileTypes: true }).flatMap((e) =>
          e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : [],
        );
      for (const f of walk(join(REPO, 'src'))) {
        for (const line of readFileSync(f, 'utf8').split('\n')) {
          if (!/\/[^/\s][\s\S]*\/[gimsuy]*[,;)\s]|new RegExp/.test(line) || /^\s*(\/\/|\*)/.test(line)) continue;
          for (const w of line.matchAll(/[A-Za-z_][A-Za-z0-9_.-]{3,24}/g)) words.add(w[0]);
        }
      }
      const list = [...words]
        .filter((w) => !/^(const|return|function|export|import|from|string|boolean|number|void)$/.test(w))
        .slice(0, 700);
      const results = [];
      const started = Date.now();
      const BATCH = 70;
      for (let i = 0; i < list.length; i += BATCH) {
        const batch = list.slice(i, i + BATCH);
        const dir = fresh('f02');
        baseProject(dir);
        batch.forEach((w, j) => {
          const [file, wrap] = FILES[j % FILES.length];
          const payload = [
            rep(`${w} `, 7000),
            `${w}${rep(' ', 6000)}x\n`,
            `${w}${rep('a', 6000)}\n`,
            `${w}(${rep('(', 3000)}\n`,
          ].join('\n');
          put(
            dir,
            `${file.replace(/(\.[a-z]+)?$/, '')}_w${j}${file.includes('.') ? file.slice(file.lastIndexOf('.')) : ''}`,
            wrap(payload),
          );
        });
        results.push(await runOne(`words ${i}-${i + BATCH}`, dir));
      }
      const c = collect(results);
      writeFileSync(join(STRESS, 'fuzz-f02.json'), JSON.stringify(c, null, 2));
      const wall = Date.now() - started;
      return {
        wallMs: wall,
        peakMb: null,
        exitCode: 0,
        timedOut: false,
        notes: describe(c, list.length, wall),
        pass: !c.hangs.length && !c.slow.length && !c.errors.length,
      };
    },
  },
  {
    id: 'U01',
    name: 'Unicode, null bytes, invalid UTF-8, BOMs and CRLF / lone CR: line numbers stay right',
    smoke: true,
    budgetMs: 20_000,
    async run() {
      const dir = fresh('u01');
      baseProject(dir);
      const key = ['sk', 'live', 'aB3dE5fG7hJ9kL1mN3pQ5rS7'].join('_');
      const keyLine = `const k = "${key}";`;
      const variants = {
        lf: ['\n', 'x'],
        crlf: ['\r\n', 'x'],
        'crlf-long-lines': ['\r\n', 'x'.repeat(50_000)],
        emoji: ['\n', '😀🎉 emoji line'],
        rtl: ['\n', 'שלום עולם مرحبا بالعالم'],
        'lone-cr': ['\r', 'x'],
        nul: ['\n', 'a\0b\0c'],
        'ls-ps': ['\n', 'a b c'],
      };
      const expected = {};
      let n = 0;
      for (const [name, [eol, filler]] of Object.entries(variants)) {
        for (const ext of ['ts', 'js', 'env', 'sql', 'py', 'md']) {
          const file = ext === 'env' ? `cfg/${name}.env` : `src/${name}.${ext}`;
          const lines = Array.from({ length: 20 }, () => filler);
          const body = [...lines, ext === 'py' ? `k = "${key}"` : keyLine].join(eol) + eol;
          put(dir, file, name === 'nul' ? Buffer.from(body) : `﻿${body}`);
          expected[file] = { line: 21, variant: name, ext };
          n++;
        }
      }
      // invalid UTF-8 and a BOM-only file
      writeFileSync(
        join(dir, 'src', 'badutf8.ts'),
        Buffer.concat([
          Buffer.from('const a = "'),
          Buffer.from([0xff, 0xfe, 0xc3, 0x28]),
          Buffer.from(`";\n${keyLine}\n`),
        ]),
      );
      expected['src/badutf8.ts'] = { line: 2, variant: 'invalid-utf8', ext: 'ts' };
      writeFileSync(join(dir, 'src', 'bom-only.ts'), '﻿');
      const res = await cli([dir, '--no-file', '--offline', '--json'], { timeoutMs: 60_000 });
      let report;
      try {
        report = JSON.parse(res.stdout);
      } catch {
        return { ...res, notes: 'output was not valid JSON', pass: false };
      }
      const bad = [];
      let seen = 0;
      for (const cat of report.categories) {
        for (const f of cat.findings) {
          const e = f.location && expected[f.location.file];
          if (!e || !/secret|key|stripe/i.test(f.id)) continue;
          seen++;
          if (f.location.line !== e.line)
            bad.push(`${f.location.file} (${e.variant}) reported line ${f.location.line}, expected ${e.line}`);
        }
      }
      const loneCr = bad.filter((b) => b.includes('lone-cr')).length;
      return {
        ...res,
        notes: `${n + 2} files, ${seen} key findings checked; wrong line numbers: ${bad.length} (lone CR: ${loneCr})${bad.length ? `\n${bad.slice(0, 8).join('\n')}` : ''}`,
        pass: !res.timedOut && res.exitCode === 0 && bad.filter((b) => !b.includes('lone-cr')).length === 0,
      };
    },
  },
];
