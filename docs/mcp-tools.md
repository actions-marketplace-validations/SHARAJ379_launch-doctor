# MCP tools: the seven that exist and the six planned for 0.4.5

Part of the [Launch Doctor](../README.md) documentation.

**Status: built for 0.4.5. This page was written on 5 December 2026 as a plan, reviewed, and then implemented; it is kept as the design record.** Section 2 describes the seven tools of 0.4.4 as they were. Sections 3 to 7 describe the design that 0.4.5 implements, and section 12 lists where the code differs from it. [Section 13](#13-changes-after-045-for-046) describes what was changed afterwards, for 0.4.6, after the real-client check: a `Next:` line and a `next` field in every result (with `grade_path` as the end of the flow), the prompt that follows them, and two rows of the rule table. The behaviour of the released tools is described in [ai-tools.md](ai-tools.md#mcp-server).

The goal of 0.4.5 is to turn the MCP server from "scan, then fix one finding" into a fix workflow: a plan that groups findings by root cause and orders the work, a way to see what a fix would do to the grade, a check that a fix really worked, a comparison with earlier scans, a paged list, and an honest statement of what was and was not checked. The server stays read-only: the AI tool makes the changes with its own editing tools.

## 1. Rules every tool must follow

These come from the maintainer's brief and from [architecture.md, section 4](architecture.md#4-what-must-not-change). Each one gets a test.

1. **Read-only.** A tool never writes code, `.launchdoctorignore`, the baseline, `.launchdoctor/` or any config, and never runs a command that does. (A scan reads files and may run read-only git commands, as today.)
2. **A thin wrapper over the shared core.** The logic lives in plain modules that take a `Report` (or two) and return data, and is re-exported from `src/core.ts`. `src/mcp.ts` only checks arguments, picks the folder, gets a scan from the ledger (3.1) and formats the answer. The CLI could show the same data by calling the same functions.
3. **Structured data plus a short text summary, both capped** (3.5).
4. **Secrets only as masked hints** (`sk_live_…exe9`, the same `mask()` text the findings already hold). No new field may hold a secret value, or a hash of one.
5. **All text is sanitised**: control characters are removed from everything that came from the scanned project (`sanitizeReport` and `stripControl` already do this for reports and tool text; new strings go through the same functions).
6. **Paths stay inside the folder the server started in**, compared by real path so links are resolved (`rootFor` in `src/mcp.ts`, unchanged).
7. **No network except `scan_url`.**
8. **At most 13 tools.** Today there are 7; this plan adds 6, which is exactly 13 (section 6).
9. **No new runtime dependencies**, and no change to grading. If a tool turns out to need a write or a grading change, work stops and the maintainer is asked.
10. **A tool never says "fixed" when it did not look.** Where a result could mean "gone" or "not checked", the answer says which.

## 2. The tools today (0.4.4)

All seven are annotated read-only and idempotent; only `scan_url` is open-world (network). Every call returns a text summary (cut at 12,000 characters by `capText`) and `structuredContent`. A bad argument, a missing folder or a path outside the server's folder is a tool error (`isError: true`); an unknown tool name is a JSON-RPC error (-32602).

| Tool | Inputs | Result data (`structuredContent`) |
|---|---|---|
| `scan_project` | `path`, `only[]`, `skip[]` (category ids), `history`, `includeBaseline`, `offline` (accepted and ignored) | `grade`, `score`, `grades` (`security`, `launch`), `verdict`, `projectName`, `counts` (`critical`, `warning`, `manual`, `baseline`), `findings` (at most 25: `id`, `number`, `rule`, `severity`, `title`, `file`, `line`, `baseline`), `listed`, `total`, `coverage` (note sentences), `manual` (`id`, `category`, `title`), and `notRead` (`reason`, `language`, `count`, `paths`) when something was not checked |
| `explain_finding` | `id` (a finding id like `3f9a1c2b`, or its number), `path` | `ref`, `number`, `rule`, `severity`, `title`, `file`, `line`, `why`, `explanation` (`title`, `whyItMatters`, `howToConfirm`, `howToFix`, `falsePositiveHint`; null if the rule has none), `rotate`, `usage`, `baseline` |
| `fix_prompt` | `id`, `path` | `id`, `number`, `rule`, `title`, `fixPrompt` |
| `rescan` | `path`, `ids[]`, `paths[]` | the `scan_project` data, plus `files` (what was rechecked) and `fixed` (the given ids that are gone). With `ids`: the files of those findings. With `paths`: those files. With neither: files changed since the last commit (needs git). Only findings in those files are reported. |
| `grade_history` | `path` | `entries` (at most 50, newest first: `date`, `grade`, `score`, `critical`, `warning`, `manual`, `version`, `commit`) from `.launchdoctor/grades.json` |
| `scan_url` | `url`, `skipDatabase` | the `scan_project` data for a live scan. Public addresses only. |
| `list_checks` | none | `categories` (`id`, `name`, `ids[]`) |

Behaviour that the plan depends on or changes (all read from `src/mcp.ts` and `src/core.ts`):

- **A scan is `offline: true` and synchronous in its file walk.** The `ProjectContext` constructor reads the folder with no `await`, so while it runs the server cannot read stdin. Between categories there is no pause either, because the checks are awaited but do no I/O.
- **The server keeps the last full scan of each folder** (`lastScans`, process memory only), set by `scan_project` without `only`/`skip`. `explain_finding`, `fix_prompt` and `rescan` look ids and numbers up there. An id that is not in it triggers a fresh full scan, which also replaces the saved one.
- **Numbers** are positions in `orderedFindings()`: critical findings first, then warnings, each group in category order. They only mean something for one scan; ids (`ref`) are stable while the finding's rule, file and line text stay the same.
- **Only the text is capped.** `structuredContent` is not, apart from the 25-finding list in `scan_project`.
- **Arguments are checked by hand** with one shape table per tool (`badArgs`), separate from the JSON Schemas that `tools/list` returns.
- **Protocol:** the `id` of a request is echoed as given (even an object); `notifications/cancelled` is ignored; there is no `prompts` capability; `initialize` returns short `instructions` that describe the scan, explain, fix, rescan loop.

## 3. Shared building blocks

### 3.1 The scan ledger (`src/ledger.ts`, new)

One ledger per folder (key: the real path, lower-cased on Windows), in memory only. It is never written to disk and ends with the server process. It replaces the `lastScans` map, which `explain_finding` and `fix_prompt` keep using through it, so their behaviour does not change.

| Part | What it holds | Rules |
|---|---|---|
| `first` | The first complete full scan (no `only`, `skip` or `history`) the server made for the folder | Set once, by whichever call finishes a scan first. Never overwritten, even by scans that run at the same time. Used by `compare` with `since: "session"`. |
| `latest` | The newest complete full scan from any tool, as a snapshot: the report, the time, and an id (a counter plus a short hash of the refs) | Replaced by every full scan. `list_findings` and `coverage` read it. |
| `issued` | Every finding id the server has shown in this folder: rule, category, severity, file, line, title, `subjects`, and the hash part of the fingerprint | At most 20,000 entries, oldest dropped. **No source text**, so no key can be in it. `verify_fix` only trusts ids found here. |
| `inFlight` | The running scan promises, by folder and options | Two calls for the same scan wait for one scan (single flight), so concurrent calls do not double the work or race on `first`. |

Which tools scan and which read the snapshot:

| Tool | Source of its report | Updates the ledger |
|---|---|---|
| `scan_project` | a new full scan, always | `latest`, `first` if empty, `issued` |
| `fix_plan`, `grade_path`, `compare`, `verify_fix` | a new full scan, always. These decide what to do next, so they never use old data. | the same |
| `list_findings`, `coverage` | the `latest` snapshot, or a new scan when there is none or `refresh` is true. These show a scan, and a stable snapshot is what makes paging work. Their answer says which scan it is from and when. | the same, when they scan |
| `explain_finding`, `fix_prompt`, `rescan` | unchanged from today (ids and numbers of the last scan, with a fresh scan on a miss) | unchanged |

A scan started with `only`, `skip` or `history` is never stored as `first` or `latest`, because a partial scan would make later comparisons wrong.

### 3.2 `subjects` on findings (a new optional field)

Grouping findings by root cause and telling whether a finding "moved" both need to know what a finding is about, and today that is only in free text. This plan adds `Finding.subjects?: string[]`: short, print-safe strings of the form `kind:key`.

| Kind | Example | Set by |
|---|---|---|
| `key` | `key:sk_live_…exe9` (the masked hint the finding already shows; for a private key, `key:private-key@<file>`, because its masked text is always the same) | the hard-coded key rules: every provider key id, the Clerk keys, `lemonsqueezy-api-key` |
| `env` | `env:VITE_OPENAI_API_KEY` | `public-secret-variable`, and the key rules when the key sits in an environment file |
| `table` | `table:orders` (one entry per table for `supabase-rls-missing`, at most 50; one for each policy finding) | the Supabase rules in the database category |

Rules for the field:

- It holds only text the finding already shows (a masked hint, a variable name, a table name). **Never a hash of a secret**: a hash of a low-entropy value such as a database password can be guessed offline.
- It is not an input to the fingerprint or the `ref`, so baselines, refs and recorded history are unaffected.
- It appears in `--json` as a new optional field (allowed by architecture.md section 4: "new fields only"). It is sanitised like every other string.
- A rule with no subjects groups by its own defaults (3.3 of the fix plan, section 4.3). Only the three kinds above are set in 0.4.5.
- The 0.5.0 rule engine has its own "subject" for `verify` ([architecture.md, section 5.10](architecture.md#510-verify-r8)); these strings are a subset of what it will need, and the engine must carry the field over.

### 3.3 Coverage counters on the report (a new optional field)

`coverage` has to say how many files were read and how many were left out, but the file walk drops files silently today (over 1 MB, symlinks and other special files, minified files and source maps, binaries, left-out folders, everything past the 20,000-file and 128 MB limits). The report only carries `filesScanned`, `truncated`, `byteLimitReached` and `nestedRepos`.

Plan: the walk counts as it goes and the report gets `Report.coverage?`: `pathsSeen`, `filesRead`, `bytesRead`, `skipped` (counts by reason: `tooLarge`, `special`, `minifiedOrMap`, `binary`, `pastFileLimit`, `pastByteLimit`), `foldersLeftOut` (names and a count; the files inside are not walked and so not counted), and `languages` (file counts by extension, top 8). A counter exists only where the walk can know it; the doc and the output say "left out" for folders instead of inventing a file count. The field is new and optional (also in `--json`), and the corpus gate checks that no finding changes.

### 3.4 Argument checking and the error contract

- One small checker (`checkArgs(schema, args)`, no library) is driven by the **same JSON Schema** that `tools/list` returns, so the schema and the check cannot drift. It supports exactly what the schemas use: `string`, `boolean`, `integer` (with `minimum` and `maximum`), arrays of strings, `enum`, `required`, `additionalProperties: false`, and hard limits (a string at most 4,096 characters, an array at most 200 items).
- Messages stay plain and say what to do: `Unknown argument "x". Allowed: ref, path.`, `"limit" must be a whole number from 1 to 50.`, `Missing required argument "ref".`. The messages that exist today (`"offline" must be a boolean.`) keep their wording because tests pin them.
- `callTool` wraps every tool in one `try`. A problem that is not a plain usage error becomes the tool error `Launch Doctor hit an unexpected problem: <message>`, never a JSON-RPC internal error. A bad `ref`, `cursor`, `since` or `scope` is a tool error that names the right call to make next.
- An `id` in a JSON-RPC request must be a string or a number. Anything else (an object, an array, a boolean, a float with an exponent) gets `-32600 Invalid Request` with `id: null`; today it is echoed back, which is not valid JSON-RPC.

### 3.5 Output caps

| Cap | Value |
|---|---|
| Text of a result | 12,000 characters (unchanged). From 0.4.6 the body is cut at 11,400, so that the closing `Next:` line of 13.2 (at most 488 characters) fits inside the 12,000; if the whole would ever be longer, the body is cut again, never the line. |
| `structuredContent` of a result | 60,000 characters of JSON. A helper trims the named lists of a result from the tail until it fits and sets `omitted` counts; a tool that is still too big gets a text note instead of data. A test checks the same cap for every tool, including the seven that exist. |
| A list of findings or refs | per tool, below; always with the total and an `omitted` or `nextCursor` |
| A title or step | 200 characters |

The test for "5,000 findings" cannot use a real project, because the rules cap their own findings (at most 10 hard-coded keys, 3 per policy kind, 5 per access id). It builds a synthetic `Report` and calls the core functions and `callTool` with a scan stand-in (`callTool(name, args, cwd, { scan })`, default real), and measures the serialised whole result (text plus data), not only the text.

### 3.6 Concurrency, cancellation and long scans

- **Scans yield between categories.** `runDoctor` gets an optional awaited `checkpoint` option (no grading or finding change). The MCP server passes a function that waits one `setImmediate` and then throws if the request was cancelled. So `ping` and other tools are answered while a long scan runs, and a cancelled request stops at the next category boundary.
- **The file walk is still not interruptible**, because it is synchronous. A cancel that arrives during the walk takes effect when the walk ends. The doc and the README say so; nothing claims that a scan can be aborted mid-walk.
- **`notifications/cancelled`** (`requestId`): the server aborts that request, and does not send a response for it (the spec says a receiver should not, and also says a cancel can arrive after the response, which is handled: a cancel for an unknown or finished id is ignored). The cancel of `initialize` is ignored. A scan that other requests are waiting for (single flight) is not aborted; only the cancelled request's own answer is dropped.
- **Concurrent calls** are safe because the ledger changes only in synchronous steps, and `first` is set with a "set if empty" step.
- **A folder deleted between calls** is a plain `Folder not found: <path>` tool error from `projectRoot`, and a folder that disappears while a scan runs is caught by the one `try` in `callTool`. The ledger keeps its entry for the folder (it is memory only) but no tool uses it without a folder.
- **Windows paths:** `path` and `pathPrefix` accept backslashes, a leading `.\`, drive-letter paths inside the folder and mixed slashes; they are normalised to `/`; the check "inside the folder" uses real paths as today.

## 4. The six new tools

Shared inputs: every tool takes `path` (the folder, default the server's folder). Every JSON Schema has `additionalProperties: false`. Findings are always the ones the full scan reports; findings accepted in `.launchdoctor-baseline.json` still count toward the grade, and each tool says how it treats them.

### 4.1 `list_findings`

**Use it for:** paging through every finding without the 25-finding limit of `scan_project`.

```json
{
  "path": "string",
  "severity": "critical | warning",
  "category": "one of the ids from list_checks",
  "pathPrefix": "string, a file or folder inside the project",
  "limit": "integer 1..50, default 10",
  "cursor": "string, from a previous result",
  "includeBaseline": "boolean, default false",
  "refresh": "boolean, default false"
}
```

Result data:

```text
{ scan: { id, at }, filters: {...}, total, returned,
  findings: [ { id, severity, title, file?, line?, baseline? } ],   // ids, titles, file:line, severity only
  nextCursor? }
```

Text: a header with the scan time, one line per finding (`3f9a1c2b [critical] title (src/pay.ts:12)`), and the call to make for the next page.

Algorithm:

1. Take the `latest` snapshot, or scan when there is none or `refresh` is true.
2. Take `orderedFindings(report)` (critical first, then warnings, each in category order, the same order as the fix-prompt numbers). Drop baseline findings unless `includeBaseline`.
3. Filter by `severity`; by `category` (an unknown id is an error that lists the valid ones); by `pathPrefix`: the prefix is normalised (`\` to `/`, a leading `./` removed, a trailing `/` removed, an absolute path inside the project made relative, a path outside refused) and a finding matches when its file equals the prefix or starts with `prefix + "/"`, so `src` does not match `srcx/a.ts`. On Windows the comparison ignores case. Findings with no file (project-wide) never match a prefix.
4. The cursor is opaque: base64url of `{ v: 1, s: <snapshot id>, o: <offset>, f: <hash of the filters> }`. A cursor that does not decode, has another version, comes from another snapshot, or is used with different filters is a tool error: "That cursor is not valid any more (the project was scanned again, or the filters changed). Call list_findings again without a cursor."
5. Return `limit` items from the offset, with `nextCursor` when more are left. Titles are cut at 160 characters.

Errors: bad `limit` (0, 51, a non-integer, a string), unknown `category`, bad `cursor`, path outside the folder, no project files.

### 4.2 `coverage`

**Use it for:** "what did this scan look at, and what could it not see?" so a clean result is not read as "everything is fine".

```json
{ "path": "string", "refresh": "boolean, default false" }
```

Result data:

```text
{ scan: { id, at },
  categories: [ { id, name, status: "ran | not_checked | skipped | not_applicable | crashed", reason?, findings, checklist } ],
  stack: [ ... ], languages: [ { ext, files } ],
  files: { read, bytesRead, skipped: { tooLarge, special, minifiedOrMap, binary, pastFileLimit, pastByteLimit }, foldersLeftOut: { count, names[] }, nestedRepos[] },
  limits: [ { name, limit, hit } ],            // 20,000 files, 128 MB, 1 MB per file, 1,000 ignore lines
  network: { requestsMade: 0, skipped: [ "email DNS lookups (SPF, DKIM, DMARC)" ], notRun: [ "scan_url checks of the live site" ] },
  partial?: { files },
  blindSpots: [ { id, text } ],
  checklist: [ { id, category, title, how } ] }
```

Algorithm (all from the report; no scan work beyond 3.1):

1. Each category in `report.categories` becomes a row: `skipped` when `skipped` is true (the reason is "left out with only/skip"), `crashed` when its note starts with "This check crashed" (the message is kept, sanitised), `not_applicable` when `applicable` is false (the reason is its note, for example "No payment provider found"), `not_checked` when nothing in it could be verified, otherwise `ran`.
2. `files`, `limits` and `languages` come from `Report.coverage` (3.3); `truncated` and `byteLimitReached` set `hit`.
3. `network`: the MCP scans are always offline, so when the email category ran, the DNS lookups are listed as skipped, with the note that the CLI's email findings can differ. `scan_url` is listed as not run.
4. `blindSpots` come from a static table in `src/coverage-blind-spots.ts`, one entry per bullet of the section [What it cannot do](limits.md#what-it-cannot-do) (in the README until 0.4.8), each with a rule for when it applies: always (production settings, dashboards, XSS and SQL injection, dependencies, pattern matching), when the `access` category ran (the limits of the authorisation checks), when the project has mostly Python (or Ruby, PHP, Go, mobile) files (the stack-depth bullets for that stack), when `partial` is set (fast mode misses project-wide problems), and when any file or folder was left out (the skipped-files bullet, with the counts). That page is not read at run time. A test fails when a bullet there has no entry or the reverse, by comparing a short key phrase per entry.
5. `checklist` lists the items Launch Doctor cannot check from code (`manual` in each category) with their `how` text, capped at 40 items and 300 characters each.

Errors: path outside the folder, no project files. A project where every category was skipped is still a valid answer.

### 4.3 `fix_plan`

**Use it for:** "what should be fixed, in what order, and which of it can the AI do?"

```json
{
  "path": "string",
  "limit": "integer 1..30, default 10",
  "offset": "integer >= 0, default 0",
  "includeBaseline": "boolean, default false"
}
```

Result data:

```text
{ scan: { id, at }, grade, counts,
  tasks: [ Task ], totalTasks, returned, offset, nextOffset?,
  codeTasks, humanTasks, notInPlan: { baseline },
  notes: [ ... ],
  next: Step }              (0.4.6, see 13.2)

Task = { id, order, title,
         kind: "code change" | "needs a human",
         effort: "about 5 min" | "about 30 min" | "needs a decision",
         severity, category, rootCause,
         refs: [ up to 20 ], refsOmitted,
         files: [ up to 10 ], filesOmitted,
         dependsOn: [ task ids ],
         steps: [ 1 to 4 short sentences ],
         next: "what to call or say next" }
```

The effort bands are bands, never minutes. A task that needs a human says what the human must do in `steps`; a code task points to `fix_prompt` with its first ref in its own `next` string. Since 0.4.6 the result also has one `next` of its own, the step after this result (13.2): the first task of the whole plan, whatever page was asked for.

**The rule table.** The knowledge is data, like `src/explanations.ts`, in `src/fix-plan-rules.ts`: for every finding id, `family`, `kind`, `effort`, and how its findings group (`scope`). A test fails when an id in `CHECKS[].ids` has no entry. A finding whose id has none (a custom or future rule) becomes its own task with `kind: "code change"`, `effort: "needs a decision"` and a note, never an error. The checklist items that Launch Doctor cannot check from code (`backups`, `spending-limits`, `supabase-rls-dashboard` and the others in each category's `manual` list) are not findings and are not tasks; `coverage` lists them. A few representative rows (the full table is reviewed with the code):

| Finding id | Family | Kind | Effort | Groups by |
|---|---|---|---|---|
| `stripe-live-key`, `openai-key`, `aws-key` and the other key rules | `leaked-key` | rotation: needs a human; removal: code change | about 5 min each | shared `key:` subject (so the same key in several files is one group) |
| `database-password`, `supabase-service-role-key` | `leaked-key` | as above | about 30 min | the project |
| `supabase-rls-missing`, `supabase-open-policy`, `supabase-signed-in-write-policy`, `supabase-signed-in-read-policy`, `supabase-public-read-policy` | `rls` | code change | about 30 min | shared `table:` subject |
| `hardcoded-fallback-secret`, `open-admin-endpoint`, `open-email-relay`, `server-action-no-auth`, `api-write-no-auth`, `missing-ownership-check`, `mass-assignment`, `jwt-not-verified` | `server-auth` | code change | about 30 min | the file |
| `client-only-admin-check` | `client-gate` | code change | about 30 min | the project |
| `stripe-webhook-unverified` and the other webhook rules of one provider | `webhook` | code change | about 30 min | the provider |
| `no-privacy-policy`, `no-terms`, `no-refund-policy` | `legal-text` | needs a human | needs a decision | the project |
| `email-no-spf`, `email-no-dmarc` (DNS records at the domain registrar; only online CLI scans produce them, the MCP scans never do) | `dashboard` | needs a human | about 5 min | the project |
| `default-title`, `no-description`, `hardcoded-localhost` | `polish` | code change | about 5 min | the file |

Algorithm (exact):

1. **Input.** `orderedFindings(report)` minus baseline findings (unless `includeBaseline`); the count of baseline findings left out is reported in `notInPlan.baseline`, because they still count toward the grade.
2. **Groups.** Each finding gets its rule row. Findings are grouped by the row's `scope`:
   - `subjects`: union-find over shared subjects. Two findings that share any subject string are one group, whatever their rule or category. So the same key hard-coded in two files, or found again in an environment file under another rule, is one group; and `supabase-rls-missing` (one entry per table) joins every policy finding on any of those tables into one group. A finding with no subjects falls back to `file`.
   - `file`: rule id plus file. `project`: rule id. `provider`: the provider named in the row.
3. **Tasks per group.** A `leaked-key` group makes two tasks: *rotate the key* (needs a human; its steps hold the provider's rotation link and usage-log link from the finding, `display.rotate` and `display.usage`) and *remove it from the code* (code change), and the second depends on the first. A group of a test or sandbox key makes only the code task (rotation is advice in its steps). Every other group makes one task. An `rls` group is one task whose steps are in order: turn on Row Level Security on the tables, then add the policies. Both tasks of a key list the same refs.
4. **Task fields.** `severity` is the highest in the group. `effort` is the largest band among its rows, raised one step (5 to 30 minutes) when the task spans more than 3 files. `refs` are sorted in finding order and capped at 20 (`refsOmitted` counts the rest). `id` is `p` plus the first 7 hex characters of sha256 of the kind and the sorted refs, so the same scan always gives the same ids.
5. **Dependencies.** Inside a leaked-key group: removal after rotation. Between families, a fixed table: every `client-gate` task depends on every `server-auth` task (the server must check before the browser-only check is relaxed or removed). Within an `rls` task, enabling Row Level Security is step 1 and the policies are step 2. More edges can be added to the table later; each needs a test.
6. **Order.** Kahn's algorithm. Among the tasks whose dependencies are done, it takes the best by this key, in order: critical before warning; `code change` before `needs a human`; category order (the order of `CHECKS`); the task id. The order of the key means that independent code work comes before a human step of the same severity, so an AI tool can do as much as it can before it has to stop. If a cycle ever existed (it cannot with the table above), the task with the best key is taken and a note says so.
7. **Page.** `tasks` is the slice from `offset` of `limit` tasks; the plan is always computed for the whole scan.

Determinism: nothing in the plan depends on time, object order or hash-map order; two calls on the same report give byte-identical data. Tests: same report twice; the report with its categories' findings shuffled inside a category (the order is defined by refs, not by position, except through `orderedFindings`, so this test pins what may and may not matter); the three dependency orders from the brief (rotate before remove; RLS before policies; server check before the browser-only check); grouping (one key in three files is one remove task and one rotate task; RLS-missing plus a policy on the same table is one task, on different tables two); every finding is in at least one task and every task has at least one ref; every `kind` and `effort` is one of the allowed strings; the rule table covers every id.

Errors: path outside the folder, no project files, bad `limit` or `offset`.

### 4.4 `grade_path`

**Use it for:** "what is holding my grade down, and what is the least I have to fix to reach the next grade?"

```json
{ "path": "string", "scope": "overall | security | launch, default overall" }
```

`overall` is the grade in `report.grade`. `security` and `launch` are the two headline grades (`GRADE_GROUPS` in `src/grade.ts`).

Result data:

```text
{ scope, scan: { id, at },
  current: { grade, score },
  cappedBy: [ { reason: "critical" | "warning", count, refs[up to 10], bestGradeWhileAny } ],
  targets: [ { grade, fixes, refs[up to 50], refsOmitted,
               resultingGrade, resultingScore,
               includes: { critical, warning, baseline } } ],
  notes: [ ... ] }
```

`targets` has one entry for each grade better than the current one (D, C, B, A, as far as they are better). Each entry is the smallest set of findings whose removal gives at least that grade; `resultingScore` is the score that set really produces, which can be higher than the grade needs.

The grade is computed by the real code in `src/grade.ts`, never by a copy of its numbers. The algorithm:

1. **The oracle.** `overall(categories)` for `overall`, `groupGrade(categories, ids)` for a group, and `scoreCategory(output)` for a category. They are called as they are. `src/grade.ts` is not changed.
2. **The state of a category.** Only the number of critical and warning findings left in a category changes its score. For a category with `c` criticals and `w` warnings, the states are: every critical left or none left (the cap makes a partial removal useless for any better grade, an assumption that is not trusted: see the brute-force test below), crossed with the numbers of warnings left whose score is different, found by calling `scoreCategory` for `w = 0, 1, 2, ...` and keeping the values where the score changes (with today's grading these are 0, 1, 2 and 3 warnings left, plus "unchanged"; removing the 5th warning of a category that has 8 gains nothing, and the search knows that because the score does not change, not because a rule says so).
3. **The search** is a small dynamic programme over the categories in scope. Its table maps the weighted total of category scores to the fewest fixes that reach it. For each reachable total, one representative allocation is built and the oracle is asked for its grade; the answer for a target grade is the cheapest total whose oracle grade is at least the target. With nine categories and five states each, it never looks at more than a few thousand totals, so 5,000 findings cost the same as 50.
4. **Ties.** Fewest fixes; then the highest resulting score; then the lowest effort (the bands of the fix-plan table: code changes of about 5 minutes first, items that need a human or a decision last); then the refs in sorted order. Inside a category the findings chosen are the cheapest first, then in `orderedFindings` order.
5. **Check against the real code.** For each target, a copy of the report's categories is built without the chosen findings, each category is scored with `scoreCategory`, and `overall` or `groupGrade` is called. The result must have the claimed grade and score. If it does not, the target is left out of the answer with a note ("could not confirm"), and the failure is a test failure, never a wrong answer.
6. **What caps the grade now.** If there are critical findings, `cappedBy` has `critical`: the count, some refs, and `bestGradeWhileAny`, which is what the oracle returns for a project that is perfect except for one critical finding (F today). If there are warnings and no criticals, `cappedBy` has `warning`, with the oracle's answer for a project perfect except for one warning (B today). Both numbers are asked from the real functions, not written into this tool.
7. **Notes, always:** baseline findings count toward the grade and are included (their number is in `includes.baseline`); rules show at most a fixed number of findings (for example 10 hard-coded keys), so fixing the listed ones can reveal more and the true grade follows the next scan; the grade is for an offline scan, so the CLI can differ by the email DNS findings.

Tests: a property test over random synthetic reports: for every target, the claimed score and grade equal `overall()` on the report with the refs removed; a brute-force test on small reports (up to three categories, up to four findings each) that tries every set of fixes and every `(criticals left, warnings left)` pair and checks that no smaller set reaches the target and that the tool's set is one of the smallest; known cases (one critical and nothing else: the only way to D is that one finding; warnings only: A needs all of them; a category with 6 warnings where removing 2 gains nothing); the three scopes; a report that is already A.

Errors: bad `scope`, path outside the folder, no project files. A scope with no applicable category answers `current: null` and says why.

### 4.5 `verify_fix`

**Use it for:** "did my fix work?" for one finding, from a whole-project read.

```json
{ "ref": "string, a finding id such as 3f9a1c2b (required)", "path": "string" }
```

A number is not accepted here: numbers change after every fix. Result data:

```text
{ ref, status: "fixed" | "still_present" | "moved" | "fixed_but_new_findings" | "could_not_check",
  reason?,
  was: { rule, severity, title, file?, line? },
  now?: { file?, line?, ref? },
  newFindings: [ up to 10 of { id, severity, title, file?, line? } ], newFindingsOmitted, otherNewFindings,
  ran: { category, status },
  grade: { before, after },
  next: Step }              (0.4.6, see 13.2)
```

`could_not_check` is a fifth answer, added so that "the rule did not run" is never reported as "fixed". It always carries a `reason`.

Algorithm:

1. **Know the ref.** The ref must be in the ledger's `issued` map for this folder (3.1), otherwise the answer is the tool error "Unknown id X: it is not from a scan this server made for this folder. Run scan_project or fix_plan first." (Today's `lookup` falls back to a fresh scan, which cannot tell a fixed finding from a typo.) A ref from an older scan is fine as long as the server issued it; one the server never issued is an error.
2. **Read the whole project again.** A new full scan, not `rescan`'s `onlyFiles` mode, so findings that moved to another file and new findings elsewhere are visible. The comparison base for "new" is the previous `latest` snapshot, and the new scan replaces it.
3. **Decide, in this order:**
   1. The same ref is in the new scan: `still_present`, or `moved` when its line differs from the issued line.
   2. Else a finding with the same rule and the same code is in the new scan: `moved` (a different file or line). "Same code" means the hash part of the fingerprint is equal (the trimmed text of the matched line); for findings with `subjects`, an equal subject with the same rule counts too, which also covers `supabase-rls-missing` after the first table of its list was fixed (its ref changes, its other tables remain).
   3. Else, **did the rule look?** The answer is `could_not_check` when any of these holds, each with its own `reason`: the finding's category was skipped, is not applicable now, or crashed in the new scan; the finding's file still exists but was not read (over 1 MB, a left-out folder such as `dist` or a hidden folder, past a scan limit, a special file: the walk reports this through an option that asks "was this path read, and if not, why"); or the finding is now silenced by `.launchdoctorignore` or an inline `launch-doctor-ignore` comment (a scan option reports the refs it silenced; the scan's grade does not change). A file that no longer exists counts as looked at: deleting it is a fix.
   4. Else the finding is gone and the rule ran. If the new scan has findings that were not in the base snapshot and are in the same file as the old finding, or have the same rule or subject, the answer is `fixed_but_new_findings` with them listed; findings elsewhere are only counted in `otherNewFindings` so that unrelated edits are not blamed on this fix. Otherwise `fixed`.
4. The result records `grade.before` (from the base) and `grade.after`.

Tests: each of the five answers on a small project; a finding that moves lines; a finding that moves to another file; `dist` and hidden-folder moves; an ignore added; a category skipped; a check that crashes (a stub check); a file over 1 MB; a deleted file; an unknown ref; a ref from a scan before an edit; the "first table of several" case; concurrent verifies of two refs.

Errors: missing or malformed `ref` (not 8 lower-case hex characters, with a hint if a number was given), unknown ref, path outside the folder, folder deleted.

### 4.6 `compare`

**Use it for:** "what changed since the beginning of this session, or since the last recorded grade?"

```json
{ "since": "session | recorded (required)", "path": "string", "limit": "integer 1..50, default 10" }
```

Result data:

```text
{ since, status: "compared" | "nothing_to_compare" | "nothing_recorded",
  base: { kind: "first_scan" | "recorded", at, grade, score, counts, source },
  now: { grade, score, counts },
  new: [ up to limit of { id, severity, title, file?, line? } ], newTotal,
  fixed: [ up to limit of { id, severity, title, file?, line? } ], fixedTotal,
  unchanged,
  notChecked?: [ { reason, count } ],
  notes: [ ... ] }
```

**`since: "session"`.** Takes a new full scan and compares it with `first`, the first complete scan this server made for the folder (3.1, memory only). Findings are matched by ref. `fixed` are refs in `first` and not in the new scan, `new` the reverse, `unchanged` the same ref in both (a finding whose line moved keeps its ref, so it is unchanged). A finding that is gone because its category now crashed or was skipped is listed under `notChecked`, not `fixed`. If the server has no earlier scan, this scan becomes `first` and the answer is `nothing_to_compare` with the text "No earlier scan in this session: this scan is now the starting point. Call compare again after you have changed something."

**`since: "recorded"`.** Reads what the project itself recorded, read-only. `.launchdoctor/grades.json` holds only the grade, score, counts, version and commit of earlier scans (no findings); the only stored per-finding fingerprints are in `.launchdoctor-baseline.json`. So:

- If `grades.json` has entries, the newest entry is the base for the grade and counts: the answer gives its date, grade, score, critical and warning counts, version and commit, and the same figures now. It says when the entry came from another Launch Doctor version, or may include the email DNS findings of an online CLI run, because then the counts are not directly comparable.
- If `.launchdoctor-baseline.json` exists, findings are compared with its fingerprints: `unchanged` are current findings that match a baseline fingerprint, `new` are current findings that do not, `fixed` are baseline entries (shown with their rule id and file) that no current finding matches.
- The answer names the source it used (`source: "grades.json"`, `"baseline"` or both). If neither file exists, `status` is `nothing_recorded` and the text says so plainly: "Nothing is recorded for this project: there is no .launchdoctor/grades.json and no .launchdoctor-baseline.json. Run `launch-doctor --record` or `--update-baseline` first, or use since: session." This is a normal answer, not a tool error.
- If only `grades.json` exists, `new`, `fixed` and `unchanged` are not available (the file has no findings), and the answer says that instead of leaving them empty.

Tests: session with no earlier scan; session after a fix and after a new problem; a moved line is unchanged; a crashed category is not "fixed"; recorded with neither file, with only grades, with only a baseline, with both; a recorded entry from another version; concurrent calls do not change `first`.

Errors: missing or bad `since`, bad `limit`, path outside the folder.

## 5. Prompts

The server adds the `prompts` capability (`{ "listChanged": false }`) and two methods: `prompts/list` and `prompts/get`. An unknown prompt name is `-32602`; an argument of the wrong type is `-32602` with a plain message. Both prompts take one optional argument, `path`. A prompt is only text for the model: it calls no tool itself, and every step it names is a tool that works on its own.

**Clients that do not support prompts.** Every client reads `initialize.instructions`, so the same loop, shortened to six lines, goes there too (it replaces the current scan, explain, fix, rescan paragraph). A test checks that every tool name in the prompts and in `instructions` exists in `tools/list`.

**`fix-my-app`** (draft text, reviewed with the code):

> Fix the launch problems in this project with Launch Doctor, one task at a time.
> 1. Call scan_project, then fix_plan. Show me the plan as a short list. Tell me now about every task marked "needs a human" so I can start on those while you work.
> 2. Take the first task. If it is a "code change": get the fix with fix_prompt (use explain_finding first if you are unsure), make the change with your own editing tools, run the project's tests if it has any, then call verify_fix for every ref of the task. A task is done only when every ref says "fixed". If a ref says "still_present", "moved" or "fixed_but_new_findings", fix that first; if you cannot, stop and tell me why. If a ref says "could_not_check", tell me the reason, because the finding is not proven fixed.
> 3. Call fix_plan again (it scans fresh) and take the next task. *(0.4.6 changed this: see [13.5](#135-the-prompt-gives-way-to-next-and-the-flow-ends-at-grade_path).)*
> 4. When the next task is "needs a human", stop. Say in plain words what I have to do, which tasks wait for it, and ask me to tell you when it is done. Do not do it yourself and do not mark it done.
> 5. At the end, call grade_path and give me a short summary: the grade now, what you changed, what is left.
> Never edit .launchdoctorignore or the baseline file to make a finding go away, and never write a secret into your answers or into files.

**`launch-check`** (draft text): "Check whether this project is ready to launch, without changing anything. 1. Call scan_project. 2. Call coverage and tell me what was not checked and why. 3. Give me the manual checklist from coverage as a list with its how-to text, and the blind spots that apply to this stack. 4. Summarise in five lines: the grade, the three most important findings, what the tools could not see. Do not edit any file."

## 6. Tool count, and how not to confuse a model

Thirteen tools, the maximum. Nothing is merged or dropped: the seven existing names are frozen by [architecture.md, section 4](architecture.md#4-what-must-not-change) ("MCP tools: unchanged. New tools only"), and each new one answers a different question:

| Question | Tool |
|---|---|
| What is wrong, in short? | `scan_project` |
| Show me all of it, a page at a time | `list_findings` |
| What do I do first, and can the AI do it? | `fix_plan` |
| What does this one mean? / How do I fix this one? | `explain_finding` / `fix_prompt` |
| Did my fix for this one work? | `verify_fix` |
| What did my last edits change? (files, fast) | `rescan` |
| What is holding the grade down, and what is the cheapest way up? | `grade_path` |
| What changed since the start / since the last recorded grade? | `compare` |
| What was and was not checked? | `coverage` |
| What grades did I record? | `grade_history` |
| Is the deployed site OK? | `scan_url` |
| Which rule ids exist? | `list_checks` |

Two overlaps need care. `rescan` and `verify_fix` both answer "is it gone?", so their descriptions state the difference first: `rescan` re-checks files and reports only findings in them (quick, can miss moves and project-wide problems); `verify_fix` checks one finding against the whole project and is the one to use after a fix. `scan_project`, `list_findings` and `fix_plan` all list findings, so each description starts with "Use this to ...". [architecture.md, section 5.10](architecture.md#510-verify-r8) planned `list_findings`, `get_fix` and `verify_fix` for R8: this plan builds `list_findings` and `verify_fix` with those names, and the planned `get_fix` (the fix prompt plus a code snippet) is to be added to `fix_prompt`, not as a fourteenth tool. After 0.4.5 a new tool means retiring one.

## 7. Reliability tests

Every tool, old and new, goes through the same table, as one test file that loops over `mcpTools()`, so a new tool cannot be added without them.

| Case | Expected |
|---|---|
| Missing required argument, wrong type, unknown key, huge string, huge array, `null` for `arguments` | tool error with a plain message; never a JSON-RPC error, never an exit |
| Unknown ref; a ref from an older scan; a number where a ref is needed | tool error naming the call to make next (for `verify_fix`, never "fixed") |
| Empty folder; a folder with only a README | a normal answer or the "no project files" tool error; never a crash |
| 5,000 synthetic findings | every tool's whole result under the caps of 3.5, and each answer in under 5 seconds on CI |
| Concurrent calls (the same tool twice, different tools together, on one folder and on two) | every request gets exactly one correct answer; `first` is set once |
| A call while a scan runs | answered while the scan is in progress (`ping`, `list_checks`), and `scan_project` called twice waits for one scan |
| Cancellation | no response for a cancelled request; the next request is answered; a cancel after the response is ignored |
| Folder deleted between calls, or during a scan | `Folder not found` tool error; the server stays up |
| Windows paths (`..\x`, `C:\`, `.\src`, mixed slashes, a different case) | accepted when inside the folder, refused when outside, normalised in `pathPrefix` |
| A link inside the folder that leads outside | refused (as today) |
| Output sanitising: a finding title with escape sequences and bidi controls | none in the text or the data |
| No writes: a snapshot of the folder before and after every tool | identical |

**Protocol fuzz test.** A seeded generator makes thousands of messages: truncated JSON, binary junk, lines of 1 MB, empty and nested batches, `id` values of every type, methods that exist and do not, `params` of every type, `tools/call` with arguments mutated from each tool's schema, `prompts/get` with bad names, duplicate ids, and notifications. It runs in process through `handleMessage` (fast, many messages) and over stdio against the real `launch-doctor mcp` process (fewer messages). It checks that the server never exits and never writes anything that is not a JSON-RPC 2.0 message (a response has `id` as a string, a number or null, and exactly one of `result` and `error`, and an error has an integer `code` and a string `message`); that each request with a valid `id` gets exactly one response and a notification gets none; and that a `ping` after the run is answered. The seeds are fixed in CI and printed on failure.

**Conformance.** The MCP inspector is a separate npm package and would be a new dependency, so it is not added. If it is available offline on the machine that runs the check, its conformance checks are run and the result is written in the PR; otherwise the protocol and fuzz tests above are the conformance check, and the PR says so.

## 8. The real-client check

This is a check of the finished package, not a unit test, and it is item 9 of the work plan. It is done late, after the tools merge, from a temporary folder outside the repository:

1. `npm pack` the package, install the tarball into a new temp folder, and copy a sample app in (the built-in demo project, `launch-doctor --demo`'s files, or a copy of it with a git repository).
2. In that temp folder only, register the server with `claude mcp add --scope local launch-doctor-test -- node <path to the installed bin> mcp`. Nothing is added to the user-scope configuration; the entry is removed afterwards with `claude mcp remove --scope local`.
3. Run a session on the sample app with the `fix-my-app` prompt (non-interactively with `claude -p`, if Claude Code can be driven that way from the machine that builds the PR) and record what the client did: which tools it called in which order, whether it stopped at the first "needs a human" task, what `verify_fix` said, and the grade at the end.
4. The PR records the exact commands and the transcript summary. If Claude Code cannot be driven from there, the PR instead holds the exact manual steps for the maintainer and says that the check was not run.

## 9. Pull requests

Small pull requests, each from `origin/main` at the time (merged ones are pulled in first), each with tests, the four checks (`npm test`, `npm run lint`, `npm run format:check`, `npm run typecheck`), and, where detection code is touched, the corpus gate (`node scripts/corpus.mjs diff --check` and `reports --check`) with the result in the description. No tag, no publish, no push to `main`.

| PR | Content | Detection or grading touched? |
|---|---|---|
| 1 | This document | no |
| 2 | Foundations: the ledger, `checkArgs`, the error contract, id validation, structured caps, `checkpoint`, cancellation, the reliability table and the fuzz test for the seven existing tools | no (one optional `checkpoint` option in `runDoctor`) |
| 3 | `Finding.subjects` and `Report.coverage` (3.2, 3.3) | adds fields; corpus gate must show no finding or grade change |
| 4 | `list_findings` and `coverage` (the blind-spot table and its README test) | no |
| 5 | `fix_plan` and its rule table | no |
| 6 | `grade_path` | no (`src/grade.ts` is not edited) |
| 7 | `verify_fix` (with the walk's "was this path read" and "which refs were silenced" options) | options only; corpus gate |
| 8 | `compare` | no |
| 9 | The two prompts, the `prompts` capability and the new `instructions` | no |
| 10 | The real-client check, recorded in its description | no |
| 11 | README MCP section, `docs/ai-tools.md`, CHANGELOG 0.4.5 | no |
| 12 | The version bump to 0.4.5, on its own | no |

PRs 4 to 8 each add one entry to the tool list and the dispatch table in `src/mcp.ts`, so they touch the same few lines; they are merged one after another, with `origin/main` merged into each branch first.

## 10. Decisions for the maintainer

Each has a default, which is what the plan above assumes. Saying "go" without changes accepts all of them.

| # | Decision | Default |
|---|---|---|
| 1 | Who merges: after CI is green and a review, may the assistant merge each pull request after the first, so the next one can start from the new `main`? Otherwise each waits for you. | You decide. The plan needs the pull requests merged one after another either way. |
| 2 | `Finding.subjects` as a new optional field in `--json` (3.2) | Yes |
| 3 | `Report.coverage` as a new optional field in `--json` (3.3) | Yes |
| 4 | A leaked key makes two tasks: rotation (needs a human), then removal from the code (code change). So `fix-my-app` stops at the first leaked key, after it has done the independent code tasks of the same severity. | Yes |
| 5 | `grade_path` takes `scope` (`overall`, `security`, `launch`) | Yes, default `overall` |
| 6 | The fifth `verify_fix` answer, `could_not_check` | Yes |
| 7 | `compare` with `since: "recorded"`: grade and count deltas from `grades.json`, per-finding changes only against the baseline file, and a plain "nothing recorded" when neither exists | Yes |
| 8 | Scans yield between categories (an optional awaited `checkpoint` in `runDoctor`), so the server answers while a scan runs | Yes |
| 9 | `fix_plan`, `grade_path`, `compare` and `verify_fix` always scan again; `list_findings` and `coverage` read the last scan | Yes |

## 11. How this fits the roadmap

[roadmap.md](roadmap.md) says no new features before 0.5.0 except the quick wins. This work is a feature, started because the maintainer asked for 0.4.5, so it is an exception to that rule and the roadmap should say so when it ships. It does not touch the 0.5.0 engine plan: no rule changes what it finds, the grade formula is not touched, and the only changes in detection code are two new optional fields and a few counters in the file walk, which the corpus gate checks. [architecture.md, section 4](architecture.md#4-what-must-not-change) allows new MCP tools and new `--json` fields; it forbids changing the existing tool names and argument schemas, which this plan keeps (the existing seven only gain the shared checker, which keeps their messages).

## 12. Where the code differs from this plan

- **The MCP inspector was not run.** It is a separate npm package, so it would be a new dependency, and it is not available offline here. The conformance check is the protocol and fuzz tests of section 7 (`test/mcp-fuzz.test.ts`, `test/mcp-reliability.test.ts`).
- **The counters of 3.3 are named after what the walk can tell:** `skipped` has `tooLarge`, `notText` (images and other binaries, minified files, source maps and lock files are one count, because the walk tells them apart only by file type), `special`, `ignoredByFile`, `pastByteLimit` and `unreadable`. Files past the 20,000-file limit are not counted one by one: the walk stops there and `truncated` says so.
- **`compare` with `since: "recorded"` and only a baseline file** has no `base` (there is no recorded grade), and says which files it used in `sources`.
- **`verify_fix` for a finding that has no file** (a project-wide finding) does not ask which file was read, because there is none; the other two proofs (the check ran, the finding is not silenced) still apply.
- **A scan made by `verify_fix`** never replaces the scan that the numbers of `explain_finding` and `fix_prompt` refer to, so the numbers a person was shown do not change under them.
- **The tool descriptions are written to be told apart** (section 6): `rescan` says it can miss a problem that moved, and points to `verify_fix`.

## 13. Changes after 0.4.5 (for 0.4.6)

Made after the real-client check of section 8, in one small pull request. Nothing here changes what a scan finds, a finding id, a ref or a grade, and every tool is still read-only.

### 13.1 Two rows of the rule table

| Finding id | Was | Now | Why |
|---|---|---|---|
| `mobile-placeholder-app-id` | code change, about 5 min | needs a human, needs a decision | An app's bundle ID (`com.example.app`) is permanent once the app is published, so the owner chooses it, and an AI tool must not make one up. |
| `no-contact` | needs a human, needs a decision | code change, about 5 min | A contact page or a link in the footer is a small change for an AI tool (it asks the owner which address to show). |

`fix_plan` now puts `no-contact` among the code changes, ahead of a task for a person of the same severity, and `mobile-placeholder-app-id` among the tasks for a person. `grade_path` takes the effort of a finding from the same table to choose between findings that count the same toward a grade, so it now prefers `no-contact` to `mobile-placeholder-app-id` when either would do. The grades and scores it reports still come from `src/grade.ts` and do not change. `test/fix-plan.test.ts` pins both rows.

### 13.2 A next step in every result

**What the real-client check showed.** In the recorded session the client did not call `scan_project` first, fixed three tasks before checking any, did not call `fix_plan` again between tasks and did not call `grade_path` at the end, although the prompt said to. The session log also shows what the model was given: for every tool result, only the structured data (the JSON of `structuredContent`); the text summary never reached it (the first result of `fix_plan` it received starts with `{"scan":`, and no `First task:` line is in it). So a hint that exists only in the text is invisible to that client, and a prompt that is read once is far away from the place where the model decides what to call next. This is one client, one version (Claude Code 2.1.334): a client that shows the text gets the same step there.

**What was added.**

- Every tool result, success or error, ends with a blank line and one plain line that starts with `Next: `: one sentence on one line, at most 480 characters.
- Every successful result has a `next` field, the last key of its `structuredContent`, with the same step:

  ```text
  next = { say: "the sentence; the same text as the closing line",
           tool?: "the tool that completes the step",
           arguments?: { the arguments for that tool },
           task?: "the id of the fix_plan task this step is about" }
  ```

  `tool` is the call that completes the step: when the sentence names work first ("make the change"), do that, then make the call. There is no `tool` when the step is for the user: the end of the flow (the step of `grade_path`, 13.5), an error, or a check that could not look at a finding. A `tool` with its `arguments` is always a call this server accepts; the tests check every step against the tool's own schema. The folder the caller used is carried into `arguments.path` and is written in the sentence as "the same path". A value longer than 100 characters (a long cursor or address) is not written in the sentence, which then says that the full value is in `next.arguments`: a cut value is never shown.
- A result whose data was too big to send (3.5) has only the text, which still ends with the line.
- An error result has the line and no data: `Next: Correct the call as the message above says, then call <tool> again. If you cannot, tell the user why.` An unknown tool name is still a JSON-RPC error, which has no result to put it in.
- The server's `instructions` say that every result ends this way, that `fix_plan` is called once and each step names the task after it, and that the step of `grade_path` has no tool and ends the flow (13.5).
- The hints that were in the texts are gone, because the closing line replaces them: the `Next:` lines of `scan_project` (so also `rescan` and `scan_url`) and `list_findings`, the `More: call list_findings with cursor ...` line, the `First task:` line of `fix_plan`, the `Then call rescan ...` sentence of `fix_prompt` and the `The fix prompt for this finding` line of `explain_finding`. The cursor for the next page is in the closing line of `list_findings` and in `nextCursor`; each task of `fix_plan` keeps its own `next` string.
- The body of the text is cut at 11,400 characters instead of 12,000, so the closing line (at most 488 characters with its two line breaks) fits (3.5). A last check in `callTool` cuts the body, never the line, if the whole would still pass 12,000.

**The step after each tool.** The wording is in `src/next-step.ts`, as pure functions that `src/core.ts` re-exports. `src/mcp.ts` closes every result in one place (`finish`, called by `callTool`); `fix_plan`, `verify_fix`, `coverage`, `grade_path` and `compare` hand it their own step, made from the plan of the scan they just ran.

| After | The one next step |
|---|---|
| `scan_project`, `rescan`, `scan_url` | `scan_project` with findings: `fix_plan`; with none: `coverage`. `rescan`: `verify_fix` for the first id it fixed (or was asked about; `fix_plan` when it was given no ids), because it reports only on some files. `scan_url` with findings: fix them, deploy, then `scan_url` again; with none: nothing to do. |
| `fix_plan` | the first task of the whole plan, whatever page was asked for (below) |
| `explain_finding` | `fix_prompt` with the id |
| `fix_prompt` | make the change, then `verify_fix` with the id |
| `verify_fix` | below |
| `list_findings` | the next page when there is one; else `fix_plan`; with no match: `coverage` |
| `grade_path` | the end of the flow (13.5): with no code change first, no tool, and a sentence for the user (the grade, the tasks only they can do); with a code change first (asked for early), that change, as after `verify_fix` |
| `coverage` | `fix_plan` while the first task of the plan is a code change; otherwise `grade_path`, after telling the user what was not checked and the checklist |
| `compare` | `fix_plan` while the first task of the plan is a code change; otherwise `grade_path`, after telling the user what changed. With nothing to compare yet it says what to do to get something to compare. |
| `grade_history` | `compare` with `since: "recorded"` when something is recorded; else `scan_project` |
| `list_checks` | `scan_project` |

**`fix_plan`: the first task of the plan.**

- A code change: `{ task, tool: "fix_prompt", arguments: { id }, say }`, where `say` is "Do task p… (title) now: call fix_prompt with id "…", make the change with your own tools, then call verify_fix for each id of this task (…) before you start another task."
- A task for a person: `{ task, tool: "grade_path", arguments: {}, say }`, where `say` is "Task p… (title) needs a person, not you: do not do it and do not call it done. Call grade_path now for the grade; its step tells you to stop and hand the tasks for a person to the user." The task is named and the tool is `grade_path`, whatever follows the task for a person in the plan (a code change that does not depend on it is further down, and is not the next step: the user is asked first, 13.4). The people are told in the step of `grade_path`, not here (13.5).
- An empty plan: `{ tool: "grade_path", say: "There is nothing left to fix. Call grade_path, then tell the user the grade now, what you changed and what is left." }`

**`verify_fix`: after a check.** `fixed`: "That finding is fixed." and then the step of a plan made from the scan it has just run, so the client is told the next task without calling `fix_plan` between tasks (the plan is of that scan, so it is never out of date). `still_present` and `moved`: `fix_prompt` for the same finding (for `moved`, its new id), then `verify_fix` again. `fixed_but_new_findings`: `fix_prompt` for the first new finding, then `verify_fix`. `could_not_check`: no tool; "Do not count this finding as fixed: the check could not look at it (the reason). Tell the user why, and ask what to do." When one finding is in two tasks (a leaked key is rotated by a person and then removed from the code), `task` is the code change, because the step calls `fix_prompt`.

**The steps do not go round in a circle, and they end at `grade_path`.** When there is no code change left, every chain of steps goes to `grade_path` and stops there, because its step has no tool (13.5). The tests follow the chains from every tool that can start or end a flow, in a model and on a real project (13.3). The only loops are the ones that need work between the calls: `fix_prompt`, a change, `verify_fix`, and back to `fix_prompt` when the change did not fix it.

**The text of a step comes from the project.** A task title is in the sentence. It is the string `fix_plan` already returns (a rule text with a masked key or a file or table name from the project), put on one line and cut to 70 characters (45 in the list of tasks of 13.5), and never cut in the middle of a bracket, so that the end of the sentence, which says what to do, is not cut off.

### 13.3 Tests

- `test/next-step.test.ts`: the sentences and arguments of every step (each checked against the tool's own schema); the folder carried and never written out; long text, 500-character titles and a 3,000-character folder; every one of the twelve tools that need no network ends with exactly one `Next:` line that is the last line, equals `next.say` and has `next` as the last key; the error lines; 5,000 findings (every result still ends with its line, inside the caps, in under 5 seconds); the loop walked for real with `callTool` (scan, plan, fix prompt, check, back to the same finding when nothing was changed).
- **That the flow ends at `grade_path`, three ways.** (1) With no code change left, the chain from every tool that can start or end a flow goes through no tool twice and ends at `grade_path`, whose step has no tool. (2) All 127 plans of up to six tasks, each a code change or a task for a person, with a client that makes each code change and cannot do a task for a person: it ends at `grade_path` after exactly as many fixes as there are code changes before the first task for a person. (3) On a real project (an open table policy, a leaked key), a client that starts from each of the twelve tools that need no network, follows the `tool` and `arguments` of each step through `callTool`, and edits the migration when a step asks for the change, always arrives at `grade_path`, its step has no tool and names no tool in its sentence, the task it hands to the user is the first task of the plan that is left, and it names the code change that waits. The chains include `compare` with nothing to compare yet (it asks for the same call again, which then compares), and `grade_history` with and without a recorded grade. Two changes to the code were made on purpose to see these tests fail (a step at a task for a person that names `fix_plan`, which loops; `coverage` that stops instead of going on to `grade_path`), and they did.
- `test/mcp-prompts.test.ts`: the `fix-my-app` prompt calls `fix_plan` once, says to do what each next step says, and no longer says to call it again; the instructions say the same and name `grade_path` as the end.
- `test/fix-plan.test.ts`: the two rows of 13.1, and the step of `fix_plan` for a real project with a leaked key. `test/list-findings.test.ts`: the cursor in the closing line and in `next.arguments`.

### 13.4 What this does not do

- **It is advice.** The server cannot make a client follow it, and the tools work the same if it is ignored.
- **It has been tried in a few sessions, not measured.** The real-client check of section 8 was repeated with the new lines ([the audit](audits/2026-12-mcp-real-client-check.md#repeated-with-the-next-step-046)): once on an earlier version of this change, and then, after the decision of 13.5, in three pairs of sessions, the old package against the new one ([paired runs](audits/2026-12-mcp-real-client-check.md#paired-runs-the-old-package-against-this-branch-046)). All three new sessions called `grade_path` at the end and stopped at the task for a person, and did what each step named, every time; the old package called `grade_path` in none of its four sessions. All six paired sessions checked each fix before the next task, and `scan_project` came first in 3 of 3 new and 2 of 3 old. That is three against three, with the prompt, `next`, the end at `grade_path` and two rule rows all changed together: it does not show that `next` alone causes any of it, how large an effect would be, or what other models and clients do. A new session cost about a quarter more (about $0.18 against $0.15, as Claude Code reports it).
- **The server cannot know that a person did their task.** A task for a person stays in the plan, and the step of `grade_path` relies on the client taking the user's word and going on with the code change its last sentence names.
- **A task for a person at the front sends the client to `grade_path` and stops it, even when a code change that does not depend on it is further down**, because the step is to ask the user first (as the `fix-my-app` prompt does); the client can still read the rest of the plan.
- **`launch-check` and `next` pull different ways.** That prompt says to change nothing, but the step after `scan_project` leads to `fix_plan` and then to a change. A model weighs the user's prompt over a step, and this was left as it is: it is not part of the decision of 13.5.

### 13.5 The prompt gives way to `next`, and the flow ends at `grade_path`

Decided after the second run of the real-client check ([the audit](audits/2026-12-mcp-real-client-check.md#repeated-with-the-next-step-046)). In that run the prompt and `next` differed in one place: the prompt said to call `fix_plan` again after each task, and `next` named `fix_prompt` for the next task. The client did what `next` said. `next` is now the one source of what to do next, and the prompt follows it.

- **The prompt.** `fix-my-app` says: call `scan_project`, then `fix_plan`, once; from then on do what the `next` step of each result says, and do not call `fix_plan` again to find the next task; make a code change with `fix_prompt` and check every finding id of the task with `verify_fix`; and when the step is `grade_path` (no code change is left, or the next task needs a person), call it, stop, and tell the user the grade, what changed and the tasks that are theirs, without doing them or calling them done. The `instructions` say the same in fewer words. The draft text quoted in section 5 is the one 0.4.5 shipped.
- **A step names `grade_path` when no code change is left for an AI coding tool, or the next task needs a person.** That is the step of `fix_plan`, and of `verify_fix` after `fixed`, for such a plan (an empty plan did already). A task for a person is named in the step together with the tool: `{ task, tool: "grade_path" }`. `coverage` and `compare` go to `grade_path` too when no code change is first, so every chain ends there; `launch-check` ends with one more read-only call.
- **The step of `grade_path` has no tool.** With no code change first, `next` is `{ task, say }` (`task` is the first task for a person, if there is one): "Stop here. Tell the user the grade (F, 39/100), what you changed, and the 5 tasks only they can do: A; B; C; and 2 more. Ask them to tell you when they are done; do not do them or call them done. When they are done, go on with task p…, finding … (title)." The first three titles (45 characters each) are listed and the rest counted. No tool is named in the sentence or in the data, so a client that follows each step stops here. The last sentence is for a client that has been told the tasks are done: a task for a person stays in the plan once they have done it (no scan can see that a key was rotated), so without it a client that stops at the first task of the plan every time it asks would never get past it. It names the first code change of the plan by task id and by finding id, which can be on a page of the plan the client has not read; the client makes the call itself after the user has answered. With nothing at all left it says so, and there is no `task`.
- **Asked early, it is not the end.** When a code change is first in the plan (a client called `grade_path` before anything was fixed), the step is that change, with "Code changes are still waiting for you." in front of the sentence `fix_plan` would give. No chain of steps reaches this case: every step that names `grade_path` does so only when no code change is first.
- **What else has no tool, and is not `grade_path`.** An error (correct the call, or tell the user why) and `could_not_check` (the check could not look at the finding: do not count it as fixed, tell the user why). `grade_path` would be the wrong answer for both.
