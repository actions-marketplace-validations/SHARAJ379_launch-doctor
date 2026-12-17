# How Launch Doctor works

Part of the [Launch Doctor](../README.md) documentation.


Launch Doctor operates across two integrated workflows: an automated internal analysis pipeline that inspects your repository, and a developer-in-the-loop remediation lifecycle designed to pair with AI coding assistants.

## 1. Internal analysis pipeline

The following diagram outlines the multi-stage static analysis pipeline executed on every scan:

```mermaid
flowchart TD
    Start["User / CI triggers: launch-doctor"] --> ParseArgs["1. Argument & Option Parsing"]
    ParseArgs --> LoadContext["2. Project Ingestion & File Discovery"]
    LoadContext --> DetectStack["3. Technology Stack & Environment Detection"]
    DetectStack --> ChecksSuite
    
    subgraph ChecksSuite["4. Evaluation across 9 Check Modules"]
        direction TB
        C1["Secrets & Keys Scan"]
        C2["Database Security & RLS"]
        C2b["Access Control & Ownership"]
        C3["Payment Webhooks & Verification"]
        C4["AI Endpoints & Cost Controls"]
        C5["Email DNS & Configuration"]
        C6["Error Boundaries & Monitoring"]
        C7["Legal & Compliance Pages"]
        C8["First Impressions & Defaults"]
        C_Hist["Optional: Git History Commit Walk"]
    end
    
    ChecksSuite --> FilterIgnore["5. Suppression & Baseline Filtering"]
    FilterIgnore --> ScoringEngine["6. Scoring & Grading Engine"]
    ScoringEngine --> OutputDispatch
    
    subgraph OutputDispatch["7. Multi-Target Outputs"]
        direction TB
        Out1["Terminal Dashboard Output"]
        Out2["LAUNCH_FIXES.md Prompt Catalog"]
        Out3["JSON / SARIF 2.1.0 Reports"]
        Out4["GitHub Actions Step Summary"]
    end
    
    OutputDispatch --> ExitEval["8. Exit Code Evaluation (0, 1, or 2)"]
```

### Pipeline stages in detail

1. **Argument parsing and validation (`src/cli.ts`):**
   Evaluates CLI flags, path arguments, targeted categories (`--only`, `--skip`), severity thresholds (`--fail-on`), output destinations (`--out`, `--sarif`), and runtime modifiers (`--ci`, `--offline`, `--history`, `--demo`).
2. **Project ingestion and tree traversal (`src/project.ts`):**
   Walks the project root, automatically skipping `node_modules`, build artifacts (`dist`, `build`, `.next`), binary formats, and hidden folders (except `.github`). Ingests package manifests (`package.json`, `requirements.txt`, `pyproject.toml`), git status, and `.launchdoctorignore` patterns. Limits: files over 1 MB are skipped, at most 20,000 files are read, and reading stops after 128 MB of text in total; the report says when either limit is hit (`truncated` and `byteLimitReached` in `--json`).
3. **Stack and environment detection (`src/detect.ts`, `src/comments.ts`):**
   Identifies frameworks (Next.js, Vite, React, Vue, Express, FastAPI, Flask, Django), server routes, database configurations (Supabase, Firebase, Prisma), payment gateways (Stripe, Razorpay), error trackers (Sentry, PostHog), and email services. Prepares a comment-stripped view of source files so commented-out code is not mistaken for active protection.
4. **Multi-category check execution (`src/checks/`):**
   Runs audits across all 9 categories. If `--history` is enabled, an incremental git commit walker inspects the last `n` commits (default 500) for secrets that were removed from HEAD but remain exposed in commit history.
5. **Suppression and baseline matching (`src/baseline.ts`):**
   Applies inline `launch-doctor-ignore <id>` comments and `.launchdoctorignore` path or id rules. If `.launchdoctor-baseline.json` is present and baseline mode is active, matches existing findings by ID, relative file path, and line content fingerprint.
6. **Scoring and grading engine (`src/grade.ts`):**
   Calculates category and overall scores from weighted deductions. Strict scoring ceilings ensure that any critical finding caps both the category score and the overall score at 39 (grade F).
7. **Multi-target reporting and artifact generation (`src/report.ts`, `src/fixes.ts`, `src/sarif.ts`, `src/summary.ts`):**
   Renders the CLI terminal dashboard, generates `LAUNCH_FIXES.md` with copy-paste prompts for AI models, outputs structured JSON or SARIF 2.1.0 files when requested, and populates GitHub Actions job summaries via `GITHUB_STEP_SUMMARY`.
8. **Process exit resolution (`src/cli.ts`):**
   Returns exit code 0 whenever the scan finishes (with `--ci`, only when nothing is at or above `--fail-on`), code 1 for CI gate failures, and code 2 for invalid arguments or unexpected runtime errors.

---

## 2. Developer and AI remediation lifecycle

Launch Doctor is built to fit directly into your daily development cycle, especially when pairing with AI assistants:

```mermaid
flowchart LR
    Dev["1. Local Development (AI / Human)"] --> Scan["2. Run npx launch-doctor"]
    Scan --> Check{"Grade & Findings?"}
    Check -- "Issues Found (Grade < A)" --> ReadFixes["3. Open LAUNCH_FIXES.md"]
    ReadFixes --> PastePrompt["4. Paste Prompts to AI Tool"]
    PastePrompt --> ReScan["5. Re-run Scan to Verify"]
    ReScan --> Check
    Check -- "Clean (Grade A or Baseline)" --> Commit["6. Commit & Push Code"]
    Commit --> CI["7. CI/CD PR Gate (--ci)"]
    CI --> Deploy["8. Deploy (and check the manual checklist)"]
```

1. **Pre-flight scan:** Before shipping changes or merging a branch, run `npx launch-doctor` in your workspace.
2. **Review findings:** Check your letter grade (A-F), category breakdown, and critical blockers in the terminal.
3. **Copy prompts to AI tools:** Open `LAUNCH_FIXES.md`. Copy the prompt for one problem (or run `npx launch-doctor prompt <n> --copy`), the prompt for all critical problems at the top, or the prompt for everything and paste it into Claude Code, Cursor, Windsurf, Lovable, or Bolt.
4. **Verify remediation:** Re-run `npx launch-doctor` to verify the fixes and watch your grade increase.
5. **Establish baseline for legacy debt:** If you are adopting Launch Doctor on an existing project, run `npx launch-doctor --update-baseline` so CI only reports new issues.
6. **Automate CI gating:** Add `npx launch-doctor --ci` to your pull request workflow to catch regressions before they merge.

## What it checks

| Category | What it catches | Severity range |
|---|---|---|
| Secrets & keys (`secrets`) | Stripe, Clerk, OpenAI, Anthropic, OpenRouter, Groq, Hugging Face, Supabase, AWS, GitHub, Slack, SendGrid, Resend, Paddle, Convex, Appwrite, and Lemon Squeezy keys in code; Supabase `service_role` keys; private keys; database URLs with passwords; secrets with a literal fallback (`process.env.X || "..."`, `??`, `os.getenv("X", "...")`: a warning) or a literal `ADMIN_PASSWORD` / `JWT_SECRET` style value (critical); secrets in `NEXT_PUBLIC_` / `VITE_` / `EXPO_PUBLIC_` variables; keys in mobile app code (they ship inside the app); `.env` files committed or not in `.gitignore`; guessable token and session secrets such as `supersecretkey` or `changeme` (critical when the value goes straight into a signing call or JWT set-up, a warning as a fallback or in a `docker-compose` file); with `--history`, keys still in git history | Warning to critical |
| Database & backups (`database`) | Supabase tables without Row Level Security; policies that let anyone write (`using (true)`, or `auth.role() = 'anon'`); write policies open to any signed-in user; read policies that let any signed-in user read every row (`for select to authenticated using (true)`, or `using (auth.role() = 'authenticated')`); read policies that let anyone read every row (`for select using (true)`) of a table whose name suggests personal data (orders, messages, profiles and similar; other tables get a reminder to check); public Supabase Storage buckets (in SQL migrations, `supabase/config.toml` or `createBucket`) whose names suggest private files, and storage policies that let signed-out visitors upload, replace or delete files; Firebase test-mode or open rules; Convex mutations and actions anyone can call without signing in (in an app without accounts, only ones that delete); Appwrite permissions that let anyone (or every signed-in user) change data; SQLite on serverless hosting; `prisma db push` / `--accept-data-loss` instead of migrations | Warning to critical |
| Access control (`access`) | Handlers with no sign-in check that use an admin client (the Supabase service role, `auth.admin.*`): critical when they delete, update or list, a warning when they read one record; open handlers that email an address from the request (a captcha or a sign-in check clears it, a rate limit alone does not); a Next.js middleware counts as protecting an API route only when it really covers `/api`, and never protects a Supabase Edge Function; Next.js Server Actions and API routes (Next.js, Express, tRPC, FastAPI, Flask, Django) that change data without checking who is calling, in apps that have accounts, and, in apps with no sign-in at all, ones that delete or overwrite data; endpoints that list users, subscribers, orders or other records about people to anyone; signed-in handlers that load or change a record by an id from the request with no owner filter, owner comparison, permission helper or admin check (an IDOR); roles or plans read from Supabase `user_metadata` or Clerk `unsafeMetadata`, which users can edit; whole request bodies saved to the database (mass assignment) and DRF serializers with `fields = "__all__"`; admin checks that only exist in browser code; JWTs decoded without verifying, or the `none` algorithm; `supabase.auth.getSession()` trusted in server code | Warning to critical |
| Payments (`payments`) | Stripe, Lemon Squeezy, and Paddle webhooks that don't verify the signature (each route checked separately); any webhook that uses the body anyway when the signature check fails (a `catch` or `except` that parses it); webhooks or global `express.json()` that parse the body before verifying, or sign re-encoded JSON; no webhook at all; Razorpay payments never verified on the server | Warning to critical |
| AI & API costs (`costs`) | Paid AI or SMS APIs called from the browser; `dangerouslyAllowBrowser: true`; AI endpoints with no login check, whether they use an SDK, `fetch` to a provider or `replicate.run` (middleware only counts if it really blocks `/api`); no real rate limiter | Warning to critical |
| Email delivery (`email`) | Resend's test sender; personal Gmail SMTP; sender domains that don't exist; missing SPF or DMARC (live DNS check); a checklist reminder when Supabase Auth still uses its built-in test mailer | Warning |
| Errors & monitoring (`monitoring`) | No error tracking or crash reporting (Sentry, PostHog, Crashlytics, and others); no error boundary or `error.tsx`, so crashes show a blank page | Warning |
| Legal & trust (`legal`) | No privacy policy, terms, refund policy, or contact page; no way for users to delete their account; a store app with no privacy policy link; a checklist reminder about cookie consent when analytics set cookies | Warning |
| First impressions (`first-impressions`) | "Vite + React" / "Create Next App" titles and descriptions; Vite favicon; Lovable default meta tags; no description or social preview image; hard-coded `localhost` URLs. For mobile apps: placeholder app IDs (`com.anonymous...`), cleartext HTTP on Android, `NSAllowsArbitraryLoads` on iOS, development addresses like `10.0.2.2` | Warning |

Most categories also add **"check yourself"** items for things code cannot show, such as automated database backups, provider spending limits, a real test purchase, uptime monitoring, switching Clerk to a production instance, and the app store listing and privacy forms.

Monitoring, legal, and first impressions checks run on web apps (a frontend framework, server routes, or an `index.html`) and on mobile apps (Expo and React Native), which get mobile versions of them: crash reporting, a privacy policy link for the stores, app ID and network security settings, and a store-readiness checklist. Command-line tools and libraries skip them automatically. In a monorepo with a website and an app, both sets run. A folder inside your project that is a separate git repository (it has its own `.git` folder and isn't a submodule) is left out, and the report says so.

## How SQL is read

Your `.sql` files are replayed the way the database would run them: loose scripts first, then migrations in name order, statement by statement. A later `drop table`, `create table`, `drop policy`, `alter policy` or `enable` / `disable row level security` changes what an earlier line said; rollback scripts are left out. A condition that only asks for a signed-in user (`auth.uid() is not null`, `auth.role() = 'authenticated'`) or is always true (`1 = 1`) is treated like `true`. Row Level Security switched by SQL built at run time (`execute format(...)`) is reported as "can't tell". When a rule has more hits than it lists, the last one says "and N more".

## Not checked is not passed

A category where nothing could be verified, such as email DNS that was not looked up, has no grade and says **not checked** (`notChecked` in `--json`). The line under the grade names only what ran. A `--changed` or `--staged` scan never says "all good". A folder with next to no code is not graded (`ungraded`). A `--history` scan that stops early says so.

## Names from your project

Paths and names from the scanned folder are labelled as untrusted data where an AI tool reads them (fix prompts, hook and MCP output, `LAUNCH_FIXES.md`), and wording that reads like an instruction is withheld.

## Grading

The report shows two grades: **Security basics** (secrets, database, access control, payments, AI costs) and **Launch readiness** (email, monitoring, legal, first impressions). The first is called Security basics, not Security, because it never looks at XSS, SQL injection or other code vulnerabilities, or at vulnerable dependencies: an A there means the basics are in place, not that the app is secure. When it is A or B, the report says so in one line, and `--report` lists everything the scan can't see. In `--json` the field is still `grades.security`. Each is worked out from its categories with the same rules as the overall grade below, which `--verbose` and `--json` still show.

- **Category score** = 100 − 50 per critical finding − 15 per warning.
  - Any critical finding caps the category at 39, which is an F.
  - Without a critical finding the score never drops below 40, so warnings alone cannot produce an F.
- **Overall score** is the weighted average of the categories that ran:
  - Weights: secrets (3), database (3), access control (3), payments (3), costs (2), email (1), monitoring (1), legal (1), and first impressions (1).
  - Categories that do not apply, or are skipped with `--only` / `--skip`, are excluded.
- **Caps on the overall score:**
  - Any critical finding anywhere caps the overall score at 39 (F).
  - Any warning caps it at 89, so an A requires zero warnings and zero critical issues.
  - A Supabase, Firebase or Appwrite app whose access rules are not in the files is also capped at 89, and its Security basics grade with it, because the checks for those rules could not run. Other categories that were not checked, including other databases, are named in the report and do not cap the grade.
- **Grade tiers:** A ≥ 90, B ≥ 75, C ≥ 60, D ≥ 40, F < 40.
- "Check yourself" items do not alter the numerical grade. Baseline findings count toward the grade for awareness, but are ignored by the `--ci` exit code.

## Privacy and network use

Launch Doctor analyzes your codebase locally on your device. Your source code, findings, and credentials are never uploaded to any remote server. Detected secrets are masked in reports (for example, `sk_live_…exe9`).

- **Dependency check (`--online`, off by default):** sends package names and versions, and nothing else, to OSV.dev (`POST /v1/querybatch` and `GET /v1/vulns/<id>`) for the packages your code imports, and the names of unscoped dependencies to the npm registry (`GET /<name>`) to see whether they exist. No file, path, project name or code is sent. If the network fails the check says it was not done. It is not used by the MCP server, the hooks, `--demo` or `--changed`/`--staged`.
- **Email DNS validation:** Without `--online`, this is the only network check a folder scan performs. When your project sends transactional email and a domain is identified (either discovered in code or specified via `--domain`), Launch Doctor queries your system DNS resolver for NS and TXT records (including root SPF, `send.<domain>`, `_dmarc.<domain>`, and common DKIM selectors). No code or private data is transmitted. Pass `--offline` to disable DNS lookups entirely. The `--demo` command never touches the network.
- **Live site scan (`scan <url>`):** sends ordinary `GET` requests to the address you give, to the JavaScript files and source maps that page loads (which may be on another domain, such as a CDN), and to your Supabase project when the page uses one. For the Supabase test it sends the public anon key it found in your page back to your own Supabase project. Nothing else is sent, and nothing is uploaded. When the address you give is a public site, the scan never sends a request to a private or local network address (your router, the cloud metadata address, `localhost`), even if the page or a redirect points there; you can still scan your own dev server by giving its address. Each request connects only to the address that was checked for it, so a DNS server can't switch it to a private one afterwards (DNS rebinding). See [SECURITY.md](../SECURITY.md) for the details.
- **No telemetry:** Launch Doctor does not collect usage data or phone home.
- **Git history analysis (`--history`):** Runs local `git log` commands directly on your system without network requests.
- **Pull request comments (`--pr-comment`):** calls the GitHub API with the workflow's token to read the pull request's changed files and post comments. It only runs on GitHub Actions and sends finding titles, explanations, fix prompts and file paths, never your source code.
- **MCP server (`mcp`):** talks to your AI tool over stdin and stdout only; it opens no port. Its project tools make no network requests at all (no email DNS lookups) and only read inside the folder the server started in. Only `scan_url` uses the network: the requests to the site you name, which must be a public site.
- **Hooks (`init --hooks`):** the hooks themselves make no network requests beyond `npx --yes "launch-doctor@X.Y.Z"` (the exact version that set them up), which downloads the package from the npm registry the first time if it isn't installed. `--changed` and `--staged` skip the email DNS lookups.
- **Grade history and badge (`--record`):** written to `.launchdoctor/` in your project. No badge service is involved and nothing is sent anywhere.
- **Scheduled monitoring (`init --monitor`):** the workflow runs on GitHub's servers and makes the same requests as the commands it runs (`npx`, the email DNS lookups, and `scan` when `LAUNCH_DOCTOR_URL` is set), then pushes its commit to the `launch-doctor-grades` branch of your repository.
- **Package installation:** standard `npx` retrieval via the npm registry.
