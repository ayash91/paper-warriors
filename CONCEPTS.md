# Concepts

Shared domain vocabulary for this project — entities, named processes, and status concepts with project-specific meaning. Seeded with core domain vocabulary, then accretes as ce-compound and ce-compound-refresh process learnings; direct edits are fine. Glossary only, not a spec or catch-all.

## Sync Engine

### Replay Script
`sync/steps.sh` — the deterministic bash script that drives TradingView via `agent-browser` CLI commands (CSS/text/role selectors only, never snapshot `@e` refs) to produce the five export CSVs. It's the single artifact both a human and a dispatched Heal agent edit to repair a broken selector — orchestration (Chrome lifecycle, batch naming, validation, protocol emission) lives separately in `sync/run-sync.sh` and never changes during a repair.

### Heal
The bounded repair process triggered when a replay fails because the site's UI changed: a coding agent (`HEAL_AGENT` — `claude`, `codex`, or `opencode`) attaches to the *same* agent-browser daemon session that hit the failure (never launching its own Chrome — the structural fix that distinguishes this from the retired Playwright self-heal, whose failure mode was multiple Chrome processes racing one profile), finishes the current run's remaining downloads, and patches the Replay Script. The agent's output is never trusted directly: a fresh verification replay plus validation is the judge, and the loop repeats until that passes or `MAX_RETRIES` is exhausted. Never triggered by an expired login session (an agent cannot log in either) or by a Chrome/daemon-unreachable failure; those are distinct failure classes (`session-expired`, `transient`) with their own handling.

### Export Batch
The set of CSV files produced by one TradingView export run, identified by a shared filename timestamp truncated to second precision. Batch boundaries are what the dashboard walks to detect a paper-trading account reset, so exported files must keep their original names.

## Dashboard Analytics

### Drawdown
The depth below the account's running peak balance at a given point in time: `runningPeak - currentBalance`. Tracked as a per-point series across the equity curve, plus summary figures (max drawdown, max drawdown as a percentage of the peak it occurred against, and average drawdown across the series). Distinct from a raw balance dip — drawdown is always measured relative to the highest balance reached so far, not to the starting capital or a fixed baseline.

### Edge Score
A weighted 0-100 composite score blending five underlying metrics (profit factor, win rate, average win/loss ratio, drawdown, and a day-level consistency measure) into a single "at a glance" trading-performance number. Each component is independently normalized to a 0-100 sub-score before weighting. This project's own scoring design, not a reverse-engineered copy of any commercial trading journal's formula.
