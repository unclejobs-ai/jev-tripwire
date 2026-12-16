// Jev Tripwire · PreToolUse hook protocols (Claude Code / Codex, Antigravity).
import { spawn } from "node:child_process";
import fs from "node:fs";
import { t } from "./i18n.mjs";
import { evaluateToolCall, shellCommand, GUARD_FAILED } from "./policy.mjs";

// The pre-tool hook answers by this time after the process started (the hook allows 5 s), whatever the check is doing.
const HOOK_MS = 4000;
// The timed child: any read error, a short or invalid payload or a thrown check exits non-zero with no frame.
const CHECK = `const m = await import(${JSON.stringify(import.meta.url)});
const fs = await import("node:fs");
process.stdout.write(JSON.stringify(m.checkFrame(process.argv[1], fs.readFileSync(0, "utf8"))));`;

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

/** The Claude Code / Codex PreToolUse answer: deny with the block text, or null (allow). */
export function hookResponse(event, payload = {}) {
  if (event !== "PreToolUse") return null;
  const v = evaluateToolCall({ tool: payload.tool_name, input: payload.tool_input, cwd: payload.cwd || process.cwd(), session: sessionOf(payload) });
  return v.block ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: v.block } } : null;
}
/** The Antigravity (camelCase protojson) PreToolUse answer: { decision: "allow" } or { decision: "deny", reason }. */
export function hookResponseAgy(event, payload = {}) {
  if (event !== "PreToolUse") return {};
  const cwd = payload.cwd || (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) || process.cwd();
  const tc = payload.toolCall || {};
  const v = evaluateToolCall({ tool: tc.name, input: tc.args || {}, cwd, session: typeof payload.conversationId === "string" ? payload.conversationId : "" });
  return v.block ? { decision: "deny", reason: v.block } : { decision: "allow" };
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

