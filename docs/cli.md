# CLI reference

Part of the [Launch Doctor](../README.md) documentation.

## Commands at a glance

| Command | What it does |
|---|---|
| `npx launch-doctor [folder]` | Check a project: the short report, and `LAUNCH_FIXES.md` with a fix prompt for every problem |
| `npx launch-doctor --verbose` | The full report: every category and every finding |
| `npx launch-doctor --report` | Write `.launchdoctor/report.md`: every finding explained, with its fix prompt number |
| `npx launch-doctor explain <n>` | What finding n means, how to confirm it and how to fix it |
| `npx launch-doctor --demo` | Check a built-in sample app full of mistakes |
| `npx launch-doctor prompt <n> --copy` | Copy fix prompt n to the clipboard |
| `npx launch-doctor report-false-alarm [finding id]` | Print a link to a prefilled GitHub issue about a wrong finding. Nothing is sent |
| `npx launch-doctor --ci` | Exit with code 1 on critical problems, for CI |
| `npx launch-doctor scan <url>` | Check your deployed site from the outside |
| `npx launch-doctor init` | Create `.launchdoctorignore` and a GitHub Actions workflow |
| `npx launch-doctor doctor` | Check that Launch Doctor works in this folder: Node version, files read, damaged files, hooks, whether `LAUNCH_FIXES.md` could be committed. It only reads and writes nothing. Exit code `1` when it finds a problem |
| `npx launch-doctor init --mcp` | Print the setup for Claude Code, Cursor and Claude Desktop |
| `npx launch-doctor init --hooks` | Add checks for Claude Code edits, finished Cursor runs and commits (`--upgrade` moves them to a new version) |

## Full reference

```
npx launch-doctor [folder] [options]
npx launch-doctor init [folder] [--hooks [--upgrade] | --monitor | --mcp]
npx launch-doctor explain <n> [folder] [--demo] [--offline] [--domain <domain>]
npx launch-doctor prompt <n> [folder] [--copy] [--demo]
npx launch-doctor report-false-alarm [finding id] [folder]
npx launch-doctor grades [folder] [--json]
npx launch-doctor scan <url> [options]
npx launch-doctor mcp [folder]
npx launch-doctor hook <claude|cursor>
```

| Flag | Default | Description |
|---|---|---|
| `[folder]` | `.` | Project folder to check |
| `--domain <domain>` | auto-detected | Domain you send email from; checks SPF, DKIM and DMARC |
| `--out <file>` | `LAUNCH_FIXES.md` in the project | Where to save the fix prompts |
| `--no-file` | off | Don't write the fix prompts file |
| `--pre-commit` | off | With `--ci`, exit 42 instead of 1 for problems, so the git hook can tell them from a failure to run |
| `--json` | off | Print the full report as JSON (no fix file unless `--out` is given). `notRead` lists what was not checked and why (`language`, `partly-read`, `keys-only`, `too-large`, `unreadable`, `vanished`, `undecodable`, `damaged`, `ignored`); it is absent when everything was read. `grade` and `score` are `null` when the project is not graded (`ungraded`) |
| `--sarif <file>` | off | Also write a SARIF 2.1.0 file for GitHub code scanning |
| `--pr-comment` | off | On a GitHub pull request, post a summary comment and inline fix prompts (see [Pull request comments](ci.md#pull-request-comments)) |
| `--offline` | off | Skip network checks (email DNS) |
| `--online` | off | Also check the npm packages your code imports against OSV.dev for known vulnerabilities, and flag dependencies that do not exist on npm. Sends package names and versions, nothing else. Not with `--offline`, `--only`, `--skip`, `--demo`, `--changed` or `--staged`. If the network fails, the report says the check was not done |
| `--ci` | off | Exit with code 1 on findings at or above `--fail-on` (no fix file unless `--out`) |
| `--fail-on <level>` | `critical` | With `--ci`, the lowest severity that fails: `critical` or `warning` |
| `--only <ids>` | all | Run only these categories (comma-separated) |
| `--skip <ids>` | none | Skip these categories (comma-separated) |
| `--history` | off | Also look for keys still in git history |
| `--history-depth <n>` | `500` | How many commits `--history` reads |
| `--update-baseline` | off | Save today's findings to `.launchdoctor-baseline.json` as accepted |
| `--no-baseline` | off | Ignore `.launchdoctor-baseline.json` and show every finding |
| `--record` | off | Save the grade to `.launchdoctor/grades.json` and redraw `.launchdoctor/badge.svg` (see [Grade history and badge](configuration.md#grade-history-and-badge)). Not with `--changed`, `--staged`, `--only`, `--skip` or `--demo` |
| `--config-from <ref>` | off | Read `.launchdoctorignore` and `.launchdoctor-baseline.json` from this git ref (branch, tag or commit) instead of the folder, and ignore inline `launch-doctor-ignore` comments on lines changed since that ref. The GitHub Action passes the pull request's base commit |
| `--changed` | off | Only report on files changed since the last commit (edited, staged or new). Fast, for hooks. See [Hooks and fast mode](ai-tools.md#hooks-and-fast-mode) |
| `--staged` | off | Only report on files staged for the next commit. For a pre-commit hook |
| `--demo` | off | Scan a built-in sample app full of mistakes |
| `--verbose` | off | Show the full report: every category and every finding (the default is a short summary with the three things to fix first) |
| `--report` | off | Also write `.launchdoctor/report.md`: every finding explained (why it matters, how to confirm, how to fix, when it is a false alarm), each pointing to its fix prompt (`launch-doctor prompt N`) instead of copying it. No secret values are written. Not with `--demo`, `--changed` or `--staged` |
| `--copy` | off | With `prompt <n>`, copy the fix prompt to the clipboard (with clip, pbcopy, wl-copy or xclip; without one, it prints the prompt and says so) |
| `--no-banner` | off | Don't print the ASCII banner. It only shows on a full scan (a folder, `--demo` or `scan <url>`) in an interactive terminal at least 53 columns wide, and never with `--json`, `--ci`, `--sarif`, `--out`, `--changed`, `--staged` or `--pr-comment`, or when `CI` or `GITHUB_ACTIONS` is set |
| `--` | | End of the options: what follows is the folder, even if its name starts with `-` |
| `-h`, `--help` | | Show help |
| `-v`, `--version` | | Show the version |
| `init [folder]` | `.` | Create `.launchdoctorignore` and `.github/workflows/launch-doctor.yml` (never overwrites) |
| `init --hooks` | `.` | Set up the Claude Code, Cursor and git pre-commit hooks (merges into existing files, never overwrites) |
| `init --hooks --upgrade` | `.` | Move the hooks `init --hooks` installed onto this version. Only the launch-doctor command changes; the lines are shown before they are written. Hooks installed without a version, and other hooks, are left alone |
| `init --mcp` | `.` | Print the `claude mcp add` command and ready JSON for Cursor and Claude Desktop. Changes nothing |
| `init --monitor` | `.` | Create `.github/workflows/launch-doctor-monitor.yml`, which re-checks the project every week (see [Scheduled monitoring](ci.md#scheduled-monitoring)). Never overwrites |
| `explain <n> [folder]` | `.` | What finding n (a number from the report, or its id) means: why it matters, how to confirm it, how to fix it and when it is a false alarm. It scans exactly like the report and `prompt` do (so n is the same finding there; `--offline` and `--domain` work as for a scan). `--demo` for the sample app |
| `prompt <n> [folder]` | `.` | Print fix prompt n: the numbers in the report and in `LAUNCH_FIXES.md`. Add `--copy` to put it on the clipboard, `--demo` for the sample app |
| `report-false-alarm [finding id] [folder]` | `.` | Print a link to a prefilled GitHub issue for a wrong finding. It opens no browser and makes no network request. The text holds only the version, check id and title, severity and the flagged file's extension. The id is the one `explain <n>` shows; without an id the form is blank. It scans offline, without `--history` or `--online`, so use the blank form for findings from those |
| `doctor [folder]` | `.` | Read-only setup check (see above) |
| `grades [folder]` | `.` | Show the grades saved with `--record`, newest first (`--json` for the raw list) |
| `hook <claude|cursor>` | | What the Claude Code and Cursor hooks run. Reads the tool's JSON from stdin; you don't run it yourself |
| `scan <url>` | | Check your deployed site from the outside (see [Live site scan](live-scan.md)) |
| `mcp [folder]` | `.` | Start an MCP server so AI coding tools can run checks themselves (see [MCP server](ai-tools.md#mcp-server)) |
| `--no-db` | off | With `scan`, don't test Supabase tables with the public key found in the page |

`--` ends the options, so a folder whose name starts with `-` can be given as `npx launch-doctor -- -my-app`. `--fail-on` only changes the exit code together with `--ci`; without it, a note on stderr says it was ignored. When the folder has no `package.json` (or similar) of its own but holds several projects, as a home folder or the Desktop does, the short report ends with a note naming them, because the grade mixes them. It is not shown for a workspace root (`pnpm-workspace.yaml`, `workspaces` in `package.json`, `turbo.json`, `nx.json` or `lerna.json`). `--json` is unchanged.

Category ids for `--only` and `--skip`: `secrets`, `database`, `access`, `payments`, `costs`, `email`, `monitoring`, `legal`, `first-impressions`. Skipped categories show as "skipped" and don't count toward the grade.

**Exit codes**

| Code | Meaning |
|---|---|
| `0` | The scan finished (and with `--ci`, no findings at or above `--fail-on`) |
| `1` | `--ci` was given and there are findings at or above `--fail-on` (baseline findings excluded); also when Node.js is older than 22, and when `doctor` finds a problem |
| `42` | The same, with `--pre-commit` added (the git hook uses this) |
| `2` | Usage error (unknown flag, invalid argument, folder not found, no project files in the folder), a file you asked for with `--out` or `--sarif` that could not be written, or a crash. The default `LAUNCH_FIXES.md` and `--report` failing to save only print a note and keeps the code at `0` |

## Example output

This is the short report `npx launch-doctor --demo` prints in an 80-column terminal. It shows the verdict, a Security basics grade and a Launch readiness grade, the three things to fix first, a one-line count of everything else, and what to do next. `--verbose` prints the full report with every category and every finding (`--ci`, `--changed`, `--staged`, `--pr-comment` and `scan <url>` always print the full report). On a real project, the Next lines also point to `LAUNCH_FIXES.md`, which starts with one prompt for all the critical problems, and to `--report`, which writes every finding explained to `.launchdoctor/report.md`. The banner only appears in an interactive terminal; in a pipe, in CI or with `--no-banner` the report starts at the "Launch Doctor" line (with `--demo`, after the "Demo:" line). In a wider terminal the header lists the whole stack instead of "+2".

```

  Demo: scanning a sample app with the usual weekend-project mistakes…

  ██╗      █████╗ ██╗   ██╗███╗   ██╗ ██████╗██╗  ██╗
  ██║     ██╔══██╗██║   ██║████╗  ██║██╔════╝██║  ██║
  ██║     ███████║██║   ██║██╔██╗ ██║██║     ███████║
  ██║     ██╔══██║██║   ██║██║╚██╗██║██║     ██╔══██║
  ███████╗██║  ██║╚██████╔╝██║ ╚████║╚██████╗██║  ██║
  ╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═══╝ ╚═════╝╚═╝  ╚═╝

  ██████╗  ██████╗  ██████╗████████╗ ██████╗ ██████╗
  ██╔══██╗██╔═══██╗██╔════╝╚══██╔══╝██╔═══██╗██╔══██╗
  ██║  ██║██║   ██║██║        ██║   ██║   ██║██████╔╝
  ██║  ██║██║   ██║██║        ██║   ██║   ██║██╔══██╗
  ██████╔╝╚██████╔╝╚██████╗   ██║   ╚██████╔╝██║  ██║
  ╚═════╝  ╚═════╝  ╚═════╝   ╚═╝    ╚═════╝ ╚═╝  ╚═╝
  Launch Doctor v0.4.17 · my-weekend-saas · 12 files · Vite, React, Supabase +2

  NOT READY TO LAUNCH: 6 critical problems

  Security basics   F   6 critical · 3 warnings
  Launch readiness  D   13 warnings

  FIX THESE FIRST

  1. Anyone can use your Stripe account: the live secret key is in your code
     .cursor/mcp.json:6  visible to anyone who can see your code
     Rotate the key first: https://dashboard.stripe.com/apikeys

  2. Anyone can run up your OpenAI bill: the key is public in your website
     .env:3  VITE_OPENAI_API_KEY is copied into your site's JavaScript
     Rotate the key first: https://platform.openai.com/api-keys

  3. Anyone can read, change or delete every row in the profiles table
     supabase/migrations/20260101000000_init.sql:1  Row Level Security is off

  Also: 3 more critical · 3 warnings · 13 warnings · 14 to check yourself

  Next
    npx launch-doctor prompt 1 --demo --copy   copy the fix prompt for 1
    npx launch-doctor --demo --verbose         the full report
    On your own project, every fix prompt is saved to LAUNCH_FIXES.md.

  Wrong finding? https://github.com/SHARAJ379/Launch-Doctor/issues
```

`npx launch-doctor prompt 1 --copy` puts fix prompt 1 on the clipboard and tells you which finding it is for. In an empty folder, or in a project in a language the checks don't read (Rust, Java, .NET and so on), Launch Doctor explains that instead of showing a grade.
