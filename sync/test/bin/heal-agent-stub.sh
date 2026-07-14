#!/usr/bin/env bash
# Shared stub for the claude/codex/opencode symlinks in this directory, used
# by sync/test/run-tests.sh to exercise heal() dispatch without a real
# coding agent. Behavior controlled by env vars:
#
#   HEAL_ARGV_CAPTURE_FILE   if set, writes "<agent-name>\0<argv...>\0" here
#   HEAL_STUB_MODE           fix (touch HEAL_MARKER_FILE, exit 0) |
#                             noop (exit 0, fixes nothing) |
#                             fail (exit 1) |
#                             hang (sleep HEAL_STUB_HANG_SECONDS, exit 0)
#   HEAL_MARKER_FILE         path `fix` mode touches

set -uo pipefail

AGENT_NAME="$(basename "$0")"

if [ -n "${HEAL_ARGV_CAPTURE_FILE:-}" ]; then
  {
    printf '%s\0' "$AGENT_NAME"
    for a in "$@"; do printf '%s\0' "$a"; done
  } > "$HEAL_ARGV_CAPTURE_FILE"
fi

case "${HEAL_STUB_MODE:-noop}" in
  fix)
    [ -n "${HEAL_MARKER_FILE:-}" ] && : > "$HEAL_MARKER_FILE"
    exit 0
    ;;
  fail)
    exit 1
    ;;
  hang)
    sleep "${HEAL_STUB_HANG_SECONDS:-30}"
    exit 0
    ;;
  noop | *)
    exit 0
    ;;
esac
