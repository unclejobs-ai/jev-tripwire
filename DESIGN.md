# Jev Tripwire Design (`v0.7.0`)

One deterministic `PreToolUse` guard, shared by every agent adapter. No prompts are injected and nothing else is hooked.

## Modules (`core/`)

| File | Role |
|---|---|
| `tripwire.mjs` | Entry point: CLI bin, hook command, public API (re-exports the modules below). |
| `cli.mjs` | `hook PreToolUse`, `heavy run`, `stats`, `version`, `help`. |
| `hooks.mjs` | Claude Code / Codex and Antigravity `PreToolUse` protocols. A shell call is checked in a child process killed after 4 s (`boundedPreToolUse`); a timeout, a crash or an unreadable payload denies it. |
| `policy.mjs` | `evaluateToolCall`: block or pass one call. Shell calls (and shell commands inside codemode/eval scripts) fail closed; other calls fail open and are blocked only when they write the kill switch. |
| `guard.mjs`, `shell.mjs` | The shell check: the original text check (`legacyCheck`) and a bash reader (`lex`) with detections that see through wrappers, interpreters, quoting and substitutions (`detect`). |
| `commands.mjs` | Tool names, destructive patterns, delete targets, the folders outside the project a confirmed delete may name (`confirmableOutside`) and the ones it never may (`protectedTarget`), codemode/eval command extraction (`codeCommands`). |
| `heavy.mjs` | One heavy job per machine: detection, the lock in `~/.jev-tripwire/heavy.lock.d`, and the `heavy run` wrapper. |
| `state.mjs` | Kill switch (`isOff`), the home event log, and per-session open blocks settled as `confirmed-rerun` or `retried`. |
| `i18n.mjs` | Block messages in English and Korean. |

Adapters: `hooks/hooks.json` (Claude Code), `adapters/codex/hooks.json`, `adapters/antigravity/hooks.json`,
`adapters/opencode/jev-tripwire.js` and `adapters/pi/jev-tripwire.ts` all call the same `evaluateToolCall`. The Pi
extension is installed as a symlink; if Pi's loader (jiti) cannot import `../../core/tripwire.mjs` from it, copy the
`core/` folder next to the extension file.

## Invariants

1. **Zero npm runtime dependencies** (`Node >= 20` built-ins only).
2. **Offline.** No network requests, no telemetry. Event rows carry rule ids, hashes and targets, never command text.
3. **Fail closed on shell calls.** Any error, timeout or unreadable command blocks a shell call; only a pass of every check lets it through.
4. **Confirmation names the target.** An irreversible command passes only when it ends with `# jev-tripwire:confirmed <target>` naming every target it touches. Root, home, outside-project paths and unexpanded variables are refused even then, except the folders `confirmableOutside` names; data stores and the ss-work core (`protectedTarget`) are never among them.
5. **Kill switch for humans only.** `JEV_TRIPWIRE_OFF=1`, `~/.jev-tripwire/off` or a `.jev-tripwire/off` in the working directory or above turns the guard off; agent commands and writes that touch the switch are blocked.

Details and known limits: [GUARDS.md](GUARDS.md).
