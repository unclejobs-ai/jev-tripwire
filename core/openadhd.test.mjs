import "./fixture-env.test.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as k from "./openadhd.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Ensure deterministic Korean assertions for baseline tests regardless of CI runner LANG.
process.env.OPENADHD_LANG = "ko";

function repo() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "open-adhd-")));
  execFileSync("git", ["init", "-q", d]);
  k.init(d, { name: "demo" });
  return d;
}
const bash = (d, command) => k.evaluateToolCall({ tool: "Bash", input: { command }, cwd: d });

test("init, compass is short and factual (ko and en)", () => {
  const d = repo();
  const cKo = k.compass(d, { lang: "ko" });
  assert.doesNotMatch(cKo, /단계/, "no stage in the compass");
  assert.ok(cKo.length < 450, "compass should stay small: " + cKo.length);
  const cEn = k.compass(d, { lang: "en" });
  assert.doesNotMatch(cEn, /stage/i, "no stage in the compass");
  assert.ok(cEn.length < 450, "en compass should stay small: " + cEn.length);
});

test("bets: one active, two queued, queue auto-starts", () => {
  const d = repo();
  assert.equal(k.betAdd(d, "a"), "B1");
  k.betAdd(d, "b"); k.betAdd(d, "c");
  assert.throws(() => k.betAdd(d, "d"), /범위 예산 초과/);
  assert.equal(k.betDone(d, "B1"), "B2");
  assert.equal(k.load(d).bets.find((b) => b.id === "B2").status, "active");
});

test("irreversible: blocked, marker must name the target, and only that target", () => {
  const d = repo();
  assert.ok(bash(d, "rm -rf build").block);
  assert.ok(!bash(d, "rm -rf build # open-adhd:confirmed build").block);
  assert.ok(bash(d, "rm -rf build; rm -rf dist # open-adhd:confirmed build").block, "second target not confirmed");
  assert.ok(bash(d, "git push --force origin main").block);
  assert.ok(!bash(d, "git push --force-with-lease --force-if-includes origin main").block);
  assert.ok(bash(d, "git push origin +main").block);
  assert.ok(bash(d, "git push origin --delete feature").block);
  assert.ok(bash(d, "git push origin :feature").block);
  assert.ok(bash(d, "find build -name '*.o' -delete").block);
  assert.ok(bash(d, "ls | xargs rm").block);
  assert.ok(bash(d, "dd of=/dev/disk2 if=img").block);
  assert.ok(bash(d, "terraform destroy").block);
  assert.ok(!bash(d, "ls -la && git status").block);
});

test("deletes outside the project, of home or root cannot be confirmed", () => {
  const d = repo();
  for (const c of ["rm -rf ~ # open-adhd:confirmed ~", "rm -rf / # open-adhd:confirmed /", "rm -rf ../other # open-adhd:confirmed ../other", `rm -rf ${os.homedir()} # open-adhd:confirmed ${os.homedir()}`, "rm -rf $SOMEVAR # open-adhd:confirmed $SOMEVAR"]) {
    const v = bash(d, c);
    assert.ok(v.block && /지울 수 없는 대상/.test(v.block), c);
  }
});

test("agents cannot flip the kill switch", () => {
  const d = repo();
  assert.ok(bash(d, "touch .openadhd/off").block);
  assert.ok(bash(d, "export OPENADHD_OFF=1").block);
  assert.ok(k.evaluateToolCall({ tool: "Write", input: { file_path: path.join(d, ".openadhd/off") }, cwd: d }).block);
});

test("open-adhd heavy run wrapper is not self-warned or self-blocked", () => {
  const d = repo();
  const v = bash(d, "open-adhd heavy run -- npm run build");
  assert.ok(!v.block && !v.warn, "wrapped heavy run should pass cleanly");
});

test("patch tools: no command checks on patch text, scope checks on patch paths", () => {
  const d = repo();
  k.betAdd(d, "checkout", ["src/checkout/**"]);
  const patch = "*** Begin Patch\n*** Add File: migrations/001.sql\n+DROP TABLE old;\n*** End Patch";
  const v = k.evaluateToolCall({ tool: "apply_patch", input: { command: patch }, cwd: d });
  assert.ok(!v.block, "patch text must not trip the DROP TABLE rule");
  assert.match(v.warn || "", /범위/);
  // There is no ship freeze: even a repo whose old state.json still says stage "ship" is not blocked on new files.
  const s = k.load(d); s.stage = "ship"; s.freezeInShip = true; fs.writeFileSync(path.join(d, ".openadhd", "state.json"), JSON.stringify(s));
  assert.ok(!k.evaluateToolCall({ tool: "patch", input: { patchText: patch }, cwd: d, blocksOnly: true }).block, "no ship freeze on patch adds");
  assert.deepEqual(k.patchPaths("[src/a.ts#1a2b]\nfoo").map((x) => x.path), ["src/a.ts"]);
});

test("scope warnings fire once per path", () => {
  const d = repo();
  k.betAdd(d, "checkout", ["src/checkout/**"]);
  const w = () => k.evaluateToolCall({ tool: "Write", input: { file_path: path.join(d, "src/social/feed.ts") }, cwd: d }).warn;
  assert.ok(w());
  assert.ok(!w(), "second warning on the same path is suppressed");
  assert.ok(!k.evaluateToolCall({ tool: "Edit", input: { file_path: path.join(d, "src/checkout/a.ts") }, cwd: d }).warn);
});

test("lessons are written into AGENTS.md in one managed block", () => {
  const d = repo();
  fs.writeFileSync(path.join(d, "AGENTS.md"), "# Rules\n");
  k.lesson(d, "빌드를 두 개 동시에 돌림", "무거운 명령은 open-adhd heavy run으로");
  k.lesson(d, "문서 확인 없이 추측", "공식 문서를 먼저 연다");
  const a = fs.readFileSync(path.join(d, "AGENTS.md"), "utf8");
  assert.match(a, /^# Rules/);
  assert.equal((a.match(/open-adhd:lessons:start/g) || []).length, 1);
  assert.match(a, /공식 문서를 먼저 연다/);
});

test("lessons block caps AGENTS.md at latest 15 while keeping full lessons.jsonl", () => {
  const d = repo();
  const agentsPath = path.join(d, "AGENTS.md");
  const jsonlPath = path.join(d, ".openadhd", "lessons.jsonl");
  for (let i = 1; i <= 15; i++) k.lesson(d, `실수 ${i}`, `규칙 ${i}`);
  const at15 = fs.readFileSync(agentsPath, "utf8");
  assert.equal((at15.match(/^- /gm) || []).length, 15);
  assert.match(at15, /규칙 1 —/);
  assert.match(at15, /규칙 15 —/);
  assert.doesNotMatch(at15, /\.openadhd\/lessons\.jsonl/);
  assert.equal(fs.readFileSync(jsonlPath, "utf8").trim().split("\n").length, 15);

  k.lesson(d, "실수 16", "규칙 16");
  const at16 = fs.readFileSync(agentsPath, "utf8");
  assert.equal((at16.match(/^- /gm) || []).length, 15);
  assert.doesNotMatch(at16, /규칙 1 —/);
  assert.match(at16, /규칙 2 —/);
  assert.match(at16, /규칙 16 —/);
  assert.match(at16, /이전 1개는 \.openadhd\/lessons\.jsonl/);
  const rows16 = fs.readFileSync(jsonlPath, "utf8").trim().split("\n");
  assert.equal(rows16.length, 16);
  assert.match(rows16[0], /규칙 1/);

  const prevLang = process.env.OPENADHD_LANG;
  try {
    process.env.OPENADHD_LANG = "en";
    k.lesson(d, "mistake 17", "rule 17");
    const at17 = fs.readFileSync(agentsPath, "utf8");
    assert.equal((at17.match(/^- /gm) || []).length, 15);
    assert.match(at17, /2 older in \.openadhd\/lessons\.jsonl/);
    assert.equal(fs.readFileSync(jsonlPath, "utf8").trim().split("\n").length, 17);
  } finally {
    process.env.OPENADHD_LANG = prevLang;
  }
});

test("stages and gates are gone: init writes none, the old commands fail with one line naming the replacement", () => {
  const d = repo();
  const st = k.load(d);
  assert.equal(st.stage, undefined);
  assert.equal(st.gates, undefined);
  assert.equal(st.freezeInShip, undefined);
  assert.equal(k.stageNext, undefined);
  assert.equal(k.gate, undefined);
  assert.equal(k.STAGES, undefined);
  const run = (...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, "openadhd.mjs"), ...args], { cwd: d, env: { ...process.env, OPENADHD_LANG: "en" }, encoding: "utf8" });
  for (const args of [["stage", "next"], ["gate"], ["gate", "tick", "commitment", "--evidence", "x"], ["set", "stage", "ship"], ["set", "freeze", "off"]]) {
    const r = run(...args);
    assert.equal(r.status, 1, args.join(" "));
    assert.equal(r.stdout, "", "nothing on stdout");
    assert.match(r.stderr.trim(), /^open-adhd (stage|gate|set stage|set freeze) was removed: stages and gates are gone\. .*\/open-adhd:ship.*`open-adhd check`\.$/, args.join(" "));
    assert.equal(r.stderr.trim().split("\n").length, 1, "one line");
  }
  // The pointer is shown in a folder with no open-adhd state too.
  const bare = spawnSync(process.execPath, [path.join(import.meta.dirname, "openadhd.mjs"), "set", "stage", "ship"], { cwd: os.tmpdir(), env: { ...process.env, OPENADHD_LANG: "ko" }, encoding: "utf8" });
  assert.equal(bare.status, 1);
  assert.match(bare.stderr.trim(), /^open-adhd set stage은\(는\) 없어졌습니다: /, "a Korean session gets the Korean line");
  assert.deepEqual(JSON.parse(run("status", "--json").stdout).gate, undefined);
  assert.equal(JSON.parse(run("status", "--json").stdout).stage, undefined);
});

test("verdict, decide and demo are folded into closing the thread: each fails with one line naming the replacement and leaves old receipts as they are", () => {
  const d = repo();
  const old = { "decisions.jsonl": '{"at":"2026-12-01T00:00:00.000Z","question":"q","chose":"A","why":"w"}\n', "demos.jsonl": '{"at":"2026-12-02T00:00:00.000Z","what":"showed it"}\n' };
  for (const [f, text] of Object.entries(old)) fs.writeFileSync(path.join(d, ".openadhd", f), text);
  const run = (...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, "openadhd.mjs"), ...args], { cwd: d, env: { ...process.env, OPENADHD_LANG: "en" }, encoding: "utf8" });
  const lines = {
    verdict: ["verdict", "stop", "--why", "no demand"],
    decide: ["decide", "which db", "--options", "A|B", "--chose", "A", "--why", "simple"],
    demo: ["demo", "login works"],
  };
  const want = {
    verdict: 'open-adhd verdict was removed: close the thread with `open-adhd done "<artifact>"`, `open-adhd not "<why>"` or `open-adhd drop "<why>"`.',
    decide: 'open-adhd decide was removed: put the reason in the line that closes the thread (`open-adhd done|not|drop "<why>"`), or in `open-adhd drop "<idea>" --why "<reason>"`.',
    demo: 'open-adhd demo was removed: what you showed is the artifact of `open-adhd done "<artifact>"`.',
  };
  for (const [name, args] of Object.entries(lines)) {
    const r = run(...args);
    assert.equal(r.status, 1, name);
    assert.equal(r.stdout, "", name);
    assert.equal(r.stderr.trim(), want[name]);
  }
  for (const [f, text] of Object.entries(old)) assert.equal(fs.readFileSync(path.join(d, ".openadhd", f), "utf8"), text, f + " is untouched");
  assert.equal(k.decide, undefined);
  assert.equal(k.verdict, undefined);
  assert.equal(k.demo, undefined);
  assert.equal(k.VERDICTS, undefined);
  // Closing the thread is the replacement, with the reason in the line.
  assert.equal(run("now", "ship v0.6").status, 0);
  assert.equal(run("done", "released v0.6, tagged").status, 0);
  const th = k.threadsOf({ root: d, cwd: d, session: "" }).at(-1);
  assert.deepEqual([th.closed, th.output], ["done", "released v0.6, tagged"]);
  assert.match(run("status").stdout, /open-adhd — demo\./);
  // A fresh init writes no receipt files.
  const fresh = repo();
  assert.deepEqual(["decisions.jsonl", "demos.jsonl"].map((f) => fs.existsSync(path.join(fresh, ".openadhd", f))), [false, false]);
});

test("check: empty payment, secrets, personal paths, private IPs; tests in code dirs ignored", () => {
  const d = repo();
  fs.mkdirSync(path.join(d, "src"));
  fs.mkdirSync(path.join(d, "__tests__"));
  fs.writeFileSync(path.join(d, "src", "PolarConfig.swift"), 'let productId = ""\nlet host = "100.64.0.1"\nlet p = "/Users/alice/x"\n');
  fs.writeFileSync(path.join(d, "src", "keys.ts"), 'const k = "ghp_' + "a".repeat(36) + '"\n');
  fs.writeFileSync(path.join(d, "__tests__", "x.test.ts"), 'const productId = ""\n');
  execFileSync("git", ["-C", d, "add", "."]);
  const by = Object.fromEntries(k.check(d).items.map((i) => [i.id, i]));
  assert.equal(by.emptyPayment.status, "fail");
  assert.doesNotMatch(by.emptyPayment.detail, /__tests__/);
  assert.equal(by.secrets.status, "fail");
  assert.doesNotMatch(by.secrets.detail, /aaaa/, "never print secret values");
  assert.equal(by.privateIPs.status, "warn");
  assert.equal(by.personalPaths.status, "warn");
  assert.equal(by.ci.status, "fail");
});

test("hook protocol (Claude/Codex): compass only at start and on change; deny shape", () => {
  const d = repo();
  assert.ok(k.hookResponse("SessionStart", { cwd: d }));
  assert.equal(k.hookResponse("UserPromptSubmit", { cwd: d }), null, "unchanged state is not re-injected");
  k.notNow(d, "x");
  const s = k.load(d); s.nonGoals.push("n"); fs.writeFileSync(path.join(d, ".openadhd", "state.json"), JSON.stringify(s));
  assert.ok(k.hookResponse("UserPromptSubmit", { cwd: d }), "changed state is injected");
  const b = k.hookResponse("PreToolUse", { cwd: d, tool_name: "Bash", tool_input: { command: "git reset --hard" } });
  assert.equal(b.hookSpecificOutput.permissionDecision, "deny");
});

test("hook protocol (Antigravity): SessionStart, PreInvocation, PreToolUse, PostToolUse failure streak, non-blocking Stop", () => {
  const d = repo();
  // SessionStart
  const s0 = k.hookResponseAgy("SessionStart", { cwd: d, conversationId: "c-0" });
  assert.ok(Array.isArray(s0.injectSteps) && s0.injectSteps[0].systemMessage.systemMessage.includes("open-adhd"));
  // The first request of the conversation becomes its thread; the compass's NOW line names it
  const first = k.hookResponseAgy("PreInvocation", { cwd: d, conversationId: "c-0", lastUserInput: "fix parser bug" });
  assert.match(first.injectSteps[0].systemMessage.systemMessage, /fix parser bug/);
  // PreInvocation with pull prompt -> injects pull note (a thread exists)
  const pull = k.hookResponseAgy("PreInvocation", { cwd: d, conversationId: "c-0", lastUserInput: "잠깐 이 새 툴 끌린다" });
  assert.match(pull.injectSteps[0].systemMessage.systemMessage, /끌린 것/);
  // PreToolUse blocks destructive run_command with AGY CommandLine arg
  const deny = k.hookResponseAgy("PreToolUse", { cwd: d, toolCall: { name: "run_command", args: { CommandLine: "rm -rf build" } } });
  assert.equal(deny.decision, "deny");
  assert.ok(deny.reason);
  // PreToolUse allows safe run_command
  const allow = k.hookResponseAgy("PreToolUse", { cwd: d, toolCall: { name: "run_command", args: { CommandLine: "git status" } } });
  assert.equal(allow.decision, "allow");
  // PostToolUse tracks 3 consecutive failures, never sets overwriteResult, queues nudge for next PreInvocation
  for (let i = 0; i < 3; i++) {
    const post = k.hookResponseAgy("PostToolUse", {
      cwd: d,
      conversationId: "c-0",
      toolCall: { name: "run_command", args: { CommandLine: "npm test" } },
      error: "exit status 1",
    });
    assert.deepEqual(post, {}, "PostToolUse must never set overwriteResult");
  }
  const afterFail = k.hookResponseAgy("PreInvocation", { cwd: d, conversationId: "c-0", lastUserInput: "try again" });
  assert.match(afterFail.injectSteps[0].systemMessage.systemMessage, /반복 실패/);
  // Stop is non-blocking (never returns decision:"continue") and guards continuationActive
  assert.deepEqual(k.hookResponseAgy("Stop", { cwd: d, continuationActive: false }), {});
  assert.deepEqual(k.hookResponseAgy("Stop", { cwd: d, continuationActive: true }), {});
});

// ---------- records: one home log, per repo and per session, fired rows paired with outcome rows ----------
const homeRows = (dir) => k.readJsonl(path.join(os.homedir(), ".openadhd", "events.jsonl")).filter((r) => r.repo === dir);
const outcomeOf = (dir, row) => homeRows(dir).filter((r) => r.rule === "outcome" && r.of === row.id).map((r) => r.outcome);
function plainRepo() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "open-adhd-plain-")));
  execFileSync("git", ["init", "-q", d]);
  return d;
}
const pre = (d, session, command) => k.hookResponse("PreToolUse", { cwd: d, session_id: session, tool_name: "Bash", tool_input: { command } });

test("records: a guard block in a repo with no init writes one home row, and its outcome follows", () => {
  const d = plainRepo();
  assert.equal(pre(d, "s-a", "git reset --hard").hookSpecificOutput.permissionDecision, "deny");
  const rows = homeRows(d);
  assert.equal(rows.length, 1, "exactly one row for the block");
  assert.equal(rows[0].rule, "irreversible");
  assert.equal(rows[0].session, "s-a");
  assert.ok(rows[0].id, "a fired row carries an id");
  assert.ok(!fs.existsSync(path.join(d, ".openadhd")), "nothing is written into the repo");
  // Other calls leave it open (the agent looks at the target first); the next prompt settles it as abandoned.
  assert.equal(pre(d, "s-a", "git status"), null);
  assert.deepEqual(outcomeOf(d, rows[0]), []);
  k.hookResponse("UserPromptSubmit", { cwd: d, session_id: "s-a", prompt: "ok, leave it" });
  assert.deepEqual(outcomeOf(d, rows[0]), ["abandoned"]);
  // Block, look at the target, then a confirmed re-run: told apart from a plain retry.
  pre(d, "s-a", "rm -rf build");
  const b2 = homeRows(d).filter((r) => r.rule === "irreversible").at(-1);
  pre(d, "s-a", "ls build");
  pre(d, "s-b", "ls");
  assert.deepEqual(outcomeOf(d, b2), [], "looking first, or another session, does not settle it");
  assert.equal(pre(d, "s-a", "rm -rf build # open-adhd:confirmed build"), null);
  assert.deepEqual(outcomeOf(d, b2), ["confirmed-rerun"]);
  pre(d, "s-a", "rm -rf dist");
  const b3 = homeRows(d).filter((r) => r.rule === "irreversible").at(-1);
  pre(d, "s-a", "rm -rf dist");
  assert.deepEqual(outcomeOf(d, b3), ["retried"]);
  assert.ok(!/build|dist|open-adhd:/.test(JSON.stringify(homeRows(d))), "no command text in the records");
});

test("records: two sessions share neither a failure streak nor a warning dedupe; the loop warning gets an outcome", () => {
  const d = repo();
  const fail = (session) => k.hookResponse("PostToolUseFailure", { cwd: d, session_id: session, tool_name: "Bash", tool_input: { command: "npm test" }, error: "Exit code 1" });
  assert.equal(fail("s-1"), null);
  assert.equal(fail("s-2"), null);
  assert.equal(fail("s-1"), null);
  assert.equal(fail("s-2"), null, "s-2 has two failures, not four");
  assert.match(fail("s-1").hookSpecificOutput.additionalContext, /반복 실패/);
  const loop = homeRows(d).find((r) => r.rule === "tool-failure" && r.id);
  assert.equal(loop.session, "s-1");
  k.hookResponse("PostToolUse", { cwd: d, session_id: "s-1", tool_name: "Bash", tool_input: { command: "npm test" }, tool_response: { stdout: "ok" } });
  assert.deepEqual(outcomeOf(d, loop), ["recovered"]);
  // Warning dedupe is per session.
  const install = (session) => k.hookResponse("PostToolUse", { cwd: d, session_id: session, tool_name: "Bash", tool_input: { command: "brew install fancy" }, tool_response: { stdout: "ok" } });
  assert.ok(install("s-1"));
  assert.equal(install("s-1"), null);
  assert.ok(install("s-2"), "another session still gets the warning once");
});

test("records: a pull note is paired with parked, acted or ignored in the same session", () => {
  const d = repo();
  const prompt = (session, text) => k.hookResponse("UserPromptSubmit", { cwd: d, session_id: session, prompt: text });
  k.hookResponse("SessionStart", { cwd: d, session_id: "s-p" });
  prompt("s-p", "결제 버그 고쳐줘");
  prompt("s-p", "잠깐 이 새 툴 끌린다");
  const p1 = homeRows(d).filter((r) => r.rule === "pull-prompt").at(-1);
  assert.ok(p1?.id);
  // The next prompt is usually the answer to the note, so a pull is "ignored" only at the second prompt after it.
  prompt("s-p", "fix the parser");
  assert.deepEqual(outcomeOf(d, p1), []);
  prompt("s-p", "and the lexer");
  assert.deepEqual(outcomeOf(d, p1), ["ignored"]);
  prompt("s-p", "잠깐 이 새 툴 끌린다");
  const p2 = homeRows(d).filter((r) => r.rule === "pull-prompt").at(-1);
  prompt("s-p", "응 미뤄 둬");
  k.hookResponse("PostToolUse", { cwd: d, session_id: "s-p", tool_name: "Bash", tool_input: { command: "open-adhd notnow \"new tool\"" }, tool_response: { stdout: "ok" } });
  assert.deepEqual(outcomeOf(d, p2), ["parked"]);
  prompt("s-p", "잠깐 이 새 툴 끌린다");
  const p3 = homeRows(d).filter((r) => r.rule === "pull-prompt").at(-1);
  k.hookResponse("PostToolUse", { cwd: d, session_id: "s-p", tool_name: "Bash", tool_input: { command: "open-adhd now \"new tool\"" }, tool_response: { stdout: "ok" } });
  assert.deepEqual(outcomeOf(d, p3), ["acted"]);
});

test("records: an unwritable home never changes a guard verdict", (t) => {
  const d = plainRepo();
  const before = { block: pre(d, "s-w", "rm -rf build"), pass: pre(d, "s-w", "ls") };
  const prev = process.env.HOME;
  const file = path.join(os.tmpdir(), "open-adhd-home-is-a-file");
  fs.writeFileSync(file, "");
  t.after(() => { process.env.HOME = prev; });
  process.env.HOME = file;
  assert.deepEqual(pre(d, "s-w", "rm -rf build"), before.block);
  assert.equal(pre(d, "s-w", "ls"), before.pass);
  assert.match(bash(d, "git push --force").block, /되돌릴 수 없는/);
});

test("records: patterns and stats read home rows for the repo plus old rows in .openadhd/runtime", () => {
  const d = repo();
  const old = path.join(d, ".openadhd", "runtime", "events.jsonl");
  fs.appendFileSync(old, JSON.stringify({ at: new Date().toISOString(), rule: "heavy-block" }) + "\n");
  for (let i = 0; i < 3; i++) k.hookResponse("PostToolUseFailure", { cwd: d, session_id: "s-r", tool_name: "Bash", tool_input: { command: "npm test" }, error: "x" });
  assert.equal(k.readEvents(d).filter((r) => r.rule === "tool-failure").length, 3);
  assert.ok(k.analyzePatterns(d, { lang: "en", session: "s-r" }).signals.some((s) => s.id === "failure_loop"));
  assert.ok(!k.analyzePatterns(d, { lang: "en", session: "s-other" }).signals.some((s) => s.id === "failure_loop"), "another session sees no loop");
  const stats = JSON.parse(execFileSync(process.execPath, [path.join(REPO_ROOT, "core", "openadhd.mjs"), "stats", "--json"], { cwd: d, encoding: "utf8" }));
  assert.equal(stats.byRule["heavy-block"], 1, "an old row is still counted");
  assert.equal(stats.byRule["tool-failure"], 3);
  const plain = plainRepo();
  pre(plain, "s-r", "git reset --hard");
  const st2 = JSON.parse(execFileSync(process.execPath, [path.join(REPO_ROOT, "core", "openadhd.mjs"), "stats", "--json"], { cwd: plain, encoding: "utf8" }));
  assert.equal(st2.byRule.irreversible, 1, "stats works with no init");
});

test("kill switch (set by a human) turns everything off", () => {
  const d = repo();
  fs.writeFileSync(path.join(d, ".openadhd", "off"), "");
  assert.deepEqual(bash(d, "rm -rf build"), {});
  assert.equal(k.hookResponseAgy("PreToolUse", { cwd: d, toolCall: { name: "run_command", args: { CommandLine: "rm -rf build" } } }).decision, "allow");
});

test("NOW / NOT NOW / NEVER: one thing held, one verdict per pull, NOT NOW is listed", () => {
  const d = repo();
  k.setNow(d, "결제 연동 끝내기");
  assert.equal(k.nowThing(d), "결제 연동 끝내기");
  assert.match(k.compass(d), /NOW: 결제 연동 끝내기/);
  assert.throws(() => k.triage(d, "새 터미널 앱", "maybe"), /판정은 하나/);
  k.triage(d, "새 터미널 앱", "notnow", "1단계 증거 없음");
  // NOT NOW is a parked item in the home store now; the old notnow.md is no longer written.
  assert.deepEqual(k.openParked(d).map((it) => [it.text, it.why]), [["새 터미널 앱", "1단계 증거 없음"]]);
  assert.ok(!fs.existsSync(path.join(d, ".openadhd", "notnow.md")), "init and triage no longer write notnow.md");
  assert.match(k.compass(d), /NOT NOW 1/);
  k.triage(d, "다른 걸로 바꾸기", "now", "더 급함");
  assert.equal(k.nowThing(d), "다른 걸로 바꾸기");
  k.setNow(d, "결제 연동 끝내기");
  k.closeNow(d, true, "결제 테스트 1건");
  assert.equal(k.nowThing(d), "");
  const closed = k.threadsOf(d).filter((th) => th.closed === "done").map((th) => [th.text, th.output]);
  assert.deepEqual(closed, [["결제 연동 끝내기", "결제 테스트 1건"]]);
  assert.ok(!fs.existsSync(path.join(d, ".openadhd", "now.jsonl")), "the thread lives in the home folder, not the repo");
});

test("NOW keeps closed threads from the same day and only closes undecided ones", () => {
  const d = repo();
  const rows = () => k.threadsOf(d).map(({ text, closed }) => [text, closed]);
  k.setNow(d, "first");
  k.closeNow(d, true, "shipped");
  assert.throws(() => k.closeNow(d, false, "overwrite"), /NOW/);
  assert.deepEqual(rows(), [["first", "done"]]);
  k.setNow(d, "second");
  k.setNow(d, "replacement");
  assert.equal(k.nowThing(d), "replacement");
  k.closeNow(d, false);
  assert.deepEqual(rows(), [["first", "done"], ["second", "replaced"], ["replacement", "not"]]);
  assert.equal(k.nowThing(d), "");
  assert.throws(() => k.closeNow(d, true), /NOW/);
});

test("an old NOW from an earlier day is not today's NOW; patterns and closing NOW use the same thread", () => {
  const d = repo();
  const file = k.kpath(d, "now.jsonl");
  k.appendJsonl(file, { date: "2000-01-01", thing: "older", at: "2000-01-01T00:00:00Z" });
  const bytes = fs.readFileSync(file, "utf8");
  assert.equal(k.nowThing(d), "", "a stale NOW is not presented as today's");
  assert.equal(k.lastThread(d).last.text, "older", "it is brought in once and listed with its age");
  k.setNow(d, "first");
  k.closeNow(d, true, "done");
  assert.equal(k.nowThing(d), "");
  // With no current thread, a close from a terminal acts on the newest undecided one: the old NOW.
  assert.equal(k.closeNow(d, false).text, "older");
  assert.equal(fs.readFileSync(file, "utf8"), bytes, "the old file is never rewritten");
  k.setNow(d, "second");
  k.setNow(d, "third");
  k.setNow(d, "fourth");
  assert.equal(k.nowThing(d), "fourth");
  const signal = k.analyzePatterns(d, { lang: "en" }).signals.find((x) => x.id === "unclosed_now");
  assert.equal(signal?.evidence.thing, "fourth");
});

test("pull detection: the corpus of pulls is caught, and briefs, hand-backs, notifications and our own output are not", () => {
  const corpus = JSON.parse(fs.readFileSync(new URL("./pull-cases.json", import.meta.url), "utf8"));
  const missed = corpus.pulls.filter((p) => !k.looksLikePull(p));
  const misfired = corpus.notPulls.filter((p) => k.looksLikePull(p));
  assert.deepEqual(missed, [], "every pull is caught");
  assert.deepEqual(misfired, [], "no false pull (precision 1.0 on the corpus)");
  // End to end: a harness notification on UserPromptSubmit gives no pull note and logs no pull.
  const d = repo();
  k.hookResponse("SessionStart", { cwd: d });
  k.notNow(d, "x");
  const note = corpus.notPulls.find((p) => p.includes("<task-notification>"));
  const r = k.hookResponse("UserPromptSubmit", { cwd: d, prompt: note });
  assert.doesNotMatch(r?.hookSpecificOutput?.additionalContext || "", /끌린 것/);
  const pulls = k.readEvents(d).filter((e) => e.rule === "pull-prompt");
  assert.equal(pulls.length, 0);
});

test("pull detection on prompts and install commands", () => {
  const d = repo();
  assert.ok(k.looksLikePull("이거 해볼까? https://github.com/x/y"));
  assert.ok(k.looksLikePull("잠깐, 이 앱 끌린다"));
  assert.ok(!k.looksLikePull("결제 버그 고쳐줘"));
  k.hookResponse("SessionStart", { cwd: d, session_id: "s-pd" });
  k.hookResponse("UserPromptSubmit", { cwd: d, session_id: "s-pd", prompt: "결제 버그 고쳐줘" });
  const r = k.hookResponse("UserPromptSubmit", { cwd: d, session_id: "s-pd", prompt: "이거 도입할까? https://example.com/tool" });
  assert.match(r.hookSpecificOutput.additionalContext, /끌린 것/);
  const v = k.evaluateToolCall({ tool: "Bash", input: { command: "brew install --cask fancy-terminal" }, cwd: d });
  assert.match(v.warn || "", /triage/);
});

test("PreToolUse -> PostToolUse sequence surfaces soft warnings (blocksOnly guard)", () => {
  const d = repo();
  k.betAdd(d, "checkout", ["src/checkout/**"]);
  // Claude/Codex: PreToolUse must NOT consume warnedRecently before PostToolUse
  const pre = k.hookResponse("PreToolUse", { cwd: d, tool_name: "Write", tool_input: { file_path: path.join(d, "src/outside/a.ts") } });
  assert.equal(pre, null);
  const post = k.hookResponse("PostToolUse", { cwd: d, tool_name: "Write", tool_input: { file_path: path.join(d, "src/outside/a.ts") } });
  assert.match(post?.hookSpecificOutput?.additionalContext || "", /범위/);

  // Antigravity: PreToolUse allows outside write, PostToolUse queues scope warning for next PreInvocation
  const agyPre = k.hookResponseAgy("PreToolUse", { cwd: d, toolCall: { name: "write_file", args: { Path: path.join(d, "src/outside/b.ts") } } });
  assert.equal(agyPre.decision, "allow");
  const agyPost = k.hookResponseAgy("PostToolUse", { cwd: d, toolCall: { name: "write_file", args: { Path: path.join(d, "src/outside/b.ts") } } });
  assert.deepEqual(agyPost, {});
  const agyNext = k.hookResponseAgy("PreInvocation", { cwd: d, invocationNum: 2, lastUserInput: "continue" });
  assert.match(agyNext?.injectSteps?.[0]?.systemMessage?.systemMessage || "", /범위/);
});

test("Antigravity PreInvocation does not duplicate pullNote or pull-prompt across invocations in one turn", () => {
  const d = repo();
  k.hookResponseAgy("SessionStart", { cwd: d, conversationId: "c1" });
  k.hookResponseAgy("PreInvocation", { cwd: d, conversationId: "c1", invocationNum: 1, lastUserInput: "fix parser bug" });
  const inv1 = k.hookResponseAgy("PreInvocation", { cwd: d, conversationId: "c1", invocationNum: 1, lastUserInput: "잠깐 이 새 툴 끌린다" });
  assert.match(inv1.injectSteps[0].systemMessage.systemMessage, /끌린 것/);
  const inv2 = k.hookResponseAgy("PreInvocation", { cwd: d, conversationId: "c1", invocationNum: 2, lastUserInput: "잠깐 이 새 툴 끌린다" });
  assert.deepEqual(inv2, {});
  const inv1Dup = k.hookResponseAgy("PreInvocation", { cwd: d, conversationId: "c1", invocationNum: 1, lastUserInput: "잠깐 이 새 툴 끌린다" });
  assert.deepEqual(inv1Dup, {});
  const pulls = k.readEvents(d).filter((e) => e.rule === "pull-prompt");
  assert.equal(pulls.length, 1);
});

test("statusSnapshot gives the thread, the bet, patterns and the check in one object", () => {
  const d = repo();
  k.setNow(d, "ship v0.5");
  k.betAdd(d, "core", ["core/**"]);
  const snap = k.statusSnapshot(d, { includeCheck: true, includePatterns: true, lang: "en" });
  assert.equal(snap.stage, undefined);
  assert.equal(snap.now, "ship v0.5");
  assert.equal(snap.activeBet.id, "B1");
  assert.ok(snap.patterns && snap.check);
  assert.equal(k.matchPaths, undefined);
  assert.equal(snap.check.items.find((i) => i.id === "budget").label, "Active bet budget", "check respects explicit lang=en");
  assert.equal(snap.gate, undefined);
});

test("the failure-loop note needs no init: the third same failure in a plain repo reaches the model", () => {
  const d = plainRepo();
  assert.ok(!fs.existsSync(path.join(d, ".openadhd")));
  const fail = () => k.hookResponse("PostToolUseFailure", { cwd: d, session_id: "loop-1", tool_name: "Bash", tool_input: { command: "cat missing-file.txt" }, error: "Exit code 1\ncat: missing-file.txt: No such file or directory" });
  assert.equal(fail(), null);
  assert.equal(fail(), null);
  const third = fail();
  assert.match(third.hookSpecificOutput.additionalContext, /failure loop|반복 실패/);
  assert.match(third.hookSpecificOutput.additionalContext, /cat missing-file\.txt/);
  const loop = homeRows(d).find((r) => r.rule === "tool-failure" && r.id);
  assert.equal(loop.count, 3);
  assert.ok(!fs.existsSync(path.join(d, ".openadhd")), "nothing is written into the repo");
});

test("Claude Code: failed commands arrive on PostToolUseFailure and trip the failure loop", (t) => {
  const d = repo();
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  // Run the command exactly as hooks/hooks.json registers it, with the documented PostToolUseFailure payload.
  const hooks = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "hooks", "hooks.json"), "utf8")).hooks;
  const entry = hooks.PostToolUseFailure?.find((e) => new RegExp(`^(${e.matcher})$`).test("Bash"));
  assert.ok(entry, "PostToolUseFailure is registered for Bash");
  const run = (payload) => execFileSync("sh", ["-c", entry.hooks[0].command], {
    input: JSON.stringify(payload), encoding: "utf8", env: { ...process.env, CLAUDE_PLUGIN_ROOT: REPO_ROOT },
  });
  const fail = (extra = {}) => run({
    hook_event_name: "PostToolUseFailure", cwd: d, tool_name: "Bash", tool_use_id: "toolu_1",
    tool_input: { command: "npm test", description: "Run test suite" },
    error: "Exit code 1\nError: Cannot find module 'express'", is_interrupt: false, duration_ms: 4187, ...extra,
  });
  assert.equal(fail(), "");
  assert.equal(fail({ is_interrupt: true }), "", "a user abort is not reported");
  assert.equal(fail(), "");
  const out = JSON.parse(fail());
  assert.equal(out.hookSpecificOutput.hookEventName, "PostToolUseFailure");
  assert.match(out.hookSpecificOutput.additionalContext, /반복 실패/);
  assert.match(out.hookSpecificOutput.additionalContext, /3번/, "the abort did not count");
  // A success through PostToolUse resets the streak.
  k.hookResponse("PostToolUse", { cwd: d, tool_name: "Bash", tool_input: { command: "npm test" }, tool_response: { stdout: "ok" } });
  assert.equal(fail(), "");
});

test("pi adapter: soft warnings reach the model on tool_result, and are stamped only when delivered", { skip: !process.features?.typescript && "needs Node type stripping" }, async (t) => {
  const d = repo();
  const prevCwd = process.cwd();
  t.after(() => { process.chdir(prevCwd); fs.rmSync(d, { recursive: true, force: true }); });
  k.betAdd(d, "checkout", ["src/checkout/**"]);
  const { default: openadhd } = await import(path.join(REPO_ROOT, "adapters", "pi", "openadhd.ts"));
  const handlers = {};
  openadhd({ on: (name, fn) => { handlers[name] = fn; } });
  process.chdir(d);
  const write = { toolName: "write", input: { path: path.join(d, "src/outside/a.ts"), content: "x" } };
  // No ctx here (as on omp): the repo is the scope of the dedupe stamps.
  const warned = () => Object.keys(k.readSession(k.scopeOf(d)).warned || {});

  // tool_call only blocks; it must not spend the dedupe stamp on a warning it cannot deliver.
  assert.equal(handlers.tool_call(write), undefined);
  assert.deepEqual(warned().filter((key) => key.startsWith("scope:")), []);
  // A failed call gets no warning and no stamp.
  assert.equal(handlers.tool_result({ ...write, content: [{ type: "text", text: "EACCES" }], isError: true }), undefined);
  assert.deepEqual(warned().filter((key) => key.startsWith("scope:")), []);
  // The finished call's result carries the warning, appended after the tool's own output.
  const structured = { ok: true };
  const r = handlers.tool_result({ ...write, content: [{ type: "text", text: "Wrote a.ts" }], structuredContent: structured, isError: false });
  assert.equal(r.content[0].text, "Wrote a.ts");
  assert.equal(r.content.length, 2);
  assert.equal(r.content[1].type, "text");
  assert.match(r.content[1].text, /범위/);
  assert.equal(r.structuredContent, structured);
  assert.deepEqual(warned().filter((key) => key.startsWith("scope:")), ["scope:src/outside/a.ts"]);
  // Delivered once; the same warning stays quiet for the dedupe window.
  assert.equal(handlers.tool_result({ ...write, content: [{ type: "text", text: "Wrote a.ts" }], isError: false }), undefined);
  // Install warnings reach the model too (they used to be computed in tool_call and dropped).
  // (Not a heavy command here: the suite itself runs under `heavy run`, which would turn that into a block.)
  const install = { toolName: "bash", input: { command: "brew install --cask fancy-terminal" } };
  assert.equal(handlers.tool_call(install), undefined);
  assert.match(handlers.tool_result({ ...install, content: [{ type: "text", text: "installed" }], isError: false })?.content?.[1]?.text || "", /triage/);
  // Blocks still happen in tool_call, recorded under pi's session id when the host passes ctx.
  assert.equal(handlers.tool_call({ toolName: "bash", input: { command: "git push --force" } })?.block, true);
  assert.equal(handlers.tool_call({ toolName: "bash", input: { command: "git push --force" } }, { sessionManager: { getSessionId: () => "pi-1" } })?.block, true);
  assert.equal(homeRows(d).filter((r) => r.rule === "irreversible").at(-1).session, "pi-1");
});
