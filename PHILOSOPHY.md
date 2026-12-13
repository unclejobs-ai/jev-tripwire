# OpenAdhd Philosophy — Aim · Decide · Hold · Deliver

[한국어](PHILOSOPHY.ko.md)

> A tracer bullet flies all the way to the target and shows where it landed. You adjust your aim from what you see.
> `open-adhd` is an open-source, four-layer adaptive harness that helps fast, easily pulled solo builders **aim, decide, hold one thing, and deliver it to the end**.

## The Name

- **open-adhd = open (open-source) + Aim · Decide · Hold · Deliver.** Aim (who, what pain, what promise) → Decide (check before building; triage pulls in 30 seconds) → Hold one thing (`NOW`) → Deliver (demo and the last mile).
- It is an engineering workflow tool for shipping solo products, not a medical or diagnostic tool.
- Its core sense of time comes from a line well known in the ADHD community: **"There are only two times — NOW and NOT NOW."** What you discard is `NEVER`.

## Workflow & Four-Layer Architecture (`v0.6.0`)

```text
/open-adhd:focus  (one thing now · triage pulls · unstuck · close out)
/open-adhd:ship   (checklist for your current stage: aim · prove · build · ship, on demand)
/open-adhd:learn  (predict-first active learning · explain in your own words, on demand)
```

- **Layer 1 (Thin contract + adaptive compass):** Injects a lean `AGENTS.md` and a 3-line compass (plus 1 line for any detected behavior pattern) only at session start and when state changes, preserving prompt-cache reuse.
- **Layer 2 (Isolated role agent):** `agents/verifier.md` runs independent, read-only verification — the agent that built the change does not grade its own work.
- **Layer 3 (Built-in MCP + 3 standard skills):** Zero-dependency local MCP server (`openadhd_state`, `openadhd_act`), three `agentskills.io`-standard skills, and `/run-workflow` templates.
- **Layer 4 (Deterministic hooks across 6 harnesses):** Catches irreversible commands, forbidden delete targets, machine overload, scope drift, and 3-in-a-row failure loops across Antigravity, Claude Code, Codex, OpenCode, and Pi / Oh My Pi.

## Why It Exists — Recurring Failure Patterns

Across several solo and small-team products, the failure shapes were remarkably consistent:

| Recurring pattern | Observed symptom |
|---|---|
| Audience drift | README, PRD, and landing page describe different users and pricing |
| Endless scope creep | New screens and features keep piling on before launch, stuck at "almost done" forever |
| Last-mile stalls | Empty payment IDs, ad-hoc signing, or private-network URLs prevent anyone else from installing or paying |
| Polishing without users | Thousands of commits, zero real usage signals or external demo records |
| Missing automated checks | No CI (or disabled CI), letting regressions and secret leaks slip through |
| Unfinished piles of work | Dozens of uncommitted changes, abandoned branches, mismatched app versions |
| Runaway agents | Heavy builds running in parallel on one machine, or agents guessing instead of checking official docs |

The problem was not skill — it was **the lack of rails that catch drift and recurring behavior patterns early**.

## Ten Core Principles

1. **The north star is one sentence:** One person, one pain, one promise. Stored in `.openadhd/state.json` and injected into the compass only when it changes.
2. **Work the current stage only:** Five stages (`frame → prove → ship → learn → grow`) with evidence-based gates.
3. **Scope is a budget:** Default 1 active bet, 2 queued, 2-week timebox. When a deadline passes, narrow or drop instead of extending.
4. **Pulls are normal — 30-second triage and adaptive coaching:** Triage new pulls into `NOW / NOT NOW / NEVER` through five filters (question · delete · simplify · accelerate · automate). `core/patterns.mjs` detects `pull_storm`, `unclosed_now`, and `failure_loop` from local logs and adapts coaching automatically.
5. **Sharpen before building, verify independently after:** Separate experiments from taste before writing code, and verify through `agents/verifier.md` in an isolated read-only context before calling work done.
6. **Evidence for every claim; say when you do not know:** Every gate check and verification requires real file paths, command output, or links.
7. **Leave the reason on the closing line:** Record the artifact or reason in `open-adhd done|not|drop`. Legacy `decide` receipt files are left untouched and no longer written.
8. **Preview → approve → apply → verify:** Irreversible commands are blocked without per-target confirmation (`# open-adhd:confirmed <target>`), and deletions targeting root, home, or paths outside the project cannot be confirmed by an agent, apart from three narrow confirmed `rm -rf` exceptions listed in [GUARDS.md](GUARDS.md).
9. **Respect the machine:** Only one heavy build or full test suite per machine at a time (`open-adhd heavy run -- <cmd>`).
10. **One mistake, one rail — harness engineering:** Promote recurring mistakes into `AGENTS.md` and deterministic checks via `open-adhd lesson`. Explicitly dropping an idea (`open-adhd drop "<reason>"`) is progress too.

## What OpenAdhd Does Not Do

- **It never decides for the human.** Almost everything is a one-line warning or coaching note backed by evidence. Hard blocks are limited to four rule codes (`irreversible`, `forbidden-delete`, `heavy-block`, and `killswitch` — see [GUARDS.md](GUARDS.md)).
- **It never bloats past 7 skills.** New capabilities live in Layer 2 role agents (`agents/`), Layer 3 MCP (`open-adhd-mcp`), and `references/` instead of multiplying skills.
- **It sends nothing over the network, and non-shell checks fail open.** State is 100% local files. If OpenAdhd itself fails on a non-shell check, your tools keep working; only the shell guard fails closed on unreadable commands or check errors. Only a human can turn it off (`OPENADHD_OFF=1` or `.openadhd/off`).
