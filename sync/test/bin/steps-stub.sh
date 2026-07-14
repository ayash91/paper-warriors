#!/usr/bin/env bash
# Stub replacement for sync/steps.sh, used via STEPS_SH= to test run-sync.sh's
# orchestration (naming, staging, validation, protocol emission) without a
# real browser or the real agent-browser stub.
#
# Controlled by STUB_STEPS_MODE:
#   success        writes all five given paths, exits 0
#   exit2          writes nothing, exits 2 (not logged in)
#   exit3          writes nothing, echoes a step name, exits 3
#   exit3-quotes   like exit3 but the step name has quotes/newline-shaped text
#   four-of-five   writes only the first four of the five given paths, exits 0
#   fail-until-healed  exits 3 naming the Orders step UNLESS HEAL_MARKER_FILE
#                       exists, in which case it behaves like `success` — lets
#                       a stub heal agent "fix" the run by touching the marker

set -uo pipefail

MODE="${STUB_STEPS_MODE:-success}"
OUT=("$@")

case "$MODE" in
  success)
    echo "── Connect agent-browser to Chromium"
    for f in "${OUT[@]}"; do echo "stub,csv,row" > "$f"; done
    echo "── Done"
    exit 0
    ;;
  exit2)
    echo "── Verify logged in"
    exit 2
    ;;
  exit3)
    echo "── Export: Orders -> orders.csv"
    exit 3
    ;;
  exit3-quotes)
    printf '── Export: "Weird" Tab -> x.csv\n'
    exit 3
    ;;
  fail-until-healed)
    if [ -n "${HEAL_MARKER_FILE:-}" ] && [ -f "$HEAL_MARKER_FILE" ]; then
      echo "── Connect agent-browser to Chromium"
      for f in "${OUT[@]}"; do echo "stub,csv,row" > "$f"; done
      echo "── Done"
      exit 0
    fi
    echo "── Export: Orders -> orders.csv"
    exit 3
    ;;
  four-of-five)
    echo "── Connect agent-browser to Chromium"
    for i in "${!OUT[@]}"; do
      if [ "$i" -eq 4 ]; then continue; fi
      echo "stub,csv,row" > "${OUT[$i]}"
    done
    exit 0
    ;;
  *)
    exit 1
    ;;
esac
