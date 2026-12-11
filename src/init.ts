import { join } from 'node:path';
import { CONFIG_FILE_MAX_BYTES } from './project.js';
import { git } from './git.js';
import { createRegularFile, entryKind, pathInside, readRegularFile, writeRegularFile } from './safe-fs.js';
import { version } from './version.js';

/** The same workflow as the example in docs/ci.md (test/cli.test.ts checks that they match). */
export const WORKFLOW_TEMPLATE = `name: Launch Doctor
on: [pull_request]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
      - run: npx --yes launch-doctor@${version()} --ci
`;

export const IGNORE_TEMPLATE = `# .launchdoctorignore: things Launch Doctor should leave alone.
# One entry per line. Lines starting with # are comments.

# Finding ids (each fix in LAUNCH_FIXES.md shows its id). For example:
# no-error-tracking
# no-account-deletion

# Folders or files to skip (anything with / * or . is a path):
# legacy/
# scripts/seed.ts
# **/*.fixture.ts

# To silence one finding in one place, add a comment on that line or the line above:
#   // launch-doctor-ignore stripe-test-key
`;

export const MONITOR_WORKFLOW = '.github/workflows/launch-doctor-monitor.yml';

/**
 * The package spec the monitor runs: this exact version, like the hooks, so a newly published release never runs in
 * the workflow until you change the version in it.
 */
export function monitorPackage(): string {
  return `launch-doctor@${version()}`;
}

/** The branch the monitor keeps the grade history and the badge on. */
export const GRADES_BRANCH = 'launch-doctor-grades';

/** Where the README badge points: the badge file on the grades branch. */
export function badgeUrl(repo = '<owner>/<repo>'): string {
  return `https://raw.githubusercontent.com/${repo}/${GRADES_BRANCH}/badge.svg`;
}

/** "owner/repo" when `origin` is a GitHub repository, otherwise null. */
export function githubRepo(remoteUrl: string | null): string | null {
  const m = /github\.com[:/]([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(remoteUrl?.trim() ?? '');
  return m ? `${m[1]}/${m[2]}` : null;
}

/**
 * `init --monitor`: re-check the project every week and keep the grade history and the badge up to date.
 *
 * - The history is read from the launch-doctor-grades branch first, so --record adds to it.
 * - The project scan runs with --record and --ci, so a new critical problem fails the run and GitHub emails you.
 * - With the repository variable LAUNCH_DOCTOR_URL set, the deployed site is checked too (the URL is passed through
 *   an environment variable, never pasted into the script).
 * - grades.json and badge.svg are committed to the launch-doctor-grades branch (an orphan branch with only those two
 *   files, created on the first run), even when a check failed, so the history shows the bad weeks as well. Nothing
 *   is ever committed to the default branch, so this works with a protected main and adds no commits to it. Pushes
 *   made with the workflow's token don't start other workflows.
 */
export function monitorTemplate(): string {
  const pkg = monitorPackage();
  return `name: Launch Doctor monitor

# Re-checks this project every Monday and keeps its grade history (grades.json) and README badge
# (badge.svg) on the ${GRADES_BRANCH} branch, which holds only those two files. Nothing is
# committed to your default branch. A critical problem fails the run, so GitHub emails you.
# To also check your deployed site, add a repository variable named LAUNCH_DOCTOR_URL
# (Settings > Secrets and variables > Actions > Variables).
on:
  schedule:
    - cron: '17 6 * * 1'
  workflow_dispatch:

permissions:
  contents: write # push the grade history and the badge to the ${GRADES_BRANCH} branch

concurrency:
  group: launch-doctor-monitor
  cancel-in-progress: false

jobs:
  monitor:
    runs-on: ubuntu-latest
    env:
      GRADES_BRANCH: ${GRADES_BRANCH}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
      - name: Load the grade history
        run: |
          if git ls-remote --exit-code --heads origin "$GRADES_BRANCH" > /dev/null; then
            git fetch --quiet --depth=1 origin "refs/heads/$GRADES_BRANCH"
            mkdir -p .launchdoctor
            git show FETCH_HEAD:grades.json > .launchdoctor/grades.json || rm -f .launchdoctor/grades.json
          else
            echo "There is no $GRADES_BRANCH branch yet, so this run starts the history."
          fi
      - name: Check the project
        run: npx --yes "${pkg}" --record --ci
      - name: Check the deployed site
        if: \${{ !cancelled() && vars.LAUNCH_DOCTOR_URL != '' }}
        env:
          LAUNCH_DOCTOR_URL: \${{ vars.LAUNCH_DOCTOR_URL }}
        run: npx --yes "${pkg}" scan "$LAUNCH_DOCTOR_URL" --ci --no-file
      - name: Save the grade history to its branch
        if: \${{ !cancelled() }}
        run: |
          if [ ! -f .launchdoctor/grades.json ] || [ ! -f .launchdoctor/badge.svg ]; then
            echo "No grade was recorded, so there is nothing to save."
            exit 0
          fi
          dir="$RUNNER_TEMP/launch-doctor-grades"
          if git ls-remote --exit-code --heads origin "$GRADES_BRANCH" > /dev/null; then
            git fetch --quiet --depth=1 origin "refs/heads/$GRADES_BRANCH"
            git worktree add --quiet --detach "$dir" FETCH_HEAD
          else
            # A new branch with no history and no files from the default branch.
            git worktree add --quiet --detach "$dir"
            git -C "$dir" checkout --quiet --orphan "$GRADES_BRANCH"
            git -C "$dir" rm -r --quiet --force --ignore-unmatch .
          fi
          cp .launchdoctor/grades.json .launchdoctor/badge.svg "$dir/"
          git -C "$dir" add -- grades.json badge.svg
          if git -C "$dir" diff --cached --quiet; then
            echo "The grade history is unchanged."
            exit 0
          fi
          git -C "$dir" -c user.name="github-actions[bot]" \\
            -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \\
            commit --quiet -m "Launch Doctor: record this week's grade"
          git -C "$dir" push --quiet origin "HEAD:refs/heads/$GRADES_BRANCH"
`;
}

export interface InitResult {
  created: string[];
  skipped: string[];
}

/**
 * Create the starter files in `root`, or with `monitor` only the weekly monitoring workflow. Existing files are
 * never overwritten.
 */
export function runInit(root: string, { monitor = false } = {}): InitResult {
  const files: [string, string][] = monitor
    ? [[MONITOR_WORKFLOW, monitorTemplate()]]
    : [
        ['.launchdoctorignore', IGNORE_TEMPLATE],
        ['.github/workflows/launch-doctor.yml', WORKFLOW_TEMPLATE],
      ];
  const result: InitResult = { created: [], skipped: [] };
  for (const [rel, content] of files) {
    // A link or a special file in the file's place counts as already there: it is never written through.
    if (entryKind(join(root, rel)) !== 'missing') {
      result.skipped.push(rel);
      continue;
    }
    // pathInside makes the folders, and refuses one that is a link (a .github pointing to another folder).
    createRegularFile(pathInside(root, rel), content);
    result.created.push(rel);
  }
  return result;
}

/** The line init adds to .gitignore, so .launchdoctor/ (grades, badge, report.md) is not committed by accident. */
export const GITIGNORE_LINE = '.launchdoctor/';

/** The fix-prompt files: each is a list of the app's weak spots, so it must not end up in a public repository. */
export const FIXES_FILE = 'LAUNCH_FIXES.md';
export const LIVE_FIXES_FILE = 'LAUNCH_FIXES_LIVE.md';

/** Everything "init" keeps out of git. */
export const INIT_IGNORES = [GITIGNORE_LINE, FIXES_FILE, LIVE_FIXES_FILE];

/**
 * Add `line` to the project's .gitignore (creating the file if there is none). Only ever appends. Returns what
 * happened. A "!" line for the same name is the user's choice to commit it, so it counts as present. A .gitignore that
 * is a link, a special file or not UTF-8 is left alone, like every file Launch Doctor writes.
 */
export function ensureGitignore(root: string, line = GITIGNORE_LINE): 'created' | 'updated' | 'present' | 'skipped' {
  const path = join(root, '.gitignore');
  const kind = entryKind(path);
  if (kind === 'missing') {
    writeRegularFile(path, `${line}\n`);
    return 'created';
  }
  const text = kind === 'file' ? readRegularFile(path, CONFIG_FILE_MAX_BYTES) : null;
  // U+FFFD: the bytes were not UTF-8, and writing the text back would change the user's lines.
  if (text === null || text.includes('\uFFFD')) return 'skipped';
  const name = line.replace(/\/$/, '').replace(/\./g, '\\.');
  if (new RegExp(`^\uFEFF?!?/?${name}${line.endsWith('/') ? '/?' : ''}[ \\t\\r]*$`, 'm').test(text)) return 'present';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  writeRegularFile(path, `${text}${text === '' || text.endsWith('\n') ? '' : eol}${line}${eol}`);
  return 'updated';
}

/**
 * Keep a fix-prompt file that was just written in `dir` out of git. Returns the lines to tell the user: that
 * .gitignore changed or could not be, and, when git already tracks the file, how to stop tracking it. Never throws:
 * the scan and its report matter more.
 */
export function keepOutOfGit(dir: string, file: string): string[] {
  const notes: string[] = [];
  try {
    const result = ensureGitignore(dir, file);
    if (result === 'created' || result === 'updated') {
      notes.push(`Added ${file} to .gitignore: it lists your app's weak spots, so don't commit it.`);
    } else if (result === 'skipped') {
      notes.push(`Left .gitignore alone (a link, a special file or not UTF-8): add ${file} to it yourself.`);
    }
  } catch (err) {
    notes.push(`Couldn't add ${file} to .gitignore (${(err as Error).message}): add it yourself.`);
  }
  // Exit code 0 only when the file is in the index. Outside a git repository, git fails.
  if (git(dir, ['ls-files', '--error-unmatch', '--', file]) !== null) {
    notes.push(
      `WARNING: ${file} is already tracked by git, so .gitignore does not hide it. In ${dir}, run:`,
      `  git rm --cached ${file}`,
      'Then commit. Copies in earlier commits stay in the history.',
    );
  }
  return notes;
}

/**
 * The package spec for a command that cmd.exe will read. An exact version ("launch-doctor@0.4.7") comes back as it
 * is. A range written by older releases, "launch-doctor@^0.4.0", becomes "launch-doctor@0.4", the same range (0.4.x)
 * without the "^", which cmd.exe treats as an escape character and silently drops when it isn't quoted.
 */
export function windowsPackage(pkg: string): string {
  return pkg.replace(/@\^(\d+)\.(\d+)\.0$/, (_, major, minor) => (major === '0' ? `@0.${minor}` : `@${major}`));
}

/**
 * `init --mcp`: the exact commands and snippets to connect Launch Doctor to Claude Code, Cursor and Claude Desktop.
 * Nothing is written: the user pastes them where they want. On Windows, Claude Code needs `cmd /c` to start npx.
 */
export function mcpSetupText(root: string, pkg: string, platform: NodeJS.Platform = process.platform): string {
  const desktopArgs = ['-y', pkg, 'mcp', root];
  const projectArgs = ['-y', pkg, 'mcp'];
  const json = (args: string[]) =>
    JSON.stringify({ mcpServers: { 'launch-doctor': { command: 'npx', args } } }, null, 2)
      .split('\n')
      .map((l) => `    ${l}`)
      .join('\n');
  return [
    '',
    '  Claude Code (run in this project folder):',
    '',
    platform === 'win32'
      ? `    claude mcp add launch-doctor -- cmd /c npx -y ${windowsPackage(pkg)} mcp`
      : `    claude mcp add launch-doctor -- npx -y "${pkg}" mcp`,
    ...(platform === 'win32'
      ? ['', '  (On Windows, Claude Code starts npx through cmd /c. The exact version needs no quotes there.)']
      : []),
    '',
    '  Cursor: add this to .cursor/mcp.json in this project:',
    '',
    json(projectArgs),
    '',
    '  Claude Desktop: add this to claude_desktop_config.json',
    '  (macOS: ~/Library/Application Support/Claude/, Windows: %APPDATA%\\Claude\\).',
    '  Claude Desktop does not start servers in your project, so the folder is given:',
    '',
    json(desktopArgs),
    '',
    '  Then ask: "Scan this app with Launch Doctor", "Explain finding 2", or "Fix the top issue, then rescan".',
    '  The server only reads this folder and uses the network only for scan_url. Nothing was written.',
    '',
  ].join('\n');
}
