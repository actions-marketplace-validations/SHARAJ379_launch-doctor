# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.17] - 2026-12-17

A release about cases that got an A and should not have. A project that passed with 0.4.16 can now fail `--ci`.

### If you used 0.4.16

- **Security basics can now show B instead of A** when a Supabase, Firebase or Appwrite app's access rules are not in the repo, because Launch Doctor could not check them. The overall grade is capped at B too. Apps with any other database keep their grade.
- **New findings can add critical findings, so `--ci` can fail a run that passed before:**
  - a webhook that uses the message without checking it when no signature header is sent (`webhook-missing-signature-fallback`, critical)
  - Firestore or Storage rules where a catch-all such as `match /{document=**}` only checks `request.auth != null` (`firebase-signed-in-rules`, critical when it allows writes, a warning when it is read only)
  - a live key in `.cursor/mcp.json` and similar AI tool settings files, or in `src/build/` or `src/generated/`
- **Role escalation on own-row updates is a new warning** (`supabase-self-escalation-policy`): users can update their own row in a table with a `role`, `is_admin`, `plan` or `credits` column. A warning fails `--ci` only with `--fail-on warning`.
- **The grade cap alone never changes the exit code.** `--ci` looks at findings, not at the grade. The `grade` and `score` values in `--json`, the badge and `--record` do change.
- If you installed hooks, run `npx launch-doctor@0.4.17 init --hooks --upgrade`. Hooks you already have keep the old version until you do.

### Added
- `webhook-missing-signature-fallback`: `if (sig) verify; else JSON.parse(body)` and similar handlers.
- `firebase-signed-in-rules`: `request.auth != null` as the only condition on a catch-all such as `match /{document=**}`, in Firestore and Storage rules.
- `supabase-self-escalation-policy`: users can update their own row in a table with a `role`, `is_admin`, `plan` or `credits` column, and no revoke or trigger was found that would stop them changing it.
- Keys are searched for in AI tool settings files (`.cursor/mcp.json`, `.vscode/mcp.json`, `.claude/settings.json` and a few more) and in `build` and `generated` folders under `src/`. Those folders are listed as checked for keys only (`keys-only` in `notRead`).

### Changed
- No A, for Security basics or overall, while a Supabase, Firebase or Appwrite app's access rules could not be checked.

## [0.4.16] - 2026-12-16

### Fixed
- Hardened how git and clip are located on Windows.
- Fixed `--history` for some git configurations and non-ASCII file names.

## [0.4.15] - 2026-12-15

A release about Express projects. Launch Doctor now reads Express code across files, so a project that passed with 0.4.14 can now fail `--ci`.

### If you used 0.4.14

- **Handlers passed by name and routers mounted from other files are now analysed.** Before, those routes were skipped. Some projects will get new findings, including new "needs manual review" items and new `missing-ownership-check` warnings, and `--ci` can fail on a project that passed before.
- **Some false alarms go away.** `api-write-no-auth` and `api-list-no-auth` no longer fire on routes behind a protected router that lives in another file.
- **New command:** `launch-doctor report-false-alarm` prints a link to a prefilled GitHub issue. It sends nothing.
- If you installed hooks, run `npx launch-doctor@0.4.15 init --hooks --upgrade`. Hooks you already have keep the old version until you do.

### Added
- `launch-doctor report-false-alarm [finding id] [folder]` prints a link to a prefilled GitHub issue. It opens nothing and sends nothing. The text holds only the Launch Doctor version, the check id and title, the severity and the flagged file's extension, never code, paths or secret values.

### Changed
- The access checks now follow Express code across files, so results can change in both directions.
  - A handler passed by name (`app.post('/x', mw, createThing)`), in the same file or imported, is analysed. Before, the route was skipped.
  - A router mounted from another file (`app.use('/api', requireAuth, router)`) takes the mount's path and sign-in. This removes false `api-write-no-auth` and `api-list-no-auth` findings, and some routes can now get `missing-ownership-check`.
  - Routes behind an admin-only `router.use(...)` are no longer asked who owns the record.
- A handler or router that cannot be followed is listed under "check yourself" as needing manual review, and is not counted as passed. How a middleware is judged has not changed.
- The package description, keywords and the start of the README say more plainly what the tool is for, and the README now says it is not a security audit.

## [0.4.14] - 2026-12-13

A release about guessable signing secrets and open AI endpoints. A project that passed with 0.4.13 can now fail `--ci`: both changes under Fixed can add findings, and both can add critical ones.

### If you used 0.4.13

- **A guessable secret written straight into a signing call is now critical**, and more kinds of paid AI call are recognised on open endpoints.
- **If you installed hooks, run `npx launch-doctor@0.4.14 init --hooks --upgrade`.** Hooks you already have keep the old version until you do.

### Added
- A new logo and a social preview image in `assets/`, and the logo at the top of the README. The images are not part of the npm package.

### Fixed
- An open endpoint that calls a paid AI API is now flagged for more call styles: `chat.completions.parse` and `.stream`, `responses.parse` and `.stream`, embeddings, audio transcription and translation, image edits and variations, legacy `completions.create`, and the older Python `openai.ChatCompletion.create`. Before, only `create`-style chat, `images.generate` and speech calls were recognised. The older Python names count only with the `openai.` prefix, so an app model called `Image` or `Embedding` is not mistaken for a paid call. Thanks to Arihant Kaul (#122) for adding the extra call styles; the `openai.` prefix requirement followed in #123.
- **Guessable secrets that sign logins are reported.** A value such as `supersecretkey`, `changeme`, `keyboard cat` or `password123` passed straight to a call that signs (`jwt.sign`, `jwt.encode`, jose `SignJWT`, a framework JWT set-up, an express-session or cookie-session secret, `cookieParser`) in server code is now critical (it was missed): anyone can forge a login. A `process.env.JWT_SECRET || "supersecretkey"` fallback stays a warning, and says that it is only exploitable if the variable is not set in production. The same guessable value for a token or session secret in a `docker-compose` file is a warning (`weak-secret-value`). Tests, docs, examples, `.env.example` and development or test Compose files are never reported, and a weak admin password or API key stays a warning. (#121)

## [0.4.13] - 2026-12-10

A release about dependencies and a gap in webhook detection. Nothing changes unless you ask for it (`--online`), except the points under Fixed. `--json` field names are unchanged.

### If you used 0.4.12

- **`--online` is new and opt-in.** It sends package names and versions, and nothing else, to OSV.dev and the npm registry. Without it, nothing changes: a scan still makes no request except the email DNS lookups.
- **The short report says "warnings" where it said "polish items".** A script that reads the text of the report should look for the new word. `--json` is the same.
- **If you installed hooks, run `npx launch-doctor@0.4.13 init --hooks --upgrade`.** Hooks you already have keep the old version until you do.

### Added

- **Ready for the official MCP Registry:** `package.json` has `mcpName` (`io.github.SHARAJ379/launch-doctor`) and the repository has a `server.json`. A test fails if their names or versions differ, and the release checklist now includes bumping `server.json`. New keywords: `mcp`, `mcp-server`.
- **`--online`: an opt-in dependency check.** It looks up the npm packages your code imports (versions from `package-lock.json`, or the lowest version `package.json` allows) in OSV.dev and reports known vulnerabilities with the fixed version and a fix prompt (`dependency-vulnerable`, a warning; critical only for a package OSV lists as malware), and flags unscoped dependencies that do not exist on npm, which AI tools sometimes invent (`dependency-not-on-npm`). Only package names and versions are sent (to `api.osv.dev` and `registry.npmjs.org`); nothing else. It is off by default, and the MCP server, hooks, `--demo`, `--changed` and `--staged` never use it. If the network fails, the report says the dependency check was not done and gives no grade or pass for it. It adds a `Dependencies` category to Security basics only when you run it. `pnpm-lock.yaml`, `yarn.lock` and Python packages are not read.

### Fixed

- **Listing every user is not flagged inside an `examples/` folder** (`api-list-no-auth`), like the samples rule for secrets.
- **One title per finding.** `LAUNCH_FIXES.md` used a longer title than the short report for the same finding ("Stripe live secret key is written directly in your code" against "Anyone can use your Stripe account..."). It now uses the short report's. The verbose report and `--json` keep theirs.
- **The short report says "warnings", not "polish items"** (text only; `--json` is unchanged), and the "Also" line shows one warnings count.
- **`--demo` ends with "This was a built-in sample app, not your project."**
- **docs/limits.md names a known gap:** a `/webhook` route whose own file never mentions Stripe is not flagged.
- **A Stripe webhook that names no Stripe event is no longer missed.** A handler such as `app.post('/webhook', ...)` that does `const event = req.body` and never calls `constructEvent` was reported as "No Stripe webhook found" and passed. Now a route whose path says webhook (Express, Fastify, Hono, a router mounted at `/webhook`, or `app/api/**/webhook/route.ts`), in a file that uses Stripe and reads the request body with no signature check, is critical like any other unverified Stripe webhook. A webhook for another service in the same app is left alone, and when a webhook-looking route exists the "no webhook" warning no longer claims there is none.

## [0.4.12] - 2026-12-10

A hardening release. It stops reporting samples as leaks, stops saying "all good" about things that were not read, and finds several ways to delete or spend without signing in.

### If you used 0.4.11 or earlier

- **A script that reads `grade` or `score` from `--json` or the MCP tools must allow `null`.** A project that cannot be graded now says so instead of reporting an A.
- **`--out` into a folder that does not exist now exits `2`** (it exited `0`).
- **If you installed hooks, run `npx launch-doctor@0.4.12 init --hooks --upgrade`.** Hooks you already have keep the old version until you do.

### Added

- **New command `launch-doctor doctor [folder]`**: a read-only check that Launch Doctor works in a folder. It lists the Node version, how many files were read, what was not checked, damaged `package.json`, baseline and grades files, whether `LAUNCH_FIXES.md` is committed, and which hooks are installed. It writes nothing, uses no network and exits `1` when it finds a problem.

### Fixed

- **Samples are not leaks.** A webhook secret, private key or database password in a test, a docs page, a `docs/`, `examples/`, `samples/` or `demo/` folder, or on a line marked dummy, example, sample, fake or mock is no longer critical, and neither are URL templates such as `postgres://[user][:password]@[host]`. `.d.ts` files are not app code. A real-looking value in app code, and any key with a strong prefix such as a Stripe live key, is still reported wherever it is.
- **Fewer false alarms in access and database checks.** A Prisma or SQLite migration is not read as Supabase tables (a real `supabase/` folder is still checked); a wrapper such as `withWorkspace(...)` that rejects signed-out callers counts as a sign-in check; `getSession()` in a React hook is not server code; a `projectId` filter counts as an owner check; reading a bearer token and looking it up in the database identifies the caller; a router mounted only in development is skipped; SQLite in an `examples/` folder is not your database; `playwright/` and `cli/` folders may use localhost; a webhook file with several templates is checked per signature check. An open insert-only policy now says "add rows", and an open admin endpoint says what it does. Their severity does not change.
- **Plain messages for files that cannot be saved, and exit code 2 when a file you asked for is missing.** `--out` or `--sarif` into a folder that does not exist now says `the folder ... does not exist. Create it first.` (no `ENOENT` or `.tmp` name), a permission error says to use `--no-file` or `--out`, and `--out .` says it is a folder. `--out` failing used to exit 0; it exits 2 like `--sarif`. `prompt -1` says prompt numbers start at 1, and `launch-doctor version` or `help` says `Did you mean --version?`.
- **A damaged `package.json`, baseline or grades file is said out loud.** A truncated `package.json` left "not checked" with no reason, a damaged `.launchdoctor-baseline.json` was ignored silently, and a damaged `.launchdoctor/grades.json` showed "No grades recorded yet" and was then overwritten. Now `package.json` and the baseline are listed in `notRead` with reason `damaged` (and no output says "all good"), `grades` says the file is damaged, and `--record` keeps the old file as `grades.json.damaged`.
- **`prompt <n>` and `explain <n>` mean the same finding as the report after `--only` or `--skip`.** After `--only legal`, `prompt 1` numbered the whole scan and printed the Stripe key prompt while the report's number 1 was the privacy policy. Both commands now take `--only` and `--skip`, and every `prompt n` line in the short report, `report.md` and `explain` repeats the flags the scan used.
- **A URL scan of a page that did not load is not graded.** A home page that answered 404, 401 or 403 was scanned and could score an A. Now the scan stops and says `answered 404 instead of a page, so nothing was checked`. A redirect loop and a server that does not answer in time have their own messages instead of "couldn't reach".
- **Google and Gemini keys are found** (new rule `google-api-key`): an `AIza...` key used for Gemini is critical, and one used elsewhere in server code is a warning. Firebase web config and browser Maps keys, which are public by design, are not reported.
- **Built files under `public/` are searched for keys.** A key in `public/build/app.js`, `public/dist/` or a `.min.js` there was served to every visitor and passed. Only keys are searched in them.
- **`--history` says when the clone is shallow** instead of reporting that no removed keys were found.
- **More ways to delete or spend without signing in are caught.** A public Convex mutation that deletes with no caller check, in an app without accounts; a Supabase write policy using `auth.role() = 'anon'` (critical: every signed-out visitor passes it); and AI calls made with `fetch` to a provider's API or with `replicate.run`, which now count like SDK calls.
- **Anonymous deletes and updates are flagged, whatever the URL is called.** A `DELETE` under `/contact` was treated as a contact form and passed, and an app with no sign-in library got no finding at all. Public-form names now cover only handlers that add a submission, and deleting or overwriting handlers are flagged with or without a sign-in library. New rule `api-list-no-auth`: an endpoint that returns every user, subscriber, order or similar record to anyone.
- **A webhook that ignores a failed signature check is critical** (new rule `webhook-verify-fallback`). With `catch { event = JSON.parse(body) }` around `constructEvent` (or Paddle, Razorpay, svix and similar checks, and Python `except`), anyone can send a fake message, and the report said the signature was checked.
- **Not read means not passed.** Code in languages Launch Doctor does not read (Rust, Swift, Kotlin, Java, C#, shell scripts and others), folders that cannot be read, files over 1 MB, paths left out by `.launchdoctorignore` and files that disappear during the scan are now listed as "not checked" in the terminal, `--json` (new field `notRead`), `report.md`, `LAUNCH_FIXES.md`, the job summary, the pull request comment and the MCP tools. With anything on that list, no output says "all good" or "Nice work", and every passed line ends with "(only in the files that were read)". Go, Ruby and PHP files are read for keys and a few patterns, and are listed as only partly checked.
- **UTF-16 files are read.** A `.env` or source file saved as UTF-16 (what Windows PowerShell 5.1 `>` writes), little or big endian, with or without a byte-order mark, passed as clean. A file that cannot be decoded is listed as not checked (`undecodable`). A UTF-16 `.gitignore` is treated as ignoring nothing, as git does.
- A folder where every file is ignored or unreadable no longer says there are no project files.
- **No grade means no grade everywhere.** A project in a language that is not read (Rust, for example), or with next to no code, showed "can't grade" in the terminal while `--json` said `"grade": "A"` and MCP said `A (100/100)`. Now `grade` and `score` are `null` in `--json` and MCP (with `ungraded: true` and, for another language, `otherLanguage`), and the Action's `score` output is empty. A script that reads `grade` must allow for `null`.
- The MCP `coverage` tool says `not_checked`, not `ran`, for a category in which nothing could be verified.

## [0.4.11] - 2026-12-08

A small release about trust and safety. No new checks, and grades do not change.

### If you used 0.4.10 or earlier

- **Check that `LAUNCH_FIXES.md` is not in your repository.** It lists your app's weak spots, and nothing kept it out of git. In each project run `git ls-files LAUNCH_FIXES.md LAUNCH_FIXES_LIVE.md`. If a name is printed, the file is committed: run `git rm --cached <name>` and commit. Copies in earlier commits stay in the history, so if the repository is public, fix what the file lists. If nothing is printed, run `git log --all --oneline -- LAUNCH_FIXES.md` to see whether it was ever committed. The next scan that writes the file adds it to your `.gitignore`.
- **If you installed hooks, run `npx launch-doctor@0.4.11 init --hooks --upgrade`.** Hooks you already have keep the old behaviour until you do. A commit made when Launch Doctor could not run (offline with nothing cached, for example) was blocked with "found critical problems", although nothing was checked. It now goes ahead and says the check was skipped.

### Fixed

- **`LAUNCH_FIXES.md` is kept out of git.** Writing it, or `LAUNCH_FIXES_LIVE.md`, adds the name to `.gitignore`; `init` adds both. If git already tracks the file, you get a warning with the command to stop tracking it. A `.gitignore` that is a link is not written to.
- **The pre-commit hook blocks only for problems it found.** It adds `--pre-commit`, which exits with 42 instead of 1, and blocks only on that. For every other failure (npm unreachable, no `npx`, Node.js older than 22, a crash) the commit goes ahead and the hook prints `Launch Doctor check skipped: could not run` with the reason. `--ci` still exits with 1.
- **`init --hooks --upgrade` rewrites the whole block** between Launch Doctor's markers in the pre-commit hook, not only the version number. A hook without the markers, or with an edited block, is left alone and named.

### Changed

- **The docs say when the AI hooks really run.** Claude Code: after `Write`, `Edit` or `MultiEdit`, on that one file, so shell-made changes and notebook edits are not checked. Cursor: only when the agent finishes, on every file changed since the last commit.
- **The README promises less.** A price set in the browser is not caught: payment checks cover webhook signatures and Razorpay server verification.
- Tests no longer depend on the terminal's colour settings.

## [0.4.10] - 2026-12-08

The main rule: Launch Doctor must never say "all good" about something that is open or was not checked. From a review of 0.4.9 on five apps it had not seen.

### Added

- **`open-admin-endpoint`:** a route, Server Action or Supabase Edge Function with no sign-in check that uses the service role, `auth.admin.*` or another server-secret admin client. Critical when it deletes, updates or lists; a warning when it reads one record. It is reported whether or not accounts were detected.
- **`open-email-relay`** (warning): an open handler that emails an address taken from the request. A sign-in check or a verified captcha clears it; a rate limit alone does not.
- **`hardcoded-fallback-secret`:** `process.env.X || "literal"`, `??` and `os.getenv("X", "literal")` (warning), and a literal `ADMIN_PASSWORD` or `JWT_SECRET` style value (critical). The value is never shown.
- New `--json` fields: `notChecked`, `outside`, `ungraded` and `historyCut`. Existing field names are unchanged.

### Changed

- **SQL is replayed in run order.** A later `drop table`, `drop policy`, `alter policy` or enable/disable of Row Level Security counts. `auth.uid() is not null`, `auth.role() = 'authenticated'` and `1 = 1` are treated like `true`. Row Level Security switched by SQL built at run time is reported as "can't tell". Database fix prompts ask for a new migration, never an edit to an applied one.
- **Not checked is not passed.** A category where nothing was verified has no grade and says "not checked". The line under the grade names only what ran. A `--changed` or `--staged` scan never says "all good". A folder with next to no code is not graded. Categories that were not checked no longer count as 100 in the overall score.
- **Error tracking and AI use count only from code.** A package that is only listed in `package.json` no longer counts.
- **Names from the scanned project are untrusted data.** Fix prompts, hook output, MCP results and `LAUNCH_FIXES.md` label them, and wording that reads like an instruction is withheld.
- The secrets "passed" line says what was looked for, not that no keys or passwords are hard-coded.

### Fixed

- Open routes were hidden by a helper file named `middleware.ts`, or by a middleware that skips `/api`.
- Next.js middleware no longer counts as protecting a Supabase Edge Function.
- `auth.admin.getUserById` no longer counts as a sign-in check; `validateApiKey()` and similar now do.
- A rule that lists only some of its findings now says "and N more".
- A `--history` scan that hits a limit says so in every output, and no longer reports that no removed keys were found.
- Files are written to a temporary file and renamed, so an interrupted run does not leave a half-written file.

### Grades can change

On the 50-app test set, NodeGoat's grade goes from B to F (a cookie secret written in its config). Your grade can drop for the same kinds of reason, with no change to your code.

## [0.4.9] - 2026-12-07

### Changed

- **Clearer wording around the grades.** A clean scan says "Nice work: no problems found in what this scan checked". Warnings with no critical problem no longer say "NOT READY TO LAUNCH": with a B they say "Almost ready: fix N things to get an A", and with a C or D "Getting there: fix N things to get an A" (the lower of the two grades decides). N counts every warning, including those in your baseline. A critical problem, new or in the baseline, still says it is not ready. The line under an A or B security grade now starts "An A is not proof your app is secure". The new verdicts are used in the terminal, `report.md`, `LAUNCH_FIXES.md`, PR comments, the job summary, MCP results, live scans and the `verdict` field of `--json`. Grades and the `--ci` exit code are unchanged.
- **A shorter README** (319 lines down to about 130). The details moved, unchanged, into `docs/`: the full limits ("Read this first" and "What it cannot do") into the new [docs/limits.md](docs/limits.md), the checks table, grading and network use into [docs/how-it-works.md](docs/how-it-works.md), the example report and the command table into [docs/cli.md](docs/cli.md), "How it is tested" into [docs/accuracy.md](docs/accuracy.md), the MCP example requests into [docs/ai-tools.md](docs/ai-tools.md) and the done list into [docs/roadmap.md](docs/roadmap.md). The `coverage` MCP tool's description now points to docs/limits.md.
- **Pinned versions are checked.** `npm test` now fails if a pinned version (`launch-doctor@x.y.z` or `SHARAJ379/Launch-Doctor@vx.y.z`) in the README, `docs/ci.md` or `docs/ai-tools.md` differs from the version in `package.json`. The release steps in CONTRIBUTING.md and the pull request template now say to update them.

## [0.4.8] - 2026-12-06

From a pedantic review of 0.4.7 (every CLI flag, MCP tool, rule and workflow) and from the false alarms measured in [docs/accuracy.md](docs/accuracy.md).

The main rule: Launch Doctor never shows a grade, "Ready" or "all good" when nothing was checked, or when problems are only hidden. What is fixed and what is left is in [docs/audits/2026-12-deep-review-follow-ups.md](docs/audits/2026-12-deep-review-follow-ups.md).

### Fixed

- **Problems hidden by the baseline** no longer read as "Ready". The headline says `NOT READY TO LAUNCH: 7 critical problems are in your baseline`, and a grade row below A says how many findings are in the baseline instead of "all good".
- **A run that checks nothing is refused:**
  - `--only` / `--skip` that leave no category exit 2;
  - MCP `scan_project` with `only: []`, or an `only` that `skip` empties, is a tool error;
  - `runDoctor` with options like that throws.
- **Partial scans** (`--changed`, `--staged`, MCP `rescan`) show no project grade. Their verdict says only some files were checked, and the full report prints "Changed files" instead of "Overall grade". MCP `rescan` with nothing changed says "Nothing changed since the last scan" and returns the last full result.
- **`runDoctor` on a missing folder** throws "Folder not found" instead of returning an empty report graded A.
- **`prompt <n>`** counts each finding once when a baseline exists (it said "only 44 fix prompts" for 22 findings).
- **URL scan:**
  - with `--no-db`, the database check is shown as skipped, not graded A and listed as passed;
  - a page or script cut at the 3 MB limit is named, and the "No API keys found" pass says it covers only the part that was read (new checklist item `live-partly-read`).
- **The release workflow** publishes to npm before it creates the GitHub release and moves `v0`, so a failed publish leaves no release behind.
- **`sqlite-on-serverless`** only fires with a sign of serverless hosting (`vercel.json`, `netlify.toml`, `serverless.yml`, `wrangler.toml`, `amplify.yml` or an adapter package), not on every Next.js app.
- **Six of the 7 false alarms in docs/accuracy.md:**
  - `jwt-not-verified` on a token the server stored itself;
  - `hardcoded-localhost` on a URL being replaced or compared, or an overridden default value, and Angular's development `environment.ts`;
  - `no-description` set through a variable or the shorthand;
  - Stripe's published sample keys reported as `stripe-test-key`;
  - `og:image` in server templates (Pug, EJS, Handlebars and others, which are now read).

  The seventh was a wrong label.
- **Smaller fixes:**
  - a file given as the folder says it is a file;
  - `--sarif -` and `--out -` are refused instead of creating a file named `-`;
  - options that change nothing say so, and `--no-baseline` with `--update-baseline` is refused;
  - `fix_plan` past its last task says so;
  - ids are described as 8 hexadecimal characters;
  - the hook names the rule as a rule;
  - the Action's `comment` input accepts true/false in any case and rejects anything else.

### Added

- Tests for each case above (each fails on 0.4.7), and a positive and a negative test for each of the 27 rules that had no test.

### Changed

- [docs/accuracy.md](docs/accuracy.md) was re-run: on the same 12 apps, 67 real findings, 0 false alarms and 6 unsure (0.4.7: 67, 7 and 5). The page says this number is tuned to that sample, and that 91% (0.4.7) is the honest estimate for apps it hasn't seen until a fresh sample is labelled. It also records two corrected labels.
- `docs/ci.md` recommends a fixed version or a commit SHA for the GitHub Action instead of the moving `v0`.
- Version strings in the docs moved to 0.4.8.
- 0.4.7 was not on npm when this was written; if it is still unpublished, its changes ship in this release.

## [0.4.7] - 2026-12-06

A trust release, from an outside-style review in December 2026 that tried the tool on real apps and found it overclaimed. It pins what it runs, says what its grade does not cover, fixes the five cases the review proved wrong, and publishes measured accuracy on 12 hand-labelled apps ([docs/accuracy.md](docs/accuracy.md)).

### Changed

- **Exact versions, never a range.** The hooks (`init --hooks`), the `init` CI workflow, the `init --monitor` workflow and the `init --mcp` setup now run `launch-doctor@0.4.7`, not `launch-doctor@^0.4.0`. A hook runs on every AI edit and every commit, so a range ran whatever was published to npm next. `init --hooks --upgrade` moves hooks from older releases (ranges or exact versions) to the running version and prints the lines it changed. Existing hooks keep working until you upgrade them.
- **Every GitHub Action is pinned by commit SHA** (with its tag in a comment) in the workflows, `action.yml`, the generated workflows and the `docs/ci.md` examples. A test fails on any action ref that isn't a SHA.
- **"Security" is now "Security basics"** in the terminal report, `report.md`, the job summary, the PR comment and the MCP scan result. It covers keys, database rules, access patterns, payments and AI costs, never injection, XSS or dependencies. When it is A or B, one line says so and points to `npx launch-doctor --report`, whose `report.md` now has a "What it cannot see" section. The job summary and PR comment show both grades. `--json` (`grades.security`) and the grading are unchanged.
- **Secret-looking public variables** (`VITE_`, `NEXT_PUBLIC_`, ...) are judged by what the project proves:
  - a real-looking value in an env file is still critical and leaked, with the rotate link;
  - code that reads one is still critical, but reported at that code, and says it *will* be public once set, without claiming a leak;
  - a name that only appears in a template with an empty or placeholder value, and that no code reads, is a warning.
  On bolt.diy the five criticals moved from `.env.example` to the browser code that reads each token.
- The README starts with what Launch Doctor checks and what it does not check, before the quick start.

### Fixed

- A private key written on one line in a string with escaped `\r\n` (as in OWASP Juice Shop's `lib/insecurity.ts`) is found. Juice Shop goes from Security B to F.
- Supabase policies written `using (auth.role() = 'authenticated')` (or with `(select auth.role())`) get the same signed-in read and write warnings as `to authenticated using (true)`.
- A `for select using (true)` policy no longer leaves its table in "Row Level Security is on for all tables". It is judged by the table's name, like a public bucket: on a personal-sounding table (orders, messages, profiles and similar) it is a warning (new rule `supabase-public-read-policy`); on other tables it stays a reminder.
- The Stripe webhook fix prompt for a Deno file or Supabase Edge Function follows Supabase's official example: `await req.text()`, `Stripe.createSubtleCryptoProvider()`, `await constructEventAsync(...)` and `Deno.env.get`, plus `--no-verify-jwt`. The synchronous `constructEvent` it suggested throws on Deno.

### Added

- `scripts/ground-truth/` (labels for 12 corpus apps), `scripts/accuracy.mjs` (`npm run accuracy`, with `--check`) and [docs/accuracy.md](docs/accuracy.md):
  - 91% of judged findings were real (88% in the security categories);
  - 7 false alarms and 5 unsure;
  - recall is known only against the problems the labeller found;
  - the real problems it doesn't look for are listed.
- CONTRIBUTING.md: a release checklist. The npm trusted publisher must be configured, and a release is only done when `npm view launch-doctor@<version> dist.attestations` shows provenance. 0.4.4 and 0.4.6 were published by hand because the Release workflow failed with `ENEEDAUTH`, so they have no provenance, and 0.4.5 was never published.

## [0.4.6] - 2026-12-06

The MCP server is now a fix-workflow engine: six new tools (13 in all, the most there will be), two prompts, a next step in every result, and reliability work on every tool. The design is in [docs/mcp-tools.md](docs/mcp-tools.md), and section 13 of it describes the changes made after the first real-client check. It changes no rule, severity, finding id, ref, fingerprint or grade: the 50 apps of the corpus scan exactly as before. Nothing the tools do writes to your project. Eight real sessions in Claude Code on the demo app are recorded in [docs/audits/2026-12-mcp-real-client-check.md](docs/audits/2026-12-mcp-real-client-check.md). Version 0.4.5 was never published: its changes are in this release.

### Added

- **`fix_plan`**: the findings grouped by root cause into tasks (the same key in several files is one task; Row Level Security off plus a policy on one table is one task), in the order they must be done (a leaked key is rotated before it is removed from the code; server-side checks before a browser-only check), each marked `code change` or `needs a human`, with an effort band and the finding ids. The same scan always gives the same plan.
- **`verify_fix`**: one fix checked against the whole project: `fixed`, `still_present`, `moved`, `fixed_but_new_findings` or `could_not_check`. It never says `fixed` when the rule did not look (the check was skipped or no longer applies, the file was not read, or the finding is silenced); a finding id the server never handed out is an error.
- **`grade_path`**: what holds the grade down and the fewest findings to fix for each better grade, with the resulting score, for the overall grade or the Security or Launch readiness grade. It asks `src/grade.ts` for every number and checks each answer against it; its tests compare it with every set of fixes on small reports.
- **`compare`**: new, fixed and unchanged findings since the first scan of the session, or since what the project recorded (`.launchdoctor/grades.json` for the grade and counts, `.launchdoctor-baseline.json` for the findings). It says plainly when nothing is recorded.
- **`list_findings`**: every finding a page at a time, with filters and an opaque cursor.
- **`coverage`**: which categories ran, which did not and why, the files read and left out, the limits that were hit, the network checks not made, the blind spots of the README section "What it cannot do" that apply to the project, and the checklist.
- **MCP prompts `fix-my-app` and `launch-check`.** The server instructions carry the same loop, so a client without prompt support loses only the shortcut.
- New optional fields in `--json`: `subjects` on findings (what the finding is about: a masked key, an environment variable, a table; never a secret or a hash of one), and `coverage` on the report (counts from the file walk). A scan asked for it also reports `probed` and `silenced`; no normal scan does.
- **A next step in every MCP result.** Every tool result now ends with one plain line, `Next: ...`, that says what to do next, and carries the same step as the last field of its structured data, `next` (`say`, and `tool`, `arguments` and `task` when there is a call to make). `fix_plan` names the first task of the plan with its id and the tool to call (`fix_prompt` with the finding id). When no code change is left for an AI coding tool, or the first task is one only a person can do, the step is `grade_path`, and the step of `grade_path` has no tool: it says to stop and tell the user the grade and the tasks that are theirs, and to ask them to confirm, so a client that follows each step always ends there. `verify_fix` names the step after its answer: the next task when the finding is fixed, the same finding again when it is not, the new findings when a fix broke something. It comes from a real session in Claude Code, where the client skipped `scan_project`, fixed three tasks before checking any and never called `grade_path`, and where the model was given only the structured data of each result, never the text. It is advice: the tools work the same without it. It was tried with the same client in eight sessions on the demo app, the last six in three pairs, the old package against this one: the new package called `grade_path` at the end and stopped at the task for a person in 3 of 3 sessions and did what each step said every time, and the old one called `grade_path` in none of its 4 sessions. Three against three is not a measurement, and the prompt changed in the same package ([docs/audits/2026-12-mcp-real-client-check.md](docs/audits/2026-12-mcp-real-client-check.md#paired-runs-the-old-package-against-this-branch-046)).

### Changed

- Every MCP tool's arguments are checked by one checker driven by the tool's own JSON Schema. The messages that existed are unchanged; a missing `id` used to show a `TypeError` text and is now "Missing required argument".
- A scan pauses between categories, so the server answers other calls while one runs; `notifications/cancelled` stops a request at the next category and no answer is sent for it; calls for the same scan share one scan. The server remembers the first and latest scan of each folder and the ids it handed out, in memory only.
- The descriptions of `rescan` and `fix_plan` point to `verify_fix`, and the `initialize` instructions describe the new loop.
- In the fix plan, `mobile-placeholder-app-id` is now a task for a person ("needs a decision"): an app's bundle ID is permanent once the app is published, so the owner chooses it. `no-contact` is now a code change of about 5 minutes. A scan finds and grades exactly the same; `fix_plan` orders tied tasks differently, and `grade_path` prefers `no-contact` to `mobile-placeholder-app-id` among findings that count the same toward a grade.
- The `fix-my-app` prompt and the server's instructions now follow the `next` step instead of saying something else: call `fix_plan` once at the start, then do what each result's `next` says; the line "call `fix_plan` again after each task" is gone, and the prompt ends at `grade_path`, where the client stops and tells the user. `coverage` and `compare` now lead to `grade_path` when no code change is left, so `launch-check` ends with one more read-only call. An error and a check that could not look at a finding still have no tool.
- The hints that ended the text of some tools (`Next: explain_finding or fix_prompt ...`, `More: call list_findings with cursor ...`, `First task: ...`, `Then call rescan ...`) are replaced by the closing `Next:` line, which also has the cursor for the next page. The text of a result is cut at 11,400 characters, not 12,000, so that the closing line always fits.

### Fixed

- A JSON-RPC request whose `id` was an object or `null` was answered with that `id`, which is not valid JSON-RPC; it is now "Invalid Request". Notifications no longer run tools. A closed output pipe ends the server quietly instead of crashing it, and anything a tool throws is a tool error, never an internal protocol error. Found by the new protocol fuzz test.
- The tests no longer write into the job summary and the step outputs of the GitHub Actions run that runs them. One test ran six demo scans with the runner's environment, so the run's summary page showed the demo app's "grade F" table six times. `npm test` now gives every test file stand-in files for `GITHUB_STEP_SUMMARY` and `GITHUB_OUTPUT` and fails a file that writes to them, and the tests of the summary and the step outputs use their own temp files.

## [0.4.5] - 2026-12-05

Tagged and released on GitHub, but not published to npm. Its changes are listed under 0.4.6.

## [0.4.4] - 2026-12-05

A security and usability release from the December 2026 audit ([docs/audits/2026-12-audit.md](docs/audits/2026-12-audit.md)). It changes no rule, severity, finding id or grade: the 50 apps of the corpus scan exactly as before.

### Security

- **A project that ships with its `.git` folder can no longer run a program through a git submodule.** `--changed`, the MCP `rescan` tool (with no ids or paths) and the Cursor stop hook ran `git diff HEAD`, which runs `git status` inside every checked-out submodule, where a filter driver from the submodule's own config could run. Every `git diff` and `git log` now passes `--ignore-submodules=all`. The plain scan, `--staged` and `--history` were not affected.
- **No file is written through a folder that is a link.** `--report`, `init` and `init --hooks` wrote through a `.launchdoctor`, `.github`, `.claude` or `.cursor` that was a symlink (or a junction on Windows) to another folder. They now refuse it, as `--record` already did.
- **MCP tools no longer follow a link out of the project folder.** A link inside the folder the server started in, leading outside it, let `scan_project` and the other tools with a `path` read the outside folder. The real paths are now compared.
- **Two regular expressions could keep a scan running for minutes** on one very long line in an env file (a 900 KB `EMAIL_FROM=` value, or a long run of spaces after a secret-sounding name). Both are now linear.
- The release workflow now runs the tests in a job with read-only permissions. Only the publish job holds `contents: write` and `id-token: write`, and it installs with `--ignore-scripts`.

### Fixed

- `explain <n>` explained a different finding than number n in the report when the email DNS check had found something, because it scanned offline while the report and `prompt` do not. It now scans like `prompt`, and accepts `--offline` and `--domain` (0.4.3 refused `explain --offline`).
- `prompt` and `explain` in a folder with no project files said "found nothing to fix". They now say that no project files were found, and where to run it.
- `init` and `init --hooks` crashed with a stack trace when a file could not be written (a read-only folder, a file where a folder should be). They now say which file and why, and exit with code 2. A hook file that cannot be written is skipped and the others are still set up.
- The hint under `explain` is a command you can paste: `npx`, and the folder quoted.
- `--fail-on` without `--ci` now says on stderr that it was ignored. `--` ends the options, so a folder whose name starts with `-` can be given.

### Added

- When the folder has no `package.json` (or similar) of its own but holds several projects, as a home folder or the Desktop does, the short report ends with a note naming them and how to check one, because the grade mixes them. It is not shown for a workspace root (`pnpm-workspace.yaml`, `workspaces` in `package.json`, `turbo.json`, `nx.json` or `lerna.json`). `--json` is unchanged.
- On Windows, `init --mcp` prints `claude mcp add launch-doctor -- cmd /c npx -y launch-doctor@0.4 mcp`: a program that starts `npx` without a shell can't find it there. The README and `docs/ai-tools.md` show it. The version range is written without `^`, which cmd.exe drops.
- `launch-doctor mcp --help` lists all seven tools and the pinned setup commands.
- The December 2026 audit report, `docs/audits/2026-12-audit.md`, with its follow-ups.

### Changed

- The "no colour without a terminal" test runs the CLI in a child process with `FORCE_COLOR`, `CLICOLOR_FORCE` and `NO_COLOR` removed, so it no longer fails on a machine that sets them. The suite now has 430 tests.
- SECURITY.md describes what the MCP tools do (no network except `scan_url`, only inside their folder), every file Launch Doctor writes, and submodules. CONTRIBUTING.md notes that `npx launch-doctor` inside the repository cannot run the published package, and how to register the working copy's MCP server as `launch-doctor-dev`.
- **README demo GIF** is now generated with [VHS](https://github.com/charmbracelet/vhs) from `docs/demo/demo.tape`: `npx launch-doctor --demo`, then `npx launch-doctor prompt 1 --demo`. A manual "Demo GIF" workflow regenerates it after a release and opens a pull request. The README loads it from an absolute GitHub URL, so it also shows on npm. VHS is not a package dependency. The old `assets/` tape and sample app are removed, and so is `assets/demo.gif`: the README now shows the new GIF, `docs/demo/demo.gif`. The 0.4.3 README on npm still loads the old file, so that page shows no image until 0.4.4 is published.
- The README's "Example output" matches the current short report (the `--demo` intro line, and the `--report` Next line on real projects).


## [0.4.3] - 2026-12-04

### Added

- **Every finding has a stable id** (`ref` in `--json`): 8 letters and digits from the rule, the file and the text of the line, the same on every scan while the finding is unchanged, even when the line moves. `launch-doctor prompt` accepts it as well as a number.
- **MCP tools to work through findings one at a time.** `scan_project` now returns a short list (at most 25 findings, critical first, each with its id, rule, file and line), the Security and Launch readiness grades, and coverage notes, instead of every fix prompt at once; text is capped at 12,000 characters. New tools: `explain_finding` (why it matters, how to confirm, how to fix, false-alarm hint), `fix_prompt` (the prompt for one finding), `rescan` (only the files of the given ids or paths, or the files changed since the last commit, and which ids are now fixed) and `grade_history`. They share one core with the CLI.
- `launch-doctor explain <n|id>` prints the same explanation in the terminal.
- **`--report`** writes `.launchdoctor/report.md`: every finding with why it matters, how to confirm it, how to fix it and when it is a false alarm, built from the same explanations. Each finding points to its fix prompt (`launch-doctor prompt N`) instead of copying it, and no secret value is written. The short report's Next lines point to it.
- **`init --mcp`** prints the exact `claude mcp add` command and ready JSON for Cursor and Claude Desktop; it edits no config file. `launch-doctor mcp [folder]` serves a given folder (Claude Desktop does not start servers in your project).
- `init` adds `.launchdoctor/` to `.gitignore` (creating the file if needed).
- **An explanation for every rule**, written once in `src/explanations.ts`: what it is, why it matters (what an attacker or a surprise bill looks like), how to confirm it by hand, how to fix it, and when it is a false alarm. A test fails if a rule has none.

### Changed

- **The MCP server makes no network requests for a project scan** (no email DNS lookups; `offline` is accepted and ignored, and `domain` is gone). Only `scan_url` uses the network, with the address it is given. Every tool reads only inside the folder the server started in: a `path` outside it is refused.

## [0.4.2] - 2026-12-04

### Added

- **What to do after a key leaks.** Every leaked-key fix prompt (keys in code, in a public variable, in a committed `.env`, in git history and in a live site) now ends with the next steps: check the provider's usage or activity log for someone else's use, run `--history` to find keys in old commits, and after deploying run `scan <url>` to check the live site (each pointer is left out where the finding came from). `LAUNCH_FIXES.md` shows "Rotate the key first" and "Check whether someone used it" links for these findings. The links come from one provider table in the code; a test checks every kind of key has an entry and every link is https. Usage-log links are given only where the page is known (Stripe, OpenAI, OpenRouter, Supabase, AWS, GitHub, SendGrid, Resend); other providers get a general pointer. Launch Doctor only prints the links; it never opens them or contacts a provider.
- `launch-doctor init --hooks --upgrade` moves the hooks that `init --hooks` installed (Claude Code, Cursor and the git pre-commit hook) onto the current version. It changes only the pinned launch-doctor package in each hook command, shows each line before and after, and leaves other hooks, other settings and the files' formatting alone. Hooks installed without a version are reported, not rewritten.
- On Node.js older than 22, `launch-doctor` now prints one message (the version found, that it needs 22 or newer, and how to update with the Node.js download page, nvm or fnm) and exits with code 1, instead of crashing with a syntax or import error. The command now starts from `dist/src/bin.cjs`, a small file in old syntax that checks the version before loading the program.
- **A shorter default report.** The terminal report now shows one verdict line ("NOT READY TO LAUNCH: 6 critical problems", or "Ready, as far as Launch Doctor can tell" with what was checked and what can't be), two grades (Security: secrets, database, access control, payments, AI costs; Launch readiness: email, monitoring, legal, first impressions), the three things to fix first, one "Also:" line with the other counts, and what to do next. The two grades use the same rules as the overall grade, which stays in `--json`; `--json` also gains `grades.security` and `grades.launch`. Findings that can be critical get a consequence-first title for this report ("Anyone can use your Stripe account: the live secret key is in your code"), a short reason, and for leaked keys a link to the provider's page for rotating them. These are in a new `display` field: finding ids, titles, fingerprints and baselines are unchanged.
- `--verbose` prints the full report (every category and every finding). `--ci`, `--changed`, `--staged`, `--pr-comment`, `scan <url>`, the hooks, the MCP server and pull request comments are unchanged.
- `launch-doctor prompt <n> [folder]` prints fix prompt n (the numbers in the report and in `LAUNCH_FIXES.md`) and says which finding it is for. `--copy` puts it on the clipboard with clip, pbcopy, wl-copy or xclip; without one, it prints the prompt and says so. No new dependencies.
- `LAUNCH_FIXES.md` starts with one prompt for all the critical problems.
- A progress line on scans that take more than a second, only in an interactive terminal, cleared before the report.
- An empty folder, or a project in a language the checks don't read (Rust, Java or Kotlin, .NET, Flutter, Swift, Elixir, C or C++) with nothing to fix, gets a plain explanation instead of a grade. `--json` and `--ci` are unchanged.
- An ASCII banner (LAUNCH / DOCTOR in the "ANSI Shadow" style, 51 columns wide) above the title of a full scan: a folder, `--demo` or `scan <url>`. It only shows when stdout is a terminal at least 53 columns wide, and never with `--json`, `--ci`, `--sarif`, `--out`, `--changed`, `--staged` or `--pr-comment`, or when `CI` or `GITHUB_ACTIONS` is set. `--no-banner` turns it off. It is plain text with no colour.

### Changed

- **A shorter README.** It starts with a five-step quick start, then keeps what a reader needs before trusting a grade ("Read this first", "What it cannot do", "How it is tested"), the checks, the grading and a table of common commands. The full CLI reference, configuration, CI and pull request comments, hooks and the MCP server, the live scan details, the pipeline description and the library API moved, unchanged apart from updated facts, into `docs/cli.md`, `docs/configuration.md`, `docs/ci.md`, `docs/ai-tools.md`, `docs/live-scan.md`, `docs/how-it-works.md` and `docs/library.md`. Facts updated on the way: Node 18 and 20 are now refused with a message, hooks move to a new version with `init --hooks --upgrade`, the test count, where the last recorded grade appears, and what is at the top of `LAUNCH_FIXES.md`. A test checks that every relative link in the README and `docs/` points to a file that exists.
- `scripts/corpus.mjs` reads the corpus folder from the `LAUNCH_DOCTOR_CORPUS_DIR` environment variable, and uses `.corpus/` in the repository when it is not set, so nothing changes for anyone who does not set it. `diff --check` (and `diff --update`) now exit with code 1 when an app could not be scanned, for example because the folder is wrong, instead of reporting "No difference"; `--update` leaves the snapshot alone in that case. CONTRIBUTING.md describes both.
- `docs/roadmap.md` is revised: M1 now plans two headline grades (Security and Launch readiness; the old overall grade stays in `--json`), M2 adds checks on AI agent and MCP configs, and new milestones cover deployment config, more frameworks, reliability, polish and strictness presets. `explain` and `compare` are planned in M10, and the list of what is not planned has five more entries with reasons. Nothing in it is built yet.
- The roadmap now starts with a rule that no new features are built until 0.5.0 is merged, except a "Quick wins" milestone (key rotation guidance, consequence-first titles, a clear message on old Node, `init --hooks --upgrade`, a shorter README). It also adds monorepo support to R2, sign-in and cookie rules and Supabase function listing to M1 and M2, `fix --safe`, an accuracy page and a browser version, and six more entries under "not planned". Nothing in it is built yet.
- New `docs/coverage.md` maps the checks to the OWASP Top 10 and says plainly what is not covered.

### Fixed

- A comment that only names a public secret variable ("// don't use VITE_OPENAI_API_KEY") is no longer reported as a critical leak, in code files and in commented-out `.env` lines. A variable used in code is still reported, at the line where it is used. Real key values inside comments are still found.

## [0.4.1] - 2026-12-04

### Added

- **Grade history:** `--record` saves the grade of a full scan to `.launchdoctor/grades.json` (date, grade, score, counts, Launch Doctor version and the commit scanned; no finding text, file names or keys; the newest 200 entries). Every full scan then shows the last recorded grade under the overall grade, and `launch-doctor grades [folder]` lists the history (`--json` for the raw list). `--record` is refused with `--changed`, `--staged`, `--only`, `--skip` and `--demo`, whose grades aren't comparable. The file is read like the baseline (a regular file only) and every entry is checked before use.
- **README badge:** `--record` also draws `.launchdoctor/badge.svg` locally (no badge service), with the grade in a color that keeps 4.5:1 contrast with its white text. With scheduled monitoring, the README points at the copy on the `launch-doctor-grades` branch: `![Launch Doctor grade](https://raw.githubusercontent.com/<owner>/<repo>/launch-doctor-grades/badge.svg)`.
- **Scheduled monitoring:** `launch-doctor init --monitor` adds `.github/workflows/launch-doctor-monitor.yml`. Every Monday (or when started by hand) it reads the grade history from the `launch-doctor-grades` branch, runs `--record --ci`, so a new critical problem fails the run and GitHub emails you; checks the deployed site too when the repository variable `LAUNCH_DOCTOR_URL` is set (passed through an environment variable, never pasted into the script); and commits `grades.json` and `badge.svg` to the `launch-doctor-grades` branch, also after a failed check. That branch is created on the first run as an orphan branch holding only those two files; nothing is committed to the default branch, so it works with a protected `main` and adds no commits to it. It runs Launch Doctor pinned to the version that created it, and `init --monitor` prints the badge line with your repository filled in when `origin` is on GitHub.

### Security

- `scan <url>` is no longer open to DNS rebinding. Requests are made with `node:http` and `node:https` instead of `fetch`, and each one connects only to the addresses that were checked for it, so DNS can't hand the connection a private address after the check said public. The host name is still used for the `Host` header and for HTTPS (the server name and the certificate check). Redirects (one hop at a time, at most 5), the per-request timeout, the 3 MB body cap (now counted after decompression) and gzip, deflate and Brotli bodies work as before.

### Changed

- Releases are published to npm with trusted publishing: the Release workflow proves who it is to npm with a short-lived GitHub token, so no npm token is stored anywhere, and every version gets a provenance statement linking it to its tag and workflow run. A version that is already on npm is skipped, so a re-run is safe. CONTRIBUTING.md has the one-time npm setup.
- `docs/roadmap.md` lists the milestones planned after the 0.5.0 engine rewrite, the rules every milestone follows (local-first, opt-in network access, no secrets in output, approval for new dependencies), and what is deliberately not planned, with the reasons. CONTRIBUTING.md, the README and `docs/architecture.md` link to it.

## [0.4.0] - 2026-12-02

### Added

- New category: **Access control** (`access`, weight 3). It looks for the authorization mistakes that come up most in AI-built apps:
  - `server-action-no-auth`: Next.js Server Actions that change data without checking who is calling (every exported action is a public POST endpoint). Actions in one file are grouped into one finding. When a blocking middleware covers every page, it becomes a checklist item instead.
  - `api-write-no-auth`: Next.js route handlers, Express routes, tRPC procedures and FastAPI, Flask and Django views that change data without a sign-in check, in apps that have accounts. Webhooks with a signature check and sign-in, sign-up and contact flows are skipped.
  - `missing-ownership-check`: signed-in handlers that load or change a record by an id from the request, with no owner filter, owner comparison, permission helper or admin check (IDOR). It covers Prisma, Drizzle, Mongoose, Sequelize, Supabase with the service-role key, Firebase Admin, SQLAlchemy and Django. An owner filter taken from the request body does not count.
  - `user-metadata-role` (critical on the server, warning in the browser): roles or plans read from Supabase `user_metadata` or Clerk `unsafeMetadata`, which users can edit themselves, in code, RLS policies and SQL functions.
  - `mass-assignment`: whole request bodies, form data or Server Action arguments saved to the database, and DRF serializers or Django forms with `fields = "__all__"`.
  - `client-only-admin-check`: admin checks (a role or an admin email) that only exist in browser code, with nothing matching on the server or in database rules.
  - `jwt-not-verified` and `jwt-none-algorithm` (critical): tokens decoded without checking the signature, or the `none` algorithm allowed.
  - `supabase-getsession-server`: `supabase.auth.getSession()` trusted in server code without `getClaims()` or `getUser()`.
  - Checklist: try to open another user's data with a second test account.
- The demo app has an admin page that is only protected in the browser.
- `supabase-signed-in-read-policy` (warning): a Supabase policy like `for select to authenticated using (true)`, which lets anyone who creates an account read every row. The fix prompt replaces it with an owner check (`auth.uid() = user_id`).
- Supabase Storage checks. `supabase-public-bucket` (warning): a bucket made public in a SQL migration, `supabase/config.toml` or `createBucket(..., { public: true })` whose name suggests private files (invoices, documents, IDs, backups...). `supabase-storage-open-write`: storage policies that only check the bucket, so signed-out visitors can replace or delete files (critical), upload files (warning), or any signed-in user can replace or delete everyone's files (warning). Apps that use Storage get a checklist item to review their buckets on the dashboard, listing the public buckets found in the code. Storage policies are no longer reported as policies on an "objects" table.
- `--config-from <ref>` reads `.launchdoctorignore` and `.launchdoctor-baseline.json` from a git branch, tag or commit instead of the folder, and ignores inline `launch-doctor-ignore` comments on lines changed since that ref. A ref that doesn't exist is an error, not a silent pass.

- `scripts/corpus.mjs`: a test set of 50 public open-source apps, cloned at pinned commits into a git-ignored folder (none of their code is stored in this repository). `fetch` clones them, `snapshot` and `diff` save and compare the findings per app so every rule change shows what it added and removed, `review` prints everything, and `list` shows each app's license. See CONTRIBUTING.md.
- `scripts/stress/`: a stress-test harness for contributors. It runs scale scenarios (20,000 files, 1 GB of source, 5,000 commits of history) and security scenarios (regex backtracking, symlink loops and special files, malicious git configs with a canary, terminal escapes, hostile servers for `scan <url>`, MCP `scan_url` to private addresses). Generated projects go to the system temp folder, outside the repository. See CONTRIBUTING.md.
- `launch-doctor init --hooks` sets up hooks that check every AI edit and every commit, merging into existing files and never replacing them: a Claude Code `PostToolUse` hook in `.claude/settings.json` (Claude gets the problem and its fix prompt right after it writes a file, via exit code 2), a Cursor `stop` hook in `.cursor/hooks.json` (problems in the files the agent changed come back as a follow-up message), and a git pre-commit hook (only critical problems stop the commit; `--no-verify` skips it; it is silent when all is well). Settings files that aren't valid JSON, and pre-commit hooks written in another language, are left alone.
- `--changed` (edited, staged and new files since the last commit) and `--staged` (what the next commit will contain) report only on those files. The whole project is still read so cross-file checks keep working, the email DNS lookups are skipped, `LAUNCH_FIXES.md` is not written, and the report says it covers some files only. The README lists what they can miss. They can't be combined with `--update-baseline`, `--pr-comment` or `--history`.
- `launch-doctor hook <claude|cursor>`: the command the hooks run. It reads the tool's JSON from stdin. It only exits with a code that reaches the AI when it has found problems; if anything unexpected happens it exits 0, so a hook never gets in the way of the work.

### Security

- A project shipped with its `.git` folder could make `--history`, `--changed` and `--config-from` run programs through its git settings (filter drivers and textconv; only `core.fsmonitor` was turned off before). Every git command Launch Doctor runs now also turns off filter drivers, textconv and external diff drivers, the pager, signature checks and hooks; `--config-from` reads files with `git cat-file` instead of `git show`; and git commands have a time limit. A plain `git clone` never copies these settings, so cloned repositories were not affected. Found with the new stress harness.
- `init --hooks` on a project in a subfolder wrote the folder name into the pre-commit hook in double quotes, so a folder named like `app$(...)` or ``app`...` `` ran that command on every commit. The name is now in single quotes (a single quote in it is escaped), and a name that starts with `-` gets `./` in front so it can't be read as an option. Hooks written by earlier releases keep their old line; run `init --hooks` again after removing the launch-doctor block to get the new one.
- `scan <url>` followed whatever a site pointed it to: a script on a LAN address, a source map on the cloud metadata address (`169.254.169.254`), redirects to `127.0.0.1` or `[::1]`. The MCP `scan_url` tool also accepted private addresses directly. Now every request is checked before it is sent, including each redirect hop (redirects are followed one at a time, at most 5): its host is resolved, and the request is refused unless every address is public. Every spelling of loopback, private, link-local, metadata, IPv6 loopback/unique local/link-local and IPv4-in-IPv6 addresses is covered. The CLI still scans a private address you type yourself (your own dev server); the MCP tool only scans public sites. The report says when requests were skipped. One known gap remains (DNS rebinding, see SECURITY.md); the fix is planned for 0.4.1.
- SECURITY.md now says that the MCP `scan_project` tool scans any folder it is given, not only the folder the server started in, and why that is on purpose.
- A `.launchdoctorignore`, baseline file or nested `.git` that was a FIFO, or a link to `/dev/zero`, made a scan hang (Linux and macOS). A `.launchdoctorignore` that linked to a file outside the project was read, and its one-word lines appeared in the report as unknown ignore ids. These files are now read only when they are regular files in the project (checked before and after opening, without following links or blocking); anything else counts as no file. A nested `.git` that is neither a folder nor a regular file is never opened, and its folder is skipped as another repository.
- A project could hold `LAUNCH_FIXES.md` (or the baseline, a `--sarif` target, `.claude/settings.json`, `.cursor/hooks.json` or the pre-commit hook) as a symlink to a file outside it, and a scan or `init --hooks` overwrote that file. Launch Doctor now writes only to regular files or new ones (without following links where the OS allows), and says it couldn't write the file otherwise. `init --hooks` leaves such a file alone and says why.
- Seven regular expressions took quadratic time on a crafted 100 KB file (a long run of letters, newlines or spaces, or a very long URL), so a scan hung for minutes: the mass-assignment and tRPC checks, import parsing (two), Server Action detection, the Python JWT check and the privacy-policy URL check. Eight more with the same shape were fixed as well (tRPC procedure names, parameter and import names, `supabase/config.toml` buckets, and the `.git/config` check in `scan <url>`). Each one is rewritten so it can only match one way; the stress harness's regex fuzzer (94 shapes and 700 words, each 100 KB in 14 file types) now finds no hang and no regex slower than 1 second, and a regression test scans every input that used to hang. Scanning the 50 corpus apps gives the same findings as before.
- A `.launchdoctorignore` (or, without git, a `.gitignore`) with 100,000 lines, or with globs like `**/**/**/x` or `a*a*a*...b`, made a scan run for minutes: every rule was turned into a regular expression again for every path, and some of those backtracked. Rules are now compiled once and matched without backtracking (time grows with path length times pattern length, whatever the glob), and runs of `*` collapse into one. Only the first 1,000 lines of `.launchdoctorignore` are used; when there are more, the report says how many were skipped (`ignoreLinesSkipped` in `--json`, a new field). The 100,000-line case now takes about 2.5 seconds. Matching gives the same answers as before, except that `a/**/**/b` now also matches `a/b`, as it does in git.
- Text from scanned files (file names, table names, the package name) reached the terminal as it was, so a file could clear the screen, change the window title or hide text with escape sequences. Terminal control characters (and Unicode bidirectional controls) are now removed from every report, in every output. In pull request comments, the job summary and `LAUNCH_FIXES.md`, that text is also escaped: it can no longer @mention people, add links or images, or inject HTML, and file paths go in code spans a backtick in the name can't end. The hidden marker in inline comments no longer contains spaces, so a finding in a file whose path has a space is no longer posted again on every run.
- There was no limit on the total size of the files a scan reads: 1,000 files of just under 1 MB used about 2 GB of memory. Reading now stops after 128 MB of text (ten times the largest of the 50 corpus apps, which reads 12.7 MB), and the report says so, like the 20,000-file limit (`byteLimitReached` in `--json`, a new field). The same project now peaks at about 380 MB.
- The GitHub Action read `.launchdoctorignore` and `.launchdoctor-baseline.json` from the pull request itself, so a pull request could silence its own findings by adding lines to them. On pull requests it now fetches the base commit and reads both files from there. Inline `launch-doctor-ignore` comments the pull request adds or changes are ignored as well (with `--config-from`, comments on lines changed since the ref are not trusted); comments already on the base branch keep working.
- The hooks `init --hooks` writes are now pinned to the current minor range (`npx --yes "launch-doctor@^0.4.0" hook claude`, the same for Cursor and the pre-commit hook), read from `package.json`. Before, they ran `npx --yes launch-doctor`, so every hook installed whatever version was newest on npm without asking. The package is in double quotes because `^` means something to `cmd.exe` and to zsh. Hooks written by earlier releases are recognized and left as they are (never duplicated); edit the version in them by hand to move to a newer release.

### Fixed

- An Express route registered before `app.use(requireAuth)` counted as protected, but Express runs middleware in the order it is registered, so the route was open. Sign-in middleware added with `app.use` now only covers the routes registered after it in the same file, so such a route is reported by the access-control checks (`api-write-no-auth`). Middleware registered in another file is still not tracked; that comes with the 0.5.0 engine. Scanning the 50 corpus apps shows no change.
- A sign-in helper that was only imported (`import { getServerSession } from 'next-auth'`, never called) counted as a sign-in check, so an unprotected AI route (`ai-endpoint-no-auth`) or data-changing endpoint (`api-write-no-auth`) in that file, or in a file that imports such a module, went unreported. Import and `require` lines no longer count; the helper has to appear in the code. A call whose result is never checked still counts; that needs the 0.5.0 engine. Scanning the 50 corpus apps shows no change.
- CLI tools that contain web-like sample code were misclassified as web apps. A project whose package.json declares a `bin` no longer counts as a website just because its source contains text like `"use server"` or `app.get(`, unless it depends on a server framework (Express, Fastify, Hono, Koa, NestJS or hapi), a frontend package or has an `index.html`. This removes the "No error tracking" warning from Launch Doctor's own scan.
- Public forms are matched by their whole name, not their first letters. `subscribe\w*` and `contact\w*` also exempted admin actions such as `subscribers_delete`, `contacts_export` and `contact_admin`, so a missing sign-in or ownership check on them went unreported. Now only the action itself is treated as public (`subscribe`, `unsubscribe`, `contact`, `contact_form`, `contact_submit`, `newsletter_signup`, `join_waitlist`, feedback, inquiry, `consume_link`, bounces, ping), and a name or URL that also says delete, update, edit, export, list, admin, remove or all is checked like any other endpoint. The same rule applies to URLs (`/api/contact/export`, `/api/contact_admin/:id`). Scanning the 50 corpus apps shows no other change.
- The pull request summary comment could go over GitHub's 65,536-character limit (with long paths, it reached 162,000 characters), and then GitHub refused it and no summary was posted. Its lists now get shorter until the comment fits (under 60,000 characters), long titles are cut at 300 characters, and a cut list says how many findings were left out and links to the run's job summary, which lists them all.

False alarms found by running Launch Doctor on 50 real open-source apps:

- A committed `.env` file is critical only when it holds something that looks like a real secret. A file that only has placeholders (`changethis`, `your_key_here`, `test_secret`), switches, public keys, Supabase's local-development keys or a database URL for your own machine is a warning, because nothing has leaked yet. The same applies to `env-not-ignored`.
- `.example.env` (the word "example" before `env`) is a template, like `.env.example`, not a real env file.
- Public variables that are settings are no longer called secrets: names with `DISABLE`, `ENABLE`, `REQUIRE`, `PATTERN`, `REGEX` and similar words (`NEXT_PUBLIC_PASSWORD_REGEX_PATTERN`), and variables that are set to or compared with `true`, `false` or a number (`NEXT_PUBLIC_AUTH_PASSWORD=true`).
- The keys that `supabase start` prints for a local database (their token says `iss: supabase-demo`) are the same for everyone and are no longer reported as a leaked `service_role` key.
- A Stripe webhook that checks the signature in Python (`stripe.Webhook.construct_event`), Ruby (`Stripe::Webhook.construct_event`), PHP, Go or Java is no longer reported as unverified. Before, only the JavaScript spelling was recognised.
- `express.json({ verify })`, which keeps the raw body for the webhook on purpose (Stripe's own samples do this), is no longer reported as a body parser that breaks signature checks.
- Importing a helper from an AI SDK in browser code (`together-ai/lib/ChatCompletionStream.mjs`) is no longer reported as calling a paid API from the browser. The package's main import still is.
- Django: a function in `views.py` that no URL points at (its name starts with `_`, or it is handed a model object) is not an endpoint. A view that takes a secret in its URL (a signed link, a ping key, a token), or that is a contact or inquiry form, is not reported as unprotected. A signature check with `django.core.signing` or `itsdangerous` counts as proof of who is calling.
- A handler guarded by a service-to-service check such as `authenticateVoiceGateway(request)` is not reported for a missing owner check, since the caller is a machine, not a user.
- A hand-written `ErrorBoundary` (a class, `react-error-boundary`, Remix and React Router's exported `ErrorBoundary`, or a router's `errorElement` / `errorComponent`) now counts in any framework, even when `next` is a dependency somewhere in the repository.
- `hardcoded-localhost` no longer reports localhost in a fallback or development-only branch written a few lines from the URL (`dev ? 'http://localhost:5173' : ...`, `process.env.X ?? ... 'http://localhost:3000'`, `DEFAULT_HOST`, `window.location.origin === ...`), in comments, in setup, seed and docs or example folders, in test tool config, or in framework settings files.

### Changed

- SECURITY.md lists every network request Launch Doctor is expected to make: email DNS lookups, the `scan <url>` requests (including Supabase), the GitHub API calls for pull request comments, and the MCP server's tools.
- LICENSE, README and package.json credit Namay Singh for early development.

## [0.3.0] - 2026-11-27

### Added

- GitHub Action (`uses: SHARAJ379/Launch-Doctor@v0`): runs the checkup on pull requests, posts inline comments with fix prompts on the lines the pull request adds, and keeps one summary comment up to date. Inputs: `path`, `fail-on` (`critical`, `warning` or `never`), `comment`, `args`, `github-token`.
- `--pr-comment` posts the same pull request comments from the CLI. It never fails the run: outside a pull request, or without write access, it explains why it skipped.
- When `GITHUB_OUTPUT` is set, the grade, score, critical and warning counts are saved as step outputs.
- `launch-doctor mcp` runs a Model Context Protocol server, so Claude Code, Cursor and other AI tools can run the checkup themselves. Tools: `scan_project` (grade, findings with file, line and fix prompt, and the checklist), `scan_url` (the live site scan) and `list_checks`. Stdio only, no dependencies, protocol versions 2024-11-05 to 2025-11-25.
- Five more providers. Clerk: secret keys are told apart from Stripe's (same `sk_live_` prefix), and apps get a "switch to a production instance" checklist item. Paddle and Lemon Squeezy: webhooks that never verify the signature are critical, webhooks that sign re-encoded JSON or that are missing are warnings, and their API keys are found in code. Convex: deploy keys in code, and public mutations and actions that never check who is calling (in apps with accounts). Appwrite: API keys passed to `setKey()`, and permissions that let anyone (critical) or every signed-in user (warning) change data, in code and in `appwrite.json`.
- Mobile apps (Expo and React Native). Keys in app code are critical, since they ship inside the app, and `EXPO_PUBLIC_` variables are treated like `NEXT_PUBLIC_` ones. Monitoring looks for crash reporting (Sentry, Crashlytics, Instabug and others). Legal asks every store app for a privacy policy link. First impressions finds placeholder app IDs (`com.anonymous...`), cleartext HTTP on Android, `NSAllowsArbitraryLoads` on iOS and development addresses like `10.0.2.2`, and adds the store-readiness checklist (listing, privacy forms, a reviewer account, a release build on a real phone). Website-only checks no longer run on a mobile app, and a monorepo with both gets both.
- FastAPI, Flask, Django and Gemini are recognised and shown in the report header.
- Findings that have no file and line ("no rate limiting", "no error tracking") now say what Launch Doctor looked for, so you can check the claim yourself.

### Changed

- The workflow written by `launch-doctor init` uses `actions/checkout@v7` and `actions/setup-node@v7`.
- The README now says plainly what Launch Doctor can and cannot do: a "Read this first" summary, a "What it cannot do" section (production settings, runtime errors, authorization logic, code-level vulnerabilities, dependency vulnerabilities, stack coverage and skipped files), how it is tested, and how to report a wrong finding. The live scan's network use is described fully: it also fetches the page's scripts and source maps, which may be on other domains.
- The terminal report and `LAUNCH_FIXES.md` end with a link for reporting wrong or missed findings.

### Fixed

- A separate git repository inside the project folder (a folder with its own `.git`, like a tool you cloned to try out) is no longer scanned as part of your app. Its findings used to drag your grade down. The report names what was left out, and `--json` lists it under `nestedRepos`. Submodules are still scanned, and a folder outside git is scanned as before.
- Stopping `--demo` with Ctrl+C (or SIGTERM/SIGHUP) no longer leaves its sample project in the temp folder, and `--demo` removes `launch-doctor-demo-*` folders over an hour old that earlier killed runs left behind.
- A hand-written rate limiter (for example a counter kept in your database or Redis that answers with HTTP 429) now counts as rate limiting. Passing on the AI provider's own `RateLimitError` still doesn't.
- A Paddle webhook that never imports the Paddle SDK (the dangerous, unverified kind) was reported as "no webhook"; it is now found when its file path names Paddle, and reported as unverified.
- The MCP server said "No problems found" when every finding was in the baseline, right under an F grade. It now says no new problems were found and that the grade still counts the accepted ones.
- Expo, React Native, Paddle, Lemon Squeezy and Appwrite are named in the report header.
- The rate-limit fix prompt suggests a library for your stack (slowapi for FastAPI, Flask-Limiter, django-ratelimit, express-rate-limit, @upstash/ratelimit for serverless...) instead of always @upstash/ratelimit, and first asks your AI tool to check for an existing limiter.

## [0.2.1] - 2026-11-27

### Fixed

- Settings that only mention a sensitive word (for example `VITE_PASSWORD_MIN_LENGTH`) are no longer reported as secrets exposed through a public variable.
- A DNS lookup that times out or is refused (common for long SPF records, which need DNS over TCP) is retried, and if it still fails the report says it couldn't check, instead of warning that the SPF or DMARC record is missing.
- An `import ... from "pkg"` written inside a string (help text, prompts, docs) no longer counts as using that package, which caused false payment and AI findings.

## [0.2.0] - 2026-11-04

### Added

- `launch-doctor scan <url>` checks a deployed site from the outside: downloadable `.env`, `.git` and SQL backups, public source maps, API keys in the JavaScript, Supabase tables readable with the public key, and HTTPS and security headers. `--no-db` skips the Supabase test.
- AI endpoints are now judged one handler at a time: auth and rate limiting must be reachable from that handler, including through local imports.
- `--fail-on <critical|warning>` chooses the lowest severity that makes `--ci` exit with code 1.
- Inline ignores: a `launch-doctor-ignore <id>` comment on a finding's line or the line above silences that one finding (`//`, `#`, `/* */`, `<!-- -->` and SQL `--` comments).
- `--only <ids>` and `--skip <ids>` run or skip categories; skipped categories don't count toward the grade.
- GitHub Actions job summary: when `GITHUB_STEP_SUMMARY` is set, a Markdown summary is added to the job page.
- `--sarif <file>` writes SARIF 2.1.0 for GitHub code scanning.
- Baselines: `--update-baseline` writes `.launchdoctor-baseline.json`; later runs mark known findings, collapse them and leave them out of `--ci`. `--no-baseline` ignores the file.
- `launch-doctor init` creates a commented `.launchdoctorignore` and a GitHub Actions workflow without overwriting existing files.
- `--history` and `--history-depth <n>` find API keys that were removed from the code but are still in git history.
- Comment-aware matching: commented-out code no longer counts as an error boundary, account deletion, rate limiter, auth check or webhook verification.
- Supabase policies are graded by how open they are: open write policies are critical, write policies open to any signed-in user are a warning, and public read policies go on the checklist.
- Email: a sender domain that doesn't exist in DNS gets one clear warning, and a missing root SPF record is a checklist item (not a warning) for Amazon SES, Postmark and SendGrid.
- Web-app detection: monitoring, legal and first-impressions checks only run on web apps.
- Unknown ids in `.launchdoctorignore` are reported as a warning.

### Changed

- Any critical finding now gives an F, in its category and overall.
- Removed all emojis from the terminal report, `LAUNCH_FIXES.md`, `--help` and the docs. The report uses `[CRITICAL]`, `[WARN]`, `[PASS]` and `[ ]` labels.
- `--json` and `--ci` no longer write `LAUNCH_FIXES.md` unless `--out` is given.
- An existing `LAUNCH_FIXES.md` is rewritten (with an "All clear" section) when nothing is left to fix.
- In `.launchdoctorignore`, a bare word that names an existing file or folder is treated as a path.
- Requires Node.js 22 or newer.
- Match line numbers use cached line starts and a binary search, which is faster on large files.

### Fixed

- Middleware only counts as protecting AI routes when it actually blocks signed-out requests and covers `/api` (Supabase's `updateSession()` alone doesn't).
- The rate-limit check no longer passes on comments, `RateLimitError` handling, or a package that is installed but never imported.
- Sending an `Authorization` header to the AI provider is no longer mistaken for a user auth check.
- A global `app.use(express.json())` with no `express.raw()` is reported, because it breaks Stripe signature checks.
- Every Stripe webhook route is checked on its own; one verified webhook no longer hides an unverified one.
- DKIM records that contain only the public key (`p=...`) are recognised.
- Truncated scans (more than 20,000 files) are still sorted.
- The `--demo` temp folder is deleted even if the scan crashes.
- Every git command runs with `core.fsmonitor=false`, so scanning an untrusted folder can't make git run a program from that folder's `.git/config`.

## [0.1.0] - 2026-11-02

First release.

### Added

- `npx launch-doctor`: grades a project A-F in eight categories (secrets and keys, database and backups, payments, AI and API costs, email delivery, errors and monitoring, legal and trust, first impressions).
- Plain-English explanations and a copy-paste fix prompt for every finding, saved to `LAUNCH_FIXES.md`.
- "Check yourself" checklist items for things code can't show.
- Live DNS check of SPF, DKIM and DMARC for the sending domain.
- `--json`, `--ci`, `--offline`, `--out`, `--no-file`, `--domain` and `--demo`.
- `.launchdoctorignore` for silencing findings by id or skipping paths.
- Support for JavaScript / TypeScript and Python projects.

[Unreleased]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.14...HEAD
[0.4.14]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.13...v0.4.14
[0.4.13]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.12...v0.4.13
[0.4.12]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.11...v0.4.12
[0.4.11]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.10...v0.4.11
[0.4.10]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.9...v0.4.10
[0.4.9]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.8...v0.4.9
[0.4.8]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.7...v0.4.8
[0.4.7]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.6...v0.4.7
[0.4.6]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.5...v0.4.6
[0.4.5]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.4...v0.4.5
[0.4.4]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.3...v0.4.4
[0.4.3]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.2...v0.4.3
[0.4.2]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.1...v0.4.2
[0.4.1]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/SHARAJ379/Launch-Doctor/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/SHARAJ379/Launch-Doctor/releases/tag/v0.1.0
