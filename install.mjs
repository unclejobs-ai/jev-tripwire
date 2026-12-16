#!/usr/bin/env node
// Jev Tripwire installer. Default is a dry run that prints the plan; nothing changes until --apply.
// Usage: node install.mjs [--apply] [--only cli,agy,claude,codex,opencode,pi] [--uninstall] [--doctor]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
      const rendered = fs.readFileSync(src, "utf8").replaceAll("__JEV_TRIPWIRE_ROOT__", ROOT_JSON);
      fs.writeFileSync(dest, rendered);
    },
    show: `${UNINSTALL ? "remove" : "write"} ${dest} (from ${path.relative(ROOT, src)})`,
  });
}

function installAntigravity() {
  const base = path.join(HOME, ".gemini", "config", "plugins", "jev-tripwire");
  const srcDir = path.join(ROOT, "adapters", "antigravity");
  writeTemplated(path.join(srcDir, "plugin.json"), path.join(base, "plugin.json"), "agy");
  writeTemplated(path.join(srcDir, "hooks.json"), path.join(base, "hooks.json"), "agy");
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
    fs.readFileSync(path.join(ROOT, "adapters", "codex", "hooks.json"), "utf8").replaceAll("__JEV_TRIPWIRE_ROOT__", ROOT_JSON),
  );
  plan.push({
    label: "codex",
    show: `${UNINSTALL ? "remove jev-tripwire entries from" : "merge jev-tripwire hooks into"} ${file} (backup ${file}.bak-jev-tripwire-${stamp})`,
    run() {
      const cur = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { hooks: {} };
      if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak-jev-tripwire-${stamp}`);
      cur.hooks = cur.hooks || {};
      for (const ev of Object.keys(cur.hooks)) cur.hooks[ev] = cur.hooks[ev].filter((g) => !JSON.stringify(g).includes("/core/tripwire.mjs"));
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
  if (want("cli")) {
    const cliBin = path.join(HOME, ".local", "bin", "jev-tripwire");
    report(fs.existsSync(cliBin), "CLI bin linked", cliBin);
  }
  if (want("agy")) {
    const agyDir = path.join(HOME, ".gemini", "config", "plugins", "jev-tripwire");
    const req = ["plugin.json", "hooks.json"];
    const missing = req.filter((f) => !fs.existsSync(path.join(agyDir, f)));
    let jsonOk = missing.length === 0;
    let detail = missing.length ? `missing: ${missing.join(", ")}` : agyDir;
    if (jsonOk) {
      for (const jf of req) {
        try {
          const raw = fs.readFileSync(path.join(agyDir, jf), "utf8");
          if (raw.includes("__JEV_TRIPWIRE_ROOT__")) { jsonOk = false; detail = `${jf} has unresolved placeholder`; break; }
          JSON.parse(raw);
        } catch (e) { jsonOk = false; detail = `${jf}: ${e.message}`; break; }
      }
    }
    report(jsonOk, "Antigravity plugin installed", detail);
  }
  process.exit(ok ? 0 : 1);
}

if (DOCTOR) runDoctor();

if (want("cli")) link(path.join(ROOT, "core", "tripwire.mjs"), path.join(HOME, ".local", "bin", "jev-tripwire"), "cli");
if (want("agy")) installAntigravity();
if (want("codex")) mergeCodexHooks();
if (want("opencode") && fs.existsSync(path.join(HOME, ".config", "opencode"))) {
  link(path.join(ROOT, "adapters", "opencode", "jev-tripwire.js"), path.join(HOME, ".config", "opencode", "plugins", "jev-tripwire.js"), "opencode");
}
if (want("pi")) {
  for (const base of [path.join(HOME, ".omp", "agent"), path.join(HOME, ".pi", "agent")]) {
    if (!fs.existsSync(base)) continue;
    link(path.join(ROOT, "adapters", "pi", "jev-tripwire.ts"), path.join(base, "extensions", "jev-tripwire.ts"), "pi");
  }
}

console.log(`jev-tripwire installer — ${APPLY ? (UNINSTALL ? "UNINSTALL" : "APPLY") : "DRY RUN (nothing changes; add --apply)"}\nsource: ${ROOT}\n`);
for (const p of plan) console.log(`  [${p.label}] ${p.show}`);
if (want("claude")) {
  console.log(`\n  [claude] Claude Code installs plugins itself. In Claude Code run:\n           /plugin marketplace add ${ROOT}\n           /plugin install jev-tripwire@jev-tripwire`);
}
if (want("codex")) console.log("  [codex] Codex asks you to trust new hooks on first run — review and accept them there.");
if (want("agy")) console.log("  [agy] Restart or reload Antigravity plugins after --apply so hooks.json loads.");
if (!APPLY) process.exit(0);
let failed = 0;
for (const p of plan) { try { p.run(); } catch (e) { failed++; console.error(`  ✗ ${p.show}: ${e.message}`); } }
fs.chmodSync(path.join(ROOT, "core", "tripwire.mjs"), 0o755);
console.log(failed ? `\nDone with ${failed} problem(s).` : "\nDone.");
