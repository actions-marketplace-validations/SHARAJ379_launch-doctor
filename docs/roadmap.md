# Launch Doctor roadmap

**Status: plan, written on 2 December 2026 and revised on 4 December 2026. Nothing on this page is built yet, except where a section says a check already exists.**

This page lists what comes after the 0.5.0 engine rewrite. The rewrite itself (a parser, a project model and a rule engine, phases R0 to R8) is described in [architecture.md](architecture.md). What Launch Doctor checks today, mapped to the OWASP Top 10, and what it does not check, is in [coverage.md](coverage.md).

## Done so far

- [x] Live URL inspection (`launch-doctor scan <url>`: exposed `.env`, source maps, security headers, open Supabase tables via anonymous key)
- [x] GitHub Action that posts a summary and inline fix prompts on pull requests ([Pull request comments](ci.md#pull-request-comments))
- [x] Model Context Protocol (MCP) server for direct Claude Code and Cursor integration ([MCP server](ai-tools.md#mcp-server))
- [x] Extended provider coverage (Clerk, Convex, Appwrite, Lemon Squeezy, Paddle)
- [x] Mobile framework support (Expo, React Native)
- [x] Grade history, a README badge and weekly monitoring ([Grade history and badge](configuration.md#grade-history-and-badge), [Scheduled monitoring](ci.md#scheduled-monitoring))

## The rule that comes first

**No new integrations or features until 0.5.0 (R1 to R8) is merged, with one exception: the [Quick wins](#quick-wins) milestone.** Bug fixes and security fixes are not features and are not blocked. Everything else on this page waits, so the engine rewrite is not built on a moving target and every later feature is written once, on the new engine. Writing and agreeing the plans on this page is allowed; building them is not.

## Order

1. **0.4.0:** the security fixes from the stress test, and two access-control fixes. Merged; the maintainer publishes it.
2. **0.4.1:** grade history, the badge, scheduled monitoring, and the DNS rebinding fix for `scan <url>` (the scanner connects only to the address it checked; see [architecture.md, section 9](architecture.md#9-decisions)).
3. **0.5.0:** the engine rewrite, phases R1 to R8 ([architecture.md, section 6](architecture.md#6-migration-plan)).
4. **Quick wins**, below. Small items that may run before 0.5.0 is merged, each in its own pull request, because they do not depend on the new engine. Done: they ship in 0.4.2.
5. **M1 to M15**, below. M1 starts only after 0.5.0 is merged and the maintainer says go.

**An exception that happened: 0.4.5.** At the maintainer's request, the MCP server became a fix-workflow engine (six new tools, two prompts; see [mcp-tools.md](mcp-tools.md)) before 0.5.0. It touches no detection rule and no grade: the only changes in detection code are two optional report fields and counters in the file walk, checked by the corpus gate.

| Milestone | What it adds |
| --------- | ------------ |
| Quick wins | Key rotation guidance, consequence-first titles, a clear message on old Node, `init --hooks --upgrade`, a shorter README |
| M1 | Coverage, and two headline grades (Security and Launch readiness) |
| M2 | Rules for the bugs AI tools make, including AI agent and MCP configs |
| M3 | Deployment config: Dockerfile, GitHub Actions, host config files, debug mode |
| M4 | More frameworks |
| M5 | Reliability, including more live-scan checks |
| M6 | Polish: accessibility basics and a shareable HTML report |
| M7 | Strictness presets |
| M8 | Supply chain (opt-in network access) |
| M9 | A checklist you can complete |
| M10 | `explain`, `compare` and closing the loop with the user's own AI tool |
| M11 | Production settings (opt-in, read-only) |
| M12 | Runtime security checks (a separate package) |
| M13 | Custom rules (declarative only) |
| M14 | An accuracy page: detection rate and false-alarm rate, regenerated each release |
| M15 | Later: a browser version that scans a repository or zip without leaving the browser |

The order after M2 is a proposal, not a promise. M3 to M7 are independent of each other and can be reordered on the maintainer's word. M8 to M13 keep their relative order because later ones build on earlier ones. M14 can start once M1 exists. M15 comes after M13.

## Changes to the 0.5.0 plan

- **R2 adds monorepo support.** The project model recognises workspaces (Turborepo, and pnpm, npm and yarn workspaces) and treats each app in them as its own unit with its own stack, its own framework adapters and its own config, instead of one stack for the whole folder. A repository with a Next.js app and a FastAPI service is then analysed as both, and findings say which app they belong to. This still follows R2's rule that no check changes in R2: the model carries the app boundaries, and any finding that changes because of them lands in the category migration that uses it, as a classified corpus difference ([architecture.md](architecture.md)).

## Rules for every milestone

- **Built on the 0.5.0 engine.** Each milestone uses the project model and the rule engine. Nothing structural is done with a regex-only shortcut.
- **One milestone per branch and pull request**, from the latest `main`. Each one stops with a summary (what changed, tests, the corpus diff, performance numbers) and waits for the maintainer's go-ahead.
- **The usual checks apply:**
  - the corpus gate (every difference labelled; "false alarm added" and "real problem missed" block the merge);
  - `npm test`, lint, `format:check` and typecheck before each commit;
  - README and CHANGELOG updates;
  - the Co-Authored-By line, and no force-push.
- **Every new rule has a "how to verify" field** in its metadata (see M10): one or two sentences saying how to check the problem is really gone.
- **Local-first.** No account, no telemetry, and no AI model inside Launch Doctor. Anything that touches the network is opt-in behind a flag, documented in SECURITY.md and in the README's privacy section, and never sends source code anywhere.
- **Secrets stay secret.** Full secrets and provider tokens are never printed, stored or logged.
- **Dependencies need approval.** Every new dependency is approved by the maintainer first. Big optional parts (a browser engine, for example) go in a separate package, never in `launch-doctor` itself. Where a milestone needs a parser for a new file format (YAML, TOML), that is a dependency question for the maintainer, not a decision made inside the milestone.
- **Coverage claims stay honest.** No milestone, README line or report text says Launch Doctor covers a whole standard or a whole class of bugs. [coverage.md](coverage.md) is updated in the same pull request as any new check.

## Quick wins

Small changes that do not need the new engine and make the tool easier to start with and safer to act on. They are the only new work allowed before 0.5.0 is merged. Each is one small pull request with its own tests and the usual checks, and each that touches findings runs the corpus gate (a changed title or message shows up as "same finding, different words", and nothing may be added or missed).

**Status (0.4.2): all five are done.** Rotation guidance, consequence-first titles and the short report shipped in pull request #24, the leaked-key next steps and the rest in #26. The consequence-first titles were built as a separate display field rather than by renaming `title`, so fingerprints never depended on them and no baseline format change was needed. Usage-log links are given only for providers whose page is known; the others get a general pointer.

- **Secret rotation guidance.** Every finding about a leaked key says to **rotate the key first**: removing it from the code is not enough, because it is already in git history, in clones and possibly in logs and caches. The finding links to that provider's own page for creating and revoking keys, from one table of providers kept in the code and covered by a test (every provider rule has an entry, and every link is `https`). Launch Doctor only prints the link; it never opens it or contacts the provider. Applies to committed keys, keys in `.env` files that are committed, keys found in git history (`--history`) and keys found in a live bundle.
- **Consequence-first titles for critical findings.** A critical finding's title says what an attacker or a stranger can do, not what the code looks like: for example "Anyone can use your Stripe account" instead of a title that names the key pattern. **Finding ids stay unchanged**, so SARIF rule ids, `--only`/`--skip` and ignore lists keep working. One thing needs care first: for a finding with no line number, the fingerprint is built from the title (`src/baseline.ts`), so renaming would invalidate existing baselines and recorded history for those findings. Changing the fingerprint format would itself break existing baselines for those findings, so the first commit of this item reads **both** formats: when matching against the baseline and against the recorded grade history, a finding matches if either its old title-based fingerprint or its new title-independent one is present. `--update-baseline` writes only the new format. A test builds a baseline in the old format and checks that it keeps matching after the titles change. The new titles are listed in the pull request, and the maintainer approves them before they go in.
- **A clear message when Node is older than 22.** Today an older Node can crash with a syntax or import error before the tool says anything useful. A small start-up check that uses no new syntax runs before the main program is loaded. It prints one short message saying which Node version was found, that Launch Doctor needs 22 or newer, and how to update (the Node.js download page, or a version manager such as nvm or fnm), and exits with a non-zero code. Tested against the lowest syntax the check itself may use.
- **`init --hooks --upgrade`.** Moves hooks that `init --hooks` already installed from the version they were pinned to onto the current version. It changes only the Launch Doctor command in each hook (the Claude Code and Cursor hooks and the git hook), shows the lines it will change before writing, and leaves other hooks and anything it does not recognise alone. Hooks that were installed unpinned are reported, not rewritten.
- **A shorter README.** A quick start of about ten lines at the top (install, run, read the grade, fix, run again). The advanced material moves into `docs/`: SARIF, the library API, `--history-depth` and the other rarely used options, each linked from the README. The sections that state what Launch Doctor can and cannot do ("Read this first", "What it cannot do", "How it is tested") stay in the README, because a reader must see them before trusting a grade. Nothing is deleted, and every claim is checked against the code again as it moves.

## M1: Coverage and two honest grades

A grade is only as good as what was checked. M1 makes the report say how much that was, and splits the single grade into two, because "is this safe?" and "is this ready?" are different questions with different consequences.

- **Coverage is tracked:**
  - files parsed, against files skipped or unparseable;
  - frameworks recognised, against not recognised;
  - endpoints fully analysed, against unknown;
  - categories skipped;
  - the file and byte limits hit.
- **Two headline grades,** each with its own letter and its own area breakdown:
  - **Security:** secrets, database, access control, payments, AI costs and dependencies.
  - **Launch readiness:** email, monitoring, legal, first impressions and reliability.
  - Areas whose checks do not exist yet show "not checked", never a clean result. Dependencies arrive with M8 and reliability with M5, so until then those two areas say so.
- **The rule between them:**
  - **Any critical security finding makes Security an F.**
  - **Launch-readiness gaps never produce an F.** A missing privacy policy or error tracking is a real gap, but it is not a reason to call a project unsafe. The Launch readiness grade has a floor of D, whatever severity an individual finding carries in the list.
  - The existing per-area scoring (the critical and warning costs in `grade.ts`) stays as it is. What changes is how areas are grouped and which headline grade they feed.
- **The old overall grade stays in `--json`** (same fields, same formula as before) so existing scripts, CI gates, the badge and the grade history keep working. The terminal report leads with the two new grades. Recorded history keeps the old overall grade, so a run before and after M1 stay comparable.
- **Three finding states** replace the single "confidence" label, mapped from the R3 confidence levels:
  - **Confirmed:** high confidence. Launch Doctor saw the problem itself (a committed live key, a webhook handler with no signature check).
  - **Likely:** medium confidence. The pattern is almost always a bug, but something outside the analysed code could make it safe.
  - **Needs manual review:** low confidence, or a check Launch Doctor can only point at (a setting in a dashboard, a policy it could not fully read).
  - The thresholds are proposed from the corpus, not guessed: the corpus run for M1 shows how many findings land in each state.
- **Weighting by app type.** Not every project needs the same things. The project model detects one of four types, and the type changes how areas are weighted inside each headline grade (never the critical-means-F rule):
  - **portfolio** (no accounts, no payments, no stored user data);
  - **SaaS with accounts** (sign-in, user-owned records);
  - **payments** (a payment provider SDK or webhook handler);
  - **personal data** (forms, profiles or uploads that collect personal information).
  - Detection uses facts from the project model (auth libraries, payment SDKs, database tables with user columns, form fields). The report says which type was detected and why. A **preset** in the config file overrides the detection, and a project can match more than one type, in which case the strictest weighting applies. The named strictness presets are in M7.
- **A shorter default report.** The default output shows the two headline grades, then **"Fix these first"**: the top three findings, ranked by severity and then by finding state (Confirmed before Likely before Needs manual review), each with its consequence-first title and the first step to take. The category-by-category rows move behind `--verbose`. `--json`, SARIF and the saved fix file still contain everything. The report says how many findings there are in total, so a short list is never mistaken for a short problem list.
- **First impressions and legal count only toward Launch readiness, and never fail `--ci` by default.** A missing favicon or privacy policy is worth fixing before launch, but it is not a reason to block a merge. The default `--ci` gate (`--fail-on critical`) looks at the Security grade's findings only. Teams that want those areas to block can switch it back on in the config file (R7). This is a change in behaviour, so **it ships in 0.5.0, not in a 0.4.x patch**, and is announced in the CHANGELOG and the README, not made silently. Checked on 4 December 2026: neither area has a critical finding today. No rule in `first-impressions.ts` or `legal.ts` is rated critical, and the corpus snapshot (50 apps) holds 144 findings from those areas, all warnings. So the 0.5.0 CHANGELOG says that only people who run `--ci --fail-on warning` are affected. The check is repeated against the corpus when M1 is built, and the CHANGELOG wording is changed if a critical rule has been added in the meantime.
- **An honest verdict.** When coverage is low, the verdict says the check was incomplete, and never "Nice work: no problems found in what this scan checked". The threshold is proposed from the corpus.
- **Production config** is shown as "not verified" unless the M11 checks ran.
- **Corpus:** coverage is reported per app, with a list of the apps under the threshold and why, and the app type detected for each.

Builds on: the project model's unknown and unresolved counts (R2), the confidence levels (R3), the reader limits (0.4.0 and R6), the config file (R7).

## M2: Rules for the bugs AI tools make

Rules on the new engine, one commit per rule group, each with fixtures that must be found, fixtures that must not be, and the corpus gate.

- **Rules on the project model:**
  - Server Actions without a sign-in check;
  - protection only in the browser (admin and paid features with no server-side check);
  - environment variables that are read but missing from `.env.example`, and Stripe test keys in production config;
  - build safety switches turned off (`ignoreBuildErrors`, `ignoreDuringBuilds`);
  - user input in the system prompt of an AI call that has tools able to write;
  - AI output rendered as raw HTML;
  - AI calls with no `max_tokens`.
- **AI agent and MCP configs.** The files that tell an AI coding tool what it may do are now part of the project's attack surface, and they are often committed by accident. Checked in the instruction files (`.cursorrules`, `CLAUDE.md`, `AGENTS.md`) and in the agent and MCP config files of the common tools (the exact file list is decided and tested in the milestone):
  - MCP servers given **full disk access** (a filesystem server rooted at `/`, the home folder or a drive, instead of the project folder) or **shell access** (a server that runs arbitrary commands);
  - **tokens in the config** (provider keys, database URLs with passwords, personal access tokens), reported masked like every other secret;
  - **auto-approve settings** (tool calls or commands approved without asking, permission rules that allow any shell command).
  - These are reported as Likely or Needs manual review unless a secret is actually present: whether broad access is acceptable depends on how the developer uses the tool, and the report says so.
- **Abuse of sign-in and messaging endpoints:**
  - no rate limiting on **sign-in, sign-up, password reset and SMS or one-time-code endpoints.** The SMS case is "SMS pumping": a bot asks your endpoint to text thousands of premium-rate numbers and you pay for every message. It builds on the rate-limit recognition the costs category already has (`no-rate-limit`, `twilio-geo`), extended to these endpoint types.
- **Session and cookie safety:**
  - session cookies set without `HttpOnly`, `Secure` or `SameSite`;
  - cookie-based authentication with no CSRF protection on the endpoints that change data (no token check, and no `SameSite` setting that makes one unnecessary). Frameworks and auth libraries that protect against CSRF themselves are recognised and not reported.
- **Supabase `security definer` functions without a fixed `search_path`:** a function that runs with its owner's rights and does not pin its `search_path` can be made to call an attacker's objects instead. Read from the migrations, next to the existing check for such functions being callable by `anon` or `public`.
- **Live scan: Supabase functions exposed to the anonymous key** (`scan <url>`). The scan already reads the project's Supabase URL and anonymous key from the site's own bundle. It adds one `GET` of the project's public API description (the document Supabase serves at its REST endpoint, which lists the tables and `rpc` functions the anonymous key can reach) and lists the function names it finds. **It never calls a function**, under any flag: calling one can write data, send email or spend money in someone else's database. The finding says which functions are reachable and asks the developer to check each one, and is Needs manual review unless the same function is also flagged by the `security definer` rules above. It uses the same opt-out as the existing anonymous-key requests. The exact endpoint and the document's shape are confirmed against Supabase's documentation when the milestone starts, and the request is added to the list in SECURITY.md.
- **Rules that use input tracking (R5):**
  - raw SQL built from request data;
  - `dangerouslySetInnerHTML`, `v-html`, `{@html}` and `innerHTML` fed with request or database data;
  - `eval` or `new Function` on input;
  - SSRF: `fetch` to a URL the user supplied;
  - open redirects;
  - CORS `*` with credentials;
  - stack traces or raw database errors sent to users;
  - Supabase `security definer` functions callable by `anon` or `public`;
  - open Firebase Storage rules;
  - uploads with no size or type limit.

Builds on: the rule engine (R3), the migrated categories (R4), input tracking (R5).

## M3: Deployment config

The files that decide how the app is built and run are code too, and AI tools generate them with the same habits. Static checks on files in the repository; nothing is built, run or fetched.

- **Dockerfile:**
  - the container runs as root (no `USER` line before the final command);
  - secrets in `ENV` or `ARG` (they end up in the image layers and in `docker history`);
  - `.env` files copied into the image (`COPY . .` with no `.dockerignore` entry for them, or an explicit `COPY .env`).
- **GitHub Actions workflows:**
  - `pull_request_target` combined with checking out the pull request's code (it runs untrusted code with the repository's secrets);
  - secrets echoed or printed to the log;
  - third-party actions not pinned to a full commit SHA (a tag can be moved).
- **Host config files** (`vercel.json`, `netlify.toml`): no security headers set (for example `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, clickjacking protection). A project that sets headers in its own code (middleware, `next.config`) is recognised and not reported.
- **Debug mode left on:** `DEBUG=true`, Django `DEBUG = True` outside a development settings file, Flask `debug=True` or `app.run(debug=True)`, and the same flags in committed production config.
- **Limits, stated up front:** these checks read what is committed. They cannot see a header set in a hosting dashboard, or a variable set only on the server. Findings about missing headers are Likely at best, and the live scan (`scan <url>`) is the way to confirm what is really served.

Builds on: the project model (R2) and the rule engine (R3). Reading `.toml` and `.yml` needs a parser; whether that is a new dependency is the maintainer's call before the milestone starts.

## M4: More frameworks

Each framework gets what the existing ones have: routes and endpoints read into the project model, its own way of guarding a route recognised, fixtures that must and must not be flagged, and apps from that framework in the corpus.

- **SvelteKit:** `+server` endpoints, form actions, `hooks.server`.
- **Remix and React Router** (framework mode): loaders and actions.
- **NestJS:** controllers, guards and decorators.
- **FastAPI, deeper:** dependency-injected auth (`Depends`), routers and sub-applications, background tasks.
- **Django, deeper:** class-based views and mixins, DRF permission classes, `urls.py` includes, `settings.py` security options.

- **AI app builders: Lovable, Bolt and Replit.** Projects made by these tools are detected from the project model (their config files, markers and default structure), and the report says so. Fix prompts for such a project are worded for that tool: they say what to type into its chat, not "edit `src/lib/x.ts`", and name the tool's own places for settings and secrets. Those tools do not run a terminal for the user, so the README also gets a short section on how their users run Launch Doctor without one: connect the project to GitHub (the tools' own GitHub sync) and run the Launch Doctor Action on the repository, or, for a site that is already live, use `scan <url>` from any computer. The README section only describes things that work today and is checked against the Action before it is written, so it can be done before 0.5.0 as a documentation change. The detection and the prompt wording wait for the milestone.

A framework is added to "recognised" in the coverage report (M1) only when its corpus apps pass the gate. Until then the report says the framework was not analysed in depth, rather than staying silent.

Builds on: the framework adapters of the project model (R2).

## M5: Reliability

The checks for things that work in a demo and fail at the first real traffic. They feed the Reliability area of Launch readiness (M1).

- **Rules on the project model:**
  - list endpoints with no limit or pagination (one request can return the whole table);
  - foreign keys without an index (slow joins and slow deletes as tables grow);
  - webhooks processed twice (a handler with no event-id check, so a retry from the provider repeats the work).
- **Live scan additions** (`scan <url>`):
  - **TLS certificate expiring within 30 days** (new). The certificate is read from the connection the scanner already makes, which stays pinned to the address that was checked ([architecture.md, section 9](architecture.md#9-decisions)).
  - **page weight:** the size of the first page and what it loads directly.
  - **caching headers:** static assets served with no or very short caching.
  - **broken internal links,** found by following the links on the pages the scan already fetches, within the existing request and size limits.
  - **viewport:** a missing `viewport` meta tag.
- **Already in the live scan, unchanged by this milestone:** no HTTP-to-HTTPS redirect (`live-http-no-redirect`) and a missing `Strict-Transport-Security` header (`live-missing-hsts`). They are listed here so the live checks are described in one place. M1 decides which headline grade each counts under.

Builds on: the project model (R2), the live scanner (0.4.1).

## M6: Polish

Small things that make a finished site look finished, and a report that can be shared.

- **Accessibility basics:** images with no `alt` text, and a missing `lang` attribute on the page. These two checks are not an accessibility audit and the report never calls them one.
- **A shareable, self-contained HTML report:** one file with the styles and data inline, no scripts that load from elsewhere and no network requests when opened. It follows the same masking rules as every other output (no full secrets, no file contents beyond the short snippets already shown). Meant for sending to a client, a co-founder or a reviewer who does not run the CLI.

## M7: Strictness presets

Named presets in the config file (R7) for the projects where the default level is too loose. A preset changes weighting and which findings fail a CI run. It never hides a critical finding or turns a critical into something less.

- **`weekend`:** for a quick project that does not hold anyone's money or data. Looser weighting of Launch readiness gaps.
- **`payments`:** for anything that takes money. Payment and webhook findings count more, and warnings in the payments area fail CI.
- **`personal-data`:** for anything that stores personal information. Access control, database policy, legal and account-deletion findings count more.

The M1 app-type detection suggests a preset ("this looks like a payments project; consider `payments`") but never applies a stricter one silently. An explicit preset always wins over detection.

Builds on: the config file and schema (R7), app types and weighting (M1).

## M8: Supply chain (opt-in: `--online`, or an offline cache)

- **Ecosystems covered:** npm, pnpm and yarn lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`), and Python's `requirements` files, `poetry.lock` and `uv.lock`.
- **Known vulnerabilities from OSV.dev**, split into direct and transitive dependencies, with the fixed version and the files that import each direct dependency.
- **Made-up package names:** packages that don't exist on npm or PyPI, or that are very new with very few downloads.
- **Install scripts:** new or changed dependencies with `preinstall`, `install` or `postinstall` scripts.
- **Lockfiles and version ranges:** the lockfile is missing or out of sync with `package.json`; version ranges like `*`, `latest` or a git URL.
- **Optional offline mode:** the vulnerability check can use a cached copy of the OSV data instead of the network. The cache is downloaded only by an explicit command, `launch-doctor update-vulns`, never during a scan, and the report shows how old the cached data is.
- **Without `--online` or the offline cache:** one line in the report says these checks were skipped, so coverage (M1) stays honest, and the Dependencies area of the Security grade shows "not checked".

Network access: only with `--online` or `launch-doctor update-vulns`, and the exact requests are listed in SECURITY.md. `update-vulns` downloads OSV's full public vulnerability data for npm and PyPI and sends nothing about the project (no package names, versions or code). `--online` sends package names and versions during a scan.

## M9: A checklist you can complete

- **`launch-doctor checklist`** goes through the "check yourself" items interactively. Each item has the instruction and a link to the right page of the provider's dashboard, and can be marked done with an optional note.
- **Saved in `.launchdoctor/checklist.json`**, which is committed so the team shares it. Each entry has the item id, whether it is done, when, by whom (the git user name) and the note.
- **Items go stale** after a set time (90 days by default), or when the related code changes. For example, a new migration makes "backups tested" or "RLS reviewed" stale. Stale items show as not done.
- **In the report:** the report and `--json` show the checklist status. Done items never change the grading formula.

Builds on: the config file and its schema (R7), the project model (to know which code an item depends on).

## M10: Explain, compare, and close the loop with the user's own AI tool

- **`launch-doctor explain <ref>`:** a plain-language page about one finding, built only from the rule's own metadata and the finding's location (no network, no model). It answers five questions:
  1. what happened;
  2. why it matters;
  3. how it could be abused;
  4. how to fix it;
  5. how to check it is fixed.
- **A "how to verify" field in every rule's metadata,** required by the rule schema from M1 on, so a rule without one fails the build. It says how to confirm the fix: a command to run, a request to send, a setting to look at, or "run `launch-doctor verify <ref>`" where Launch Doctor can check it itself. `explain` shows it, and so do the fix prompts. Custom rules (M13) must have it too.
- **`launch-doctor compare`:** what changed since the last recorded run. It lists **fixed** findings (in the last run, gone now) and **new** findings (not in the last run), matched by fingerprint, next to the grade change. It reads the grade history written by `--record` (0.4.1), which holds only counts and a commit, so the last run's fingerprints are needed too: this milestone adds them to the recorded entries, as fingerprints only (no finding text, file names or snippets). Entries recorded before that have no fingerprints, and `compare` says so instead of guessing. It is local and read-only.
- **`launch-doctor fix --safe`:** mechanical fixes only. No AI tool is involved, and nothing outside configuration files changes: the example is adding `.env` and similar files to `.gitignore`. It never edits source code, never touches a secret's value, and never commits. The diff is always shown, and the result is run through `verify`. It needs a clean working tree like the agent fix below. It also says what it cannot do: ignoring a file does not remove a key that was already committed, so for those findings it prints the rotation step first (Quick wins). Each fix is added to the safe list one at a time, only if it is a change to a config file that can be reverted with one `git checkout`.
- **`launch-doctor fix <ref> --agent claude|cursor|codex`:**
  - passes the finding's fix prompt, with the code snippet, to that agent's own command-line tool;
  - runs only if the tool is installed and signed in under the user's own account;
  - afterwards runs `verify`, and shows `git diff --stat` and the verify result;
  - never commits.
- **A clean working tree is required** unless `--allow-dirty` is given, so the diff shows only the agent's changes.
- **Sensitive findings** (auth, payments, database policies and secrets) always show the diff and ask for confirmation before reporting success, whatever other flags are set. If verify fails, the output says so plainly.
- **`launch-doctor report-false-alarm <ref>`** builds a GitHub issue body with the finding id, the version, the smallest code snippet (secrets masked) and a reason field, and prints a prefilled issue URL. Nothing is sent automatically: the user reviews it and submits it.

Builds on: `verify`, finding refs and snippets in fix prompts (R8), grade history and fingerprints (0.4.1), rule metadata (R3).

## M11: Production settings (opt-in, read-only; Supabase and Vercel first)

- **Tokens** come only from environment variables, never from config files. The exact API calls and the minimum token scopes are documented.
- **Supabase (Management API):**
  - the live RLS state and policies per table, compared with the migrations (drift is reported);
  - public storage buckets;
  - the backup and point-in-time recovery status;
  - custom SMTP for auth emails.
- **Vercel:**
  - environment variable names per environment (production, preview and development);
  - production variables that the code reads but that are missing;
  - Stripe test keys in production.

  If a prefix check needs a value, the value is read, only its prefix is checked, and it is discarded: never printed or stored. Metadata is used instead wherever the API allows.
- **Effect on the report:** these results replace "not verified" for Production config from M1, and replace the matching manual checklist items when they ran.
- **Other providers:** Stripe and others come later, only if the maintainer asks.

## M12: Runtime security checks (a separate, optional package)

- **A separate package** (for example `@launch-doctor/runtime`), with Playwright as its own dependency. The main package only detects that it is installed.
- **The command:** `launch-doctor test <url>`.
- **Where it runs:** only against a local or preview URL, with test accounts the user provides through environment variables. Never against production accounts, and it never clicks anything destructive (delete, pay, send).
- **Checks:**
  - protected pages redirect or refuse when signed out;
  - logging out really ends the session (the old session cookie is rejected afterwards);
  - two accounts: user A can't load user B's records through pages or API routes;
  - the sign-up and sign-in pages load without errors.
- **An optional flows file** (`launchdoctor.flows.json`) lists URLs and which ones need sign-in. Without it, the endpoints come from the project model.

## M13: Custom rules (declarative only)

- **Custom rules in JSON or YAML** in the config file. They match on project-model facts (for example "endpoints under `/api/admin` must have a guard", forbidden imports in browser code, required environment variables) or on file patterns. Each has an id, severity, title, why, fix prompt and how to verify.
- **Validation:** custom rules are checked against the published config schema, and errors are reported clearly.
- **No JavaScript plugins.** This is a decision, not a gap: a security scanner must not run third-party code. A plugin would run with the user's rights on every scan (in hooks, in CI with repository tokens), which is exactly the kind of supply-chain risk Launch Doctor warns about. Declarative rules give the same reach over the project model without executing anything.

Builds on: the config file and schema (R7), the project model (R2).

## M14: An accuracy page

A tool that tells people whether their project is safe should say how often it is wrong. This milestone publishes that, from the corpus, and regenerates it every release so it cannot go stale.

- **Two numbers, with the counts behind them:**
  - **Detection rate on known-vulnerable apps:** of the vulnerabilities that are documented in apps built to be vulnerable (or with published advisories), how many Launch Doctor reports, and how many it misses. Only vulnerabilities in the kinds of problem Launch Doctor claims to check count; the rest are listed as out of scope, so the rate is not inflated by narrowing it or deflated by problems it never claimed to find.
  - **False-alarm rate on the corpus:** of the findings on real-world apps, how many the maintainer's labels mark as a false alarm (the corpus gate's "false alarm added" label, and the false alarms still present).
- **Always as counts first,** for example "12 of 17", then the percentage, and a list of the apps and the label for each finding, so a reader can check the work. A small sample is called small. Numbers are never rounded up or reported without the sample.
- **Generated, not written:** a script reads the corpus labels and the latest scan and writes `docs/accuracy.md`. The release workflow runs it and the release is blocked if the page and the code disagree. Past releases are kept, so a drop in accuracy is visible.
- **What the page says it does not show:** the corpus is a sample chosen by the maintainer and is not representative of all projects. A good score on it is not a score on your project, and it says which categories have little or no test data.
- The README may link to the page but never quotes a rate of its own.

Builds on: the corpus gate and its labels, finding states and coverage (M1).

## M15: Later: a browser version

A static page that scans a GitHub repository or an uploaded zip **entirely in the visitor's browser**: no server, no upload, no account. It is for people who will not install a tool or open a terminal, and it must keep the promise that the code never leaves the machine.

- **How it gets the code:** a zip is read in the page and goes nowhere. For a public GitHub repository the browser downloads the files directly from GitHub, as it would for any web page; nothing goes through a Launch Doctor server, because there is none. Private repositories are not supported in the first version (they would need a token).
- **What it runs:** the same engine, compiled to run in a browser. This only works if the engine has no dependency on Node-only features (files, processes, git). The 0.5.0 design ([architecture.md](architecture.md)) should be checked for this when M15 is planned, and any parser chosen in R1 must run in a browser.
- **What it cannot do:** `scan <url>` (browsers cannot make those requests to other sites, and it would weaken the checks that stop it reaching private addresses), the git history check, hooks, and anything that reads the local machine. It says which checks were skipped, using the coverage report from M1.
- **Hosting:** a static page on a static host. No analytics, no cookies, no third-party scripts, and a content security policy that blocks network requests except to GitHub. The page itself is built from the repository and published with the release.
- **Why it is last:** it needs the engine, the finding states, the coverage report and the custom-rule format to be stable, and it adds a surface (a hosted page) that has to be kept safe.

Builds on: the 0.5.0 engine, M1 and M13.

## Not on the roadmap

- **A built-in AI model.** Launch Doctor stays deterministic and offline: the same code gives the same findings, nothing is sent to a model provider, and there is no per-scan cost. When a fix needs an AI, M10 hands the prompt to the AI tool the user already has.
- **Launch Doctor writing patches itself.** A scanner that edits auth, payment or database code on its own would need to be right about code it only partly understands, and a wrong patch there is worse than the original finding. Launch Doctor explains the problem, writes a precise fix prompt, and checks the result afterwards (`verify`, M10); the change is made by the user or by the AI tool they choose, and reviewed as a diff.
- **PHP and Laravel.** Doing it properly means a second parser, framework adapters and corpus apps for a language the tool is not built around, and a thin version would produce the false alarms and missed problems the corpus gate exists to stop. The stack is the one AI app builders mostly generate: JavaScript and TypeScript, then Python (M4).
- **Cloud IAM checks** (AWS, GCP, Azure roles and policies). They need credentials for the user's cloud account and a different kind of analysis, which breaks the local-first rule, and dedicated tools for it already exist. Launch Doctor reads only what is in the repository (M3) and, opt-in and read-only, a few provider settings (M11).
- **A multi-project dashboard.** A view across many projects needs a server and accounts, which is the cloud dashboard below under another name. Each project keeps its own history and badge ([0.4.1](../CHANGELOG.md)), and anyone who wants one view across projects can read the `--json` output.
- **Separate subcommands per category** (`launch-doctor secrets`, `launch-doctor payments`, and so on). The same result is available with `--only` and `--skip`, and one command with one report and two grades keeps what a scan means easy to explain. Subcommands would also let people run only the category they like and read a clean result as a clean project.
- **Calling Supabase functions (RPC) during scans.** A function can write data, send email, charge a card or delete rows in the database being scanned, and there is no way to know in advance which ones do. A scan must only read. The live scan lists the functions the anonymous key can reach and leaves it to the developer to check them (M2).
- **Probing webhook endpoints.** Sending forged requests to a payment or messaging webhook on a live site can trigger real side effects, and looks like an attack to the provider and the host. Launch Doctor reads the handler's code to see whether it verifies signatures. Runtime testing, if it comes, is M12 and only against a local or preview URL.
- **A local language model.** It is the built-in AI model above in another form: a large download, slow on ordinary laptops, and results that change between runs, so the same code would not always give the same grade. It also invites the question of what happens when the model is wrong about a security finding.
- **A full-screen terminal interface (TUI).** It would add a dependency and terminal-compatibility problems, work badly in CI, pipes and screen readers, and duplicate what the plain report, `--json` and the HTML report (M6) already give. The default report is being made shorter instead (M1).
- **A GitHub App or an upload service.** Both need a server that receives the user's code or holds tokens for their repositories, which is the opposite of local-first and makes Launch Doctor an account to breach. The GitHub Action runs inside the user's own CI with the repository's own token, and the browser version (M15) never uploads anything.
- **Lowering the Node requirement.** Launch Doctor requires Node 22 or newer. Older versions no longer get security fixes, and a security tool that asks its users to run an unsupported runtime is giving the wrong example. Supporting several old versions would also mean testing and avoiding newer features for no gain. People on an older Node get a clear message and the steps to update (Quick wins).
- **JavaScript plugins.** A scanner must not run third-party code (see M13). Custom rules are declarative.
- **A cloud dashboard or accounts.** Local-first is the point: the code never leaves the machine, and there is no account to create or breach. Teams share results through the GitHub Action, pull request comments, the job summary, SARIF and the committed checklist (M9).
- **A bundled Lighthouse.** It would bring a whole browser into the package for checks (performance and accessibility scores) that are not launch safety, and good tools for them already exist. At most, a later version could run Lighthouse if the user already has it installed.
- **SBOM and license checks.** They answer compliance questions, not the launch mistakes Launch Doctor looks for, and mature tools already do them well. M8 covers the supply-chain risks that hit small apps most (known vulnerabilities, made-up packages, install scripts, unpinned versions).
