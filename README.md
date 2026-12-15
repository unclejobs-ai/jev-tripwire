<h1 align="center">OpenAdhd</h1>

<p align="center">
  <strong>Keeps you and your coding agent on one thing until it ships.</strong><br>
  For solo builders who get pulled by every new tool, run several agents at once, and stall at 90%.<br>
  Works with Claude Code, Antigravity, Codex, OpenCode, Pi, and Oh My Pi.
</p>

<p align="center">
  <img alt="Version 0.6.0" src="https://img.shields.io/badge/version-0.6.0-f5b83d?style=flat-square">
  <img alt="Zero runtime dependencies" src="https://img.shields.io/badge/runtime_deps-0-3fb950?style=flat-square">
  <img alt="Offline, no telemetry" src="https://img.shields.io/badge/telemetry-none-58a6ff?style=flat-square">
  <img alt="Node >= 20" src="https://img.shields.io/badge/node-%3E%3D20-8b949e?style=flat-square">
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-8b949e?style=flat-square">
  <a href="https://unclejobs-ai.github.io/openadhd/"><img alt="Docs" src="https://img.shields.io/badge/docs-online-a371f7?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://unclejobs-ai.github.io/openadhd/"><strong>Documentation</strong></a> ·
  <a href="#30-second-tour">30-second tour</a> ·
  <a href="#install">Install</a> ·
  <a href="GUARDS.md">Guards &amp; limits</a> ·
  <a href="#supported-agents">Supported agents</a>
</p>

Coding agents made code cheap. They also made it cheap to start ten side quests and finish none. OpenAdhd sits around your agent and holds one line: what you are doing **now**, and what is **not now**. It is not a medical or diagnostic tool, and it never decides for you.

## 30-second tour

Real output from a throwaway repo (Claude Code hooks and a Pi session; rebuild with `node scripts/build-diagrams.mjs`).

**1 · Your first request becomes the session's thread. A pull mid-task gets one line, and parks in one command.**

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/demo-pull-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/demo-pull-light.svg">
    <img alt="A mid-task pull toward Svelte gets a one-line note naming the current thread, and is parked in one command" src="assets/demo-pull-dark.svg" width="720">
  </picture>
</p>

**2 · Next session, the unfinished thread comes back. Continue it, close it, or drop it.**

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/demo-resume-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/demo-resume-light.svg">
    <img alt="Pi asks 'Resume thread?' with the last unfinished thread and three choices: Continue, Done, Drop" src="assets/demo-resume-dark.svg" width="720">
  </picture>
</p>

**3 · An agent cannot run what cannot be undone without naming the target, and never on home, root, or outside the project.**

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/demo-guard-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/demo-guard-light.svg">
    <img alt="rm -rf on a home path is denied outright; a force push is denied until the agent shows the target and confirms it" src="assets/demo-guard-dark.svg" width="720">
  </picture>
</p>

## Install

```sh
git clone https://github.com/unclejobs-ai/openadhd ~/.local/share/openadhd && node ~/.local/share/openadhd/install.mjs --apply
```

That links the `open-adhd` CLI and MCP server into `~/.local/bin` and wires the agents it finds. Run the installer without `--apply` first to preview every file and link it would touch; `--only cli,agy` picks parts; `--doctor` verifies Node, bins, and the MCP stdio handshake. Keep the clone: the install links to it.

*(Running Pi inside [Rex](https://www.superlogical.com/rex)? See [adapters/rex](adapters/rex/README.md) to enable the native `rex.ui.pick` resume palette.)*

In Claude Code, add the plugin as well:

```text
/plugin marketplace add ~/.local/share/openadhd
/plugin install open-adhd@open-adhd
```

Threads (`now`), pulls, parking (`park`), and shell guards need no setup per repo. *(Note: until you run `open-adhd init`, `open-adhd status` prints a "no open-adhd state" error and exits 2.)* To give a project a frame (north star, bets):

```sh
open-adhd init
open-adhd set north "For solo devs juggling 3+ agents, X shows which agent needs them now."
open-adhd now "Ship the thinnest end-to-end slice"
open-adhd bet add "Inbox v1" --paths "src/inbox/**" --weeks 2
```

## What it does

| When this happens | OpenAdhd does this |
|---|---|
| You start a session | Your first real request becomes the session's **thread** (NOW), in any repo. `open-adhd now "<line>"` refines it; `open-adhd done\|not\|drop` closes it. |
| A new tool or idea pulls you mid-task | One line naming your thread, and an offer to park the idea: `open-adhd park "<idea>"`. A later pull toward an idea you dropped (`open-adhd drop "<idea>" --why "<reason>"`) says so. |
| You come back later | The last unfinished thread of that repo, with its age. On Pi a picker (Continue · Done · Drop · Esc for later); elsewhere one line. |
| Scope creeps | With `--paths` on a bet, an edit outside it gets one warning per path per six hours. |
| The agent grades its own work | A read-only verifier agent for an independent check. |
| A command cannot be undone | `rm -rf`, force push, `git reset --hard`, DB drops and similar are blocked until re-run with `# open-adhd:confirmed <target>`. |
| Two heavy builds start at once | The second is blocked. `open-adhd heavy run -- <cmd>` waits in line instead. |

Three skills come with it: `/open-adhd:focus` (lost, stuck or pulled; the model may use it mid-task), `/open-adhd:ship` (the checklist for where the product is) and `/open-adhd:learn` (predict first, then try). `ship` and `learn` start only when you ask.

## What it does not do

- **It is not a security boundary.** The guards read command text. A delete done inside a script or a program is not caught, and the confirmation marker is a comment an agent can write: it makes the agent stop and look; it does not prove a human approved. Use your agent's permission system and sandbox for real protection. Every block and known gap: [GUARDS.md](GUARDS.md).
- **Root, home and paths outside the project cannot be confirmed by an agent** (the *forbidden target* block in tour 3). A person runs those. The only exceptions are a few narrow folder kinds (an app bundle, another work tree's ignored build cache, a Hugging Face cache copy, and regenerable items: Trash, developer-tool caches in `~/Library/Caches`, `node_modules`/`.next`/`target` under `~/Workspace`) listed in [GUARDS.md](GUARDS.md).
- **No picker where nobody is there to answer.** Headless runs (`pi -p`, `claude -p`) capture no thread, and a Pi session started with `OPENADHD_RESUME=widget` (an unattended worker or lead) gets a one-line widget instead of the picker.
- **It never decides.** Every note offers; nothing parks, closes or drops without a command from you or your agent. Through the MCP tool `openadhd_act` an agent *can* change state, so gate that tool with your agent's permission prompt if you want a human in the loop.
- **No network, no telemetry, no runtime dependencies.** Node 20+ built-ins only. State lives in `~/.openadhd` (per-repo frame in `.openadhd/`).
- **No measured effect yet.** There is no before/after number for focus or shipping. The guards are tested against fixed lists of commands that must block or pass (`npm test`), not measured on new input.

To turn only threads off (no capture, no resume picker or last-thread line, no close-ask; guards, parking and the CLI keep working): `touch ~/.openadhd/threads-off` or `OPENADHD_THREADS=0`. Agent briefs that open with a file pointer (`Read /Users/…/BRIEF.md`) are never captured. To turn everything off: `OPENADHD_OFF=1` or `touch .openadhd/off` (a person only; an agent touching the switch is blocked). If OpenAdhd itself breaks, your tools keep working; only the shell guard fails closed.

## Supported agents

| Agent | Skills | Verifier agent | MCP server | Hooks |
|---|---|---|---|---|
| Claude Code | Plugin | Plugin | `.claude-plugin/plugin.json` | `hooks/hooks.json` |
| Antigravity (`agy`) | Plugin | Plugin | `mcp_config.json` | `adapters/antigravity/hooks.json` |
| Codex | `~/.agents/skills/` | prompt file | `open-adhd-mcp` | `~/.codex/hooks.json` |
| OpenCode | `~/.agents/skills/` | prompt file | `open-adhd-mcp` | `adapters/opencode/openadhd.js` |
| Pi / Oh My Pi | `~/.agents/skills/` | prompt file | `open-adhd-mcp` | `adapters/pi/openadhd.ts` (resume picker; Rex palette via `adapters/rex`) |

Claude Code is the most exercised path; treat the others as less tested. English and Korean, picked from `OPENADHD_LANG` or `LANG`. Full guides: [Docs site](https://unclejobs-ai.github.io/openadhd/) · architecture: [DESIGN.md](DESIGN.md) · guards: [GUARDS.md](GUARDS.md) · philosophy: [PHILOSOPHY.md](PHILOSOPHY.md) ([한국어](PHILOSOPHY.ko.md)).

## License

[MIT](LICENSE).

<details>
<summary><strong>한국어 안내</strong></summary>

OpenAdhd는 새 도구에 자주 끌리고 에이전트 여럿을 함께 돌리는 1인 · 소규모 빌더가 **하나를 붙들고 끝까지 내보내도록** 돕는 도구입니다. 의료 · 진단 도구가 아니며, 결정은 항상 사람이 합니다.

- **설치:** `git clone https://github.com/unclejobs-ai/openadhd ~/.local/share/openadhd && node ~/.local/share/openadhd/install.mjs --apply`
- **할 일(thread):** 세션의 첫 요청이 그 세션의 할 일이 됩니다. 어느 저장소에서나, init 없이.
- **끌림:** 새 것에 끌리면 지금 할 일을 한 줄로 보여 주고 `open-adhd park "<아이디어>"`로 미뤄 두기를 권합니다. 버린 것(`open-adhd drop "<아이디어>" --why "<이유>"`)에 다시 끌리면 알려 줍니다.
- **다시 왔을 때:** 그 저장소에서 안 닫힌 마지막 할 일을 보여 줍니다. Pi에서는 「이어서 할까요?」 고르기 창(이어서 · 끝났어요 · 버리기 · Esc 나중에), 다른 에이전트에서는 한 줄. 사람이 없는 실행(헤드리스 · 일꾼 탭)에는 창을 띄우지 않습니다.
- **가드:** 되돌릴 수 없는 명령은 대상을 보여 주고 확인 표시를 붙여야 실행됩니다. 루트 · 홈 · 프로젝트 밖은 에이전트가 확인할 수 없습니다. 보안 경계가 아니라 사고 방지 턱입니다([GUARDS.md](GUARDS.md)).
- **할 일만 끄기:** `touch ~/.openadhd/threads-off` 또는 `OPENADHD_THREADS=0` (지우기 막기 · 미뤄두기는 그대로).
- **끄기:** `OPENADHD_OFF=1` 또는 `touch .openadhd/off` (사람만).
- **한국어:** `OPENADHD_LANG=ko` 또는 한국어 `LANG`이면 안내가 한국어로 나옵니다.

</details>
