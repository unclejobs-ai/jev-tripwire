// open-adhd core · state files, logs, init. Split out of openadhd.mjs; the entry file re-exports everything here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolveLang } from "./i18n.mjs";

export const VERSION = "0.6.0";
export const DEFAULT_BUDGET = 1; // active build bets; more ideas wait in the queue
export const QUEUE_MAX = 2;
export const DEFAULT_BET_WEEKS = 2;
export const LESSON_BLOCK_MAX = 15;

// ---------- state ----------
export function findRoot(start = process.cwd()) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, ".openadhd", "state.json"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
export const kpath = (root, f) => path.join(root, ".openadhd", f);
export function load(root) {
  return JSON.parse(fs.readFileSync(kpath(root, "state.json"), "utf8"));
}
export function save(root, s) {
  fs.writeFileSync(kpath(root, "state.json"), JSON.stringify(s, null, 2) + "\n");
}
export function isOff(root) {
  if (process.env.OPENADHD_OFF === "1") return true;
  if (fs.existsSync(path.join(os.homedir(), ".openadhd", "off"))) return true;
  return !!root && fs.existsSync(kpath(root, "off"));
}
/**
 * Threads switched off for this user (OPENADHD_THREADS=0 or ~/.openadhd/threads-off): no capture, no last-thread line or
 * resume picker, no close-ask. Guards, parking, dropped recall and the CLI keep working.
 */
export function threadsOff() {
  if (process.env.OPENADHD_THREADS === "0") return true;
  return fs.existsSync(path.join(os.homedir(), ".openadhd", "threads-off"));
}
export const appendJsonl = (file, obj) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + "\n");
};
export const readJsonl = (file) => {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch {
    return [];
  }
};
export const ts = () => new Date().toISOString();
export const days = (ms) => ms / 86400000;

export function init(dir, { name, northStar = "" } = {}) {
  const root = path.resolve(dir);
  if (fs.existsSync(kpath(root, "state.json"))) return { root, created: false };
  fs.mkdirSync(kpath(root, "runtime"), { recursive: true });
  save(root, {
    version: 2,
    name: name || path.basename(root),
    northStar: { who: "", pain: "", promise: "", sentence: northStar },
    nonGoals: [],
    channel: "",
    budget: DEFAULT_BUDGET,
    bets: [],
    createdAt: ts(),
  });
  // NOT NOW lives in the home store (parked.mjs); an older notnow.md is read once and never written.
  const lang = resolveLang();
  for (const f of ["lessons.jsonl", "triage.jsonl"]) fs.writeFileSync(kpath(root, f), "");
  fs.writeFileSync(
    kpath(root, "refs.md"),
    lang === "ko"
      ? "# 레퍼런스 · 라이브러리 · 오픈소스\n\n| 이름 | 링크 | 왜 | 라이선스 | 최근 활동 | 확인한 날 |\n|---|---|---|---|---|---|\n"
      : "# References · Libraries · Open Source\n\n| Name | Link | Why | License | Recent Activity | Checked |\n|---|---|---|---|---|---|\n",
  );
  fs.writeFileSync(kpath(root, ".gitignore"), "runtime/\noff\n");
  return { root, created: true };
}


// ---------- git + runtime session helpers (events, counters, nudges, warning dedup) ----------
export function git(root, args) {
  try {
    return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 << 20 });
  } catch (e) {
    return e.stdout ? String(e.stdout) : "";
  }
}
export const lines = (s) => s.split("\n").filter(Boolean);
// Records and session state live in one home folder (~/.openadhd), so they are written in every repo, with no init.
// Every row names its repo (the open-adhd root, else the git top level, else the folder, all real paths) and its
// session. Rows carry rule ids, hashes and targets, never prompt or command text. Old rows in a root's
// .openadhd/runtime/events.jsonl are still read (readEvents); nothing writes there any more.
export const homeDir = () => path.join(os.homedir(), ".openadhd");
export const homeEvents = () => path.join(homeDir(), "events.jsonl");
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
function gitTop(cwd) {
  try { return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; } catch { return null; }
}
export const hash = (v) => crypto.createHash("sha256").update(String(v)).digest("hex").slice(0, 12);
/**
 * Where a record goes: { root, cwd, session }, with the repo key worked out once, when first needed. A root path
 * (or null) from a caller with no session (the CLI) is accepted too; its session is "".
 */
export function scopeOf(cwd, session = "") {
  const dir = cwd || process.cwd();
  return { root: findRoot(dir), cwd: dir, session: String(session || "") };
}
export const asScope = (x) => (x && typeof x === "object" ? x : { root: x || null, cwd: x || process.cwd(), session: "" });
export function repoOf(target) {
  const s = asScope(target);
  return (s.repo ??= real(s.root || gitTop(s.cwd) || s.cwd));
}
/**
 * True when the scope is a project: an open-adhd root, or a git work tree other than the home folder. The home folder
 * and plain folders (no root, no git) are not: nothing is captured there and no last thread is shown (owner 12-11:
 * a fresh pi in ~ showed a probe prompt as "last work").
 */
export function isProject(target) {
  const s = asScope(target);
  if (s.root) return true;
  const top = gitTop(s.cwd);
  return !!top && real(top) !== real(os.homedir());
}
export function logEvent(target, ev) {
  try {
    const s = asScope(target);
    if (isOff(s.root)) return;
    appendJsonl(homeEvents(), { at: ts(), repo: repoOf(s), ...(s.session ? { session: s.session } : {}), ...ev });
  } catch {}
}
/** Rows in the last `bytes` of a JSONL file (the first, cut line is dropped). */
function readJsonlTail(file, bytes) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    if (size <= bytes) return readJsonl(file);
    const buf = Buffer.alloc(bytes);
    fs.readSync(fd, buf, 0, bytes, size - bytes);
    return buf.toString("utf8").split("\n").slice(1).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}
/**
 * Event rows of a repo: the old ones in its .openadhd/runtime (if any), then the home rows for that repo. The home log
 * holds every repo, so hooks pass `tailBytes` to read only its recent end.
 */
export function readEvents(root, { tailBytes = 0 } = {}) {
  const repo = real(root);
  const home = tailBytes > 0 ? readJsonlTail(homeEvents(), tailBytes) : readJsonl(homeEvents());
  return [...readJsonl(kpath(root, path.join("runtime", "events.jsonl"))), ...home.filter((r) => r.repo === repo)];
}
/** The state file of one session (or, with no session id, of the repo). */
function sessionFile(target) {
  const s = asScope(target);
  const key = s.session ? (/^[A-Za-z0-9_-]{1,80}$/.test(s.session) ? "s-" + s.session : "h-" + hash(s.session)) : "r-" + hash(repoOf(s));
  return path.join(homeDir(), "sessions", key + ".json");
}
export function readSession(target) {
  try { return JSON.parse(fs.readFileSync(sessionFile(target), "utf8")) || {}; } catch { return {}; }
}
/** Read, change and write one session's state (written whole through a rename, as sibling calls run at once). */
export function updateSession(target, fn) {
  try {
    const f = sessionFile(target);
    const cur = readSession(target);
    const before = JSON.stringify(cur);
    fn(cur);
    if (JSON.stringify(cur) === before) return cur;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cur));
    fs.renameSync(tmp, f);
    return cur;
  } catch {
    return null;
  }
}
export function queueNudge(target, msg) {
  if (!msg) return;
  updateSession(target, (ses) => {
    const list = Array.isArray(ses.nudges) ? ses.nudges : [];
    if (!list.includes(msg)) list.push(msg);
    ses.nudges = list.slice(-3);
  });
}
export function drainNudges(target) {
  let out = [];
  updateSession(target, (ses) => {
    out = Array.isArray(ses.nudges) ? ses.nudges.filter(Boolean) : [];
    delete ses.nudges;
  });
  return out;
}
export function warnedRecently(target, key) {
  let recent = false;
  updateSession(target, (ses) => {
    const m = (ses.warned ??= {});
    if (m[key] && Date.now() - m[key] < 6 * 3600000) recent = true;
    else m[key] = Date.now();
  });
  return recent;
}

// ---------- fired rows and their outcome rows ----------
// A fired row (a block, a loop warning, a pull note) gets an id and stays open in its session until a later event in
// the same session settles it with an outcome row { rule: "outcome", of, fired, outcome }. Nothing else settles it.
//   block: a later guarded call of the same command — "confirmed-rerun" (with the confirm marker) or "retried";
//          other calls in between leave it open; the next prompt settles it "abandoned".
//   loop:  the next shell result — "repeated" (same command failed), "recovered" (same command ran), "changed".
//   pull:  "parked" (open-adhd park / notnow ran), "dropped" (open-adhd drop), "acted" (now / triage), else "ignored"
//          at the second prompt after it (the first is usually the answer to the note).
//   recall (a dropped idea named again): settled the same way as a pull.
const OPEN_MAX = 5;
export function fire(target, kind, ev, key = "") {
  try {
    const s = asScope(target);
    if (isOff(s.root)) return;
    const id = crypto.randomBytes(6).toString("hex");
    logEvent(s, { ...ev, id });
    updateSession(s, (ses) => {
      ses.open = [...(Array.isArray(ses.open) ? ses.open : []), { id, kind, rule: ev.rule, key }].slice(-OPEN_MAX);
    });
  } catch {}
}
/** Settle the open fired rows of `kinds`: outcomeFor(item) returns an outcome, or "" to leave the item open. */
export function settle(target, kinds, outcomeFor) {
  try {
    const s = asScope(target);
    if (isOff(s.root)) return;
    const done = [];
    updateSession(s, (ses) => {
      if (!Array.isArray(ses.open) || !ses.open.length) return;
      ses.open = ses.open.filter((item) => {
        const outcome = kinds.includes(item.kind) ? outcomeFor(item) : "";
        if (outcome) done.push({ rule: "outcome", of: item.id, fired: item.rule, outcome });
        return !outcome;
      });
    });
    for (const row of done) logEvent(s, row);
  } catch {}
}
