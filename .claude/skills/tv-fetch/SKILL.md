---
name: tv-fetch
description: Fetch the user's TradingView paper-trading exports (orders, order history, positions, balance history, trading journal) into the local data/ folder via a deterministic agent-browser-driven replay. Use when the user asks to "fetch my trades," "get my paper trading data," "run the TradingView export," "sync TradingView data," or similar, or when the dashboard needs fresh data and the user hasn't exported recently. Also use when a previous `npm run fetch` failed and needs manual selector repair — see sync/selector-repair-runbook.md.
---

# TradingView Paper-Trading Fetch

Runs `sync/run-sync.sh`, which drives the user's own Chrome (via `agent-browser`
CDP) to click TradingView's "Download data" button per tab in the paper-trading
panel and land five timestamped CSVs in the repo-root `data/` folder.

## When to invoke

- User says things like: "fetch my trades", "get my TradingView export", "pull my
  paper trading data", "run the sync", "sync my trades so the dashboard is
  current".
- The dashboard needs fresh data and the most recent files in `data/` look stale.
- A previous fetch failed and the user wants it repaired (see Repair Runbook below).

## How to run it

From the repo root:

```bash
npm run fetch
```

What happens:

1. `run-sync.sh` reuses the Chrome already listening on the dedicated debug port
   (default `:9222`), or launches one against the dedicated profile at
   `~/tv-export/cdp-profile` — never the user's default Chrome profile.
2. `agent-browser` attaches over CDP, opens the TradingView chart, checks the
   paper-trading panel's connection state, and connects it if needed.
3. `sync/steps.sh` replays the export flow: expand the account manager panel,
   then for each of the five tabs open the Download-data dialog, pick the tab,
   and download its CSV.
4. `run-sync.sh` validates the downloaded batch (structural checks plus a deep
   parse using the dashboard's own adapter) and moves the five files into
   `data/` with a shared batch timestamp.
5. A single JSON result line prints on stdout: `{"result":"success","files":[...]}`
   on success, or `{"result":"error","kind":"...","message":"...","step":"..."}`
   on failure.

**First run / logged out:** if TradingView is logged out, the run reports
`kind: "session-expired"` and exits without attempting the flow. Tell the user
to run `npm run setup`, log in with email/password in the opened Chrome window
(NOT "Sign in with Google" — Google blocks automation-flagged browsers), then
re-run `npm run fetch`. Don't attempt to script the login yourself.

**Where files land:** `data/` at the repo root (gitignored; the dashboard reads
from here). Nothing needs to be committed after a normal successful fetch.

## Repair runbook (when a fetch fails)

A UI-driven selector failure reports `kind: "ui-changed"` and names the failing
step. On failure with retries left, `run-sync.sh`'s `heal()` dispatches a coding
agent (`HEAL_AGENT` — `claude`/`codex`/`opencode`) to patch `sync/steps.sh` live,
bounded by `MAX_RETRIES` and re-validated by a fresh replay each cycle — it's
never trusted on its own. If heal isn't configured, isn't available, or exhausts
its retries, `sync/selector-repair-runbook.md` walks through the same repair by
hand: using `agent-browser` interactively (one Chrome at a time, never alongside
the sync engine's own Chrome) to find the new selector and edit `sync/steps.sh`.

`kind: "session-expired"` means the persisted login expired — tell the user to
run `npm run setup` and log in again; don't attempt to script it.
`kind: "transient"` covers a Chrome/daemon-unreachable hiccup or the run's own
wall-clock deadline tripping — a re-run is worth trying before assuming a
selector broke.

## Notes for the agent

- Never touch `data/`, `sync/staging/`, or the Chrome profile dir by hand —
  they're generated/gitignored.
- The CDP-attach and login-persistence behavior are live-browser behaviors; they
  only work when actually run against the user's real Chrome and real
  TradingView session. Don't claim a fetch succeeded without having actually
  run the command and seen its output.
- Config knobs (env vars, or `sync/sync.env` — see `sync/sync.env.example`):
  `CDP_PORT` (Chrome debug port; deliberately not named `PORT` — that collides
  with the dashboard server's own listen-port convention), `TV_PROFILE`
  (dedicated Chrome profile dir), `CHROMIUM_BIN`, `MAX_RETRIES`, `HEAL_AGENT`,
  `DEADLINE_SECONDS`.
