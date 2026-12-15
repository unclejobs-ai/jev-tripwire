// open-adhd core · hook protocols (Claude Code / Codex, Antigravity). Split out of openadhd.mjs; the entry file re-exports everything here.
import fs from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { t } from "./i18n.mjs";
import { kpath, isOff, isProject, updateSession, queueNudge, drainNudges, scopeOf, fire, settle, threadsOff } from "./state.mjs";
import { threadOnPrompt, lastThread, threadShown, endSessionThreads, askClose, closeAskNote, daysAgo, oneLine, glanceLine } from "./thread.mjs";
import { compass, compassHash } from "./compass.mjs";
import { looksLikePull, isTypedRequest, ownText } from "./commands.mjs";
import { recallDropped } from "./parked.mjs";
import { mondayLine } from "./week.mjs";
import { recordToolResult, evaluateToolCall, shellCommand, GUARD_FAILED } from "./policy.mjs";

// The pre-tool hook answers by this time after the process started (the hook allows 5 s), whatever the check is doing.
const HOOK_MS = 4000;
// The timed child: any read error, a short or invalid payload or a thrown check exits non-zero with no frame.
const CHECK = `const m = await import(${JSON.stringify(import.meta.url)});
const fs = await import("node:fs");
process.stdout.write(JSON.stringify(m.checkFrame(process.argv[1], fs.readFileSync(0, "utf8"))));`;

// ---------- hook protocol: Claude Code & Codex ----------
export function readStdin() {
  try { return JSON.parse(fs.readFileSync(0, "utf8") || "{}"); } catch { return {}; }
}
/** The PreToolUse payload: a JSON object, or null when it cannot be read (a read error, empty, cut-off or other text). */
export function readPreToolPayload() {
  try {
    const p = JSON.parse(fs.readFileSync(0, "utf8"));
    return p && typeof p === "object" && !Array.isArray(p) ? p : null;
  } catch {
    return null;
  }
}
/**
 * The session of a Claude Code / Codex payload: session_id, with agent_id for a sub-agent's calls (Claude Code sends
 * both; Codex sub-agents send the parent's session_id). "" when there is none.
 */
export const sessionOf = (payload = {}) => [payload.session_id, payload.agent_id].filter((x) => typeof x === "string" && x).join(":");

/**
 * The thread moments, in any repo, shared by the hook protocols. On a prompt: the first request of a session becomes
 * its thread (never a sub-agent's), and a pull note is given only when the session already has a thread (never on the
 * prompt that set it). At session start (not on resume or compaction): the last undecided thread of this repo, once,
 * with its age. Once a week per repo, a typed prompt of an attended session also gets the Monday line (user only).
 * A headless run (pi -p, claude -p: no person) captures no thread. Outside a project (isProject) nothing is captured
 * and no last thread is shown.
 * Returns { notes: lines for the model, user: a line for the person, captured, shown }. The session-start line counts as
 * shown (a "thread-shown" row) when this returns, unless `logShown` is false: then the host logs it once it has
 * delivered the line, and `shown` is the thread that line names (null when there is none).
 */
function threadNotes(scope, { prompt, text, subagent = false, source, attended = false, headless = false, logShown = true }) {
  const notes = [];
  let user = "", shown = null, resume;
  const off = threadsOff();
  const { thread, captured } = prompt && !off ? threadOnPrompt(scope, text, { subagent, attended: !headless }) : {};
  if (captured) {
    notes.push(t("threadSet", { text: oneLine(thread.text) }));
    threadShown(scope, thread, "capture");
  }
  // The first typed prompt after a close-ask may be the person's answer: the model is told once how to record it.
  // Harness text (a notification, a hand-back) does not use it up.
  const answer = prompt && !off && !subagent && isTypedRequest(text) ? closeAskNote(scope) : "";
  if (answer) notes.push(answer);
  if (!prompt && !off && !subagent && (!source || source === "startup" || source === "clear") && isProject(scope)) {
    const { last, open } = lastThread(scope);
    if (last) {
      const n = daysAgo(last.at);
      const v = { age: n === 0 ? t("ageToday") : n === 1 ? t("ageYesterday") : t("ageDays", { n }), text: oneLine(last.text), more: open > 1 ? t("threadMore", { n: open }) : "", id: last.id };
      const title = glanceLine(last.text);
      user = t("threadLastUser", { ...v, text: title });
      notes.push(t("threadLastModel", v));
      if (logShown) threadShown(scope, last, "session-start");
      else { shown = last; resume = { title, age: v.age, open }; }
    }
  }
  // A typed request (never a brief, notification, hand-back or sub-agent prompt) naming an idea dropped in this repo.
  const recall = prompt && !subagent && isTypedRequest(text) ? recallDropped(scope, ownText(text), "prompt") : null;
  if (recall) {
    notes.push(recall.model);
    user = recall.user;
  }
  if (prompt && !captured && !subagent && thread && looksLikePull(text)) {
    fire(scope, "pull", { rule: "pull-prompt" });
    threadShown(scope, thread, "pull-note");
    // The note ends "NOW: {now}." itself, so a thread ending in a period would read "..".
    notes.push(t("pullNote", { now: oneLine(thread.text).replace(/[.。]+$/, "") }));
    if (!user) user = t("pullPark", { thread: oneLine(thread.text) });
  }
  // The Monday line goes to the person only, with the first typed prompt of an attended session if nothing else is said (week.mjs).
  if (prompt && !subagent) { const week = mondayLine(scope, text, { attended, free: !user }); if (week) user = week; }
  return { notes, user, captured, shown, ...(resume && { resume }) };
}
/**
 * A new prompt settles what the session left open: a block never re-run is "abandoned"; a pull note or dropped recall
 * nothing acted on is "ignored" one prompt later, since the person's answer to it ("park it") is usually the next
 * prompt and the command it leads to runs after that prompt.
 */
function settleOnPrompt(scope) {
  settle(scope, ["pull", "block", "recall"], (item) => {
    if (item.kind === "block") return "abandoned";
    item.prompts = (Number(item.prompts) || 0) + 1;
    return item.prompts >= 2 ? "ignored" : "";
  });
}
/**
 * The thread moments for a host that is not a hook command (the pi extension): the same settle, thread capture,
 * session-start line, dropped recall, pull note and close-ask that hookResponse gives Claude Code and Codex, with the
 * same records, and no compass (pi keeps the compass in a system-prompt section frozen per session).
 *   "start": source as Claude Code's SessionStart source (startup / clear show the last thread; resume does not).
 *   "prompt": text the run started with; subagent for text no person typed (it settles, but notes and writes nothing).
 *   "stop": the session went idle; attended when a person can see and answer the close-ask (askClose).
 *   "end": the session's threads are marked ended (an unanswered close-ask is recorded so).
 * Returns { notes, user, captured, shown }, plus resume { title, age, open } for a session-start picker. Never throws. The session-start
 * line is not logged as shown here: the host calls threadShown(scope, shown, "session-start") once the person has it.
 */
export function threadMoment(event, { cwd = process.cwd(), session = "", text = "", source, subagent = false, attended = false } = {}) {
  const none = { notes: [], user: "", captured: false, shown: null };
  try {
    const scope = scopeOf(cwd, session);
    if (isOff(scope.root)) return none;
    if (event === "end") { endSessionThreads(scope); return none; }
    if (event === "stop") return { ...none, user: subagent || threadsOff() ? "" : askClose(scope, { attended }) };
    if (event !== "start" && event !== "prompt") return none;
    const prompt = event === "prompt";
    if (prompt) settleOnPrompt(scope);
    return threadNotes(scope, { prompt, text, subagent, source, attended, headless: prompt && !attended, logShown: false });
  } catch {
    return none;
  }
}
/**
 * True when the compass with hash `h` was already given: to this session (kept in its session file, so sessions with
 * different threads in one repo do not re-send it to each other), or with no session id, in this repo. Records `h`.
 */
function compassSeen(scope, h) {
  let same = false;
  if (scope.session) {
    updateSession(scope, (ses) => { same = ses.compassSeen === h; ses.compassSeen = h; });
    return same;
  }
  const f = kpath(scope.root, path.join("runtime", "compass.seen"));
  try { same = fs.readFileSync(f, "utf8") === h; } catch {}
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, h); } catch {}
  return same;
}

export function hookResponse(event, payload = {}) {
  const cwd = payload.cwd || process.cwd();
  const session = sessionOf(payload);
  // The check looks up the project and the kill switch itself, once.
  if (event === "PreToolUse") {
    const v = evaluateToolCall({ tool: payload.tool_name, input: payload.tool_input, cwd, blocksOnly: true, session });
    if (v.block) return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: v.block } };
    return null;
  }
  const scope = scopeOf(cwd, session);
  const root = scope.root;
  if (isOff(root)) return null;
  if (event === "SessionEnd") {
    endSessionThreads(scope);
    return null;
  }
  if (event === "SessionStart" || event === "UserPromptSubmit") {
    const prompt = event === "UserPromptSubmit";
    // A new prompt settles what this session left open (settleOnPrompt).
    if (prompt) settleOnPrompt(scope);
    const { notes, user, captured } = threadNotes(scope, { prompt, text: payload.prompt, subagent: !!payload.agent_id, source: payload.source, attended: attendedClaude(), headless: !attendedClaude() });
    const reply = (lines) => lines.length || user ? { ...(user ? { systemMessage: user } : {}), ...(lines.length ? { hookSpecificOutput: { hookEventName: event, additionalContext: lines.join("\n") } } : {}) } : null;
    if (!root) return reply(notes);
    if (compassSeen(scope, compassHash(root, { session })) && prompt) return reply(notes);
    // The compass's NOW line already names a thread set by this prompt.
    return reply([compass(root, { session }), ...notes.slice(captured ? 1 : 0)]);
  }
  if (event === "PostToolUse" || event === "PostToolUseFailure") {
    // Claude Code sends failed calls to PostToolUseFailure ({ error, is_interrupt }), not PostToolUse.
    // A user abort (is_interrupt) is not a failure of the command, so it neither counts nor resets the streak.
    const failed = event === "PostToolUseFailure";
    if (failed && payload.is_interrupt) return null;
    // Soft warnings only for calls that ran; evaluating them on a failure would spend the 6 h dedupe for nothing.
    const v = failed ? {} : evaluateToolCall({ tool: payload.tool_name, input: payload.tool_input, cwd, session });
    const err = payload.error || (payload.tool_response?.is_error ? String(payload.tool_response.content || "error") : "") || (failed ? "error" : "");
    const r = recordToolResult({ tool: payload.tool_name, input: payload.tool_input, error: err, cwd, session });
    const notes = [v.warn, r.warn].filter(Boolean).join("\n");
    if (notes) return { hookSpecificOutput: { hookEventName: event, additionalContext: notes } };
    return null;
  }
  if (event === "Stop") {
    // The close-ask goes to the person only (systemMessage): a Stop "block" or additionalContext would keep the model
    // going. A stop that a stop hook already continued, or with background work or crons still due (the session is
    // paused, not done), does not spend the one ask.
    if (payload.stop_hook_active || payload.agent_id) return null;
    if (payload.background_tasks?.length || payload.session_crons?.length || threadsOff()) return null;
    const user = askClose(scope, { attended: attendedClaude() });
    return user ? { systemMessage: user } : null;
  }
  return null;
}
/**
 * False only on positive evidence that no person is at a Claude Code session: Claude Code marks the session
 * unattended (CLAUDE_CODE_SESSION_ATTENDED=0) in its hook processes. Measured: `claude -p` gives 0 and the terminal UI
 * 1, each also when the other value was inherited. CLAUDE_CODE_ENTRYPOINT is not used: a terminal UI started from an
 * SDK session's shell keeps the inherited `sdk-cli`. With no mark, the question is asked.
 */
function attendedClaude(env = process.env) {
  return env.CLAUDE_CODE_SESSION_ATTENDED !== "0";
}

/** The shell command a PreToolUse payload object carries, or "". */
const commandIn = (agy, payload) => shellCommand(String((agy ? payload.toolCall?.name : payload.tool_name) ?? ""), (agy ? payload.toolCall?.args : payload.tool_input) || {});
/**
 * True when a PreToolUse payload carries a shell command, read from the payload alone; also when there is no payload
 * object, or its command cannot be read (it may be a shell call).
 */
function isShellCall(agy, payload) {
  if (!payload || typeof payload !== "object") return true;
  try { return !!commandIn(agy, payload); } catch { return true; }
}

/** The PreToolUse answer of a protocol: allow when reason is null, otherwise deny with that reason. */
const answer = (agy, reason) => reason == null ? (agy ? { decision: "allow" } : null)
  : agy ? { decision: "deny", reason } : { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };

/** The PreToolUse answer when the check fails or throws: a shell call is denied, any other call is allowed. Never throws. */
export function preToolFallback(format, payload = {}) {
  const agy = format === "agy";
  if (!isShellCall(agy, payload)) return answer(agy, null);
  let reason = GUARD_FAILED;
  try { reason = t("guardTimeoutBlock"); } catch {}
  return answer(agy, reason);
}

/**
 * The check in the timed child. The text must be the whole JSON payload of a shell call (an empty, cut-off or other
 * payload throws); the answer is a frame {v: 1, decision: "allow"} or {v: 1, decision: "deny", reason}. An answer
 * of the check that is neither the protocol's allow nor a deny with a reason throws too: only a pass allows.
 */
export function checkFrame(format, text) {
  const agy = format === "agy";
  const payload = JSON.parse(text);
  if (!payload || typeof payload !== "object" || !commandIn(agy, payload)) throw new Error("not a shell call");
  const out = (agy ? hookResponseAgy : hookResponse)("PreToolUse", payload);
  const reason = (agy ? out?.reason : out?.hookSpecificOutput?.permissionDecisionReason) ?? null;
  if ((reason !== null && (typeof reason !== "string" || !reason)) || JSON.stringify(out) !== JSON.stringify(answer(agy, reason))) throw new Error("not a PreToolUse answer");
  return reason === null ? { v: 1, decision: "allow" } : { v: 1, decision: "deny", reason };
}

/** The protocol answer for the child's output; throws unless it is exactly one valid frame. */
function readFrame(agy, text) {
  const f = JSON.parse(text);
  const keys = f && typeof f === "object" ? Object.keys(f).sort().join() : "";
  if (f?.v === 1 && f.decision === "allow" && keys === "decision,v") return answer(agy, null);
  if (f?.v === 1 && f.decision === "deny" && typeof f.reason === "string" && f.reason && keys === "decision,reason,v") return answer(agy, f.reason);
  throw new Error("invalid check frame");
}

/**
 * PreToolUse for the hook command, answered within HOOK_MS of the process start. The whole check of a shell call
 * (project and kill-switch lookup, the original text check, lexing, lock, ps, logging) runs once in a child process,
 * which is killed and not waited for when the time runs out: the call is then denied, as on any error (a pipe error,
 * a non-zero exit, a missing or invalid frame). A payload that could not be read (null) is denied. Other calls are
 * answered here.
 */
export async function boundedPreToolUse(format, payload = {}) {
  const agy = format === "agy";
  const deny = () => preToolFallback(format, payload);
  if (!payload || typeof payload !== "object") return deny();
  if (!isShellCall(agy, payload)) return (agy ? hookResponseAgy : hookResponse)("PreToolUse", payload);
  return new Promise((resolve) => {
    let out = "", done = false, child = null;
    // The answer is settled first, so a failing clean-up of the child cannot lose it.
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
      if (!child) return;
      try {
        child.kill("SIGKILL");
        child.unref();
        child.stdin.destroy();
        child.stdout.destroy();
      } catch {}
    };
    const timer = setTimeout(() => finish(deny()), Math.max(0, HOOK_MS - performance.now()));
    try {
      child = spawn(process.execPath, ["--input-type=module", "-e", CHECK, agy ? "agy" : "claude"], { stdio: ["pipe", "pipe", "ignore"] });
    } catch {
      return finish(deny());
    }
    child.on("error", () => finish(deny()));
    child.stdin.on("error", () => finish(deny()));
    child.stdout.on("error", () => finish(deny()));
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => { out += d; });
    child.once("close", (code) => { try { finish(code === 0 ? readFrame(agy, out) : deny()); } catch { finish(deny()); } });
    child.stdin.end(JSON.stringify(payload));
  });
}

// ---------- hook protocol: Antigravity (camelCase protojson) ----------
export function hookResponseAgy(event, payload = {}) {
  const cwd = payload.cwd || (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) || process.cwd();
  const session = typeof payload.conversationId === "string" ? payload.conversationId : "";
  if (event === "PreToolUse") {
    const tc = payload.toolCall || {};
    const v = evaluateToolCall({ tool: tc.name, input: tc.args || {}, cwd, blocksOnly: true, session });
    if (v.block) return { decision: "deny", reason: v.block };
    return { decision: "allow" };
  }
  const scope = scopeOf(cwd, session);
  const root = scope.root;
  if (isOff(root)) return {};

  if (event === "SessionStart") {
    const { notes } = threadNotes(scope, { prompt: false, source: payload.source });
    const msgs = root ? [compass(root, { session }), ...notes] : notes;
    if (root) compassSeen(scope, compassHash(root, { session }));
    return msgs.length ? { injectSteps: [{ systemMessage: { systemMessage: msgs.join("\n") } }] } : {};
  }
  if (event === "PreInvocation") {
    const isFirstInvocation = payload.invocationNum === undefined || Number(payload.invocationNum) <= 1;
    if (isFirstInvocation) settleOnPrompt(scope);
    // The thread and the pull note on the first invocation of a turn; a repeated input in the same conversation is
    // not noted twice.
    const pullKey = `${payload.conversationId || ""}:${String(payload.lastUserInput || "").trim()}`;
    let duplicate = !isFirstInvocation;
    if (!duplicate) updateSession(scope, (ses) => { if (ses.lastPullKey === pullKey) duplicate = true; else ses.lastPullKey = pullKey; });
    const { notes, captured } = duplicate ? { notes: [], captured: false } : threadNotes(scope, { prompt: true, text: payload.lastUserInput });
    // The compass's NOW line already names a thread set by this input.
    const msgs = root && !compassSeen(scope, compassHash(root, { session })) ? [compass(root, { session }), ...notes.slice(captured ? 1 : 0)] : notes;
    for (const n of drainNudges(scope)) msgs.push(n);
    if (!msgs.length) return {};
    return { injectSteps: [{ systemMessage: { systemMessage: msgs.join("\n") } }] };
  }
  if (event === "PostToolUse") {
    // AGY PostToolUse only supports overwriteResult (replaces stdout), so never overwrite normal output.
    // Record warnings/failure streaks and queue them for the next PreInvocation instead.
    const tc = payload.toolCall || {};
    const v = evaluateToolCall({ tool: tc.name, input: tc.args || {}, cwd, session });
    const r = recordToolResult({ tool: tc.name, input: tc.args || {}, error: payload.error || "", cwd, session });
    if (root && v.warn) queueNudge(scope, v.warn);
    if (root && r.warn) queueNudge(scope, r.warn);
    return {};
  }
  // Stop: AGY Stop only supports decision:"continue" (forces an extra turn), so it gets nothing; there is no line for
  // the person to carry a close-ask.
  return {};
}
