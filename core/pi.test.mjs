// The real adapters/pi/jev-tripwire.ts loaded into a fake pi host: tool_call is the only event it hooks, and it gives
// the same verdicts as the Claude Code hook, with the session id from ctx in the block row.
import "./fixture-env.test.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

process.env.JEV_TRIPWIRE_LANG = "en";
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADAPTER = path.join(REPO_ROOT, "adapters", "pi", "jev-tripwire.ts");
const TS = { skip: !process.features?.typescript && "needs Node type stripping" };
const readRows = (file) => { try { return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };

async function host(t) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jev-tripwire-pi-")));
  execFileSync("git", ["init", "-q", d]);
  const prev = process.cwd();
  process.chdir(d);
  t.after(() => process.chdir(prev));
  const { default: jevTripwire } = await import(ADAPTER);
  const h = {};
  jevTripwire({ on: (name, fn) => { h[name] = fn; } });
  const ctx = { sessionManager: { getSessionId: () => "pi-s1" } };
  return { d, h, call: (toolName, input) => h.tool_call({ toolName, input }, ctx) };
}

test("pi: only tool_call is hooked", TS, async (t) => {
  const { h } = await host(t);
  assert.deepEqual(Object.keys(h), ["tool_call"]);
});

test("pi: tool_call blocks irreversible commands and kill-switch writes, and passes the rest", TS, async (t) => {
  const { d, call } = await host(t);
  const v = call("bash", { command: "git reset --hard" });
  assert.equal(v.block, true);
  assert.match(v.reason, /irreversible command: git reset --hard/);
  assert.equal(call("bash", { command: "git status" }), undefined);
  assert.equal(call("bash", { command: "rm -rf build # jev-tripwire:confirmed build" }), undefined);
  assert.equal(call("write", { path: ".jev-tripwire/off", content: "" }).block, true);
  assert.equal(call("read", { path: "README.md" }), undefined);
  const rows = readRows(path.join(os.homedir(), ".jev-tripwire", "events.jsonl")).filter((r) => r.repo === d);
  assert.ok(rows.some((r) => r.rule === "irreversible" && r.session === "pi-s1"), "the block row names the pi session");
});

test("pi: a shell command inside a codemode script is checked like a bash call", TS, async (t) => {
  const { call } = await host(t);
  assert.match(call("codemode", { code: 'await tools.bash({ command: "npx supabase db reset" });' }).reason, /DB reset/);
  assert.equal(call("codemode", { code: 'await tools.bash({ command: "git status" }); const note = "rm -rf ~";' }), undefined);
});
