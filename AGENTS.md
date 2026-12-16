# Jev Tripwire · agent notes

- Scope: the `PreToolUse` guard, `heavy run`, `stats`. Do not add prompt injection, threads or other hooks.
- Test: `npm test` (`node --test core/guard.test.mjs core/tripwire.test.mjs core/pi.test.mjs core/fixture-env.test.mjs`). Wrap full suites in `jev-tripwire heavy run -- <cmd>` (one heavy job per machine).
- Every new block needs a must-block case and a must-pass case next to it (`core/guard-cases.json` or `core/guard.test.mjs`).
- Verify against official docs or local source before answering.
