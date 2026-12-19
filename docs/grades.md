# Reading your grade

Part of the [Launch Doctor](../README.md) documentation.

The report shows two letters:

- **Security basics:** secrets, database, access control, payments and AI costs (and dependencies, with `--online`).
- **Launch readiness:** email, monitoring, legal pages and first impressions.

A grade is about what this scan checked. **An A does not mean your app is secure**: the scan does not look for XSS, SQL injection or other bugs in your code. `--report` lists what it cannot see.

## What each letter means

| Grade | Score | What it usually means | What to do |
|---|---|---|---|
| A | 90 to 100 | Nothing found in what was checked | Work through the "check yourself" items |
| B | 75 to 89 | Warnings, but no critical problem; or database access rules that could not be checked | Fix the warnings, or check the rules in your dashboard |
| C | 60 to 74 | More warnings | Fix the warnings |
| D | 40 to 59 | Many warnings | Fix the warnings, starting with the first listed |
| F | 0 to 39 | At least one critical problem | Do not launch until it is fixed |

## The rules behind the letter

- One critical finding makes the grade an F, however good everything else is.
- One warning is enough to rule out an A.
- Warnings alone never give an F.
- A Supabase, Firebase or Appwrite app whose access rules are not in the files cannot get an A for Security basics, because those checks could not run.
- "Check yourself" items do not change the grade.

The exact scoring and weights are in [How it works](how-it-works.md#grading).

## When there is no letter, or less than you think

- **not checked:** nothing in that category could be verified, for example email DNS was not looked up. It has no grade and does not count. It has not passed.
- **`-`:** the folder has next to no code to judge, or is in a language that is not read.
- **`--changed`, `--staged`:** only some files were read, so the result is not a grade for the project.
- **Hidden findings** (`.launchdoctorignore`, inline comments) do not count. The report says how many items were hidden.
- **Baseline findings** still count toward the grade, although they do not fail `--ci`.

## The grade and CI

`--ci` does not look at the letter. It fails when there is a new critical finding, or, with `--fail-on warning`, any new warning. A B caused only by access rules that could not be checked does not fail a run.

To see whether the grade is improving, use [`--record`](configuration.md#grade-history-and-badge).
