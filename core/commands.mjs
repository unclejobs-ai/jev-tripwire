// Jev Tripwire · reading a tool call: shell/write/code tool names, destructive patterns, delete targets, write targets.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const SHELL_TOOLS = /^(bash|shell|powershell|monitor|exec|exec_command|run_terminal_cmd|terminal|run_command)$/i;
export const WRITE_TOOLS = /^(write|edit|multiedit|create|notebookedit|str_replace|str_replace_editor|write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content)$/i;
export const PATCH_TOOLS = /^(apply_patch|patch)$/i;
// Tools whose input is a script that may run shell commands through other tools (pi codemode, omp eval).
export const CODE_TOOLS = /^(codemode|eval)$/i;
export const DESTRUCTIVE = [
  { what: "rm -rf", re: /^\s*(sudo\s+)?rm\s+(-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*|-r\s+-f|-f\s+-r|--recursive\s+--force|--force\s+--recursive)\s+(.+)$/, target: (m) => m[3] },
  { what: "find -delete", re: /^\s*find\s+(\S+).*\s-delete\b/, target: (m) => m[1] },
  { what: "xargs rm", re: /\bxargs\b.*\brm\b/, target: () => "" },
  { what: "force push", re: /^\s*git\s+push\b(?!.*--force-with-lease)(?=.*(\s--force\b|\s-f\b|\s\+[\w./-]+|\s--mirror\b)).*$/, target: (m) => pushRefs(m[0]) },
  // --force-with-lease stays allowed on a feature branch, not on main or master.
  { what: "force push", re: /^\s*git\s+push\b(?=.*\s--force-with-lease\b)(?=.*\s(?:\S*:)?(?:refs\/heads\/)?(?:main|master)(?:\s|$)).*$/, target: (m) => pushRefs(m[0]) },
  { what: "delete remote branch", re: /^\s*git\s+push\b.*(\s--delete\b|\s-d\b|\s:[\w./-]+).*$/, target: (m) => pushRefs(m[0]) },
  { what: "git reset --hard", re: /^\s*git\s+reset\s+--hard\b(.*)$/, target: (m) => m[1] },
  { what: "git clean -f", re: /^\s*git\s+clean\s+-[a-zA-Z]*f/, target: () => "" },
  { what: "git branch -D", re: /^\s*git\s+branch\s+(-D|--delete\s+--force)\s+(.+)$/, target: (m) => m[2] },
  { what: "DB drop/truncate", re: /\b(drop\s+(table|database|schema)|truncate\s+table)\b/i, target: () => "" },
  { what: "DB reset", re: /^\s*((npx|bunx|pnpx)\s+)?supabase\s+db\s+reset\b/, target: () => "" },
  { what: "disk overwrite", re: /^\s*(sudo\s+)?dd\b(?=.*\bof=\/dev\/)/, target: () => "/dev" },
  { what: "infra destroy", re: /\b(terraform|tofu|pulumi)\s+destroy\b|\bkubectl\s+delete\s+(ns|namespace)\b/, target: () => "" },
];
function pushRefs(seg) { return seg.replace(/^\s*git\s+push\s*/, "").split(/\s+/).filter((x) => x && !x.startsWith("-")).join(" "); }
export const KILL_SWITCH_TOUCH = /(\.jev-tripwire\/off\b|JEV_TRIPWIRE_OFF\s*=\s*1)/;
const CONFIRM = /#\s*jev-tripwire:confirmed\s+(.+)$/;

export function segments(cmd) {
  const m = cmd.match(CONFIRM);
  const body = m ? cmd.slice(0, m.index) : cmd;
  return { confirmed: m ? m[1].trim() : "", parts: body.split(/\s*(?:&&|\|\||;|\||\n)\s*/).filter((x) => x.trim()) };
}
export function expandHome(p) { return p.replace(/^~(?=\/|$)/, os.homedir()).replace(/^\$HOME(?=\/|$)/, os.homedir()).replace(/^\$\{HOME\}(?=\/|$)/, os.homedir()); }
/**
 * Delete targets that are home, root, outside the project or unexpanded. `targets` is the target text (split at
 * whitespace, outer quotes dropped) or the literal words the shell reads from it. `apps`: an `rm -rf` target may be
 * one of the folders outside the project that confirmableOutside names.
 */
export function forbiddenTarget(targets, cwd, root, allowDot = false, apps = false) {
  const base = root || gitRoot(cwd) || cwd;
  const words = (Array.isArray(targets) ? targets : targets.split(/\s+/)).filter((t_) => t_ && !t_.startsWith("-"));
  for (const tok of Array.isArray(targets) ? words : words.map((t_) => t_.replace(/^["']|["']$/g, ""))) {
    if (allowDot && (tok === "." || tok === "./")) continue;
    if (/^(\/|~|\$HOME|\$\{HOME\}|\*|\.\.?\/?\*?)$/.test(tok)) return tok;
    if (/[$`]/.test(tok) && !/^\$(HOME|\{HOME\})\//.test(tok)) return tok;
    if (apps && !holdsBase(tok, base, cwd) && confirmableOutside(tok)) continue;
    const abs = path.resolve(cwd, expandHome(tok));
    if (abs === os.homedir() || abs === "/" || path.relative(base, abs).startsWith("..")) return tok;
  }
  return "";
}
// True when tok is or encloses the project or the working directory (as written or physical).
function holdsBase(tok, base, cwd) {
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  return [base, real(base), cwd, real(cwd)].some((b) => within(tok, b));
}
/**
 * The folders outside the project a confirmed `rm -rf` may name, each written as an absolute path: one app
 * bundle directly under /Applications (appBundle), a git-ignored folder in another git work tree (ignoredBuildDir),
 * one non-shared folder directly under the Hugging Face cache (hfSessionDir), or a regenerable item: one item in the
 * Trash, an item inside ~/Library/Caches, or a dependency or build folder under ~/Workspace (regenerable).
 */
export function confirmableOutside(written) {
  return !protectedTarget(written) && (appBundle(written) || ignoredBuildDir(written) || hfSessionDir(written) || regenerable(written));
}
/**
 * True for a path no confirmed `rm -rf` may name from outside the project (inside it, the marker is still needed): a
 * data store (pgdata, postgres/data, postgresql/data, convex_data, *.sqlite, *.sqlite3, *.db) or the ss-work core:
 * ~/ss-work itself, its rules, reports, infra and bin folders and anything in them, and under squads anything but an
 * item inside a lane's scratch folder (squads, a lane, a lane's scratch folder and a lane's other folders).
 */
export function protectedTarget(written) {
  const abs = String(written);
  if (/(^|\/)(pgdata|convex_data)\/?$|\/postgres(ql)?\/data\/?$|\.(sqlite3?|db)\/?$/i.test(abs)) return true;
  const h = os.homedir();
  let rh = h;
  try { rh = fs.realpathSync.native(h); } catch {}
  for (const ss of new Set([path.join(h, "ss-work"), path.join(rh, "ss-work")])) {
    if (!within(ss, abs)) continue;
    const rel = path.relative(ss, abs).split(path.sep);
    if (rel[0] === "" || ["rules", "reports", "infra", "bin"].includes(rel[0])) return true;
    if (rel[0] === "squads" && !(rel.length >= 4 && rel[2] === "scratch")) return true;
  }
  return false;
}
/**
 * The absolute path a delete target names when it is written as an absolute path that is already normal: no ".",
 * ".." or empty component and no trailing slash (which would follow a link swapped in before the delete runs), and no
 * character a shell or delete tool reads as anything but text. Else "". A ~/ path is not read: whether bash expands
 * the ~ (quoted or escaped it does not) and to what (HOME may be set again earlier in the command) the guard would
 * have to settle, so such a target stays refused.
 */
function literalAbs(written) {
  const abs = String(written);
  return path.isAbsolute(abs) && abs.length > 1 && path.normalize(abs) === abs && !abs.endsWith("/")
    && !/[\x00-\x1f\x7f*?[\]{}$`\\!^#~'"]/.test(abs.slice(1)) ? abs : "";
}
/** True when abs is a real directory, not a link, whose physical path is exactly abs (case included). */
function plainDir(abs) {
  try { return fs.lstatSync(abs).isDirectory() && fs.realpathSync.native(abs) === abs; } catch { return false; }
}
const within = (outer, inner) => { const r = path.relative(outer, inner); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };
// Most directories ignoredBuildDir walks looking for a .git inside; a bigger folder is not read (false).
export const IGNORED_WALK_MAX = 20000;
/** True when no directory at or under abs (links not followed, as rm does not follow them) holds an entry named .git (any case). */
function noGitInside(abs) {
  const todo = [abs];
  for (let seen = 0; todo.length; seen++) {
    if (seen >= IGNORED_WALK_MAX) return false;
    const dir = todo.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
    for (const e of entries) {
      if (e.name.toLowerCase() === ".git") return false;
      if (e.isDirectory()) todo.push(path.join(dir, e.name));
    }
  }
  return true;
}
/**
 * True when `written` names a build output of another git work tree (papercut #630: a Next cache in a sibling
 * worktree): a plain directory (plainDir) strictly inside a work tree that is not home or above it (as written or
 * physical), named below the work tree only with ASCII letters, digits, ".", "_" and "-" and no .git component (any
 * case), that git reports as ignored, with no tracked file in it (matched without case, as macOS folders are) and no
 * .git anywhere in it (no repository, worktree or submodule at any depth). Anything the guard cannot read is false.
 */
export function ignoredBuildDir(written) {
  const abs = literalAbs(written);
  if (!abs || !plainDir(abs)) return false;
  const top = gitRoot(path.dirname(abs));
  if (!top || top === abs || !within(top, abs)) return false;
  const h = os.homedir();
  try { if (within(top, h) || within(top, fs.realpathSync.native(h))) return false; } catch { return false; }
  const rel = path.relative(top, abs).split(path.sep);
  if (rel.some((p) => !/^[A-Za-z0-9._-]+$/.test(p) || p.toLowerCase() === ".git") || !noGitInside(abs)) return false;
  const run = (args) => execFileSync("git", ["-C", top, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  try {
    run(["check-ignore", "-q", "--", abs]);
    return run(["ls-files", "-z", "--", `:(icase,literal)${rel.join("/")}`]) === "";
  } catch { return false; }
}
// The Hugging Face cache and the folders in it that every session shares (downloads, tokens, library caches).
export const HF = { root: () => path.join(os.homedir(), ".cache", "huggingface") };
const HF_SHARED = new Set(["hub", "datasets", "modules", "xet", "assets", "accelerate", "transformers", "diffusers", "evaluate", "metrics", "token", "stored_tokens"]);
/**
 * True when `written` names one folder directly under the Hugging Face cache that is not a shared one (papercuts
 * #615, #633: an isolated model copy; which session made it is not checked): a plain name (letters, digits, ".", "_", "-"; no leading dot) that
 * is not one of the shared folders, a plain directory (plainDir) under a cache folder that is itself no link.
 */
export function hfSessionDir(written) {
  const abs = literalAbs(written);
  const root = HF.root();
  if (!abs || path.dirname(abs) !== root) return false;
  const name = path.basename(abs);
  if (!/^[\p{L}\p{N}_-][\p{L}\p{N}._-]*$/u.test(name) || HF_SHARED.has(name.toLowerCase())) return false;
  return plainDir(root) && plainDir(abs);
}
// Places outside any project that hold only what a tool regenerates or the user already threw away (retro-1214 row A:
// confirmed cleanup kept being refused). Tests point `home` at their own HOME; nothing else changes it.
export const REGEN = { home: () => os.homedir() };
// Folder names under ~/Workspace a confirmed delete may name, each with the manifest that must sit beside it. Not
// dist: it may hold hand-made work (a git-ignored one is ignoredBuildDir's).
const REGEN_BUILD = new Map([["node_modules", "package.json"], [".next", "package.json"], ["target", "Cargo.toml"]]);
// Folders directly in ~/Library/Caches that only a developer tool fills and refills (no Apple, app or credential cache).
const REGEN_CACHES = new Set(["homebrew", "pip", "go-build", "node-gyp", "electron", "electron-builder", "ms-playwright",
  "ms-playwright-go", "pnpm", "bun", "yarn", "uv", "pypoetry", "typescript", "cocoapods", "org.swift.swiftpm", "deno", "cypress", "puppeteer"]);
const regenCache = (name) => REGEN_CACHES.has(name.toLowerCase()) || /^swc-native-\d+$/.test(name);
// A plain name: letters, digits, ".", "_" and "-", no leading dot except where a caller allows one; nothing a shell
// or delete tool reads as a pattern, no space (a quoted space is not read back as one word everywhere).
const PLAIN_NAME = /^[\p{L}\p{N}_-][\p{L}\p{N}._-]*$/u;
/** True when abs is a real directory or file, not a link, whose physical path is exactly abs (no link above it either). */
function plainEntry(abs) {
  try { const s = fs.lstatSync(abs); return (s.isDirectory() || s.isFile()) && fs.realpathSync.native(abs) === abs; } catch { return false; }
}
/**
 * True when `written` is, as written (literalAbs), a regenerable item outside any project (retro-1214 row A):
 * - one item directly in ~/.Trash with a plain name (a file or folder, not a link);
 * - a developer-tool cache folder directly in ~/Library/Caches (REGEN_CACHES, swc-native-<n>) or an item at any
 *   depth in one, every name below Caches plain;
 * - a node_modules, .next or target folder strictly inside ~/Workspace whose parent holds its manifest (package.json;
 *   Cargo.toml for target), named below ~/Workspace only with ASCII letters, digits, ".", "_" and "-" and no .git
 *   component, with no .git at any depth in it (noGitInside, fail-closed) and, inside a git work tree, nothing tracked.
 * Each must be a plain entry (plainEntry: no link anywhere in the path, physical path exactly as written). Home, the
 * three roots themselves, links, ~/ paths and anything the guard cannot read are false. The physical check holds only
 * when nothing earlier in the same command can swap a parent folder for a link: callers grant this to a lone command.
 */
export function regenerable(written) {
  const abs = literalAbs(written);
  if (!abs) return false;
  const home = REGEN.home();
  const rel = (root) => (within(root, abs) && root !== abs ? path.relative(root, abs).split(path.sep) : null);
  const trash = rel(path.join(home, ".Trash"));
  if (trash) return trash.length === 1 && PLAIN_NAME.test(trash[0]) && plainEntry(abs);
  const caches = rel(path.join(home, "Library", "Caches"));
  if (caches) {
    return caches.every((p) => PLAIN_NAME.test(p)) && regenCache(caches[0]) && plainEntry(abs);
  }
  const ws = rel(path.join(home, "Workspace"));
  if (!ws || ws.length < 2) return false;
  const manifest = REGEN_BUILD.get(ws.at(-1));
  if (!manifest || ws.some((p) => !/^[A-Za-z0-9._-]+$/.test(p) || p.toLowerCase() === ".git") || !plainDir(abs)) return false;
  try { if (!fs.lstatSync(path.join(path.dirname(abs), manifest)).isFile()) return false; } catch { return false; }
  if (!noGitInside(abs)) return false;
  const top = gitRoot(path.dirname(abs));
  if (!top) return true;
  try {
    return execFileSync("git", ["-C", top, "ls-files", "-z", "--", `:(icase,literal)${path.relative(top, abs)}`],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }) === "";
  } catch { return false; }
}
// One place outside the project a confirmed delete may name: an app bundle directly under /Applications, on macOS
// only. Tests point `root` at a fixture folder and turn `on` on; nothing else changes it.
export const APPS = { root: "/Applications", on: process.platform === "darwin" };
const APPLE_ITEMS = new Set(["safari.app", "utilities"]);
/**
 * True when `written` is, as written, one non-Apple app bundle directly under APPS.root: `<root>/<name>.app` with no
 * trailing slash (which would follow a link swapped in before the delete runs) and a plain name (letters, digits,
 * spaces, ".", "_", "-"; no leading dot or space); a real directory, not a link, whose physical path (and the root's)
 * is exactly as written, case included; with a real Contents folder and Info.plist file naming a string bundle id
 * outside com.apple.*. Anything else, including a path or plist the guard cannot read, is false.
 */
export function appBundle(written) {
  if (!APPS.on) return false;
  const m = /^(.*)\/([^/]+)$/s.exec(String(written));
  if (!m || m[1] !== APPS.root) return false;
  const name = m[2];
  // Letters, digits, spaces, ".", "_" and "-" only: no character any shell or delete tool reads as a pattern
  // (bash extglob !(..), zsh ^ ~ #, rimraf --glob) or as anything but text.
  if (!/^[\p{L}\p{N}_-][\p{L}\p{N} ._-]*\.app$/u.test(name) || APPLE_ITEMS.has(name.toLowerCase())) return false;
  const abs = path.join(APPS.root, name);
  try {
    if (fs.realpathSync.native(APPS.root) !== APPS.root || !fs.lstatSync(abs).isDirectory() || fs.realpathSync.native(abs) !== abs) return false;
    const plist = path.join(abs, "Contents", "Info.plist");
    if (!fs.lstatSync(path.dirname(plist)).isDirectory() || !fs.lstatSync(plist).isFile()) return false;
    const id = bundleId(plist);
    return !!id && !/^com\.apple\./i.test(id);
  } catch { return false; }
}
/**
 * The string CFBundleIdentifier of an Info.plist, or "". On macOS plutil reads it (any plist format). Elsewhere (only
 * tests turn APPS on there) a plain XML plist with exactly one such key and no comment, CDATA or entity is read.
 */
function bundleId(plist) {
  if (process.platform === "darwin") {
    return execFileSync("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-expect", "string", "-o", "-", plist], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  }
  const text = fs.readFileSync(plist, "utf8");
  if (/<!--|<!\[CDATA\[|&/.test(text)) return "";
  const ids = [...text.matchAll(/<key>\s*CFBundleIdentifier\s*<\/key>\s*<string>([^<]*)<\/string>/g)];
  return ids.length === 1 && (text.match(/CFBundleIdentifier/g) || []).length === 1 ? ids[0][1].trim() : "";
}
export function gitRoot(cwd) {
  try { return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; } catch { return null; }
}
export function commandOf(input) {
  if (!input || typeof input !== "object") return "";
  const c = input.command ?? input.CommandLine ?? input.cmd ?? input.script;
  return Array.isArray(c) ? c.join(" ") : typeof c === "string" ? c : "";
}
// A `command` key with a string literal value: "…", '…' or `…`.
const CODE_COMMAND = /\bcommand["']?\s*:\s*("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`)/g;
const JS_ESCAPES = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0", "\n": "" };
/** The text of a JavaScript string literal; a template's `${…}` becomes `$JS`, a value the guard cannot read. */
function jsString(lit) {
  const body = lit[0] === "`" ? lit.slice(1, -1).replace(/\$\{[^}]*\}/g, "$JS") : lit.slice(1, -1);
  return body.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, e) =>
    /^[ux]/.test(e) && e.length > 1 ? String.fromCodePoint(parseInt(e.replace(/^u\{?|^x|\}$/g, ""), 16)) : e in JS_ESCAPES ? JS_ESCAPES[e] : e);
}
/**
 * The shell commands a codemode/eval script passes as a `command` string literal (`tools.bash({ command: "…" })`),
 * read from `code` and `cells[].code`, plus a plain `command` field (commandOf). Prose and strings for other tools are
 * not read; a command held in a variable is not seen.
 */
export function codeCommands(input) {
  if (!input || typeof input !== "object") return [];
  const codes = [input.code, ...(Array.isArray(input.cells) ? input.cells.map((c) => c?.code) : [])].filter((c) => typeof c === "string");
  return [commandOf(input), ...codes.flatMap((code) => [...code.matchAll(CODE_COMMAND)].map((m) => jsString(m[1])))].filter((c) => c.trim());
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
