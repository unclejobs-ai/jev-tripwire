import "./fixture-env.test.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as k from "./tripwire.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Ensure deterministic Korean assertions for baseline tests regardless of CI runner LANG.
process.env.JEV_TRIPWIRE_LANG = "ko";

function repo() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jev-tripwire-")));
  execFileSync("git", ["init", "-q", d]);
  return d;
}
const bash = (d, command) => k.evaluateToolCall({ tool: "Bash", input: { command }, cwd: d });

test("irreversible: blocked, marker must name the target, and only that target", () => {
  const d = repo();
  assert.ok(bash(d, "rm -rf build").block);
  assert.ok(!bash(d, "rm -rf build # jev-tripwire:confirmed build").block);
  assert.ok(bash(d, "rm -rf build; rm -rf dist # jev-tripwire:confirmed build").block, "second target not confirmed");
  assert.ok(bash(d, "git push --force origin main").block);
  assert.ok(bash(d, "git push --force-with-lease --force-if-includes origin main").block, "lease on main");
  assert.ok(!bash(d, "git push --force-with-lease --force-if-includes origin feat/x").block, "lease on a feature branch");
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
  for (const c of ["rm -rf ~ # jev-tripwire:confirmed ~", "rm -rf / # jev-tripwire:confirmed /", "rm -rf ../other # jev-tripwire:confirmed ../other", `rm -rf ${os.homedir()} # jev-tripwire:confirmed ${os.homedir()}`, "rm -rf $SOMEVAR # jev-tripwire:confirmed $SOMEVAR"]) {
    const v = bash(d, c);
    assert.ok(v.block && /지울 수 없는 대상/.test(v.block), c);
  }
});

test("agents cannot flip the kill switch", () => {
  const d = repo();
  assert.ok(bash(d, "touch .jev-tripwire/off").block);
  assert.ok(bash(d, "export JEV_TRIPWIRE_OFF=1").block);
  assert.ok(k.evaluateToolCall({ tool: "Write", input: { file_path: path.join(d, ".jev-tripwire/off") }, cwd: d }).block);
});

test("jev-tripwire heavy run wrapper is not self-blocked", () => {
  const d = repo();
  const v = bash(d, "jev-tripwire heavy run -- npm run build");
  assert.deepEqual(v, {}, "wrapped heavy run should pass cleanly");
});

test("patch tools: patch text is not read as a command; a patch to the kill switch is blocked", () => {
  const d = repo();
  const patch = "*** Begin Patch\n*** Add File: migrations/001.sql\n+DROP TABLE old;\n*** End Patch";
  assert.deepEqual(k.evaluateToolCall({ tool: "apply_patch", input: { command: patch }, cwd: d }), {}, "patch text must not trip the DROP TABLE rule");
  assert.ok(k.evaluateToolCall({ tool: "apply_patch", input: { command: "*** Begin Patch\n*** Add File: .jev-tripwire/off\n+\n*** End Patch" }, cwd: d }).block);
  assert.deepEqual(k.patchPaths("[src/a.ts#1a2b]\nfoo").map((x) => x.path), ["src/a.ts"]);
});

test("hook protocol (Claude/Codex): deny shape on PreToolUse; no answer to any other event", () => {
  const d = repo();
  const b = k.hookResponse("PreToolUse", { cwd: d, tool_name: "Bash", tool_input: { command: "git reset --hard" } });
  assert.equal(b.hookSpecificOutput.permissionDecision, "deny");
  assert.equal(k.hookResponse("PreToolUse", { cwd: d, tool_name: "Bash", tool_input: { command: "git status" } }), null);
  for (const event of ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"]) assert.equal(k.hookResponse(event, { cwd: d, prompt: "x" }), null, event);
});

test("hook protocol (Antigravity): PreToolUse denies or allows; no answer to any other event", () => {
  const d = repo();
  const deny = k.hookResponseAgy("PreToolUse", { cwd: d, toolCall: { name: "run_command", args: { CommandLine: "rm -rf build" } } });
  assert.equal(deny.decision, "deny");
  assert.ok(deny.reason);
  assert.equal(k.hookResponseAgy("PreToolUse", { cwd: d, toolCall: { name: "run_command", args: { CommandLine: "git status" } } }).decision, "allow");
  for (const event of ["SessionStart", "PreInvocation", "PostToolUse", "Stop"]) assert.deepEqual(k.hookResponseAgy(event, { cwd: d, lastUserInput: "x" }), {}, event);
});

const readJsonl = (file) => { try { return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const homeRows = (dir) => readJsonl(path.join(os.homedir(), ".jev-tripwire", "events.jsonl")).filter((r) => r.repo === dir);
const outcomeOf = (dir, row) => homeRows(dir).filter((r) => r.rule === "outcome" && r.of === row.id).map((r) => r.outcome);
function plainRepo() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jev-tripwire-plain-")));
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
  assert.ok(!fs.existsSync(path.join(d, ".jev-tripwire")), "nothing is written into the repo");
  // Other calls leave it open (the agent looks at the target first).
  assert.equal(pre(d, "s-a", "git status"), null);
  assert.deepEqual(outcomeOf(d, rows[0]), []);
  // Block, look at the target, then a confirmed re-run: told apart from a plain retry.
  pre(d, "s-a", "rm -rf build");
  const b2 = homeRows(d).filter((r) => r.rule === "irreversible").at(-1);
  pre(d, "s-a", "ls build");
  pre(d, "s-b", "ls");
  assert.deepEqual(outcomeOf(d, b2), [], "looking first, or another session, does not settle it");
  assert.equal(pre(d, "s-a", "rm -rf build # jev-tripwire:confirmed build"), null);
  assert.deepEqual(outcomeOf(d, b2), ["confirmed-rerun"]);
  pre(d, "s-a", "rm -rf dist");
  const b3 = homeRows(d).filter((r) => r.rule === "irreversible").at(-1);
  pre(d, "s-a", "rm -rf dist");
  assert.deepEqual(outcomeOf(d, b3), ["retried"]);
  assert.ok(!/build|dist|jev-tripwire:/.test(JSON.stringify(homeRows(d))), "no command text in the records");
});


test("records: an unwritable home never changes a guard verdict", (t) => {
  const d = plainRepo();
  const before = { block: pre(d, "s-w", "rm -rf build"), pass: pre(d, "s-w", "ls") };
  const prev = process.env.HOME;
  const file = path.join(os.tmpdir(), "jev-tripwire-home-is-a-file");
  fs.writeFileSync(file, "");
  t.after(() => { process.env.HOME = prev; });
  process.env.HOME = file;
  assert.deepEqual(pre(d, "s-w", "rm -rf build"), before.block);
  assert.equal(pre(d, "s-w", "ls"), before.pass);
  assert.match(bash(d, "git push --force").block, /되돌릴 수 없는/);
});

test("records: stats counts the home rows of this repo", () => {
  const plain = plainRepo();
  pre(plain, "s-r", "git reset --hard");
  const st = JSON.parse(execFileSync(process.execPath, [path.join(REPO_ROOT, "core", "tripwire.mjs"), "stats", "--json"], { cwd: plain, encoding: "utf8" }));
  assert.equal(st.byRule.irreversible, 1);
});

test("kill switch (set by a human) turns everything off, in that folder and below", () => {
  const d = repo();
  fs.mkdirSync(path.join(d, ".jev-tripwire"));
  fs.mkdirSync(path.join(d, "sub"));
  fs.writeFileSync(path.join(d, ".jev-tripwire", "off"), "");
  assert.deepEqual(bash(d, "rm -rf build"), {});
  assert.deepEqual(bash(path.join(d, "sub"), "rm -rf build"), {});
  assert.equal(k.hookResponseAgy("PreToolUse", { cwd: d, toolCall: { name: "run_command", args: { CommandLine: "rm -rf build" } } }).decision, "allow");
});
