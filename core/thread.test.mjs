// Thread v1 (slice 4): driven only through the hook entry points and the CLI, so every test here also runs against
// the code before this slice. Store assertions read ~/.openadhd/threads.jsonl directly.
import "./fixture-env.test.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as k from "./openadhd.mjs";

process.env.OPENADHD_LANG = "en";
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(REPO_ROOT, "core", "openadhd.mjs");
const cases = JSON.parse(fs.readFileSync(new URL("./thread-cases.json", import.meta.url), "utf8"));

test("re-entry ignores automatic lead relays but preserves explicit tasks", () => {
  const text = "From Design, contacting the Calendar lead as requested. Owner verbatim 「Polish…";
  assert.equal(k.threadFromPrompt(text), "");
  const task = { session: "a", source: "explicit", text };
  const relay = { session: "b", source: "auto", text };
  assert.deepEqual(k.lastThread({ cwd: plainRepo(), session: "c" }, [task, relay]), { last: task, open: 1 });
  assert.equal(k.threadFromPrompt("From Design, update the calendar"), "From Design, update the calendar");
});

function plainRepo() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "open-adhd-thread-")));
  execFileSync("git", ["init", "-q", d]);
  return d;
}
function initRepo() {
  const d = plainRepo();
  k.init(d, { name: "demo" });
  return d;
}
const readRows = (file) => { try { return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const threadRows = (d) => readRows(path.join(os.homedir(), ".openadhd", "threads.jsonl")).filter((r) => r.repo === d);
const eventRows = (d) => readRows(path.join(os.homedir(), ".openadhd", "events.jsonl")).filter((r) => r.repo === d);
const opened = (d, session) => threadRows(d).filter((r) => r.op === "open" && (session === undefined || r.session === session));
const hook = (event, d, session, extra = {}) => k.hookResponse(event, { cwd: d, ...(session ? { session_id: session } : {}), ...extra });
const say = (d, session, prompt, extra = {}) => hook("UserPromptSubmit", d, session, { prompt, ...extra });
const ctx = (r) => r?.hookSpecificOutput?.additionalContext || "";
function cli(d, args, session = "") {
  const env = { ...process.env, OPENADHD_LANG: "en" };
  if (session) env.CLAUDE_CODE_SESSION_ID = session;
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: d, env, encoding: "utf8" });
  return { code: r.status, out: (r.stdout + r.stderr).trim() };
}

test("thread v1 end to end in a repo with no init: prompt → thread → next session start shows it → done closes it", () => {
  const d = plainRepo();
  assert.equal(hook("SessionStart", d, "s-1", { source: "startup" }), null, "nothing open, nothing said");
  const r = say(d, "s-1", "Fix the login redirect loop on Safari");
  assert.equal(ctx(r), 'open-adhd · thread for this session: Fix the login redirect loop on Safari · refine: open-adhd now "<line>" · close: open-adhd done|not|drop');
  assert.equal(r.systemMessage, undefined, "the capture is told to the model only");
  assert.equal(opened(d).length, 1);
  assert.deepEqual([opened(d)[0].session, opened(d)[0].source], ["s-1", "auto"]);
  assert.equal(say(d, "s-1", "그리고 테스트도 추가해"), null, "a later prompt does not replace it");
  assert.equal(opened(d).length, 1);
  assert.ok(!fs.existsSync(path.join(d, ".openadhd")), "nothing is written into the repo");

  hook("SessionEnd", d, "s-1", { reason: "prompt_input_exit" });
  assert.equal(threadRows(d).filter((x) => x.op === "end").length, 1);
  const id = opened(d)[0].id;
  const start = hook("SessionStart", d, "s-2", { source: "startup" });
  assert.equal(start.systemMessage, "open-adhd · last thread here (today): Fix the login redirect loop on Safari · continue, done, or drop?");
  assert.match(ctx(start), new RegExp(`open-adhd done\\|not\\|drop --thread ${id}`));
  assert.equal(hook("SessionStart", d, "s-2", { source: "compact" }), null, "not repeated on compaction");

  // Another session closes it only by id.
  assert.notEqual(cli(d, ["done"], "s-2").code, 0);
  const done = cli(d, ["done", "--thread", id, "shipped the redirect fix"], "s-2");
  assert.equal(done.code, 0, done.out);
  assert.deepEqual(threadRows(d).filter((x) => x.op === "close").map((x) => [x.id, x.how, x.output]), [[id, "done", "shipped the redirect fix"]]);
  assert.equal(hook("SessionStart", d, "s-3", { source: "startup" }), null, "a closed thread is not shown again");

  // Records: the fired row and its outcome, shown rows, the end; never the thread text.
  const ev = eventRows(d);
  const set = ev.find((e) => e.rule === "thread-set");
  assert.equal(set.thread, id);
  assert.deepEqual(ev.filter((e) => e.rule === "outcome" && e.of === set.id).map((e) => e.outcome), ["done"]);
  assert.deepEqual(ev.filter((e) => e.rule === "thread-shown").map((e) => e.where), ["capture", "session-start"]);
  assert.equal(ev.filter((e) => e.rule === "thread-ended").length, 1);
  assert.ok(!/Safari|redirect/.test(JSON.stringify(ev)), "no thread text in the records");
  const stats = JSON.parse(cli(d, ["stats", "--json"]).out);
  assert.equal(stats.outcomes["thread-set → done"], 1);
});

test("thread capture: real requests become the thread; briefs, agent prompts, harness text and acks do not", () => {
  const d = plainRepo();
  cases.threads.forEach(([prompt, want], i) => {
    say(d, `c-t${i}`, prompt);
    assert.deepEqual(opened(d, `c-t${i}`).map((r) => r.text), [want], JSON.stringify(prompt).slice(0, 80));
  });
  cases.noThread.forEach((prompt, i) => {
    say(d, `c-n${i}`, prompt);
    assert.deepEqual(opened(d, `c-n${i}`), [], JSON.stringify(prompt).slice(0, 80));
  });
});

test("thread capture: no thread for a sub-agent, without a session id, or with OPENADHD_CAPTURE=0; an ack waits for the request", (t) => {
  const d = plainRepo();
  say(d, "s-sub", "Find every caller of nowThing in core/ and report file:line.", { agent_id: "a-1" });
  assert.deepEqual(opened(d), [], "a sub-agent's prompt is not a thread");
  say(d, "", "Fix the parser");
  assert.deepEqual(opened(d), [], "no session, no thread");
  process.env.OPENADHD_CAPTURE = "0";
  t.after(() => { delete process.env.OPENADHD_CAPTURE; });
  say(d, "s-off", "Fix the parser");
  assert.deepEqual(opened(d), [], "capture switched off");
  delete process.env.OPENADHD_CAPTURE;
  say(d, "s-ack", "ok");
  say(d, "s-ack", "Fix the parser");
  assert.deepEqual(opened(d, "s-ack").map((r) => r.text), ["Fix the parser"]);
  // A worker: the brief gives no thread; a short request typed after it does.
  say(d, "s-w", cases.noThread[0]);
  assert.deepEqual(opened(d, "s-w"), []);
  say(d, "s-w", "also add a test for the empty case");
  assert.deepEqual(opened(d, "s-w").map((r) => r.text), ["also add a test for the empty case"]);
});

test("a thread from an earlier day is shown with its age, never as today's thread", () => {
  const d = initRepo();
  const at = new Date();
  at.setDate(at.getDate() - 3);
  at.setHours(12, 0, 0, 0);
  fs.mkdirSync(path.join(os.homedir(), ".openadhd"), { recursive: true });
  fs.appendFileSync(path.join(os.homedir(), ".openadhd", "threads.jsonl"), JSON.stringify({ op: "open", id: "old1", repo: d, session: "", text: "Inbox empty state", source: "explicit", ev: "e-old1", at: at.toISOString() }) + "\n");
  const start = hook("SessionStart", d, "s-new", { source: "startup" });
  assert.equal(start.systemMessage, "open-adhd · last thread here (3d ago): Inbox empty state · continue, done, or drop?");
  assert.doesNotMatch(ctx(start), /NOW: Inbox empty state/, "the compass does not call it today's NOW");
  assert.match(cli(d, ["now"]).out, /^open-adhd · last thread here \(3d ago\): Inbox empty state · /);
  // The new session's first request becomes its own thread.
  say(d, "s-new", "Fix the tax line");
  assert.deepEqual(opened(d, "s-new").map((r) => r.text), ["Fix the tax line"]);
});

test("one session never closes or replaces another session's live thread without --thread", () => {
  const d = plainRepo();
  say(d, "s-A", "Fix the tax line");
  const a = opened(d, "s-A")[0];
  assert.equal(cli(d, ["now", "Write the release notes"], "s-B").code, 0);
  assert.equal(cli(d, ["done"], "s-B").code, 0, "s-B closes its own thread");
  assert.notEqual(cli(d, ["done"], "s-B").code, 0, "and then has none");
  assert.notEqual(cli(d, ["not"]).code, 0, "a terminal does not close a thread another session is pushing today");
  assert.equal(cli(d, ["now", "Tidy the README"]).code, 0, "nor replace it");
  assert.deepEqual(threadRows(d).filter((x) => x.op === "close" && x.id === a.id), [], "s-A's thread is untouched");
  assert.equal(cli(d, ["drop", "--thread", a.id, "not needed"]).code, 0);
  assert.deepEqual(threadRows(d).filter((x) => x.op === "close" && x.id === a.id).map((x) => x.how), ["drop"]);
});

test("a resumed session keeps its thread and is not captured again", () => {
  const d = plainRepo();
  say(d, "s-R", "Fix the tax line");
  hook("SessionEnd", d, "s-R", { reason: "other" });
  assert.equal(hook("SessionStart", d, "s-R", { source: "resume" }), null, "no session-start line on resume");
  say(d, "s-R", "now the coupon field");
  assert.equal(opened(d).length, 1);
  assert.match(ctx(say(d, "s-R", "잠깐 이 새 툴 끌린다")), /Fix the tax line/, "the resumed thread is still current");
  assert.notEqual(cli(d, ["done"]).code, 0, "once resumed it is live again: a terminal cannot close it");
  hook("SessionEnd", d, "s-R", { reason: "other" });
  assert.equal(threadRows(d).filter((x) => x.op === "end").length, 2, "and the next end is recorded again");
});

test("a live thread set before midnight stays protected; an explicit now that cannot be saved fails", (t) => {
  const d = plainRepo();
  // Set at 23:59 yesterday (local) by a session that has not ended: an earlier day, but under 24 hours ago (the last
  // minute of a day is the one moment this cannot be set up).
  const at = new Date();
  at.setHours(0, 0, 0, 0);
  at.setTime(at.getTime() - 60000);
  if (Date.now() - at.getTime() >= 86400000) return t.skip("last minute of the day");
  fs.mkdirSync(path.join(os.homedir(), ".openadhd"), { recursive: true });
  fs.appendFileSync(path.join(os.homedir(), ".openadhd", "threads.jsonl"), JSON.stringify({ op: "open", id: "late1", repo: d, session: "s-late", text: "Night fix", source: "auto", ev: "e-late1", at: at.toISOString() }) + "\n");
  assert.notEqual(cli(d, ["done"]).code, 0);
  assert.deepEqual(threadRows(d).filter((x) => x.op === "close"), []);
  const file = path.join(os.tmpdir(), "open-adhd-thread-home-is-a-file");
  fs.writeFileSync(file, "");
  const r = spawnSync(process.execPath, [CLI, "now", "Fix the tax line"], { cwd: d, env: { ...process.env, HOME: file, OPENADHD_LANG: "en" }, encoding: "utf8" });
  assert.notEqual(r.status, 0, "not reported as saved");
});

test("the compass is re-sent per session, not every prompt, when two sessions in one repo have different threads", () => {
  const d = initRepo();
  hook("SessionStart", d, "s-1", { source: "startup" });
  hook("SessionStart", d, "s-2", { source: "startup" });
  assert.match(ctx(say(d, "s-1", "Fix A")), /NOW: Fix A/);
  assert.match(ctx(say(d, "s-2", "Fix B")), /NOW: Fix B/);
  assert.equal(say(d, "s-1", "more on A"), null);
  assert.equal(say(d, "s-2", "more on B"), null);
});

test("the pull note fires only when the session has a thread, and never on the prompt that set it", () => {
  const d = initRepo();
  const pull = "잠깐 이 새 툴 끌린다";
  say(d, "", pull);
  say(d, "s-p", pull);
  assert.deepEqual(eventRows(d).filter((e) => e.rule === "pull-prompt"), [], "no thread yet, no pull note");
  assert.deepEqual(opened(d, "s-p").map((r) => r.text), [pull], "the first request is the thread, even this one");
  say(d, "s-q", "Fix the tax line");
  const r = say(d, "s-q", "Let's try Bun for the build");
  assert.match(ctx(r), /NOW: Fix the tax line/);
  assert.equal(eventRows(d).filter((e) => e.rule === "pull-prompt").length, 1);
});

test("old .openadhd/now.jsonl rows are brought in once, without loss, and the old file is never changed", () => {
  const d = initRepo();
  const file = path.join(d, ".openadhd", "now.jsonl");
  const today = k.localDay ? k.localDay() : new Date().toISOString().slice(0, 10);
  fs.writeFileSync(file, [
    { date: "2026-12-01", thing: "ship the parser", at: "2026-12-01T01:00:00.000Z", did: true, output: "v0.4", closedAt: "2026-12-01T09:00:00.000Z" },
    { date: "2026-12-01", thing: "ship the parser", at: "2026-12-01T10:00:00.000Z" },
    { date: "2000-01-01", thing: "older", at: "2000-01-01T00:00:00.000Z" },
    { date: today, thing: "today's thing", at: new Date().toISOString() },
  ].map((x) => JSON.stringify(x)).join("\n") + "\n");
  const bytes = fs.readFileSync(file, "utf8");
  assert.equal(cli(d, ["now"]).out, "today's thing");
  assert.equal(cli(d, ["now"]).out, "today's thing");
  assert.deepEqual(opened(d).map((r) => [r.text, r.source]), [["ship the parser", "migrated"], ["ship the parser", "migrated"], ["older", "migrated"], ["today's thing", "migrated"]], "a same-day repeat stays its own thread");
  assert.deepEqual(threadRows(d).filter((r) => r.op === "close").map((r) => [r.how, r.output]), [["done", "v0.4"]]);
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
});

test("SessionEnd runs as hooks/hooks.json registers it and marks the session's thread ended", () => {
  const d = plainRepo();
  say(d, "s-e", "Fix the tax line");
  const entry = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "hooks", "hooks.json"), "utf8")).hooks.SessionEnd?.[0]?.hooks?.[0];
  assert.ok(entry, "SessionEnd is registered");
  const command = entry.command.replace("${CLAUDE_PLUGIN_ROOT}", REPO_ROOT);
  const r = spawnSync("/bin/sh", ["-c", command], { cwd: d, input: JSON.stringify({ session_id: "s-e", cwd: d, hook_event_name: "SessionEnd", reason: "prompt_input_exit" }), encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(threadRows(d).filter((x) => x.op === "end").map((x) => x.id), [opened(d)[0].id]);
});

test("pi: the compass is computed once per session and given unchanged on later runs", { skip: !process.features?.typescript && "needs Node type stripping" }, async (t) => {
  const d = initRepo();
  const prevCwd = process.cwd();
  t.after(() => process.chdir(prevCwd));
  const { default: openadhd } = await import(path.join(REPO_ROOT, "adapters", "pi", "openadhd.ts"));
  const handlers = {};
  openadhd({ on: (name, fn) => { handlers[name] = fn; } });
  process.chdir(d);
  const ctxPi = { sessionManager: { getSessionId: () => "pi-s" } };
  const run = () => { const sections = {}; handlers.before_agent_start({ systemPromptOptions: { sections } }, ctxPi); return sections["open-adhd"]; };
  const first = run();
  k.setNow({ root: d, cwd: d, session: "pi-s" }, "Fix the tax line");
  k.notNow(d, "a parked idea");
  assert.equal(run(), first, "the section text never changes within the session");
  const omp = handlers.before_agent_start({ systemPrompt: ["base"] }, ctxPi);
  assert.deepEqual(omp.systemPrompt, ["base", first], "the whole-prompt fallback gives the same text too");
});

// Owner 12-11 「너무 쌩뚱맞잖아」: a fresh pi in ~ showed "reply with just: ok" (a pi -p probe) as the last work there.
test("re-entry: no capture and no last-thread line in the home folder or a plain folder; probes and headless runs are not work", () => {
  const home = fs.realpathSync(os.homedir());
  const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "open-adhd-plain-")));
  for (const d of [home, plain]) {
    const r = k.threadMoment("prompt", { cwd: d, session: "re-a-" + path.basename(d), text: "Fix the billing page", attended: true });
    assert.equal(r.captured, false, `no capture in ${d}`);
    assert.equal(threadRows(d).length, 0);
    assert.equal(k.threadMoment("start", { cwd: d, session: "re-b", source: "startup" }).user, "", `no line in ${d}`);
  }
  const d = plainRepo();
  for (const probe of ["reply with just: ok", "Reply with only OK.", "say ok", "respond with: pong", "ping", "test"])
    assert.equal(k.threadFromPrompt(probe), "", probe);
  assert.equal(k.threadFromPrompt("Say what the billing page shows when the card fails"), "Say what the billing page shows when the card fails");
  // pi -p / claude -p: no person, no thread.
  assert.equal(k.threadMoment("prompt", { cwd: d, session: "re-p", text: "Fix the billing page", attended: false }).captured, false);
  say(d, "re-c", "Fix the billing page");
  assert.equal(opened(d, "re-c").length, 1, "an attended Claude Code session still captures");
  process.env.CLAUDE_CODE_SESSION_ATTENDED = "0";
  try { say(d, "re-q", "Fix the checkout page"); } finally { delete process.env.CLAUDE_CODE_SESSION_ATTENDED; }
  assert.equal(opened(d, "re-q").length, 0);
  // In a project the line names the task at a glance, never the raw prompt.
  const long = "Rebuild the onboarding flow so that new users see three steps — account, workspace and invite — with progress";
  assert.equal(k.threadMoment("prompt", { cwd: d, session: "re-l", text: long, attended: true }).captured, true);
  const line = k.threadMoment("start", { cwd: d, session: "re-n", source: "startup" }).user;
  assert.match(line, /Rebuild the onboarding flow so that new users…/);
  assert.ok(!line.includes("with progress"), line);
});

test("threads off (~/.openadhd/threads-off): no capture, no last-thread line, no close-ask; --help is never a thread", () => {
  const d = plainRepo();
  say(d, "off-a", "Fix the login redirect loop on Safari");
  hook("SessionEnd", d, "off-a", { reason: "prompt_input_exit" });
  assert.equal(opened(d).length, 1);
  const flagFile = path.join(os.homedir(), ".openadhd", "threads-off");
  fs.writeFileSync(flagFile, "");
  try {
    say(d, "off-b", "Split the billing module");
    assert.deepEqual(opened(d, "off-b"), [], "no capture");
    assert.equal(hook("SessionStart", d, "off-c", { source: "startup" }), null, "no last-thread line");
    assert.equal(hook("Stop", d, "off-b"), null, "no close-ask");
  } finally { fs.rmSync(flagFile); }
  const help = cli(d, ["now", "--help"], "off-h");
  assert.equal(help.code, 0);
  assert.match(help.out, /open-adhd now/);
  assert.equal(opened(d).filter((r) => r.text === "--help").length, 0, "--help is not a thread");
});
