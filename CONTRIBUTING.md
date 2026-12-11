# Contributing to Launch Doctor

Thanks for helping. The goal is simple: catch the mistakes that hurt vibe-coded apps after launch, and explain them so anyone can fix them.

Please read the [Code of Conduct](CODE_OF_CONDUCT.md) first. Report security problems privately (see [SECURITY.md](SECURITY.md)), not in public issues.

## Setup

You need Node.js 22 or newer (the test command uses `node --test` glob patterns, and CI runs Node 22 and 24).

```bash
git clone https://github.com/SHARAJ379/Launch-Doctor.git
cd Launch-Doctor
npm install
npm test                  # compiles TypeScript, then runs every test
npm run doctor -- --demo  # run the CLI against the built-in sample app
npm run doctor -- ../some-app
```

Before opening a pull request, also run:

```bash
npm run typecheck         # tsc --noEmit
npm run lint              # Biome linter
npm run format            # Biome formatter (npm run format:check only reports)
```

CI runs `format:check`, `lint` and `typecheck` on every pull request.

**Inside this repository, `npx launch-doctor` cannot run the published package:** npx finds this folder's own `launch-doctor` and runs that (from `dist/`, as last built). To try the published release, run it from another folder. To use your working copy from Claude Code, register the MCP server under its own name, so it can't be mistaken for the published one, from the repository folder:

```bash
npm run build
claude mcp add launch-doctor-dev -- node dist/src/bin.cjs mcp
```

The server runs what is in `dist/`, so run `npm run build` after each change and restart the server.

## Project layout

```
src/
  cli.ts          command-line flags, the init subcommand, output files and exit codes
  index.ts        runDoctor(): runs every check, applies ignores and the baseline, grades the result
  project.ts      reads the project: files, dependencies, imports, git status, .launchdoctorignore
  comments.ts     comment-free view of a file (for "is X present?" checks)
  detect.ts       shared "does this app use X?" helpers
  routes.ts       route handlers, local imports they reach, and middleware matchers (used by costs and access)
  access.ts       request entry points for the access check: Server Actions, routes, Express, tRPC, Python views
  checks/         one file per category, plus common.ts helpers
  grade.ts        category scores, weights and letter grades
  baseline.ts     .launchdoctor-baseline.json fingerprints
  history.ts      --history git log scan
  report.ts       the terminal report
  fixes.ts        LAUNCH_FIXES.md
  sarif.ts        --sarif output
  summary.ts      GitHub Actions job summary
  github.ts       --pr-comment: pull request summary comment and inline review comments
  mcp.ts          `launch-doctor mcp`: the MCP server (JSON-RPC over stdio) and its tools
  live.ts         `launch-doctor scan <url>`
  init.ts         files created by `launch-doctor init`
  hooks-setup.ts  `init --hooks`: merges the Claude Code, Cursor and pre-commit hooks into existing files
  hook.ts         `launch-doctor hook <claude|cursor>`: what those hooks run
  changed.ts      `--changed` / `--staged`: which files git says changed
  demo.ts         the sample project used by --demo
test/             node:test tests; projects are built in temp folders
docs/             architecture.md: how a scan works today, and the design for 0.5.0
                  roadmap.md: the milestones after 0.5.0, the rules they follow, and what is not planned
                  coverage.md: the checks mapped to the OWASP Top 10, and what is not covered
action.yml        the GitHub Action (builds from source, then runs the CLI with --pr-comment)
```

## Adding a check, step by step

1. **Pick the file.** Add your check to the right category in `src/checks/`. For a new category, create a file that exports a `Check` and add it to `CHECKS` in `src/index.ts`. The category id must be kebab-case; it's what `--only` / `--skip` use.
2. **Detect the situation.** Use the `ProjectContext` helpers:
   - `ctx.uses('stripe')` / `ctx.imported('stripe')`: is a package installed / actually imported? (`'@sentry/'` matches a whole scope.)
   - `ctx.find(/regex/, filter)`: matches with file and line, on the raw text. Use it for secrets.
   - `ctx.findCode(/regex/, filter)` and `ctx.codeOf(file)`: the same, with comments removed. Use these when checking that something is *present* (a rate limiter, an auth check), so commented-out code doesn't count.
   - `ctx.isClient(file)`, `ctx.isWebApp`, and the `appCode`, `serverCode(ctx)`, `clientCode(ctx)` and `isRouteLike` filters in `checks/common.ts`.
3. **Push a finding.**
   - `id`: stable, kebab-case, describing the problem rather than the fix (`stripe-webhook-unverified`, not `add-constructevent`). People put ids in `.launchdoctorignore` and baselines, so never rename one.
   - Add the id to the check's `ids` array (a test fails if you forget).
   - `severity`: `critical` only if it can leak data, lose money or lose data; otherwise `warning`.
   - `title` and `why`: plain English for someone who has never read code. Say what happens to the user or their wallet, not what the code does.
   - `location`: file and line whenever you have them (they drive inline ignores, SARIF and the baseline).
4. **Write the `fixPrompt`.** It is pasted into an AI coding tool as is, so:
   - name the file and line, and what is wrong;
   - give numbered steps when there is more than one change;
   - name the concrete API or setting to use (`stripe.webhooks.constructEvent`, `alter table ... enable row level security`);
   - ask the AI to explain how to test the fix, and to rotate keys when something leaked;
   - never include a full secret (use `mask()`).
5. **Can't tell from code?** Add a `manual` checklist item instead of guessing.
6. **Test it.** Add a test in `test/` with `makeProject({...})`. Cover the case that should be reported and a close case that shouldn't. For bug fixes, add a regression test to `test/regressions.test.ts`.
7. **Run it on real apps.** A rule that is quiet on small test projects can still raise false alarms on real code. Before opening a pull request, run `node scripts/corpus.mjs diff` (see below) and look at every new finding. If one is a false alarm, fix the rule, lower it to a warning or a checklist item, or drop it.
8. **Document it.** Update the "What it checks" table in `docs/how-it-works.md` (and the short list in `README.md` if a category changes) and add a line under "Unreleased" in `CHANGELOG.md`.

## Testing against real apps

`scripts/corpus.json` lists about 50 public open-source apps (Next.js, Vite, SvelteKit, Remix, Express, FastAPI, Django, Flask, Firebase and Stripe samples), each pinned to one commit. None of their code is stored in this repository; it is cloned into `.corpus/`, which git ignores (or into the folder named by the `LAUNCH_DOCTOR_CORPUS_DIR` environment variable, see below). Only apps with an identified open-source license are listed, and each entry records its license.

```bash
npm run build
node scripts/corpus.mjs fetch          # clone the apps at their pinned commits (a few GB, once)
node scripts/corpus.mjs diff           # scan them and list new and disappeared findings per app
node scripts/corpus.mjs reports --check   # compare .launchdoctor/report.md of three apps with scripts/corpus-reports/
node scripts/corpus.mjs diff --update  # accept the new results as the snapshot (then commit it)
node scripts/corpus.mjs review         # print every finding, app by app
node scripts/corpus.mjs list           # the apps, their licenses and commits
```

`scripts/corpus-snapshot.json` holds the findings Launch Doctor reports on each app. After a rule change, `diff` shows exactly which findings it added or removed, so you can judge each one. Commit the updated snapshot together with the rule change. Pass app names to scan only some (`node scripts/corpus.mjs diff taxonomy juice-shop`), or `--check` to exit with code 1 when anything changed. To add an app, add it to `corpus.json` with the commit you want to pin, its license and a `kind`, then run `fetch` and `snapshot`.

**Keeping the corpus outside the repository (optional).** By default the apps live in `.corpus/` inside the repository, and nothing needs to be set. Set the `LAUNCH_DOCTOR_CORPUS_DIR` environment variable to another folder to keep them elsewhere, for example so editors and other tools that index the repository do not walk about 13,000 source files from the test apps. `fetch`, `snapshot`, `diff` and `review` then all use that folder. A relative path is taken from the folder you run the command in, and an empty value means the default. To move an existing corpus, move the `.corpus` folder (there is no need to clone again) and set the variable. For example in PowerShell, `setx LAUNCH_DOCTOR_CORPUS_DIR "C:\Users\you\ld-corpus"` (it applies to new terminals), or `export LAUNCH_DOCTOR_CORPUS_DIR=~/ld-corpus` in a shell profile. The snapshot does not depend on where the folder is.

**Accuracy labels.** `scripts/ground-truth/` holds hand-written labels for 12 of these apps: every critical and warning finding marked real, false alarm or unsure, plus known misses. `node scripts/accuracy.mjs` prints precision and recall per category (see [docs/accuracy.md](docs/accuracy.md)), and `--check` fails when a finding has no label or a labelled one is no longer raised. When a rule change moves findings on those apps, update the labels and the numbers in docs/accuracy.md in the same pull request, and say in it why each label changed.

## Stress tests

`scripts/stress/` runs Launch Doctor against hostile and very large inputs: huge projects, files shaped to make a regular expression backtrack, symlink loops, FIFOs, unreadable files, malicious git configs, strange file names, terminal escape sequences, hostile servers for `scan <url>`, and MCP requests to private addresses.

```bash
npm run build
node scripts/stress/run.mjs --list        # every scenario, and which are security scenarios
node scripts/stress/run.mjs --security    # the security scenarios only
node scripts/stress/run.mjs --smoke       # a quick subset; exits with code 1 if one fails
node scripts/stress/run.mjs --only X14,L15
```

The projects it generates go to `<system temp folder>/launch-doctor-stress` (or `STRESS_WORK`), outside the repository, because some contain symlink loops and a link to the root of the file system. Results go to `.stress/results.md` and `.stress/results.json`, which git ignores. Hostile servers listen on 127.0.0.1 only, and the scenarios that need other hosts replace `fetch` and DNS, so nothing leaves your machine. The git config scenario writes canary scripts and first checks that plain git commands run them, so "nothing ran" means something. Scenarios that need FIFOs or `/dev/zero` say "NOT TESTED on this host" on Windows. A full run takes about half an hour.

## Rules for test data

Never commit a string that looks like a real secret, even a fake one. GitHub push protection will block it, and it trains people to ignore warnings. Build keys at runtime instead: `fakeKey('sk_' + 'live_', 28)`.

## Tests and the GitHub Actions job summary

On GitHub Actions the environment holds `GITHUB_STEP_SUMMARY` and `GITHUB_OUTPUT`, and the CLI appends its report to both. A test that runs the CLI with the environment it inherited would write that report into the real job summary of the run. So:

- `npm test` loads `test/setup.ts` into every test file. It points both variables at empty stand-in files, on your machine too, and fails the file if anything writes to them. `test/setup.test.ts` checks that it does.
- A test that runs the CLI should build the child's environment with `cliEnv()` from `test/helpers.ts`, which leaves out everything GitHub Actions adds: `env: cliEnv({ NO_COLOR: '1' })`, not `{ ...process.env }`. Older tests that still spread `process.env` are safe because importing `test/helpers.ts` removes `GITHUB_STEP_SUMMARY`, `GITHUB_OUTPUT` and `GITHUB_EVENT_NAME` from the test process.
- A test of the summary or the step outputs gives the CLI its own temp files, for both variables: `cliEnv({ GITHUB_STEP_SUMMARY: summary, GITHUB_OUTPUT: outputs })`.
- To run one test file by hand, keep the guard: `node --test --import ./dist/test/setup.js dist/test/cli.test.js` (after `npm run build`).

## Writing style

- Short sentences, everyday words. "Anyone can read your users' data" beats "unauthorized data exfiltration risk".
- No emojis in code, output or docs (a test checks this).
- Don't make claims we can't back up. When unsure, say "may" or move it to the checklist.

## Commit messages

- Use the imperative mood and keep the subject under about 70 characters: "Check every Stripe webhook route on its own".
- Explain the *why* in the body: what was wrong, and what changes for users.
- Keep each commit to one logical change, and keep formatting-only changes in their own commit.

## Pull request checklist

- [ ] `npm test` passes
- [ ] New behaviour has tests (bug fixes have a regression test)
- [ ] New finding ids are added to the check's `ids` array
- [ ] `docs/how-it-works.md` (the "What it checks" table), `docs/limits.md` (with `src/coverage-blind-spots.ts`) and `docs/cli.md` (the CLI reference) updated if behaviour or flags changed
- [ ] `CHANGELOG.md` has a line under "Unreleased"
- [ ] No real-looking secrets in test data

## Releasing

1. Move the "Unreleased" notes in `CHANGELOG.md` under a new `## [x.y.z] - YYYY-MM-DD` heading, update the links at the bottom, and set the same version in `package.json` (`npm version x.y.z --no-git-tag-version`). In the same change, set the pinned versions in `README.md` to `x.y.z`: the MCP command (`launch-doctor@x.y.z`) and the Action (`SHARAJ379/Launch-Doctor@vx.y.z`). Do the same in `docs/ci.md` and `docs/ai-tools.md`. `npm test` fails if a pin in any of the three files differs from `package.json`. Also set `version` and `packages[0].version` in `server.json` (the MCP Registry file) to `x.y.z`; `npm test` fails if they differ from `package.json`.
2. Merge that to `main`, then tag the merge commit and push the tag: `git tag vx.y.z && git push origin vx.y.z`.
3. The Release workflow tests the tag, publishes to npm first (so a failed publish leaves no GitHub release and does not move `v0`), then creates the GitHub release from the CHANGELOG section and moves the `v0` tag so `uses: SHARAJ379/Launch-Doctor@v0` gets the new version. It publishes with [trusted publishing](https://docs.npmjs.com/trusted-publishers): the workflow proves who it is to npm with a short-lived GitHub token, so no npm token is stored anywhere, and the package gets a provenance statement that links it to the tag and the run. A version that is already on npm is skipped, so a re-run is safe.

One-time setup on npmjs.com (package settings, **Trusted publishing**): add a GitHub Actions publisher with the owner `SHARAJ379`, the repository `Launch-Doctor` and the workflow `release.yml`. Then set **Publishing access** to require two-factor authentication and disallow tokens, and delete the old `NPM_TOKEN` repository secret.

### Release checklist

A release is only done when every box is ticked. Publishing by hand from a laptop is not a release: it has no provenance, and the hooks, the CI workflow and the MCP setup that `init` writes all run an exact version from npm, so that version has to be the one built by the Release workflow.

- [ ] The npm trusted publisher is configured as above (owner `SHARAJ379`, repository `Launch-Doctor`, workflow `release.yml`). If the Release run fails with `ENEEDAUTH`, it isn't: fix that on npmjs.com and re-run the workflow, don't publish by hand.
- [ ] The Release workflow run for the tag is green, including the "Publish to npm" step.
- [ ] `npm view launch-doctor@<version> dist.attestations` prints a provenance statement (a `url` and a `provenance` entry with predicate type `https://slsa.dev/provenance/v1`). Empty output means the release is not done.
- [ ] `npm view launch-doctor dist-tags.latest` is the new version.
- [ ] Every GitHub Action in `.github/workflows/` and `action.yml` is still pinned by commit SHA with its tag in a comment (Dependabot updates both).
- [ ] `server.json` has the new version twice (`version` and `packages[0].version`); `test/server-json.test.ts` checks it.
- [ ] The pinned versions in `README.md` (the MCP command `launch-doctor@x.y.z` and the Action `SHARAJ379/Launch-Doctor@vx.y.z`), `docs/ci.md` and `docs/ai-tools.md` are the new version. `npm test` checks the pins in those three files against `package.json`, and checks that the CI example matches the `init` template.
