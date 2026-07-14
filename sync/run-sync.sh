#!/usr/bin/env bash
# sync/run-sync.sh — orchestrates the agent-browser replay: Chrome lifecycle,
# steps.sh invocation, batch naming, stage-then-move, validation, heal, and
# the single-line refresh protocol on stdout.
#
# Usage:
#   sync/run-sync.sh            run a sync
#   sync/run-sync.sh --login    start the dedicated Chrome profile and print
#                                login instructions (does not sync)
#
# Protocol — stdout carries exactly one line, always the last thing printed:
#   {"result":"success","files":["paper-trading-positions-...csv", ...]}
#   {"result":"error","kind":"session-expired"|"ui-changed"|"transient","message":"...","step":"..."}
# Everything else (progress, steps.sh output, heal output) goes to stderr and
# sync/scrape.log — never to stdout — so a caller reading stdout never has to
# guess which line is the protocol line.

set -uo pipefail

SYNC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SYNC_DIR/.." && pwd)"

LOG_FILE="${LOG_FILE:-$SYNC_DIR/scrape.log}"
STAGING_DIR="${STAGING_DIR:-$SYNC_DIR/staging}"
DATA_DIR="${DATA_DIR:-$REPO_ROOT/data}"

# ── config: env var → sync/sync.env → defaults ──────────────────────────────
# A real environment variable must win over sync.env (R8), but plain
# `source sync.env` would unconditionally overwrite anything already in the
# environment — so any config var already set is snapshotted first and
# restored after sourcing.
CONFIG_VARS=(AB_SESSION CDP_PORT TV_PROFILE CHROMIUM_BIN MAX_RETRIES HEAL_AGENT DEADLINE_SECONDS CHROME_DISPLAY CHROME_WAYLAND_DISPLAY)
declare -A _env_preset
for _v in "${CONFIG_VARS[@]}"; do
  if [ -n "${!_v+x}" ]; then
    _env_preset[$_v]="${!_v}"
  fi
done

SYNC_ENV_FILE="${SYNC_ENV_FILE:-$SYNC_DIR/sync.env}" # injectable for tests
if [ -f "$SYNC_ENV_FILE" ]; then
  set -a
  # shellcheck disable=SC1090,SC1091
  source "$SYNC_ENV_FILE"
  set +a
fi

for _v in "${CONFIG_VARS[@]}"; do
  if [ -n "${_env_preset[$_v]+x}" ]; then
    printf -v "$_v" '%s' "${_env_preset[$_v]}"
  fi
done
unset _v

AB_SESSION="${AB_SESSION:-tv}"
CDP_PORT="${CDP_PORT:-9222}"
TV_PROFILE="${TV_PROFILE:-$HOME/tv-export/cdp-profile}"
CHROMIUM_BIN="${CHROMIUM_BIN:-/usr/lib/chromium/chromium}"
MAX_RETRIES="${MAX_RETRIES:-2}"
HEAL_AGENT="${HEAL_AGENT:-auto}"
DEADLINE_SECONDS="${DEADLINE_SECONDS:-1080}" # ~18 min self-imposed budget, under the 20-min CHILD_TIMEOUT_MS (R12)
# Captured explicitly (rather than left to plain inheritance) because the
# caller launching this script doesn't always have a desktop session in its
# own environment — e.g. the dashboard's refresh button spawns this via
# Node's child_process, which may not carry DISPLAY/WAYLAND_DISPLAY depending
# on how the dashboard server itself was started. Without an explicit value,
# Chrome silently renders off-screen instead of erroring, so a run can go
# "headless" without anyone noticing.
CHROME_DISPLAY="${CHROME_DISPLAY:-${DISPLAY:-}}"
CHROME_WAYLAND_DISPLAY="${CHROME_WAYLAND_DISPLAY:-${WAYLAND_DISPLAY:-}}"
STEPS_SH="${STEPS_SH:-$SYNC_DIR/steps.sh}"   # injectable for tests
CHROME_WAIT_TRIES="${CHROME_WAIT_TRIES:-20}"
CHROME_WAIT_SLEEP="${CHROME_WAIT_SLEEP:-1}"

FILE_SLUGS=(positions orders-all order-history-all balance-history trading-journal)

log() {
  local msg
  msg="[$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)] $*"
  echo "$msg" >&2
  mkdir -p "$(dirname "$LOG_FILE")"
  echo "$msg" >> "$LOG_FILE"
}

# ── JSON line emission — hand-escapes the message field so quotes/newlines in
# an error message can never break the single-line protocol contract (R11). ──
json_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/}"
  printf '%s' "$s"
}

emit_success() {
  local files_json="" first=1 f
  for f in "$@"; do
    if [ "$first" -eq 1 ]; then first=0; else files_json+=","; fi
    files_json+="\"$(json_escape "$f")\""
  done
  printf '{"result":"success","files":[%s]}\n' "$files_json"
}

emit_error() {
  local kind="$1" message="$2" step="${3:-}" line
  line="{\"result\":\"error\",\"kind\":\"$(json_escape "$kind")\",\"message\":\"$(json_escape "$message")\""
  if [ -n "$step" ]; then
    line+=",\"step\":\"$(json_escape "$step")\""
  fi
  line+="}"
  printf '%s\n' "$line"
}

# ── Chrome lifecycle (R5: never start a second Chrome on this profile) ─────
chrome_listening() {
  # AB_STUB_CHROME_LISTENING lets the test harness fake "already listening"
  # without a real Chrome process; unset/anything else falls through to a
  # real check.
  if [ "${AB_STUB_CHROME_LISTENING:-}" = "1" ]; then
    return 0
  fi
  curl -sf "http://localhost:$CDP_PORT/json/version" >/dev/null 2>&1
}

ensure_chrome() {
  if chrome_listening; then
    log "Chrome already listening on :$CDP_PORT (reused)"
    return 0
  fi
  if [ -z "$CHROME_DISPLAY" ] && [ -z "$CHROME_WAYLAND_DISPLAY" ]; then
    log "WARNING: no DISPLAY or WAYLAND_DISPLAY available — Chrome will launch off-screen (invisible) instead of headful. Set CHROME_DISPLAY/CHROME_WAYLAND_DISPLAY (env or sync.env) to your desktop session to see it."
  fi
  log "Launching Chromium (profile: $TV_PROFILE) on :$CDP_PORT (DISPLAY=${CHROME_DISPLAY:-<unset>} WAYLAND_DISPLAY=${CHROME_WAYLAND_DISPLAY:-<unset>})"
  DISPLAY="$CHROME_DISPLAY" WAYLAND_DISPLAY="$CHROME_WAYLAND_DISPLAY" \
    "$CHROMIUM_BIN" --user-data-dir="$TV_PROFILE" \
    --remote-debugging-port="$CDP_PORT" --remote-allow-origins='*' \
    --ozone-platform-hint=auto --no-first-run --no-default-browser-check \
    "https://www.tradingview.com/chart/" >>"$LOG_FILE" 2>&1 &
  disown 2>/dev/null || true
  local i
  for ((i = 0; i < CHROME_WAIT_TRIES; i++)); do
    chrome_listening && return 0
    sleep "$CHROME_WAIT_SLEEP"
  done
  return 1
}

# ── heal (R8/R9/R10): dispatch a coding agent to finish this run's downloads
# and patch sync/steps.sh, bounded by MAX_RETRIES and a per-agent timeout.
# heal() itself is never trusted — validate_batch()'s verification replay on
# the next loop iteration is the judge. ─────────────────────────────────────
HEAL_PROMPT_TEMPLATE="${HEAL_PROMPT_TEMPLATE:-$SYNC_DIR/heal-prompt.md}"
HEAL_TIMEOUT_SECONDS="${HEAL_TIMEOUT_SECONDS:-360}" # ~6 min per heal cycle

# Resolves which agent to dispatch: HEAL_AGENT env/sync.env value, or (if
# "auto"/unset) the first of claude/codex/opencode found via `command -v`.
# Echoes the agent name and returns 0, or returns 1 if none is available.
resolve_heal_agent() {
  local agent="${HEAL_AGENT:-auto}"
  if [ "$agent" != "auto" ]; then
    echo "$agent"
    return 0
  fi
  local candidate
  for candidate in claude codex opencode; do
    if command -v "$candidate" >/dev/null 2>&1; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}

# Fills in the heal prompt template. Uses plain bash substring replacement
# (not sed) so arbitrary log/step content — including `&`, `/`, backslashes —
# can never be misinterpreted as part of the replacement pattern.
build_heal_prompt() {
  local failed_step="$1"
  local log_tail
  log_tail="$(tail -n 60 "$LOG_FILE" 2>/dev/null)"
  local staging_list="" p
  for p in "${STAGE_PATHS[@]}"; do
    staging_list+="- $p"$'\n'
  done

  local template
  template="$(cat "$HEAL_PROMPT_TEMPLATE")"
  template="${template//\{\{FAILED_STEP\}\}/${failed_step:-unknown}}"
  template="${template//\{\{LOG_TAIL\}\}/$log_tail}"
  template="${template//\{\{STAGING_PATHS\}\}/$staging_list}"
  template="${template//\{\{PORT\}\}/$CDP_PORT}"
  printf '%s' "$template"
}

dispatch_heal_agent() {
  local agent="$1" prompt="$2"
  case "$agent" in
    claude)
      timeout "$HEAL_TIMEOUT_SECONDS" claude -p "$prompt" --allowedTools "Read,Edit,Bash" --max-turns 15
      ;;
    codex)
      timeout "$HEAL_TIMEOUT_SECONDS" codex exec --full-auto "$prompt"
      ;;
    opencode)
      timeout "$HEAL_TIMEOUT_SECONDS" opencode run "$prompt"
      ;;
    *)
      log "heal: unknown HEAL_AGENT '$agent'"
      return 1
      ;;
  esac
}

# Dispatches the resolved heal agent and waits for it to exit. The return
# value is informational only (logged) — a timeout or nonzero exit is just a
# failed cycle; the loop always re-validates on the next iteration rather
# than trusting the agent's own exit code (R10).
heal() {
  local agent="$1" failed_step="$2"
  log "heal: dispatching $agent for step '${failed_step:-unknown}'"
  local prompt
  prompt="$(build_heal_prompt "$failed_step")"
  if dispatch_heal_agent "$agent" "$prompt" >>"$LOG_FILE" 2>&1; then
    log "heal: $agent exited 0"
  else
    log "heal: $agent exited nonzero (failure or timeout)"
  fi
}

# ── batch naming (R1/R2): one base second-precision timestamp, five distinct
# milliseconds, so the dashboard groups all five as one Export Batch. ───────
compute_batch_names() {
  BASE_SEC="$(date -u +%Y-%m-%dT%H_%M_%S)"
  local base_ms
  base_ms="$(date -u +%3N)"
  FILE_NAMES=()
  STAGE_PATHS=()
  local i=0 slug ms name
  for slug in "${FILE_SLUGS[@]}"; do
    ms=$(printf '%03d' $(((10#$base_ms + i) % 1000)))
    name="paper-trading-${slug}-${BASE_SEC}.${ms}Z.csv"
    FILE_NAMES+=("$name")
    STAGE_PATHS+=("$STAGING_DIR/$name")
    i=$((i + 1))
  done
}

# ── replay: runs steps.sh into the staging paths, captures its exit code and
# the last "── <step>" line it printed (the failure-context echo). ──────────
run_replay() {
  local out_log
  out_log="$(mktemp)"
  # No set -e is active at the top level (see header), so no need to toggle
  # it around this call — capturing $? directly is enough.
  "$STEPS_SH" "${STAGE_PATHS[@]}" >"$out_log" 2>>"$LOG_FILE"
  STEPS_EXIT=$?
  cat "$out_log" >&2
  cat "$out_log" >> "$LOG_FILE"
  LAST_STEP="$(grep '^── ' "$out_log" | tail -1 | sed 's/^── //')"
  rm -f "$out_log"
}

# ── validate: structural existence check, then the deep parser-backed check
# via dashboard/scripts/validate-batch.ts (U3). A 0-byte file is NOT treated
# as a structural failure here — it's valid TradingView output for an empty
# state (e.g. no open positions), and the deep layer (which shares the
# dashboard's own parser) is what actually judges correctness per file type.
validate_batch() {
  local f
  for f in "${STAGE_PATHS[@]}"; do
    if [ ! -e "$f" ]; then
      log "validate: missing file: $f"
      return 1
    fi
  done

  # SKIP_DEEP_VALIDATE is for sync/test/run-tests.sh only: its stubbed
  # `agent-browser` writes placeholder CSV content, not real TradingView
  # exports, so it cannot pass the real parser. The deep parser itself is
  # covered by dashboard/scripts/validate-batch.test.ts (npm test -w
  # dashboard), not by this bash harness.
  if [ "${SKIP_DEEP_VALIDATE:-0}" = "1" ]; then
    return 0
  fi

  local deep_err
  deep_err="$(mktemp)"
  if ! (cd "$REPO_ROOT" && npm run validate-batch -w dashboard --silent -- "${STAGE_PATHS[@]}") >"$deep_err" 2>&1; then
    log "validate (deep parse) failed:"
    cat "$deep_err" >&2
    cat "$deep_err" >> "$LOG_FILE"
    rm -f "$deep_err"
    return 1
  fi
  rm -f "$deep_err"
  return 0
}

move_batch_to_data() {
  mkdir -p "$DATA_DIR"
  local f
  for f in "${STAGE_PATHS[@]}"; do
    mv "$f" "$DATA_DIR/"
  done
}

do_login() {
  if ! ensure_chrome; then
    echo "Failed to start Chrome on debug port $CDP_PORT." >&2
    return 1
  fi
  cat >&2 <<EOF

Chrome is running with the dedicated profile at $TV_PROFILE.
Log in to TradingView with your email and password (NOT "Sign in with
Google" — Google blocks automation-flagged browsers).

Once logged in, this profile stays authenticated for future syncs. Run
"npm run fetch" (or the dashboard refresh button) once you're logged in.
EOF
  return 0
}

main() {
  mkdir -p "$STAGING_DIR" "$(dirname "$LOG_FILE")"

  if [ "${1:-}" = "--login" ]; then
    do_login
    exit $?
  fi

  local deadline_epoch
  deadline_epoch=$(($(date +%s) + DEADLINE_SECONDS))

  if ! ensure_chrome; then
    emit_error "transient" "Chrome did not come up on debug port $CDP_PORT within the wait window."
    exit 4
  fi

  local attempt=0 kind
  LAST_STEP=""
  while :; do
    if [ "$(date +%s)" -ge "$deadline_epoch" ]; then
      emit_error "transient" "Global deadline (${DEADLINE_SECONDS}s) exceeded before completing the run." "$LAST_STEP"
      rm -rf "$STAGING_DIR"
      exit 4
    fi

    rm -rf "$STAGING_DIR"
    mkdir -p "$STAGING_DIR"
    compute_batch_names
    run_replay

    if [ "$STEPS_EXIT" -eq 2 ]; then
      emit_error "session-expired" "Not logged in to TradingView."
      rm -rf "$STAGING_DIR"
      exit 2
    fi

    if [ "$STEPS_EXIT" -eq 0 ] && validate_batch; then
      move_batch_to_data
      emit_success "${FILE_NAMES[@]}"
      exit 0
    fi

    kind="ui-changed"
    if [ "$STEPS_EXIT" -eq 4 ]; then
      kind="transient"
    fi

    if [ "$attempt" -ge "$MAX_RETRIES" ]; then
      emit_error "$kind" "Replay failed${LAST_STEP:+ at step \"$LAST_STEP\"} after $attempt heal attempt(s)." "$LAST_STEP"
      rm -rf "$STAGING_DIR"
      exit 3
    fi

    local heal_agent
    if ! heal_agent="$(resolve_heal_agent)"; then
      emit_error "$kind" "No heal agent found (HEAL_AGENT=${HEAL_AGENT:-auto}); install claude, codex, or opencode, or set HEAL_AGENT explicitly." "$LAST_STEP"
      rm -rf "$STAGING_DIR"
      exit 3
    fi

    attempt=$((attempt + 1))
    log "Attempt $attempt/$MAX_RETRIES: dispatching heal (last step: ${LAST_STEP:-unknown})"
    heal "$heal_agent" "$LAST_STEP" || true
  done
}

# Sourcing guard: sync/test/run-tests.sh sources this file to reach
# build_heal_prompt/resolve_heal_agent/etc directly, without triggering a
# real run.
if [ "${BASH_SOURCE[0]}" = "${0}" ]; then
  main "$@"
fi
