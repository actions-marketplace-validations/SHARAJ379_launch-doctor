# CI integration

Part of the [Launch Doctor](../README.md) documentation.


The `npx launch-doctor init` command creates this GitHub Actions workflow:

```yaml
name: Launch Doctor
on: [pull_request]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
      - run: npx --yes launch-doctor@0.4.13 --ci
```

- **Severity gating:** By default, `--ci` exits with code 1 only on critical findings. Add `--fail-on warning` to fail builds on warnings as well.
- **Job summaries:** When running in GitHub Actions, Launch Doctor automatically writes a markdown summary (including overall grade, category scorecard, and itemized issues with their file and line) to the GitHub Actions job summary tab via `GITHUB_STEP_SUMMARY`.
- **Step outputs:** When `GITHUB_OUTPUT` is set, the `grade`, `score`, `critical` and `warnings` values are saved as step outputs.
- **Code scanning alerts:** Export findings to SARIF 2.1.0 format to populate alerts directly in your repository Security tab. The upload step needs permission to write security events, so add it to the job:

```yaml
    permissions:
      contents: read
      security-events: write
    steps:
      # ...checkout and setup-node as above...
      - run: npx launch-doctor --sarif launch-doctor.sarif --no-file
      - uses: github/codeql-action/upload-sarif@74c1aea9df7c0f02e9b7bfe4a8935abf2e5e3aa6 # v3.39.5
        if: always()
        with:
          sarif_file: launch-doctor.sarif
```

## Scheduled monitoring

A project can get worse without anyone opening a pull request. `npx launch-doctor init --monitor` adds `.github/workflows/launch-doctor-monitor.yml`, which every Monday (and whenever you start it from the Actions tab):

1. reads the grade history from the `launch-doctor-grades` branch, if it exists;
2. scans the project with `--record --ci`, so a critical problem fails the run and GitHub emails you;
3. if you have set a repository variable named `LAUNCH_DOCTOR_URL` (Settings → Secrets and variables → Actions → Variables), also runs `scan` on that address;
4. commits the updated `grades.json` and `badge.svg` to the `launch-doctor-grades` branch, also after a failed check, so the history shows the bad weeks too.

`launch-doctor-grades` is created on the first run as an orphan branch: it shares no history with your code and holds only those two files. Nothing is ever committed to your default branch, so the monitor works when `main` is protected and doesn't add weekly commits to it. The workflow needs `contents: write` to push to the grades branch; if a branch rule (for example one matching every branch) stops the workflow's token from pushing there, the save step fails and the checks still run. The workflow runs Launch Doctor pinned to the version that created it, like the hooks (see [Hooks and fast mode](ai-tools.md#hooks-and-fast-mode)).

## Pull request comments

The Launch Doctor GitHub Action reviews each pull request like a teammate would:

- **Inline comments** on the lines the pull request adds, each with the plain-English risk, a fix prompt you can paste into your AI tool, and the `launch-doctor-ignore` comment that silences it.
- **One summary comment** with the grade, what this pull request added, what was already in the project, and the category scorecard. It is edited in place on every push, not posted again.
- Findings that were already commented on are not repeated, findings in `.launchdoctor-baseline.json` are left out, and each run posts at most 20 inline comments (the rest are listed in the summary).
- `.launchdoctorignore` and `.launchdoctor-baseline.json` are read from the base branch (with `--config-from`), not from the pull request, so a pull request can't silence its own findings by adding lines to them. An ignore or baseline change takes effect once it is merged. Inline `launch-doctor-ignore` comments on lines the pull request adds or changes are ignored too (so are all comments in files it adds); comments that were already on the base branch keep working, even if the pull request moves them down the file. To accept a finding, merge the comment (or the ignore line) first.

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
      - uses: SHARAJ379/Launch-Doctor@v0.4.13 # or a commit SHA; v0 moves with every release
```

| Input | Default | Description |
|---|---|---|
| `path` | `.` | Folder to check, relative to the repository root |
| `fail-on` | `critical` | Lowest severity that fails the check: `critical`, `warning` or `never` |
| `comment` | `true` | Post the summary and inline comments on pull requests |
| `args` | | Extra options, for example `--offline --skip legal` |
| `github-token` | `${{ github.token }}` | Token used for the comments |

The action also sets the `grade`, `score`, `critical` and `warnings` outputs. Pull requests from forks get a read-only token, so they can't be commented on; the check still runs and the job summary still has the results.

Using the CLI directly instead? Add `--pr-comment` and pass the token: `npx launch-doctor --ci --pr-comment` with `env: GITHUB_TOKEN: ${{ github.token }}`.
