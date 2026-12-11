import type { IssuedFinding } from './ledger.js';
import type { Finding, Grade, Report, Severity } from './types.js';

/**
 * Did a fix work? One finding that the server has shown is checked against a new scan of the whole project, and the
 * answer is one of five. "Fixed" is only ever said when the rule really looked: its category ran, its file was read,
 * and the finding was not silenced. When that cannot be shown, the answer is "could_not_check", never "fixed". A pure
 * function of the issued finding and two reports. See docs/mcp-tools.md, section 4.5.
 */

export type VerifyStatus = 'fixed' | 'still_present' | 'moved' | 'fixed_but_new_findings' | 'could_not_check';

export interface VerifiedFinding {
  id: string;
  severity: Severity;
  title: string;
  file?: string;
  line?: number;
}

export interface VerifyResult {
  status: VerifyStatus;
  /** Why, in a sentence: always set for could_not_check and moved, and where it helps for the others. */
  reason?: string;
  was: { rule: string; severity: Severity; title: string; file?: string; line?: number };
  /** Where the finding is now (still_present and moved). */
  now?: { ref: string; file?: string; line?: number };
  /** Findings that appeared in the same file, or for the same rule, which the fix may have caused (at most 10). */
  newFindings: VerifiedFinding[];
  newFindingsOmitted: number;
  /** New findings somewhere else: counted, not blamed on this fix. */
  otherNewFindings: number;
  ran: { category: string; status: 'ran' | 'skipped' | 'not_applicable' | 'crashed' };
  grade: { before?: Grade | null; after: Grade | null };
}

export interface VerifyInput {
  issued: IssuedFinding;
  /** The previous full scan. Findings that were not in it are "new". Without it, new problems are not looked for. */
  base?: Report;
  /** The new full scan, made with probe (for the finding's file) and reportSilenced. */
  after: Report;
}

const MAX_NEW = 10;
const TITLE_MAX = 160;

const cut = (text: string) => (text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX - 3)}...` : text);
const codeOf = (fingerprint: string | undefined) => {
  const at = fingerprint?.lastIndexOf('|') ?? -1;
  return fingerprint && at >= 0 ? fingerprint.slice(at + 1) : undefined;
};
const subjectName = (s: string) => s.slice(s.indexOf(':') + 1);

function allFindings(report: Report): Finding[] {
  return report.categories.flatMap((c) => c.findings);
}

function place(f: Finding) {
  return {
    ref: f.ref ?? '',
    ...(f.location?.file ? { file: f.location.file } : {}),
    ...(f.location?.line ? { line: f.location.line } : {}),
  };
}

function listed(f: Finding): VerifiedFinding {
  return {
    id: f.ref ?? '',
    severity: f.severity,
    title: cut(f.display?.title ?? f.title),
    ...(f.location?.file ? { file: f.location.file } : {}),
    ...(f.location?.line ? { line: f.location.line } : {}),
  };
}

export function verifyFinding({ issued, base, after }: VerifyInput): VerifyResult {
  const category = after.categories.find((c) => c.id === issued.category);
  const categoryStatus: VerifyResult['ran']['status'] = !category
    ? 'not_applicable'
    : category.skipped
      ? 'skipped'
      : category.note?.startsWith('This check crashed')
        ? 'crashed'
        : !category.applicable
          ? 'not_applicable'
          : 'ran';
  const answer = (status: VerifyStatus, extra: Partial<VerifyResult> = {}): VerifyResult => ({
    status,
    was: {
      rule: issued.rule,
      severity: issued.severity,
      title: issued.title,
      ...(issued.file ? { file: issued.file } : {}),
      ...(issued.line ? { line: issued.line } : {}),
    },
    newFindings: [],
    newFindingsOmitted: 0,
    otherNewFindings: 0,
    ran: { category: issued.category, status: categoryStatus },
    grade: { ...(base ? { before: base.grade } : {}), after: after.grade },
    ...extra,
  });

  // 1. Did the rule run at all?
  if (categoryStatus !== 'ran') {
    const name = category?.name ?? issued.category;
    const why =
      categoryStatus === 'skipped'
        ? `the ${name} check was left out of the scan`
        : categoryStatus === 'crashed'
          ? `the ${name} check failed (${category?.note ?? 'no message'})`
          : `the ${name} check no longer applies to this project (${category?.note ?? 'nothing to check'}), so its rule did not run`;
    return answer('could_not_check', { reason: `${why}. That is not proof that the finding is fixed.` });
  }

  const found = allFindings(after);
  const knownBefore = new Set(base ? allFindings(base).map((f) => f.ref) : []);

  // 2. The same finding is still in the scan: where it was, or on another line.
  const same = found.find((f) => f.ref === issued.ref);
  if (same) {
    const moved = issued.line !== undefined && same.location?.line !== undefined && same.location.line !== issued.line;
    return answer(moved ? 'moved' : 'still_present', {
      now: place(same),
      ...(moved ? { reason: `the same problem is now at line ${same.location?.line}; moving it does not fix it` } : {}),
    });
  }

  // 3. The same rule, on the same code or about the same thing, with an id the scan before did not have.
  const candidates = found.filter((f) => f.id === issued.rule && !knownBefore.has(f.ref));
  const bySubject = issued.subjects?.length
    ? candidates.find((f) => f.subjects?.some((s) => issued.subjects?.includes(s)))
    : undefined;
  const byCode = issued.code ? candidates.find((f) => codeOf(f.fingerprint) === issued.code) : undefined;
  const match = bySubject ?? byCode;
  if (match) {
    const left = (match.subjects ?? []).filter((s) => issued.subjects?.includes(s));
    if (bySubject && issued.subjects && left.length > 0 && left.length < issued.subjects.length) {
      return answer('still_present', {
        now: place(match),
        reason: `${issued.subjects.length - left.length} of its ${issued.subjects.length} places are fixed; still open: ${left.map(subjectName).join(', ')}`,
      });
    }
    const where = match.location?.file
      ? `${match.location.file}${match.location.line ? `:${match.location.line}` : ''}`
      : 'elsewhere';
    return answer('moved', {
      now: place(match),
      reason: `the same problem is now at ${where}; moving it does not fix it`,
    });
  }

  // 4. It is gone. Did the rule look? Never say "fixed" unless it did.
  const probe = issued.file ? after.probed?.find((p) => p.path === issued.file) : undefined;
  if (issued.file && !probe) {
    return answer('could_not_check', {
      reason: "the scan did not report whether it read the finding's file, so a missing finding is not proof of a fix",
    });
  }
  if (probe?.status === 'not-read') {
    return answer('could_not_check', {
      reason: `the file is still there but the scan did not read it (${probe.reason ?? 'not read'}), so the finding could not be found again`,
    });
  }
  if (!after.silenced) {
    return answer('could_not_check', {
      reason: 'the scan did not report which findings are silenced, so a missing finding is not proof of a fix',
    });
  }
  if (after.silenced.includes(issued.ref)) {
    return answer('could_not_check', {
      reason:
        'the finding is now silenced by .launchdoctorignore or a launch-doctor-ignore comment: it is hidden, not fixed',
    });
  }

  // 5. Gone, and the rule looked. Did the fix cause new findings in the same file or for the same rule?
  const fresh = base ? found.filter((f) => !knownBefore.has(f.ref)) : [];
  const related = fresh.filter(
    (f) =>
      (issued.file !== undefined && f.location?.file === issued.file) ||
      f.id === issued.rule ||
      f.subjects?.some((s) => issued.subjects?.includes(s)),
  );
  const note = probe?.status === 'missing' ? 'the file no longer exists' : undefined;
  const common = {
    otherNewFindings: fresh.length - related.length,
    ...(note ? { reason: note } : {}),
    ...(!base ? { reason: 'there was no earlier full scan, so new problems elsewhere were not looked for' } : {}),
  };
  if (related.length) {
    return answer('fixed_but_new_findings', {
      ...common,
      reason: `the finding is gone, but ${related.length === 1 ? 'a new finding' : `${related.length} new findings`} appeared in the same file or for the same rule`,
      newFindings: related.slice(0, MAX_NEW).map(listed),
      newFindingsOmitted: Math.max(0, related.length - MAX_NEW),
    });
  }
  return answer('fixed', common);
}
