# Using Launch Doctor with AI coding tools

Part of the [Launch Doctor](../README.md) documentation.


Launch Doctor outputs `LAUNCH_FIXES.md` directly into your project root. Each entry includes the exact file and line number, an explanation of the risk, and a tailored prompt ready to paste into your AI assistant. It starts with one prompt for all the critical problems, and has a prompt for fixing everything in one go. `npx launch-doctor prompt <n> --copy` copies prompt n (the numbers in the report and in the file) to your clipboard.

## With Claude Code

```bash
! npx launch-doctor
Fix the issues in LAUNCH_FIXES.md one at a time, starting with the critical ones. Explain each change before making it.
```

## With Cursor, Windsurf, Lovable, or Bolt

1. Run `npx launch-doctor` in your integrated terminal.
2. Open `LAUNCH_FIXES.md`.
3. Copy one fix prompt into the chat window.
4. Review and accept the code edit.
5. Re-run `npx launch-doctor` to observe your score improve.

## Hooks and fast mode

An MCP tool only runs when the AI decides to call it. Hooks don't depend on the AI deciding to check. Each tool runs them at a different moment, listed below:

```bash
npx launch-doctor init --hooks
```

This sets up three things, merging into files you already have (it never replaces them, and a settings file that isn't valid JSON is left alone):

| Where | What it does |
|---|---|
| `.claude/settings.json` | A Claude Code `PostToolUse` hook. After Claude's `Write`, `Edit` or `MultiEdit` tool, Launch Doctor checks that one file. Files that Claude changes with shell commands, and notebook edits, are not checked. If it finds a problem, Claude gets the problem and the fix prompt straight away (exit code 2), so it can fix it in the same turn. |
| `.cursor/hooks.json` | A Cursor `stop` hook. Only when the agent finishes successfully (not after each edit, and not when you stop it), Launch Doctor checks every file changed since the last commit, which needs a git repository, and, if it finds problems, sends them back to the agent as a follow-up message. (Cursor's `afterFileEdit` hook is not used: its documentation doesn't say that its output reaches the agent.) |
| `.git/hooks/pre-commit` (or wherever `core.hooksPath` points) | Checks the staged files before each commit. Only critical problems stop the commit; it prints nothing when all is well. Skip it once with `git commit --no-verify`. If Launch Doctor can't run (npx can't reach npm and has no cached copy, npx is not on the PATH, Node.js is older than 22, or it crashes), the commit goes ahead **unchecked**, and the hook prints `Launch Doctor check skipped: could not run` with the reason. An existing shell hook keeps its content and the check is added at the top; a hook written in another language is left alone. |

The hooks run `npx --yes "launch-doctor@X.Y.Z"`, pinned to the exact version that wrote them (for example `launch-doctor@0.4.13`), so a hook never runs a release that was published after you set it up. Older releases wrote a minor range (`launch-doctor@^0.4.0`); those hooks still work and are recognised. npx uses your installed copy if it matches, and otherwise downloads that version from npm the first time. To move them to a newer version, run `npx launch-doctor@<version> init --hooks --upgrade`: in the Claude Code and Cursor settings it changes only the launch-doctor command, and in the pre-commit hook it rewrites the block between Launch Doctor's markers. It prints the lines before and after, and leaves your other hooks and lines alone. Hooks installed without a version are reported, not rewritten. Everything else stays local.

**`--changed` and `--staged`** are the fast mode the hooks use. You can run them yourself too:

```bash
npx launch-doctor --changed       # edited, staged and new files since the last commit
npx launch-doctor --staged --ci   # what the next commit will contain; exit code 1 on critical problems
```

The whole project is still read, so checks that look across files (is there a middleware, does this route check who is calling) keep working. Then only findings *in the changed files* are reported. The email DNS lookups are skipped, `LAUNCH_FIXES.md` is not written (unless you pass `--out`), and the report says that it covers only some files. The grade is for those files, not for the project. `--changed` and `--staged` can't be combined with `--update-baseline`, `--pr-comment` or `--history`.

**What fast mode can miss compared with a full scan:**
- Problems with no single file: no error tracking, no privacy policy, no rate limiting, a missing `.env` entry in `.gitignore`, and the "check yourself" list.
- Problems that appear in a file you didn't touch because of a change elsewhere. If you delete the middleware that protected your API routes, the routes are reported as unprotected only when they are in the changed set.
- The Claude Code hook checks one file at a time, so it won't mention an older problem in another file.
- `--staged` reads the files as they are on disk. If you staged only part of a file (`git add -p`), the unstaged part is checked too.
- Deleted files are not checked, and files git ignores are not reported.

Run a full `npx launch-doctor` before you launch, and keep `--ci` on pull requests (see [CI integration](ci.md)).

## MCP server

`launch-doctor mcp` starts a [Model Context Protocol](https://modelcontextprotocol.io) server, so your AI assistant can run the checkup itself, read the findings and fix them without you copying anything.

**Claude Code:**

```bash
claude mcp add launch-doctor -- npx -y "launch-doctor@0.4.13" mcp
```

On native Windows (PowerShell or cmd, not WSL), Claude Code needs `cmd /c` to start `npx`, and the version is written without the `^`, which cmd drops:

```powershell
claude mcp add launch-doctor -- cmd /c npx -y launch-doctor@0.4.13 mcp
```

**Cursor** (`.cursor/mcp.json`) and other tools that use the same format:

```json
{
  "mcpServers": {
    "launch-doctor": { "command": "npx", "args": ["-y", "launch-doctor@0.4.13", "mcp"] }
  }
}
```

`npx launch-doctor init --mcp` prints these for your folder and system.

Then ask: *"Run Launch Doctor on this project and fix what you can, one task at a time."* (the design of the tools below is in [mcp-tools.md](mcp-tools.md))

| Tool | What it does |
|---|---|
| `scan_project` | Checks a folder (default: the one the server started in). Returns the Security basics and Launch readiness grades, the counts, a short list of findings (at most 25, critical first, each with an id, rule, file and line), coverage notes and the checklist titles. No fix prompts here: ask for them one at a time. Options: `path`, `only`, `skip`, `history`, `includeBaseline` (`offline` is accepted and ignored). |
| `list_findings` | Every finding, a page at a time: ids, titles, file and line, and severity only, critical first (the order of the fix prompts). Options: `severity`, `category`, `pathPrefix` (a file or a folder, whole path segments), `limit` (default 10, at most 50), `cursor` (the `nextCursor` of the previous page; it stops working after a new scan), `includeBaseline`, `refresh`, `path`. Reads the last scan of the folder and says which scan. |
| `fix_plan` | What to fix first. Groups the findings by root cause into tasks (the same key in several files is one task; Row Level Security off plus a policy on the same table is one task), puts them in the order they must be done (a leaked key is rotated before it is removed from the code; server-side checks come before a browser-only check is relaxed), and marks each task `code change` (an AI coding tool can do it) or `needs a human` (a dashboard setting, a key rotation, legal text), with an effort band (`about 5 min`, `about 30 min`, `needs a decision`, never minutes), the finding ids, files and steps. Within a severity, work for an AI tool comes before a step for a person. Options: `limit` (default 10, at most 30), `offset`, `includeBaseline`, `path`. Scans again on every call. |
| `explain_finding` | One finding by id (or number): why it matters, how to confirm it by hand, how to fix it, when it is a false alarm, and for a leaked key where to rotate it. Options: `id`, `path`. |
| `fix_prompt` | The fix prompt for one finding. Options: `id`, `path`. |
| `verify_fix` | Checks one fix against the whole project: `fixed`, `still_present`, `moved` (the same problem at another line or in another file), `fixed_but_new_findings` (lists them) or `could_not_check`. It only says `fixed` when the rule looked: its category ran, the finding's file was read and the finding is not silenced; otherwise it says `could_not_check` with the reason, which is not proof of a fix. Takes the finding id (not its number) of a scan this server made. Options: `ref`, `path`. |
| `rescan` | Checks again after a fix: the files of the given finding ids, the given paths, or the files changed since the last commit, and says which ids are fixed. It reports only on those files, so it can miss a problem that moved elsewhere; use `verify_fix` to confirm one finding. Options: `ids`, `paths`, `path`. |
| `grade_path` | What holds the grade down (any critical finding keeps it at F, any warning keeps it from A) and the fewest findings to fix to reach each better grade, with the finding ids and the score you would get. The grade comes from the same code that grades the scan, and each answer is checked against it. Findings accepted in the baseline count toward the grade and are included. Options: `scope` (`overall`, `security` or `launch`), `path`. Scans again on every call. |
| `compare` | What is new, fixed and unchanged. `since: "session"`: against the first scan this server made for the folder (kept in memory only). `since: "recorded"`: the change in grade and counts since the newest entry of `.launchdoctor/grades.json`, and the findings against `.launchdoctor-baseline.json`; it says plainly when nothing is recorded. A finding that is gone because its check did not run is not counted as fixed. Options: `since`, `limit` (at most 50), `path`. Scans again on every call. |
| `coverage` | What the last scan checked and could not see: which categories ran, were skipped or could not run (with the reason), the stack, files read and left out (and why), the limits that were hit, the network checks that were not made, the blind spots of [What it cannot do](limits.md#what-it-cannot-do) that apply to this project, and the checklist of what to verify by hand. Options: `refresh`, `path`. |
| `grade_history` | The grades saved with `--record`, newest first. Options: `path`. |
| `scan_url` | Checks a deployed site from the outside, like `launch-doctor scan <url>`. The only tool that uses the network. Options: `url`, `skipDatabase`. |
| `list_checks` | Lists the categories and every finding id, for `only`, `skip` and `.launchdoctorignore`. |

**Prompts.** The server also offers two prompts, for clients that support them: `fix-my-app` (scan, `fix_plan` once, then do what the `next` step of each result says: fix the first task with the client's own tools, `verify_fix` for every id of it, and go on with the task the step names; when the step is `grade_path` (no code change is left, or the next task needs a person), call it, stop, and say the grade and what the person has to do; it never edits `.launchdoctorignore` or the baseline to hide a finding) and `launch-check` (scan, `coverage`, the checklist and the blind spots that apply; it changes nothing). Both take an optional `path`. A prompt is only text and calls no tool, and the server's `instructions` (sent to every client) describe the same loop, so a client without prompt support loses only the shortcut.

**Example requests.** Once the server is set up, ask, for example:

- *"Run Launch Doctor on this project and fix what you can, one task at a time."* It scans, then `fix_plan` groups the findings by root cause and puts the tasks in order (a leaked key is rotated before it is removed from the code). The AI tool does each `code change` task with `fix_prompt` and its own editing tools, checks it with `verify_fix`, and stops at a `needs a human` task (a dashboard setting, a key rotation, legal text) to tell you what to do.
- *"What is the quickest way to get this from an F to a B?"* `grade_path` names what holds the grade down and the fewest findings to fix for each better grade.
- *"Is this ready to launch? What could Launch Doctor not check?"* `scan_project`, then `coverage`: which checks ran, which files were left out, what it cannot see in this stack, and the checklist to do by hand.
- *"I fixed the Stripe key. Did it work?"* `verify_fix` scans the whole project again and answers `fixed`, `still_present`, `moved`, `fixed_but_new_findings` or `could_not_check` (the check did not look at it, so it is not proof of a fix).

Clients that support MCP prompts also offer two ready-made requests. **`fix-my-app`** runs the loop above: scan, plan, fix one task, check it with `verify_fix`, repeat, and stop at any task that needs a person. **`launch-check`** changes nothing: it scans, runs `coverage`, and lists what to check by hand and what Launch Doctor could not see. In Claude Code they are slash commands named after the server, for example `/mcp__launch-doctor__fix-my-app`. A client without prompt support loses only that shortcut: the server's own instructions describe the same loop, and every tool works on its own. `fix_plan`, `verify_fix`, `grade_path`, `compare`, `coverage`, `list_findings` and the prompts are new in 0.4.6, so they have been tried less than the older tools (see [How it is tested](accuracy.md#how-it-is-tested)).

The tools only read, and only inside the folder the server started in (a `path` outside it is refused, and so is a link inside it that leads outside it): nothing is written to your project. They never make DNS lookups, so when the CLI's email DNS check finds a problem, the CLI lists one more finding than the MCP tools and its numbers after that one differ; the ids are the same. Secret values are never returned, only the file, the line and a masked hint such as `sk_live_…exe9`. Every result has a short text summary, capped at 12,000 characters, and the same information as structured data for clients that use it. A typical loop: `scan_project`, then `fix_plan` once; do the first `code change` task with `fix_prompt` and your own editing tools, check each of its findings with `verify_fix`, and go on with the task its answer names; when nothing is left for you, or the next task is a `needs a human` one, call `grade_path`, stop, and tell the person the grade and what is theirs to do.

**What to do next.** Every result ends with one plain line that starts with `Next:` and says what to do next, and the same step is the last field of its structured data, `next` (`say`, and `tool`, `arguments` and `task` when there is a call to make). `fix_plan` gives the first task of the plan with its id and the tool to call (`fix_prompt` with the finding id, for a code change). When no code change is left for you, or the first task is one that only a person can do, the step is `grade_path`, and its own step has no tool: it says to stop and tell the user the grade and the tasks that are theirs, and to ask them to confirm, so the flow always ends there. `verify_fix` gives the step after its answer: the next task when the finding is fixed (so there is no need to call `fix_plan` again), the same finding again when it is not. This is advice for the model, to bring back a client that skips a step: the server cannot make a client follow it, and it has been tried in a few sessions with a real client (Claude Code, one model, the demo app), which is not a measurement ([the audit](audits/2026-12-mcp-real-client-check.md#repeated-with-the-next-step-046); [mcp-tools.md, section 13](mcp-tools.md#13-changes-after-045-for-046)).

**What the server remembers.** In its own memory only, for as long as it runs, and never in a file: the first and the latest full scan of each folder (at most 8 folders) and the finding ids it has handed out. `verify_fix` accepts only ids it handed out, so an id from nowhere is an error and never "fixed"; `compare` with `since: "session"` needs an earlier scan in the same session. Finding ids stay the same while a finding's rule, file and line text stay the same, so a line that moves keeps its id; the numbers in the lists change with every scan, so the tools that matter after a fix take ids.

**Long scans, cancelling and calls at the same time.** A scan pauses between categories, so the server answers other calls (a `ping`, `list_checks`) while it runs. A client's `notifications/cancelled` stops a request at the next category and no answer is sent for it; the file walk that comes first cannot be interrupted, so a cancel that arrives during it takes effect when the walk ends. Calls that ask for the same scan while one is running share it. Every result is capped (the text at 12,000 characters, the structured data at 60,000), and a bad or missing argument is a plain tool error, never a crash.

The server speaks MCP over stdio (protocol versions 2024-11-05 to 2025-11-25) and has no dependencies.
