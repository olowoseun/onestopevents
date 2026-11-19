#!/usr/bin/env bash
# Stop hook: Claude may only finish a turn with a green test suite.
#
# Exit 2 blocks the stop and feeds stderr back to Claude, so it keeps working on failures.
# When Claude is already continuing because of this hook (`stop_hook_active`), allow the stop
# so an unfixable failure can't loop forever.
set -uo pipefail

input="$(cat)"
active="$(printf '%s' "$input" | node -e '
  let s = ""; process.stdin.on("data", (c) => (s += c)).on("end", () => {
    try { process.stdout.write(String(JSON.parse(s || "{}").stop_hook_active === true)) }
    catch { process.stdout.write("false") }
  })')"
[ "$active" = "true" ] && exit 0

cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0

if output="$(npm test 2>&1)"; then
  exit 0
fi

{
  echo "npm test failed. Fix the underlying code (CLAUDE.md verification gate) before finishing."
  echo "--- last 60 lines ---"
  printf '%s\n' "$output" | tail -n 60
} >&2
exit 2
