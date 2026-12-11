import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { renderFixes } from '../src/fixes.js';
import { placeFindings, renderInlineComment, renderPrComment } from '../src/github.js';
import { runDoctor } from '../src/index.js';
import { md, mdCode, stripControl } from '../src/sanitize.js';
import { renderStepSummary } from '../src/summary.js';
import type { Finding } from '../src/types.js';
import { makeProject } from './helpers.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
// Built at runtime with String.fromCharCode, so no formatter writes them into this file as invisible characters.
const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const RLO = String.fromCharCode(0x202e);
const LS = String.fromCharCode(0x2028);
const HOSTILE = `${ESC}[2J${ESC}[31mEVIL${ESC}]0;pwned${BEL}${RLO}gnp.exe`;

test('terminal control characters from scanned files never reach the terminal or --json', () => {
  const publicName = ['NEXT', 'PUBLIC', 'SECRET', 'KEY'].join('_');
  const dir = makeProject({
    'package.json': JSON.stringify({ name: HOSTILE, dependencies: { next: '15', '@supabase/supabase-js': '2' } }),
    'app/page.tsx': `const a = supabase.from('${HOSTILE}').select('*');\nconst b = process.env.${publicName};\n`,
    'supabase/migrations/1.sql': `create table "${HOSTILE}" (id int);\ncreate policy "${HOSTILE}" on "${HOSTILE}" for all using (true);\n`,
  });
  for (const args of [[], ['--json']]) {
    const r = spawnSync(process.execPath, [cli, dir, '--offline', '--no-file', ...args], {
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
    });
    assert.notEqual(r.status, 2, r.stderr);
    for (const bad of [ESC, BEL, RLO]) {
      assert.ok(!r.stdout.includes(bad), `${args.join(' ') || 'report'}: ${JSON.stringify(bad)} reached stdout`);
    }
  }
  assert.equal(stripControl(`a${ESC}b\u0000c\td\ne${LS}f`), 'abc\td\ne\nf');
});

test('Markdown helpers escape links, images, HTML and @mentions, and keep code spans', () => {
  assert.equal(md('ping @octocat'), 'ping @​octocat');
  assert.equal(md('<img src=x onerror=alert(1)>'), '&lt;img src=x onerror=alert\\(1\\)&gt;');
  assert.equal(md('[click](https://evil.example)'), '\\[click\\]\\(https://evil.example\\)');
  assert.equal(md('table `a|b` is open'), 'table `a\\|b` is open');
  assert.equal(md('`app/@modal/page.tsx`'), '`app/@modal/page.tsx`', 'code spans are left as they are');
  assert.equal(md('line one\nline two'), 'line one line two');
  assert.equal(mdCode('a`b'), '``a`b``');
  assert.equal(mdCode('`x'), '`` `x ``');
});

/** Markdown with its inline code spans removed, read the way GitHub does (a span ends at an equal backtick run). */
function withoutCode(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf('`', i);
    if (open < 0) return out + text.slice(i);
    if (open > 0 && text[open - 1] === '\\') {
      out += text.slice(i, open + 1);
      i = open + 1;
      continue;
    }
    const run = /^`+/.exec(text.slice(open))![0];
    const close = text.indexOf(run, open + run.length);
    out += text.slice(i, open);
    if (close < 0) {
      out += run;
      i = open + run.length;
    } else i = close + run.length;
  }
  return out;
}

/** A finding whose text and path come from a hostile file. */
function hostileFinding(): Finding {
  const file = 'src/a`b<script>@octocat-->.ts';
  return {
    id: 'stripe-live-key',
    severity: 'critical',
    title: 'Key in `x` @octocat <img src=x onerror=alert(1)> [click](https://evil.example)',
    why: 'Because @octocat said so. ![tracker](https://evil.example/p.png) <details open>',
    fixPrompt: 'Remove it. @octocat <b>bold</b>',
    location: { file, line: 1 },
    fingerprint: `stripe-live-key|${file}|0123456789abcdef`,
  };
}

test('PR comments, the job summary and LAUNCH_FIXES.md escape text from scanned files', async () => {
  const report = await runDoctor(makeProject({ 'package.json': '{"name":"@octocat/<b>app</b>"}' }), { offline: true });
  const f = hostileFinding();
  report.categories[0]!.findings.push(f);
  report.categories[0]!.manual.push({
    id: 'x',
    title: '@octocat check <i>this</i>',
    how: '[link](https://evil.example)',
  });
  const placement = placeFindings(report, new Map([[f.location!.file, 'all']]), '');
  const ctx = {
    apiUrl: 'https://api.github.com',
    serverUrl: 'https://github.com',
    repo: 'o/r',
    number: 1,
    headSha: 'a'.repeat(40),
    token: 't',
    prefix: '',
  };
  const outputs = {
    'PR summary comment': renderPrComment(report, placement, ctx),
    'inline comment': renderInlineComment(placement.inPr[0]!),
    'job summary': renderStepSummary(report),
    'LAUNCH_FIXES.md': renderFixes(report),
  };
  for (const [name, text] of Object.entries(outputs)) {
    // Prompts sit in code fences and paths in code spans, where nothing renders and @names don't notify; only the
    // text outside them matters.
    const outside = withoutCode(text.replace(/(`{3,})text\n[\s\S]*?\n\1/g, ''));
    assert.ok(!/@octocat/.test(outside), `${name}: a raw @mention`);
    assert.ok(!/<(img|script|details open|b>|i>)/.test(outside), `${name}: raw HTML from a file`);
    assert.ok(!/\]\(https:\/\/evil/.test(outside), `${name}: a link from a file`);
  }
  const marker = outputs['inline comment'].split('\n')[0]!;
  assert.match(marker, /^<!-- launch-doctor:finding \S+ -->$/);
  assert.equal(marker.split('-->').length, 2, 'a path in the hidden marker must not end it early');
});
