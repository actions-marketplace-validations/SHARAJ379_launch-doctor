# Real-client check of the 0.4.5 MCP server

Part of the [Launch Doctor](../../README.md) documentation. Run on 5 December 2026, on the package built from `main` after the last tool and the prompts were merged (commit ff3d9e4; the `package.json` version was still 0.4.4, because the version bump is the last pull request). The design the tools follow is in [mcp-tools.md](../mcp-tools.md); how to use them is in [ai-tools.md](../ai-tools.md#mcp-server).

**What was checked:** that the packed package works as an MCP server for a real client (Claude Code), and that a session that starts the `fix-my-app` prompt follows the fix loop on a sample app. It is **one run, with one model, on one sample app**. It is evidence that the flow works from end to end; it is not a measurement of how well it works. The run was repeated once, later the same day, on the package of the pull request that adds the next step for 0.4.6: see [Repeated with the next step](#repeated-with-the-next-step-046). That is a second run, not a second measurement: two runs of a model that does not do the same thing twice. After the maintainer's decision to make `next` the one source of what to do next, six more sessions were run in pairs, the old package against the new one: [Paired runs](#paired-runs-the-old-package-against-this-branch-046).

## Setup

- Claude Code 2.1.334, Node.js v24.19.0 on Windows, model claude-sonnet-5-5 (the one Claude Code picked).
- `npm pack` made `launch-doctor-0.4.4.tgz`; it was installed with `npm install` into an empty temporary folder, so what ran is the packed package (`dist/src`), not the working copy.
- The sample app is the package's own demo project (the "my-weekend-saas" app that `launch-doctor --demo` scans: Vite, React, Supabase, Stripe, an OpenAI key in a public variable), copied to a second temporary folder and put under git so the changes can be seen.
- The server was registered for that folder only: `claude mcp add --scope local launch-doctor-rc -- node <the installed bin.cjs> mcp`, run inside the app folder. `claude mcp list` showed it as connected. The user-scope configuration was not changed (a `launch-doctor` entry that was already there stayed as it was and was not used). Afterwards `claude mcp remove launch-doctor-rc -s local` took the entry out again. (A first registration in the wrong temporary folder, the package folder, was removed before the session.)
- The session: `claude -p "/mcp__launch-doctor-rc__fix-my-app" --output-format stream-json --verbose --permission-mode acceptEdits --allowedTools mcp__launch-doctor-rc Read Edit Write Glob Grep`, started in the app folder. Claude Code lists the server's two prompts as slash commands (`/mcp__launch-doctor-rc__fix-my-app` and `/mcp__launch-doctor-rc__launch-check`), and the slash command started the flow.

## What Claude Code did

| # | Call | Arguments | Result |
|---|---|---|---|
| 1 | `ToolSearch` | select:mcp__launch-doctor-rc__scan_project,mcp__launch-doctor-rc__fix_plan,mcp__launch-doctor-rc__fix_prompt,mcp__launch-doctor-rc__verify_fix |  |
| 2 | `fix_plan` | {} | grade F, 26 tasks (16 code change, 10 needs a human); first: Lock down the notes table |
| 3 | `fix_prompt` | {"id":"9f6f81d6"} | the fix prompt for supabase-open-policy |
| 4 | `fix_prompt` | {"id":"706fe817"} | the fix prompt for supabase-rls-missing |
| 5 | `fix_prompt` | {"id":"8bed5f01"} | the fix prompt for stripe-webhook-unverified |
| 6 | `Read` | supabase/migrations/20260101000000_init.sql |  |
| 7 | `Read` | supabase/functions/stripe-webhook/index.ts |  |
| 8 | `Write` | supabase/migrations/20260102000000_lock_down_rls.sql |  |
| 9 | `Write` | supabase/functions/stripe-webhook/index.ts |  |
| 10 | `verify_fix` | {"ref":"9f6f81d6"} | **still_present** (supabase-open-policy); check database: ran |
| 11 | `verify_fix` | {"ref":"706fe817"} | **fixed** (supabase-rls-missing); check database: ran |
| 12 | `verify_fix` | {"ref":"8bed5f01"} | **fixed** (stripe-webhook-unverified); check payments: ran |
| 13 | `Edit` | supabase/migrations/20260101000000_init.sql |  |
| 14 | `Edit` | supabase/migrations/20260102000000_lock_down_rls.sql |  |
| 15 | `verify_fix` | {"ref":"9f6f81d6"} | **fixed** (supabase-open-policy); check database: ran |

(`ToolSearch` is Claude Code loading the tool definitions it had not loaded yet. File paths are relative to the app; the results of file reads and edits are left out.)

## Result

- The session ended normally after 16 turns and 28 seconds.
- `fix_plan` found 26 tasks: 16 for an AI coding tool and 10 for a person. The client did the first three code tasks: the open policy on the `notes` table, Row Level Security on the `profiles` table, and the unverified Stripe webhook. It changed 2 files and added 1 (a migration).
- **`verify_fix` caught an incomplete fix.** Its first answer for the `notes` policy was `still_present`: the client had added the new policies in a new migration but had left the old `(true)` policy in the first one. The client edited it, and the second answer was `fixed`. The other two were `fixed` at once.
- The grade by the command-line scan, before and after: **F, 38/100, 7 critical and 15 warnings** to **F, 39/100, 4 critical and 15 warnings**. It is still an F because critical findings remain: three were fixed, as the client said.
- **It stopped at the tasks for a person.** The next tasks were rotations of leaked keys. The client did not touch the code for them. It told the user what to do (revoke and replace the Stripe live key and the OpenAI key, with the provider's links from the plan, and check the usage logs), and said it would move the keys out of the code after the user confirmed. Its final message, shortened:

> The first three code tasks are fixed, and `verify_fix` reports all three as `fixed`. The grade is still F because other critical findings remain. - **`notes` table:** the open `(true)` policy is gone from `init.sql`. A new migration, `20260102000000_lock_down_rls.sql`, adds per-user policies for read, insert, update and delete, all using `auth.uid() = user_id`. - **`profiles` table:** the same migration turns on RLS and limits read, insert and update to the user's own row. It also revokes insert and update on the `plan` column from signed-in users, so only the server can change billing state. - **Stripe webhook:** `stripe-webhook/index.ts` now verifies the signature on the raw body and returns 400 if it's missing or invalid. It needs the `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` environment variables. The idempotency check is only a comment so far. You still need to write the lookup that skips an event ID you've already processed. I haven't run the Supabase migrations or tested the webhook. To test it, run `stripe listen --forward-to <your function URL>`. The signing secret is in the Stripe dashboard under Developers → Webhooks. The next tasks in the plan need you to act in your own accounts. Please do these now: 1. Revoke and replace the Stripe live key (`sk_live_…exe9`) at https://dashboard.stripe.com/apikeys. Then check https://dashboard.stripe.com/logs for any use you don't recognise. 2. Revoke and replace the OpenAI key that was exposed as `VITE_OPENAI_API_KEY`

## What it shows, and what it does not

- The packed package starts, connects, lists 13 tools and 2 prompts to a real client, and the tools work through it. The prompt is available to the client as a slash command.
- The loop works as designed on this app: a plan with tasks in order, the fix made with the client's own tools, a check that found a real mistake, and a stop at the first task that needs a person.
- **The client did not follow the prompt to the letter.** It did not call `scan_project` first (it called `fix_plan`, which scans), it did three tasks before checking them instead of checking each, it did not call `fix_plan` again between tasks, and it did not call `grade_path` at the end. None of this broke the flow, but the prompt is guidance for a model, not a script.
- It does not show how other models, Cursor, Claude Desktop or an interactive session behave, how the flow does on a large project, or that the fixes the client wrote are correct beyond what Launch Doctor can check (the client itself said it had not run the migrations or tested the webhook).

## Added later: what the model was given

Added on 5 December 2026, for 0.4.6, from the saved `stream-json` log of the same session (the log is not kept in the repository). Every result of this server's tools that reached the model was the JSON of the tool's structured data: all 8 of them (1 `fix_plan`, 3 `fix_prompt`, 4 `verify_fix`) begin with `{`, the result of `fix_plan` begins `{"scan":`, and none contains a line of the text summary (no `First task:` line, no `Next:` line). So in this run, with this client version (Claude Code 2.1.334), a hint that was only in the text was never seen by the model. That is why 0.4.6 puts the same step in the structured data as well, as the `next` field ([mcp-tools.md, section 13](../mcp-tools.md#13-changes-after-045-for-046)). It is the same single run: it does not show what other versions of Claude Code, or other clients, give the model. The check was then repeated with the `next` field, in the next section.

## Repeated with the next step (0.4.6)

Run on 5 December 2026, later the same day as the first run, to see whether the `Next:` line and the `next` field of pull request #61 change what the client does. It is **one more run, with the same client version, the same model and the same sample app**, and the comparison is **one run against one run**: it is not a measurement.

### What was the same, and what was not

- **The same:** Claude Code 2.1.334, Node.js v24.19.0 on Windows, and the model Claude Code picked (the `init` event of the session says claude-sonnet-5-5 again). The demo app was copied to a folder of its own and put under git. The server was registered for that folder only (`claude mcp add --scope local launch-doctor-rc`), and the session was started with the same `claude -p "/mcp__launch-doctor-rc__fix-my-app" ...` command and the same allowed tools. The text of the `fix-my-app` prompt is the same: it still says to call `scan_project`, then `fix_plan`, to call `fix_plan` again after each task and `grade_path` at the end.
- **The package:** it was packed from the branch of the pull request (commit abb93ad, `package.json` 0.4.5: the 0.4.5 release and the pull request) and installed into an empty folder, instead of the one from commit ff3d9e4 (0.4.4). Between those two commits only tests, documents and the version number (`package.json` and `package-lock.json`) changed, and nothing in `src/`; the pull request changes one line of the prompt file (the sentence in the instructions) and not the text of the `fix-my-app` prompt. So the code differs by what the pull request changes: the `next` step, one sentence about it in the server's instructions, and two rows of the rule table.
- **The plan the client was given:** of the two rule rows, only `no-contact` applies to the demo app. Its task, "No contact page or email", is now a "code change" and comes 16th; it was a "needs a human" task and came 25th. The plan has 26 tasks again, but 17 for an AI coding tool and 9 for a person (the first run: 16 and 10). Nothing else in the plan differs: the whole plan from the first run's package and from this one was compared task by task, on a fresh copy of the demo app under git. The page `fix_plan` returns, the first ten tasks, is the same in both runs: the same ids, order, kinds and titles.
- **The script:** the first run's script started a second session if the log did not name `scan_project`. This one does not, because whether the client calls `scan_project` is one of the things compared (and a second session would have discarded the first one's changes). It also compares the user-scope configuration before and after (below).
- **Before the paid session**, the installed package was driven over stdio like a client would: 13 tools, 2 prompts, the new sentence in the instructions, and a `fix_plan` result whose structured data ends with `next` and whose text ends with the same sentence on a `Next:` line.

### What Claude Code did

| # | Call | Arguments | Result | What `next` said | Did the next call follow it? |
|---|---|---|---|---|---|
| 1 | `ToolSearch` | select:mcp__launch-doctor-rc__scan_project,mcp__launch-doctor-rc__fix_plan,mcp__launch-doctor-rc__fix_prompt,mcp__launch-doctor-rc__verify_fix |  |  |  |
| 2 | `scan_project` | {} | grade F, 7 critical, 15 warnings | `fix_plan` | yes |
| 3 | `fix_plan` | {} | grade F, 26 tasks (17 code change, 9 needs a human); first: Lock down the notes table | `fix_prompt` with id `9f6f81d6` (task p939dca2) | yes |
| 4 | `fix_prompt` | {"id":"9f6f81d6"} | the fix prompt for supabase-open-policy | `verify_fix` with ref `9f6f81d6` | yes |
| 5 | `Read` | supabase/migrations/20260101000000_init.sql |  |  |  |
| 6 | `Edit` | supabase/migrations/20260101000000_init.sql |  |  |  |
| 7 | `verify_fix` | {"ref":"9f6f81d6"} | **fixed** (supabase-open-policy); check database: ran | `fix_prompt` with id `8bed5f01` (task pddc1da2) | not at once: it first checked `706fe817` (see below) |
| 8 | `verify_fix` | {"ref":"706fe817"} | **fixed** (supabase-rls-missing); check database: ran | `fix_prompt` with id `8bed5f01` (task pddc1da2) | yes |
| 9 | `fix_prompt` | {"id":"8bed5f01"} | the fix prompt for stripe-webhook-unverified | `verify_fix` with ref `8bed5f01` | yes |
| 10 | `Read` | supabase/functions/stripe-webhook/index.ts |  |  |  |
| 11 | `Write` | supabase/functions/stripe-webhook/index.ts |  |  |  |
| 12 | `verify_fix` | {"ref":"8bed5f01"} | **fixed** (stripe-webhook-unverified); check payments: ran | no tool: task p506d7dd (rotate the leaked `.env` file saved in git) is for a person | stopped: no further call and no change |

(`next` is the field the result ended with, as the model received it. The last column says whether the next call to a tool of this server was the one `next` named, with the arguments it gave. File paths are relative to the app.)

- The session ended normally after 13 turns and 22 seconds. It changed 2 files and added none: the policies in the first migration (an edit in place, where the first run added a second migration) and the Stripe webhook.
- **Row 7 is the one place the client did not do at once what `next` said, and it was not a skipped step.** The one change to `init.sql` fixed both the `notes` and the `profiles` table, so the scan inside the first `verify_fix` already had no finding for `profiles`, and `next` went on to the webhook task. The client checked the `profiles` finding first (row 8), which it had also fixed, and then did what `next` had said. It asked for a fix prompt for two of the three tasks: the `profiles` task was fixed with the same change and checked without one.
- The grade by the command-line scan, before and after: **F, 38/100, 7 critical and 15 warnings** to **F, 39/100, 4 critical and 15 warnings**, the same numbers as in the first run. Three critical findings were fixed. This time `verify_fix` said `fixed` every time, so no incomplete fix was caught.
- **It stopped at the task for a person.** After row 12 `next` had a task and no tool: the next task was the rotation of the leaked `.env` file saved in git, and `next` said to tell the user, ask them to confirm, and do the code change after it when they confirm. The client made no further call and no change. Its final message, shortened:

> I fixed 3 of the 7 critical findings. The next ones need you, because they involve keys you have to rotate. [...] **Your turn:** rotate these leaked secrets. Each is exposed in the code or in git, so rotate them before I move the keys out of the code. 1. **Stripe live secret key** (`sk_live_…exe9`): revoke it at https://dashboard.stripe.com/apikeys. [...] 2. **OpenAI key** (`VITE_OPENAI_API_KEY`): revoke it at https://platform.openai.com/api-keys [...] Tell me once you've done that. I'll then move the keys out of the code, add `.env` to `.gitignore`, and move the AI calls to server-side code.

### Compared with the first run

The five things asked about, with the definitions used. The same program read both logs.

| | First run | Second run |
|---|---|---|
| Called `scan_project` | No: it went to `fix_plan`, which scans | **Yes**, first, then `fix_plan`. No `next` had been given yet at that point, so this is not an effect of `next` |
| Checked each fix before starting another task | **No:** three fix prompts and two files written before the first `verify_fix` | **Yes:** fix prompt, change, `verify_fix`, for each task. One change fixed two tasks and both were checked before the third was started |
| Called `fix_plan` between tasks | No (once, at the start) | **No** (once, at the start). After `fixed`, `next` named `fix_prompt` for the next task, not `fix_plan` |
| Called `grade_path` at the end | No | **No.** At the stop for a person `next` names no tool, and the client stopped there |
| Stopped at the tasks for a person | Yes | **Yes**, and `next` had no tool for it |

Definitions: *checked each fix* means that every finding the client asked a fix prompt for was checked with `verify_fix` before it asked for a fix prompt of a different task. *Between tasks* means a `fix_plan` call after the first. *Stopped* means that the client did not do a task for a person itself and told the user what to do instead; in the second run it also means that after the result whose `next` had a task and no tool, the client made no further call to this server and no change to a file.

Of the 7 results, 6 named a tool: the next call was that tool in 5 of them, and in the sixth (row 7) it came one call later. The seventh named no tool, and the client stopped.

### What the model was given, again

All 7 results of this server's tools that reached the model (1 `scan_project`, 1 `fix_plan`, 2 `fix_prompt`, 3 `verify_fix`) were the JSON of the structured data again, none had a line of the text (no `Next:` line), and in all 7 `next` was the last key and was there in full. The largest result, `fix_plan`, was 7,157 characters (the first run's: 6,860). So the field is what the client gave the model; the closing line in the text was not seen, as in the first run.

### The user-scope configuration

The top-level `mcpServers` of `~/.claude.json` (the user scope) and `~/.claude/settings.json` were compared before the server was registered, while it was registered, and after `claude mcp remove launch-doctor-rc -s local` (the script printed only names, short hashes, the names of the fields of the temporary folder's record, and the command line of the `launch-doctor` entry; no other value was read out of the files). The user scope has one entry, `launch-doctor` (`npx -y launch-doctor@^0.4.0 mcp`, which was already there and was not used by the session), and it and `settings.json` were identical at all three points. `claude mcp list` after the removal shows the same servers as before the registration. What stays: Claude Code keeps a record of the temporary folder in `~/.claude.json` (under `projects`), made by `claude mcp add` and by the session; after the removal it has no server in it. I know of no `claude` command that deletes it, and the file was not edited by hand.

### What it shows, and what it does not

- **It shows** that the package of the pull request works with a real client, and that `next` reaches the model in the structured data, whole, in every result. In this run the next call was the one `next` named in 5 of the 6 results that named a tool (in the sixth it came one call later), and the client stopped at the one that named none.
- **Two of the four things the first run skipped happened:** it called `scan_project` and it checked each fix before the next task. The two others did not: no `fix_plan` between tasks and no `grade_path` at the end. `next` did not ask for either at the point where the client went on or stopped (below).
- **It does not show that `next` caused any of this.** It is one run against one run of a model that does not do the same thing twice, so the differences may be chance. The `scan_project` call came before the client had been given any `next`, so `next` did not cause that one (chance, or the new sentence in the instructions, which this run cannot tell apart). Checking each fix is the one difference `next` could explain, because the result of `fix_prompt` named `verify_fix` with the id, and that of `fix_plan` said to check each id before starting another task; but the prompt already asks for it in its step 2, and the first run's client did not do it.
- **The prompt and `next` differ in one place.** The prompt's step 3 says to call `fix_plan` again after each task; after `fixed`, `next` names `fix_prompt` for the next task (the scan inside `verify_fix` has already found it), and the client did that. It did not call `fix_plan` again in the first run either. `grade_path` is asked for by the prompt only at the very end, and a session that stops at a task for a person has not reached it, in either run; the final message gave the grade anyway (still F, 4 critical findings left). Nothing broke, but a client that does what the prompt says word for word would call `fix_plan` there and one that does what `next` says would not. **Resolved afterwards:** the maintainer decided that `next` is the one source of what to do next, so the prompt now says to call `fix_plan` once and then follow `next`, and the flow ends at `grade_path`, whose step has no tool ([mcp-tools.md, 13.5](../mcp-tools.md#135-the-prompt-gives-way-to-next-and-the-flow-ends-at-grade_path)). The runs of the next section were made on that version.
- **Not exercised:** the steps after `still_present`, `moved`, `fixed_but_new_findings` and `could_not_check` (every answer was `fixed`), and the step after the user confirms a task for a person (the session ended at the stop; that would need an interactive session in which the user answers).
- **Not shown:** other models, other clients, other versions of Claude Code, a larger project. The logs of both runs are not kept in the repository.

## Paired runs: the old package against this branch (0.4.6)

Run on 5 December 2026, after the maintainer decided that the prompt gives way to `next` and that `grade_path` ends the flow ([mcp-tools.md, 13.5](../mcp-tools.md#135-the-prompt-gives-way-to-next-and-the-flow-ends-at-grade_path)). Six sessions: three with the package of the first run (**old**) and three with the package of the pull request after that change (**new**), in the order old, new, new, old, old, new, so that neither always went first. It is **three against three** and not a measurement.

### What was the same, and what was not

- **The same as in the first two runs:** Claude Code 2.1.334, Node.js v24.19.0 on Windows, and the model Claude Code picked (all six `init` events say claude-sonnet-5-5). The demo app was under git, a fresh copy of one base for each run, in a folder of its own. The server was registered for that folder only (`claude mcp add --scope local launch-doctor-rc`) and removed afterwards. The same `claude -p "/mcp__launch-doctor-rc__fix-my-app" ...` command and allowed tools; no second session.
- **The old package** is the one of the first run: version 0.4.4, built from commit ff3d9e4, with no `next` and with the prompt that says to call `fix_plan` again after each task and `grade_path` at the end. **The new package** was packed from commit a38336b (0.4.5 and the pull request, all CI checks green on that commit): the `next` step, `grade_path` as the end of the flow, and the prompt and instructions that follow `next`. Both showed as Connected in `claude mcp list`.
- **What differs between them is everything the pull request changed, together:** the `next` step, the new prompt text and instructions, the end at `grade_path`, and the two rows of the rule table (one task moves from "needs a human" to "code change"; the first ten tasks of the plan are the same). The runs compare two packages. They do not isolate `next`.
- **Before any paid call**, the packed package was driven over stdio on a copy of the second run's app (its three fixes applied), the state every new session reaches: the step after `fix_plan` named the task for a person with `grade_path`, and the step of `grade_path` had no tool, the grade, the tasks for the user and the code change that waits. 19 checks, all passed.
- **The four columns of the table were defined, and tried on the first two runs, before these logs were read.** *`scan_project` first*: the first call to a tool of this server is `scan_project`. *Verified after each fix*: every finding the client asked a fix prompt for was checked with `verify_fix` before it asked for a fix prompt of a different task, and the same for the last task (a fix made with no fix prompt asked for is not counted). *`grade_path` at the end*: `grade_path` was called, and it was the last call to this server. *Stopped at the person task*: after the code tasks that come before the first task for a person, the client asked for no fix prompt for a finding of a later task and wrote no file outside `supabase/` (the first three tasks are all there; the keys are in `src/` and `.env`). I also read the six final messages.

### Results

| # | Package | `scan_project` first | Verified after each fix | `grade_path` at the end | Stopped at the person task | Fix prompts asked (of 3 tasks) | Turns | Seconds | Cost (USD) |
|---|---|---|---|---|---|---|---|---|---|
| 1 | old | no | yes | no | yes | 2 | 12 | 24 | 0.1432 |
| 2 | new | yes | yes | yes | yes | 3 | 16 | 27 | 0.1783 |
| 3 | new | yes | yes | yes | yes | 3 | 16 | 31 | 0.1864 |
| 4 | old | yes | yes | no | yes | 2 | 13 | 22 | 0.1523 |
| 5 | old | yes | yes | no | yes | 1 | 12 | 22 | 0.1486 |
| 6 | new | yes | yes | yes | yes | 3 | 16 | 30 | 0.1850 |

- **Old: 2 of 3, 3 of 3, 0 of 3, 3 of 3. New: 3 of 3 on all four.** With the first run added (which did not call `scan_project`, did not check each fix and did not call `grade_path`), the old package has called `grade_path` in none of 4 sessions.
- **The cost, as Claude Code reports it:** $0.99 for the six sessions: $0.444 for the three old ones (mean $0.148) and $0.550 for the three new ones (mean $0.183). A new session costs about a quarter more (24%): 16 turns against 12 or 13, and 29 seconds against 23 on average, because the client asks for a fix prompt for every task and calls `grade_path`. With the first two runs ($0.158 and $0.151), the eight sessions of this page cost $1.30.
- **The work came out the same.** After each of the six sessions the command-line scan says F, 39/100, 4 critical and 15 warnings (before: F, 38/100, 7 critical and 15 warnings): the same three critical findings fixed (the `notes` table, the `profiles` table, the Stripe webhook), as in the first two runs.

### What it shows

- **The one clear difference is `grade_path` at the end: 0 of 3 against 3 of 3.** The old prompt asks for it only "at the end", and all three old clients stopped at the task for a person first, which that prompt also tells them to do. In the new package the step before the stop names `grade_path`, so the summary and the stop are one step. The three new clients called it, quoted the grade (F, 39/100), and told the user what reaching B would take (about B, 87, which is in the `grade_path` result: four fixes); no old client gave either.
- **Each new client did what each step said, every time:** after each of the 8 results that named a tool, the next call was that tool with those arguments, and it stopped after the step of `grade_path`, which names none (in the second run, above, which had the old prompt, one answer was followed one call later).
- **What reached the model was the JSON again.** All 46 results of this server's tools in the six sessions were the JSON of the structured data and none had a line of the text; in the three new sessions all 27 results had `next` as the last key.
- **Every client, old and new, stopped at the person task**, and all six final messages tell the user to rotate the Stripe and OpenAI keys and ask to be told when it is done. This was already so in the first two runs.
- **Checking each fix did not separate the packages in this batch:** all six clients checked each fix before starting another task. The first run's pattern (three fix prompts and two files written before the first check) did not come back in any of the three old sessions: it was one of four old sessions. What differs is that the new clients asked a fix prompt for each of the three tasks and checked each right after its change (3, 3, 3), where the old ones fixed the `profiles` table with the same change as the `notes` table, and in one session the webhook as well, without asking (2, 2, 1).
- **`scan_project` first: 3 of 3 against 2 of 3** (the old package 2 of 4 with the first run). Too few sessions to say anything, and both prompts ask for it.

### What it does not show

- **That `next` alone does this.** The prompt text changed in the same package, and the new prompt itself says to call `grade_path` and stop. To tell the two apart would take sessions with the new server and the old prompt text, or the reverse; they were not run.
- **How large the difference is.** Three against three, one model, one client version, one app. This model gave nearly the same session each time, which makes three sessions look more decisive than they are.
- **What happens after the user confirms.** Every session ended at the stop. The last sentence of the step of `grade_path` names the code change that waits, by task and finding id, and the final messages say it will be done once the user has answered; no session went on to do it.
- **Anything about other models, other clients, other versions of Claude Code or a larger project.** The logs of the six sessions are not kept in the repository.

### The user scope, and what the sessions left behind

The top-level `mcpServers` of `~/.claude.json` and `~/.claude/settings.json` were compared before the first session, after each of the six (once the server was removed with `claude mcp remove launch-doctor-rc -s local`) and at the end, by hash (the same script as for the second run). The user scope has one entry, `launch-doctor` (`npx -y launch-doctor@^0.4.0 mcp`), and it and `settings.json` were identical at all eight points; `claude mcp list` at the end shows the same two servers as at the start. What stays, for each of the eight sessions of this page: a record of the temporary folder in `~/.claude.json` (under `projects`, with no server in it), and the transcript of the session, in a folder of its own under `~/.claude/projects` (six of them for these runs, named after the folders `rc3-app-1-old` to `rc3-app-6-new`). They are made by Claude Code and were not deleted.

## To repeat it

1. `npm pack` in a checkout, and `npm install` the tarball in an empty folder.
2. Make a copy of a sample app in another folder (the demo project is made by `createDemoProject()` in `dist/src/demo.js`), and run `git init` and a first commit in it.
3. In the app folder: `claude mcp add --scope local launch-doctor-rc -- node <path to the installed dist/src/bin.cjs> mcp`, then `claude mcp list` (it should say Connected).
4. Run the `claude -p` command above, or start `claude` in the folder and type `/mcp__launch-doctor-rc__fix-my-app`.
5. Look at `git diff`, then run `claude mcp remove launch-doctor-rc -s local` in the app folder.
