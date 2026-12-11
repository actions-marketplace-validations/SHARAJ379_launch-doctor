import { BLIND_SPOTS, type BlindSpotContext } from './coverage-blind-spots.js';
import { MAX_FILE_SIZE, MAX_FILES, MAX_IGNORE_LINES, MAX_TOTAL_BYTES } from './project.js';
import type { Report, ScanCoverage } from './types.js';

/**
 * What a scan did and did not look at, as data: the categories that ran, were skipped or could not run (with the
 * reason), the stack, the files read and left out, the limits that were hit, the network checks that were not made,
 * the blind spots that apply to this project, and the checklist of what Launch Doctor cannot see from the code. A pure
 * function of a report. See docs/mcp-tools.md, section 4.2.
 */

export interface CoverageCategory {
  id: string;
  name: string;
  status: 'ran' | 'not_checked' | 'skipped' | 'not_applicable' | 'crashed';
  /** Why it did not run. */
  reason?: string;
  findings: number;
  checklist: number;
}

export interface CoverageLimit {
  name: string;
  limit: string;
  hit: boolean;
}

export interface CoverageReport {
  categories: CoverageCategory[];
  stack: string[];
  /** What was not checked, and why. */
  notRead?: Report['notRead'];
  /** Counters of the file walk; null for a report that has none (an older report). */
  files: (ScanCoverage & { nestedRepos: string[] }) | null;
  limits: CoverageLimit[];
  network: { requestsMade: number; skipped: string[]; notRun: string[] };
  /** Set when only some files were reported on (fast mode). */
  partial?: { files: number };
  blindSpots: { id: string; text: string }[];
  /** Things to check by hand, which Launch Doctor cannot see from code (at most 40). */
  checklist: { id: string; category: string; title: string; how: string }[];
  checklistOmitted: number;
}

const MAX_CHECKLIST = 40;
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 3)}...` : text);

export function coverageReport(report: Report, options: { offline?: boolean } = {}): CoverageReport {
  const offline = options.offline ?? true;
  const categories: CoverageCategory[] = report.categories.map((c) => {
    const base = { id: c.id, name: c.name, findings: c.findings.length, checklist: c.manual.length };
    if (c.skipped) return { ...base, status: 'skipped', reason: 'left out with only or skip' };
    if (c.note?.startsWith('This check crashed')) return { ...base, status: 'crashed', reason: cut(c.note, 200) };
    if (!c.applicable) return { ...base, status: 'not_applicable', reason: c.note ?? 'not used by this project' };
    if (c.notChecked)
      return { ...base, status: 'not_checked', reason: 'nothing in it could be verified from the code' };
    return { ...base, status: 'ran' };
  });
  // The blind spots of a check apply even when it could verify nothing.
  const ran = new Set(categories.filter((c) => c.status === 'ran' || c.status === 'not_checked').map((c) => c.id));
  const counters = report.coverage;
  const languages = counters ? new Map(counters.languages.map((l) => [l.ext, l.files])) : null;
  const context: BlindSpotContext = { report, ran, languages };
  const checklist = report.categories.flatMap((c) =>
    c.manual.map((m) => ({ id: m.id, category: c.id, title: cut(m.title, 200), how: cut(m.how, 300) })),
  );
  return {
    categories,
    stack: report.stack,
    ...(report.notRead ? { notRead: report.notRead } : {}),
    files: counters ? { ...counters, nestedRepos: report.nestedRepos ?? [] } : null,
    limits: [
      { name: 'files', limit: `${MAX_FILES.toLocaleString('en-US')} files`, hit: report.truncated },
      { name: 'text read', limit: `${MAX_TOTAL_BYTES / 1024 / 1024} MB`, hit: report.byteLimitReached === true },
      {
        name: 'size of one file',
        limit: `${MAX_FILE_SIZE / 1_000_000} MB`,
        hit: (counters?.skipped.tooLarge ?? 0) > 0,
      },
      {
        name: 'lines of .launchdoctorignore',
        limit: `${MAX_IGNORE_LINES.toLocaleString('en-US')} lines`,
        hit: (report.ignoreLinesSkipped ?? 0) > 0,
      },
    ],
    network: {
      requestsMade: 0,
      skipped:
        offline && ran.has('email')
          ? [
              'email DNS lookups (SPF, DKIM and DMARC records): this scan makes no network requests, so the command-line tool can report email findings that this scan cannot',
            ]
          : [],
      notRun: ['scan_url checks of the deployed site (the only tool that uses the network)'],
    },
    ...(report.partial ? { partial: { files: report.partial.files.length } } : {}),
    blindSpots: BLIND_SPOTS.filter((b) => b.applies(context)).map(({ id, text }) => ({ id, text })),
    checklist: checklist.slice(0, MAX_CHECKLIST),
    checklistOmitted: Math.max(0, checklist.length - MAX_CHECKLIST),
  };
}
