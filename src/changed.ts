import { git, SAFE_DIFF } from './git.js';
import { findGitRoot } from './project.js';

export type ChangeMode = 'changed' | 'staged';

/** git prints NUL-separated paths with -z, so names with spaces or odd characters stay intact. */
const split = (out: string | null): string[] => (out ?? '').split('\0').filter(Boolean);

/**
 * Files in `root` that changed, as paths relative to `root` written with "/", or null when `root`
 * is not inside a git repository.
 *
 * - changed: edited or added since the last commit (staged or not), plus new files git doesn't ignore.
 * - staged: what is in the index, i.e. what the next commit will contain.
 *
 * Deleted files are left out, since there is nothing left to check. Content is read from the working
 * copy, so a file that is only partly staged is checked as it is on disk.
 */
export function changedFiles(root: string, mode: ChangeMode): string[] | null {
  if (!findGitRoot(root)) return null;
  const diff = ['diff', ...SAFE_DIFF, '-z', '--name-only', '--relative', '--diff-filter=ACMR', '--no-renames'];
  const out = new Set<string>();
  if (mode === 'staged') {
    for (const f of split(git(root, [...diff, '--cached']))) out.add(f);
  } else {
    const hasHead = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']) !== null;
    // A repository with no commits yet has no HEAD: everything git knows about is new.
    const tracked = hasHead ? split(git(root, [...diff, 'HEAD'])) : split(git(root, ['ls-files', '-z', '--cached']));
    for (const f of tracked) out.add(f);
    for (const f of split(git(root, ['ls-files', '-z', '--others', '--exclude-standard']))) out.add(f);
  }
  return [...out].map((f) => f.replace(/\\/g, '/')).sort();
}
