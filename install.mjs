#!/usr/bin/env node
// open-adhd installer. Default is a dry run that prints the plan; nothing changes until --apply.
// Usage: node install.mjs [--apply] [--only cli,agy,claude,codex,opencode,pi] [--uninstall] [--doctor]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const HOME = process.env.HOME || os.homedir();
const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const UNINSTALL = args.includes("--uninstall");
const DOCTOR = args.includes("--doctor");
const onlyIdx = args.indexOf("--only");
const onlyArg = onlyIdx >= 0 ? args[onlyIdx + 1] : "";
const ONLY = onlyIdx >= 0 && onlyArg ? new Set(onlyArg.split(",").map((s) => s.trim()).filter(Boolean)) : null;
const want = (t) => !ONLY || ONLY.has(t);
const SKILLS = fs.readdirSync(path.join(ROOT, "skills")).filter((d) => fs.existsSync(path.join(ROOT, "skills", d, "SKILL.md")));
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const plan = [];

function link(target, at, label) {
  plan.push({
    label,
    run() {
      if (UNINSTALL) {
        if (fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(at);
        return;
      }
      fs.mkdirSync(path.dirname(at), { recursive: true });
      const st = fs.lstatSync(at, { throwIfNoEntry: false });
      if (st && !st.isSymbolicLink()) throw new Error(`${at} exists and is not a symlink — left untouched`);
      if (st) fs.unlinkSync(at);
      fs.symlinkSync(target, at);
    },
    show: `${UNINSTALL ? "remove link" : "link"} ${at} -> ${target}`,
  });
}

const ROOT_JSON = JSON.stringify(ROOT).slice(1, -1);

function writeTemplated(src, dest, label) {
  plan.push({
    label,
    run() {
      if (UNINSTALL) {
        if (fs.existsSync(dest)) fs.rmSync(dest, { force: true });
        return;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (fs.lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(dest);
      const rendered = fs.readFileSync(src, "utf8").replaceAll("__OPENADHD_ROOT__", ROOT_JSON);
      fs.writeFileSync(dest, rendered);
    },
    show: `${UNINSTALL ? "remove" : "write"} ${dest} (from ${path.relative(ROOT, src)})`,
  });
}

function skillsInto(dir, label) {
  for (const s of SKILLS) link(path.join(ROOT, "skills", s), path.join(dir, s), label);
}

function copyTree(srcDir, destDir, label) {
  // Real files/directories (not symlinks) so Go/IsRegular()-based plugin scanners (e.g. Antigravity)
  // discover every skill, agent, and rule reliably.
  plan.push({
    label,
    show: `${UNINSTALL ? "remove copied tree" : "copy dir"} ${destDir} <- ${path.relative(ROOT, srcDir)}`,
    run() {
      const st = fs.lstatSync(destDir, { throwIfNoEntry: false });
      if (st?.isSymbolicLink()) fs.unlinkSync(destDir);
      if (UNINSTALL) {
        if (fs.existsSync(destDir)) fs.rmSync(destDir, { recursive: true, force: true });
        return;
      }
      if (fs.existsSync(destDir)) fs.rmSync(destDir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(destDir), { recursive: true });
      fs.cpSync(srcDir, destDir, { recursive: true, force: true });
    },
  });
}

function installAntigravity() {
  const base = path.join(HOME, ".gemini", "config", "plugins", "open-adhd");
  const srcDir = path.join(ROOT, "adapters", "antigravity");
  writeTemplated(path.join(srcDir, "plugin.json"), path.join(base, "plugin.json"), "agy");
  writeTemplated(path.join(srcDir, "hooks.json"), path.join(base, "hooks.json"), "agy");
  writeTemplated(path.join(srcDir, "mcp_config.json"), path.join(base, "mcp_config.json"), "agy");
  copyTree(path.join(srcDir, "rules"), path.join(base, "rules"), "agy");
  copyTree(path.join(ROOT, "skills"), path.join(base, "skills"), "agy");
  copyTree(path.join(ROOT, "agents"), path.join(base, "agents"), "agy");
  if (UNINSTALL) {
    plan.push({
      label: "agy",
      show: `remove empty plugin dir ${base}`,
      run() {
        try { fs.rmdirSync(base); } catch {}
      },
    });
  }
}

function mergeCodexHooks() {
  const file = path.join(HOME, ".codex", "hooks.json");
  if (!fs.existsSync(path.join(HOME, ".codex"))) return;
  if (UNINSTALL && !fs.existsSync(file)) return;
  const ours = JSON.parse(
    fs.readFileSync(path.join(ROOT, "adapters", "codex", "hooks.json"), "utf8").replaceAll("__OPENADHD_ROOT__", ROOT_JSON),
  );
  plan.push({
    label: "codex",
    show: `${UNINSTALL ? "remove open-adhd entries from" : "merge open-adhd hooks into"} ${file} (backup ${file}.bak-openadhd-${stamp})`,
    run() {
      const cur = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { hooks: {} };
      if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-openadhd-${stamp}`);
      cur.hooks = cur.hooks || {};
      for (const ev of Object.keys(cur.hooks)) cur.hooks[ev] = cur.hooks[ev].filter((g) => !JSON.stringify(g).includes("/core/openadhd.mjs"));
      if (!UNINSTALL) for (const [ev, groups] of Object.entries(ours.hooks)) cur.hooks[ev] = [...(cur.hooks[ev] || []), ...groups];
      fs.writeFileSync(file, JSON.stringify(cur, null, 2) + "\n");
    },
  });
}

function runDoctor() {
  let ok = true;
  const report = (pass, label, detail = "") => {
    if (!pass) ok = false;
    console.log(`${pass ? "✅" : "❌"} ${label}${detail ? " — " + detail : ""}`);
  };
  const major = Number(process.versions.node.split(".")[0]);
  report(major >= 20, "Node.js >= 20", process.versions.node);

  // Check MCP live handshake
  try {
    const out = execFileSync(process.execPath, [path.join(ROOT, "core", "openadhd-mcp.mjs")], {
      input: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n" +
        JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n",
      encoding: "utf8",
      timeout: 5000,
    });
    const responses = out.trim().split("\n").map((l) => JSON.parse(l));
    const tools = responses[1]?.result?.tools?.map((t) => t.name) || [];
    report(["openadhd_state", "openadhd_act"].every((n) => tools.includes(n)), "open-adhd-mcp stdio handshake", `tools: ${tools.join(", ")}`);
  } catch (e) {
    report(false, "open-adhd-mcp stdio handshake", e.message);
  }

  if (want("cli")) {
    const cliBin = path.join(HOME, ".local", "bin", "open-adhd");
    const mcpBin = path.join(HOME, ".local", "bin", "open-adhd-mcp");
    report(fs.existsSync(cliBin), "CLI bin linked", cliBin);
    report(fs.existsSync(mcpBin), "MCP bin linked", mcpBin);
  }
  if (want("agy")) {
    const agyDir = path.join(HOME, ".gemini", "config", "plugins", "open-adhd");
    const req = ["plugin.json", "hooks.json", "mcp_config.json", "rules", "skills", "agents"];
    const missing = req.filter((f) => !fs.existsSync(path.join(agyDir, f)));
    let jsonOk = missing.length === 0;
    let detail = missing.length ? `missing: ${missing.join(", ")}` : agyDir;
    if (jsonOk) {
      for (const jf of ["plugin.json", "hooks.json", "mcp_config.json"]) {
        try {
          const raw = fs.readFileSync(path.join(agyDir, jf), "utf8");
          if (raw.includes("__OPENADHD_ROOT__")) { jsonOk = false; detail = `${jf} has unresolved placeholder`; break; }
          JSON.parse(raw);
        } catch (e) { jsonOk = false; detail = `${jf}: ${e.message}`; break; }
      }
    }
    report(jsonOk, "Antigravity plugin installed", detail);
  }
  process.exit(ok ? 0 : 1);
}

if (DOCTOR) runDoctor();

if (want("cli")) {
  link(path.join(ROOT, "core", "openadhd.mjs"), path.join(HOME, ".local", "bin", "open-adhd"), "cli");
  link(path.join(ROOT, "core", "openadhd-mcp.mjs"), path.join(HOME, ".local", "bin", "open-adhd-mcp"), "cli");
}
if (want("agy")) installAntigravity();
if (want("codex") || want("opencode") || want("pi")) skillsInto(path.join(HOME, ".agents", "skills"), "skills");
if (want("codex")) mergeCodexHooks();
if (want("opencode") && fs.existsSync(path.join(HOME, ".config", "opencode"))) {
  link(path.join(ROOT, "adapters", "opencode", "openadhd.js"), path.join(HOME, ".config", "opencode", "plugins", "openadhd.js"), "opencode");
}
if (want("pi")) {
  for (const base of [path.join(HOME, ".omp", "agent"), path.join(HOME, ".pi", "agent")]) {
    if (!fs.existsSync(base)) continue;
    link(path.join(ROOT, "adapters", "pi", "openadhd.ts"), path.join(base, "extensions", "openadhd.ts"), "pi");
  }
}

console.log(`open-adhd installer — ${APPLY ? (UNINSTALL ? "UNINSTALL" : "APPLY") : "DRY RUN (nothing changes; add --apply)"}\nsource: ${ROOT}\n`);
for (const p of plan) console.log(`  [${p.label}] ${p.show}`);
if (want("claude")) {
  console.log(`\n  [claude] Claude Code installs plugins itself. In Claude Code run:\n           /plugin marketplace add ${ROOT}\n           /plugin install open-adhd@open-adhd`);
}
if (want("codex")) console.log("  [codex] Codex asks you to trust new hooks on first run — review and accept them there.");
if (want("agy")) console.log("  [agy] Restart or reload Antigravity plugins after --apply so hooks.json and open-adhd-mcp load.");
if (!APPLY) process.exit(0);
let failed = 0;
for (const p of plan) { try { p.run(); } catch (e) { failed++; console.error(`  ✗ ${p.show}: ${e.message}`); } }
fs.chmodSync(path.join(ROOT, "core", "openadhd.mjs"), 0o755);
fs.chmodSync(path.join(ROOT, "core", "openadhd-mcp.mjs"), 0o755);
console.log(failed ? `\nDone with ${failed} problem(s).` : "\nDone.");
