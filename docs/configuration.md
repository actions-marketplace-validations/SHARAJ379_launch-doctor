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

Everything after a `#` is a comment. The file is read from the top of the folder you scan; one in a subfolder is not used.

### Ids and paths

Each line is either a finding id or a path:

- **A finding id** is a word of lowercase letters, digits and `-` that is not the name of a file or folder in the project. It hides that finding, or that "check yourself" item, in every file. Each fix in `LAUNCH_FIXES.md` names its id, and `npx launch-doctor explain <n>` shows it after the word `rule` (the value after `id` names one finding and is not what goes here). An id that matches no check produces a warning, to catch typos.
- **Anything else is a path pattern**, as is a bare word that names an existing file or folder. The matching files are not read at all, so nothing in them is reported, leaked keys included. They are listed as not checked.

### Path patterns

Patterns work much like `.gitignore`:

| Line | Leaves out |
|---|---|
| `legacy/` | the `legacy` folder or file, at any depth |
| `scripts/seed.ts` | that one file, from the top of the project |
| `/notes.txt` | `notes.txt` at the top only |
| `*.fixture.ts` | matching files at any depth |
| `**/fixtures/*.ts` | `.ts` files directly inside any `fixtures` folder |
| `!keep.fixture.ts` | nothing: it brings back a file an earlier line left out |

The last matching line wins. As in git, a `!` line cannot bring back a file whose folder is left out, because the folder is not opened.

### What ignoring does to the result

Hidden findings and files do not count toward the grade or fail `--ci`, and the report says how many items were hidden. Prefer the narrowest line that works: one inline comment before a path, a path before an id. To accept what is there today and still hear about new problems, use a [baseline](#baseline).

In a pull request check, the GitHub Action reads this file from the base branch, so a pull request cannot hide its own findings (see [CI](ci.md)).

Only the first 1,000 entries are used; if the file has more, the report says how many were skipped (and `--json` has `ignoreLinesSkipped`). The file is read only when it is a regular file in the project, not a symlink.

## Inline ignores

To silence a specific finding at a single line, without hiding it anywhere else, place a `launch-doctor-ignore <id>` directive on that line or the line directly above it. All directive styles are supported (`//`, `#`, `/* */`, `<!-- -->`, SQL `--`), and multiple ids can be separated by commas:

```ts
// launch-doctor-ignore stripe-test-key
const STRIPE_TEST_KEY = 'sk_test_...';
```

This works for findings that point at a line. A finding about the whole project (such as `no-error-tracking`) has no line, so silence it by id in `.launchdoctorignore`.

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
