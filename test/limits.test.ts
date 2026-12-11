import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDoctor } from '../src/index.js';
import { MAX_TOTAL_BYTES, ProjectContext } from '../src/project.js';
import { BYTE_LIMIT_NOTE, renderReport } from '../src/report.js';
import { makeProject } from './helpers.js';

test('the total-bytes cap is 128 MB', () => {
  assert.equal(MAX_TOTAL_BYTES, 128 * 1024 * 1024);
});

test('a scan stops reading files at the byte cap, and the report says so', async () => {
  const files: Record<string, string> = { 'package.json': '{"name":"big"}' };
  for (let i = 0; i < 10; i++) files[`src/f${i}.ts`] = `export const a${i} = "${'x'.repeat(1000)}";\n`;
  const dir = makeProject(files);

  const ctx = new ProjectContext(dir, { maxBytes: 4000 });
  assert.ok(ctx.byteLimitReached);
  assert.ok(ctx.files.reduce((n, f) => n + f.content.length, 0) <= 4000);
  assert.equal(ctx.paths.length, 11, 'every path is still listed');

  const capped = await runDoctor(dir, { offline: true, maxBytes: 4000 });
  assert.equal(capped.byteLimitReached, true);
  assert.ok(renderReport(capped).includes(BYTE_LIMIT_NOTE));

  const normal = await runDoctor(dir, { offline: true });
  assert.equal(normal.byteLimitReached, undefined);
  assert.ok(!renderReport(normal).includes(BYTE_LIMIT_NOTE));
});
