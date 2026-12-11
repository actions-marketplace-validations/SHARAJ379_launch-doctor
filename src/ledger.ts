import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Finding, Report } from './types.js';

/**
 * What the MCP server remembers about a folder between tool calls. It lives in process memory only, is never written
 * anywhere and ends with the server. It holds the first and the latest full scan, the ids the server has handed out,
 * and the scans that are running right now, so two calls for the same scan share one scan.
 */

/** A request was cancelled by the client. */
export class CancelledError extends Error {
  constructor() {
    super('Cancelled.');
  }
}

const tick = () => new Promise<void>((done) => setImmediate(done));

/**
 * Called by a scan before its file walk and before each category. It lets other messages be read (so the server
 * answers while a scan runs), then stops the scan if its request was cancelled. The file walk itself cannot be
 * interrupted: a cancel that arrives during it takes effect when the walk ends.
 */
export async function checkpoint(signal?: AbortSignal): Promise<void> {
  await tick();
  if (signal?.aborted) throw new CancelledError();
}

/** A complete scan of the whole project (every category, no history), as a snapshot other tools can read. */
export interface Snapshot {
  /** A counter plus a short hash of the ids: the same scan result has the same id, a new scan a new one. */
  id: string;
  generation: number;
  at: string;
  report: Report;
}

/** What `verify_fix` needs to know about a finding the server has shown: no source text, so no key can be in it. */
export interface IssuedFinding {
  ref: string;
  rule: string;
  category: string;
  severity: Finding['severity'];
  title: string;
  file?: string;
  line?: number;
  /** The hash of the matched line's text (the last part of the fingerprint): the same code in another file matches. */
  code?: string;
  /** What the finding is about (Finding.subjects), so a finding whose id changed can still be recognised. */
  subjects?: string[];
  generation: number;
}

/** Ids kept per folder; the oldest are dropped first. */
export const MAX_ISSUED = 20_000;
const MAX_LEDGERS = 8;

/** The part of a fingerprint ("rule|file|hash") that says what the line held, wherever it moves. */
function codePart(fingerprint: string | undefined): string | undefined {
  if (!fingerprint) return undefined;
  const at = fingerprint.lastIndexOf('|');
  return at >= 0 ? fingerprint.slice(at + 1) : undefined;
}

function shortHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
  return h.toString(16).padStart(8, '0');
}

export class Ledger {
  /** The first complete scan the server made. Set once; never replaced. */
  first: Snapshot | undefined;
  /** The newest complete scan, from any tool. */
  latest: Snapshot | undefined;
  /**
   * The report of the last scan_project (any options), which the ids and numbers of explain_finding, fix_prompt and
   * rescan refer to.
   */
  lastShown: Report | undefined;
  readonly issued = new Map<string, IssuedFinding>();
  private generation = 0;

  /** Remember a finished scan. `full` is true for a scan of every category and no git history. */
  record(report: Report, full: boolean): Snapshot {
    const generation = ++this.generation;
    const refs: string[] = [];
    for (const c of report.categories) {
      for (const f of c.findings) {
        if (!f.ref) continue;
        refs.push(f.ref);
        const code = codePart(f.fingerprint);
        this.issued.delete(f.ref);
        this.issued.set(f.ref, {
          ref: f.ref,
          rule: f.id,
          category: c.id,
          severity: f.severity,
          title: f.display?.title ?? f.title,
          ...(f.location?.file ? { file: f.location.file } : {}),
          ...(f.location?.line ? { line: f.location.line } : {}),
          ...(code ? { code } : {}),
          ...(f.subjects?.length ? { subjects: f.subjects.slice(0, 50) } : {}),
          generation,
        });
      }
    }
    while (this.issued.size > MAX_ISSUED) this.issued.delete(this.issued.keys().next().value as string);
    const snapshot: Snapshot = {
      id: `${generation}-${shortHash(refs.join(','))}`,
      generation,
      at: report.generatedAt,
      report,
    };
    if (full) {
      this.first ??= snapshot;
      this.latest = snapshot;
    }
    return snapshot;
  }
}

const ledgers = new Map<string, Ledger>();

function ledgerKey(root: string): string {
  let path: string;
  try {
    path = realpathSync.native(root);
  } catch {
    path = resolve(root);
  }
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

/** The ledger of a folder (made on first use). At most 8 folders are kept; the least recently used goes first. */
export function ledgerFor(root: string): Ledger {
  const key = ledgerKey(root);
  let ledger = ledgers.get(key);
  if (ledger) {
    ledgers.delete(key);
    ledgers.set(key, ledger);
    return ledger;
  }
  ledger = new Ledger();
  ledgers.set(key, ledger);
  while (ledgers.size > MAX_LEDGERS) ledgers.delete(ledgers.keys().next().value as string);
  return ledger;
}

/** For tests: forget everything. */
export function resetLedgers(): void {
  ledgers.clear();
  flights.clear();
}

interface Flight {
  promise: Promise<Report>;
  controller: AbortController;
  waiters: number;
}

const flights = new Map<string, Flight>();

/**
 * Run `start` once for a key, however many callers ask while it runs: they all get the same report. A caller that is
 * cancelled stops waiting (and gets CancelledError); the scan itself is only aborted when no caller is left.
 */
export function sharedScan(
  key: string,
  start: (signal: AbortSignal) => Promise<Report>,
  signal?: AbortSignal,
): Promise<Report> {
  let flight = flights.get(key);
  if (!flight) {
    const controller = new AbortController();
    const created = { controller, waiters: 0 } as Flight;
    created.promise = start(controller.signal).finally(() => {
      if (flights.get(key) === created) flights.delete(key);
    });
    // Everyone who waits handles the rejection themselves; this stops it from being reported twice.
    created.promise.catch(() => undefined);
    flights.set(key, created);
    flight = created;
  }
  const current = flight;
  current.waiters++;
  return new Promise<Report>((resolveReport, rejectReport) => {
    let done = false;
    const leave = (): boolean => {
      if (done) return false;
      done = true;
      current.waiters--;
      signal?.removeEventListener('abort', onAbort);
      return true;
    };
    const onAbort = () => {
      if (!leave()) return;
      if (current.waiters <= 0) current.controller.abort();
      rejectReport(new CancelledError());
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    current.promise.then(
      (report) => {
        if (leave()) resolveReport(report);
      },
      (err) => {
        if (leave()) rejectReport(err);
      },
    );
  });
}
