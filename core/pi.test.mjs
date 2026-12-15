// pi parity (slice 5b): the real adapters/pi/openadhd.ts loaded into a fake pi host. Each test drives only the pi events
// (session_start, input, before_agent_start, tool_result, session_shutdown) and the CLI, and reads the home store, so
// every test here also runs against the adapter before this slice.
import "./fixture-env.test.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import childProcess, { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as k from "./openadhd.mjs";

process.env.OPENADHD_LANG = "en";
delete process.env.REX_BLOCK;
// These mark an unattended session (no resume picker); the suite may itself run in a worker tab that has them.
for (const name of ["OPENADHD_RESUME", "SS_DONE_ATTEMPT", "PI_INTERCOM_STABLE_ID", "PI_SUBAGENT_CHILD"]) delete process.env[name];
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(REPO_ROOT, "core", "openadhd.mjs");
const ADAPTER = path.join(REPO_ROOT, "adapters", "pi", "openadhd.ts");
const threadCases = JSON.parse(fs.readFileSync(new URL("./thread-cases.json", import.meta.url), "utf8"));
const parkedCases = JSON.parse(fs.readFileSync(new URL("./parked-cases.json", import.meta.url), "utf8"));
const TS = { skip: !process.features?.typescript && "needs Node type stripping" };

function plainRepo() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "open-adhd-pi-")));
  execFileSync("git", ["init", "-q", d]);
  return d;
}
const readRows = (file) => { try { return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const home = (f) => path.join(os.homedir(), ".openadhd", f);
const threadRows = (d) => readRows(home("threads.jsonl")).filter((r) => r.repo === d);
const storeCount = (d) => ["threads.jsonl", "parked.jsonl", "dropped.jsonl"].map((f) => readRows(home(f)).filter((r) => r.repo === d).length);
const eventRows = (d) => readRows(home("events.jsonl")).filter((r) => r.repo === d);
const outcomesOf = (d, ev) => eventRows(d).filter((e) => e.rule === "outcome" && e.of === ev).map((e) => e.outcome);
function cli(d, args, env = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: d, env: { ...process.env, OPENADHD_LANG: "en", ...env }, encoding: "utf8" });
  return { code: r.status, out: (r.stdout + r.stderr).trim() };
}

/** One pi process: a fresh adapter instance whose handlers this fake host keeps, run with the repo as cwd. */
async function piProcess(t, d, { widgets = false } = {}) {
  const prev = process.cwd();
  process.chdir(d);
  t.after(() => process.chdir(prev));
  const { default: openadhd } = await import(ADAPTER);
  const h = {};
  openadhd({ on: (name, fn) => { h[name] = fn; } });
  const shown = [];
  // With `widgets` the UI has setWidget (as pi has): a line is put there and stays until cleared; `widget` is what is on screen now.
  const screen = { widget: undefined, set: 0 };
  const ctxOf = (session, entries = [], hasUI = true) => ({
    sessionManager: { getSessionId: () => session, getEntries: () => entries },
    hasUI, ui: { notify: (text) => shown.push(text), ...(widgets ? { setWidget: (key, lines) => { screen.widget = lines ? lines.join(" ") : undefined; if (lines) screen.set++; } } : {}) },
  });
  /** A prompt as pi runs it: input, then before_agent_start. Returns { model: the appended message, user, result }. */
  const prompt = (session, text, { source = "interactive", expanded = text, sections = {}, entries } = {}) => {
    const ctx = ctxOf(session, entries);
    const n = shown.length;
    if (source !== null) h.input({ text, source }, ctx);
    const result = h.before_agent_start({ messageType: "user", prompt: expanded, systemPromptOptions: { sections } }, ctx);
    return { model: result?.message?.content || "", user: shown.slice(n).join("\n"), result, sections };
  };
  const start = (session, reason = "startup", entries = []) => {
    const n = shown.length;
    h.session_start({ reason }, ctxOf(session, entries));
    return shown.slice(n).join("\n");
  };
  const end = (session, reason = "quit") => h.session_shutdown({ reason }, ctxOf(session));
  const ran = (session, command, { isError = false, out = "ok" } = {}) =>
    h.tool_result({ toolName: "bash", input: { command }, content: [{ type: "text", text: out }], isError }, ctxOf(session));
  return { h, prompt, start, end, ran, ctxOf, screen, shown };
}

test("pi gives the same thread, pull, park and dropped-recall notes as the Claude Code hooks, with the same records", TS, async (t) => {
  // The same story in two repos: one through Claude Code's hook entry point, one through the pi adapter.
  const claudeRepo = plainRepo();
  const piRepo = plainRepo();
  const steps = [
    ["start"],
    ["prompt", "Fix the login redirect loop on Safari"],
    ["prompt", "should we try Storybook for the components?"],
    ["prompt", "Yes, park it"],
    ["cli", ["park", "Storybook for the components"]],
    ["cli", ["drop", "redis", "--why", "sqlite is enough for one user"]],
    ["prompt", "should we add redis for caching the settings?"],
    ["prompt", "ok"],
    ["prompt", "next"],
    ["end"],
    ["start", "s2"],
    ["prompt", "Add a dark mode toggle", "s2"],
  ];

  const claude = [];
  const hook = (event, session, extra) => k.hookResponse(event, { cwd: claudeRepo, session_id: session, ...extra });
  for (const [kind, arg, s = "s1"] of steps) {
    const session = `c-${kind === "start" ? arg || "s1" : s}`;
    let r = null;
    if (kind === "start") r = hook("SessionStart", session, { source: "startup" });
    if (kind === "prompt") r = hook("UserPromptSubmit", session, { prompt: arg });
    if (kind === "end") r = hook("SessionEnd", session, { reason: "prompt_input_exit" });
    if (kind === "cli") {
      const c = cli(claudeRepo, arg, { CLAUDE_CODE_SESSION_ID: session });
      hook("PostToolUse", session, { tool_name: "Bash", tool_input: { command: `open-adhd ${arg[0]} ${arg.slice(1).map((a) => JSON.stringify(a)).join(" ")}` }, tool_response: { stdout: c.out } });
      r = { cli: c.out };
    }
    claude.push({ model: r?.hookSpecificOutput?.additionalContext || "", user: r?.systemMessage || "", cli: r?.cli || "" });
  }

  const pi = await piProcess(t, piRepo);
  const out = [];
  let held = { model: "", user: "" };
  for (const [kind, arg, s = "s1"] of steps) {
    const session = `p-${kind === "start" ? arg || "s1" : s}`;
    if (kind === "start") { held = { user: pi.start(session) }; out.push({ model: "", user: held.user, cli: "" }); continue; }
    if (kind === "prompt") { const r = pi.prompt(session, arg); out.push({ model: r.model, user: r.user, cli: "" }); continue; }
    if (kind === "end") { pi.end(session); out.push({ model: "", user: "", cli: "" }); continue; }
    // The model runs the CLI through pi's bash tool, which sets PI_SESSION_ID; tool_result then counts the call.
    const c = cli(piRepo, arg, { PI_SESSION_ID: session });
    assert.equal(pi.ran(session, `open-adhd ${arg[0]} ${arg.slice(1).map((a) => JSON.stringify(a)).join(" ")}`, { out: c.out }), undefined);
    out.push({ model: "", user: "", cli: c.out });
  }

  // pi has no session-start context: the model line Claude Code gets at SessionStart comes with the first run's
  // message, before that prompt's own lines. Thread ids differ between the two repos.
  const ids = (s) => s.replace(/--thread [0-9a-f]+/g, "--thread <id>");
  const claudeView = claude.map((x, i) => ({ ...x, model: ids(steps[i][0] === "start" ? "" : [steps[i - 1]?.[0] === "start" ? claude[i - 1].model : "", x.model].filter(Boolean).join("\n")) }));
  assert.deepEqual(out.map((x) => ({ ...x, model: ids(x.model) })), claudeView);

  // Spot checks on what the story produced (so equal-but-empty cannot pass).
  assert.match(out[1].model, /^open-adhd · thread for this session: Fix the login redirect loop on Safari/);
  assert.equal(out[2].user, 'open-adhd · thread: Fix the login redirect loop on Safari · park this instead? open-adhd park "<idea>"');
  assert.match(out[2].model, /This prompt may be a new pull\. NOW: Fix the login redirect loop on Safari\./);
  assert.equal(out[4].cli, "Parked: Storybook for the components · back to: Fix the login redirect loop on Safari");
  assert.equal(out[6].user, "open-adhd · you dropped redis here today: sqlite is enough for one user");
  assert.equal(out[10].user, "open-adhd · last thread here (today): Fix the login redirect loop on Safari · continue, done, or drop?");
  assert.match(out[11].model, /^open-adhd · last thread here \(today, not closed\): Fix the login redirect loop on Safari · .*--thread [0-9a-f]+\nopen-adhd · thread for this session: Add a dark mode toggle/);

  // Same records, same names: fired rows, outcomes and the session they belong to.
  const shape = (d, prefix) => eventRows(d).map((e) => [e.rule, e.fired || e.where || e.source || "", e.outcome || "", (e.session || "").replace(prefix, "")]);
  assert.deepEqual(shape(piRepo, "p-"), shape(claudeRepo, "c-"));
  const pull = eventRows(piRepo).find((e) => e.rule === "pull-prompt");
  assert.deepEqual([pull.session, ...outcomesOf(piRepo, pull.id)], ["p-s1", "parked"]);
  const recall = eventRows(piRepo).find((e) => e.rule === "drop-recall");
  assert.deepEqual([recall.session, ...outcomesOf(piRepo, recall.id)], ["p-s1", "ignored"]);
  assert.deepEqual(threadRows(piRepo).filter((r) => r.op === "end").length, 1, "session_shutdown ended the first session's thread");
  assert.ok(!fs.existsSync(path.join(piRepo, ".openadhd")), "nothing is written into the repo");

  // A pi session closes its own thread from its bash without --thread (PI_SESSION_ID), as Claude Code does.
  const done = cli(piRepo, ["done", "toggle shipped"], { PI_SESSION_ID: "p-s2" });
  assert.equal(done.code, 0, done.out);
  assert.equal(threadRows(piRepo).filter((r) => r.op === "close").length, 1);
});

test("pi: briefs, sub-agent and extension prompts, notifications, custom-message runs and expanded skills create no Thread, Parked or Dropped row and give no note", TS, async (t) => {
  const d = plainRepo();
  for (const name of parkedCases.dropped) assert.equal(cli(d, ["drop", name, "--why", "decided against"]).code, 0);
  const pi = await piProcess(t, d);
  const before = storeCount(d);
  let n = 0;
  // As a session's first prompt: no thread.
  for (const prompt of threadCases.noThread) {
    const r = pi.prompt(`nt-${n++}`, prompt);
    assert.equal(r.result, undefined, `no note: ${prompt.slice(0, 60)}`);
  }
  assert.deepEqual(storeCount(d), before, "no thread from a non-request");
  // After a real first request: no recall, no pull note, nothing stored.
  for (const prompt of parkedCases.noRecall) {
    const s = `nr-${n++}`;
    assert.match(pi.prompt(s, "Fix the login redirect loop on Safari").model, /thread for this session/);
    const r = pi.prompt(s, prompt);
    assert.equal(r.result, undefined, `no recall or pull note: ${prompt.slice(0, 60)}`);
    assert.equal(r.user, "");
  }
  const withThreads = storeCount(d);
  assert.deepEqual([withThreads[1], withThreads[2]], [before[1], before[2]], "no Parked or Dropped row from any prompt");
  const threadsNow = withThreads[0];

  // A prompt an extension sent (pi.sendUserMessage → input source "extension"), however typed it looks.
  assert.equal(pi.prompt("ext-1", "should we try redis for the cache?", { source: "extension" }).result, undefined);
  // A run started by an extension's custom message (pi.sendMessage with triggerTurn).
  assert.equal(pi.h.before_agent_start({ messageType: "custom", message: { customType: "x", content: "should we try redis?" }, systemPromptOptions: { sections: {} } }, pi.ctxOf("cm-1")), undefined);
  // A skill command: input sees "/skill:…", before_agent_start the expanded skill body.
  const body = "# Review\n\nUse when reviewing a change. Should we try redis?\n\n## Steps\n1. Read the diff.\n2. Report file:line.";
  assert.equal(pi.prompt("sk-1", "/skill:review src/a.ts", { expanded: body }).result, undefined);
  // A host with no input event (only before_agent_start's expanded prompt) still reads the body as a document.
  assert.equal(pi.prompt("sk-2", "/skill:review", { source: null, expanded: body }).result, undefined);
  assert.deepEqual(storeCount(d), [threadsNow, before[1], before[2]], "none of these stored anything");
  assert.equal(threadRows(d).filter((r) => ["ext-1", "cm-1", "sk-1", "sk-2"].includes(r.session)).length, 0);
});

test("pi: the compass section is frozen per session across processes, and notes never touch the system prompt", TS, async (t) => {
  const d = plainRepo();
  k.init(d, { name: "demo" });
  const one = await piProcess(t, d);
  assert.equal(one.start("pi-c"), "");
  const first = one.prompt("pi-c", "Fix the tax line on the invoice");
  const c1 = first.sections["open-adhd"];
  assert.match(c1, /Fix the tax line on the invoice/, "the first value already names the thread captured by this prompt");
  assert.equal(first.result, undefined, "the capture line is not repeated next to a compass that names it; no systemPrompt");
  const pull = one.prompt("pi-c", "should we try Storybook for this?");
  assert.equal(pull.sections["open-adhd"], c1);
  assert.equal(pull.result.systemPrompt, undefined, "notes go in an appended message only");
  assert.deepEqual(Object.keys(pull.result), ["message"]);
  assert.equal(pull.result.message.customType, "open-adhd");
  assert.equal(pull.result.message.display, false);
  // The thread and Parked change, then a second pi process opens the same session (pi -c): same section text.
  k.setNow({ root: d, cwd: d, session: "pi-c" }, "Something else entirely");
  k.notNow(d, "a parked idea");
  one.end("pi-c");
  const two = await piProcess(t, d);
  assert.equal(two.start("pi-c", "startup", [{ type: "message" }]), "", "a process started on an existing session is a resume: no last-thread line");
  const again = two.prompt("pi-c", "continue", { entries: [{ type: "message" }] });
  assert.equal(again.sections["open-adhd"], c1, "byte-identical across processes of one session");
  // omp (no sections, no session id): the whole-prompt fallback, frozen per process.
  const omp = two.h.before_agent_start({ systemPrompt: ["base"] });
  const omp2 = two.h.before_agent_start({ systemPrompt: ["base"] });
  assert.deepEqual(omp2.systemPrompt, omp.systemPrompt);
  assert.equal(omp.systemPrompt[0], "base");
});

test("pi: a thread captured in a later process of the session is told to the model, though the kept compass predates it", TS, async (t) => {
  const d = plainRepo();
  k.init(d, { name: "demo" });
  const one = await piProcess(t, d);
  // The session's first prompt is a brief: no thread, and the compass is kept without one.
  const brief = one.prompt("pi-l", threadCases.noThread[0]);
  assert.equal(brief.result, undefined);
  const c1 = brief.sections["open-adhd"];
  one.end("pi-l");
  const two = await piProcess(t, d);
  two.start("pi-l", "startup", [{ type: "message" }]);
  const typed = two.prompt("pi-l", "Fix the tax line on the invoice", { entries: [{ type: "message" }] });
  assert.equal(typed.sections["open-adhd"], c1, "the section bytes are unchanged");
  assert.match(typed.model, /^open-adhd · thread for this session: Fix the tax line on the invoice/);
});

test("pi: session_start and session_shutdown follow Claude Code's SessionStart sources and SessionEnd", TS, async (t) => {
  const d = plainRepo();
  const pi = await piProcess(t, d);
  pi.start("e-1");
  pi.prompt("e-1", "Fix the login redirect loop on Safari");
  pi.end("e-1", "reload");
  assert.equal(threadRows(d).filter((r) => r.op === "end").length, 0, "a reload keeps the session running");
  pi.end("e-1", "quit");
  assert.equal(threadRows(d).filter((r) => r.op === "end").length, 1);
  assert.deepEqual(eventRows(d).filter((e) => e.rule === "thread-ended").map((e) => e.session), ["e-1"]);
  const line = "open-adhd · last thread here (today): Fix the login redirect loop on Safari · continue, done, or drop?";
  assert.equal(pi.start("e-2", "startup"), line);
  assert.equal(pi.start("e-3", "new"), line, "/new is Claude Code's clear");
  assert.equal(pi.start("e-4", "resume"), "");
  assert.equal(pi.start("e-5", "fork"), "");
  assert.equal(pi.start("e-6", "startup", [{ type: "message" }]), "");
  // A start line with no UI (pi -p) still reaches the model with the first run.
  const ctx = { sessionManager: { getSessionId: () => "e-7", getEntries: () => [] }, hasUI: false };
  pi.h.session_start({ reason: "startup" }, ctx);
  const r = pi.h.before_agent_start({ messageType: "user", prompt: "ok", systemPromptOptions: { sections: {} } }, ctx);
  assert.match(r.message.content, /^open-adhd · last thread here \(today, not closed\): Fix the login redirect loop on Safari/);
});

test("pi: failed calls are counted per session, and the failure loop reaches the model on the failed result", TS, async (t) => {
  const d = plainRepo();
  k.init(d, { name: "demo" });
  const pi = await piProcess(t, d);
  const fail = () => pi.ran("l-1", "npm test", { isError: true, out: "Exit code 1\nError: Cannot find module 'express'" });
  assert.equal(fail(), undefined);
  assert.equal(fail(), undefined);
  const third = fail();
  assert.equal(third.content.length, 2);
  assert.equal(third.content[0].text, "Exit code 1\nError: Cannot find module 'express'");
  assert.ok(third.content[1].text.length > 0);
  const loop = eventRows(d).find((e) => e.rule === "tool-failure" && e.id);
  assert.equal(loop.session, "l-1");
  assert.equal(pi.ran("l-2", "npm test", { isError: true }), undefined, "another session has its own streak");
  pi.ran("l-1", "npm test");
  assert.deepEqual(outcomesOf(d, loop.id), ["recovered"]);
});

test("pi: the failure loop reaches the model in a repo with no init", TS, async (t) => {
  const d = plainRepo();
  const pi = await piProcess(t, d);
  const fail = () => pi.ran("n-1", "cat missing-file.txt", { isError: true, out: "cat: missing-file.txt: No such file or directory" });
  assert.equal(fail(), undefined);
  assert.equal(fail(), undefined);
  const third = fail();
  assert.equal(third.content.length, 2);
  assert.match(third.content[1].text, /cat missing-file\.txt/);
  assert.equal(eventRows(d).find((e) => e.rule === "tool-failure" && e.id).count, 3);
});

test("pi: the last-thread line stays on screen, and is recorded as shown only when the person's UI got it", TS, async (t) => {
  const d = plainRepo();
  // An earlier session left a thread open.
  const first = await piProcess(t, d, { widgets: true });
  first.prompt("p-1", "Fix the login redirect loop on Safari");
  first.end("p-1");
  const shownRows = () => eventRows(d).filter((e) => e.rule === "thread-shown" && e.where === "session-start");
  // No UI (print or json mode): the model gets it, the person does not, and nothing is recorded as shown.
  const printMode = await piProcess(t, d, { widgets: true });
  printMode.h.session_start({ reason: "startup" }, printMode.ctxOf("p-print", [], false));
  assert.equal(printMode.screen.widget, undefined);
  assert.equal(shownRows().length, 0, "a line nobody saw is not counted");
  // With a UI: the line is in the widget (not a toast), and the row is written.
  const ui = await piProcess(t, d, { widgets: true });
  assert.deepEqual(ui.start("p-2"), "", "no notify toast");
  assert.match(ui.screen.widget, /^open-adhd · last thread here \(today\): Fix the login redirect loop on Safari · continue, done, or drop\?$/);
  assert.equal(shownRows().length, 1);
  // It stays until a turn starts, and then goes.
  assert.match(ui.screen.widget, /last thread here/);
  ui.prompt("p-2", "ok, continue with the login fix");
  assert.equal(ui.screen.widget, undefined, "the next turn clears it");
});

for (const folder of ["home", "plain"]) {
  test(`pi: no resume picker or card in a ${folder} folder, even with an older open thread`, TS, async (t) => {
    const d = fs.realpathSync(folder === "home" ? os.homedir() : fs.mkdtempSync(path.join(os.tmpdir(), "open-adhd-pi-plain-")));
    const previous = k.setNow({ cwd: d, session: "old" }, "Fix the billing page");
    assert.equal(k.lastThread({ cwd: d }).last.id, previous.id);
    const pi = await piProcess(t, d, { widgets: true });
    const ctx = pi.ctxOf("picker");
    ctx.ui.select = t.mock.fn(async () => undefined);
    pi.h.session_start({ reason: "startup" }, ctx);
    assert.equal(ctx.ui.select.mock.callCount(), 0);
    assert.equal(pi.screen.widget, undefined);
    assert.deepEqual(pi.shown, []);
    assert.ok(!eventRows(d).some((e) => e.rule === "thread-shown" && e.where === "session-start"));
  });
}

for (const [name, value] of [["OPENADHD_RESUME", "widget"], ["SS_DONE_ATTEMPT", "hn-1213-a"], ["PI_INTERCOM_STABLE_ID", "worker-hn-1213-a"], ["PI_SUBAGENT_CHILD", "1"]]) {
  test(`pi: an unattended session (${name}) shows the previous thread without a picker and leaves it open`, TS, async (t) => {
    const d = plainRepo();
    const pi = await piProcess(t, d, { widgets: true });
    const prior = k.setNow({ cwd: d, session: "old" }, "Keep the prior task open");
    const ctx = pi.ctxOf("worker");
    ctx.ui.select = t.mock.fn();
    process.env[name] = value;
    t.after(() => { delete process.env[name]; });
    pi.h.session_start({ reason: "startup" }, ctx);
    assert.match(pi.screen.widget, /Keep the prior task open/);
    assert.equal(ctx.ui.select.mock.callCount(), 0);
    assert.equal(k.lastThread({ cwd: d }).last.id, prior.id);
  });
}

test("pi: worker tabs and pi-subagents children start no thread; a lead with only the lead marker still does", TS, async (t) => {
  for (const [name, value] of [["SS_DONE_ATTEMPT", "hn-1213-a"], ["PI_INTERCOM_STABLE_ID", "worker-hn"], ["PI_SUBAGENT_CHILD", "1"]]) {
    const d = plainRepo();
    process.env[name] = value;
    try {
      const pi = await piProcess(t, d);
      pi.prompt(`w-${name}`, "Fix the tax line on the invoice");
      assert.deepEqual(threadRows(d).filter((row) => row.op === "open"), [], `${name}: no thread row`);
      assert.deepEqual(eventRows(d).filter((e) => e.rule === "thread-set"), [], `${name}: no thread-set`);
    } finally { delete process.env[name]; }
  }
  const d = plainRepo();
  process.env.OPENADHD_RESUME = "widget";
  try {
    const pi = await piProcess(t, d);
    pi.prompt("lead-1", "Fix the tax line on the invoice");
    assert.deepEqual(threadRows(d).filter((row) => row.op === "open").map((row) => row.text), ["Fix the tax line on the invoice"]);
  } finally { delete process.env.OPENADHD_RESUME; }
});

test("pi: a session with no unattended marker still gets the resume picker", TS, async (t) => {
  const d = plainRepo();
  const pi = await piProcess(t, d, { widgets: true });
  k.setNow({ cwd: d, session: "old" }, "Keep the prior task open");
  const ctx = pi.ctxOf("person");
  let asked = 0;
  ctx.ui.select = async () => { asked++; return undefined; };
  process.env.SS_DONE_ATTEMPT = "  ";
  t.after(() => { delete process.env.SS_DONE_ATTEMPT; });
  pi.h.session_start({ reason: "startup" }, ctx);
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(asked, 1, "a blank value is not a marker");
});

test("pi: the Korean resume picker fits a 200-character title on one terminal row", TS, async (t) => {
  const d = plainRepo();
  const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  Object.defineProperty(process.stdout, "columns", { value: 72, configurable: true });
  t.after(() => {
    if (columns) Object.defineProperty(process.stdout, "columns", columns);
    else delete process.stdout.columns;
  });
  const lang = process.env.OPENADHD_LANG;
  process.env.OPENADHD_LANG = "ko";
  t.after(() => { process.env.OPENADHD_LANG = lang; });
  const pi = await piProcess(t, d, { widgets: true });
  k.setNow({ cwd: d, session: "older" }, "Another thread");
  k.setNow({ cwd: d, session: "old" }, "한".repeat(10) + "\n" + "글".repeat(190));
  const ctx = pi.ctxOf("picker");
  const calls = [];
  ctx.ui.select = async (...args) => { calls.push(args); };
  assert.equal(pi.h.session_start({ reason: "startup" }, ctx), undefined, "startup does not wait on the picker");
  const [[header, options, opts]] = calls;
  assert.equal(opts.timeout, 120_000);
  const [question, gap, title, detail, , esc] = header.split("\n");
  assert.match(question, /^이어서 할까요\? +2개 열림$/);
  const cells = (line) => [...line].reduce((n, char) => n + (/\p{Script=Hangul}/u.test(char) ? 2 : 1), 0);
  assert.equal(cells(question), 70, "the count is right-aligned inside Pi's padding");
  assert.equal(gap, "");
  assert.match(title, /^한{10} 글+…$/);
  assert.ok(cells(title) <= 70, `title occupies ${cells(title)} cells plus padding`);
  assert.equal(detail, `오늘 · ${path.basename(d)}`);
  assert.equal(esc, "Esc  나중에");
  assert.deepEqual(options.map((option) => option.split("  ·  ")[0]), ["이어서", "끝났어요", "버리기"]);
  assert.equal(pi.screen.widget, undefined);
});

for (const [label, action] of [["Continue", null], ["Done", "done"], ["Drop", "drop"], [null, null]]) {
  test(`pi: resume ${label ?? "Escape"} ${action ? `records ${action} for the displayed thread` : "leaves the thread open"}`, TS, async (t) => {
    const d = plainRepo();
    const pi = await piProcess(t, d, { widgets: true });
    const other = k.setNow({ cwd: d, session: "other" }, "Older thread");
    const target = k.setNow({ cwd: d, session: "old" }, "Previous thread — detailed background");
    const ctx = pi.ctxOf("picker");
    let choose, calls = 0;
    ctx.ui.select = (header, options) => new Promise((resolve) => {
      calls++;
      assert.equal(header.split("\n")[2], "Previous thread…");
      choose = () => resolve(options.find((option) => option.startsWith(`${label}  ·  `)));
    });
    const before = eventRows(d).length;
    assert.equal(pi.h.session_start({ reason: "startup" }, ctx), undefined);
    assert.equal(calls, 1);
    assert.deepEqual(eventRows(d).slice(before).map((e) => e.rule), ["thread-shown"], "shown is recorded at opening");
    choose();
    await new Promise(setImmediate);
    pi.h.session_start({ reason: "startup" }, ctx);
    assert.equal(calls, 1, "not asked again in this session");
    assert.deepEqual(threadRows(d).filter((r) => r.op === "close").map((r) => [r.id, r.how]), action ? [[target.id, action]] : []);
    assert.ok(k.targetThread({ cwd: d }, other.id), "the other open thread is untouched");
    assert.deepEqual(eventRows(d).slice(before).map((e) => e.rule), action ? ["thread-shown", "outcome"] : ["thread-shown"], "dismissal records only that the picker was shown");
    assert.equal(pi.screen.widget, undefined);
    assert.deepEqual(pi.shown, action ? ["✓ closed · Previous thread…"] : []);
  });
}

test("pi: headless, RPC and unavailable selectors keep the original startup path", TS, async (t) => {
  const d = plainRepo();
  const pi = await piProcess(t, d, { widgets: true });
  k.setNow({ cwd: d, session: "old" }, "Previous thread");
  let calls = 0;
  const select = async () => { calls++; throw new Error("unavailable"); };
  for (const [mode, hasUI] of [["print", false], ["json", false], ["rpc", true], ["tui", true]]) {
    const ctx = pi.ctxOf(mode, [], hasUI);
    ctx.mode = mode;
    ctx.ui.select = select;
    const before = pi.screen.set;
    pi.h.session_start({ reason: "startup" }, ctx);
    await new Promise(setImmediate);
    assert.equal(pi.screen.set, before + Number(hasUI));
    if (hasUI) assert.equal(pi.screen.widget, "open-adhd · last thread here (today): Previous thread · continue, done, or drop?");
  }
  assert.equal(calls, 1, "only the terminal attempted a picker");
});

test("pi: Rex v2 answers use Pi's close path; failures fall back only before a prompt", TS, async (t) => {
  const d = plainRepo();
  const oldLang = process.env.OPENADHD_LANG;
  Object.assign(process.env, { REX_BLOCK: "pane-test", OPENADHD_LANG: "ko" });
  t.after(() => { delete process.env.REX_BLOCK; process.env.OPENADHD_LANG = oldLang; });
  const pi = await piProcess(t, d, { widgets: true });
  const task = 'Previous "thread" with $ punctuation';
  const title = task + "…";
  const cases = [
    { reply: { choice: "done" }, close: "done" },
    { reply: { choice: "drop" }, close: "drop" },
    { reply: { choice: "later" } },
    { reply: { choice: "continue" } },
    { reply: { choice: "error", reason: "no_client" }, fallback: true },
    { reply: { choice: "continue", thread: "wrong-id" }, fallback: true },
    { reply: "not JSON", fallback: true },
    { error: Object.assign(new Error("spawn rex ENOENT"), { code: "ENOENT" }), fallback: true },
    { error: Object.assign(new Error("Rex timed out"), { killed: true }), fallback: true },
    { reply: { choice: "error", reason: "busy" }, prompted: true },
    { shutdown: true },
  ];
  let invocation;
  t.mock.method(childProcess, "execFile", (file, argv, options, callback) => {
    invocation = { file, argv, options, callback };
    options.signal.addEventListener("abort", () => callback(new Error("Rex aborted")), { once: true });
  });
  for (const [i, { reply, close, fallback = false, error, prompted, shutdown }] of cases.entries()) {
    const th = k.setNow({ cwd: d, session: `old-${i}` }, task + " — detailed background");
    const session = `rex-${i}`;
    const ctx = pi.ctxOf(session);
    const select = t.mock.fn(async () => undefined);
    ctx.ui.select = select;
    const toastCount = pi.shown.length;
    const before = eventRows(d).length;
    invocation = undefined;
    assert.equal(pi.h.session_start({ reason: "startup" }, ctx), undefined);
    assert.equal(invocation.file, "rex");
    const { argv, options, callback } = invocation;
    assert.deepEqual(argv.slice(0, -1), ["do", "openadhd_resume", "-b", "pane-test", "--autostart=false", "--timeout", "60s", "--json", "--args"]);
    assert.equal(options.timeout, 60_000);
    assert.deepEqual(JSON.parse(argv[argv.indexOf("--args") + 1]), {
      thread: th.id, title, age: "오늘", project: path.basename(d), open: 1 + Math.max(0, i - 2),
      labels: { question: "이어서 할까요?", continue: "이어서", done: "끝났어요", drop: "버리기", later: "나중에" },
    });
    if (prompted) pi.prompt(session, "ok");
    if (shutdown) {
      pi.end(session);
      assert.equal(options.signal.aborted, true, "ending the session aborts the waiting child");
    } else {
      callback(error ?? null, typeof reply === "string" ? reply : JSON.stringify({ thread: th.id, ...reply }));
    }
    await new Promise(setImmediate);
    assert.equal(select.mock.callCount(), Number(fallback), `Rex case ${i}: Pi fallback`);
    assert.deepEqual(threadRows(d).filter((r) => r.id === th.id && r.op === "close").map((r) => r.how), close ? [close] : []);
    assert.equal(eventRows(d).slice(before).filter((e) => e.rule === "thread-shown").length, prompted || shutdown ? 0 : 1);
    if (!prompted) assert.deepEqual(pi.shown.slice(toastCount), close ? [`✓ 닫았어요 · ${title}`] : []);
  }
});

for (const [host, action] of [["Rex", "done"], ["Pi", "drop"]]) {
  test(`pi: a late ${host} ${action} answer closes the old thread without clearing the new prompt's widget`, TS, async (t) => {
    const d = plainRepo();
    const pi = await piProcess(t, d, { widgets: true });
    const old = k.setNow({ cwd: d, session: "old" }, "Previous thread");
    const session = "picker";
    const ctx = pi.ctxOf(session);
    let answer;
    if (host === "Rex") {
      process.env.REX_BLOCK = "pane-test";
      t.after(() => { delete process.env.REX_BLOCK; });
      t.mock.method(childProcess, "execFile", (_file, _argv, _options, callback) => {
        answer = () => callback(null, JSON.stringify({ choice: action, thread: old.id }));
      });
    }
    ctx.ui.select = (_header, options) => new Promise((resolve) => {
      answer = () => resolve(options.find((option) => option.startsWith("Drop  ·  ")));
    });
    pi.h.session_start({ reason: "startup" }, ctx);
    pi.prompt(session, "Fix the login redirect loop on Safari");
    pi.prompt(session, "should we try Storybook for the components?");
    const widget = pi.screen.widget;
    assert.match(widget, /park this instead/);

    answer();
    await new Promise(setImmediate);
    assert.deepEqual(threadRows(d).filter((row) => row.op === "close").map((row) => [row.id, row.how]), [[old.id, action]]);
    assert.deepEqual(pi.shown, ["✓ closed · Previous thread"]);
    assert.equal(pi.screen.widget, widget);
  });
}

test("pi: the park offer stays readable until the next turn starts", TS, async (t) => {
  const d = plainRepo();
  const pi = await piProcess(t, d, { widgets: true });
  pi.prompt("q-1", "Fix the login redirect loop on Safari");
  const pull = pi.prompt("q-1", "should we try Storybook for the components?");
  assert.equal(pull.user, "", "not a toast");
  assert.match(pi.screen.widget, /^open-adhd · thread: Fix the login redirect loop on Safari · park this instead\? open-adhd park "<idea>"$/);
  // Nothing else on pi clears it by itself: only the person's next prompt does.
  pi.ran("q-1", "ls");
  pi.h.agent_settled({ aborted: false }, pi.ctxOf("q-1"));
  assert.match(pi.screen.widget, /park this instead/);
  pi.prompt("q-1", "yes, park it");
  assert.equal(pi.screen.widget, undefined);
});
