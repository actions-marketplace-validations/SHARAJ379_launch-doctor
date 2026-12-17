import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASELINE_FILE, readBaseline } from './baseline.js';
import { git } from './git.js';
import { gitMissingReason } from './programs.js';
import { gradesFileDamaged } from './grades.js';
import { FIXES_FILE } from './init.js';
import { notReadLines } from './not-read.js';
import { findGitRoot } from './project.js';
import type { Report } from './types.js';
import { version } from './version.js';

/**
 * `launch-doctor doctor`: is Launch Doctor set up and working in this folder? It only reads. Nothing is written,
 * no network is used and no git command that changes anything is run. Each line is "ok", "note" (worth knowing) or
 * "problem" (something to fix).
 */

export interface DoctorLine {
  level: 'ok' | 'note' | 'problem';
  text: string;
}

const has = (path: string, needle: string): boolean => {
  try {
    return readFileSync(path, 'utf8').includes(needle);
  } catch {
    return false;
  }
};

export function doctorLines(
  root: string,
  report: Report,
  nodeMajor = Number(process.versions.node.split('.')[0]),
): DoctorLine[] {
  const out: DoctorLine[] = [];
  const add = (level: DoctorLine['level'], text: string) => out.push({ level, text });

  if (nodeMajor >= 22) add('ok', `Node.js ${process.versions.node} (Launch Doctor ${version()} needs 22 or newer)`);
  else add('problem', `Node.js ${process.versions.node} is too old. Launch Doctor needs 22 or newer.`);

  // What a scan can read here.
  if (report.filesScanned === 0) add('problem', 'No project files were read in this folder. Is it the right folder?');
  else add('ok', `${report.filesScanned} files read`);
  for (const line of notReadLines(report)) add('note', line);
  if (report.ungraded) add('note', 'This project cannot be graded (not enough code that Launch Doctor reads).');

  // git, and whether the fix file could end up committed.
  const gitRoot = findGitRoot(root);
  if (!gitRoot) {
    add(
      'note',
      gitMissingReason(root)
        ? `${gitMissingReason(root)}, so --changed, --staged, --history and the commit hook are skipped.`
        : 'This folder is not in a git repository, so --changed, --staged, --history and the commit hook do not apply.',
    );
  } else {
    add('ok', 'Inside a git repository');
    if (existsSync(join(root, FIXES_FILE))) {
      const tracked = git(root, ['ls-files', '--error-unmatch', '--', FIXES_FILE]) !== null;
      const ignored = git(root, ['check-ignore', '-q', '--', FIXES_FILE]) !== null;
      if (tracked)
        add(
          'problem',
          `${FIXES_FILE} is committed. It lists your app's weak spots. Run: git rm --cached ${FIXES_FILE}`,
        );
      else if (!ignored) add('note', `${FIXES_FILE} is not in .gitignore. The next scan that writes it adds it.`);
      else add('ok', `${FIXES_FILE} is kept out of git`);
    }
    const hook = join(gitRoot, '.git', 'hooks', 'pre-commit');
    if (has(hook, 'launch-doctor')) add('ok', 'Commit hook installed');
    else add('note', 'No commit hook. Set one up with: npx launch-doctor init --hooks');
  }

  // Files Launch Doctor keeps in the project.
  if (existsSync(join(root, '.launchdoctorignore'))) add('ok', '.launchdoctorignore found');
  if (existsSync(join(root, BASELINE_FILE))) {
    if (readBaseline(root).damaged)
      add('problem', `${BASELINE_FILE} is damaged and ignored. Run --update-baseline to recreate it.`);
    else add('ok', `${BASELINE_FILE} is readable`);
  }
  if (gradesFileDamaged(root))
    add('problem', '.launchdoctor/grades.json is damaged. The next --record keeps a copy and starts again.');
  if (has(join(root, '.claude', 'settings.json'), 'launch-doctor')) add('ok', 'Claude Code hook installed');
  if (has(join(root, '.cursor', 'hooks.json'), 'launch-doctor')) add('ok', 'Cursor hook installed');
  return out;
}

export function renderDoctor(lines: readonly DoctorLine[]): string {
  const mark = { ok: 'ok     ', note: 'note   ', problem: 'PROBLEM' } as const;
  const problems = lines.filter((l) => l.level === 'problem').length;
  return [
    '',
    ...lines.map((l) => `  ${mark[l.level]}  ${l.text}`),
    '',
    problems
      ? `  ${problems} ${problems === 1 ? 'problem' : 'problems'} to fix. Nothing was changed.`
      : '  Nothing to fix. Nothing was changed.',
    '',
  ].join('\n');
}
