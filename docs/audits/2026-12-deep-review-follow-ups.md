# Deep review (December 2026): what 0.4.8 fixed and what is left

The pedantic review of 0.4.7 found 47 problems: 0 critical, 7 major, 20 minor and 20 nits. IDs below are the review's.

## Fixed in 0.4.8

**Majors** (all 7):
- C1, C2, C3, M1, M2 and Lb1 in #71;
- W1 in #73;
- also from #71/#72: the URL-scan minors L1 and L2.

**Minors:**
- C4 in #71: partial scans show no project grade;
- C5, C6, C9, M3, M4, W2, W3, X1 and Lb2 in this pull request;
- R1 and R4 in #74;
- R2 and R3 in #75 (the false alarms of `docs/accuracy.md`).

**Nits:**
- C15 (stale "version range" sentence in `init --mcp`) in this pull request;
- Lb3 (what `runDoctor` throws) in `docs/library.md`, in this pull request.

## Left as follow-ups

Each of these needs more than a small change, or a decision.

| ID | Sev | What | Why it is not in 0.4.8 |
|---|---|---|---|
| C7 | minor | A mistyped subcommand (`promt 1`) or option (`--verbos`) gets "Folder not found" / "Unknown option" with no suggestion. | Needs an edit-distance suggestion over every subcommand and flag, plus tests. |
| C8 | minor | An empty folder prints its message on stdout with exit 2. | With `--json` the message has to become JSON, and that needs a decision on the JSON shape for "no project here". |
| M5 | minor | `grade_path` lists the same fix set under several targets ("To reach D … giving B", "To reach C … giving B"). | Collapsing the targets changes the tool's text and structured result. It needs the next-step logic reworked with it. |
| W6 | minor | `docs/demo/demo.gif` still shows "Security F". | The GIF records the published package, so it can only be redrawn after a release reaches npm. Run the Demo GIF workflow then. |
| C10 | nit | `--copy` outside `prompt` says "Unknown option". | Small, but the option parser needs a list of options that belong to a subcommand. Do it with C7. |
| C11 | nit | `explain -1` reads the number as a flag. | Same parser change as C10. |
| C12 | nit | `explain 999` and `prompt 999` word the same mistake differently. | Share one message when C7 to C11 are done. |
| C13 | nit | The short report's Next block mixes `\` and `/` on Windows. | One display-path helper for all hints. |
| C14 | nit | Some hints say `launch-doctor …` without `npx` (`grades`, explain errors). | Sweep every user-facing command string. |
| C16 / L3 | nit | `scan --help` says "a few dozen" requests, the docs say "about 90", and neither counts redirects. | Compute the real maximum and state it once. |
| M6 | nit | `explain_finding {"id": ""}` prints "No finding with id ." | Add `minLength: 1` to the id schema, with tests across tools. |
| M7 | nit | "changed file(s)" next to `plural()` elsewhere. | Fold into a pass on partial-scan wording. |
| M8 | nit | `prompts/get launch-check` doesn't check `path`. | Prompts return text only; tools still refuse the path. Low value. |
| W4 | nit | The Action's `args` is word-split without `set -f`, so `*` expands. | Needs a test run of the Action with glob characters. |
| W5 | nit | The Action has no `security-grade` / `launch-grade` outputs. | A new output, to document and test in the Action job. |
| R5 | nit | `clerk-secret-key` and `stripe-live-key` share a regex (unconfirmed issue for apps using both). | Needs a reproduction first. |
| X2 | nit | The hook prints the internal title, not the display title. | Display titles are written for the terminal. Check they read well in an AI tool's context first. |
| X3 | nit | SARIF has no `helpUri` and no `partialFingerprints`. | Planned in the roadmap (R3, rule docs). |
| X4 | nit | `promptFor` is dead code used only by tests; about 70 exports are only used in their own file. | A cleanup PR with no behaviour change. |
| X5 | nit | `docs/roadmap.md` still says "the Security grade". | The roadmap is a design record; update it when M1 is planned. |
| X6 | nit | `docs/accuracy.md` said "released as 0.4.7" before 0.4.7 was on npm. | Rewritten for 0.4.8 in #75. Check it again at release. |
