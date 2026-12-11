# Configuration

Part of the [Launch Doctor](../README.md) documentation.


## `.launchdoctorignore`

One entry per line. Run `npx launch-doctor init` to generate a starter template.

```
no-error-tracking
no-account-deletion
legacy/
scripts/seed.ts
**/*.fixture.ts
```

A plain word without path characters represents a finding id. Anything containing `/`, `*`, or `.`, or matching an existing file or folder on disk, is treated as a path pattern. Finding ids that do not correspond to any known check produce a warning to catch typos. Only the first 1,000 entries are used; if the file has more, the report says how many were skipped (and `--json` has `ignoreLinesSkipped`). The file is read only when it is a regular file in the project, not a symlink.

## Inline ignores

To silence a specific finding at a single line, place a `launch-doctor-ignore <id>` directive on that line or the line directly above it. All directive styles are supported (`//`, `#`, `/* */`, `<!-- -->`, SQL `--`), and multiple ids can be separated by commas:

```ts
// launch-doctor-ignore stripe-test-key
const STRIPE_TEST_KEY = 'sk_test_...';
```

## Baseline

When adding Launch Doctor to an existing codebase, record current findings so CI checks focus exclusively on new issues:

```bash
npx launch-doctor --update-baseline
```

On subsequent runs:
- Matching findings are tagged with `baseline: true` in JSON output.
- They are summarized in terminal output as a single "N existing issues (baseline)" line.
- They are excluded from `--ci` / `--fail-on` failure checks.

Findings are tracked by check ID, file path, and a fingerprint of the offending line, preserving baseline matches even as line numbers shift. Run with `--no-baseline` to display all suppressed findings.

## Grade history and badge

`--record` saves the grade of a full scan so you can see whether the project is getting better or worse:

```bash
npx launch-doctor --record
npx launch-doctor grades        # the saved grades, newest first
```

- **History:** each run adds one entry to `.launchdoctor/grades.json`: the date, grade, score, the number of critical issues, warnings and things to check yourself, the Launch Doctor version, and the commit that was scanned. Nothing else is saved (no finding text, file names or keys), and only the newest 200 entries are kept.
- **Comparison:** once a grade is saved, every full scan shows it: under the two grades in the short report ("Overall grade F (38). Last recorded grade: B (82) on 30 Nov 2026"), and under the overall grade with `--verbose`.
- **Badge:** `--record` also redraws `.launchdoctor/badge.svg`. It is drawn locally, not by a badge service.

`--record` only works on a full scan of a real project: it is refused with `--changed`, `--staged`, `--only`, `--skip` and `--demo`, because their grades aren't comparable. Like other hidden folders, `.launchdoctor/` is never scanned.

**On GitHub, let [scheduled monitoring](ci.md#scheduled-monitoring) keep the history.** It stores `grades.json` and `badge.svg` on a separate `launch-doctor-grades` branch, never on your default branch, so you don't need to commit `.launchdoctor/` yourself (you can add it to `.gitignore`). Point your README badge at the file on that branch, replacing `<owner>/<repo>` with your repository (`init --monitor` prints the line with them filled in):

```markdown
![Launch Doctor grade](https://raw.githubusercontent.com/<owner>/<repo>/launch-doctor-grades/badge.svg)
```

The badge shows the grade from the last monitoring run. In a private repository, `raw.githubusercontent.com` addresses need a sign-in, so the badge may not show for visitors.
