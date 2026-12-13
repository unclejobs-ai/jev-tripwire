---
name: focus
description: Keep the one thing you are doing in view, and settle whatever pulls you away from it. Use when the person is lost or stuck ("what was I doing", "what do I do today", a command failing again and again), is drawn to a new tool, idea or link ("잠깐", "끌린다", "이거 해볼까", "should we try"), or wants to refine, switch, close or drop the current thread.
license: MIT
compatibility: "Requires Node >= 20 and the open-adhd CLI"
metadata:
  version: "0.6.0"
---

# /open-adhd:focus — one thread, and what to do when something pulls

open-adhd already does the bookkeeping. The first request of a session becomes its **Thread** (the one thing being pushed), shown again at the next session start. A prompt that looks like a new pull gets a one-line note naming the thread. An idea put aside is **Parked**; an idea decided against is **Dropped**, and a later prompt or install that names it is told why. After a commit, a turn end asks once whether to close the thread. Three identical failures in a row trigger a warning. This skill is for the moments where the person wants a judgement or a hand.

## Restating the thread
The captured line is the first line of the first request, so it may say nothing about when it is done. Read it with `open-adhd now`. When it does not name an outcome and a way to see that it is reached (a command, a screen, a file), propose one sharper line and, once the person agrees, store it with `open-adhd now "<line>"`. Done when the stored line names both. The detail on sharpening a vague task is in [references/sharpen-and-verify.md](references/sharpen-and-verify.md).

## A pull
Something new is tempting: a tool, an app, a skill, an idea, a link. Strong pulls often fade by tomorrow, so the aim is a short answer (about 30 seconds, no research) that returns the person to the thread. Ask only what is needed from: who asked for this (name a person and one piece of evidence), whether something already owned covers it, what the smallest version is, whether it finishes today, and whether it has been done by hand three times (only then automate). Then the person picks one outcome and you run it:
- It belongs to the thread: carry on.
- Later: `open-adhd park "<idea>"`. This is the default when unsure.
- No: `open-adhd drop "<idea>" --why "<reason>"`, so the reason is recalled the next time it comes up.
- More urgent than the thread: `open-adhd now "<new line>"`. The old thread is closed as replaced; say what was left unfinished.

The person decides; propose, and record only what they chose. Done when the idea sits in exactly one of those places and the work is back on the thread. When a real choice between options is the question, compare two or three on cost, risk and how easy it is to undo, recommended option first, and put the reason in the park, drop or close line so it can be found later.

## Stuck, or a failure that repeats
Guessing again after the third identical failure rarely helps. Stop, then do one of: read the full error and the primary docs for the version in use; build a minimal repro of about ten lines; or shrink the thread to a 30-minute slice that can be seen working and park the rest. If the premise itself looks weak, say so plainly and let the person choose between narrowing and dropping. With more than 50 dirty files, any dirty file older than 7 days, or a very long session, commit a checkpoint and continue in a fresh session. Done when the failing command passes or the thread line has been narrowed and the rest parked. The signals open-adhd raises and the usual response to each are in [references/signals.md](references/signals.md).

## Closing
`open-adhd done "<artifact>"` records what was made or shown, `open-adhd not` records that it was not done, `open-adhd drop "<why>"` abandons it, and `open-adhd keep` leaves it for next time. Before closing a thread that changed core code and has no automated test, a fresh read-only look from the `open-adhd-verifier` agent is worth it: a writer grades its own work too kindly. It returns PASS or FAIL with the command evidence, and that evidence goes into the artifact line. Core code that cannot be explained in plain sentences is simplified or reverted first. A mistake that happens twice becomes a rule with `open-adhd lesson "<mistake>" --rule "<rule>"`. Claims rest on evidence (a file, a command, a link), and "unknown" is a fine answer.
