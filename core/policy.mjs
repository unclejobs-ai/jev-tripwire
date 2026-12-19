// Jev Tripwire · tool-call policy: block or pass one call (shared by every adapter).
import os from "node:os";
import path from "node:path";
import { t } from "./i18n.mjs";
import { isOff, logEvent, scopeOf, hash, fire, settle } from "./state.mjs";
import { SHELL_TOOLS, WRITE_TOOLS, PATCH_TOOLS, CODE_TOOLS, segments, expandHome, commandOf, codeCommands, writeTargets } from "./commands.mjs";
import { LEGACY_HEAVY, isHeavyCommand, runningHeavy, lockedHeavy, heavyLockDir, unwrapIndex } from "./heavy.mjs";
import { legacyCheck, detect, commandWords, hasOpaqueHeavyRunner } from "./guard.mjs";
import { lex } from "./shell.mjs";

const CONFIRM_MARK = /#\s*jev-tripwire:confirmed\s+.+$/;
const READ_ONLY_HEAD = /^\s*(sudo\s+)?(grep|rg|pgrep|pkill|ps|ls|cat|echo|printf|head|tail|sed|awk|which|man|wc|less|kill)\b/;
// The pre-tool check answers within this time (the hook allows 5 s); a heavy state still unknown then blocks.
const CHECK_MS = 3500;
// A PowerShell escape (`t, `n, `$ …) or line continuation, which a bash reader takes for an unclosed backtick.
const PS_ESCAPE = /`(?:[0abefnrtv$"'`]|\r?$)/m;

/**
 * Shell guard verdict: the original text check first (its block stands, except that for bash grammar a kill-switch
 * name used only as text is not blocked for the name: guard.mjs switchMentionOnly, on `read()`), then, for bash
 * grammar, the new detections on one reading of the command (`read()`). `host` is "bash", "powershell" (the
 * original check only) or "" (unknown: text with PowerShell escapes is not refused as unreadable). Returns null or
 * { rule, what, target }. A command the guard fails to read, or an error in either check, blocks, never passes.
 */
function shellBlock(cmd, scope, host, read) {
  let legacy = null;
  try {
    legacy = legacyCheck(cmd, scope.cwd, null, host === "powershell" ? null : read);
    if (legacy || host === "powershell") return legacy;
    return detect(cmd, scope.cwd, null, read(), {}, host === "" && PS_ESCAPE.test(cmd)) || null;
  } catch (e) {
    logEvent(scope, { rule: "guard-error", message: String(e && e.message).slice(0, 200) });
    return legacy || { rule: "unknown", what: "a command the guard could not read" };
  }
}
/**
 * The command text of a shell-like tool call, or "" (writes and patches carry no command). A codemode/eval call gives
 * the shell commands its code passes as `command` strings, one per line. Reads no file.
 */
export function shellCommand(tName, input) {
  if (CODE_TOOLS.test(tName)) return codeCommands(input).join("\n");
  return !PATCH_TOOLS.test(tName) && (SHELL_TOOLS.test(tName) || !WRITE_TOOLS.test(tName)) ? commandOf(input) : "";
}
// The target shown in a block text: one short plain line, or a placeholder (never a fragment of the command's own text).
function shownTarget(target) {
  const one = String(target ?? "").replace(/\s*#.*$/s, "").replace(/\s+/g, " ").trim();
  return one && one.length <= 80 && !/[`"']/.test(one) ? one : "<target>";
}
function blockText(v) {
  if (v.rule === "killswitch") return t("killSwitchBlock");
  if (v.rule === "forbidden-delete") return t("forbiddenDeleteBlock", { target: shownTarget(v.target) });
  if (v.rule === "unknown") return t("unknownTargetBlock", { what: v.what });
  return t("irreversibleBlock", { what: v.what, target: shownTarget(v.target) });
}
/** The block of a shell call whose check failed: no error lets a shell call through. Never throws. */
export const GUARD_FAILED = "jev-tripwire — the guard failed while checking this command, so it is blocked.";
function failedShell(cwd, e) {
  logEvent(scopeOf(cwd), { rule: "guard-error", message: String(e && e.message).slice(0, 200) });
  try { return { block: blockText({ rule: "unknown", what: "a command the guard could not check" }) }; } catch { return { block: GUARD_FAILED }; }
}

/**
 * Returns { block?: string } for one tool call. Never throws. The call is classified first, before any work that can
 * fail: for a shell call (or a codemode/eval call that passes shell commands) any error blocks; only a pass of the
 * checks lets it through. Any other call fails open. A call whose command cannot be read counts as a shell call.
 */
export function evaluateToolCall({ tool = "", input = {}, cwd, session = "" } = {}) {
  const deadline = Date.now() + CHECK_MS;
  const dir = cwd ?? process.cwd();
  let tName, cmds;
  try {
    tName = String(tool);
    cmds = CODE_TOOLS.test(tName) ? codeCommands(input) : [shellCommand(tName, input)].filter(Boolean);
  } catch (e) {
    return failedShell(cwd, e);
  }
  if (cmds.length) {
    try {
      // A command inside a codemode/eval script runs through the bash tool.
      for (const cmd of cmds) {
        const v = shellCall(CODE_TOOLS.test(tName) ? "bash" : tName, cmd, dir, deadline, session);
        if (v.block) return v;
      }
      return {};
    } catch (e) {
      return failedShell(cwd, e);
    }
  }
  try {
    return otherCall(tName, input, dir, session);
  } catch (e) {
    logEvent(scopeOf(cwd), { rule: "guard-error", message: String(e && e.message).slice(0, 200) });
    return {};
  }
}

/**
 * A call first settles the open blocks of its session, and a block it gets is a fired row. Records never change a
 * verdict: fire, settle and logEvent never throw.
 */
function recorder(scope, key, confirmed) {
  settle(scope, ["block"], (item) => item.key === key ? (confirmed ? "confirmed-rerun" : "retried") : "");
  return (ev) => fire(scope, "block", ev, key);
}

/** A shell call: block or {} (pass). Any error it throws blocks the call (evaluateToolCall). */
function shellCall(tName, cmd, cwd, deadline, session) {
  const scope = scopeOf(cwd, session);
  if (isOff(cwd)) return {};
  const record = recorder(scope, hash(cmd.replace(CONFIRM_MARK, "").trim()), CONFIRM_MARK.test(cmd));
  const host = /^powershell$/i.test(tName) ? "powershell" : /^bash$/i.test(tName) ? "bash" : "";
  // One reading of the command, made when first needed; a reader error is thrown to the check that asked for it.
  let lx;
  const read = () => (lx ??= lex(cmd));
  const verdict = shellBlock(cmd, scope, host, read);
  if (verdict) {
    const rule = verdict.rule === "unknown" ? "irreversible" : verdict.rule;
    record(rule === "killswitch" ? { rule, tool: tName } : rule === "forbidden-delete" ? { rule, target: verdict.target } : { rule, what: verdict.what });
    return { block: blockText(verdict) };
  }
  // Until a command is known not to be heavy, an error blocks it, as the original check could have.
  try {
    const noHeavyRun = !/\b(jev-tripwire|tripwire\.mjs)["']?\s+heavy\s+run\b/.test(cmd);
    const rawLegacy = () => noHeavyRun && segments(cmd).parts.some((seg) => !READ_ONLY_HEAD.test(seg) && LEGACY_HEAVY.some((re) => re.test(seg)));
    let parsedHeavy = false, legacyHeavy = false;
    if (host === "powershell") {
      legacyHeavy = rawLegacy();
    } else {
      const lx = read();
      const cmds = commandWords(cmd, lx);
      parsedHeavy = cmds.some((words) => isHeavyCommand(words));
      const wordLegacy = cmds.some((words) => {
        const vals = words.map((w) => w.value);
        const start = unwrapIndex(vals);
        if (start >= vals.length) return false;
        const head = path.posix.basename(vals[start]);
        if (READ_ONLY_HEAD.test(head)) return false;
        const line = [head, ...vals.slice(start + 1)].join(" ");
        return LEGACY_HEAVY.some((re) => re.exec(line)?.index === 0);
      });
      // (a) LEGACY_HEAVY on unwrapped command words + inner shell/eval strings; (b) fail closed on opaque runners when raw text matches.
      legacyHeavy = noHeavyRun && (wordLegacy || ((parsedHeavy || hasOpaqueHeavyRunner(lx)) && rawLegacy()));
    }
    // The original forms keep the original check (lock or process list); forms only the new reader sees block only on the lock.
    if (legacyHeavy || parsedHeavy) {
      const live = legacyHeavy ? runningHeavy(process.pid, deadline) : lockedHeavy(deadline);
      if (live) {
        record({ rule: "heavy-block" });
        if (live.lockUnreadable) return { block: t("heavyLockBlock", { path: heavyLockDir() }) };
        return { block: live.unavailable ? t("heavyScanBlock") : t("heavyBlock", { pid: live.pid, cmd: String(live.cmd).slice(0, 200) }) };
      }
    }
  } catch (e) {
    logEvent(scope, { rule: "guard-error", message: String(e && e.message).slice(0, 200) });
    return { block: t("heavyScanBlock") };
  }
  return {};
}

/** A write, patch or other call: blocked only when it writes the kill switch. Errors fail open (evaluateToolCall). */
function otherCall(tName, input, cwd, session) {
  if (isOff(cwd)) return {};
  const targets = writeTargets(tName, input);
  if (!targets.length) return {};
  const scope = scopeOf(cwd, session);
  const record = recorder(scope, hash(tName + "\0" + targets.map((w) => path.resolve(cwd, expandHome(w.path))).join("\0")), false);
  for (const w of targets) {
    const abs = path.resolve(cwd, expandHome(w.path));
    if (/(^|\/)\.jev-tripwire\/off$/.test(abs) || abs === path.join(os.homedir(), ".jev-tripwire", "off")) {
      record({ rule: "killswitch", tool: tName });
      return { block: t("killSwitchBlock") };
    }
  }
  return {};
}
