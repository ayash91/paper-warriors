# agent-browser heal task

You are repairing a broken TradingView paper-trading export replay
(`sync/steps.sh`). A run just failed. Your two jobs:

1. **Finish this run's remaining downloads** into the exact staging paths
   listed below, using `agent-browser --session tv` commands, picking up
   from wherever the failed step left off.
2. **Patch `sync/steps.sh`** so the next replay succeeds without you.

## Failed step

{{FAILED_STEP}}

## Recent log (last ~60 lines)

```
{{LOG_TAIL}}
```

## Expected staging files (write exactly these paths, nothing else)

{{STAGING_PATHS}}

## Hard rules

- Attach to the EXISTING agent-browser daemon session (`--session tv`) on
  CDP port {{PORT}}. NEVER launch a new browser process. NEVER touch the
  Chrome profile directory. The daemon already holds the exact broken page
  state — that's the whole point of this design; a second Chrome racing the
  same profile is the failure mode this replaces.
- Use CSS/text selectors only in `sync/steps.sh` — never write a snapshot
  `@e` ref into the script. `@e` refs are only valid within the single
  interactive `agent-browser snapshot` call that produced them.
- NEVER rename or relocate the five output files. Their paths are fixed by
  run-sync.sh's batch-naming contract — see the staging paths above.
- Do not change `sync/run-sync.sh`'s naming, staging, or protocol logic —
  only `sync/steps.sh`'s selectors/flow may need to change.

## agent-browser cheat-sheet

`agent-browser --session tv <command>` — commands you'll most likely need:

- `snapshot` — accessibility tree with `@e` refs, for exploring interactively
  (do not write `@e` refs into steps.sh; use them only to find a stable
  CSS/text alternative)
- `find role|text|label <value> click [--name <n>] [--exact]` — locate and
  click an element by role/text/label
- `click <css-selector>` — click by CSS selector
- `eval "<js>"` — run JavaScript in the page to inspect state
- `wait --text "<text>" | --load networkidle | <ms>` — wait for a condition
- `download <css-selector> <path>` — click an element that triggers a
  download, capturing it to `<path>`

## Verification

After you finish, run-sync.sh will re-run `sync/steps.sh` once as a
verification replay and re-validate the result. Your patch to steps.sh must
survive that fresh, non-interactive run on its own — don't rely on any page
state you set up interactively that a clean replay won't have.
