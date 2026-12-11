# Launch Doctor README demo, recorded with VHS (https://github.com/charmbracelet/vhs).
#
# Regenerate it after each release with the "Demo GIF" workflow
# (.github/workflows/demo-gif.yml), or locally from the repo root with:
#   vhs docs/demo/demo.tape
# Locally you need vhs, ttyd, ffmpeg, bash and Node.js 22 or newer. On Windows,
# VHS tends to start WSL's bash, so run it in Linux or WSL (or in the
# ghcr.io/charmbracelet/vhs Docker image with Node.js added) instead.
#
# It runs the published package from npm (`npx launch-doctor`), so record it
# once the release is on npm. Everything shown is the built-in sample app
# (`--demo`): nothing real is scanned.

Output docs/demo/demo.gif

Require npx

Set Shell "bash"
Set FontSize 16
# About 100 columns by 34 rows at this font size.
Set Width 1040
Set Height 760
Set Padding 16
Set Theme "Catppuccin Mocha"
Set TypingSpeed 60ms
Set Framerate 24
Set CursorBlink false

# Hidden setup: a plain prompt, an empty temporary folder (so npx runs the
# published package, not this checkout), and the package downloaded once so
# the recording does not show the npm install.
Hide
Type `export PS1='$ ' npm_config_update_notifier=false npm_config_fund=false; cd "$(mktemp -d)"; npx --yes launch-doctor --version >/dev/null 2>&1; clear`
Enter
Wait /^\$\s*$/
Show

# 1. The sample app report: banner, verdict, the two grades, FIX THESE FIRST.
# The scan itself (about a second) is hidden, and the report is shown from
# its first line, because it is taller than the terminal.
Type "npx launch-doctor --demo"
Sleep 500ms
Hide
Enter
Wait+Screen /Wrong finding/
ScrollUp 30
Show
Sleep 3.5s
ScrollDown 4
Sleep 150ms
ScrollDown 4
Sleep 150ms
ScrollDown 4
Sleep 150ms
ScrollDown 4
Sleep 5s

# 2. The first fix prompt, ready to paste into an AI coding tool.
Type "npx launch-doctor prompt 1 --demo"
Sleep 500ms
Enter
Wait+Screen /launch-doctor scan https/
Sleep 2.5s

# 3. A short pause with the report's Next section in view above the prompt.
ScrollUp 4
Sleep 3.5s
