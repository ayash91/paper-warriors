# Paper Warriors

A personal analytics dashboard for TradingView paper-trading performance. It reads the
CSV exports TradingView produces (orders, order history, positions, balance history,
trading journal), computes stats (win rate, profit factor, drawdown, an "Edge Score",
day/weekday breakdowns, and more), and renders them in a local dashboard — with a
Refresh button that re-fetches your data from TradingView on demand.

## Architecture

Three roles, one job each:

- **Engine** (`sync/run-sync.sh` + `sync/steps.sh`, every fetch) — a deterministic bash
  replay of `agent-browser` CLI commands against your already-logged-in TradingView
  session. No LLM calls on the normal path, headful (drives your real desktop Chrome).
- **Author** (one-time, already done) — the replay script was captured once by driving
  TradingView live with `agent-browser` and an agent watching. You don't need to repeat
  this.
- **Heal** (only on breakage) — if TradingView changes its UI and a selector in
  `sync/steps.sh` stops matching, a coding agent (`HEAL_AGENT` — `claude`, `codex`, or
  `opencode`; your existing subscription, no separate API key needed) attaches to the
  *same* browser session that hit the failure, finishes the current run's downloads,
  and patches the script. A fresh verification replay judges the fix — never the
  agent's own say-so — looping until it passes or `MAX_RETRIES` is exhausted. A
  session-expired login is a different failure mode and is never handled this way —
  nothing can log in on your behalf.

```
Refresh button (dashboard) → POST /api/refresh (Hono API) → sync/run-sync.sh
                                                                  │
                                                     ui-changed?  ├── heal (claude/codex/opencode) → verify → retry
                                                                  │
                                                            CSVs → data/ → dashboard re-reads summary
```

## Quickstart

```bash
git clone <this-repo>
cd paper-warriors
npm install

npm run setup      # opens a real Chrome window — log into TradingView once
npm run fetch      # headful — pulls your CSVs into data/
npm run dashboard  # builds + serves the dashboard, opens your browser
```

After that first setup, the Refresh button in the dashboard (or `npm run fetch` from the
CLI) works unattended for as long as your TradingView session stays valid. The replay
drives a visible Chromium window — there's no headless mode, since TradingView-facing
automation and a real desktop session are both expected here.

## Session model

`~/tv-export/cdp-profile` (configurable via `TV_PROFILE`) is a dedicated Chrome profile
outside the repo — not your everyday browser profile — created and logged into once by
`npm run setup`. It holds your TradingView session cookies locally; it's never committed
and never shared. A new clone (or a new machine) needs its own `npm run setup` pass.
Log in with email/password — Google sign-in is blocked in automation-flagged browsers.

## Scripts (from the repo root)

| Command | What it does |
|---|---|
| `npm run setup` | One-time: opens Chrome so you can log into TradingView. |
| `npm run fetch` | Runs the sync engine; lands fresh CSVs in `data/`. |
| `npm run dashboard` | Builds and serves the dashboard at `http://localhost:4173`. |
| `npm test` | Runs the dashboard test suite. |
| `npm run typecheck` | Type-checks the dashboard workspace. |

## Troubleshooting

- **`kind: "session-expired"`.** Your TradingView session expired. Run `npm run setup`
  and log in again; no automation attempts this for you (logins can involve 2FA/OAuth,
  which this project deliberately never automates).
- **A refresh keeps failing after the heal loop exhausts its retries.** TradingView
  changed its UI in a way the automatic repair couldn't resolve. See
  `sync/selector-repair-runbook.md` — find the step named in the error and fix its
  selector in `sync/steps.sh` by hand.
- **Broker other than paper trading.** Only paper trading is supported. A real broker
  changes both the click flow and the CSV column shape (and may drop the trading
  journal tab entirely); that requires re-capturing the flow and re-validating the
  parser in `dashboard/core/adapter-tv.ts`, not just a config change.

## Tests

The fixture-driven test suites (parsing, merging, stats, and UI blocks) read real
TradingView export CSVs from `paper_trading_data_TV/` at the repo root. That folder
isn't included in this repo — those suites auto-skip when it's absent. To run them
locally, export your own paper-trading CSVs from TradingView (orders, order history,
positions, balance history, trading journal) into `paper_trading_data_TV/`.

## License

MIT — see [LICENSE](LICENSE).
