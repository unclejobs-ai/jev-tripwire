<h1 align="center">Jev Tripwire</h1>

<p align="center">
  <strong>A guard that stops coding agents from running irreversible commands by accident.</strong><br>
  Works with Claude Code, Antigravity, Codex, OpenCode, Pi, and Oh My Pi.
</p>

<p align="center">
  <img alt="Version 0.7.0" src="https://img.shields.io/badge/version-0.7.0-f5b83d?style=flat-square">
  <img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime_deps-0-3fb950?style=flat-square">
  <img alt="Offline, no telemetry" src="https://img.shields.io/badge/telemetry-none-58a6ff?style=flat-square">
  <img alt="Node >= 20" src="https://img.shields.io/badge/node-%3E%3D20-8b949e?style=flat-square">
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-8b949e?style=flat-square">
</p>

Jev Tripwire checks every tool call before it runs. A destructive command (`rm -rf`, a force push, `git reset --hard`,
SQL `DROP`/`TRUNCATE`, `supabase db reset` and the rest) is blocked until the agent shows the target and re-runs the
command with `# jev-tripwire:confirmed <target>` at the end. Deleting root, home or a path outside the project cannot be
confirmed by an agent at all. A second heavy build or test run on the same machine waits for the first.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/demo-guard-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/demo-guard-light.svg">
    <img alt="An agent's rm -rf on a home path is denied; a force push is denied until the target is shown and confirmed" src="assets/demo-guard-dark.svg" width="720">
  </picture>
</p>

What it blocks, how to confirm, how to turn it off, and its limits: [GUARDS.md](GUARDS.md). How it is built: [DESIGN.md](DESIGN.md).

## Install

```sh
git clone https://github.com/unclejobs-ai/jev-tripwire ~/.local/share/jev-tripwire && node ~/.local/share/jev-tripwire/install.mjs --apply
```

That links the `jev-tripwire` CLI into `~/.local/bin` and wires the agents it finds. Run the installer without `--apply`
first to see the plan; `--only cli,agy,claude,codex,opencode,pi` limits it, `--uninstall` undoes it, `--doctor` checks it.
In Claude Code, add the plugin as well:

```text
/plugin marketplace add ~/.local/share/jev-tripwire
/plugin install jev-tripwire@jev-tripwire
```

## Commands

```text
jev-tripwire heavy run [--wait sec] -- <cmd>   queue a heavy build or test run (one per machine)
jev-tripwire stats [--json]                    blocks and their outcomes in this repo
jev-tripwire version
jev-tripwire hook [--format claude|agy] PreToolUse
```

## Supported agents

| Agent | Hook |
|---|---|
| Claude Code | `hooks/hooks.json` (plugin) |
| Antigravity (`agy`) | `adapters/antigravity/hooks.json` |
| Codex | `adapters/codex/hooks.json`, merged into `~/.codex/hooks.json` |
| OpenCode | `adapters/opencode/jev-tripwire.js` (`execute.before`) |
| Pi / Oh My Pi | `adapters/pi/jev-tripwire.ts` (`tool_call`; also reads shell commands inside codemode and eval scripts) |

Block messages are in English or Korean, picked from `JEV_TRIPWIRE_LANG` or `LANG`. Nothing is sent over the network;
block rows go to `~/.jev-tripwire/events.jsonl` with rule ids and targets, never command text.

## License

MIT
