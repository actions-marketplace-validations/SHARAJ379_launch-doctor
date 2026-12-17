import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { type KeyPattern, leakPlaybook, matchKeys, rotateHint, usageLink } from './checks/secrets.js';
import { git, gitArgs, SAFE_DIFF } from './git.js';
import { findProgram } from './programs.js';
import { isRealEnvPath, type ProjectContext } from './project.js';
import type { Finding } from './types.js';
import { mask } from './util.js';

export const DEFAULT_HISTORY_DEPTH = 500;
/** Stop reading git output after this many bytes, so huge repos don't take forever. */
export const HISTORY_BYTE_CAP = 64 * 1024 * 1024;
/** And after this long, whatever has been read by then. */
const HISTORY_TIMEOUT_MS = 120_000;

interface HistoryHit {
  pattern: KeyPattern;
  value: string;
  commit: string;
  path: string;
}

export interface HistoryResult {
  findings: Finding[];
  commitsScanned: number;
  truncated: boolean;
  /** The repository is a shallow clone, so older commits are not here to be searched. */
  shallow?: true;
  /** git could not be run safely in this repository, so no commit was read. */
  unread?: true;
  /** Removed keys beyond the ones listed. */
  more: number;
}

/**
 * Look for API keys that were added in past commits and are no longer in the code.
 * Only added lines ("+" in the diff) are checked. Keys that are still in the working tree are
 * left out, because the normal scan already reports them.
 */
export async function scanHistory(ctx: ProjectContext, depth = DEFAULT_HISTORY_DEPTH): Promise<HistoryResult> {
  if (!ctx.gitRoot) return { findings: [], commitsScanned: 0, truncated: false, more: 0 };

  // The path of each file is read from the "+++ b/<path>" line, so the prefixes are set here (diff.noprefix and
  // diff.mnemonicPrefix change them) and names outside ASCII are printed as they are (core.quotePath).
  const args = gitArgs(ctx.root, [
    '-c',
    'core.quotePath=false',
    'log',
    '-p',
    '--all',
    '--no-color',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    '-U0',
    `--max-count=${depth}`,
    '--pretty=format:commit %H',
    ...SAFE_DIFF,
  ]);
  // null: this repository's config can't be made safe to run git in (see src/git.ts).
  const program = findProgram('git', ctx.root);
  if (!args || !program) return { findings: [], commitsScanned: 0, truncated: false, unread: true, more: 0 };
  const child = spawn(program.file, args, {
    cwd: ctx.root,
    env: program.env,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, HISTORY_TIMEOUT_MS);

  const hits = new Map<string, HistoryHit>();
  let commit = '';
  let path = '';
  let commits = 0;
  let bytes = 0;
  let truncated = false;

  for await (const line of lines) {
    bytes += line.length + 1;
    if (bytes > HISTORY_BYTE_CAP) {
      truncated = true;
      child.kill();
      break;
    }
    if (line.startsWith('commit ')) {
      commit = line.slice(7, 47);
      commits++;
      continue;
    }
    if (line.startsWith('+++ ')) {
      path = line.startsWith('+++ b/') ? line.slice(6) : '';
      continue;
    }
    if (!line.startsWith('+') || !path) continue;
    for (const k of matchKeys(line.slice(1))) {
      // git log runs newest first, so overwriting keeps the commit that first added the key.
      hits.set(k.value, { pattern: k.pattern, value: k.value, commit, path });
    }
  }
  await new Promise((resolve) => (child.exitCode !== null ? resolve(null) : child.once('close', resolve)));
  clearTimeout(timer);
  if (timedOut) truncated = true;

  // What's in the code today is reported by the normal scan (real .env files are meant to hold keys).
  const current = ctx.files
    .filter((f) => !isRealEnvPath(f.path))
    .map((f) => f.content)
    .join('\n');
  const findings: Finding[] = [];
  let more = 0;
  for (const hit of hits.values()) {
    if (current.includes(hit.value)) continue;
    if (findings.length >= 10) more++;
    else findings.push(historyFinding(hit));
  }
  const last = findings[findings.length - 1];
  if (more && last) {
    last.title += ` (and ${more} more)`;
    last.fixPrompt += `\nThere are ${more} more removed keys in the history: run the scan again once these are rotated.`;
  }
  const shallow = git(ctx.root, ['rev-parse', '--is-shallow-repository'])?.trim() === 'true';
  return { findings, commitsScanned: commits, truncated, more, ...(shallow ? { shallow } : {}) };
}

function historyFinding(hit: HistoryHit): Finding {
  const short = hit.commit.slice(0, 7);
  const shown = hit.pattern.id === 'private-key' ? '-----BEGIN … PRIVATE KEY-----' : mask(hit.value);
  return {
    id: 'secret-in-history',
    severity: 'critical',
    title: `Secret still in git history: ${hit.pattern.name} (commit ${short}, ${hit.path})`,
    why: `This ${hit.pattern.name} (${shown}) was removed from your code, but it's still in commit ${short}. Anyone who can clone the repo can dig it out, so it has to be treated as leaked.`,
    location: { file: hit.path },
    display: {
      title: `Anyone who can clone the repo can use your ${hit.pattern.name}: it is still in git history`,
      reason: `added in commit ${short}`,
      rotate: rotateHint(hit.pattern),
      ...(usageLink(hit.pattern.id) ? { usage: usageLink(hit.pattern.id) } : {}),
    },
    fixPrompt:
      `Commit ${short} in my git history added a ${hit.pattern.name} (it starts with "${shown}") to ${hit.path}. The code no longer has it, but the history does. Please:\n` +
      `1. Walk me through revoking this key and creating a new one (${hit.pattern.rotate}), and make sure the new one lives only in an environment variable.\n` +
      `2. Optionally, explain how to remove it from the history with git filter-repo (for example "git filter-repo --replace-text replacements.txt"), what that means for everyone else who has a clone, and that I'll need to force-push.\n` +
      `Rotating the key matters most: rewriting history doesn't help if someone already copied it.` +
      leakPlaybook({ usage: usageLink(hit.pattern.id), from: 'history' }),
  };
}
