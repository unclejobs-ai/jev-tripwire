<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-tracer-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/hero-tracer-light.svg">
    <img alt="OpenAdhd — Aim · Decide · Hold · Deliver" src="assets/hero-tracer-dark.svg" width="880">
  </picture>
</p>

<h1 align="center">OpenAdhd</h1>

<p align="center">
  <strong>Keeps you and your coding agent on one thing until it ships.</strong><br>
  Works with Claude Code, Antigravity, Codex, OpenCode, Pi, and Oh My Pi.
</p>

<p align="center">
  <img alt="Version 0.5.0" src="https://img.shields.io/badge/version-0.5.0-f5b83d?style=flat-square">
  <img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime_deps-0-3fb950?style=flat-square">
  <img alt="Offline, no telemetry" src="https://img.shields.io/badge/telemetry-none-58a6ff?style=flat-square">
  <img alt="Node >= 20" src="https://img.shields.io/badge/node-%3E%3D20-8b949e?style=flat-square">
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-8b949e?style=flat-square">
</p>

## Why

Coding agents made writing code cheap. They also made it cheap to build the wrong thing, start ten side quests, and stall at 90%.

For a fast, easily pulled brain there are two times: **NOW** and **NOT NOW**. OpenAdhd sits around your coding agent and holds that line. It is not a medical or diagnostic tool, and it never decides for you.

## What it does

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/flow-triage-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/flow-triage-light.svg">
    <img alt="A new pull goes through a 30-second triage and becomes NOW, NOT NOW, or NEVER" src="assets/flow-triage-dark.svg" width="720">
  </picture>
</p>

| When this happens | OpenAdhd does this |
|---|---|
| A new tool or idea pulls you mid-task | Shows your current NOW and offers a 30-second triage: **NOW**, **NOT NOW**, or **NEVER**. Park it in one line (`open-adhd park "<idea>"`); a later pull toward an idea you dropped (`open-adhd drop "<idea>" --why`) says so. Any repo, no init. |
| Scope creeps | By default, one bet with a due date can be active. If paths are set, supported edit hooks can warn about out-of-scope edits, at most once per path per six hours. |
| The agent grades its own work | Ships one read-only verifier agent for an independent check. `focus` says when it is worth asking for; nothing forces the hand-off. |
| A command cannot be undone | Blocks the common forms of `rm -rf`, force push, `git reset --hard`, and database drops until the command is re-run with a confirmation that names the target. |
| Two heavy builds start at once | Blocks the second one. `open-adhd heavy run -- <cmd>` waits in line instead. |

## Quick start

```sh
git clone https://github.com/unclejobs-ai/openadhd ~/project/openadhd && cd ~/project/openadhd

node install.mjs             # dry run: lists every file and link
node install.mjs --apply     # install the CLI, MCP server, and agent adapters
node install.mjs --doctor    # check Node, MCP handshake, CLI bins, and Antigravity plugin JSON
```

To install only some parts, pass `--only`, for example `node install.mjs --only cli,agy --apply`.

**Claude Code**

```text
/plugin marketplace add ~/project/openadhd
/plugin install open-adhd@open-adhd
```

**In your project**

```sh
open-adhd init
open-adhd set north "For solo devs juggling 3+ agents, X shows which agent needs them now."
open-adhd set nongoal "No team features before 10 paying users"
open-adhd now "Ship the thinnest end-to-end slice"
open-adhd bet add "Inbox v1" --paths "src/inbox/**" --weeks 2
```

## The three skills

`focus` is for the moments you are lost, stuck or pulled; the model may use it mid-task. `ship` and `learn` start only when you ask, so they never compete with your other skills.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/flow-loop-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/flow-loop-light.svg">
    <img alt="focus for the one thing and its pulls; ship for the checklist of the product's stage; learn for predicting first" src="assets/flow-loop-dark.svg" width="720">
  </picture>
</p>

| Skill | Use it to |
|---|---|
| `/open-adhd:focus` | Keep the one thing you are doing in view; settle a pull, a stuck spot or a close. |
| `/open-adhd:ship` | Get the checklist for where the product is: who it is for, whether anyone wants it, the stack, the last mile. |
| `/open-adhd:learn` | Understand a concept or a piece of code: predict first, then try it. |

Earlier versions had seven skills (`aim`, `probe`, `stack`, `trace`, `deliver`, `triage`, `learn`). `aim`, `probe`, `stack` and `deliver` are now reference files of `ship`; `trace` and `triage` became `focus`. The old slash names no longer exist.

## Guards

Only these are hard blocks. Everything else is a one-line note.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/flow-guard-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/flow-guard-light.svg">
    <img alt="Safe commands run; irreversible ones need the target shown and confirmed; root, home, and outside paths are human only" src="assets/flow-guard-dark.svg" width="720">
  </picture>
</p>

- **Irreversible commands.** Show the target first, then re-run the command ending with `# open-adhd:confirmed <target>`.
- **Root, home, and paths outside the project.** An agent cannot confirm these. Run them yourself. One exception on macOS: a confirmed `rm -rf /Applications/<Name>.app` may remove one app bundle there, but only one that is a real folder (not a link), written exactly as on disk with no trailing slash, whose name holds only letters, digits, spaces, `.`, `_` and `-`, and whose `Info.plist` names a bundle id outside `com.apple.*` (Safari and Utilities never). Two more, on any system, each written as an absolute path (not `~/`) with no `.`, `..` or trailing slash and no link anywhere in it: a confirmed `rm -rf` may remove a git-ignored folder of another git work tree (a build cache such as `.next-*` in a sibling worktree; named with ASCII letters, digits, `.`, `_` and `-` only; nothing in it tracked, in any letter case; no `.git` in its path or anywhere inside it; and the work tree is not your home or above it), or one folder directly under `~/.cache/huggingface` that a session made for itself (a plain name, never `hub`, `datasets`, `modules`, `xet`, `assets`, `token` or the other shared folders).
- **A second heavy job** (or, for the original heavy forms, a process list that could not be read). A lock directory that holds a link (`~/.openadhd` itself included), anything open-adhd did not write, more than one job record, or a record that is not exactly what `heavy run` writes is left alone and keeps heavy jobs blocked until you remove it. A heavy command whose lock or process list cannot be read within 3.5 seconds is blocked. Wait, or queue it with `open-adhd heavy run -- <cmd>`.
- **New files outside the active bet during `ship`.**

To turn everything off, set `OPENADHD_OFF=1` or `touch .openadhd/off`. This is meant for a human: agent commands and writes that touch the switch are blocked. Guards fail open: if OpenAdhd itself breaks, your tools keep working. The shell guard is the exception: a command it cannot read (a quote or substitution that never closes, or an error while reading it) is blocked, and so is a shell command whose check failed anywhere (project lookup, either check, the lock, the check's answer) or has not finished 4 seconds after the hook started (the hook itself allows 5), and a pre-tool payload the hook cannot read. A `PowerShell` tool call gets the original text check only, and on a shell tool whose shell is unknown, text with PowerShell backtick escapes is not refused as unclosed.

### Known limits

The guards are a speed bump against accidents, not a security boundary.

- **They read command text.** Common wrappers (`sudo`, `timeout`, `env`, `xargs`, `find -exec`), `sh -c` and `eval` strings, and text piped into a shell are followed, but only through the options and forms the guard knows. In a top-level `sh -c` or `env -S` string that only searches or prints (`rg`, `grep`, `printf`, `echo`, `git log`/`git show` search values) to the terminal, literal operands are read as text, not as commands; the string may also pipe into `head`, `tail`, `wc`, `sort`, `uniq`, `cut` or `cat`, end in `|| true`, and start with `cd <path> &&`. A delete done by a script file or by a program (`shutil.rmtree`, `fs.rmSync`) is not caught. Targets are checked against the repository as written and as the kernel resolves them through the symlinks that exist when the command is read (each `..` applies to the resolved path before it); a path that changes before it runs is not covered, so the repository bound is best effort.
- **One original block is lifted: a kill-switch name used only as text.** The original text check runs first and its block stands, with one exception. A plain command (no wrapper, subshell, substitution or variable) that names the kill switch only in the words of a reading or printing command (`grep`, `rg`, `cat`, `ls`, `test`, `echo` …), a `git commit`/`log`/`show`/`diff` or a `gh pr`/`issue` text command is no longer blocked for the name. Its output may go only to the screen or through printing filters. The new reader still checks it. Anything that sets, creates, redirects, pipes into a writer or runs the name stays blocked, and so does every such command on PowerShell. A read-only command that only mentions a destructive phrase (a `grep` pattern, a commit message) stays blocked, as before.
- **Some forms are blocked because the guard cannot settle them.** The message says so: `sudo -h` followed by another word or run by `xargs` (unless a single `xargs` in a recognized `-I` replacement-only form replaces a string elsewhere)/`parallel`/`find -exec` (help, or a host), a BSD `find -f<path>` start path written in the option word (also a delete led by a GNU primary BSD find reads that way, such as `-false` or `-files0-from`), an abbreviated value option on `git push`/`git clean`, `sh -n` switched back on, `echo`/`printf` text with character-code escapes (`\x`, `\u`, octal, `\c`) piped into a shell that can run it, a top-level `node`/`python`/`ruby`/`perl` command with no code, script, or provided input (it would read its program from the terminal's stdin; the guard does not read files or inherited stdin), and `<<` inside `(( ))` unless the guard knows the shell is bash or zsh (sh reads a heredoc there).
- **A marker confirms one command.** `# open-adhd:confirmed <target>` covers only the command it ends, on its own line, and names its targets as words. A path with spaces is named quoted or escaped (`"a b"`, `a\ b`), or written plainly as the whole marker; the marker must equal the target exactly. Globs, brace lists, variables, and deletes behind `xargs`, in `find -exec` operands other than `{}`, or inside `sh -c` or interpreter code ("the target cannot be determined") cannot be confirmed. Where the guard names no target (`git clean -f`, `terraform destroy`, a DB drop, `kubectl delete ns`), any marker text of three or more characters is accepted, so that check is weaker.
- **A single-file delete is not checked.** `rm`, `unlink` or `rmdir` without a recursive option is not blocked, even for a path outside the project.
- **Some harmless forms stay blocked, by choice.** `bash -n +n -c '…'` (execution switched back on), a top-level `(( x << n ))` (the shell's dialect is unknown, and sh reads a heredoc there), literal escapes piped into a shell (`printf '\141' | bash`), and inline interpreter code that only holds a destructive phrase in a string (`node -e 'const s = "rm -rf"; console.log(s.length)'`) are blocked even when the code is harmless. `echo ok >` (a redirect with no target) is not blocked: the shell rejects it before anything runs. A command whose program is a variable (`"$GIT" -C "$HOME" status`) is not identified, so a home, root or outside-project operand blocks it even when the program only reads; name the executable explicitly.
- **A write through a symlink is checked as written.** A writer (`touch`, `cp`, `tee`, a redirect) whose destination is an existing link to a kill-switch file is not caught; only the written path is compared with the switch.
- **A variable output destination is not checked.** A `git --output` or `git archive -o` file given as a variable or substitution is compared with the kill switch only as written.
- **The confirmation is a comment.** An agent can write it. It makes the agent stop and look; it does not prove a human approved.
- **`openadhd_act` can change state.** Through the MCP server an agent can set the thread, park or drop ideas, and change bets and the project frame. Use your agent's own permission prompts for that tool if you need a human in the loop.
- **Accuracy is not measured.** The guards are tested against fixed lists of commands that must be blocked or must pass, and replayed over recorded agent calls; there is no measured rate of how often the pull note or the guards are right on new input.

For real protection, rely on your agent's permission system and sandbox.

## How it works

| Layer | What it is | Where |
|---|---|---|
| 1 · Compass | Three lines of state (north star, bet, NOW), injected at session start and when the state changes. | `core/openadhd.mjs` |
| 2 · Role agent | `open-adhd-verifier` (independent, read-only check of finished work). | `agents/` |
| 3 · Skills and MCP | Three skills and a local MCP server with two tools: `openadhd_state`, `openadhd_act`. | `skills/` · `core/openadhd-mcp.mjs` |
| 4 · Hooks | Deterministic guards before and after tool calls. | `hooks/` · `adapters/` |

The pattern engine (`core/patterns.mjs`) reads your local logs and looks for three signals: `pull_storm`, `failure_loop` and `unclosed_now`. When one fires, it adds a single line to the compass. Nothing leaves your machine.

## Supported agents

| Agent | Skills | Role agent | MCP server | Hooks |
|---|---|---|---|---|
| Claude Code | Plugin | Plugin | `.claude-plugin/plugin.json` (`mcpServers`) | `hooks/hooks.json` |
| Antigravity (`agy`) | Plugin | Plugin | `mcp_config.json` | `adapters/antigravity/hooks.json` |
| Codex | `~/.agents/skills/` | not wired | `open-adhd-mcp` | `~/.codex/hooks.json` |
| OpenCode | `~/.agents/skills/` | not wired | `open-adhd-mcp` | `adapters/opencode/openadhd.js` |
| Pi / Oh My Pi | `~/.agents/skills/` | not wired | `open-adhd-mcp` | `adapters/pi/openadhd.ts` |

The verifier agent is registered by the Claude Code and Antigravity plugins. On the other agents the file in `agents/` is a prompt you pass to a fresh session yourself. The Claude Code path is the one exercised most; treat the others as less tested.

## Good to know

- **No runtime dependencies.** Node 20 or newer, built-ins only.
- **Offline.** No telemetry, no network calls.
- **English and Korean.** Picked from `OPENADHD_LANG` or `LANG`.
- **Names.** The product is OpenAdhd. The command and plugin are `open-adhd`; state lives in `.openadhd/`.
- **Tests.** `npm test` runs the core, pattern, and MCP tests plus the skill validator.

More: [DESIGN.md](DESIGN.md) · [PHILOSOPHY.md](PHILOSOPHY.md)

<details>
<summary><strong>한국어 안내</strong></summary>

OpenAdhd는 쉽게 끌리는 빠른 머리를 가진 1인 · 소규모 빌더가 코딩 에이전트와 함께 **하나를 붙들고 끝까지 내보내도록** 돕는 도구입니다. 의료 · 진단 도구가 아니며, 결정은 항상 사람이 합니다.

- **NOW / NOT NOW / NEVER:** 새 것에 끌리면 지금 하는 일을 보여 주고 30초 판정을 권합니다. `open-adhd park "<아이디어>"` 한 줄로 미뤄 두고, 버린 것(`open-adhd drop "<아이디어>" --why`)에 다시 끌리면 그렇다고 알려 줍니다. init 없이 어느 저장소에서나 됩니다.
- **내기(bet) 하나:** 기본값은 기한이 있는 내기 하나입니다. 경로를 지정하면, 경고를 지원하는 편집 훅에서 범위 밖 수정에 대해 경로마다 6시간에 최대 한 번 알려 줍니다.
- **역할 분리:** 짓기 전 다듬기, 독립 검증, 주간 정리를 서로 다른 에이전트가 맡습니다.
- **가드:** 되돌릴 수 없는 명령은 대상을 먼저 보여 준 뒤에만 실행됩니다. 무거운 작업은 기기당 하나씩 줄을 섭니다.
- **끄기:** `OPENADHD_OFF=1` 또는 `touch .openadhd/off` (사람만 가능).
- **한국어:** `OPENADHD_LANG=ko` 또는 한국어 `LANG`이면 나침반과 경고가 한국어로 나옵니다.

</details>
