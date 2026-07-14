#!/usr/bin/env bash
# sync/test/run-tests.sh — plain-bash harness for the sync engine (U1/U2/U4).
#
# Exercises sync/steps.sh, sync/run-sync.sh, and heal() against the stubbed
# `agent-browser` in sync/test/bin/, plus stub HEAL_AGENT binaries. No real
# browser or network involved.

set -uo pipefail

TEST_DIR="$(cd "$(dirname "$0")" && pwd)"
SYNC_DIR="$(cd "$TEST_DIR/.." && pwd)"
STUB_BIN="$TEST_DIR/bin"

PASS=0
FAIL=0

pass() { PASS=$((PASS + 1)); echo "  ok: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL: $1"; }

assert_eq() {
  local desc="$1" expected="$2" actual="$3"
  if [ "$expected" = "$actual" ]; then
    pass "$desc"
  else
    fail "$desc (expected [$expected], got [$actual])"
  fi
}

assert_contains() {
  local desc="$1" haystack="$2" needle="$3"
  if [[ "$haystack" == *"$needle"* ]]; then
    pass "$desc"
  else
    fail "$desc (expected to contain [$needle])"
  fi
}

new_state_dir() {
  mktemp -d "${TMPDIR:-/tmp}/sync-test-XXXXXX"
}

# ── U1: sync/steps.sh ────────────────────────────────────────────────────

echo "== steps.sh: success stub writes five files and exits 0 =="
STATE_DIR="$(new_state_dir)"
OUT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sync-test-out-XXXXXX")"
PATH="$STUB_BIN:$PATH" AB_STUB_MODE=success AB_STUB_STATE_DIR="$STATE_DIR" \
  "$SYNC_DIR/steps.sh" "$OUT_DIR/positions.csv" "$OUT_DIR/orders.csv" \
  "$OUT_DIR/order-history.csv" "$OUT_DIR/balance-history.csv" "$OUT_DIR/journal.csv" \
  >/tmp/steps-out.log 2>/tmp/steps-err.log
CODE=$?
assert_eq "exit code 0" "0" "$CODE"
FILES_OK=1
for f in positions orders order-history balance-history journal; do
  [ -f "$OUT_DIR/$f.csv" ] || FILES_OK=0
done
assert_eq "all five files written" "1" "$FILES_OK"
rm -rf "$STATE_DIR" "$OUT_DIR"

echo "== steps.sh: logged-out stub exits 2 without exporting =="
STATE_DIR="$(new_state_dir)"
OUT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sync-test-out-XXXXXX")"
PATH="$STUB_BIN:$PATH" AB_STUB_MODE=logged-out AB_STUB_STATE_DIR="$STATE_DIR" \
  "$SYNC_DIR/steps.sh" "$OUT_DIR/a.csv" "$OUT_DIR/b.csv" "$OUT_DIR/c.csv" "$OUT_DIR/d.csv" "$OUT_DIR/e.csv" \
  >/tmp/steps-out.log 2>/tmp/steps-err.log
CODE=$?
assert_eq "exit code 2" "2" "$CODE"
assert_eq "no download attempted" "" "$([ -f "$STATE_DIR/download-count" ] && cat "$STATE_DIR/download-count" || echo '')"
rm -rf "$STATE_DIR" "$OUT_DIR"

echo "== steps.sh: drift (auth undefined) exits 3 =="
STATE_DIR="$(new_state_dir)"
OUT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sync-test-out-XXXXXX")"
PATH="$STUB_BIN:$PATH" AB_STUB_MODE=drift AB_STUB_STATE_DIR="$STATE_DIR" \
  "$SYNC_DIR/steps.sh" "$OUT_DIR/a.csv" "$OUT_DIR/b.csv" "$OUT_DIR/c.csv" "$OUT_DIR/d.csv" "$OUT_DIR/e.csv" \
  >/tmp/steps-out.log 2>/tmp/steps-err.log
CODE=$?
assert_eq "exit code 3" "3" "$CODE"
rm -rf "$STATE_DIR" "$OUT_DIR"

echo "== steps.sh: fails on third export, exits 3 naming the step =="
STATE_DIR="$(new_state_dir)"
OUT_DIR="$(mktemp -d "${TMPDIR:-/tmp}/sync-test-out-XXXXXX")"
PATH="$STUB_BIN:$PATH" AB_STUB_MODE=fail-third-export AB_STUB_STATE_DIR="$STATE_DIR" \
  "$SYNC_DIR/steps.sh" "$OUT_DIR/positions.csv" "$OUT_DIR/orders.csv" \
  "$OUT_DIR/order-history.csv" "$OUT_DIR/balance-history.csv" "$OUT_DIR/journal.csv" \
  >/tmp/steps-out.log 2>/tmp/steps-err.log
CODE=$?
assert_eq "exit code 3" "3" "$CODE"
LAST_STEP_LINE="$(grep '── ' /tmp/steps-out.log | tail -1)"
assert_contains "last step line names the failing export" "$LAST_STEP_LINE" "Order history"
rm -rf "$STATE_DIR" "$OUT_DIR"

echo
echo "steps.sh: $PASS passed, $FAIL failed so far"

# ── U2: sync/run-sync.sh ─────────────────────────────────────────────────

STEPS_STUB="$STUB_BIN/steps-stub.sh"

new_run_dirs() {
  # Echoes: staging_dir data_dir log_file
  local staging data log
  staging="$(mktemp -d "${TMPDIR:-/tmp}/sync-test-staging-XXXXXX")"
  data="$(mktemp -d "${TMPDIR:-/tmp}/sync-test-data-XXXXXX")"
  log="$(mktemp "${TMPDIR:-/tmp}/sync-test-log-XXXXXX")"
  echo "$staging" "$data" "$log"
}

json_field() {
  # json_field <file> <js-expr-on-parsed-object>
  node -e "const d=JSON.parse(require('fs').readFileSync('$1','utf8')); console.log($2)"
}

echo "== run-sync.sh: success stub prints one success line, five files land in data/ =="
read -r STAGING DATA LOG < <(new_run_dirs)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=success \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=0 \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
CODE=$?
assert_eq "exit code 0" "0" "$CODE"
LINE_COUNT="$(wc -l < /tmp/run-sync-out.log)"
assert_eq "exactly one stdout line" "1" "$LINE_COUNT"
RESULT="$(json_field /tmp/run-sync-out.log "d.result")"
assert_eq "result is success" "success" "$RESULT"
FILE_COUNT="$(json_field /tmp/run-sync-out.log "d.files.length")"
assert_eq "five files reported" "5" "$FILE_COUNT"
TS_COUNT="$(node "$TEST_DIR/batch-timestamp-count.mjs" /tmp/run-sync-out.log)"
assert_eq "all five share one second-precision timestamp" "1" "$TS_COUNT"
DATA_FILE_COUNT="$(find "$DATA" -maxdepth 1 -name '*.csv' | wc -l)"
assert_eq "five files landed in data/" "5" "$DATA_FILE_COUNT"
rm -rf "$STAGING" "$DATA" "${LOG:?}"

echo "== run-sync.sh: exit-2 stub -> session-expired, staging discarded, data/ untouched =="
read -r STAGING DATA LOG < <(new_run_dirs)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=exit2 \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=2 \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
CODE=$?
assert_eq "exit code 2" "2" "$CODE"
KIND="$(json_field /tmp/run-sync-out.log "d.kind")"
assert_eq "kind session-expired" "session-expired" "$KIND"
assert_eq "staging discarded" "0" "$([ -d "$STAGING" ] && find "$STAGING" -maxdepth 1 -type f | wc -l || echo 0)"
assert_eq "data/ untouched" "0" "$(find "$DATA" -maxdepth 1 -type f | wc -l)"
rm -rf "$STAGING" "$DATA" "${LOG:?}"

echo "== run-sync.sh: exit-3 stub with heal disabled (MAX_RETRIES=0) -> ui-changed + step =="
read -r STAGING DATA LOG < <(new_run_dirs)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=exit3 \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=0 \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
CODE=$?
assert_eq "exit code 3" "3" "$CODE"
KIND="$(json_field /tmp/run-sync-out.log "d.kind")"
assert_eq "kind ui-changed" "ui-changed" "$KIND"
STEP="$(json_field /tmp/run-sync-out.log "d.step")"
assert_contains "step names the failing export" "$STEP" "Orders"
rm -rf "$STAGING" "$DATA" "${LOG:?}"

echo "== run-sync.sh: Chrome never comes up (bad CHROMIUM_BIN) -> transient =="
read -r STAGING DATA LOG < <(new_run_dirs)
CHROMIUM_BIN=/nonexistent/bad-chrome CDP_PORT=19222 CHROME_WAIT_TRIES=2 CHROME_WAIT_SLEEP=0 SKIP_DEEP_VALIDATE=1 \
  STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=success \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=0 \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
CODE=$?
assert_eq "exit code 4" "4" "$CODE"
KIND="$(json_field /tmp/run-sync-out.log "d.kind")"
assert_eq "kind transient" "transient" "$KIND"
rm -rf "$STAGING" "$DATA" "${LOG:?}"

echo "== run-sync.sh: only four of five files written -> validation fails, no partial batch =="
read -r STAGING DATA LOG < <(new_run_dirs)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=four-of-five \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=0 \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
CODE=$?
assert_eq "exit code 3 (validation failure)" "3" "$CODE"
assert_eq "no partial batch in data/" "0" "$(find "$DATA" -maxdepth 1 -type f | wc -l)"
rm -rf "$STAGING" "$DATA" "${LOG:?}"

echo "== run-sync.sh: message with quotes/newline-shaped text still yields one parseable JSON line =="
read -r STAGING DATA LOG < <(new_run_dirs)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=exit3-quotes \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=0 \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
CODE=$?
assert_eq "exit code 3" "3" "$CODE"
LINE_COUNT="$(wc -l < /tmp/run-sync-out.log)"
assert_eq "exactly one stdout line" "1" "$LINE_COUNT"
if node -e "JSON.parse(require('fs').readFileSync('/tmp/run-sync-out.log','utf8'))" 2>/tmp/json-parse-err.log; then
  pass "output parses as valid JSON"
else
  fail "output parses as valid JSON ($(cat /tmp/json-parse-err.log))"
fi
rm -rf "$STAGING" "$DATA" "${LOG:?}"

# ── U4: heal() dispatch ──────────────────────────────────────────────────

# A curated PATH containing just the coreutils resolve_heal_agent's tests
# need, deliberately excluding any directory that might contain a REAL
# claude/codex/opencode binary (this machine has both installed for normal
# use) — otherwise auto-detect and "no agent available" tests would silently
# find the real CLI instead of exercising the intended stub/absence.
SAFE_BIN="$(mktemp -d)"
for _tool in bash mkdir rm mv cat grep sed wc tail date mktemp timeout curl basename dirname cp env sleep true false find; do
  _t="$(command -v "$_tool" 2>/dev/null)"
  [ -n "$_t" ] && ln -sf "$_t" "$SAFE_BIN/$_tool"
done
unset _tool _t

read_null_sep_file() {
  # Reads a \0-separated argv-capture file into a bash array via nameref.
  local -n out="$1"
  out=()
  local part
  while IFS= read -r -d '' part; do
    out+=("$part")
  done < "$2"
}

echo "== heal(): HEAL_AGENT=claude invokes the claude CLI shape =="
STAGING=$(mktemp -d); DATA=$(mktemp -d); LOG=$(mktemp)
ARGV_FILE=$(mktemp)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 PATH="$STUB_BIN:$PATH" \
  STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=exit3 \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=1 \
  HEAL_AGENT=claude HEAL_STUB_MODE=noop HEAL_ARGV_CAPTURE_FILE="$ARGV_FILE" \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
read_null_sep_file CAPTURED "$ARGV_FILE"
assert_eq "claude stub was invoked" "claude" "${CAPTURED[0]:-}"
assert_contains "claude invoked with -p" "${CAPTURED[*]}" "-p"
assert_contains "claude invoked with --allowedTools" "${CAPTURED[*]}" "--allowedTools"
assert_contains "claude invoked with --max-turns" "${CAPTURED[*]}" "--max-turns"
rm -rf "$STAGING" "$DATA" "${LOG:?}" "$ARGV_FILE"

echo "== heal(): HEAL_AGENT=codex invokes the codex CLI shape =="
STAGING=$(mktemp -d); DATA=$(mktemp -d); LOG=$(mktemp)
ARGV_FILE=$(mktemp)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 PATH="$STUB_BIN:$PATH" \
  STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=exit3 \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=1 \
  HEAL_AGENT=codex HEAL_STUB_MODE=noop HEAL_ARGV_CAPTURE_FILE="$ARGV_FILE" \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
read_null_sep_file CAPTURED "$ARGV_FILE"
assert_eq "codex stub was invoked" "codex" "${CAPTURED[0]:-}"
assert_contains "codex invoked with exec" "${CAPTURED[*]}" "exec"
assert_contains "codex invoked with --full-auto" "${CAPTURED[*]}" "--full-auto"
rm -rf "$STAGING" "$DATA" "${LOG:?}" "$ARGV_FILE"

echo "== heal(): HEAL_AGENT=opencode invokes the opencode CLI shape =="
STAGING=$(mktemp -d); DATA=$(mktemp -d); LOG=$(mktemp)
ARGV_FILE=$(mktemp)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 PATH="$STUB_BIN:$PATH" \
  STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=exit3 \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=1 \
  HEAL_AGENT=opencode HEAL_STUB_MODE=noop HEAL_ARGV_CAPTURE_FILE="$ARGV_FILE" \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
read_null_sep_file CAPTURED "$ARGV_FILE"
assert_eq "opencode stub was invoked" "opencode" "${CAPTURED[0]:-}"
assert_contains "opencode invoked with run" "${CAPTURED[*]}" "run"
rm -rf "$STAGING" "$DATA" "${LOG:?}" "$ARGV_FILE"

echo "== resolve_heal_agent: env var beats sync.env beats auto-detect =="
TMP_SYNC_ENV=$(mktemp)
echo "HEAL_AGENT=codex" > "$TMP_SYNC_ENV"
RESULT="$(cd "$SYNC_DIR" && PATH="$STUB_BIN:$PATH" HEAL_AGENT=claude SYNC_ENV_FILE="$TMP_SYNC_ENV" bash -c 'source run-sync.sh; resolve_heal_agent' 2>/dev/null)"
assert_eq "env var (claude) beats sync.env (codex)" "claude" "$RESULT"
rm -f "$TMP_SYNC_ENV"

echo "== resolve_heal_agent: sync.env beats auto-detect =="
TMP_SYNC_ENV=$(mktemp)
echo "HEAL_AGENT=opencode" > "$TMP_SYNC_ENV"
RESULT="$(cd "$SYNC_DIR" && env -u HEAL_AGENT PATH="$STUB_BIN:$PATH" SYNC_ENV_FILE="$TMP_SYNC_ENV" bash -c 'source run-sync.sh; resolve_heal_agent' 2>/dev/null)"
assert_eq "sync.env (opencode) beats auto-detect (would pick claude)" "opencode" "$RESULT"
rm -f "$TMP_SYNC_ENV"

echo "== resolve_heal_agent: auto-detect picks the first available candidate =="
NARROW_BIN=$(mktemp -d)
ln -s "$STUB_BIN/heal-agent-stub.sh" "$NARROW_BIN/codex"
ln -s "$STUB_BIN/heal-agent-stub.sh" "$NARROW_BIN/opencode"
TMP_SYNC_ENV=$(mktemp)
: > "$TMP_SYNC_ENV"
RESULT="$(cd "$SYNC_DIR" && env -u HEAL_AGENT PATH="$NARROW_BIN:$SAFE_BIN" SYNC_ENV_FILE="$TMP_SYNC_ENV" bash -c 'source run-sync.sh; resolve_heal_agent' 2>/dev/null)"
assert_eq "auto-detect picks codex (claude absent, codex first of the rest)" "codex" "$RESULT"
rm -rf "$NARROW_BIN" "$TMP_SYNC_ENV"

echo "== run-sync.sh: no heal agent available -> immediate ui-changed, no wasted retry =="
STAGING=$(mktemp -d); DATA=$(mktemp -d); LOG=$(mktemp)
EMPTY_BIN=$(mktemp -d)
cp "$STEPS_STUB" "$EMPTY_BIN/steps-stub.sh"
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 PATH="$EMPTY_BIN:$SAFE_BIN" \
  STEPS_SH="$EMPTY_BIN/steps-stub.sh" STUB_STEPS_MODE=exit3 \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=2 \
  HEAL_AGENT=auto \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
CODE=$?
assert_eq "exit code 3" "3" "$CODE"
KIND="$(json_field /tmp/run-sync-out.log "d.kind")"
assert_eq "kind ui-changed" "ui-changed" "$KIND"
MESSAGE="$(json_field /tmp/run-sync-out.log "d.message")"
assert_contains "message mentions no heal agent found" "$MESSAGE" "No heal agent found"
rm -rf "$STAGING" "$DATA" "${LOG:?}" "$EMPTY_BIN"

echo "== heal(): fake healer that fixes the stub -> second validation passes -> success =="
STAGING=$(mktemp -d); DATA=$(mktemp -d); LOG=$(mktemp)
MARKER=$(mktemp -u)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 PATH="$STUB_BIN:$PATH" \
  STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=fail-until-healed HEAL_MARKER_FILE="$MARKER" \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=2 \
  HEAL_AGENT=claude HEAL_STUB_MODE=fix \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
CODE=$?
assert_eq "exit code 0" "0" "$CODE"
RESULT="$(json_field /tmp/run-sync-out.log "d.result")"
assert_eq "result is success" "success" "$RESULT"
rm -rf "$STAGING" "$DATA" "${LOG:?}" "$MARKER"

echo "== heal(): fake healer that does nothing -> retries exhaust -> ui-changed with original step =="
STAGING=$(mktemp -d); DATA=$(mktemp -d); LOG=$(mktemp)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 PATH="$STUB_BIN:$PATH" \
  STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=exit3 \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=2 \
  HEAL_AGENT=claude HEAL_STUB_MODE=noop \
  "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
CODE=$?
assert_eq "exit code 3" "3" "$CODE"
KIND="$(json_field /tmp/run-sync-out.log "d.kind")"
assert_eq "kind ui-changed" "ui-changed" "$KIND"
STEP="$(json_field /tmp/run-sync-out.log "d.step")"
assert_contains "step names the original failing export" "$STEP" "Orders"
rm -rf "$STAGING" "$DATA" "${LOG:?}"

echo "== build_heal_prompt: rendered prompt contains step, log tail, cheat-sheet, guardrails =="
STAGING=$(mktemp -d)
LOG=$(mktemp)
echo "some earlier log line" >> "$LOG"
PROMPT="$(cd "$SYNC_DIR" && STAGING_DIR="$STAGING" LOG_FILE="$LOG" DATA_DIR="$(mktemp -d)" bash -c '
  source run-sync.sh
  STAGE_PATHS=("'"$STAGING"'/paper-trading-positions-2026-01-01T00_00_00.000Z.csv")
  build_heal_prompt "Export: Orders -> orders.csv"
' 2>/dev/null)"
assert_contains "prompt contains failed step" "$PROMPT" "Export: Orders -> orders.csv"
assert_contains "prompt contains log tail content" "$PROMPT" "some earlier log line"
assert_contains "prompt contains the staging path" "$PROMPT" "paper-trading-positions-2026-01-01T00_00_00.000Z.csv"
assert_contains "prompt contains cheat-sheet section" "$PROMPT" "agent-browser cheat-sheet"
assert_contains "prompt contains the never-launch-a-browser guardrail" "$PROMPT" "NEVER launch a new browser"
assert_contains "prompt contains the never-rename-outputs guardrail" "$PROMPT" "NEVER rename or relocate"
rm -rf "$STAGING" "${LOG:?}"

echo "== heal(): healer runs past its timeout -> treated as a failed cycle, loop continues =="
STAGING=$(mktemp -d); DATA=$(mktemp -d); LOG=$(mktemp)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 PATH="$STUB_BIN:$PATH" \
  STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=exit3 \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=1 \
  HEAL_AGENT=claude HEAL_STUB_MODE=hang HEAL_STUB_HANG_SECONDS=5 HEAL_TIMEOUT_SECONDS=1 \
  timeout 30 "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
CODE=$?
assert_eq "exit code 3 (loop continued past the timed-out heal, then exhausted retries)" "3" "$CODE"
KIND="$(json_field /tmp/run-sync-out.log "d.kind")"
assert_eq "kind ui-changed" "ui-changed" "$KIND"
rm -rf "$STAGING" "$DATA" "${LOG:?}"

echo "== run-sync.sh: global deadline trips mid-loop -> protocol error, not a silent hang =="
STAGING=$(mktemp -d); DATA=$(mktemp -d); LOG=$(mktemp)
AB_STUB_CHROME_LISTENING=1 SKIP_DEEP_VALIDATE=1 PATH="$STUB_BIN:$PATH" \
  STEPS_SH="$STEPS_STUB" STUB_STEPS_MODE=exit3 \
  STAGING_DIR="$STAGING" DATA_DIR="$DATA" LOG_FILE="$LOG" MAX_RETRIES=5 \
  HEAL_AGENT=claude HEAL_STUB_MODE=noop DEADLINE_SECONDS=0 \
  timeout 30 "$SYNC_DIR/run-sync.sh" >/tmp/run-sync-out.log 2>/tmp/run-sync-err.log
CODE=$?
assert_eq "exit code 4 (deadline)" "4" "$CODE"
LINE_COUNT="$(wc -l < /tmp/run-sync-out.log)"
assert_eq "exactly one stdout line, no hang" "1" "$LINE_COUNT"
KIND="$(json_field /tmp/run-sync-out.log "d.kind")"
assert_eq "kind transient" "transient" "$KIND"
rm -rf "$STAGING" "$DATA" "${LOG:?}"

rm -rf "$SAFE_BIN"

echo
echo "Total: $PASS passed, $FAIL failed"

if [ "$FAIL" -gt 0 ]; then
  echo
  echo "FAILURES: $FAIL"
  exit 1
fi

echo
echo "All $PASS tests passed."
