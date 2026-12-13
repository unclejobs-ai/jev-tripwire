---
name: learn
description: Understand a concept, article, paper, codebase or library by predicting first, trying it by hand, and explaining it in your own words, one point per session. For the person who wants to learn, not just to get an answer. Invoked with /open-adhd:learn ("공부하자", "읽어 보자", "teach me", "explain this"), usually with a file, a concept or a link. Deciding whether to adopt a tool belongs to /open-adhd:focus.
license: MIT
compatibility: "Requires Node >= 20"
disable-model-invocation: true
metadata:
  version: "0.6.0"
---

# /open-adhd:learn — predict first, one point at a time

A fact that was predicted and then checked sticks, and one that was only read does not. So a session is one point (15 to 20 minutes), arranged so the person's own guess comes before the answer. Good output is a person who can say the mechanism in their own words, plus a note they can come back to.

## One session
- **Predict first.** Show up to 15 lines of real code, or name the concept, and ask "what will this do?" or "what is X, in two lines?" Hold the answer back until they have guessed.
- **Explain in known words.** Bridge a new term in three layers: everyday word, formal term, code symbol.
- **Try it.** A tiny experiment (`node -e`, a minimal test, a playground): change one variable and watch what changes.
- **Compare.** Point only at the gap between the guess and what happened, in plain facts and without cheerleading.
- **Their words.** Ask them to explain the mechanism and tie it to something they already build. Keep their sentence; if it is partly wrong, add the correction beneath it instead of erasing it.
- **Stop cleanly.** Write one short note with one recall question for tomorrow, next week or next month, and name the single next step.

The note goes in `$OPENADHD_LEARN_HOME` when that is set, otherwise in `~/.openadhd/learn/<date>-<topic>.md`, and its path is printed. A session is done when the note exists and the person has said the mechanism in their own words. To revisit, the person starts a session with the note's path and the recall question comes first.

## An article, paper or link
Read the primary source in full, then pull out one to three concrete claims, the kind of evidence (experiment, experience or opinion) and the limits. Ask "which of these, if any, would you test in your product?" before giving your own view. Mark ideas that were not tried as `not tried yet`.

## Learning while building with agents
- Implement a minimal version by hand first, then let the agent reproduce it and compare.
- Core agent-written code that cannot be explained line by line is simplified or reverted before it is kept.
- Write module names, signatures and TODOs yourself; let the agent fill in the details.
- Curated reading is in [references/LIBRARY.md](references/LIBRARY.md).
