# Selector Repair Runbook

The sync engine (`sync/run-sync.sh` + `sync/steps.sh`) drives TradingView with a
deterministic bash replay of `agent-browser` CLI commands. There is no automated
selector rediscovery — when TradingView's DOM drifts and a selector stops
matching, `sync/steps.sh` exits 3 naming the step that broke (or `heal()`
dispatches a coding agent to patch it, bounded by `MAX_RETRIES` — see below).
Either way, the fix itself is the same: find the new selector and edit
`sync/steps.sh`.

## When this applies

`bash sync/run-sync.sh` (or the dashboard refresh button, or a `heal()` cycle
that exhausted its retries) prints a protocol line like:

```
{"result":"error","kind":"ui-changed","message":"Replay failed at step \"Export: Positions -> ...\" ...","step":"Export: Positions -> ..."}
```

The `step` field names the failing step — it's the last `── <step>` line
`sync/steps.sh` echoed before it failed. `sync/scrape.log` has the full replay
log, including which selector/command failed.

## One Chrome at a time

`sync/run-sync.sh` and any live debugging session must share the **same**
Chrome instance — a second Chrome against the dedicated profile
(`~/tv-export/cdp-profile` by default) is the multi-process race that killed
an earlier automated self-heal approach.
Before starting a repair session:

- Make sure no `npm run fetch` / dashboard refresh is currently running.
- Check what's already listening: `curl -sf http://localhost:9222/json/version`.
  If something answers, attach to it (`agent-browser --session tv connect
  9222`) rather than launching a new Chrome.
- If nothing is listening, `bash sync/run-sync.sh --login` starts the
  dedicated Chrome and leaves it up for you to interact with.

## Repair steps

1. **Attach to the live session.** Use the `agent-browser` skill:
   ```bash
   agent-browser --session tv connect 9222
   ```

2. **Reproduce the broken step interactively.** Navigate to the same screen
   the broken step expects (usually `https://www.tradingview.com/chart/`,
   then whatever UI state the step assumes — e.g. the Download-data dialog
   open). Use `agent-browser --session tv snapshot` to get the accessibility
   tree with stable role/name info — this is more reliable than guessing CSS
   selectors from a screenshot. `agent-browser --session tv screenshot
   <path>` is useful for visual confirmation but the snapshot's roles/names
   are what actually informs a good selector choice.

3. **Prefer role/text lookups over raw CSS attribute selectors.** This
   codebase has hit real cases where a CSS attribute selector matched an
   element in the DOM but clicking it silently did nothing (event handler
   not attached to that particular node, or a stale/decoy duplicate
   elsewhere in the tree) — while `agent-browser find role <role> click
   --name "<accessible name>" --exact` on the same logical control worked
   reliably. When a plain `ab click '<selector>'` doesn't reproduce the
   expected effect, try the role-based lookup before concluding the element
   doesn't exist.

4. **Never write `@e<N>` snapshot refs into `sync/steps.sh`.** Refs are only
   valid for the single `snapshot` call that produced them — use them to
   *find* a stable CSS/text/role selector, then write that into the script.

5. **Edit `sync/steps.sh`.** Find the step by its `CURRENT_STEP="..."` label
   (matches the `step` field in the failure) and update its selector(s). Keep
   the file's existing conventions: the `ab()`/`step()` helpers, `CURRENT_STEP`
   set before each step for failure-context, CSS/text/role selectors only.

6. **Cold-load timing is real — don't remove the settle waits.** A handful of
   steps in `sync/steps.sh` carry comments explaining why they wait or retry
   before/after specific interactions (e.g. an `ab wait --load networkidle`
   right after connecting, before checking auth; retry loops around the
   broker-picker and account-manager-panel clicks). These exist because the
   live page has shown real flakiness in the first second or two after a
   fresh navigation — a button can exist in the DOM and pass an accessibility
   lookup while its click handler isn't attached yet, or a modal's header
   text can render before its body does. If you're chasing a selector that
   works when you test it by hand but fails in an automated run, suspect
   timing before suspecting the selector.

7. **Re-run and confirm.**
   ```bash
   bash sync/run-sync.sh
   ```
   Watch it land all five exports (positions, orders-all, order-history-all,
   balance-history, trading-journal) in `data/` and print a `{"result":
   "success", ...}` line. If a later step now breaks, repeat from step 2 for
   that step.

8. **Run the test suite and commit.**
   ```bash
   shellcheck sync/*.sh
   bash sync/test/run-tests.sh
   ```
   The bash harness exercises structural behavior (exit codes, protocol
   lines, retry/heal dispatch) against a stubbed `agent-browser` — it can't
   catch a live selector regression, so the live re-run in step 7 is the
   real proof. Commit the `steps.sh` change on its own so the diff is easy to
   audit later.

## The `HEAL_AGENT`-dispatched heal loop

On a replay failure with retries left, `run-sync.sh`'s `heal()` dispatches a
coding agent (`claude`, `codex`, or `opencode` — see `HEAL_AGENT` in
`sync/sync.env.example`) with a prompt built from `sync/heal-prompt.md`. The
agent attaches to the *same* daemon session (never launches its own Chrome),
finishes the current run's remaining downloads, and patches `sync/steps.sh`
directly. Its output is never trusted on its own — the next loop iteration
re-validates with a real replay. Everything in this runbook (role-based
lookups over CSS, respecting the settle waits, one Chrome at a time) applies
equally to a human doing the repair by hand or to the dispatched agent.

**Known harness quirk:** codex's workspace-write sandbox blocks network
access by default, which cuts off the agent-browser CDP connection a `codex`
heal needs. If `HEAL_AGENT=codex`, enable network access for the sandbox
profile you invoke `codex exec` with before relying on the heal loop.

## Login-check fallback

`sync/steps.sh` treats `window.is_authenticated` as the primary session
signal: `false` means genuinely logged out, and a missing/undefined value
(which `agent-browser eval` surfaces as the literal `null`, not the string
`"undefined"`) is treated as drift rather than logout, since that variable
disappearing is more likely a TradingView internal renaming than an actual
session expiry. If `window.is_authenticated` itself seems to have vanished
for good (drift keeps recurring across repair attempts), cross-check with the
`sessionid` cookie directly:

```bash
agent-browser --session tv cookies get | grep '^sessionid='
```

An empty/missing `sessionid` means the session really is gone — the fix is
`npm run setup` (log in again), not a selector repair. A present `sessionid`
with `window.is_authenticated` still reporting `null` means the in-page
signal drifted and `sync/steps.sh`'s auth check needs a new one.

## Not doing

No automated repair that launches its own browser process — evaluated and
rejected; a retired Playwright-based self-heal's failure mode was exactly
multiple Chrome processes racing one profile. The current design's heal loop
is safe specifically *because* it attaches to the existing daemon session
instead.
