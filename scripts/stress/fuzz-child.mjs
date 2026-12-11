// Runs one scan in-process while timing every RegExp execution, so a slow scan can be blamed on a
// specific regular expression. Used by fuzz.mjs. Usage: node fuzz-child.mjs <folder> <out.json>
//
// A watchdog thread notices when one regex execution has been running for too long (a catastrophic
// backtrack never returns, so the main thread cannot report it) and writes the pattern to <out>.hang.
import { writeFileSync } from 'node:fs';
import { Worker, isMainThread, workerData } from 'node:worker_threads';

const HANG_MS = Number(process.env.STRESS_HANG_MS ?? 5000);

if (!isMainThread) {
  const { sab, hangFile } = workerData;
  const start = new Int32Array(sab, 0, 1);
  const len = new Int32Array(sab, 8, 1);
  const bytes = new Uint8Array(sab, 16, 1000);
  setInterval(() => {
    const t = Atomics.load(start, 0);
    // Times are kept in an Int32 (milliseconds, wrapping), so compare as a wrapped difference.
    if (t && (((Date.now() | 0) - t) | 0) > HANG_MS) {
      const source = Buffer.from(bytes.slice(0, Atomics.load(len, 0))).toString('utf8');
      writeFileSync(hangFile, source);
    }
  }, 250);
} else {
  const [dir, out] = process.argv.slice(2);
  const sab = new SharedArrayBuffer(1100);
  const start = new Int32Array(sab, 0, 1);
  const len = new Int32Array(sab, 8, 1);
  const bytes = new Uint8Array(sab, 16, 1000);
  new Worker(new URL(import.meta.url), { workerData: { sab, hangFile: `${out}.hang` } }).unref();

  const originalExec = RegExp.prototype.exec;
  const stats = new Map(); // RegExp object -> { total, max, calls, maxInput }
  let last = null;
  RegExp.prototype.exec = function exec(input) {
    if (this !== last) {
      last = this;
      const b = Buffer.from(`/${this.source}/${this.flags}`.slice(0, 900));
      bytes.set(b);
      Atomics.store(len, 0, b.length);
    }
    start[0] = Date.now() | 1;
    const t0 = performance.now();
    const r = originalExec.call(this, input);
    const d = performance.now() - t0;
    start[0] = 0;
    let s = stats.get(this);
    if (!s) stats.set(this, (s = { total: 0, max: 0, calls: 0, maxInput: 0 }));
    s.total += d;
    s.calls++;
    if (d > s.max) {
      s.max = d;
      s.maxInput = typeof input === 'string' ? input.length : 0;
    }
    return r;
  };

  const { runDoctor } = await import('../../dist/src/index.js');
  const t0 = performance.now();
  let error = null;
  try {
    await runDoctor(dir, { offline: true });
  } catch (e) {
    error = String(e?.stack ?? e).slice(0, 500);
  }
  const wall = performance.now() - t0;
  // Merge regex objects that share a pattern.
  const bySource = new Map();
  for (const [re, s] of stats) {
    const key = `/${re.source}/${re.flags}`;
    const m = bySource.get(key) ?? { pattern: key, total: 0, max: 0, calls: 0, maxInput: 0 };
    m.total += s.total;
    m.calls += s.calls;
    if (s.max > m.max) {
      m.max = s.max;
      m.maxInput = s.maxInput;
    }
    bySource.set(key, m);
  }
  const top = [...bySource.values()].sort((a, b) => b.max - a.max).slice(0, 12);
  writeFileSync(out, JSON.stringify({ wallMs: Math.round(wall), error, top }));
  process.exit(0);
}
