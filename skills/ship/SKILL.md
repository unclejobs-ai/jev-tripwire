---
name: ship
description: A guide for getting a product from "I want to build X" to something a stranger can install, pay for and update. It gives the person one checklist for where they are now — who it is for, whether anyone wants it, which stack, or the last mile before a release — and lists what `open-adhd check` reports as failing. Invoked by the person with /open-adhd:ship.
license: MIT
compatibility: "Requires Node >= 20 and the open-adhd CLI"
disable-model-invocation: true
metadata:
  version: "0.6.0"
---

# /open-adhd:ship — the checklist for where the product is now

Agents make building cheap, which also makes building the wrong thing cheap, and a product nobody can install is not shipped. This guide exists so the person has one short list for the situation they are in, not the whole road at once. Good output is that list: every item is something that can be seen to be true (a file, a command's output, a person's answer), and anything `open-adhd check --json` reports as `fail` comes first, with its fix.

## Which situation
Ask which one fits, or read the repository and say which you guess and why (README, `open-adhd status`, what exists in the code). Then read only that reference.

| Situation | Reference | The checklist ends when |
|---|---|---|
| No clear person, pain or promise, or README, landing page and pricing disagree | [references/aim.md](references/aim.md) | The north star, three non-goals and the first channel are recorded, and the disagreements are listed with the person's answer on which is true. |
| About to build something big and untested, or "will people want this" | [references/probe.md](references/probe.md) | A falsifiable bet with kill criteria written before the test, a deadline, and a decision (continue, narrow, pivot, stop) recorded once the numbers are in. |
| Choosing or structuring the stack, design system, hosting or data | [references/stack.md](references/stack.md) | A one-page `docs/ARCHITECTURE.md` the person approved, including the exact command the agent uses to verify its work. |
| "Almost done" or a first release | [references/deliver.md](references/deliver.md) | Every `fail` from `open-adhd check` is fixed and a stranger's path (download, install, open, pay, activate, update) has been rehearsed on a clean machine. |

Situations overlap in real projects. When two apply, finish the earlier row's list first, because a stack chosen for an unproven promise is the common waste.

## Working with it
- One question at a time, the recommended answer first, so the person can say yes.
- Record what was decided where the reference says to; a decision that exists only in the chat is lost with the session.
- Stuck on a technical hurdle for more than an hour: shrink to the smallest repro, search the issue tracker, then the official docs for the version in use. `/open-adhd:focus` covers failure loops.
- To understand a subsystem rather than only generate it, `/open-adhd:learn` is the better tool.
