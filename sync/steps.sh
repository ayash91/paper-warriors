#!/usr/bin/env bash
#
# sync/steps.sh — TradingView Paper Trading export replay (agent-browser CLI).
#
# Adapted from the recorded ~/tv-export/steps.sh. Chrome lifecycle and output
# file naming are owned by run-sync.sh; this script only drives the browser
# via agent-browser and writes to the five paths it is given.
#
# Usage:
#   sync/steps.sh <positions_out> <orders_out> <order_history_out> \
#                  <balance_history_out> <trading_journal_out>
#
# Exit codes:
#   0 = success, all five files written
#   2 = not logged in (window.is_authenticated === false)
#   3 = a step failed, or the auth signal itself is missing (undefined) — the
#       last "── <step>" line on stdout names what failed
#   4 = CDP/daemon unreachable (agent-browser could not connect)

set -uo pipefail

SESSION="${AB_SESSION:-tv}"
CDP_PORT="${CDP_PORT:-9222}"

if [ "$#" -ne 5 ]; then
  echo "Usage: $0 <positions_out> <orders_out> <order_history_out> <balance_history_out> <trading_journal_out>" >&2
  exit 3
fi

POSITIONS_OUT="$1"
ORDERS_OUT="$2"
ORDER_HISTORY_OUT="$3"
BALANCE_HISTORY_OUT="$4"
TRADING_JOURNAL_OUT="$5"

# PATH in run-sync.sh's execution context (e.g. cron/headless) may not
# include wherever agent-browser was npm-installed, even though it's on
# PATH in an interactive shell — resolve a concrete binary once up front
# instead of trusting bare `agent-browser` at call time.
resolve_agent_browser() {
  if command -v agent-browser >/dev/null 2>&1; then
    command -v agent-browser
    return 0
  fi
  local candidate
  for candidate in \
    "$HOME/.npm-global/bin/agent-browser" \
    "$HOME/.local/bin/agent-browser" \
    "$HOME/.agents/skills/agent-browser/agent-browser" \
    "$HOME/.claude/skills/agent-browser/agent-browser"; do
    if [ -x "$candidate" ]; then
      echo "$candidate"
      return 0
    fi
  done
  return 1
}
AGENT_BROWSER_BIN="$(resolve_agent_browser)" || {
  echo "agent-browser: command not found (checked PATH and known install locations)" >&2
  exit 4
}

ab()   { "$AGENT_BROWSER_BIN" --session "$SESSION" "$@"; }
step() { echo "── $*"; }

CURRENT_STEP="init"
fail_step() {
  local code="$1"
  echo "STEP FAILED (exit $code): $CURRENT_STEP" >&2
  exit "$code"
}

# ── 1. attach ────────────────────────────────────────────────────────────
CURRENT_STEP="Connect agent-browser to Chromium (CDP :$CDP_PORT)"
step "$CURRENT_STEP"
if ! ab connect "$CDP_PORT" >&2; then
  fail_step 4
fi
# When run-sync.sh just launched a fresh Chrome, the initial page (loaded
# from the launch command's URL) may still be mid-navigation at this exact
# point — ensure_chrome only waits for the CDP port to answer, not for the
# page itself. Checking auth before this settles reads a blank/loading page
# and misreports drift. This wait is a near no-op when Chrome was reused
# (page already loaded).
ab wait --load networkidle >&2 || true

# ── 2. auth check — distinguishes false (logged out) from undefined (drift) ──
# Evaluating the raw expression (not a function returning a JS string) matters:
# agent-browser's eval JSON-serializes its result, so a returned *string* like
# 'true' prints quoted ("true") and would never match the bare-word case
# arms below. The raw boolean prints unquoted; a missing/undefined value
# prints as the literal "null" (JSON has no "undefined"), which the
# catch-all arm treats as drift.
CURRENT_STEP="Verify logged in"
step "$CURRENT_STEP"
AUTH_STATE="$(ab eval "window.is_authenticated" 2>/dev/null | tail -1 | tr -d '[:space:]')"
case "$AUTH_STATE" in
  true) : ;;
  false)
    echo "Not logged in — sign in to TradingView in the Chromium window first" >&2
    exit 2
    ;;
  *)
    echo "Auth signal drift: window.is_authenticated is '$AUTH_STATE', expected true/false" >&2
    exit 3
    ;;
esac

# From here on, any step failure is a UI/selector drift — exit 3, naming the step.
# -E (errtrace) is required for the ERR trap to fire inside export_tab below;
# without it, a failure in a function is silently swallowed by -e's own exit.
trap 'fail_step 3' ERR
set -Ee

# ── 2. connect Paper Trading broker (only if not already connected) ─────────
CURRENT_STEP="Open the chart"; step "$CURRENT_STEP"
ab open "https://www.tradingview.com/chart/"
ab wait --load networkidle

CURRENT_STEP="Check broker connection"; step "$CURRENT_STEP"
# The bottom account-manager bar's Paper Trading entry (data-qa-id="paper_trading")
# is present whether or not that panel is expanded, unlike "Account margin" /
# "Account balance" text, which only renders once the panel is open — text-matching
# body innerText here false-negatived on an already-connected, collapsed panel.
# Checked twice with a brief gap: this element has been observed to appear
# transiently right after navigation before the app confirms the broker
# session is actually gone, so a single check can false-positive.
broker_connected () {
  ab eval "(()=>!!document.querySelector('button[data-qa-id=\"paper_trading\"]'))()" 2>/dev/null | tail -1 | tr -d '[:space:]'
}
CONNECTED="$(broker_connected)"
if [ "$CONNECTED" = "true" ]; then
  ab wait 1500
  CONNECTED="$(broker_connected)"
fi
if [ "$CONNECTED" = "true" ]; then
  echo "   already connected"
else
  CURRENT_STEP="Open 'Trade with your broker' picker, pick Paper Trading"; step "$CURRENT_STEP"
  # This live TradingView UI has shown flaky timing around this specific
  # modal (its tile click intermittently reports "Element not found" even
  # right after the modal's own header-text wait resolves). Retrying the
  # whole open-picker-then-pick-tile sequence from scratch, rather than
  # just the inner click, recovers from the picker having silently closed
  # between the two steps.
  #
  # Waiting on the heading text "Trade with your broker" is ambiguous: the
  # "Trade" button's own hover tooltip reads the identical string, and it
  # appears well before the actual picker modal opens — reproduced live via
  # screenshot, where the tooltip was showing but no broker cards existed
  # yet in the DOM. `ab wait --text` matches either occurrence and often
  # resolves on the tooltip, so the tile click below then fires against a
  # picker that was never opened ("Element not found"). Waiting directly for
  # "Paper Trading" — which only exists once the real modal has rendered —
  # removes the ambiguity instead of adding a settle delay after a wait that
  # can be satisfied by the wrong element.
  for _ in 1 2 3 4 5; do
    # Every command in this attempt must be inside the if-guard: under
    # set -Ee, an unguarded command failing here (observed live: "element
    # covered by <button>") fires the ERR trap immediately and aborts the
    # whole script — the retry loop never gets a second attempt.
    if ab find role button click --name "Trade" --exact && ab wait --text "Paper Trading" && ab find text "Paper Trading" click; then
      ab wait 800
      [ "$(broker_connected)" = "true" ] && break
    fi
    ab wait 500
  done
  if [ "$(broker_connected)" != "true" ]; then
    fail_step 3
  fi
fi

# ── 3. make sure the account panel is expanded ──────────────────────────────
CURRENT_STEP="Open the account manager panel"; step "$CURRENT_STEP"
panel_expanded () {
  ab eval "(()=>/Balance history|Trading journal/.test(document.body.innerText)?'y':'')()" 2>/dev/null | tail -1 | grep -q y
}
if ! panel_expanded; then
  # On a cold page load the accessibility tree can lag behind the raw DOM by
  # a beat — `ab find role ...` reported "Element not found" for a button
  # that `document.querySelector` confirmed existed moments earlier. A CSS
  # selector click on the same known-good element sidesteps that race; the
  # role-based find is kept as a fallback in case the attribute ever changes.
  for _ in 1 2 3 4 5; do
    # Both the primary and fallback click are inside if-guards (same
    # unguarded-command-under-set-Ee trap as the broker-picker loop above) —
    # a failing fallback here must not abort the retry loop early.
    if ! ab click 'button[data-qa-id="paper_trading"]'; then
      ab find role button click --name "Open account manager" --exact || true
    fi
    if ab wait --text "Balance history" && panel_expanded; then
      break
    fi
  done
  panel_expanded
fi

# ── 4. export each tab to CSV ───────────────────────────────────────────────
# The panel's "Download data" button opens a dialog with a tab dropdown; picking
# a tab and clicking Download triggers a CSV download for that tab specifically.
# TradingView may leave that dialog open after a download. It may also leave
# stale dialog text in the DOM after the visible dialog is gone, so these checks
# look for visible controls instead of body text alone.
download_dialog_open () {
  ab eval "(()=>{const v=e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return s.visibility!=='hidden'&&s.display!=='none'&&r.width>0&&r.height>0};return [...document.querySelectorAll('button[data-name=\"submit-button\"]')].some(v)&&[...document.querySelectorAll('body *')].some(e=>v(e)&&/Select a trading tab/.test(e.textContent||''))?'y':''})()" 2>/dev/null | tail -1 | grep -q y
}

open_download_dialog () {
  if download_dialog_open; then
    return 0
  fi
  # The role/name accessibility lookup is the reliable one here — the plain
  # CSS attribute selector `button[aria-label="Download data"]` matches an
  # element in the DOM but clicking it does not reliably open the dialog
  # (silent no-op, discovered live: a 25s wait timeout with no error).
  ab find role button click --name "Download data" --exact
  ab wait --text "Select a trading tab"
}

open_tab_dropdown () {
  # Only one [role=combobox] exists while the Download-data dialog is open
  # (verified live), so a plain click is sufficient and simpler than
  # scoring/filtering candidates.
  ab click '[role="combobox"]'
}

export_tab () {
  local option="$1" outfile="$2"
  CURRENT_STEP="Export: $option -> $(basename "$outfile")"
  step "$CURRENT_STEP"
  open_download_dialog
  open_tab_dropdown                                      # open the tab dropdown
  ab wait 600
  ab find role option click --name "$option" --exact      # choose the tab
  ab wait 400
  ab download 'button[data-name="submit-button"]' "$outfile"   # Download -> capture CSV
}

export_tab "Positions"       "$POSITIONS_OUT"
export_tab "Orders"          "$ORDERS_OUT"
export_tab "Order history"   "$ORDER_HISTORY_OUT"
export_tab "Balance history" "$BALANCE_HISTORY_OUT"
export_tab "Trading journal" "$TRADING_JOURNAL_OUT"

trap - ERR
CURRENT_STEP="Done"
step "$CURRENT_STEP"
