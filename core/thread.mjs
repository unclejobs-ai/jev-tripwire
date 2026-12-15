// open-adhd core · Thread (= NOW): the one thing a session is pushing. Kept per repo in ~/.openadhd/threads.jsonl, so
// it works in any repo with no init. Rows are only appended, never rewritten:
//   { op: "open",  id, repo, session, text, source: auto|explicit|migrated, ev, at }
//   { op: "end",   id, repo, at }                 the session ended with the thread still undecided
//   { op: "resume", id, repo, at }                its session came back (a prompt after the end)
//   { op: "close", id, repo, how, output?, at }   how: done | not | drop | replaced
//   { op: "ask",   id, repo, ev, at }             the person was asked once to close it (close-ask, slice 6)
//   { op: "keep",  id, repo, at }                 the person chose to keep it for next time
// A thread is undecided until a close row. An ended thread is listed at the next session start; it stays current only
// for its own session (a resume). Records (events.jsonl) carry thread ids only, never the text: "thread-set" is the fired row (its id is
// the thread's `ev`), the close is its outcome row, and "thread-shown" / "thread-ended" are plain rows. "close-ask" is
// a fired row too (its id is the ask row's `ev`), with exactly one outcome: done / not / dropped / replaced when the
// thread is closed, kept, or unanswered when its session ends first.
import path from "node:path";
import crypto from "node:crypto";
import { homeDir, appendJsonl, readJsonl, ts, logEvent, repoOf, isOff, isProject, kpath, hash, asScope, readSession, updateSession } from "./state.mjs";
import { isTypedRequest, ownText, isRelayPrompt } from "./commands.mjs";
import { t } from "./i18n.mjs";

export const threadsFile = () => path.join(homeDir(), "threads.jsonl");
export const CLOSE_HOW = ["done", "not", "drop"];
const TEXT_MAX = 100;
// A first prompt that only greets, agrees or says "go on" is not a request to hold; the next one is taken instead.
const ACK = /^(hi|hello|hey|ok(ay)?|yes|yep|no|nope|y|n|thanks?( you)?|ty|continue|go( on)?|proceed|keep going|계속(해|하자)?|ㄱㄱ|응|네|예|ㅇㅇ|좋아|고마워|안녕)[\s.!?~]*$/i;
// A probe or test prompt ("reply with just: ok", "say OK", "ping") checks the harness; it is not work to hold.
const PROBE = /^(?:(?:please\s+)?(?:reply|respond|answer|say|print|output|return)\b.{0,40}?\b(?:ok|okay|pong|yes|hi|hello|done|test|\d+)\b[\s.!"'`]*$|ping|pong|test(?:ing)?|hello world)[\s.!?]*$/i;
const newId = () => crypto.randomBytes(4).toString("hex");
const undecided = (th) => !th.closed;
// The close-ask outcome a close records.
const ASK_OUTCOME = { done: "done", not: "not", drop: "dropped", replaced: "replaced" };

/** The local calendar day of a time ("YYYY-MM-DD"): "today" turns at local midnight, not at UTC midnight. */
export function localDay(at = Date.now()) {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** Whole local days from `at` to `now` (0 = today). */
export function daysAgo(at, now = Date.now()) {
  return Math.round((new Date(localDay(now) + "T00:00:00") - new Date(localDay(at) + "T00:00:00")) / 86400000);
}
/** One line, at most 100 characters. */
export function oneLine(text) {
  const line = String(text ?? "").replace(/\s+/g, " ").trim();
  const chars = Array.from(line);
  return chars.length > TEXT_MAX ? chars.slice(0, TEXT_MAX - 1).join("").trimEnd() + "…" : line;
}
const GLANCE_MAX = 48;
/**
 * A thread as a person reads it at a glance (the close-ask line): the first sentence or clause of the one line, and at
 * most 48 characters, cut at a word boundary (at the character for text with no spaces) with an ellipsis.
 */
export function glanceLine(text) {
  const full = oneLine(text);
  const first = full.split(/(?<=[.!?。])\s+|\s[—–-]\s/)[0];
  const chars = Array.from(first.replace(/[.。]+$/, ""));
  if (chars.length <= GLANCE_MAX) return chars.join("") + (first.length < full.length ? "…" : "");
  const cut = chars.slice(0, GLANCE_MAX - 1).join("");
  const space = cut.lastIndexOf(" ");
  return (space > GLANCE_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:]+$/, "") + "…";
}
/**
 * The thread a prompt names: the first line the person typed (pasted blocks, code and quotes skipped), ≤100 chars.
 * "" when the prompt is not a request to hold — harness text, our own output, a brief or report (isTypedRequest, the
 * pull detector's classifier), a slash command, or only a greeting or "go on".
 */
export function threadFromPrompt(prompt) {
  if (!isTypedRequest(prompt) || isRelayPrompt(prompt)) return "";
  // A pasted rule line ("──────") is not what the person typed: the first line with a letter or digit is.
  const text = oneLine(ownText(prompt).split("\n").find((l) => /[\p{L}\p{N}]/u.test(l)) || "");
  if (!text || ACK.test(text) || PROBE.test(text) || text.startsWith("/")) return "";
  return text;
}

function fold(rows, repo) {
  const byId = new Map();
  for (const r of rows) {
    if (!r || r.repo !== repo || typeof r.id !== "string") continue;
    const th = byId.get(r.id);
    if (r.op === "open" && !th) byId.set(r.id, { id: r.id, session: String(r.session || ""), text: String(r.text || ""), source: r.source, ev: r.ev, at: r.at, ended: false, closed: "", ask: "", answer: "" });
    else if (!th) continue;
    else if (r.op === "ask" && !th.ask && !th.closed) th.ask = String(r.ev || "");
    else if (r.op === "keep" && th.ask && !th.answer) th.answer = "kept";
    else if (r.op === "end") { th.ended = true; if (th.ask && !th.answer) th.answer = "unanswered"; }
    else if (r.op === "resume") th.ended = false;
    else if (r.op === "close" && !th.closed) {
      Object.assign(th, { closed: String(r.how || ""), closedAt: r.at, output: r.output });
      if (th.ask && !th.answer) th.answer = ASK_OUTCOME[th.closed] || th.closed;
    }
  }
  const at = (th) => Date.parse(th.at) || 0;
  return [...byId.values()].sort((a, b) => at(a) - at(b));
}
/**
 * Old .openadhd/now.jsonl rows become threads once (source "migrated"; a closed row is closed the same way). The old
 * file is read only, never changed. A row is known by its repo, position, day and text (the old code only appended
 * or edited rows in place), so it is brought in only once, and two same-day rows with the same text stay two threads.
 */
function importOldNow(s, repo, list) {
  if (!s.root || isOff(s.root)) return false;
  const rows = readJsonl(kpath(s.root, "now.jsonl"));
  if (!rows.length) return false;
  const byId = new Map(list.map((th) => [th.id, th]));
  let wrote = false;
  for (const [i, r] of rows.entries()) {
    if (!r || typeof r.thing !== "string" || !r.thing.trim()) continue;
    const id = "m-" + hash(`${repo}\0${i}\0${r.date}\0${r.thing}`);
    let th = byId.get(id);
    if (!th) {
      th = { id, session: "", text: r.thing, source: "migrated", ev: newId(), at: r.at || `${r.date}T00:00:00.000Z`, closed: "" };
      appendJsonl(threadsFile(), { op: "open", id, repo, session: "", text: th.text, source: th.source, ev: th.ev, at: th.at });
      logEvent(s, { rule: "thread-set", id: th.ev, thread: id, source: "migrated" });
      byId.set(id, th);
      wrote = true;
    }
    if (r.did !== undefined && !th.closed) {
      th.closed = r.did ? "done" : "not";
      appendJsonl(threadsFile(), { op: "close", id, repo, how: th.closed, ...(r.output ? { output: String(r.output) } : {}), at: r.closedAt || r.at || ts() });
      logEvent(s, { rule: "outcome", of: th.ev, fired: "thread-set", outcome: th.closed, thread: id });
      wrote = true;
    }
  }
  return wrote;
}
/** The threads of a repo, oldest first. */
export function threadsOf(target) {
  const s = asScope(target);
  const repo = repoOf(s);
  const list = fold(readJsonl(threadsFile()), repo);
  try {
    if (importOldNow(s, repo, list)) return fold(readJsonl(threadsFile()), repo);
  } catch {}
  return list;
}

/**
 * The current thread of a scope: the session's own undecided thread (also after its session ended and was resumed);
 * else (and with no session, any) undecided thread set today with no session, e.g. by the CLI in a terminal. A thread
 * from an earlier day is never current for another session: it is shown with its age at session start (lastThread).
 */
export function currentThread(target, list) {
  const s = asScope(target);
  const all = list || threadsOf(s);
  if (s.session) {
    const own = all.findLast((th) => undecided(th) && th.session === s.session);
    if (own) return own;
  }
  const today = localDay();
  return all.findLast((th) => undecided(th) && (!s.session || !th.session) && localDay(th.at) === today) || null;
}
// The sender's preamble survives truncation even if the quoted request does not.
/** Skip previously captured relays on re-entry without changing the stored threads. */
export function lastThread(target, list) {
  const s = asScope(target);
  const others = (list || threadsOf(s)).filter((th) =>
    undecided(th) && (!s.session || th.session !== s.session) && !(th.source === "auto" && isRelayPrompt(th.text)));
  return { last: others.at(-1) || null, open: others.length };
}
/**
 * True when another session may still be pushing this thread: it has a session that has not ended, and was set in the
 * last 24 hours (a session that runs past midnight stays protected; hosts with no session end stop being live a day on).
 */
const liveElsewhere = (th, session) => !!th.session && th.session !== session && !th.ended && Date.now() - (Date.parse(th.at) || 0) < 86400000;
/**
 * The thread a close or replace acts on: the given id; else the session's current thread (currentThread); with no
 * session, the newest undecided thread no live session is pushing. Another session's live thread is touched only by id.
 */
export function targetThread(target, id = "", list) {
  const s = asScope(target);
  const all = list || threadsOf(s);
  if (id) return all.find((th) => th.id === id && undecided(th)) || null;
  if (s.session) return currentThread(s, all);
  return all.findLast((th) => undecided(th) && !liveElsewhere(th, "")) || null;
}

/** Append a new thread; returns it, or null (switched off, or the home folder cannot be written). */
export function openThread(target, text, source, session) {
  const s = asScope(target);
  if (isOff(s.root)) return null;
  const th = { id: newId(), session: session ?? s.session, text, source, ev: newId(), at: ts(), ended: false, closed: "" };
  try {
    appendJsonl(threadsFile(), { op: "open", id: th.id, repo: repoOf(s), session: th.session, text, source, ev: th.ev, at: th.at });
  } catch {
    return null;
  }
  logEvent(s, { rule: "thread-set", id: th.ev, thread: th.id, source });
  return th;
}
export function closeThread(target, th, how, output = "") {
  const s = asScope(target);
  if (!th || isOff(s.root)) return null;
  appendJsonl(threadsFile(), { op: "close", id: th.id, repo: repoOf(s), how, ...(output ? { output: String(output) } : {}), at: ts() });
  logEvent(s, { rule: "outcome", of: th.ev, fired: "thread-set", outcome: how, thread: th.id });
  askAnswered(s, th, ASK_OUTCOME[how] || how);
  return { ...th, closed: how };
}
/** The one outcome row of a close-ask, when the thread was asked and not yet answered. */
function askAnswered(s, th, outcome) {
  if (th.ask && !th.answer) logEvent(s, { rule: "outcome", of: th.ask, fired: "close-ask", outcome, thread: th.id });
}
/** Keep the thread for next time (`open-adhd keep`): it stays undecided and is shown at the next session start. */
export function keepThread(target, th) {
  const s = asScope(target);
  if (!th || isOff(s.root)) return null;
  appendJsonl(threadsFile(), { op: "keep", id: th.id, repo: repoOf(s), at: ts() });
  askAnswered(s, th, "kept");
  return th;
}
/**
 * The close-ask (slice 6): when a turn of an attended session ends, its own undecided thread is offered for closing,
 * once per thread (an "ask" row in the store, so no later stop, resume or process asks again). Only after something
 * was done for it: a git commit that succeeded in this session after the thread was set (recordToolResult marks it).
 * Never for a session with no id or a sub-agent; a headless run (attended false) has no person to answer. The person
 * gets one line; the session's next prompt tells the model how to record the answer (closeAskNote). Returns the
 * person's line or "". Never throws.
 */
export function askClose(target, { attended = false } = {}) {
  try {
    const s = asScope(target);
    if (!attended || !s.session || isOff(s.root)) return "";
    const th = threadsOf(s).findLast((x) => undecided(x) && x.session === s.session && !x.ended);
    if (!th || th.ask) return "";
    const committed = Date.parse(readSession(s).committedAt) || 0;
    if (committed < (Date.parse(th.at) || 0)) return "";
    const ev = newId();
    appendJsonl(threadsFile(), { op: "ask", id: th.id, repo: repoOf(s), ev, at: ts() });
    logEvent(s, { rule: "close-ask", id: ev, thread: th.id });
    updateSession(s, (ses) => { ses.closeAsked = th.id; });
    return t("closeAskUser", { text: glanceLine(th.text) });
  } catch {
    return "";
  }
}
/** On the first prompt after a close-ask: the line telling the model how to record the person's answer, or "". */
export function closeAskNote(target) {
  try {
    const s = asScope(target);
    if (!s.session) return "";
    let id = "";
    updateSession(s, (ses) => { id = ses.closeAsked || ""; delete ses.closeAsked; });
    const th = id ? threadsOf(s).find((x) => x.id === id && undecided(x)) : null;
    return th ? t("closeAskModel", { text: oneLine(th.text), id: th.id }) : "";
  } catch {
    return "";
  }
}
export function threadShown(target, th, where) {
  if (th) logEvent(target, { rule: "thread-shown", thread: th.id, where });
}

/**
 * The first prompt of a session that is a request (threadFromPrompt) becomes its thread ("auto"), once per session:
 * a session that has any thread is not captured again. No capture for a sub-agent, an unattended run (pi -p, claude -p),
 * outside a project (isProject: the home folder, a plain folder), with no session id, or with OPENADHD_CAPTURE=0. Returns { thread: the current thread or null, captured }. Never throws.
 */
export function threadOnPrompt(target, prompt, { subagent = false, attended = true } = {}) {
  try {
    const s = asScope(target);
    const list = threadsOf(s);
    if (s.session && !subagent && attended && process.env.OPENADHD_CAPTURE !== "0" && isProject(s) && !list.some((th) => th.session === s.session)) {
      const text = threadFromPrompt(prompt);
      const th = text ? openThread(s, text, "auto") : null;
      if (th) return { thread: th, captured: true };
    }
    const thread = currentThread(s, list);
    // A prompt from a session whose thread was marked ended means the session came back: it is live again.
    if (thread && thread.ended && s.session && thread.session === s.session && !subagent) {
      appendJsonl(threadsFile(), { op: "resume", id: thread.id, repo: repoOf(s), at: ts() });
      thread.ended = false;
    }
    return { thread, captured: false };
  } catch {
    return { thread: null, captured: false };
  }
}
/** At session end, the session's undecided threads are marked ended (still listed, no longer current). Never throws. */
export function endSessionThreads(target) {
  try {
    const s = asScope(target);
    if (!s.session || isOff(s.root)) return 0;
    const mine = threadsOf(s).filter((th) => undecided(th) && !th.ended && th.session === s.session);
    for (const th of mine) {
      appendJsonl(threadsFile(), { op: "end", id: th.id, repo: repoOf(s), at: ts() });
      logEvent(s, { rule: "thread-ended", thread: th.id });
      askAnswered(s, th, "unanswered");
    }
    return mine.length;
  } catch {
    return 0;
  }
}
/**
 * Set the thread explicitly (`open-adhd now "<line>"`): the current thread (currentThread) is closed "replaced",
 * unless another live session is pushing it; an older undecided one is left for an explicit close. With no session (a terminal), the new thread has none either.
 * The same text again changes nothing.
 */
export function setThread(target, text, source = "explicit") {
  const s = asScope(target);
  const line = String(text ?? "").trim();
  const found = currentThread(s);
  const cur = found && !liveElsewhere(found, s.session) ? found : null;
  if (cur && cur.text === line) return cur;
  const th = openThread(s, line, source, s.session);
  if (th && cur) closeThread(s, cur, "replaced");
  return th;
}
