// Jev Tripwire · kill switch, event log and per-session open blocks.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

export const VERSION = "0.7.0";

/**
 * True when a human switched the guard off: JEV_TRIPWIRE_OFF=1, ~/.jev-tripwire/off, or a .jev-tripwire/off file in
 * the working directory or any folder above it.
 */
export function isOff(cwd = process.cwd()) {
  if (process.env.JEV_TRIPWIRE_OFF === "1") return true;
  if (fs.existsSync(path.join(homeDir(), "off"))) return true;
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".jev-tripwire", "off"))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}
const appendJsonl = (file, obj) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + "\n");
};
const readJsonl = (file) => {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch {
    return [];
  }
};
export const ts = () => new Date().toISOString();

// Records and session state live in one home folder (~/.jev-tripwire), written in every repo. Every row names its
// repo (the git top level, else the folder, as a real path) and its session. Rows carry rule ids, hashes and targets,
// never command text.
export const homeDir = () => path.join(os.homedir(), ".jev-tripwire");
export const homeEvents = () => path.join(homeDir(), "events.jsonl");
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
function gitTop(cwd) {
  try { return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; } catch { return null; }
}
export const hash = (v) => crypto.createHash("sha256").update(String(v)).digest("hex").slice(0, 12);
/** Where a record goes: { cwd, session }, with the repo key worked out once, when first needed. */
export function scopeOf(cwd, session = "") {
  return { cwd: cwd || process.cwd(), session: String(session || "") };
}
export function repoOf(scope) {
  return (scope.repo ??= real(gitTop(scope.cwd) || scope.cwd));
}
export function logEvent(scope, ev) {
  try {
    if (isOff(scope.cwd)) return;
    appendJsonl(homeEvents(), { at: ts(), repo: repoOf(scope), ...(scope.session ? { session: scope.session } : {}), ...ev });
  } catch {}
}
/** Event rows of one repo (a real path) from the home log. */
export function readEvents(repo) {
  const r = real(repo);
  return readJsonl(homeEvents()).filter((row) => row.repo === r);
}
/** The state file of one session (or, with no session id, of the repo). */
function sessionFile(scope) {
  const key = scope.session ? (/^[A-Za-z0-9_-]{1,80}$/.test(scope.session) ? "s-" + scope.session : "h-" + hash(scope.session)) : "r-" + hash(repoOf(scope));
  return path.join(homeDir(), "sessions", key + ".json");
}
function readSession(scope) {
  try { return JSON.parse(fs.readFileSync(sessionFile(scope), "utf8")) || {}; } catch { return {}; }
}
/** Read, change and write one session's state (written whole through a rename, as sibling calls run at once). */
function updateSession(scope, fn) {
  try {
    const f = sessionFile(scope);
    const cur = readSession(scope);
    const before = JSON.stringify(cur);
    fn(cur);
    if (JSON.stringify(cur) === before) return;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cur));
    fs.renameSync(tmp, f);
  } catch {}
}

// ---------- block rows and their outcome rows ----------
// A block row gets an id and stays open in its session until a later guarded call of the same command settles it
// with an outcome row { rule: "outcome", of, fired, outcome }: "confirmed-rerun" (with the confirm marker) or
// "retried". Other calls in between leave it open.
const OPEN_MAX = 5;
export function fire(scope, kind, ev, key = "") {
  try {
    if (isOff(scope.cwd)) return;
    const id = crypto.randomBytes(6).toString("hex");
    logEvent(scope, { ...ev, id });
    updateSession(scope, (ses) => {
      ses.open = [...(Array.isArray(ses.open) ? ses.open : []), { id, kind, rule: ev.rule, key }].slice(-OPEN_MAX);
    });
  } catch {}
}
/** Settle the open rows of `kinds`: outcomeFor(item) returns an outcome, or "" to leave the item open. */
export function settle(scope, kinds, outcomeFor) {
  try {
    if (isOff(scope.cwd)) return;
    const done = [];
    updateSession(scope, (ses) => {
      if (!Array.isArray(ses.open) || !ses.open.length) return;
      ses.open = ses.open.filter((item) => {
        const outcome = kinds.includes(item.kind) ? outcomeFor(item) : "";
        if (outcome) done.push({ rule: "outcome", of: item.id, fired: item.rule, outcome });
        return !outcome;
      });
    });
    for (const row of done) logEvent(scope, row);
  } catch {}
}
