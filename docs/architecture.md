# Launch Doctor architecture

**Status: design for 0.5.0 (Phase R0), reviewed on 1 December 2026. Nothing in sections 5 to 8 is built yet.**
Written against `main` at `365fc3c` (1 December 2026). Sections 2 and 3 describe the code as it was then. Sections 4 to 8 are the design, with the review's decisions worked in. Section 9 lists the decisions and what is still open.

Contents

1. [Summary](#1-summary)
2. [How a scan works today](#2-how-a-scan-works-today)
3. [Weak points that cause false alarms and misses](#3-weak-points-that-cause-false-alarms-and-misses)
4. [What must not change](#4-what-must-not-change)
5. [Proposed design](#5-proposed-design)
6. [Migration plan](#6-migration-plan)
7. [Parser requirements (input for R1)](#7-parser-requirements-input-for-r1)
8. [Risks](#8-risks)
9. [Decisions](#9-decisions)

What comes after 0.5.0 (the Quick wins and milestones M1 to M15) is in [roadmap.md](roadmap.md).
10. [Appendix: where today's code goes](#appendix-where-todays-code-goes)

## 1. Summary

Today every check reads raw text with regular expressions. `src/` has about 535 of them, about 450 in the detection code. That is fast and needs no dependencies, but it cannot reliably tell code from strings and comments, it follows imports only a little, and it has no shared idea of "an endpoint" or "code that runs in the browser". Each check works these out again with its own patterns, so one route can look protected to one category and open to another. Section 3 lists the problems this causes, each reproduced on `main`.

The proposal:

- **Parse each file once.** The parser is chosen in R1 from measurements. The parser layer turns each file into a small record of facts (imports, exports, functions, calls, directives, environment reads), and rules never see the parser's syntax tree.
- **Build one project model per scan.** It holds the files and where each one runs, the module graph, the endpoints with their guards and inputs, the environment, the database rules, the integrations and the secret candidates. Framework adapters fill in the endpoints.
- **Run rules against the model.** Rules are grouped into the same nine categories and produce exactly the `CheckOutput` objects that today's checks produce. Everything after the checks (ignores, baseline, grading, every output format) stays as it is.
- **Migrate one category per pull request.** Old and new code run side by side, the corpus of 50 real apps is the gate, and the old code is deleted in the same pull request.

What stays the same: finding ids, the baseline fingerprint format, exit codes, CLI flags, the `--json` fields, the grading formula, regex-based secret detection, offline and deterministic scans, and one package with no dependency tree.

## 2. How a scan works today

### 2.1 Entry points

| Entry point | File | What it does |
|---|---|---|
| `launch-doctor [folder]` | `src/cli.ts` | Parses flags, calls `runDoctor()`, writes `LAUNCH_FIXES.md`, `--sarif`, the job summary and step outputs, posts PR comments, prints the report or `--json`, sets the exit code. |
| `init`, `init --hooks` | `src/init.ts`, `src/hooks-setup.ts` | Write starter files and merge hook settings. No scanning. |
| `hook claude`, `hook cursor` | `src/hook.ts` | `runDoctor()` with `onlyFiles`, then the hook protocol (Claude: exit code 2 with the message on stderr; Cursor: a `followup_message` on stdout). |
| `mcp` | `src/mcp.ts` | JSON-RPC over stdio. `scan_project` calls `runDoctor()`. `scan_url` calls the live scan. |
| GitHub Action | `action.yml` | **Builds from source** (`npm ci --ignore-scripts`, then `npx tsc`), then runs `dist/src/cli.js`. On pull requests it adds `--config-from <base sha>`. With the default inputs it also passes `--ci` and `--pr-comment`. |
| `scan <url>` | `src/live.ts` | A separate pipeline with its own patterns. This design leaves it alone, apart from sharing the secret patterns it already imports. |

Every folder scan goes through `runDoctor()` in `src/index.ts`.

### 2.2 Reading the project: `ProjectContext` (`src/project.ts`)

`ProjectContext` is built once per scan, in its constructor:

1. **Git and ignores.** `findGitRoot()` runs `git rev-parse --show-toplevel`. `readIgnoreFile()` splits `.launchdoctorignore` into finding ids and path rules, reading it from the git ref with `--config-from`.
2. **The walk.** `walk()` skips `node_modules`, `dist`, `build`, `out`, `coverage`, `vendor`, `target`, `venv`, `__pycache__`, `generated`, `Pods` and `bower_components`. It also skips hidden folders except `.github`, folders that are separate git repositories (`nestedRepos`) and ignored paths, and it stops after 20,000 files (`truncated`). It reads text files by extension or name, skips lock files, `.min.js`, `.map` and files over 1 MB, and strips a BOM.
3. **Packages.** `readPackages()` reads `package.json` (all four dependency fields, `scripts`, `bin`, mobile packages), `requirements*.txt`, `pyproject.toml`, `deno.json` and `import_map.json`. Python names are mapped to npm-style names (`PY_ALIASES`).
4. **Imports.** `collectImports()` runs `IMPORT_RE` and `PY_IMPORT_RE` over every code file. `insideString()` tries to skip matches inside strings.
5. **Flags.** The project name, `git ls-files` (the tracked set), `isSpa`, `isMobileApp` and `isWebApp`.

Checks then ask it questions:

- **Packages:** `uses()`, `usesAny()`, `imported()`.
- **Regex search with file and line:** `find()` on raw text, `findCode()` on text with comments blanked out (`codeOf()`, which calls `src/comments.ts`).
- **Lines:** `lineOf()`, a binary search over line starts.
- **Browser or server:** `isClient()` and `isMobileFile()`.
- **Git and paths:** `isTracked()`, `ignoredAmong()` (`git check-ignore`, or `matchesGitignore()` without git), `hasPath()`.
- **Report header:** `stack()`.
- **Inline ignores:** `addedSinceConfigRef()`, so that comments a pull request adds aren't trusted.

### 2.3 Checks

`CHECKS` in `src/index.ts` lists nine categories. Each is a `Check` with `{ id, name, weight, ids, run(ctx) }`, and `run()` returns a `CheckOutput` of `{ applicable, note, findings, passed, manual }`.

| Category | Files | Lines | Weight | Ids | Mostly relies on |
|---|---|---:|---:|---:|---|
| `secrets` | `checks/secrets.ts` | 558 | 3 | 29 | 19 key regexes on raw text, database URLs, JWT payloads, env file parsing, `isClient()` for severity, git tracked and ignored |
| `database` | `checks/database.ts`, `checks/supabase-storage.ts` | 482 + 229 | 3 | 18 | SQL regexes (tables, RLS, policies, buckets), a Firebase rules regex, Convex and Appwrite regexes, package scripts |
| `access` | `checks/access.ts`, `access.ts` | 949 + 519 | 3 | 11 | `findUnits()` (five kinds of endpoint), name lists for sign-in, ownership and public flows, ORM call regexes |
| `payments` | `checks/payments.ts` | 377 | 3 | 13 | `isRouteLike()` plus event-name and signature regexes per provider |
| `costs` | `checks/costs.ts` | 274 | 2 | 5 | `handlersOf()` for Next.js-style handlers, a whole-file fallback for everything else, middleware matchers |
| `email` | `checks/email.ts` | 306 | 1 | 10 | sender regexes, DNS lookups |
| `monitoring` | `checks/monitoring.ts` | 132 | 1 | 5 | dependency names, file presence |
| `legal` | `checks/legal.ts` | 153 | 1 | 6 | page paths and links |
| `first-impressions` | `checks/first-impressions.ts` | 345 | 1 | 17 | template text, file presence, mobile config files |

That is 114 finding and checklist ids in total. The live scan has 13 more.

### 2.4 Shared helpers

- **`src/detect.ts`:** `detectAuth()`, `detectDatabase()`, `detectPayments()`, `detectCookieAnalytics()`, `detectEmailProviders()` and `AUTH_CHECK_RE`, the shared list of sign-in calls.
- **`src/checks/common.ts`:** the `appCode`, `serverCode(ctx)` and `clientCode(ctx)` file filters, `isRouteLike`, and location formatting.
- **`src/comments.ts`:** `stripComments()` per language (C-like, `#`, HTML and SQL; Vue, Svelte and Astro get HTML first, then C-like).
- **`src/routes.ts`:**
  - `handlersOf()` finds exported `GET`/`POST`/... and default-exported handlers.
  - `urlPathOf()` turns Next.js `app/` and `pages/api/` paths into URLs.
  - `importsOf()`, `resolveImport()` and `reach()` follow local imports up to two levels.
  - `evidenceOf()` and `authIsUsed()` look for sign-in evidence.
  - `matcherToRegExp()` and `matcherCovers()` handle Next.js middleware matchers.
- **`src/access.ts`:** `findUnits()` returns `Unit` records with `{ kind: action | route | express | trpc | python, method, urlPath, params, text, authOutside, adminOnly, paramsFromCaller, reachedCode, shared }`.

There are three different ways to find endpoints today:

| Used by | How | What it sees |
|---|---|---|
| `access` | `findUnits()` | Server Actions (whole-file and inline), Next.js route handlers (via `handlersOf()`), Express-style `app`/`router` calls with inline handlers, tRPC procedures, FastAPI, Flask and Django views |
| `costs` | `handlersOf()`, with a whole-file check for every other route-like file | Next.js-style exported handlers. Everything else gets one verdict per file |
| `payments` | `isRouteLike()` plus a body-read regex | Whole files |
| `isWebApp` | `isRouteLike()` | A file-level regex |

### 2.5 After the checks (`runDoctor()`)

1. Checks run in `CHECKS` order. A check that throws becomes "not applicable: This check crashed".
2. With `--history`, `secret-in-history` findings are added to `secrets`.
3. With `onlyFiles` (`--changed`, `--staged`, the hooks), only findings in those files are kept, and the `passed` and `manual` lists are dropped.
4. Inline `launch-doctor-ignore` comments are applied. With `--config-from`, comments on lines changed since that ref are not trusted.
5. Ids from `.launchdoctorignore` are removed.
6. Each category is scored and every finding gets a fingerprint.
7. The overall grade and report are assembled, then the baseline marks known findings.

**Grading (`src/grade.ts`):**

- A category scores 100 minus 50 per critical and 15 per warning. Any critical caps it at 39; without one it never goes below 40.
- The overall score is the weighted average of the categories that ran. Any critical caps it at 39 and any warning at 89.
- A is 90 or more, B 75, C 60, D 40. Baseline findings count toward the grade but not toward `--ci`.

**Fingerprint (`src/baseline.ts:26`):** `<id>|<file>|<first 16 hex of sha256(trimmed text of the finding's line)>`. When the finding has no line, or the line is empty, the **title** is hashed instead.

### 2.6 Outputs

- **Terminal:** `src/report.ts`. **`LAUNCH_FIXES.md`:** `src/fixes.ts`. **`--json`:** the `Report` object as it is.
- **SARIF (`src/sarif.ts`):** one rule per finding id seen. There is no `helpUri` and no `partialFingerprints`, and a finding without a location points at a fallback file, line 1.
- **GitHub Actions:** the job summary (`src/summary.ts`) and the step outputs (`writeStepOutputs()` in `src/cli.ts`).
- **Pull request comments (`src/github.ts`):** an inline comment is posted once per fingerprint.
- **MCP:** text plus `structuredContent`.
- **Exit codes:** 0 when the scan finishes, 1 with `--ci` and new findings at or above `--fail-on`, 2 for a usage error or a crash.

### 2.7 Size and speed today

Measured on 1 December 2026 on the maintainer's Windows machine with Node 24.19.

- **Code:** 9,301 lines in 36 files in `src/`. A small lexer counts about 535 regexes (505 literals and 30 `new RegExp`), about 450 of them in detection code (everything except `live.ts` and the output modules). The count is approximate.
- **Tests:** 295 `node:test` tests in 23 files.
- **npm package:** 159 KB packed, 520 KB unpacked, 76 files.
- **Corpus:** 50 apps with 254 findings in the snapshot (16 critical). `node scripts/corpus.mjs diff --check` on `main` reports no differences. Scanning all 50 apps in one process took 19.6 s: between 150 ms and 2.4 s per app, the slowest being documenso (275 MB).
- **CLI wall time:**
  - A bare `node` process takes about **0.59 s** to start on this machine, and loading Launch Doctor's modules adds about 0.06 s.
  - A full scan of this repository (57 files) takes 0.84 s, and `--staged` 0.99 s (it starts more git processes).
  - taxonomy takes 0.87 s and documenso 2.0 s.
  - So on this machine Node's own start-up is most of a hook's time today.
- **From the paused stress test** (branch `stress-test`, not committed):
  - `--staged` with one changed file in a 20,000-file project took about 3.9 s, because the whole project is still read and analysed.
  - 1,000 files of about 1 MB used about 2 GB of memory.

## 3. Weak points that cause false alarms and misses

I reproduced every item below on `main` (`365fc3c`) with a throwaway project of a few files, unless it says "from reading the code". The probes are not part of the repository. Each one becomes a regression fixture in the phase that fixes it.

### 3.1 Text is not code: strings, comments and regex literals

| Example | What happens today | Kind |
|---|---|---|
| A help text in a multi-line template literal shows `import OpenAI from 'openai'`. | It counts as a real import, because `insideString()` only looks at the current line (`project.ts:201`, `project.ts:738`). In a project with no AI at all, the costs category applies and reports `no-rate-limit`. | False alarm |
| `const SPLIT = /'/g;` is followed on the same line by a commented-out `getServerSession()` and `throw`. | The comment stripper reads the quote in the regex as the start of a string, so the comment survives (`comments.ts:24`). The commented-out code then counts as a sign-in check, and an unprotected AI route is not reported. Without the regex, the same route is reported. | Miss |
| Python docstrings, SQL strings and `$$` function bodies. | From reading the code: triple quotes and dollar quoting are not understood, so quotes inside a docstring confuse the scanner. SQL is cut into statements at every `;` (`sql.split(';')`, and policy patterns that stop at the first `;`), so a `;` inside a string or a function body cuts a statement in two. | Both |
| Handler bodies. | From reading the code: bracket matching skips strings but not regex literals, JSX text (`Don't`) or `${}` inside template literals, so a body can end early or run on. Three copies of the string scanner exist (`comments.ts`, `routes.ts`, `access.ts`) and they behave differently: only the first stops a plain string at the end of the line. SQL comments are stripped three different ways (`comments.ts`, `checks/database.ts`, `checks/supabase-storage.ts`). | Both |

### 3.2 Names instead of behaviour: "is this endpoint protected?"

| Example | What happens today | Kind |
|---|---|---|
| `import { getServerSession } from 'next-auth'` at the top of a route file, never called. Inside the AI handler: `try { body = await req.json() } catch { throw new Error('bad json') }`. | The route counts as checking who is calling, and `ai-endpoint-no-auth` is not reported. The sign-in pattern and the "rejects" pattern (`throw`, `401`, `redirect(`) are tested independently on the handler plus the whole module, import lines included (`routes.ts:211`, `routes.ts:228`). Calling `getServerSession()` and never checking the result is also accepted. Without the import, or without the `throw`, the route is reported. **The import-only case is fixed in 0.4.0** (import lines no longer count); a call whose result is never checked waits for R5. | Miss |
| A Server Action named `subscribers_delete`. | `subscribe\w*` in the public-flow name list matched it, so it was exempt as a public form (`checks/access.ts:388`). PR #12 (merged on 1 December 2026) fixed this case, still with a name list. | Miss |
| A hand-written rate limiter. | From reading the code: any identifier like `rate_limit` plus any `429` in the same file counts (`hasCustomLimiter()`, `checks/costs.ts:70`), whether or not the handler runs it. | Miss |
| Webhook signature checks. | From reading the code: a webhook route is "verified" when its file mentions `constructEvent` anywhere, or calls any exported function of a non-route file that does (`checks/payments.ts:58`, `checks/payments.ts:264`). | Miss |

### 3.3 Where code runs (`isClient()`, `project.ts:645`)

"Browser" is decided per file, from a `'use client'` directive in the first 400 characters, the folder, and a few framework rules. There is no module graph.

| Example | What happens today | Kind |
|---|---|---|
| `lib/pay.ts` holds a Stripe test key and is imported only by a `'use client'` page. Next.js bundles it into the browser JavaScript. | It is treated as server code, so the key is a warning instead of a critical "sent to every visitor's browser". | Miss (severity) |
| `src/routes/+page.svelte` in a SvelteKit app, or `pages/index.vue` in a Nuxt app, imports the OpenAI SDK. | Components are treated as server code (only Vite single-page apps get the `src/` rule), so `ai-in-browser` is not reported. | Miss |
| A Pages Router page calls OpenAI inside `getServerSideProps`. Next.js removes that function and its imports from the browser bundle. | Every non-API file under `pages/` counts as browser code, so a critical `ai-in-browser` is reported. | False alarm |

### 3.4 Imports and endpoints that aren't followed

| Example | What happens today | Kind |
|---|---|---|
| `import { ask } from '../lib/ai.js'` for `lib/ai.ts` (the usual TypeScript ESM style). | It doesn't resolve, because extensions are added to the whole specifier (`routes.ts:115`). The handler seems to reach nothing. | Both |
| A barrel file `lib/index.ts` with `export * from './ai'`. | It isn't followed: only `import` and `require` are read. Neither are `import()`, tsconfig/jsconfig `paths` and `baseUrl` (only `@/` and `~/` are guessed, as `src/` or the root), or `.vue` and `.svelte` imports. The depth is fixed at 2. | Both |
| `export { handler as GET, handler as POST }` (the NextAuth style). | It isn't seen as a handler. Costs falls back to its whole-file check, and access doesn't check the file at all. | Both |
| `export const GET = handler;` | The handler body becomes the next function found anywhere below it in the file (`routes.ts:61`). That unrelated function's sign-in check counts for `GET`. | Miss |
| An Express handler defined in another file and registered by name. | It is followed (same file, imported, `require().name`, members, barrel files), and one that cannot be followed is listed as not checked. Remaining gaps are in [limits.md](limits.md): class controllers, `router.route()` chains, Fastify plugins. | Partly covered |
| `app.post('/api/notes', ...)` registered before `app.use(requireAuth)`. | It counts as protected (`access.ts:238` ignores the order), but Express never runs that middleware for the route. The unprotected write is not reported. **Fixed in 0.4.0** for routes and `app.use` in the same file; across files it waits for R2. | Miss |
| A Next.js matcher `'/api/admin/:path*'` and the route `/api/admin`. | It becomes `^/api/admin/.*$`, which doesn't match, while Next.js matches it (`:path*` means zero or more segments). Matcher objects (`{ source, has, missing }`) aren't read either. | False alarm |

### 3.5 SQL and security rules

| Example | What happens today | Kind |
|---|---|---|
| Migration 001 creates `policy "open" ... using (true)`, and migration 002 runs `drop policy "open" on notes`. | Critical `supabase-open-policy` is still reported, because `drop policy` and `alter policy` are ignored. | False alarm |
| `for update to authenticated using (auth.uid() is not null)`, or `for select using (auth.role() = 'authenticated')`. | Only `(true)` counts as open, so policies that give every signed-in user every row are not reported. | Miss |
| A view, or a `security definer` function. | From reading the code: neither is looked at, although both can skip Row Level Security. | Miss |
| Firebase `allow read, write: if request.auth != null;` on `/{document=**}`. | Every signed-in user can read and change everything, but nothing is reported, and the report says "Firebase security rules are not wide open". | Miss |

### 3.6 Speed and robustness (from the paused stress test)

- `IMPORT_RE` (`^\s*import\s+` with the `m` flag) is quadratic on long runs of newlines: 20,000 newlines take about 2 s, and a 100 KB file of newlines hangs the scan.
- `matchesGitignore()` re-parses every ignore line for every path, so a 100,000-line `.launchdoctorignore` ran past 120 s.
- `--staged` reads and analyses the whole project: 3.9 s for one file out of 20,000.
- There is no cap on total bytes read: 1,000 files of 1 MB used about 2 GB.

The stress test also found problems outside the engine: escape sequences from file contents reaching the terminal, very long PR comments, and torn reads of the baseline file. They are not part of this design.

## 4. What must not change

| Item | What exactly | Consequence for the migration |
|---|---|---|
| Finding and checklist ids | The 114 ids in `CHECKS[].ids`, and the 13 live ids | The registry keeps the `ids` lists; no id is renamed or dropped. |
| Baseline fingerprint | Its format, and its inputs: id, file, and the trimmed line text, or the title when there is no line | A migrated rule must report the **same file**, on a line with the **same text**. A finding without a line must keep a **byte-identical title**. Moving a finding to a better line breaks users' baselines, so it is a breaking change and needs your approval. |
| Caps and grouping | They change finding counts, and so grades. For example: at most 10 hard-coded key findings and 5 public-variable findings; 3 per Supabase policy kind; 5 per access id; `ai-endpoint-no-auth` at most 3 whole-file plus 3 per-handler findings; Server Actions grouped per file; one ownership finding per handler. | Each rule declares its cap and grouping. |
| Order of findings within a category | The terminal, `LAUNCH_FIXES.md`, `--json` and some tests show them in that order. | Rules run in today's order. |
| Exit codes, flags, hook protocol, MCP tools | 0/1/2; every flag; Claude exit 2 and Cursor's `followup_message`; tool names and argument schemas | Unchanged. New subcommands and tools only. |
| Library API | What `src/index.ts` exports: `runDoctor()`, `ProjectContext` and its public methods, `renderReport()`, `renderFixes()`, `renderPrComment()`, `postPrFeedback()`, `prContextFromEnv()`, `CHECKS`, `CATEGORY_IDS()`, `isInlineIgnored()` and the types | Names, signatures and return types stay through 0.5.0. The README documents this API as **experimental**, which means it can change after 0.5.0 with notice in the changelog. `CHECKS` stays a `Check[]`, now derived from the registry. `ProjectContext` keeps every public method (`find()`, `findCode()`, `codeOf()`, `isClient()`, `uses()`...) even once no rule uses them. Answers may get more accurate (for example `isClient()`); each such change is listed in the changelog. |
| `--json` | Report field names, types and meaning | New fields only (`schemaVersion` in R7, later a finding `ref`). |
| Grading | The formula, weights and categories | Unchanged. Per-rule severity overrides (R7) are the user's own config. |
| Network and determinism | Folder scans make only the email DNS lookups. No telemetry. Same input, same output. | No model, no new requests. |
| Package | One package, no runtime dependencies | A bundled parser only with your approval, named in the README. |

## 5. Proposed design

### 5.1 Overview

```mermaid
flowchart LR
    Reader["Reader: walk, git, ignores, packages"] --> Parse["Parse layer: one parse per file"]
    Parse --> Facts["File facts (cached by content hash)"]
    Reader --> Raw["Raw text"]
    Raw --> Secrets["Secret scanner (regexes, as today)"]
    Facts --> Model["Project model"]
    Adapters["Framework adapters"] --> Model
    Secrets --> Model
    Model --> Rules["Rule engine: rules grouped in the 9 categories"]
    Rules --> Output["CheckOutput per category"]
    Output --> Same["Unchanged: inline ignores, .launchdoctorignore, scoring, fingerprints, baseline, every output"]
```

**The key decision:** the rule engine produces the same `CheckOutput` objects as today's checks. Everything after the checks in `runDoctor()` stays untouched: ignores, baseline, grading, terminal, `LAUNCH_FIXES.md`, `--json`, SARIF, PR comments, MCP and hooks. The migration can then change only which findings are produced, and that is exactly what the corpus gate measures.

### 5.2 Reader

`ProjectContext` keeps reading the project: the walk, file limits, `.launchdoctorignore`, git helpers and packages. It becomes the model's input instead of the checks' toolbox.

Fixes that belong here come in later phases, each in its own commit:

- compile `.launchdoctorignore` once instead of once per path (R6);
- a stat cache for `--staged` (R6);
- a cap on total bytes read. It is **not** an R6 item: it ships in 0.4.0 on the current engine (section 9), and R6 only keeps it. It changes which files are read in very large projects, so the report says when it was hit, as it does today for the 20,000-file limit.

### 5.3 Parse layer (`src/parse/`)

**One interface.** `parseFile(file) -> FileFacts`, with one implementation per language family. Only `src/parse/` knows which parser is used, and rules never see a syntax tree. That way the parser can be replaced (or two can be used), facts can be cached as plain JSON, and memory stays flat, because each tree is dropped as soon as its facts are taken.

**Languages:**

- JavaScript and TypeScript (`.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`, `.mts`, `.cts`).
- The script blocks of `.vue`, `.svelte` and `.astro` files, and inline `<script>` in `.html`. These are extracted with all other text blanked out, so offsets and line numbers stay those of the original file (the trick `comments.ts` already uses).
- Python and SQL.
- Small dedicated readers for formats that don't need a general parser:
  - JSON: `package.json`, `app.json`, `appwrite.json`, `database.rules.json`;
  - the TOML subset in `supabase/config.toml` and `pyproject.toml`;
  - Firebase `.rules` files (match blocks and allow conditions);
  - `.env` files.

**Broken files.** A parse with errors keeps what the parser recovered (status `recovered`). A parse that fails (status `failed`) falls back to today's text helpers for that file, so a half-written file is never silently skipped. The model counts failed files, and the corpus shows how often this happens.

**Limits.** Per-file size (1 MB, as today), nesting depth and time per file, with the text fallback when a limit is hit. SECURITY.md counts a hang as a security bug, and scanned folders may be hostile.

**Offsets.** Launch Doctor works in UTF-16 string positions, while some parsers (tree-sitter, oxc) report UTF-8 byte offsets. Facts convert them, and line numbers must equal today's `lineOf()`.

**File facts:**

| Field | Content | Used for |
|---|---|---|
| language, parse status | `ok`, `recovered`, `failed`, `skipped` | fallback, `model --json` |
| directives | `'use client'`, `'use server'` (file or function level), `import 'server-only'` | where code runs, Server Actions |
| imports, exports | specifier, imported and local names, kind (static, dynamic, `require`, re-export, type-only), position | module graph |
| functions | name, span, parameters (names, destructuring, type names, defaults), async, exported name, decorators (Python), parent function | endpoints, guards, helpers |
| calls | callee path (`stripe.webhooks.constructEvent`, `prisma.note.update`), enclosing function, argument shapes (object keys, literal strings and numbers, identifiers, spreads), position | most rules |
| exits | per function: conditions that test a value, and the exits under them (`return` with a status, `throw`, `redirect()`, `notFound()`, `abort(401)`, `raise HTTPException`) | "a guard that really rejects" |
| environment reads | `process.env.X`, `import.meta.env.X`, `Deno.env.get('X')`, `os.environ['X']`, `os.getenv('X')` | environment model |
| literals of interest | route paths, URLs of known providers, SQL in tagged templates and `.query('...')` | endpoints, data access |
| comment and string ranges | positions only | inline ignores, text fallback |

Facts hold no full string values beyond the kinds listed above. That keeps secrets out of the cache.

### 5.4 Project model (`src/model/`)

The model is built once per scan from the facts and the reader's output:

```ts
interface ProjectModel {
  files: Map<string, ModelFile>; // language, parse status, runsIn and the reason, facts
  graph: ModuleGraph; // resolved local edges, re-exports, unresolved specifiers
  endpoints: Endpoint[];
  middleware: Middleware[];
  env: { reads: EnvRead[]; defs: EnvDef[] };
  data: DataModel; // tables, RLS, policies, buckets, functions, views, Firebase rules, Appwrite, Convex
  integrations: Integration[]; // provider, kind, evidence (replaces detect.ts)
  secrets: SecretCandidate[]; // from the regex scanner
  flags: { isWebApp: boolean; isSpa: boolean; isMobileApp: boolean };
}
```

**Where each file runs** (`browser`, `server`, `both`, `test` or `unknown`) is always given with the reason. The target rules:

- A `'use client'` file, and every local module it imports (directly or not), runs in the browser, unless that module imports `server-only`. Reason: "imported by `app/checkout/page.tsx`, a client component".
- Next.js app router files without `'use client'`, `route.ts`, `middleware.ts`/`proxy.ts` and `'use server'` files run on the server.
- Pages Router pages run in both places. The bodies of `getServerSideProps`, `getStaticProps` and `getStaticPaths`, and imports used only there, run on the server.
- In a Vite single-page app, modules reachable from the `index.html` scripts run in the browser. Server folders work as they do today.
- Expo and React Native app code ships inside the app, as today.
- Python, Ruby, PHP and Go run on the server. Tests, stories and fixtures are `test`.

**R2 reproduces today's answers first**, so no check changes in R2. Each better answer (the three rows of 3.3, for example) lands in the category migration that uses it, as a classified corpus difference.

**Module graph.** Imports resolve in this order:

1. relative paths;
2. tsconfig and jsconfig `paths` and `baseUrl`, following `extends` and using the nearest config in monorepos;
3. today's `@/` and `~/` guesses, as a fallback.

Resolution maps `.js` to `.ts`/`.tsx` and `.mjs` to `.mts`, finds index files, and handles `.vue`, `.svelte` and `.astro`. Re-exports are followed, and `import('./x')` with a literal path is a weak edge. A local-looking specifier that doesn't resolve is recorded, so a rule can say it could not see something instead of assuming it isn't there.

**Endpoints:**

```ts
interface Endpoint {
  id: string; // stable: kind + file + handler name or method + path
  kind: EndpointKind; // see the adapters in 5.5
  method: string; // GET, POST... or ANY
  urlPath: string | null;
  file: string;
  line: number;
  handler: FunctionRef; // may be in another file (Express handlers registered by name)
  inputs: Input[]; // body, json(), formData(), params, query, searchParams, action and procedure arguments, Python view parameters
  guards: Guard[];
  rateLimits: Evidence[];
  dataAccess: DataAccess[]; // ORM, SQL, Supabase, Firebase: table or model, read or write, filters and where their values come from
  paidCalls: PaidCall[]; // AI, SMS: provider and call
  returns: ReturnShape[]; // status codes, redirects, JSON bodies
  reaches: string[]; // local files reached (bounded)
}

interface Guard {
  kind: 'session' | 'wrapper' | 'middleware' | 'decorator' | 'dependency' | 'procedure' | 'signature' | 'capability' | 'admin';
  rejects: 'yes' | 'no' | 'unknown';
  byNameOnly: boolean; // true when only the name says it is a guard (today's level of evidence)
  evidence: Location;
}
```

A guard **really rejects** when one of these holds:

- A sign-in call's result is tested, and the failing branch exits: `return` 401 or 403, `throw`, `redirect()`, `notFound()`, `unauthorized()`, `abort(401)` or `raise HTTPException(401)`. This can happen in the handler or in a local helper it calls (one hop; R5 goes further).
- It is a construct that rejects by itself: Clerk's `auth.protect()`, or a known wrapper, middleware, decorator, dependency or procedure. Local ones count when their own code rejects.

Evidence based only on names (today's level) is kept as `byNameOnly`, and each rule decides whether that is enough. This is also where `confidence` comes from.

**Middleware:**

- **Next.js (`middleware.ts`, `proxy.ts`):** matchers with real path-to-regexp meaning (strings, arrays, and objects with `has`/`missing`, which give a "conditional" answer). The model also records what the middleware does (blocks signed-out users, only refreshes the session, rate limits) and whether protection is limited to some routes (`createRouteMatcher`, `if (isProtectedRoute(req))`).
- **Express:** `app.use([path,] mw)` in registration order, across files through the graph (a router mounted at a prefix).
- **Python:** FastAPI `include_router` dependencies, Django `LoginRequiredMiddleware`, Flask `before_request`.

**Environment.** Reads record where they happen and whether that code runs in the browser. Definitions come from `.env*`, `.env.example` and other templates, `vercel.json`, `netlify.toml`, docker-compose `environment`, `app.json` `extra` and `wrangler.toml` `vars`. The public prefixes (`NEXT_PUBLIC_`, `VITE_`, `REACT_APP_`, `EXPO_PUBLIC_`, `NUXT_PUBLIC_`, `GATSBY_`, `PUBLIC_`) are defined in one place.

**Data:**

- **SQL migrations** are read in path order as a sequence of statements:
  - `create`, `drop` and `alter table` (schema-qualified and quoted names);
  - `enable`, `disable` and `force row level security`;
  - `create`, `alter` and `drop policy` (name, table, command, roles, permissive or restrictive, `using`, `with check`);
  - `create [or replace] function ... security definer`, and views (`security_invoker`);
  - `storage.buckets` inserts and updates.

  The model keeps the final state and the statement that produced it, so a dropped policy is gone and a later `disable` wins.
- **Policy conditions** are parsed into small expressions and classified:
  - open: `true`, `1 = 1`;
  - any signed-in user: `auth.uid() is not null`, `auth.role() = 'authenticated'`, `(select auth.uid()) is not null`;
  - owner-scoped: `auth.uid() = user_id`;
  - bucket-only;
  - unknown.
- **Other sources:** Prisma models, Firebase rules (match paths and allow conditions), Appwrite permissions (code and `appwrite.json`), Convex functions (public or internal), and storage buckets from `config.toml` and `createBucket()`.

**Integrations.** Each detected provider (payments, AI, email, auth, database, monitoring, analytics) comes with its evidence: a dependency, an import, a URL or an environment variable. This replaces `detect.ts`.

**Secret candidates.** The existing regex patterns run on raw text, as today: the 19 key patterns, Clerk and Stripe told apart, database URLs, `service_role` JWTs and public variable names. The model adds context:

- where the file runs;
- whether it is a real or an example env file;
- whether git tracks or ignores it;
- whether it is under tests or docs;
- the variable or key the value is assigned to.

The model keeps only the masked value and a hash, never the full token.

**`launch-doctor model --json`** (debug, documented as unstable) prints the model: endpoints with guards and inputs, where each file runs and why, unresolved imports, and parse failures. It is not covered by the report schema.

### 5.5 Framework adapters

Adapters fill in the endpoints and add hints about where code runs. The first set matches what the current code already handles. That is more than R2's list in the plan: today's `access` and `database` categories also handle Server Actions, tRPC, FastAPI, Django and Convex, and leaving them out would make those migrations miss real findings. The review approved including them in R2. No new frameworks in 0.5.0.

In R2 each adapter reproduces today's answers. The improvements in the last column change findings, so each lands in the category migration that needs it, as a classified corpus difference.

| Adapter | Today's equivalent | What R2 reproduces | Improvements later (R4) |
|---|---|---|---|
| `next-app` | `handlersOf()`, `urlPathOf()` | Exported `GET`/`POST`/... functions and consts in `app/**/route.*`; the URL from the folder (route groups, `[id]`, `[...slug]`) | `export { h as GET }`; `export const GET = h` without borrowing the next function's body |
| `next-pages-api` | `handlersOf()` (`DEFAULT`) | `pages/api/**` default exports, method `ANY` | The method, from `req.method` branches |
| `next-server-actions` | `serverActions()` | Every exported async function of a `'use server'` file, and inline actions | None planned |
| `next-middleware` | `MIDDLEWARE_BLOCKS`, `matcherEntries()` | Today's matcher reading | path-to-regexp meaning, matcher objects, protection limited to some routes |
| `express-style` | `expressRoutes()`, `authMounts()` | `express`, `Router()` and Hono-style `app.get/post/...` with inline handlers or handlers by name | `app.use` order. Not covered: class controllers, `router.route()` chains, Fastify plugins, routers not named `app`, `router`, `routes` or `*Router`. Handlers by name and routers mounted from another file (with prefix and sign-in) are followed in `src/express.ts` |
| `trpc` | `trpcProcedures()` | `.query()` and `.mutation()` procedures and their builder names | Local procedure builders checked for a real rejection |
| `supabase-edge` | `isRouteLike()` only | `supabase/functions/*/index.ts` with `Deno.serve` or `serve`, as whole files | Per-handler analysis |
| `convex` | Regexes in `database.ts` | `mutation` and `action` versus the `internal*` variants | None planned |
| `fastapi`, `flask`, `django` | `pythonViews()` | Decorators, `Depends`/`Security`, router dependencies, `views.py` functions | Django `urls.py` |
| `vite-spa`, `expo`, `react-native` | `isSpa`, `isMobileFile()` | No endpoints; where code runs, as today | Modules reachable from `index.html` |

### 5.6 Rule engine (`src/rules/`)

```ts
interface Rule<D> {
  id: string; // an existing finding or checklist id
  category: CategoryId;
  kind: 'finding' | 'checklist';
  severity: Severity; // the default; a result may change it as today (browser code -> critical)
  confidence: 'high' | 'medium' | 'low';
  tags: string[]; // CWE and OWASP where they apply
  scope: 'file' | 'project'; // file: results in a file depend only on that file and model summaries
  limit?: number; // today's caps
  appliesTo?(m: ProjectModel): boolean;
  check(m: ProjectModel): Result<D>[]; // data for the messages, location, evidence files, subject (5.10)
  title(d: D): string; // ported word for word from today's code
  why(d: D): string;
  fixPrompt(d: D): string;
}

interface Category {
  id: string;
  name: string;
  weight: number;
  applicable(m: ProjectModel): { applicable: boolean; note?: string };
  rules: Rule<unknown>[];
  passed(m: ProjectModel, results: Result<unknown>[]): string[];
}
```

- **Registry.** `src/rules/index.ts` lists the categories in today's order. `CHECKS` becomes a thin adapter that turns each category into a `Check`, so `runDoctor()`, `--only`, `--skip` and the `ids` lists keep working. While a category hasn't migrated yet, its entry wraps today's `Check.run()`.
- **Messages.** They stay functions, so the text is byte-identical. The titles of findings without a line are fingerprint inputs.
- **Evidence.** Results record the files and positions they used, for `verify` (R8) and for code snippets.
- **Confidence.** Every migrated rule starts with the confidence that keeps today's behaviour (reported and counted). How low-confidence results should be shown ("check this" items) is proposed in R3 and waits for your decision; nothing changes before that.
- **Docs.** `docs/rules/<id>.md` is generated from rule metadata and fixtures. A test fails when a rule has no docs, no positive fixture or no negative fixture, or when the generated docs are out of date.
  - **Fixtures** are small file trees in `test/fixtures/rules/<id>/positive/` and `negative/`. Key-shaped values are placeholders filled in at test time, because CONTRIBUTING.md forbids committing real-looking keys.
  - **Scale:** with 114 ids that means 114 docs pages and at least 228 fixtures. Many can come from scenarios the existing tests already build.
- **SARIF (R3).**
  - `helpUri` points to `docs/rules/<id>.md` at the release tag.
  - CWE tags use GitHub's format (`external/cwe/cwe-798`).
  - `partialFingerprints` are set to `{ "launchDoctor/v1": <fingerprint> }`, so code scanning tracks one alert across runs and line moves instead of showing duplicates.
  - The baseline fingerprint stays as it is.

### 5.7 Tracking user input (R5, engine only)

Within a function, plus one hop through local helpers:

- **Sources:**
  - the request body, `json()`, `formData()`, params, query and `searchParams`;
  - Server Action and tRPC inputs;
  - FastAPI, Flask and Django parameters.
- **Propagation:** assignments, destructuring, template literals, string concatenation, object spread and simple wrappers (`String()`, `.trim()`).
- **Sinks:**
  - raw SQL: `sql.raw`, `$queryRawUnsafe`, `` .query(`...${x}`) ``, `cursor.execute(f"...")`;
  - HTML: `innerHTML`, `dangerouslySetInnerHTML`, `v-html`, `{@html}`;
  - `redirect(x)` and `res.redirect(x)`;
  - `eval` and `new Function`;
  - `fetch`, `axios` or `got` to a URL from the request (SSRF);
  - text sent as the system prompt of an AI call that has tools.
- **Cut-offs:** validators and sanitisers end a flow: a zod `parse` with a schema, a URL allowlist check, parameterised queries, DOMPurify.

The output is a list of flows, each with its source, sink and path. Expression-level facts are only computed for functions that contain a sink. The rules that use this engine come in later feature phases.

### 5.8 Cache (R6)

- **What.** File facts, keyed by `sha256(content)` plus the tool version, the facts schema version and the parser version. The model itself is rebuilt from cached facts on every run, which is cheap.
- **Where (decided in the review).** Outside the scanned folder, in the user's cache directory, with one folder per project named after a hash of the project's real path (symlinks resolved, so a link can't make two names share or hijack a folder):
  - Windows: `%LOCALAPPDATA%\launch-doctor\cache\`;
  - macOS: `~/Library/Caches/launch-doctor/`;
  - Linux: `$XDG_CACHE_HOME/launch-doctor/`, by default `~/.cache/launch-doctor/`.

  Nothing is written inside the project, and the scanned project can't plant cache entries, so entries are not signed. The folder is safe to delete, and it has a size cap that prunes the least recently used projects first.
- **Off in CI.** The cache is off when the `CI` environment variable is set (GitHub Actions and most CI services set it) and with `--config-from`, so the GitHub Action never uses it. It is not tied to the `--ci` flag, because the pre-commit hook passes `--ci` and is where the cache helps most. `"cache": false` in the config (R7) turns it off too.
- **No secrets.** Facts hold no string values beyond the kinds in 5.3. Secret candidates are recomputed from raw text on every run: the changed files in `--staged`, every file in a full scan.
- **`--staged` speed.** A stat check (path, size, mtime, like git's index) avoids even reading unchanged files. File-scoped rules run only on the changed files, and project-scoped rules run on the cached model. That is the plan for the 1.5 s budget.
- **A cache miss is always safe:** a missing, unreadable or outdated entry just means the file is parsed again. SECURITY.md's list of places Launch Doctor writes to gains the cache folder in R6.
- **Worker threads** only if R6's measurements show a clear win: each worker has a start-up cost, and a WASM parser has to be loaded again in every worker.
- **Budgets,** measured on the stress-test projects and documented in R6:
  - `--staged` with one changed file under 1.5 s with a warm cache;
  - a full scan of a typical app under 3 s.

  On this machine Node alone takes about 0.6 s to start, which leaves about 0.9 s for the scan in a hook.

### 5.9 Config (R7)

The config goes in `launchdoctor.config.json` or under a `"launchDoctor"` key in `package.json`. Having both is an error with a clear message.

```json
{
  "$schema": "<published schema URL>",
  "ignore": { "ids": ["no-error-tracking"], "paths": ["legacy/**"] },
  "rules": { "no-rate-limit": { "severity": "critical" } },
  "preset": "default",
  "cache": true
}
```

- **Ignores** are merged with `.launchdoctorignore` (the union of both). The baseline works as today.
- **Severity overrides** apply after the rules and before scoring. The formula itself doesn't change.
- **`--config-from`** reads the config, including the `package.json` key, from the ref, as it does for the ignore file today, so a pull request can't lower its own severities.
- **JSON Schemas** are published for the config and for `--json` (with a new `schemaVersion` field), and a test validates the report against its schema. That needs either a dev-only validator, which needs your approval, or a small validator for the subset we use, kept in `test/`.

### 5.10 Verify (R8)

**The command.** `launch-doctor verify <ref>` takes a finding id or a fingerprint.

- A fingerprint contains `|`, which shells read as a pipe, so it has to be quoted. The review chose a short ref printed next to each finding: `<id>:<first 12 hex of sha256(fingerprint)>`. It is shell-safe, and it is added to `--json` as `ref`. A quoted full fingerprint is accepted too.
- It reruns only the rules that produce that id, on the files in the finding's evidence (the handler, the modules it reaches, middleware, migrations). The rest of the model comes from the cache.

**Gone or still there?** A fix usually edits the very line the fingerprint hashes, so the fingerprint alone can't tell whether the problem is gone. Each rule therefore defines a **subject**:

- an endpoint id;
- a table plus a policy name;
- a variable name;
- a masked key plus its file;
- the project, for project-wide findings.

The finding is still there when the rerun produces a result with the same id and subject. Exit codes are 0 when it's gone, 1 when it's still there, and 2 for an unknown ref or a usage error, each with a one-line explanation.

**Fix prompts** include a few lines around the finding (secrets masked with the same patterns, long lines cut, nothing from real `.env` files except variable names). They end with `then run: npx launch-doctor verify <ref>`.

**MCP** gets `list_findings`, `get_fix` (prompt plus snippet) and `verify_fix`. The existing tools stay as they are. Separately, the existing tools set only three of the four MCP tool hints (`destructiveHint` is missing), which is worth a small fix of its own.

Launch Doctor never fixes code itself.

## 6. Migration plan

### 6.1 Phases

| Phase | Delivers | Changes findings? | Gate |
|---|---|---|---|
| R0 | This document | No | Your review |
| R1 | Parser benchmarks and a recommendation, written into this document | No | Your decision (and approval of anything bundled) |
| R2 | `src/model/`, adapters at today's level, workspace detection for monorepos (Turborepo, pnpm, npm and yarn workspaces; each app with its own stack), `model --json`, model tests | No | `corpus diff --check` clean |
| R3 | Rule engine and registry (unmigrated categories wrapped), rule docs, SARIF additions, a confidence proposal | No | `corpus diff --check` clean; SARIF gains fields only |
| R4 | One category per PR: costs, access, payments, database (with storage), secrets, email, then monitoring, legal and first impressions | Yes | Every corpus difference classified; none added or missed |
| R5 | Input tracking engine with tests | No | `corpus diff --check` clean |
| R6 | Cache, speed, budgets | No | Clean corpus; numbers against the budgets |
| R7 | Config file, report and config schemas | No (unless a config is used) | Clean corpus; schema test |
| R8 | `verify`, snippets in fix prompts, MCP tools | Prompt text gains a snippet and a verify line | Clean corpus keys; prompt changes listed |

Note on R8: changing fix prompt text doesn't touch fingerprints (they hash the line or the title), but it does change `LAUNCH_FIXES.md`, `--json` and PR comments. That is expected and listed in the changelog.

### 6.2 Why this order

- **costs** goes first. It is small (274 lines) but needs the core of the model: endpoints, guards, rate limits, paid calls and where code runs. It is the cheapest real test of the design.
- **access** is the largest category and gains the most from endpoints, guards, inputs and data access.
- **payments** needs endpoints, raw-body reads and signature checks.
- **database**, including storage, needs the data model (SQL and rules files).
- **secrets** keeps its regexes and uses the model for where code runs and for context.
- **email** needs integrations and senders.
- **monitoring, legal and first impressions** are mostly file checks. Only what benefits moves, for example the localhost guards and default titles in layouts.

Old code is deleted as soon as nothing uses it:

- `routes.ts` after costs and access;
- `access.ts` after access;
- the `detect.ts` helpers after their last users (email, legal, first impressions);
- `comments.ts` too, unless a language without a parser (Ruby, PHP, Go) still needs it, or `ProjectContext.codeOf()` does (see below).

`ProjectContext` is part of the library API (section 4), so it stays, and every public method keeps working. Internally it becomes the reader plus the model, and methods like `find()`, `findCode()` and `isClient()` stay available even when no rule calls them any more.

### 6.3 Side by side

For each category, in one pull request:

1. The new rules go in behind an internal switch (`Options.engine`), not a CLI flag or an environment variable. Only tests and the corpus script use it. Once a category matches, its old code is deleted. If a temporary hidden flag is needed for debugging, it is removed before 0.5.0.
2. `node scripts/corpus.mjs compare <category>` (new) runs both engines on the 50 apps in one process. It prints every difference in findings, passed lines, checklist items, notes, and the text of each title, why and fix. The unit tests run on both engines.
3. Each difference is classified (6.4).
4. The switch flips, the snapshot is updated with `--update`, and the old code is deleted.

### 6.4 The corpus gate

**What `diff --check` compares today:** per app, the grade, the set of `severity id file:line` keys, and the checklist ids. It does not compare titles (the part after ` | `), why and fix texts, passed lines, notes or order.

**Proposal:** one small PR in R2, with no behaviour change, adds passed lines, category applicability and notes, and a hash of each finding's title, why and fix prompt to the snapshot. Then "same finding, different words" shows up too, which matters because titles are fingerprint inputs for findings without a line.

**Rules for every phase that touches detection:**

- Run `node scripts/corpus.mjs diff --check` and put the output in the PR.
- Give each difference one of four labels: **real problem found**, **false alarm removed**, **false alarm added**, or **real problem missed**. The last two block the merge.
- "Found" and "removed" need the line of code that proves them.

**Second gate.** The 50 apps can't judge everything (most are starters), so the unit tests are the second gate (295 today). They must pass unchanged on the new engine. A test that encodes an old false alarm changes only with the reason in the commit message.

### 6.5 Measuring along the way

Every phase PR reports:

- corpus wall time and the slowest app;
- `--staged` with one changed file on the stress-test 20,000-file project;
- CLI cold start;
- packed and unpacked package size.

## 7. Parser requirements (input for R1)

R1 measures these for `@babel/parser`, `oxc-parser`, `web-tree-sitter` (TypeScript, TSX, JavaScript, Python and SQL grammars as WASM) and `acorn` with TypeScript support:

- **Package size** once bundled, and whether it needs native binaries. It must work on Windows, macOS and Linux without compiling.
- **Cold start**, which matters for `--staged` in hooks, and parse speed on the 50 apps.
- **Coverage:** JS, TS, JSX/TSX, Vue/Svelte script blocks (the extraction is ours, so this is about the parser handling the extracted code), Python and SQL.
- **Behaviour on broken or half-written files.**

Points known before measuring:

- **Only tree-sitter parses Python and SQL;** the other three are JavaScript/TypeScript only. So R1 will most likely compare two combinations:
  - a JS/TS parser plus tree-sitter for Python and SQL;
  - a JS/TS parser plus small hand-written readers for Python and SQL.

  For SQL we need only a handful of Postgres statements (`create policy`, `alter table ... row level security`, `security definer` functions, storage bucket inserts and updates), and the community tree-sitter SQL grammars may not cover all of them.
- **oxc-parser** ships native binaries per platform. One cross-platform package would need its WASM build, so R1 checks size and the "no compiling" rule for both.
- **Bundling changes the build.** The build is plain `tsc` today, and the GitHub Action builds from source with `npm ci --ignore-scripts` and `npx tsc`. A bundler (esbuild or similar, a new dev dependency that needs your approval) changes both. R1 includes a build that works in the Action on all three operating systems and passes `scripts/check-package.mjs`.
- **The TypeScript compiler API** is not a candidate: the project builds with TypeScript 7 (the native compiler), and the older JavaScript compiler is several megabytes.
- **Cold-start budget.** Node itself takes about 0.6 s to start here, and the hook budget is 1.5 s, so the parser has to load lazily (only when a file needs parsing). With a warm cache, an unchanged file needs no parsing at all.

## 8. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Parity is harder than it looks: caps, grouping, exact lines, titles, order | Corpus noise, broken baselines | Messages ported word for word; line parity enforced by the corpus keys; the extended snapshot; `compare` per category |
| A finding moves to another line, or a title changes | Users' baselines stop matching, so CI starts failing after an upgrade | Treated as a breaking change that needs your approval; listed in the changelog |
| Parser too big or too slow to start | Hooks get slow, the package grows | R1 numbers before any decision; lazy loading; facts cache |
| Bundling breaks the Action or the npm package | Broken CI for users | R1 proves the build in CI on all three operating systems; `check-package.mjs` updated; the README names what is bundled |
| Hostile input (deep nesting, huge or pathological files) | Hangs or crashes, which SECURITY.md counts as security bugs | Size, depth and time limits, fallback to text mode, the stress harness's fuzzer |
| A stale or broken cache | Wrong findings | Entries keyed by content hash and versions; the cache lives outside the scanned folder, so the project can't plant entries; off in CI and with `--config-from` |
| Memory on large projects | Out of memory | Facts only; each syntax tree dropped after its file |
| An adapter silently doesn't recognise something | Misses that look like passes | Unresolved and unknown counts in the model; rules fall back or lower confidence; the "real problem missed" label blocks |
| Two engines to maintain during the migration | Fixes land in one engine only | Short category PRs; once a category flips, fixes go to the new rules only |
| Offsets (UTF-8 against UTF-16), CRLF, BOM | Wrong lines | Conversion tests; Windows in the CI matrix already |
| New `model` and `verify` subcommands | `npx launch-doctor model` would no longer scan a folder named `model` (the same is already true of `init`, `scan`, `mcp` and `hook`) | Documented; `./model` keeps working |
| The exported library API (`runDoctor`, `ProjectContext`, renderers, types) | It isn't documented for users, but anyone can import it | On the compatibility list (section 4): `ProjectContext` keeps every public method through the migration, and a test pins the exported names |
| Scope creep | 0.5.0 never ships | New frameworks and rules are out of scope; every phase stops for review |

## 9. Decisions

Decided in the reviews of this document on 1 and 2 December 2026. Nothing is left open.

1. **PR #12** (the hook version pin, and public forms exempt only by their whole name) is merged.
2. **0.4.0 ships before R1.** R1 starts only after 0.4.0 is published. Grade history and the badge become 0.4.1. Before the release, in this order:
   1. the stress harness is committed as its own small pull request (it creates symlinks in a temporary folder outside the repository, and `.stress` is in Biome's ignore list);
   2. the security scenarios run (malicious git configs with a canary, symlinks and special files, regex backtracking, hostile servers for `scan <url>`, MCP `scan_url` to localhost and private addresses), the report is reviewed, and each security problem is fixed with a regression test, one commit each;
   3. two weak points from section 3 are fixed on the current engine if each takes under about a day: Express routes registered before `app.use(requireAuth)` counted as protected, and a sign-in helper that is only imported counting as a sign-in check. If either is bigger, it is listed as a known issue in the README and left for R4;
   4. the release is prepared (version, changelog, tag), and the hooks are tested live with `npm link`. The maintainer publishes to npm.
3. **The stress harness** is committed as in 2.1. Its speed budgets are used by R6.
4. **R2's first adapters** include Server Actions, tRPC, FastAPI, Django and Convex (section 5.5).
5. **Verify refs** use the `<id>:<hash12>` form (section 5.10).
6. **The library API** (`runDoctor()`, `ProjectContext`, the renderers and the types) is on the compatibility list (section 4). The README documents it as experimental, and its signatures keep working through 0.5.0.
7. **A cap on total bytes read** ships in 0.4.0, with a number based on the stress results, and the report mentions it when it is hit, like the file limit (section 5.2).
8. **Cache:** entries are not signed. The cache lives outside the scanned folder, in the user's cache directory, keyed by the project's real path, so a repository can never plant an entry. It is off in CI and in the GitHub Action (section 5.8).
9. **Engine switch:** no user-facing flag. During R4, old and new rules run side by side per category behind an internal switch used by tests and the corpus script. The old code is deleted once a category matches. A temporary hidden debugging flag, if needed, is removed before 0.5.0 (section 6).
10. **R1 dependencies:** the parsers are installed for the spike only, in a throwaway folder or on the spike branch. Nothing is added to `package.json` on main, the spike branch is not merged, and only the results go into this document.
11. **0.4.1 plan, live scan DNS rebinding:** 0.4.0 checks every host before every request and redirect hop, but `fetch` resolves the name again when it connects, so DNS rebinding can get past the check (documented in SECURITY.md). 0.4.1 replaces `fetch` in `src/live.ts` with `node:http`/`node:https` and a custom `lookup` that returns only the address that was checked (pinned per request, with the TLS server name still set to the host). Redirects, timeouts, the body cap and gzip handling move along with it. Grade history and the badge stay in 0.4.1 too.

## Appendix: where today's code goes

| Today | After 0.5.0 |
|---|---|
| `project.ts`: walk, git, ignores, packages | Stays (the reader). Ignore matching compiled once (R6), and a total-bytes cap (0.4.0) |
| `project.ts`: `collectImports()`, `isClient()`, `isWebApp`, `isSpa`, `stack()` | Answered by the model (graph, where code runs, flags); the `ProjectContext` methods stay (library API) |
| `project.ts`: `find()`, `findCode()`, `codeOf()` | Stay (library API); also the text fallback for files that fail to parse; secrets keep `find()` on raw text |
| `comments.ts` | Replaced by parser comment ranges; kept only if Ruby, PHP or Go still need it |
| `routes.ts` | Adapters and middleware in the model; deleted after costs and access |
| `access.ts` | Adapters (`next-server-actions`, `express-style`, `trpc`, Python); deleted after access |
| `detect.ts` | Model integrations; deleted after its last users |
| `checks/*.ts` | Rules in `src/rules/`, one category per PR |
| `checks/common.ts` | Message helpers (`where`, `shortWhere`) stay; file filters become model queries |
| `index.ts` | Same flow; `CHECKS` derived from the registry |
| `grade.ts`, `baseline.ts`, `report.ts`, `fixes.ts`, `summary.ts`, `github.ts`, `hook.ts` | Unchanged, apart from R7 and R8 additions |
| `sarif.ts` | Gains `helpUri`, tags and `partialFingerprints` (R3) |
| `mcp.ts` | Gains `list_findings`, `get_fix` and `verify_fix` (R8) |
| `live.ts` | Unchanged (online checks are out of scope) |
