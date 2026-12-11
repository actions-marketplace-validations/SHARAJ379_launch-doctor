# Security Policy

## Reporting a vulnerability

Please **do not** open a public issue for security problems.

Report them privately through GitHub's private vulnerability reporting:

1. Go to the [Security tab](https://github.com/SHARAJ379/Launch-Doctor/security) of this repository.
2. Click **Report a vulnerability**.
3. Describe the problem, how to reproduce it (a minimal project folder is ideal) and the impact you expect.

You should get a first reply within 7 days. Once the problem is confirmed, we'll agree on a fix and a disclosure date with you, and credit you in the release notes unless you'd rather stay anonymous.

## Supported versions

Launch Doctor is pre-1.0. Security fixes go into the latest release only.

| Version | Supported |
|---|---|
| Latest 0.x release | Yes |
| Older releases | No |

## What counts as a security bug

Launch Doctor reads projects that may not be yours or may not be trustworthy, so these count as security bugs:

- **Code execution while scanning.** Anything that makes Launch Doctor, or a tool it starts (such as `git`), run a program or code from the scanned folder. For example: a `.git/config` hook, a crafted file name, or a file that gets evaluated.
- **Leaking secrets.** A full API key, password or token printed to the terminal, `LAUNCH_FIXES.md`, `--json`, `--sarif`, the GitHub job summary or the baseline file. Keys must always be masked.
- **Unexpected network access.** Any request other than the ones listed below, or any of your code being sent anywhere. The expected network access is:
  - **Folder scan:** DNS lookups (NS and TXT records) for the email sending domain. `--offline` turns them off.
  - **`scan <url>`:** `GET` requests to the address you give, to the JavaScript files and source maps that page loads (which may be on another domain, such as a CDN), and to the Supabase project the page uses, with the public anon key found in the page. `--no-db` skips the Supabase requests. A scan that starts on a public site never sends a request to a private or local network address (see below).
  - **`--pr-comment` (and the GitHub Action):** calls to the GitHub API with the workflow's token, to read the pull request's changed files and post finding titles, explanations, fix prompts and file paths as comments.
  - **MCP server:** only `scan_url` uses the network, with the requests of `scan <url>`, and only for public sites. The project tools (`scan_project`, `rescan` and the others) make no requests at all, not even the email DNS lookups.

  `--demo` makes no network requests.
- **Writing outside the expected places.** Files written anywhere other than `LAUNCH_FIXES.md` (`LAUNCH_FIXES_LIVE.md` for `scan`), `.launchdoctor/report.md` (with `--report`), the `.launchdoctor/` line `init` adds to `.gitignore`, the `--out` / `--sarif` targets, `.launchdoctor-baseline.json`, `.launchdoctor/grades.json` and `.launchdoctor/badge.svg` (with `--record`), the files created by `init` (with `init --monitor`: `.github/workflows/launch-doctor-monitor.yml`) (with `init --hooks`: `.claude/settings.json`, `.cursor/hooks.json` and the git `pre-commit` hook, which are merged into rather than replaced), or the `GITHUB_STEP_SUMMARY` and `GITHUB_OUTPUT` files. This includes path traversal through crafted file names.
- **Denial of service.** A small, crafted project that makes a scan hang or use huge amounts of memory.

## Scanning a folder you don't trust

What Launch Doctor does to stay safe on a hostile project, and where the limits are.

- **Git settings.** A plain `git clone` never copies `.git/config` or `.git/info/attributes`, so a cloned repository can't change how git behaves. A project shipped together with its `.git` folder (a zip, a tarball, a copied folder) can, and some git settings run programs. Every git command Launch Doctor runs (in a plain scan, `--staged`, `--changed`, `--history`, `--config-from` and `init --hooks`) turns these off: `core.fsmonitor`, every filter driver the configuration defines (`clean`, `smudge`, `process`), textconv and external diff drivers (`diff.<driver>.textconv`, `diff.<driver>.command`, `diff.external`), the pager, signature checks (`log.showSignature`) and hooks. That holds wherever the attributes that select a driver come from (`.gitattributes`, `.git/info/attributes` or `core.attributesFile`). `--config-from` reads files from the ref with `git cat-file`, which applies no filters. If a driver's name can't be overridden safely, Launch Doctor doesn't run git in that folder at all, and every git command has a time limit. Git is never asked to look inside a submodule (`--ignore-submodules=all` on every diff and log): a submodule's own config, in `.git/modules/`, can name drivers the top repository's config doesn't. Before 0.4.4, `--changed` (and the MCP `rescan` and Cursor hook built on it) let `git diff` run `git status` inside submodules, where such a driver could run. The one exception is `init --hooks`, which reads your `core.hooksPath` to know where to install the pre-commit hook (reading it runs nothing). A test runs every mode against a repository whose settings point at canary programs and fails if any of them runs.
- **Special files and symlinks.** The scan reads only regular files: symlinks, FIFOs, devices and sockets in the project are skipped. `.launchdoctorignore` and `.launchdoctor-baseline.json` are read only when they are regular files in the project (a symlink to a file outside it, or to `/dev/zero`, counts as no file). A nested `.git` that is neither a folder nor a regular file is never opened. The files Launch Doctor writes (`LAUNCH_FIXES.md`, `LAUNCH_FIXES_LIVE.md`, the baseline, `--out` and `--sarif` targets, the files `init --hooks` merges into, and `--record`'s `.launchdoctor/grades.json` and `badge.svg`) are never written through a symlink or into a special file: such a file is reported and left alone. `--record` also refuses a `.launchdoctor` that is a symlink rather than a folder. `.launchdoctor/grades.json` is read the same way as the baseline, and every entry in it is checked (grade, numbers, date, version and commit hash) and dropped if anything looks wrong, so text from it never reaches the terminal.
- **Folders that are links.** No file is written through a folder that is a link: a `.launchdoctor`, `.github`, `.claude` or `.cursor` that points to another folder (a symlink, or a junction on Windows) is refused, and so is any other folder on the way to a file Launch Doctor writes. Before 0.4.4, `--report`, `init` and `init --hooks` wrote through such a folder.
- **Slow regular expressions.** Checks are regular expressions run on file contents, so a crafted file could make one backtrack. Contributors run the stress harness's fuzzer (`node scripts/stress/run.mjs --only F01,F02`), and a test scans every input that has made a regex hang before. If you find a file that makes a scan take much longer than its size suggests, please report it as a security bug.
- **Text from scanned files in the output.** File names, table names and package names appear in findings. Terminal control characters and Unicode bidirectional controls are removed from every report. In Markdown output (pull request comments, the job summary, `LAUNCH_FIXES.md`), that text is escaped so it can't @mention people, add links or images, or inject HTML; fix prompts stay in code fences, where nothing renders.
- **Private network addresses in a live scan.** A deployed site chooses which URLs the scanner asks for next (script tags, source maps, redirects), so it could point the scanner at the cloud metadata address, your router or a service on your machine. Before every request, including every redirect hop (redirects are followed one at a time, at most 5), Launch Doctor resolves the host and refuses the request unless every address it resolves to is public. Refused: loopback, private ranges, carrier-grade NAT, link-local (including `169.254.169.254`), reserved and multicast ranges, `localhost` and `*.localhost`, IPv6 loopback, unique local and link-local addresses, and IPv4 addresses written inside IPv6 (mapped, NAT64, 6to4). Other spellings of an IPv4 address (decimal `2130706433`, hex `0x7f000001`, octal `0177.0.0.1`, short `127.1`) are turned into the normal form before the check. The report says when requests were skipped.
  - With the CLI, you can still scan a private address you type yourself (your dev server on `localhost:3000`); that scan may then load what the page points to on your network.
  - The MCP `scan_url` tool only accepts public sites, because an AI tool chooses the address there and a prompt injection could choose it for you.
  - **DNS rebinding:** each request connects only to the addresses that were checked for it. The name is looked up once per request (and once per redirect hop), and the connection is made with that answer instead of a second lookup, so a DNS server that answers the check with a public address and the connection with a private one gets nowhere. The host name is still used for the `Host` header and for HTTPS (the server name and the certificate check). Before 0.4.1, `fetch` looked the name up again when it connected, so this was a known gap.
- **MCP tools stay in their folder.** Every MCP tool reads only inside the folder the server was started in (or the folder given to `launch-doctor mcp`). A `path` outside it is refused, and so is a link inside it (a symlink, or a junction on Windows) that leads outside it: the real paths are compared, not only the text. Before 0.4.4 such a link was followed. The tools only read, and keys in their results are masked.

These are **not** security bugs (please open a normal issue instead):

- Launch Doctor missing a problem in your app (a false negative), or flagging something that's fine (a false positive). Use the *False positive* or *Bug report* issue templates.
- Vulnerabilities in the apps Launch Doctor scans. Launch Doctor's job is to point those out, not to fix them.
