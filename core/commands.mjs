// open-adhd core · reading a tool call: shell/write tool names, destructive and pull patterns, delete targets, write targets.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const SHELL_TOOLS = /^(bash|shell|powershell|monitor|exec|exec_command|run_terminal_cmd|terminal|run_command)$/i;
export const WRITE_TOOLS = /^(write|edit|multiedit|create|notebookedit|str_replace|str_replace_editor|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content)$/i;
export const PATCH_TOOLS = /^(apply_patch|patch)$/i;
export const DESTRUCTIVE = [
  { what: "rm -rf", re: /^\s*(sudo\s+)?rm\s+(-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*|-r\s+-f|-f\s+-r|--recursive\s+--force|--force\s+--recursive)\s+(.+)$/, target: (m) => m[3] },
  { what: "find -delete", re: /^\s*find\s+(\S+).*\s-delete\b/, target: (m) => m[1] },
  { what: "xargs rm", re: /\bxargs\b.*\brm\b/, target: () => "" },
  { what: "force push", re: /^\s*git\s+push\b(?!.*--force-with-lease)(?=.*(\s--force\b|\s-f\b|\s\+[\w./-]+|\s--mirror\b)).*$/, target: (m) => pushRefs(m[0]) },
  { what: "delete remote branch", re: /^\s*git\s+push\b.*(\s--delete\b|\s-d\b|\s:[\w./-]+).*$/, target: (m) => pushRefs(m[0]) },
  { what: "git reset --hard", re: /^\s*git\s+reset\s+--hard\b(.*)$/, target: (m) => m[1] },
  { what: "git clean -f", re: /^\s*git\s+clean\s+-[a-zA-Z]*f/, target: () => "" },
  { what: "git branch -D", re: /^\s*git\s+branch\s+(-D|--delete\s+--force)\s+(.+)$/, target: (m) => m[2] },
  { what: "DB drop/truncate", re: /\b(drop\s+(table|database|schema)|truncate\s+table)\b/i, target: () => "" },
  { what: "disk overwrite", re: /^\s*(sudo\s+)?dd\b(?=.*\bof=\/dev\/)/, target: () => "/dev" },
  { what: "infra destroy", re: /\b(terraform|tofu|pulumi)\s+destroy\b|\bkubectl\s+delete\s+(ns|namespace)\b/, target: () => "" },
];
function pushRefs(seg) { return seg.replace(/^\s*git\s+push\s*/, "").split(/\s+/).filter((x) => x && !x.startsWith("-")).join(" "); }
// A pull is the user wanting to start something new. Bare "잠깐" (wait), "새로 시작/만들어" (restart / make one),
// "let's try again" and a link next to a verb are everyday in-task wording, so they do not count on their own.
const PULL_PROMPT = /(끌린다|끌려|이거 (해볼까|써볼까|넣을까|도입)|새로 (만들까|만들어 ?볼까|시작할까|시작해 ?볼까)|설치해 ?(볼까|줘)|도입(해|할까)|let'?s try (?!(it |that |this )?again\b)|should (i|we) (try|add|use)\b|(found|check out|saw|discovered) (a|this|another) new (tool|app|skill|plugin|framework|library))/i;
// Text the user did not type as a request: harness notifications, sub-agent hand-backs, injected reminders, slash
// command echoes and command output. Such a prompt is never a pull.
const HARNESS_PROMPT = /\[SYSTEM NOTIFICATION\b|<task-notification>|<agent-message\b|\[Subagent hand-back\]|<system-reminder\b|<command-(name|message|args)>|<local-command-(stdout|stderr)>/i;
// open-adhd's own output (compass, notes, stop reminders) echoed back.
const OWN_OUTPUT = /^\s*(\[open-adhd\]|open-adhd\s*(—|:|·|상태)|이 요청은 새 것에 끌린 것일 수 있다|This prompt may be a new pull)/;
export const INSTALL_CMD = /\b(brew\s+(install|tap)|npm\s+(i|install)\s+-g|pnpm\s+add\s+-g|bun\s+add\s+-g|pipx?\s+install|cargo\s+install|gh\s+skill\s+install|claude\s+plugin\s+install|mas\s+install)\b/;
/** True when a typed request (isTypedRequest) looks like a pull toward something new; pasted blocks, code and quotes are not read. */
export function looksLikePull(prompt = "") {
  return isTypedRequest(prompt) && PULL_PROMPT.test(ownText(prompt));
}
// A brief for an agent: it opens by giving a role or pointing at a brief, or (over 300 characters) lists three or more
// numbered or bulleted items.
const BRIEF_OPENER = /^\s*(you are|you're|your (task|job|role|goal) is|act as|follow the brief|당신은|너는 [^\n]{0,40}(이다|야)[.\s])/i;
const LIST_ITEM = /^\s*(\d{1,2}[.)]|[-*•])\s+\S/gm;
/**
 * True when a prompt is something a person typed as a request: not harness text (notifications, hand-backs, reminders,
 * command echoes), not our own output, and not a document — a brief or report (two Markdown headings, or one in a
 * prompt over 200 characters; a role opener; three list items in a prompt over 300 characters) or any prompt over
 * 2000 characters.
 */
export function isTypedRequest(prompt = "") {
  const p = String(prompt ?? "");
  if (HARNESS_PROMPT.test(p) || OWN_OUTPUT.test(p) || BRIEF_OPENER.test(p)) return false;
  const headings = (p.match(/^#{1,6}\s/gm) || []).length;
  if (p.length > 300 && (ownText(p).match(LIST_ITEM) || []).length >= 3) return false;
  return !(p.length > 2000 || headings >= 2 || (headings && p.length > 200));
}
/** The part of a prompt the person wrote: pasted blocks, code fences and quoted lines are left out. */
export function ownText(prompt = "") {
  return String(prompt ?? "")
    .replace(/<pasted_content\b[\s\S]*?<\/pasted_content>/gi, "\n")
    .replace(/```[\s\S]*?(```|$)/g, "\n")
    .replace(/^\s*>.*$/gm, "");
}
export const KILL_SWITCH_TOUCH = /(\.openadhd\/off\b|OPENADHD_OFF\s*=\s*1)/;
const CONFIRM = /#\s*open-adhd:confirmed\s+(.+)$/;

export function segments(cmd) {
  const m = cmd.match(CONFIRM);
  const body = m ? cmd.slice(0, m.index) : cmd;
  return { confirmed: m ? m[1].trim() : "", parts: body.split(/\s*(?:&&|\|\||;|\||\n)\s*/).filter((x) => x.trim()) };
}
export function expandHome(p) { return p.replace(/^~(?=\/|$)/, os.homedir()).replace(/^\$HOME(?=\/|$)/, os.homedir()).replace(/^\$\{HOME\}(?=\/|$)/, os.homedir()); }
/**
 * Delete targets that are home, root, outside the project or unexpanded. `targets` is the target text (split at
 * whitespace, outer quotes dropped) or the literal words the shell reads from it.
 */
export function forbiddenTarget(targets, cwd, root, allowDot = false) {
  const base = root || gitRoot(cwd) || cwd;
  const words = (Array.isArray(targets) ? targets : targets.split(/\s+/)).filter((t_) => t_ && !t_.startsWith("-"));
  for (const tok of Array.isArray(targets) ? words : words.map((t_) => t_.replace(/^["']|["']$/g, ""))) {
    if (allowDot && (tok === "." || tok === "./")) continue;
    if (/^(\/|~|\$HOME|\$\{HOME\}|\*|\.\.?\/?\*?)$/.test(tok)) return tok;
    if (/[$`]/.test(tok) && !/^\$(HOME|\{HOME\})\//.test(tok)) return tok;
    if (appBundle(tok)) continue;
    const abs = path.resolve(cwd, expandHome(tok));
    if (abs === os.homedir() || abs === "/" || path.relative(base, abs).startsWith("..")) return tok;
  }
  return "";
}
// The one place outside the project a confirmed delete may name: an app bundle directly under /Applications, on
// macOS only. Tests point `root` at a fixture folder and turn `on` on; nothing else changes it.
export const APPS = { root: "/Applications", on: process.platform === "darwin" };
const APPLE_ITEMS = new Set(["Safari.app", "Utilities"]);
/**
 * True when `written` is, as written, one non-Apple app bundle directly under APPS.root: `<root>/<name>.app` (a
 * trailing slash allowed) with a plain name (no leading dot, glob, brace, variable or escape), a real directory that
 * is not a link (its physical path, and the root's, are as written), whose Contents/Info.plist names a bundle id
 * outside com.apple.*. Anything else, including a path or plist the guard cannot read, is false.
 */
export function appBundle(written) {
  if (!APPS.on) return false;
  const m = /^(.*)\/([^/]+)\/?$/.exec(String(written));
  if (!m || m[1] !== APPS.root) return false;
  const name = m[2];
  if (!/^[^.].*\.app$/s.test(name) || /[*?[\]{}$`\\\n]/.test(name) || APPLE_ITEMS.has(name)) return false;
  const abs = path.join(APPS.root, name);
  try {
    if (fs.realpathSync(APPS.root) !== APPS.root || !fs.lstatSync(abs).isDirectory() || fs.realpathSync(abs) !== abs) return false;
    const id = bundleId(path.join(abs, "Contents", "Info.plist"));
    return !!id && !/^com\.apple\./i.test(id);
  } catch { return false; }
}
/** CFBundleIdentifier of an XML Info.plist (a binary one is read with plutil on macOS), or "". */
function bundleId(plist) {
  const buf = fs.readFileSync(plist);
  if (buf.subarray(0, 6).toString("latin1") === "bplist") {
    if (process.platform !== "darwin") return "";
    return execFileSync("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", plist], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  }
  const ids = [...buf.toString("utf8").matchAll(/<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>([^<]*)<\/string>/g)];
  // Two answers (a nested dictionary) are not guessed between.
  return ids.length === 1 ? ids[0][1].trim() : "";
}
export function gitRoot(cwd) {
  try { return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; } catch { return null; }
}
export function commandOf(input) {
  if (!input || typeof input !== "object") return "";
  const c = input.command ?? input.CommandLine ?? input.cmd ?? input.script;
  return Array.isArray(c) ? c.join(" ") : typeof c === "string" ? c : "";
}
export function patchPaths(text) {
  const out = [];
  for (const m of String(text).matchAll(/^\*\*\* (Add|Update|Delete) File: (.+)$/gm)) out.push({ path: m[2].trim(), kind: m[1].toLowerCase() });
  for (const m of String(text).matchAll(/^\*\*\* Move to: (.+)$/gm)) out.push({ path: m[1].trim(), kind: "add" });
  for (const m of String(text).matchAll(/^\+\+\+ (?:b\/)?(.+)$/gm)) if (m[1] !== "/dev/null") out.push({ path: m[1].trim(), kind: "update" });
  for (const m of String(text).matchAll(/^\[([^\]\n]+)#[0-9A-Fa-f]{4}\]/gm)) out.push({ path: m[1].trim(), kind: "update" });
  return out;
}
export function writeTargets(tool, input) {
  if (!input || typeof input !== "object") return [];
  if (PATCH_TOOLS.test(tool)) return patchPaths(input.patchText ?? input.patch ?? input.input ?? input.command ?? "");
  if (tool === "edit" && typeof input.input === "string" && /^\[[^\]\n]+#[0-9A-Fa-f]{4}\]/m.test(input.input)) return patchPaths(input.input);
  if (WRITE_TOOLS.test(tool)) {
    const p = input.file_path ?? input.filePath ?? input.path ?? input.Path ?? input.target_file ?? input.TargetFile ?? input.notebook_path;
    return p ? [{ path: String(p), kind: "write" }] : [];
  }
  return [];
}
