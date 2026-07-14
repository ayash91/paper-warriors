# Project Writeup — working notes

Raw notes I'm collecting as I build this. Will be reshaped into a proper write-up later.

## Decision log: Stagehand vs Vercel agent-browser vs browser-use CLI (2026-07-09)

The fetcher needs a browser to pull the TradingView paper-trading CSVs. Three ways to drive
that browser were on the table, and the answer ended up being "it depends on which job."

**Stagehand** was the starting point — an LLM reads the page and decides what to click on
every run. It worked, but it billed against Anthropic **API credits**, which are a separate
wallet from my Claude Pro subscription (Pro dollars don't fund the API; same split exists at
OpenAI). Paying per-run for an LLM to re-discover the *same five clicks every time* made no
sense. Stagehand's real strengths — embeddable, self-billing, cloud-scale — just don't apply
to one fixed, personal, occasional flow.

**browser-use CLI** had the same shape of problem: it's another LLM-in-the-loop driver, so it
inherits the API-key/credits requirement and the "re-reason a solved problem on every run"
overhead. Fine for flows that genuinely surprise you; wrong for a flow that never changes.

**Vercel's agent-browser** won — but for a different role than the other two were auditioning
for. It runs as a Claude Code skill, so *Claude Code itself is the brain*: no API key, no
prepaid credits, covered by the subscription I already have. I used it headed, with me
watching, to drive TradingView live once and capture the exact click sequence and selectors.

That reframed the architecture. The insight: **use an LLM only when the page might surprise
you.** The export flow is fixed, so:

- **Engine (every fetch):** a deterministic Playwright script replaying the captured flow.
  No LLM, no key, ~5 seconds.
- **Author (one time):** agent-browser + me, to derive the flow. Done.
- **Self-heal (only on breakage):** headless Claude Code with agent-browser re-derives the
  selectors if TradingView changes its UI.

So it was never really "which browser tool" — it was "where does the LLM belong." Answer:
at authoring time and at repair time, never in the hot path.
