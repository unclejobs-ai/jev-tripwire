// jev-tripwire core · one heavy job per machine: detection, lock, and the queueing `heavy run` wrapper.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { t } from "./i18n.mjs";
import { ts } from "./state.mjs";

// The patterns of the original check; a running process that matches them still counts, so no block is lost.
export const LEGACY_HEAVY = [
  /\bghidra\b|analyzeHeadless|--provider\s+ghidra/i, /\bxcodebuild\b(?!.*-list)/, /\bcargo\s+build\b.*--release/,
  /\bdocker\s+(build|buildx\s+build|compose\s+up\s+--build)\b/, /\b(next|vite|turbo|nx)\s+build\b/,
  /\b(pnpm|npm|yarn|bun)\s+(run\s+)?(build|test:all|e2e)\b/, /\bplaywright\s+test\b(?!.*--grep)/,
  /\b(npm|pnpm)\s+(ci|install)\b/, /\bswift\s+build\b.*-c\s+release/,
];
export const HEAVY = [
  /\b(?:ghidra(?:Run)?|analyzeHeadless)(?=\s|$)/i,
  /\bxcodebuild(?=\s|$)(?!.*-list)/,
  /\bcargo\s+build\b.*--release/,
  /\bdocker\s+(build|buildx\s+build|compose\s+up\s+--build)\b/,
  /\b(next|vite|turbo|nx)\s+build\b/,
  /\b(pnpm|npm|yarn|bun)\s+(run\s+)?(build|test:all|e2e)\b/,
  /\bplaywright\s+test\b(?!.*--grep)/,
  /\b(npm|pnpm)\s+(ci|install)\b/,
  /\bswift\s+build\b.*-c\s+release/,
];

// Options that take a separate value, per launcher, so `node -r x next build` or `pnpm --filter web build` are seen.
const VALUE_FLAGS = {
  node: /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--title|--input-type|--env-file|--watch-path)$/,
  bun: /^(-r|--preload|--cwd|--env-file|--config|-c)$/,
  deno: /^(--config|-c|--import-map|--lock|--cert|--env-file)$/,
  npx: /^(-p|--package|-w|--workspace)$/,
  bunx: /^(-p|--package)$/,
  npm: /^(--prefix|-C|-w|--workspace|--userconfig|--cache)$/,
  pnpm: /^(--filter|-F|-C|--dir|--workspace|--reporter|--loglevel)$/,
  yarn: /^(--cwd|--mutex|--cache-folder|--modules-folder)$/,
};
// Wrappers skipped before the real command, with their short and long option flags that take a separate value.
export const WRAP_VALUE = {
  sudo: ["ugCDprtTURh", ["user", "group", "close-from", "chdir", "host", "prompt", "chroot", "role", "type", "command-timeout", "other-user"]],
  time: ["fo", ["format", "output"]],
  nice: ["n", ["adjustment"]],
  ionice: ["cnpPu", ["class", "classdata", "pid", "pgid", "uid"]],
  setsid: ["", []],
  stdbuf: ["ioe", ["input", "output", "error"]],
  caffeinate: ["tw", []],
  xargs: ["IJLnPsEdaRS", ["max-args", "max-procs", "delimiter", "arg-file", "max-chars", "process-slot-var"]],
  exec: ["a", []],
  env: ["uCS", ["unset", "chdir", "split-string"]],
  timeout: ["sk", ["signal", "kill-after"]],
  gtimeout: ["sk", ["signal", "kill-after"]],
  script: ["tFTEIOBo", ["log-io", "log-in", "log-out", "log-timing", "timing", "echo", "logging-format", "output-limit"]],
  nohup: ["", []],
  command: ["", []],
};
const WRAP_OPERAND = /^(g?timeout|script)$/;
const WRAP_ENV = /^(env|sudo)$/;
function shortTakesNext(v, short) {
  for (let k = 1; k < v.length; k++) {
    if (short.includes(v[k])) return k === v.length - 1;
  }
  return false;
}
/** Index of the first word after one leading wrapper (at `i`) and its options, assignments, and operand. */
export function skipWrapArgs(words, i, launcher) {
  const [short, long] = WRAP_VALUE[launcher];
  const allowEnv = WRAP_ENV.test(launcher);
  let j = i + 1;
  while (j < words.length) {
    const v = words[j];
    if (v === "--") { j++; break; }
    if (allowEnv && /^[A-Za-z_][A-Za-z0-9_]*=/.test(v)) { j++; continue; }
    if (!v.startsWith("-") || v === "-") break;
    if (v.startsWith("--")) {
      const name = v.slice(2);
      j += !name.includes("=") && long.includes(name) ? 2 : 1;
    } else {
      j += shortTakesNext(v, short) ? 2 : 1;
    }
  }
  if (WRAP_OPERAND.test(launcher) && j < words.length) j++;
  return j;
}
/** Index of the real command word after any consecutive leading wrappers. */
export function unwrapIndex(words) {
  let i = 0;
  while (i < words.length) {
    const launcher = path.posix.basename(words[i]);
    if (!Object.hasOwn(WRAP_VALUE, launcher)) break;
    const next = skipWrapArgs(words, i, launcher);
    if (next <= i) break;
    i = next;
  }
  return i;
}

/** True when a command (words with a `value`) is a heavy build or test run, also behind node/npx/package-manager flags. */
export function isHeavyCommand(args) {
  const words = args.map((a) => a.value);
  const names = words.map((w) => path.posix.basename(w));
  if (words.includes("--help")) return false;
  const heavyAt = (i, rest = words.slice(i + 1)) => HEAVY.some((re) => re.exec([names[i], ...rest].join(" "))?.index === 0);
  const skipFlags = (j, launcher) => {
    while (j < words.length && words[j].startsWith("-")) {
      if (words[j] === "--") return j + 1;
      j += VALUE_FLAGS[launcher]?.test(words[j]) ? 2 : 1;
    }
    return j;
  };
  let leading = true;
  for (let i = 0; i < names.length; i++) {
    const launcher = names[i];
    if (leading && Object.hasOwn(WRAP_VALUE, launcher)) {
      const next = skipWrapArgs(words, i, launcher);
      if (next <= i) return false;
      i = next - 1;
      continue;
    }
    leading = false;
    if (heavyAt(i)) return true;
    if (!(launcher in VALUE_FLAGS)) return false;
    let j = skipFlags(i + 1, launcher);
    if (/^(npm|pnpm|yarn|bun)$/.test(launcher)) {
      if (heavyAt(i, words.slice(j))) return true;
      if (launcher === "bun" && words[j] === "run" && words[j + 1] && /[/.]/.test(words[j + 1])) j = skipFlags(j + 1, launcher);
      else if (!/^(exec|dlx|x)$/.test(words[j])) return false;
      else j = skipFlags(j + 1, launcher === "npm" ? "npx" : launcher);
    } else if (launcher === "deno" && words[j] === "run") j = skipFlags(j + 1, launcher);
    if (!words[j]) return false;
    if (/^(node|bun|deno)$/.test(launcher) && words.slice(j + 1).some((w, k) =>
      /^--provider=ghidra$/i.test(w) || w === "--provider" && /^ghidra$/i.test(words[j + 2 + k]))) return true;
    i = j - 1;
  }
  return false;
}

export function heavyLockDir() { return path.join(os.homedir(), ".jev-tripwire", "heavy.lock.d"); }
const FORMAT = 2; // owner records written with a fixed ps locale and time zone
// A start time as ps prints it in that locale ("Mon Dec  7 07:22:50 2026"); nothing else is compared.
const START = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ( [1-9]|[12]\d|3[01]) ([01]\d|2[0-3]):[0-5]\d:[0-5]\d \d{4}$/;
/** Milliseconds one ps call may take before `deadline` (at most 5 s); 0 once it has passed. */
const budget = (deadline = Infinity) => Math.max(0, Math.floor(Math.min(5000, deadline - Date.now())));
/** Start time of a pid as ps prints it in a fixed locale and time zone. "" when ps says it is gone, null when ps cannot
 * run, does not answer before `deadline`, or prints another format. Every ps call is killed with SIGKILL at its time
 * limit, so a ps that ignores SIGTERM cannot outlive the deadline. */
export function procStart(pid, deadline) {
  const timeout = budget(deadline);
  if (!timeout) return null;
  try {
    const out = execFileSync("ps", ["-p", String(pid), "-o", "lstart="], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout, killSignal: "SIGKILL" }).trim();
    return START.test(out) ? out : null;
  } catch (e) {
    return e && e.status === 1 && !String(e.stdout || "").trim() ? "" : null;
  }
}
/** false only when the kernel says the pid does not exist. */
function pidAlive(pid) {
  if (!Number.isInteger(Number(pid)) || Number(pid) <= 0) return false;
  try { process.kill(Number(pid), 0); return true; } catch (e) { return e.code !== "ESRCH"; }
}
/**
 * A recorded process is live unless it is certainly gone: no such pid, or (new records only) two valid start times
 * that differ. A record whose start could not be read when it was written never loses a live pid.
 */
function recordLive(pid, start, format, deadline) {
  if (!pid || !pidAlive(pid)) return false;
  if (format !== FORMAT) return true; // older record: its start string used another locale/time zone; never reap a live pid
  if (typeof start !== "string" || !start) return true;
  const now = procStart(pid, deadline);
  if (now === null || now === "") return true; // cannot check, or ps disagrees with kill(0): treat as live
  return now === start;
}

const LOCK_GRACE_MS = 5000;
const OWNER = "owner.json";
const OWNER_TMP = ".owner.tmp";
const attempt = (fn) => { try { return fn(); } catch { return undefined; } };
function writeOwner(dir, info) {
  const tmp = path.join(dir, OWNER_TMP);
  fs.writeFileSync(tmp, JSON.stringify(info));
  fs.renameSync(tmp, path.join(dir, OWNER));
}
function readOwner(dir) {
  return attempt(() => JSON.parse(fs.readFileSync(path.join(dir, OWNER), "utf8")));
}
function removeEmpty(dir) { attempt(() => fs.rmdirSync(dir)); }
/** Removes the owner record (and only in this job's own staging directory, its temp file), then dir if empty. */
function cleanGeneration(dir, files = [OWNER]) {
  for (const file of files) attempt(() => fs.unlinkSync(path.join(dir, file)));
  removeEmpty(dir);
}
function releaseHeavy(dir, generation) {
  // Never rename the reusable lock path. A delayed stale reaper can only move
  // the unique generation it observed, and rmdir cannot remove a new, nonempty lock.
  const stale = `${dir}.stale-${randomUUID()}`;
  const source = path.join(dir, generation || OWNER);
  if (!attempt(() => { fs.renameSync(source, stale); return true; })) return;
  removeEmpty(dir);
  if (generation) cleanGeneration(stale);
  else attempt(() => fs.unlinkSync(stale)); // Legacy metadata uses a different path from every new generation.
}
const GENERATION = /^run-[a-f0-9-]{36}$/;
/** A lock the guard did not write, or cannot read: never cleaned up, and no heavy job may start while it is there. */
const UNREADABLE = { pid: 0, cmd: "", at: "unavailable", unavailable: true, lockUnreadable: true };
const lstat = (p) => attempt(() => fs.lstatSync(p));
/**
 * True when every entry of dir is a name this module writes, of the type it writes (read without following links):
 * generation directories (only where `generations` is true) and owner.json / .owner.tmp files.
 */
function ownedEntries(dir, entries, generations) {
  return entries.every((name) => {
    const st = lstat(path.join(dir, name));
    if (generations && GENERATION.test(name)) return !!st?.isDirectory();
    // A leftover .owner.tmp cannot be told apart from a file jev-tripwire did not write: it holds the lock.
    return name === OWNER && !!st?.isFile();
  });
}
// The fields heavyRun writes in an owner record, with their types; pid (and childPid when present) is a positive integer.
const OWNER_FIELDS = {
  pid: ["number"], start: ["string", "null"], format: ["number"], cmd: ["string"], at: ["string"], childPid: ["number"], childStart: ["string", "null"],
};
const positive = (v) => Number.isInteger(v) && v > 0;
/** True for a record of the shape heavyRun writes: pid, start, cmd and at (old layout); format 2 with start times in
 * the fixed ps format (or unread), childPid only with childStart; no other own field, each of its type. */
function validOwner(info) {
  if (!info || typeof info !== "object" || Array.isArray(info) || !positive(info.pid)) return false;
  const has = (key) => Object.hasOwn(info, key);
  if (!["start", "cmd", "at"].every(has) || has("childPid") !== has("childStart") || (has("childPid") && !positive(info.childPid))) return false;
  const comparable = (s) => s === null || s === undefined || s === "" || (typeof s === "string" && START.test(s));
  if (has("format") ? info.format !== FORMAT || !comparable(info.start) || !comparable(info.childStart) : has("childPid")) return false;
  return Object.entries(info).every(([key, v]) => Object.hasOwn(OWNER_FIELDS, key) && OWNER_FIELDS[key].includes(v === null ? "null" : typeof v));
}
/**
 * The lock as found: null when there is none, UNREADABLE when anything in it is not what heavyRun writes, else
 * { generation, location, info, entries }. ~/.jev-tripwire and the lock must be real directories: a link is never followed.
 */
function inspect(dir) {
  for (const p of [path.dirname(dir), dir]) {
    let st;
    try { st = fs.lstatSync(p); } catch (e) { return e.code === "ENOENT" ? null : UNREADABLE; }
    if (!st.isDirectory()) return UNREADABLE;
  }
  const entries = attempt(() => fs.readdirSync(dir));
  if (!entries || !ownedEntries(dir, entries, true)) return UNREADABLE;
  // Exactly one generation, and never one beside an owner record of the old layout; anything else is held.
  const generations = entries.filter((name) => GENERATION.test(name));
  if (generations.length > 1 || (generations.length && entries.includes(OWNER))) return UNREADABLE;
  const generation = generations[0];
  if (generation) {
    const inner = attempt(() => fs.readdirSync(path.join(dir, generation)));
    if (!inner || !ownedEntries(path.join(dir, generation), inner, false)) return UNREADABLE;
  }
  const location = generation ? path.join(dir, generation) : dir;
  const info = readOwner(location);
  // An owner record that cannot be read, or that is not of the shape heavyRun writes, is not guessed at: the lock stays held.
  if (lstat(path.join(location, OWNER)) && !validOwner(info)) return UNREADABLE;
  return { generation, location, info, entries };
}
/** The live owner of the lock (UNREADABLE when it cannot be read), after recovering a stale one. ps answers before `deadline`. */
export function liveHeavy(deadline) {
  const dir = heavyLockDir();
  const lock = inspect(dir);
  if (!lock || lock === UNREADABLE) return lock;
  const { generation, location, info, entries } = lock;
  if (info?.pid && recordLive(info.pid, info.start, info.format, deadline)) return info;
  if (info?.childPid && recordLive(info.childPid, info.childStart, info.format, deadline)) return { ...info, pid: info.childPid };
  const age = Date.now() - (lstat(location)?.mtimeMs ?? Date.now());
  if (info?.pid || age >= LOCK_GRACE_MS) {
    if (generation || entries.includes(OWNER)) releaseHeavy(dir, generation);
    else removeEmpty(dir); // no owner record: only past the grace period
    // A recovery that failed (or a lock taken again meanwhile) leaves the lock there: it stays held.
    try { fs.lstatSync(dir); return UNREADABLE; } catch (e) { return e.code === "ENOENT" ? null : UNREADABLE; }
  }
  return null;
}
/** The live owner of the heavy lock, or null (an unreadable lock counts as held). */
export function lockedHeavy(deadline) {
  const lock = liveHeavy(deadline);
  return lock ? { pid: lock.pid, cmd: lock.cmd, at: lock.at, ...(lock.lockUnreadable && { unavailable: true, lockUnreadable: true }) } : null;
}
/**
 * The lock owner, or else a process whose command line matches the original heavy patterns. The process scan reads
 * argv text, so an agent whose prompt mentions a build also matches; it is kept only for the original patterns.
 * When ps fails or does not answer before `deadline`, a running job cannot be ruled out: { unavailable: true }.
 */
export function runningHeavy(selfPid = process.pid, deadline) {
  const lock = lockedHeavy(deadline);
  if (lock) return lock;
  let ps;
  try {
    const timeout = budget(deadline);
    if (!timeout) throw new Error("no time left");
    ps = execFileSync("ps", ["-Ao", "pid=,ppid=,command="], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 << 20, timeout, killSignal: "SIGKILL" });
  } catch {
    return { pid: 0, cmd: "", at: "unavailable", unavailable: true };
  }
  for (const l of ps.split("\n")) {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (!m || Number(m[1]) === selfPid || Number(m[2]) === selfPid) continue;
    if (/(jev-tripwire|tripwire\.mjs)\s+hook/.test(m[3])) continue;
    if (LEGACY_HEAVY.some((re) => re.test(m[3]))) return { pid: Number(m[1]), cmd: m[3].slice(0, 200), at: "running" };
  }
  return null;
}

export async function heavyRun(argv, waitSec = 3600) {
  const dir = heavyLockDir();
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const deadline = Date.now() + waitSec * 1000;
  let told = false;
  const generation = `run-${randomUUID()}`;
  const location = path.join(dir, generation);
  const info = { pid: process.pid, start: procStart(process.pid), format: FORMAT, cmd: argv.join(" "), at: ts() };
  for (;;) {
    const live = liveHeavy();
    if (!live && !lstat(dir)) {
      const staging = fs.mkdtempSync(`${dir}.new-`);
      const staged = path.join(staging, generation);
      try {
        fs.mkdirSync(staged);
        writeOwner(staged, info);
        fs.renameSync(staging, dir); // A nonempty destination fails; ownership is published together with metadata.
        break;
      } catch (e) {
        if (e.code !== "ENOTEMPTY" && e.code !== "EEXIST") throw e;
      } finally {
        cleanGeneration(staged, [OWNER, OWNER_TMP]);
        removeEmpty(staging);
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) { console.error(t("heavyTimeout")); return 75; }
    if (!told) { console.error(t("heavyQueued", { owner: live?.lockUnreadable ? dir : live ? `pid ${live.pid} ${live.cmd}` : "other job" })); told = true; }
    await sleep(Math.min(remaining, 1000));
  }
  try {
    const child = spawn(argv[0], argv.slice(1), { stdio: "inherit" });
    const finished = new Promise((resolve) => {
      child.once("error", () => resolve(1));
      child.once("exit", (code) => resolve(code ?? 1));
    });
    let status;
    try {
      if (child.pid) {
        writeOwner(location, { ...info, childPid: child.pid, childStart: procStart(child.pid) });
      }
    } finally { status = await finished; }
    return status;
  } catch {
    return 1;
  } finally {
    // Released only when the lock still holds nothing but this job's own record; anything else stays, and holds the lock.
    const lock = inspect(dir);
    if (lock?.generation === generation && lock.info?.pid === info.pid && lock.info.start === info.start) releaseHeavy(dir, generation);
  }
}
