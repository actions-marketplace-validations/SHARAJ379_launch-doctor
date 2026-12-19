<p align="center">
  <img src="https://raw.githubusercontent.com/SHARAJ379/Launch-Doctor/main/assets/logo.png" alt="Launch Doctor logo" width="96" height="96">
</p>

# Launch Doctor

Launch Doctor checks an app built with AI coding tools before you launch it. One command looks for common mistakes in AI-generated code, such as leaked secrets, open database rules, unprotected endpoints and unverified payment webhooks, then gives your project an A-F grade and a fix prompt for each problem it finds.

[![npm version](https://img.shields.io/npm/v/launch-doctor)](https://www.npmjs.com/package/launch-doctor)
[![CI](https://github.com/SHARAJ379/Launch-Doctor/actions/workflows/ci.yml/badge.svg)](https://github.com/SHARAJ379/Launch-Doctor/actions/workflows/ci.yml)
[![npm provenance](https://img.shields.io/badge/npm-provenance-blue)](https://www.npmjs.com/package/launch-doctor)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

![Launch Doctor demo: npx launch-doctor --demo, then npx launch-doctor prompt 1 --demo](https://raw.githubusercontent.com/SHARAJ379/Launch-Doctor/main/docs/demo/demo.gif)

Launch Doctor is for people who ship with AI coding tools and may not read every line of the generated code. Each problem is explained in plain English, with a prompt you can paste into Claude Code, Cursor, Lovable or Bolt. It needs no account, and your code never leaves your machine. (The opt-in `--online` check sends package names and versions, nothing else.)

**This is not a security audit, and an A is not proof that an app is secure.** Launch Doctor does not look for XSS or SQL injection, and checks vulnerable dependencies only if you run `--online` (see [what it doesn't check](#what-it-doesnt-check)).

## Quick start

You need Node.js 22 or newer.

```bash
npx launch-doctor           # checks YOUR project in the current folder
npx launch-doctor init      # add a .launchdoctorignore file and a GitHub Actions workflow
npx launch-doctor doctor    # check that Launch Doctor works here; reads only, writes nothing
npx launch-doctor --demo    # shows a built-in fake sample app full of mistakes (see below)
```

On Windows, run `npx` from a folder you trust.

`npx launch-doctor --demo` never reads your files, so use it only to see what a report looks like. If you see a Stripe or OpenAI key in a project that has none, you are probably looking at the `--demo` output.

The report shows a verdict, two grades (Security basics and Launch readiness) and the problems to fix first. `npx launch-doctor prompt 1 --copy` copies the first fix prompt, and every prompt is also saved to `LAUNCH_FIXES.md`. That file lists your app's weak spots, so Launch Doctor adds it to your `.gitignore` by default. If a key leaked, rotate it first; the report says where. Run it again to see the grade change.

`doctor` lists the Node version, what was read and not checked, damaged files and installed hooks, and exits 1 if it finds a problem. All commands and options, exit codes, and a full example report: [docs/cli.md](docs/cli.md).

## What it checks

Launch Doctor reads your project and looks for common mistakes that hurt apps after launch: leaked keys, open database rules, unprotected endpoints, unverified payment messages, AI endpoints that can run up your bill, email setup that lands in spam, and missing legal pages. It matches known patterns, so it finds many of these, not all of them.

- **Keys:** provider API keys and private keys written in code, secrets with a value written in as a fallback (`process.env.JWT_SECRET || "..."`) or as a constant, secrets in public variables (`VITE_`, `NEXT_PUBLIC_` and similar), committed `.env` files.
- **Database rules:** Supabase Row Level Security and policies (your SQL migrations are read in order, so a later `drop policy` or `alter policy` counts), Supabase Storage, Firebase rules, Convex and Appwrite permissions.
- **Access patterns:** handlers anyone can call that use your admin key (the Supabase service role, `auth.admin.*`) or send email to any address, endpoints that change data without checking who is calling, and records loaded by id without an owner check, one handler at a time.
- **Payments:** Stripe, Lemon Squeezy and Paddle webhooks that don't verify the signature, or verify the wrong body; Razorpay payments never verified on the server. Prices and amounts are not checked: a price set in the browser is not caught.
- **AI costs:** paid AI endpoints anyone can call, with no sign-in or rate limit, and AI keys used from the browser.
- **Launch readiness:** email sender setup, error tracking, legal pages, account deletion, template leftovers.
- **Your live site:** `npx launch-doctor scan https://myapp.com` checks the deployed site for exposed files, source maps, keys in the JavaScript and open Supabase tables. Only scan sites you own ([details](docs/live-scan.md)).

**What the report means:** anything that could not be read (a language it does not read, a file over 1 MB, an unreadable or damaged file, a path you ignored) is listed as **not checked**, never as passed. A project that cannot be graded shows no grade, not an A. More in [docs/limits.md](docs/limits.md).

Every check, and how the grades are worked out: [docs/how-it-works.md](docs/how-it-works.md).

## What it doesn't check

- **It is not a security review or a penetration test.** An A means none of the problems above were found.
- No XSS, SQL injection, CSRF, SSRF, `eval` or other code-level vulnerabilities.
- Known vulnerabilities in your dependencies, unless you run `--online`, which checks the npm packages your code imports against OSV.dev. It does not read `pnpm-lock.yaml` or `yarn.lock`, so use `npm audit`, Dependabot, Socket or Snyk too.
- It can't see your dashboards or production settings: your host's environment variables and the Supabase, Firebase and Stripe dashboards.
- It doesn't run your app. It reads your code with pattern rules, so it can raise false alarms and miss real problems.
- It is new: version 0.x, maintained by one person, and not yet used on many real projects.

The full list of limits: [docs/limits.md](docs/limits.md). How it is tested: [docs/accuracy.md](docs/accuracy.md).

## Use it with your AI tool

Launch Doctor is also an MCP server, so your AI tool can run the checks, read the findings and fix them with you. In Claude Code, from your project folder:

```bash
claude mcp add launch-doctor -- npx -y "launch-doctor@0.4.17" mcp
```

For Cursor, Claude Desktop and native Windows, `npx launch-doctor init --mcp` prints the setup, or see [docs/ai-tools.md](docs/ai-tools.md#mcp-server).

Then ask *"Run Launch Doctor on this project and fix what you can, one task at a time."* Clients that support MCP prompts also offer this as the `fix-my-app` prompt (in Claude Code: `/mcp__launch-doctor__fix-my-app`). It fixes one task at a time, checks each fix, and stops at anything only you can do, such as rotating a key.

`npx launch-doctor init --hooks` adds three checks:

- **Claude Code:** after each `Write`, `Edit` or `MultiEdit`, it checks that one file. Files changed by shell commands and notebook edits are not checked.
- **Cursor:** only when the agent finishes successfully, it checks every file changed since the last commit (this needs git).
- **git pre-commit:** it checks the staged files, and only critical problems stop the commit.

Details: [docs/ai-tools.md](docs/ai-tools.md#hooks-and-fast-mode).

## Use it in CI

The GitHub Action fails the check on critical problems and comments on pull requests with the risk and a fix prompt:

```yaml
name: Launch Doctor
on: [pull_request]
permissions:
  contents: read
  pull-requests: write
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: SHARAJ379/Launch-Doctor@v0.4.17
```

Inputs, SARIF code scanning and weekly monitoring: [docs/ci.md](docs/ci.md).

## Privacy and trust

- **It runs locally.** Your code, findings and keys are never uploaded. Keys are masked in reports (for example `sk_live_…exe9`).
- **No telemetry.** It collects no usage data.
- **Network use is small and listed.** A folder scan only makes email DNS lookups (`--offline` turns them off). `--online` is opt-in and sends package names and versions to OSV.dev and the npm registry, nothing else. `scan <url>` sends `GET` requests to the site you name. The full list is in [docs/how-it-works.md](docs/how-it-works.md#privacy-and-network-use).
- **Releases are built in the open.** Since 0.4.7, each release is published to npm from GitHub Actions with [npm provenance](https://docs.npmjs.com/generating-provenance-statements), so you can check which commit and workflow built it. It has no runtime dependencies.

## Learn more

- [CLI reference](docs/cli.md): every command, option and exit code, and an example report
- [Configuration](docs/configuration.md): `.launchdoctorignore`, inline ignores, the baseline, grade history and the badge
- [CI integration](docs/ci.md): GitHub Actions, SARIF, pull request comments and scheduled monitoring
- [AI coding tools](docs/ai-tools.md): fix prompts, hooks and fast mode, the MCP server
- [Live site scan](docs/live-scan.md): what `scan <url>` checks
- [Reading your grade](docs/grades.md): what A to F means, and when there is no letter
- [How it works](docs/how-it-works.md): the checks, the grading, the pipeline and network use
- [Limits](docs/limits.md): what it cannot do
- [Accuracy](docs/accuracy.md): measured results and how it is tested
- [Coverage](docs/coverage.md): the checks mapped to the OWASP Top 10
- [Using it as a library](docs/library.md) (experimental)
- [Roadmap](docs/roadmap.md), [architecture](docs/architecture.md) and the [MCP tools design](docs/mcp-tools.md)

Want a guided launch checklist? Try [Launch Kit](https://github.com/SHARAJ379/Launch-Kit), free Claude Code skills that use Launch Doctor.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) to set up the project and add checks. Everyone is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

Found a wrong finding? Please [report a false alarm](https://github.com/SHARAJ379/Launch-Doctor/issues/new?template=false_positive.yml) or [report a bug](https://github.com/SHARAJ379/Launch-Doctor/issues/new?template=bug_report.yml). A short code snippet that shows it (with any keys removed) helps most. Fixes are released as small patch versions. Until it is fixed, you can silence a finding with `.launchdoctorignore` or an inline `launch-doctor-ignore` comment ([configuration](docs/configuration.md)).

## Security

Please do not report security vulnerabilities in public issues. See [SECURITY.md](SECURITY.md) for how to report them privately.

## License

[MIT](LICENSE)

## Contributors

Thanks to everyone who has helped build Launch Doctor. Contributors are listed here once their pull request is merged.

- [@SHARAJ379](https://github.com/SHARAJ379): creator and maintainer
- [@namaysingh3925](https://github.com/namaysingh3925): early development (many early commits were made from his machine)

Want to be on this list? Reporting a false alarm with a small example is a great first contribution, and issues labelled `good first issue` or `help wanted` are a good place to start once there are some.
