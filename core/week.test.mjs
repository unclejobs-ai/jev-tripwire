// `open-adhd week` and the Monday line (slice 8): a fixture of home records gives the expected lines, and the Monday
// line reaches only the person, once a week per repo, never in a headless run, a sub-agent or a briefed session.
// Driven through the CLI and the hook entry points; the store is the throwaway HOME of fixture-env.test.mjs.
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
const CLI = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "core", "openadhd.mjs");
const DAY = 86400000;
const NOW = Date.now();
const ago = (days) => new Date(NOW - days * DAY).toISOString();
// The Monday line covers the previous complete week (Monday 00:00 to Sunday 23:59 local time): the fixture for it ends there.
const LAST = k.weekStartAt(NOW) - 1;

function plainRepo() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "open-adhd-week-")));
  execFileSync("git", ["init", "-q", d]);
  return d;
}
const home = (f) => path.join(os.homedir(), ".openadhd", f);
const writeRows = (f, rows) => { fs.mkdirSync(path.dirname(home(f)), { recursive: true }); fs.appendFileSync(home(f), rows.map((r) => JSON.stringify(r)).join("\n") + "\n"); };
const readRows = (f) => { try { return fs.readFileSync(home(f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const cli = (d, args, env = {}) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: d, env: { ...process.env, OPENADHD_LANG: "en", ...env }, encoding: "utf8" });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const say = (d, session, prompt, extra = {}) => k.hookResponse("UserPromptSubmit", { cwd: d, session_id: session, prompt, ...extra });
const user = (r) => r?.systemMessage || "";
const modelText = (r) => r?.hookSpecificOutput?.additionalContext || "";
const MONDAY = /^open-adhd · last week here: /;

/** One repo's last days: 3 closed threads (+1 too old), 1 open; 3 parked added (1 resumed, 1 dropped), 2 open (1 old); 1 drop (+1 too old); notes with outcomes. */
function fixture(repo, t0 = NOW) {
  const ago = (days) => new Date(t0 - days * DAY).toISOString();
  const th = (id, text, openedAt, close) => [
    { op: "open", id, repo, session: "s-" + id, text, source: "auto", ev: "ev-" + id, at: openedAt },
    ...(close ? [{ op: "close", id, repo, how: close[0], at: close[1] }] : []),
  ];
  writeRows("threads.jsonl", [
    ...th("t1", "Fix login loop", ago(4), ["done", ago(2)]),
    ...th("t2", "Try the new bundler", ago(5), ["not", ago(3)]),
    ...th("t3", "Settings page", ago(3), ["drop", ago(1)]),
    ...th("t4", "Dark mode", ago(0.1)),
    ...th("t5", "Old closed thread", ago(30), ["done", ago(20)]),
  ]);
  const park = (id, text, at, close) => [
    { op: "park", id, repo, session: "", text, source: "cli", ev: "pev-" + id, at },
    ...(close ? [{ op: "close", id, repo, how: close[0], at: close[1] }] : []),
  ];
  writeRows("parked.jsonl", [
    ...park("p1", "Storybook", ago(3), ["resumed", ago(1)]),
    ...park("p2", "Redis cache", ago(5), ["dropped", ago(4)]),
    ...park("p3", "Rewrite in Rust", ago(20)),
    ...park("p4", "Add i18n", ago(2)),
  ]);
  writeRows("dropped.jsonl", [
    { op: "drop", id: "d1", repo, session: "", text: "Redis cache", why: "sqlite is enough", source: "cli", at: ago(4) },
    { op: "drop", id: "d2", repo, session: "", text: "Old idea", why: "no", source: "cli", at: ago(30) },
  ]);
  const ev = (rule, id, at, more = {}) => ({ at, repo, rule, ...(id ? { id } : {}), ...more });
  writeRows("events.jsonl", [
    ev("pull-prompt", "e1", ago(3)), ev("outcome", "", ago(3), { of: "e1", fired: "pull-prompt", outcome: "parked" }),
    ev("pull-prompt", "e2", ago(2)), ev("outcome", "", ago(2), { of: "e2", fired: "pull-prompt", outcome: "ignored" }),
    ev("pull-prompt", "e3", ago(1)),
    ev("drop-recall", "e4", ago(1)), ev("outcome", "", ago(1), { of: "e4", fired: "drop-recall", outcome: "dropped" }),
    ev("close-ask", "e5", ago(2)), ev("outcome", "", ago(2), { of: "e5", fired: "close-ask", outcome: "done" }),
    ev("tool-failure", "e6", ago(2), { sig: "npm test", count: 3 }), ev("outcome", "", ago(2), { of: "e6", fired: "tool-failure", outcome: "recovered" }),
    ev("tool-failure", "", ago(2), { sig: "npm test", count: 1 }),
    ev("irreversible", "e7", ago(1), { what: "rm -rf" }), ev("outcome", "", ago(1), { of: "e7", fired: "irreversible", outcome: "abandoned" }),
    ev("pull-prompt", "e8", ago(40)),
    ev("thread-set", "ev-t1", ago(4), { thread: "t1" }),
  ]);
}

test("week prints one line per fact from the home records, in any repo with no init", () => {
  const d = plainRepo();
  fixture(d);
  const r = cli(d, ["week"]);
  assert.equal(r.code, 0, r.err);
  const day = (x) => k.localDay(Date.parse(x));
  assert.deepEqual(r.out.split("\n"), [
    `open-adhd week · ${path.basename(d)} · ${day(ago(7))} to ${day(new Date(NOW).toISOString())}`,
    "threads: 3 closed (1 done · 1 not · 1 drop) · 1 still open",
    "parked: 3 added · 1 resumed · 1 dropped · 2 still open (1 older than 14d)",
    "dropped ideas: 1",
    "close-ask: fired 1 → 1 done",
    "drop-recall: fired 1 → 1 dropped",
    "irreversible: fired 1 → 1 abandoned",
    "pull-prompt: fired 3 → 1 parked · 1 ignored · 1 open",
    "tool-failure: fired 1 → 1 recovered",
  ]);
  // Another repo's rows are not mixed in, and the JSON has the same counts.
  const other = plainRepo();
  assert.match(cli(other, ["week"]).out, /threads: 0 closed \(-\) · 0 still open\nparked: 0 added · none closed · 0 still open \(0 older than 14d\)\ndropped ideas: 0\nnotes: none fired/);
  const j = JSON.parse(cli(d, ["week", "--json"]).out);
  assert.equal(j.threads.closedTotal, 3);
  assert.equal(j.notes["pull-prompt"].fired, 3);
  assert.equal(cli(d, ["week", "--days", "45"]).out.split("\n")[1], "threads: 4 closed (2 done · 1 not · 1 drop) · 1 still open");
});

test("the Monday line: to the person only, once a week per repo, with the first typed prompt of an attended session", () => {
  const d = plainRepo();
  fixture(d, LAST);
  const first = say(d, "s-a", "Fix the settings page layout");
  assert.match(user(first), MONDAY);
  assert.equal(user(first), "open-adhd · last week here: 3 threads closed · 3 parked · 1 dropped · 1 still open · 1 parked over 14d (review: open-adhd parked) · details: open-adhd week");
  assert.doesNotMatch(modelText(first), /last week here/, "the model is not told");
  assert.match(modelText(first), /thread for this session/, "the thread note still reaches the model");
  assert.equal(user(say(d, "s-a", "now the footer")), "", "not repeated in the session");
  assert.equal(user(say(d, "s-b", "Fix the header")), "", "nor in another session of the same repo this week");
  assert.equal(readRows("events.jsonl").filter((e) => e.repo === d && e.rule === "week-shown").length, 1);
  // The next week it is due again, and the report counts the showing and what followed it.
  // Work done this week is what the next week's line is about; it is due once more then, and only once.
  writeRows("threads.jsonl", [{ op: "open", id: "t9", repo: d, session: "s-t9", text: "This week", source: "auto", ev: "ev-t9", at: ago(0) }, { op: "close", id: "t9", repo: d, how: "done", at: ago(0) }]);
  // Next week's Monday and Tuesday by local calendar day (not NOW + n days, which on a Sunday reaches the week after).
  const mon = new Date(k.weekStartAt(NOW));
  const nextWeek = (day) => new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 7 + day, 12).getTime();
  const scope = { root: null, cwd: d, session: "s-c" };
  assert.match(k.mondayLine(scope, "Fix the footer", { attended: true, now: nextWeek(0) }), /1 threads closed/);
  assert.equal(k.mondayLine({ ...scope, session: "s-d" }, "Fix the footer", { attended: true, now: nextWeek(1) }), "");
});

test("the Monday line is not given to a headless run, a sub-agent, a briefed session, or a repo with nothing to say", () => {
  const d = plainRepo();
  fixture(d, LAST);
  const prev = process.env.CLAUDE_CODE_SESSION_ATTENDED;
  process.env.CLAUDE_CODE_SESSION_ATTENDED = "0";
  try { assert.equal(user(say(d, "s-h", "Fix the settings page layout")), "", "headless (claude -p)"); } finally { if (prev === undefined) delete process.env.CLAUDE_CODE_SESSION_ATTENDED; else process.env.CLAUDE_CODE_SESSION_ATTENDED = prev; }
  assert.equal(user(say(d, "s-x", "Fix the settings page layout", { agent_id: "agent-1" })), "", "a sub-agent");
  const brief = "Follow the brief below exactly.\n\n# Brief: fix the login\n\n## Scope\n- one\n- two\n- three\n";
  assert.equal(user(say(d, "s-brief", brief)), "", "a brief");
  assert.equal(user(say(d, "s-brief", "also fix the footer")), "", "a typed follow-up in a session that began with a brief");
  assert.equal(user(say(d, "s-note", "<task-notification>done</task-notification>")), "", "a hand-back");
  assert.equal(readRows("events.jsonl").filter((e) => e.repo === d && e.rule === "week-shown").length, 0, "none of these used up the week");
  assert.match(user(say(d, "s-ok", "Fix the settings page layout")), MONDAY, "the first attended session after them still gets it");
  const empty = plainRepo();
  assert.equal(user(say(empty, "s-e", "Fix the settings page layout")), "", "no records, no line");
  assert.equal(readRows("events.jsonl").filter((e) => e.repo === empty && e.rule === "week-shown").length, 0);
});

test("the Monday line is shown after the week's own activity is recorded, and the report counts what followed it", () => {
  const d = plainRepo();
  fixture(d, LAST);
  say(d, "s-four", "Fix the settings page layout");
  // The person reviews a parked idea after the line: the report ties the close to the showing.
  const f = cli(d, ["drop", "Rewrite in Rust", "--why", "not now, not ever"]);
  assert.equal(f.code, 0, f.err);
  const j = JSON.parse(cli(d, ["week", "--json"]).out);
  assert.equal(j.mondayLine.shown, 1);
  assert.equal(j.mondayLine.parkedClosedAfter, 1);
  assert.match(cli(d, ["week"]).out, /Monday line: shown 1× · 1 parked ideas closed within 7 days after it/);
});

test("pi: the Monday line is a notify to the person with a UI, and nothing in print or json mode", { skip: !process.features?.typescript && "needs Node type stripping" }, async (t) => {
  const d = plainRepo();
  fixture(d, LAST);
  const prev = process.cwd();
  process.chdir(d);
  t.after(() => process.chdir(prev));
  const { default: openadhd } = await import(path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), "adapters", "pi", "openadhd.ts"));
  const h = {};
  openadhd({ on: (name, fn) => { h[name] = fn; } });
  const shown = [];
  const run = (session, hasUI, text) => {
    const ctx = { sessionManager: { getSessionId: () => session, getEntries: () => [] }, hasUI, ui: { notify: (x) => shown.push(x) } };
    h.input({ text, source: "interactive" }, ctx);
    h.before_agent_start({ messageType: "user", prompt: text, systemPromptOptions: { sections: {} } }, ctx);
  };
  run("s-print", false, "Fix the settings page layout");
  assert.deepEqual(shown, [], "no UI, no person");
  run("s-ui", true, "Fix the settings page layout");
  assert.equal(shown.length, 1);
  assert.match(shown[0], MONDAY);
});

test("the Monday line gives way to another line for the person, and that session does not get it later", () => {
  const d = plainRepo();
  fixture(d, LAST);
  const first = say(d, "s-busy", "add a Redis cache for the settings");
  assert.match(user(first), /you dropped Redis cache here/);
  assert.doesNotMatch(user(first), MONDAY);
  assert.doesNotMatch(user(say(d, "s-busy", "Fix the footer")), MONDAY, "no later prompt of that session");
  assert.equal(readRows("events.jsonl").filter((e) => e.repo === d && e.rule === "week-shown").length, 0);
  assert.match(user(say(d, "s-next", "Fix the footer")), MONDAY, "the next session gets it");
});

test("the Monday line covers the previous complete week (Monday 00:00 to Sunday 23:59, local time), never this week's work", () => {
  // Fixed local dates, no clock change: Thursday 2026-12-10 is in the week of Monday 12-07; the week before is Monday 11-30 to Sunday 12-06.
  const at = (m, day, h = 12, min = 0) => new Date(2026, m - 1, day, h, min).getTime();
  const iso = (ms) => new Date(ms).toISOString();
  assert.equal(k.localDay(k.weekStartAt(at(12, 10))), "2026-12-07");
  assert.equal(k.localDay(k.weekStartAt(at(12, 10), 1)), "2026-11-30");
  assert.equal(k.localDay(k.weekStartAt(at(12, 13, 23, 59))), "2026-12-07", "Sunday night is still the same week");
  assert.equal(k.localDay(k.weekStartAt(at(12, 14, 0, 0))), "2026-12-14", "Monday 00:00 starts the next");
  const d = plainRepo();
  const th = (id, openedAt, closedAt) => [
    { op: "open", id, repo: d, session: "s-" + id, text: id, source: "auto", ev: "ev-" + id, at: iso(openedAt) },
    { op: "close", id, repo: d, how: "done", at: iso(closedAt) },
  ];
  writeRows("threads.jsonl", [
    ...th("last-tue", at(12, 1, 0, 0), at(12, 1, 0, 0)),     // Tuesday 12-01 00:00, in the previous week
    ...th("last-sun", at(12, 6, 23, 59), at(12, 6, 23, 59)), // Sunday 23:59, the last minute of the previous week
    ...th("this-mon", at(12, 7, 0, 0), at(12, 7, 0, 0)),     // Monday 00:00, this week
    ...th("today", at(12, 10, 9), at(12, 10, 10)),             // today
  ]);
  const line = (session, now) => k.mondayLine({ root: null, cwd: d, session }, "Fix the footer", { attended: true, now });
  // On the Thursday the line is about 11-30..12-06: two threads, not today's work, and it says "last week".
  assert.equal(line("s-thu", at(12, 10, 12)), "open-adhd · last week here: 2 threads closed · 0 parked · 0 dropped · 0 still open · details: open-adhd week");
  assert.equal(line("s-thu2", at(12, 10, 13)), "", "once per week");
  // The Monday after: the week of 12-07..12-13 is the previous complete week, and today's work counts then.
  assert.equal(line("s-mon", at(12, 14, 9)), "open-adhd · last week here: 2 threads closed · 0 parked · 0 dropped · 0 still open · details: open-adhd week");
  // A week with nothing in it has no line.
  assert.equal(line("s-later", at(12, 21, 9)), "");
});
