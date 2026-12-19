// jev-tripwire core · shell command guard. Two parts:
// 1. `legacyCheck` is the original text check. Whatever it blocks stays blocked, with three exceptions: a command that
//    only mentions the kill switch (switchMentionOnly) is not blocked for the mention (`detect` still reads it); for
//    bash, a delete target is read as the literal words the shell reads (quoted or escaped spaces), for the forbidden
//    check and the marker match; and a confirmed `rm -rf` may name one of the folders outside the project that
//    commands.mjs confirmableOutside names (an app bundle under /Applications on macOS, a git-ignored folder of
//    another work tree, a non-shared folder in the Hugging Face cache, a Trash or cache item, a Workspace build folder).
// 2. `detect` adds what the text check misses: quoting, wrappers, interpreters, xargs/find -exec, cd, ~user.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DESTRUCTIVE, KILL_SWITCH_TOUCH, segments, forbiddenTarget, gitRoot, confirmableOutside } from "./commands.mjs";
import { lex, decodeEscapes, ansiC, afterLeaders } from "./shell.mjs";
import { WRAP_VALUE, skipWrapArgs, unwrapIndex } from "./heavy.mjs";

/**
 * The original (text-based) shell check. Returns null or { rule, what, target }. `read` is the bash reading of the
 * command (a function, as in policy.mjs); without it (PowerShell) any text naming the kill switch blocks.
 */
export function legacyCheck(cmd, cwd, root, read = null) {
  if (KILL_SWITCH_TOUCH.test(cmd) && !(read && mentionOnly(read))) return { rule: "killswitch" };
  const { confirmed, parts } = segments(cmd);
  let textOnlyMention;
  for (const seg of parts) {
    const hit = DESTRUCTIVE.map((d) => ({ d, m: seg.match(d.re) })).find((x) => x.m);
    if (!hit) continue;
    // Words of an irreversible command that a printing command only holds as text are not that command.
    if (FROM_START.includes(hit.d) && (textOnlyMention ??= destructiveMentionOnly(read))) continue;
    const target = (hit.d.target(hit.m) || "").trim();
    // A target the shell reads as plain literal words (quoted or escaped spaces) is checked word by word.
    // PowerShell (no bash reading) keeps the text reading.
    const words = read ? literalWords(target) : null;
    if (/^rm|find/.test(hit.d.what) || hit.d.what === "xargs rm") {
      // An outside folder may be named only by a lone command (nothing earlier in the call can swap a parent for a link).
      const lone = parts.length === 1 && !/[`<>]|\$\(/.test(cmd.replace(/#\s*jev-tripwire:confirmed.*$/, ""));
      const bad = target ? forbiddenTarget(words || target, cwd, root, hit.d.what === "find -delete", hit.d.what === "rm -rf" && lone) : "";
      if (bad) return { rule: "forbidden-delete", target: bad };
    }
    const marks = confirmed && words?.length ? markerWords(confirmed) : null;
    const ok = confirmed && (target ? target.split(/\s+/).filter((x) => x && !x.startsWith("-")).every((x) => confirmed.includes(x.replace(/^["']|["']$/g, "")))
      || !!marks && words.every((x) => marks.has(norm(x))) : confirmed.length >= 3);
    if (!ok) return { rule: "irreversible", what: hit.d.what, target };
  }
  return null;
}

// ---------- kill switch: a mention is not a write ----------

// The switch file, its env variable, or the .jev-tripwire folder itself (`cd .jev-tripwire && touch off` names it too).
const NAMES_SWITCH = /\.jev-tripwire\/+off\b|JEV_TRIPWIRE_OFF|\.jev-tripwire\/*(["']|$)/;
// Commands that change what a later command name means or runs (alias cat=touch, PATH, functions): with one of these
// anywhere in the line, nothing is lifted.
const SHELL_STATE = new Set(["alias", "unalias", "function", "hash", "enable", "export", "set", "shopt", "source", ".", "eval", "exec", "declare", "typeset", "local", "readonly", "builtin", "command", "trap"]);
// Commands that only read their arguments or print them; a mention in their words is text, not a write.
const MENTION_HEADS = new Set(["grep", "egrep", "fgrep", "rg", "cat", "head", "tail", "wc", "ls", "stat", "file", "test", "[", "echo", "printf", "diff", "cmp"]);
const GIT_MENTION = new Set(["commit", "log", "show", "diff", "grep", "status", "blame", "add"]);
const GH_MENTION = { pr: new Set(["create", "edit", "comment", "view", "list"]), issue: new Set(["create", "edit", "comment", "view", "list"]) };
// Options of those commands that run a program or write a file: a short bundle with O (git grep -O), or a long option
// that is a prefix of one of these (git and rg take unambiguous prefixes such as --open or --out).
const RISKY_LONG = ["open-files-in-pager", "output", "ext-diff", "pre", "pager"];
const runsOrWrites = (v) => /^-[A-Za-z]*O/.test(v) || (/^--[^=]/.test(v) && RISKY_LONG.some((r) => r.startsWith(v.slice(2).split("=")[0])));
// What a mention may be piped into: filters that only print (sort -o and prefixes of --output are refused below).
// Not uniq: its second operand is an output file.
const PRINT_FILTERS = new Set(["grep", "egrep", "fgrep", "rg", "head", "tail", "wc", "sort", "cut", "tr", "cat", "nl", "column"]);
const filterWrites = (v) => runsOrWrites(v) || /^-[A-Za-z]*o/.test(v);
/** An output redirection to anything but /dev/null or another descriptor (`2>&1`). */
const writesOut = (c) => c.redirs.some((r) => />/.test(r.op) && !/^(\/dev\/null|\d)$/.test(r.target?.value ?? ""));

/** True when a simple command may carry the kill-switch name as text: a reading or printing command, git or gh. */
function mentionHead(values) {
  // The bare name only: ./cat or /tmp/x/cat may be anything.
  const name = values[0] || "";
  if (name.includes("/") || values.some(runsOrWrites)) return false;
  if (MENTION_HEADS.has(name)) return true;
  if (name === "git") {
    let i = 1;
    while (values[i] === "-C" || values[i] === "--no-pager") i += values[i] === "-C" ? 2 : 1;
    return GIT_MENTION.has(values[i]);
  }
  if (name === "gh") return !!GH_MENTION[values[1]]?.has(values[2]);
  return false;
}
/**
 * True when the command names the kill switch only as text. It must read as a plain list of simple commands (nothing
 * the reader marks unknown or incomplete: no wrapper, subshell, substitution, variable or keyword) with no assignment
 * and no command that changes later commands (alias, export, eval …). No redirection may name the switch, and every
 * command whose words, heredoc or here-string name it (or the .jev-tripwire folder) must be a reading or printing command,
 * a git message or read subcommand, or a gh pr/issue text command, called by its bare name, whose output goes nowhere
 * but the screen or a pipe of printing filters (so the name cannot be written into a file or run).
 */
export function switchMentionOnly(lx) {
  return textOnly(lx, (text) => NAMES_SWITCH.test(text));
}
/**
 * The shared reading of switchMentionOnly and destructiveTextOnly: true when the command reads as a plain list and
 * every simple command whose words, heredoc or here-string satisfy `named(text)` only prints or reads them (see
 * switchMentionOnly for the exact conditions).
 */
function textOnly(lx, named, { docs = false } = {}) {
  if (docs ? !lx.bare : lx.unknown) return false;
  if (lx.incomplete) return false;
  const cmds = lx.cmds;
  for (let i = 0; i < cmds.length; i++) {
    const c = cmds[i];
    const values = c.words.map((w) => w.value);
    if (c.header || c.subs?.length || c.words.some((w) => w.subs?.length || w.dyn)) return false;
    if (c.assigns.length || SHELL_STATE.has(values[0])) return false;
    if (c.redirs.some((r) => NAMES_SWITCH.test(r.target?.value ?? ""))) return false;
    const isNamed = c.words.some((w) => named(w.value) || named(w.raw ?? ""))
      || c.docs.some((d) => named(String(d.body ?? ""))) || c.strings.some((s) => named(`${s.value} ${s.raw}`));
    if (!isNamed) continue;
    if (!mentionHead(values) || writesOut(c)) return false;
    for (let j = i + 1; cmds[j - 1].piped && j < cmds.length; j++) {
      const next = cmds[j].words.map((w) => w.value);
      if (!PRINT_FILTERS.has(next[0] || "") || next.some(filterWrites) || writesOut(cmds[j])) return false;
    }
  }
  return true;
}
// The original patterns that read a command from the start of a part (rm, find, git push/reset/clean/branch, dd). Text
// split at ; && || | and newlines can start such a part inside a quoted string; the others (xargs rm, DB drop, infra
// destroy) match anywhere, so a quote cannot be told from a command and their blocks always stand.
const FROM_START = DESTRUCTIVE.filter((d) => d.re.source.startsWith("^"));
/** True when the text, split like the original check splits, has a part that starts with such a command. */
const startsCommand = (text) => segments(String(text)).parts.some((seg) => FROM_START.some((d) => d.re.test(seg)));
/**
 * True when a FROM_START block of the original check comes only from text that a printing or reading command holds
 * (an echo of a quoted line, a heredoc to cat, a git commit message), and at least one command holds it. The reading
 * must be plain (textOnly; a heredoc or here-string is allowed, one with a substitution in it is not) and every command that holds such text must be a printing command whose output goes
 * nowhere but the screen or a pipe of printing filters. A real command, a shell, an interpreter, eval, sh -c, a pipe
 * into one, a write to a file and text the reader cannot place (a comment) are never lifted.
 */
export function destructiveTextOnly(lx) {
  let found = false;
  const ok = textOnly(lx, (text) => { const hit = startsCommand(text); found ||= hit; return hit; }, { docs: true });
  return ok && found;
}
function mentionOnly(read) {
  try { return switchMentionOnly(read()); } catch { return false; }
}
function destructiveMentionOnly(read) {
  try { return !!read && destructiveTextOnly(read()); } catch { return false; }
}

// ---------- option readers ----------

const XARGS_SHORT = "IJLnPsEdaRS";
// Long options that take the next word. --replace, --eof and --max-lines take only an attached =value.
const XARGS_LONG = ["max-args", "max-procs", "delimiter", "arg-file", "max-chars", "process-slot-var"];
const GIT_VALUE = /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path|--super-prefix|--config-env)$/;

const isOpt = (v) => v.startsWith("-") && v !== "-";
const before = (words, stop = "--") => { const k = words.findIndex((w) => w.value === stop); return k < 0 ? words : words.slice(0, k); };

/**
 * The first letter of a short-option bundle that takes a value: { ch, rest }, where rest is the value written in the
 * same word ("" when the value is the next word). null when no letter of the bundle takes a value.
 */
function shortValue(v, letters, optional = {}) {
  if (!/^-[^-]/.test(v)) return null;
  for (let j = 1; j < v.length; j++) {
    if (letters.includes(v[j])) return { ch: v[j], rest: v.slice(j + 1) };
    // A letter with an optional value (`-0777`, `-W0`) takes only what its pattern matches; the bundle goes on.
    if (optional[v[j]]) j += optional[v[j]].exec(v.slice(j + 1))[0].length;
  }
  return null;
}
/**
 * Index of the first word after options starting at k. `short` lists the letters that take a value (attached, as in
 * `-uroot`, or the next word) and `long` the long options that take the next word. A long option that is not known
 * and has no "=" is read as a flag; when `alts` is given, the index for reading it as taking a value is added there.
 * `memo` keeps the end found from each index (for one word list and one option table), so every word is read once.
 */
function skipOptions(words, k, short = "", long = [], alts = null, memo = new Map()) {
  const seen = [], later = [];
  let end;
  for (;;) {
    if (memo.has(k)) { end = memo.get(k); break; }
    if (k >= words.length) { end = k; break; }
    seen.push(k);
    const v = words[k].value;
    if (v === "--") { end = k + 1; break; }
    if (!isOpt(v)) { end = k; break; }
    if (v.startsWith("--")) {
      if (v.includes("=")) { k++; continue; }
      if (long.includes(v.slice(2))) { k += 2; continue; }
      if (alts) later.push(k + 2);
      k++;
      continue;
    }
    const sv = shortValue(v, short);
    k += sv && !sv.rest ? 2 : 1;
  }
  for (const s of seen) memo.set(s, end);
  for (const a of later) alts.push(skipOptions(words, a, short, long, null, memo));
  return end;
}
/**
 * The shell command a wrapper's own option names (`script -c`, `npx --call`), searched only in its leading options
 * (from k up to `--` or the first operand): short letters in `call`, long names in `callLong`. undefined when none.
 */
function wrapperCall(words, k, short, long, call, callLong) {
  for (; k < words.length; k++) {
    const v = words[k].value;
    if (v === "--" || !isOpt(v)) return undefined;
    if (v.startsWith("--")) {
      const opt = v.slice(2).split("=")[0];
      if (callLong.includes(opt)) return v.includes("=") ? v.slice(v.indexOf("=") + 1) : words[k + 1]?.value || "";
      if (!v.includes("=") && long.includes(opt)) k++;
      continue;
    }
    const sv = shortValue(v, short + call);
    if (sv && call.includes(sv.ch)) return sv.rest || words[k + 1]?.value || "";
    if (sv && !sv.rest) k++;
  }
  return undefined;
}
/** Index of the first word after the options of `xargs` (the command it runs). */
const xargsCommand = (words, i, memo) => skipOptions(words, i, XARGS_SHORT, XARGS_LONG, null, memo);
/**
 * The replace string when xargs runs in -I mode, where each input line replaces it and nothing is appended; null when
 * words are appended (also when -J, -L, -l, -n or a long option makes the mode unclear).
 */
function xargsReplace(words, i) {
  let repl = null;
  for (let k = i; k < words.length; k++) {
    const v = words[k].value;
    if (v === "--" || !isOpt(v)) break;
    if (v.startsWith("--")) return null;
    const sv = shortValue(v, XARGS_SHORT);
    if (/l/.test(sv ? v.slice(1, v.length - sv.rest.length - 1) : v) || /^[JLn]$/.test(sv?.ch)) return null;
    if (sv?.ch === "I") repl = sv.rest || words[k + 1]?.value || null;
    if (sv && !sv.rest) k++;
  }
  return repl;
}

// find primaries that take one value; a value is never read as an action.
const FIND_ONE = /^-(name|iname|path|ipath|wholename|iwholename|regex|iregex|lname|ilname|type|xtype|user|group|uid|gid|perm|size|[acmB](time|min)|newer|anewer|cnewer|Bnewer|newer[aBcmt][aBcmt]t?|maxdepth|mindepth|links|inum|samefile|fstype|used|context|flags|printf|regextype|files0-from)$/;
/** How many values a find primary that writes a file takes (the file first; -fprintf adds a format), or 0. */
const findOutput = (v) => /^-(fprint|fprint0|fls)$/.test(v) ? 1 : v === "-fprintf" ? 2 : 0;
/**
 * Where the start paths of `find` begin, after its leading options (and `--`). Returns { at, paths, attached }:
 * paths are the word indexes of start paths named by BSD `-f <path>` (also bundled, `-Lf <path>`); attached is true
 * when a path is written in the option word itself (`-f~`, `-Lf~`), which the guard does not read. A GNU primary
 * that BSD find would read that way (`-false`, `-fstype`, `-files0-from`, `-fprint`, …) starts the expression and
 * sets `gnu`.
 */
function findStart(values, i) {
  const paths = [];
  let attached = false, gnu = false;
  while (i < values.length) {
    const v = values[i];
    if (v === "--") { i++; break; }
    if (/^-[HLPEXsxd]*f$/.test(v)) { paths.push(i + 1); i += 2; continue; }
    if (/^-[HLPEXsxd]*f/.test(v)) {
      if (FIND_PRIMARY.test(v) || FIND_ONE.test(v) || findOutput(v)) { gnu = true; break; }
      attached = true; i++; continue;
    }
    if (/^-[HLPEXsxd]+$/.test(v) || /^-O\d*$/.test(v)) { i++; continue; }
    if (v === "-D") { i += 2; continue; }
    break;
  }
  return { at: i, paths, attached, gnu };
}
// find primaries and operators that take no value.
const FIND_PRIMARY = /^(-(delete|print|print0|prune|quit|ls|exec|execdir|ok|okdir|empty|depth|d|not|o|a|or|and|true|false|xdev|x|mount|follow|nouser|nogroup|readable|writable|executable|noleaf|daystart|ignore_readdir_race|noignore_readdir_race|maxdepth|mindepth)|\(|!)$/;
/**
 * The actions of a find expression from index i: -delete, indexes of the files -fprint/-fls… write (`outputs`), and -exec/
 * -execdir/-ok/-okdir commands as { from, to } (to is the terminator). Values of primaries are skipped (`-name -delete`).
 */
function findExpression(values, i) {
  const out = { del: false, outputs: [], execs: [], at: i };
  while (i < values.length && !/^[-(!]/.test(values[i])) i++;
  out.at = i;
  for (let k = i; k < values.length; k++) {
    const v = values[k];
    if (v === "-delete") out.del = true;
    else if (/^-(exec|execdir|ok|okdir)$/.test(v)) {
      let e = k + 1;
      while (e < values.length && !(values[e] === ";" || (values[e] === "+" && values[e - 1] === "{}"))) e++;
      out.execs.push({ from: k + 1, to: e });
      k = e;
    } else if (findOutput(v)) { out.outputs.push(k + 1); k += findOutput(v); }
    else if (FIND_ONE.test(v)) k++;
  }
  return out;
}

/** True when v is the long option `full`, or (min letters or more) an abbreviation of it as git accepts. */
const longOption = (v, full, min = full.length) => { const m = /^--([a-z][a-z0-9-]*)(=|$)/.exec(v); return !!m && m[1].length >= min && full.startsWith(m[1]); };

/**
 * An option schema, getopt style: `short` letters may share one word (`-rn`), and a letter followed by ":" takes a
 * value (the rest of the word, or the next word). `alone` letters are read only as a whole word, with a value after
 * ":" (attached or the next word) or "::" (attached only). `long` names are exact: "name" is a flag, "name=" takes a
 * value (`--name=v` or `--name v`), "name?" takes one only after "=". `count` reads `-<n>` as a flag, `prefix` also
 * matches a long name by prefix (git's parse-options).
 */
const S = (short, long = [], more = {}) => ({ short, long, ...more });

/**
 * Binds the options of words[from..] left to right under schema s, as getopt and git's parse-options do. Returns
 * `role` per word index: "flag", "opt" (its value is the next word, whose role is "value"), "opt=" (its value is in
 * the same word), "value", "operand", "end" (`--`) or "unknown"; `maybe` per index, true when an unknown option
 * before the word may take it as its value (a value bound there is maybe too, and a `--` there does not end the
 * options); `flags` in order ("-x" per letter, "--name" as written); `abbreviated` when a long name matched by
 * prefix. With unknown = "flag", unknown options and letters are flags.
 */
function bindOptions(words, from, s, unknown = "") {
  const role = [], maybe = [], flags = [];
  let abbreviated = false, ended = false, carry = false;
  for (let k = from; k < words.length; k++) {
    const v = words[k].value, tentative = carry;
    maybe[k] = carry;
    carry = false;
    const opt = (next) => { role[k] = next ? "opt" : "opt="; if (next && k + 1 < words.length) { role[++k] = "value"; maybe[k] = tentative; } };
    const odd = () => { role[k] = unknown === "flag" ? "flag" : "unknown"; carry = unknown !== "flag"; };
    if (ended || !isOpt(v)) { role[k] = "operand"; continue; }
    if (v === "--") { role[k] = "end"; ended = !tentative; continue; }
    if (s.count && /^-\d+$/.test(v)) { role[k] = "flag"; flags.push(v); continue; }
    if (v.startsWith("--")) {
      const eq = v.indexOf("="), name = v.slice(2, eq < 0 ? undefined : eq);
      flags.push("--" + name);
      let spec = s.long.find((l) => l.replace(/[=?]$/, "") === name);
      if (!spec && s.prefix && name) { spec = s.long.find((l) => l.startsWith(name)); abbreviated ||= !!spec; }
      if (!spec || (eq >= 0 && !/[=?]$/.test(spec))) { odd(); carry &&= eq < 0; continue; }
      if (spec.endsWith("=")) opt(eq < 0); else role[k] = eq < 0 ? "flag" : "opt=";
      continue;
    }
    const a = s.alone && /[a-zA-Z0-9]/.test(v[1]) ? s.alone.indexOf(v[1]) : -1;
    if (a >= 0) {
      flags.push(v.slice(0, 2));
      const arg = s.alone.slice(a + 1, a + 3);
      if (arg === "::") role[k] = v.length === 2 ? "flag" : "opt=";
      else if (arg[0] === ":") opt(v.length === 2);
      else if (v.length === 2) role[k] = "flag";
      else odd();
      continue;
    }
    role[k] = "flag";
    for (let j = 1; j < v.length; j++) {
      const at = /[a-zA-Z0-9]/.test(v[j]) ? s.short.indexOf(v[j]) : -1;
      if (at < 0 && unknown === "flag" && !/[a-zA-Z0-9]/.test(v[j])) break;
      flags.push("-" + v[j]);
      if (at < 0) { if (unknown === "flag") continue; odd(); break; }
      if (s.short[at + 1] === ":") { opt(j === v.length - 1); break; }
    }
  }
  return { role, maybe, flags, abbreviated };
}

// git option tables, checked against git: read by the --output scan and the destructive checks. In
// the log family only diff letters share a word (`-pS x` gives x to -S); revision letters stand alone (git rejects
// `-iS`, after it has opened any --output file). Long names are exact there; parse-options commands take prefixes.
const LOG_FLAGS = ["all", "oneline", "stat", "patch", "numstat", "shortstat", "summary", "name-only", "name-status", "raw",
  "graph", "decorate", "no-decorate", "merges", "no-merges", "first-parent", "reverse", "full-history", "regexp-ignore-case",
  "fixed-strings", "extended-regexp", "perl-regexp", "basic-regexp", "all-match", "invert-grep", "pickaxe-all",
  "pickaxe-regex", "branches", "tags", "remotes", "source", "date-order", "topo-order", "author-date-order", "left-right",
  "cherry-pick", "boundary", "abbrev-commit", "no-abbrev-commit", "color", "no-color", "no-patch", "quiet",
  "ignore-all-space", "ignore-space-change", "word-diff", "minimal", "full-index", "binary", "no-renames", "find-renames",
  "relative", "simplify-by-decoration", "use-mailmap", "mailmap", "show-signature", "parents", "children", "exit-code",
  "check", "compact-summary", "dirstat", "histogram", "patience", "follow", "no-walk", "cached", "staged", "stdout",
  "cover-letter", "count", "objects", "pretty?", "format?", "no-show-signature", "no-use-mailmap", "no-mailmap",
  "no-relative", "no-follow", "no-graph", "no-full-index", "no-exit-code"];
const GIT_LOG = S("pwuszRabS:G:", [...LOG_FLAGS, "grep=", "author=", "committer="], { alone: "iEFPmcrtn:U::M::C::B::", count: true });
const GIT_SHORTLOG = S("nsec", [...LOG_FLAGS, "grep=", "author=", "committer", "numbered", "email"], { alone: "puiEFPmrtzwbRaS:G:", count: true });
const GIT_GREP = S("nFiEPGwvlLchHIoqzra", ["fixed-strings", "line-number", "ignore-case", "extended-regexp", "perl-regexp",
  "basic-regexp", "word-regexp", "invert-match", "files-with-matches", "files-without-match", "count", "cached", "untracked",
  "no-index", "recurse-submodules", "all-match", "and", "or", "not", "full-name", "break", "heading", "show-function",
  "function-context", "column", "only-matching", "null", "quiet", "text"], { alone: "e:" });
const GIT_REF = S("lavrinu:", ["list", "all", "remotes", "verbose", "no-color", "color", "column", "no-column", "omit-empty",
  "ignore-case", "show-current", "shell", "perl", "python", "tcl", "format=", "sort=", "points-at=", "set-upstream-to="], { prefix: true });
const GIT_TABLES = [
  [/^shortlog$/, GIT_SHORTLOG],
  [/^(log|show|diff|diff-tree|diff-index|diff-files|format-patch|whatchanged|rev-list)$/, GIT_LOG],
  [/^grep$/, GIT_GREP],
  [/^(branch|tag|for-each-ref)$/, GIT_REF],
  [/^push$/, S("o:", ["push-option=", "repo=", "receive-pack=", "exec="], { prefix: true })],
  [/^clean$/, S("e:", ["exclude="], { prefix: true })],
  [/^archive$/, S("lvo:", ["list", "verbose", "output=", "format=", "prefix=", "add-file=", "add-virtual-file=", "worktree-attributes",
    "remote=", "exec=", "mtime="], { prefix: true, count: true })],
];
const gitTable = (sub) => GIT_TABLES.find(([re]) => re.test(sub || ""))?.[1] || S("");
// Subcommands that reject --output, checked against git (blame, revert, cherry-pick, bundle, archive and the log and
// diff families accept it).
const GIT_NO_OUTPUT = /^(grep|branch|tag|for-each-ref|status|ls-files|ls-tree|cat-file|show-ref|rev-parse|describe|cherry|config|notes|remote|worktree|count-objects|commit|merge|add|checkout|switch|restore|apply|am)$/;

// ---------- detection ----------

class Hit { constructor(rule, what = "", target = "") { this.rule = rule; this.what = what; this.target = target; } }
const hit = (rule, what, target) => { throw new Hit(rule, what, target); };

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "mksh", "fish", "tcsh", "csh", "yash", "posh", "busybox"]);
const SQL = new Set(["psql", "mysql", "mariadb", "sqlite3", "duckdb", "sqlcmd", "clickhouse-client", "clickhouse", "cockroach", "usql", "pgcli", "mycli", "litecli"]);
const CODE = new Set(["awk", "gawk", "mawk", "nawk", "perl", "python", "python2", "python3", "node", "ruby", "php", "osascript", "deno", "bun", "lua", "Rscript", "expect"]);
const WRITERS = new Set(["touch", "cp", "mv", "ln", "install", "tee", "mkdir", "dd", "rsync", "truncate", "export", "declare", "typeset", "local", "readonly", "launchctl", "setenv", "ditto"]);
const DELETERS = new Set(["rm", "unlink", "rmdir", "shred", "srm", "rimraf"]);
const OFF_PATH = /\.jev-tripwire\/+off\b/;
/** A path whose last component is exactly the kill-switch file, with repeated slashes and `.`/`..` segments normalised. */
const offPath = (v) => /(^|\/)\.jev-tripwire\/off\/?$/.test(path.posix.normalize(String(v)));
const OFF_ENV = /(^|\s)JEV_TRIPWIRE_OFF=1\b/;
const SCAN = [
  ["rm -rf", /(^|[^\w.-])rm[ \t]+([^\s;&|]+[ \t]+)*?(-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(?=[\s;&|)]|$)/],
  ["find -delete", /\bfind\b[^;&|\n]*\s-delete\b/],
  ["find -delete", /\bfind\b[^;&|\n]*\s-(exec|execdir|ok|okdir)\s+(\S*\/)?(rm|unlink)\b/],
  ["xargs rm", /\bxargs\b[^;&|\n]*\brm\b/],
  ["force push", /\bgit\b[^;&|\n]*\spush\b[^;&|\n]*\s(--force(?!-)|-[a-zA-Z]*f\b|--mirror\b|\+\S)/],
  ["force push", /\bgit\b[^;&|\n]*\spush\b(?=[^;&|\n]*\s--force-with-lease\b)(?=[^;&|\n]*[\s:/](main|master)\b)/],
  ["DB reset", /\bsupabase\b[^;&|\n]*\sdb\s+reset\b/],
  ["git reset --hard", /\bgit\b[^;&|\n]*\sreset\b[^;&|\n]*\s--hard\b/],
  ["git clean -f", /\bgit\b[^;&|\n]*\sclean\b[^;&|\n]*\s-[a-zA-Z]*f/],
  ["git branch -D", /\bgit\b[^;&|\n]*\sbranch\b[^;&|\n]*\s-[a-zA-Z]*D\b/],
  ["DB drop/truncate", /\b(drop\s+(table|database|schema)|truncate\s+table)\b/i],
  ["disk overwrite", /\bdd\b[^;&|\n]*\bof=\/dev\/(?!null\b|stdout\b|stderr\b)/],
  ["infra destroy", /\b(terraform|tofu|pulumi)\b[^;&|\n]*\sdestroy\b|\bkubectl\b[^;&|\n]*\sdelete\s+(ns|namespaces?)\b/],
];

/** Code that is about to run (an -c script, stdin of a shell, eval text): any destructive pattern blocks. */
function scanCode(text) {
  const flat = String(text)
    .replace(/\$'((?:\\[\s\S]|[^'\\])*)'/g, (_, b) => ansiC(b))
    .replace(/\$"/g, '"')
    .replace(/\\([\s\S])/g, "$1")
    .replace(/['"]/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, " ");
  if (OFF_PATH.test(flat) || /JEV_TRIPWIRE_OFF\s*=\s*1/.test(flat)) hit("killswitch");
  for (const [what, re] of SCAN) if (re.test(flat)) hit("unknown", what);
}

// SQL that may run text it holds: dynamic statements, a string passed to a function, psql or sqlite meta-commands
// (\gexec, .system), MySQL executable comments. Dollar quoting ($$ … $$) is checked per part.
const SQL_RUNS_TEXT = /\\|\/\*[!+]|\b(exec|execute|prepare|do|call|sp_executesql|dblink\w*)\b|\w\s*\([^)]*['"]|(^|\n)\s*\.[a-z]/i;
/**
 * SQL with the text of string literals and quoted names ('…', "…", `…`, a doubled quote inside) and of comments
 * blanked, so that a keyword there is not read as a statement. Line comments differ by dialect: `--` (standard),
 * `-- ` with `#` (MySQL), or `--` with `#`. A quote or comment that does not close, or a comment holding /*, keeps the
 * rest.
 */
function sqlBlanked(sql, [space, hash]) {
  let out = "", i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    let end = -1, keep = " ";
    if (ch === "'" || ch === '"' || ch === "`") {
      let j = i + 1;
      for (; j < sql.length; j++) if (sql[j] === ch) { if (sql[j + 1] === ch) j++; else break; }
      if (j < sql.length) { end = j + 1; keep = ch + ch; }
    } else if ((sql.startsWith("--", i) && (!space || i + 2 === sql.length || /\s/.test(sql[i + 2]))) || (hash && ch === "#")) {
      end = sql.indexOf("\n", i);
      if (end < 0) end = sql.length;
    } else if (sql.startsWith("/*", i)) {
      end = sql.indexOf("*/", i + 2);
      if (end >= 0 && !sql.slice(i + 2, end).includes("/*")) end += 2; else end = -1;
    } else { out += ch; i++; continue; }
    if (end < 0) return out + sql.slice(i);
    out += keep;
    i = end;
  }
  return out;
}
/**
 * The SQL parts (arguments and stdin) as statements: blanked in each dialect reading (see sqlBlanked), the readings
 * joined. SQL that may run text (SQL_RUNS_TEXT), and a part with dollar quoting, is kept whole.
 */
function sqlStatements(parts) {
  if (SQL_RUNS_TEXT.test(parts.join("\n"))) return parts.join("\n");
  const readings = [[false, false], [true, true], [false, true]];
  return parts.map((sql) => (sql.includes("$") ? sql : readings.map((r) => sqlBlanked(sql, r)).join("\n;\n"))).join("\n");
}

// Read-only search and print commands: their literal operands are a pattern, a file or text, never a command.
const DATA_ONLY = new Set(["rg", "grep", "egrep", "fgrep", "printf", "echo"]);
/** True when command c writes output only to its stdout or /dev/null (also `2>&1`): no file, no other descriptor. */
const plainOutput = (c) => c.redirs.every((r) => !/>/.test(r.op) || (r.target ? r.target.value === "/dev/null" : r.fd === "2" && r.op === ">&"));
// Filters that only read stdin (or a file) and print; they may follow a search in a pipeline.
const FILTERS = new Set(["head", "tail", "wc", "sort", "uniq", "cut", "cat", "sed"]);
const literal = (w) => !w.dyn && !w.glob && !w.brace;
/** True for a long option that is `full` or an abbreviation of it (GNU tools accept unambiguous prefixes). */
const longOf = (v, full) => { const n = v.split("=")[0]; return n.length > 2 && full.startsWith(n); };
/**
 * True when filter `name` with literal words args only prints: no output file (sort -o, uniq's second operand), no
 * program (sort --compress-program), cat reads only stdin, and sed is `sed -n '<line>[,<line>]p'` (no other command).
 */
function filterOnly(name, args) {
  if (!args.every(literal)) return false;
  const v = args.map((w) => w.value);
  if (name === "cat") return v.every((x) => x.startsWith("-"));
  if (name === "sed") return v.length === 2 && v[0] === "-n" && /^(\d+|\$)(,(\d+|\$))?p$/.test(v[1]);
  if (name === "sort") return !v.some((x) => /^-[^-]*o/.test(x) || longOf(x, "--output") || longOf(x, "--compress-program"));
  if (name === "uniq") {
    let operands = 0;
    for (let i = 0; i < v.length; i++) if (/^-[fsw]$/.test(v[i])) i++; else if (!v[i].startsWith("-") || v[i] === "-") operands++;
    return operands <= 1;
  }
  return true;
}
/** The name of the option that takes a value in word v under schema s ("grep", "S" for `-pS`), as bindOptions reads it. */
function valueOption(v, s) {
  if (v.startsWith("--")) return v.slice(2).split("=")[0];
  if (s.alone && /[a-zA-Z0-9]/.test(v[1]) && s.alone.includes(v[1])) return v[1];
  for (const ch of v.slice(1)) { const at = s.short.indexOf(ch); if (at >= 0 && s.short[at + 1] === ":") return ch; }
  return "";
}
/**
 * The search words of `git [--no-pager] [-C <path>] log|show|grep`, bound with the subcommand's option table: the
 * values of --grep, -S and -G (`-pS x` too), and the patterns of git grep (-e values, or the first operand). null when
 * the words are not all literal or may write a file (--output), or, on git grep, when an option is not in the table
 * (-O / --open-files-in-pager runs a pager, -f reads a file).
 */
function gitSearchData(words) {
  if (!words.every(literal)) return null;
  let k = 0;
  for (;;) {
    if (words[k]?.value === "--no-pager") k++;
    else if (words[k]?.value === "-C" && words[k + 1] && !isOpt(words[k + 1].value)) k += 2;
    else break;
  }
  const sub = words[k]?.value || "";
  if (!/^(log|show|grep)$/.test(sub)) return null;
  const s = gitTable(sub), b = bindOptions(words, k + 1, s), data = [];
  let pattern = sub === "grep";
  for (let i = k + 1; i < words.length; i++) {
    const v = words[i].value, role = b.role[i];
    if (sub === "grep" && (role === "unknown" || b.maybe[i])) return null;
    if (role === "operand") { if (pattern) data.push(words[i]); pattern = false; continue; }
    if (role === "end" || (role === "value" && !b.maybe[i])) continue;
    if (longOf(v, "--output")) return null;
    if (role !== "opt" && role !== "opt=") continue;
    const name = valueOption(v, s), value = role === "opt" ? words[i + 1] : words[i];
    if (sub === "grep" ? name === "e" : /^(grep|S|G)$/.test(name)) { if (value) data.push(value); pattern = false; }
  }
  return data;
}
/**
 * Shell code for the raw scan. When every command in it only searches or prints, nothing in it can run its operands,
 * and the literal words that are data are blanked: all operands of rg, grep, printf and echo (no assignment, printf
 * -v, rg --pre or output to a file), the --grep/-S/-G values of git log/show and the patterns of git grep. The code may
 * also hold filters after a pipe (head, tail, wc, sort, uniq, cut, cat, a sed -n line range, with literal words), `true`
 * or `:`, and a leading `cd <literal path> &&`. Any other code is scanned whole.
 */
function withoutData(text, lx) {
  const spans = [];
  const blank = (w) => { if (!w.dyn && w.at >= 0) spans.push([w.at, w.at + w.raw.length]); };
  for (const [i, c] of lx.cmds.entries()) {
    const k = afterLeaders(c.words.map((w) => w.value));
    const w0 = c.words[k], args = c.words.slice(k + 1);
    const name = w0 && !w0.dyn ? path.posix.basename(w0.value) : "";
    // The commands added beside the searches are named bare (no path to some other program).
    const bare = name && w0.value === name && !w0.quoted;
    if (c.header || c.assigns.length || !plainOutput(c)) return text;
    if (DATA_ONLY.has(name)) {
      if (args.some((w) => (name === "printf" && /^-v/.test(w.value)) || (name === "rg" && /^--pre(=|$)/.test(w.value)))) return text;
      args.forEach(blank);
    } else if (bare && name === "git") {
      const data = gitSearchData(args);
      if (!data) return text;
      data.forEach(blank);
    } else if (bare && FILTERS.has(name)) {
      if (!c.pipeIn || !filterOnly(name, args)) return text;
    } else if (bare && (name === "true" || name === ":")) {
      if (args.length || c.redirs.length) return text;
    } else if (bare && name === "cd") {
      // Only first, alone, with one literal path, and followed by `&&` and the next command.
      const next = lx.cmds[i + 1]?.words[0], to = args[0];
      if (i || k || args.length !== 1 || !literal(to) || to.value.startsWith("-") || c.redirs.length || c.piped || !next
        || !(to.at >= 0 && next.at >= 0) || !/^\s*&&\s*$/.test(text.slice(to.at + to.raw.length, next.at))) return text;
    } else return text;
  }
  spans.sort((a, b) => a[0] - b[0]);
  let out = "", at = 0;
  for (const [from, to] of spans) { out += text.slice(at, from) + " "; at = to; }
  return out + text.slice(at);
}

// A positional parameter as a whole word: $1, "$@", "${2}" …
const POSITIONAL = /^("?)\$(?:[0-9@*]|\{[0-9]+\})\1$/;
/**
 * True when shell code only prints: every command is a plain echo or printf (no printf -v) whose words are literal or
 * a positional parameter, with no substitution, redirection, input or assignment.
 */
function printsOnly(text) {
  const lx = lex(text, true);
  return !lx.incomplete && lx.cmds.length > 0 && lx.cmds.every((c) => !c.header && !c.pipeIn && !c.subs.length && !c.assigns.length
    && !c.redirs.length && !c.docs.length && !c.strings.length && /^(echo|printf)$/.test(c.words[0]?.raw || "")
    && !/^-v/.test(c.words[1]?.value || "") && c.words.every((w) => !w.dyn || POSITIONAL.test(w.raw)));
}

const home = () => os.homedir();
const inside = (base, abs) => { const r = path.relative(base, abs); return r === "" || (!r.startsWith("..") && !path.isAbsolute(r)); };
const encloses = (outer, inner) => outer !== inner && inside(outer, inner);
const norm = (v) => { const t = String(v).replace(/^["']|["']$/g, ""); return t ? path.posix.normalize(t).replace(/\/$/, "") || "/" : t; };
function markerWords(marker) {
  const first = lex(marker, true).cmds[0];
  const words = first ? first.words.map((w) => w.value) : marker.split(/\s+/);
  const out = new Set(words.filter(Boolean).map(norm));
  // A path with spaces written without quotes: the whole marker is also one literal target when it holds plain spaces
  // only (no tab or newline), no quote, escape, variable, glob, brace, tilde or operator, no ".", ".." or empty
  // component, and is already normal (it is never folded into another path; it must equal a target exactly).
  const whole = marker.trim().replace(/\/$/, "");
  if (/ /.test(whole) && !/[^\S ]/.test(whole) && !/["'\\$`*?[\]{}~#;&|<>()]/.test(whole)
    && !/(^|\/)\.{1,2}(\/|$)|\/\//.test(whole) && norm(whole) === whole) out.add(whole);
  return out;
}
/**
 * The words a target text reads as when every one is literal (quotes and backslash escapes read as bash reads them; no
 * variable, substitution, glob, brace or $'..'), else null. `detect` still checks the same command after this.
 */
function literalWords(text) {
  if (!text || /[\x00-\x08\x0b-\x1f\x7f]/.test(text)) return null;
  try {
    // Read after a command name, so that a first word is never taken for a keyword, leader or assignment.
    const lx = lex("rm " + text, true);
    const c = lx.cmds[0];
    if (lx.incomplete || lx.cmds.length !== 1 || c.header || c.subs.length || c.assigns.length) return null;
    // A redirection, heredoc or here-string writes or reads more than the targets: keep the text reading.
    if (c.redirs.length || c.docs.length || c.strings.length) return null;
    const words = c.words.slice(1);
    if (c.words[0]?.value !== "rm" || words.some((w) => w.dyn || w.glob || w.brace || w.ansi || w.subs.length)) return null;
    return words.map((w) => w.value).filter((v) => v && !v.startsWith("-"));
  } catch { return null; }
}

/**
 * Path readings for one evaluation. Each realpath lookup is made once and counted (`lookups`), so a chain of cd and
 * delete targets costs at most one lookup per distinct path.
 */
class Paths {
  constructor() { this.cache = new Map(); this.lookups = 0; }
  /** The real path of p, or null when it does not exist. */
  real(p) {
    if (!this.cache.has(p)) {
      this.lookups++;
      let r = null;
      // A path that is not there is read as written; any other error (no access, a link loop) is not guessed at.
      try { r = fs.realpathSync(p); } catch (e) { if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR") hit("unknown", "a path the guard cannot read"); }
      this.cache.set(p, r);
    }
    return this.cache.get(p);
  }
  /** A path with the symlinks of its longest existing prefix resolved. */
  resolved(abs) {
    const r = this.real(abs);
    if (r !== null) return r;
    const parent = path.dirname(abs);
    return parent === abs ? abs : path.join(this.resolved(parent), path.basename(abs));
  }
  /**
   * The path the kernel reaches for v from dir: every existing component is resolved (symlinks included) before the
   * next ".." is applied, so `link/../x` leads to the parent of the link's target, not to `x` beside the link.
   */
  physical(dir, v) {
    let cur = path.isAbsolute(v) ? "/" : this.resolved(dir);
    let exists = true;
    for (const part of String(v).split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") { cur = path.dirname(cur); continue; }
      cur = path.join(cur, part);
      if (exists) { const r = this.real(cur); if (r === null) exists = false; else cur = r; }
    }
    return cur;
  }
  /** The paths v may name from dir: as written (what `cd` does logically) and as the kernel resolves it. */
  readings(dir, v) { return [...new Set([path.resolve(dir, v), this.physical(dir, v)])]; }
  /** The directories a cd / git -C to w may reach (logical and physical), or null when they cannot be known. */
  moveTo(w, cwd) {
    if (!w) return [home()];
    const v = w.value;
    if (w.dyn || w.glob || w.brace || v === "-") return null;
    if (v === "~" || v.startsWith("~/")) return this.readings("/", home() + v.slice(1));
    if (v.startsWith("~")) return null;
    if (path.isAbsolute(v)) return this.readings("/", v);
    return cwd === null ? null : this.readings(cwd, v);
  }
}

/** The words after the leaders the lexer also knows (`time [-p|--]`, `!`, `command`, `builtin`, `nohup`). */
const stripLeaders = (words) => words.slice(afterLeaders(words));
const COMPOUND = new Set(["{", "(", "((", "if", "while", "until", "for", "select", "case", "[["]);

// GNU parallel options that take the next word (short letters also take an attached value, as in `-j4`).
const PARALLEL_SHORT = "jPNnSICadE";
const PARALLEL_LONG = ["jobs", "max-procs", "max-args", "max-replace-args", "sshlogin", "sshloginfile", "slf", "colsep", "tagstring", "arg-file",
  "delimiter", "results", "res", "joblog", "workdir", "wd", "timeout", "delay", "retries", "tmpdir", "env", "memfree", "load", "halt",
  "basefile", "bf", "return", "transferfile", "tf", "block", "block-size", "recstart", "recend", "nice", "limit", "termseq", "seqreplace"];
const SUDO_LONG = ["user", "group", "close-from", "chdir", "host", "prompt", "chroot", "role", "type", "command-timeout", "other-user"];

class Detector {
  // `stats` records the work done: the most possible directories, realpath lookups, and option words read.
  constructor(cwd, root, stats = {}, lenient = false) {
    this.lenient = lenient; this.cwd0 = cwd; this.root = root; this._base = undefined; this.alts = 0;
    this.paths = new Paths(); this.memos = []; this.stats = Object.assign(stats, { dirs: 1, lookups: 0, optionWords: 0 });
  }
  get base() { if (this._base === undefined) this._base = this.root || gitRoot(this.cwd0) || this.cwd0; return this._base; }
  /** True when v is or encloses the project or the directory the command starts in (as written or physical). */
  holdsBase(v) {
    const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
    return [this.base, real(this.base), this.cwd0, real(this.cwd0)].some((b) => inside(v, b));
  }
  /**
   * Directories a command may run in, without repeats. null (unknown, which fails closed) when one is unknown or when
   * more than 32 are possible: every cd doubles them, as each one may fail.
   */
  dirSet(dirs) {
    if (!dirs || dirs.includes(null)) return null;
    const out = [...new Set(dirs)];
    this.stats.dirs = Math.max(this.stats.dirs, Math.min(out.length, 33));
    return out.length > 32 ? null : out;
  }
  /** The directories after a cd / chdir to w from each of dirs (only the new ones; a cd may also fail), or null. */
  movedFrom(dirs, w) { return this.dirSet(dirs && dirs.flatMap((d) => this.paths.moveTo(w, d) || [null])); }

  walk(text, env, depth = 0, lx = lex(text, env.nested)) {
    if (depth > 6) hit("unknown", "nested shell");
    // Text the shell cannot read (a quote or substitution that never closes) is refused, not guessed (unless `lenient`).
    if (lx.incomplete && !this.lenient) hit("unknown", "unreadable command (a quote or substitution is not closed)");
    for (const c of lx.cmds) {
      // In plainly read input, a command word with a leading "-" or a trailing ":" is pasted text, not a program.
      const w0 = c.words[0];
      if (!lx.unknown && depth === 0 && w0 && !w0.quoted && /^-.|.:$/.test(w0.value)) hit("unknown", "not a command: " + w0.value.slice(0, 40));
      const nested = { ...env, nested: true, xargs: null };
      for (const w of [...c.words, ...c.assigns, ...c.strings, ...c.redirs.map((r) => r.target).filter(Boolean)]) for (const sub of w.subs) this.walk(sub, nested, depth + 1);
      for (const sub of c.subs) this.walk(sub, nested, depth + 1);
      this.simple(c, env, depth);
    }
  }

  simple(c, env, depth) {
    for (const a of c.assigns) if (OFF_ENV.test(a.value)) hit("killswitch");
    for (const r of c.redirs) if (r.target && />/.test(r.op) && offPath(r.target.value)) hit("killswitch");
    if (c.shift && env.dialect !== "bash" && env.dialect !== "zsh") hit("unknown", "<< inside (( )), which sh reads as a heredoc");
    if (c.header || !c.words.length) return;
    const hasStdin = () => !!(c.pipeIn || c.docs.length || c.strings.length || c.redirs.some((r) => /^<[&>]?$/.test(r.op) && (!r.fd || r.fd === "0")));
    // Words that xargs or parallel add go to the command an `env -S`, watch or ssh payload names.
    this.run(c.words, c, env, { marker: c.marker, xargs: env.xargs || null, depth, stdin: () => this.stdin(c, depth), hasStdin });
  }

  /** stdin text of a command: heredoc bodies, here-strings, and what the command before the pipe prints. */
  stdin(c, depth) {
    const parts = [...c.docs.map((d) => d.body), ...c.strings.map((w) => w.value)];
    for (const r of c.redirs) if (r.op === "<" && r.target?.subs.length) parts.push(...r.target.subs);
    if (c.pipeIn) parts.push(this.printed(c.pipeIn, depth));
    return parts.join("\n");
  }
  /** True when stdin comes from echo/printf text with a character-code escape (\x, \u, \U, octal, \c) that can spell a word. */
  escapedPipe(c) {
    const words = c.pipeIn ? stripLeaders(c.pipeIn.words.map((w) => w.value)) : [];
    if (!/^(echo|printf)$/.test(path.posix.basename(words[0] || ""))) return false;
    return /\\(x[0-9a-fA-F]|u[0-9a-fA-F]|U[0-9a-fA-F]|[0-7]|c.)/.test(words.slice(1).join(" "));
  }
  printed(p, depth) {
    const words = stripLeaders(p.words.map((w) => w.value));
    const name = path.posix.basename(words[0] || "");
    if (name === "echo") {
      let k = 1;
      while (/^-[neE]+$/.test(words[k] || "")) k++;
      const t = words.slice(k).join(" ");
      return t + "\n" + decodeEscapes(t);
    }
    if (name === "printf") { const t = [words[1] || "", ...words.slice(2)].join(" "); return decodeEscapes(t.replace(/%[-+ #0-9.]*[a-zA-Z]/g, " ")); }
    return [words.join(" "), ...p.words.flatMap((w) => w.subs), this.stdin(p, depth)].join("\n");
  }

  /**
   * Code another shell runs. Its dialect is unknown ("") unless the caller knows it: `bash -c`/`zsh -c` name their
   * own, and eval, trap and source run in the current shell. The code is read first. With `terminal` (the code string
   * of a top-level command whose output reaches only the terminal), the raw scan skips the literal operands of code
   * that only searches or prints; otherwise, or when the code cannot be read, it scans the whole text. Returns the
   * scanned text.
   */
  payload(text, env, depth, dialect = "", xargs = null, terminal = false) {
    const lx = lex(text, true);
    const code = terminal && !lx.incomplete ? withoutData(String(text), lx) : String(text);
    scanCode(code);
    this.walk(text, { ...env, nested: true, dialect, xargs }, depth + 1, lx);
    return code;
  }
  /** True when command c is read at the top level and its output reaches only the terminal (no pipe, no file). */
  terminal(c, env, o) { return o.depth === 0 && !env.nested && !c.piped && plainOutput(c); }

  /** Follow wrappers to the command that really runs, then check it. */
  run(words, c, env, o) {
    let i = 0;
    // Other readings of an unknown long option (as taking a value) are checked too.
    const alts = [];
    // One memo per option table: every word is read once, however many unknown long options branch.
    const memos = new Map();
    const memo = (key) => { if (!memos.has(key)) { memos.set(key, new Map()); this.memos.push(memos.get(key)); } return memos.get(key); };
    const skip = (short = "", long = [], k = i + 1) => skipOptions(words, k, short, long, alts, memo(short + long));
    const also = () => {
      for (const k of new Set(alts.splice(0))) {
        if (k >= words.length) continue;
        if (++this.alts > 64) hit("unknown", "wrapper options");
        this.run(words.slice(k), c, env, { ...o, wrapped: true });
      }
    };
    while (i < words.length) {
      also();
      const w = words[i];
      if (!w.dyn && !w.glob && !w.brace && /^[A-Za-z_][A-Za-z0-9_]*=/.test(w.value) && (i > 0 || o.wrapped)) { if (OFF_ENV.test(w.value)) hit("killswitch"); i++; continue; }
      let name = path.posix.basename(w.value);
      if (w.glob && !w.dyn && !w.brace) {
        name = globName(name);
        if (!name && /\[[^\]]+\]/.test(w.value)) hit("unknown", "glob as a command word");
      }
      if (!name || w.dyn || w.brace) return this.dynamic(words.slice(i));
      const args = words.slice(i + 1);
      switch (name) {
        case "sudo": {
          // -h<host> names a host; a bare -h is help, or takes the host from the next word: the guard does not guess.
          // -s / -i hand the operands to a shell as one command line; -D runs it in another directory.
          let shell = false;
          for (let k = i + 1; k < words.length && isOpt(words[k].value) && words[k].value !== "--"; k++) {
            const v = words[k].value;
            if (v.startsWith("--")) {
              const opt = v.slice(2).split("=")[0];
              if (opt === "shell" || opt === "login") shell = true;
              if (opt === "chdir") env = this.chdir(env, v.includes("=") ? { ...words[k], value: v.slice(8) } : words[k + 1]);
              if (!v.includes("=") && SUDO_LONG.includes(opt)) k++;
              continue;
            }
            const sv = shortValue(v, "ugCDprtTURh");
            if (/[si]/.test(v.slice(1, sv ? v.length - sv.rest.length - 1 : v.length))) shell = true;
            if (sv?.ch === "D") env = this.chdir(env, sv.rest ? { ...words[k], value: sv.rest } : words[k + 1]);
            // Under xargs, parallel or find -exec more words are added when it runs, so -h is never bare there. xargs -I
            // only replaces its string, so -h stays bare when no word from sudo on holds that string.
            const appended = o.xargs === true || (o.xargs && words.slice(i).some((x) => x.value.includes(o.xargs)));
            if (sv?.ch === "h" && !sv.rest) { if (k === words.length - 1 && !appended) return; hit("unknown", "sudo -h (help, or a host in the next word)"); }
            if (sv && !sv.rest) k++;
          }
          i = skip("ugCDprtTURh", SUDO_LONG);
          if (shell) return this.payload(words.slice(i).map((x) => x.value).join(" "), env, o.depth, "", o.xargs);
          continue;
        }
        case "doas": i = skip("aCu"); continue;
        case "nice": i = skip("n", ["adjustment"]); continue;
        case "nohup": case "noglob": case "nocorrect": case "builtin": case "unbuffer": case "{": case "!":
        case "if": case "then": case "else": case "elif": case "while": case "until": case "do": i++; continue;
        case "coproc": i++; if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(words[i]?.value || "") && COMPOUND.has(words[i + 1]?.value)) i++; continue;
        case "time": i = skip("fo", ["format", "output"]); continue;
        case "exec": i = skip("a"); continue;
        case "command": {
          let k = i + 1;
          for (; k < words.length && isOpt(words[k].value) && words[k].value !== "--"; k++) if (/[vV]/.test(words[k].value)) return;
          i = skip();
          continue;
        }
        case "stdbuf": i = skip("ioe", ["input", "output", "error"]); continue;
        case "caffeinate": i = skip("tw"); continue;
        case "arch": { let k = i + 1; while (k < words.length && isOpt(words[k].value)) k += /^-(arch|e|d)$/.test(words[k].value) ? 2 : 1; i = k; continue; }
        case "taskpolicy": i = skip("cdgtlp"); continue;
        case "ionice": i = skip("cnpPu", ["class", "classdata", "pid", "pgid", "uid"]); continue;
        case "chrt": i = skip() + 1; continue;
        case "sandbox-exec": i = skip("fnpD"); continue;
        case "script": {
          const long = ["log-io", "log-in", "log-out", "log-timing", "timing", "echo", "logging-format", "output-limit"];
          const call = wrapperCall(words, i + 1, "tFTEIOBo", long, "c", ["command"]);
          if (call !== undefined) return this.payload(call, env, o.depth);
          i = skip("tFTEIOBo", long) + 1;
          continue;
        }
        case "timeout": case "gtimeout": i = skip("sk", ["signal", "kill-after"]) + 1; continue;
        case "env": {
          let k = i + 1;
          while (k < words.length) {
            const v = words[k].value;
            if (v === "--") { k++; break; }
            const sv = shortValue(v, "uCPS");
            if (sv?.ch === "S" || /^--split-string(=|$)/.test(v)) {
              const first = sv ? sv.rest || words[k + 1]?.value || "" : v.includes("=") ? v.slice(v.indexOf("=") + 1) : words[k + 1]?.value || "";
              const from = (sv ? !sv.rest : !v.includes("=")) ? k + 2 : k + 1;
              // env splits only the -S string; the words after it stay whole, as written.
              return this.payload([first, ...words.slice(from).map((x) => x.raw ?? x.value)].join(" "), env, o.depth, "", o.xargs, this.terminal(c, env, o));
            }
            if (sv?.ch === "C" || /^--chdir(=|$)/.test(v)) env = this.chdir(env, sv ? (sv.rest ? { ...words[k], value: sv.rest } : words[k + 1]) : v.includes("=") ? { ...words[k], value: v.slice(8) } : words[k + 1]);
            if (sv) { k += sv.rest ? 1 : 2; continue; }
            if (/^--(unset|chdir)$/.test(v)) { k += 2; continue; }
            if (v.startsWith("--") && !v.includes("=")) { alts.push(skipOptions(words, k + 2, "uCP", ["unset", "chdir"], null, memo("env"))); k++; continue; }
            if (isOpt(v)) { k++; continue; }
            if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(v)) { if (OFF_ENV.test(v)) hit("killswitch"); k++; continue; }
            break;
          }
          i = k;
          continue;
        }
        case "watch": return this.payload(words.slice(skip("ndgq", ["interval", "differences"])).map((x) => x.value).join(" "), env, o.depth, "", o.xargs);
        case "parallel": {
          // Its own options come first; every reading of an unknown long option is checked.
          const end = words.findIndex((x) => /^:::+$/.test(x.value));
          const from = [];
          from.push(skipOptions(words, i + 1, PARALLEL_SHORT, PARALLEL_LONG, from, memo("parallel")));
          for (const k of new Set(from)) this.run(words.slice(k, end < 0 ? words.length : end), c, env, { ...o, xargs: true });
          return;
        }
        // An inner xargs never clears the context of an outer one, which still appends its words.
        case "xargs": return this.run(words.slice(xargsCommand(words, i + 1, memo("xargs"))), c, env, { ...o, xargs: o.xargs ? true : xargsReplace(words, i + 1) || true });
        case "eval": return this.payload(args.map((x) => x.value).join(" "), env, o.depth, env.dialect);
        case "trap": {
          let k = 0;
          while (args[k] && /^-[lp]+$/.test(args[k].value)) k++;
          if (args[k]?.value === "--") k++;
          if (args[k] && args[k].value !== "-") this.payload(args[k].value, env, o.depth, env.dialect);
          return;
        }
        case "source": case ".": {
          const f = args[0]?.value === "--" ? args[1] : args[0];
          if (f && (f.dyn || /^(\/dev\/stdin|-|\/dev\/fd\/\d+)$/.test(f.value))) this.payload([o.stdin(), ...f.subs].join("\n"), env, o.depth, env.dialect);
          return;
        }
        case "su": {
          for (let k = 0; k < args.length; k++) {
            const v = args[k].value;
            if (/^--(command|session-command)=/.test(v)) this.payload(v.slice(v.indexOf("=") + 1), env, o.depth);
            else if (/^--(command|session-command)$/.test(v)) this.payload(args[++k]?.value || "", env, o.depth);
            else {
              const sv = shortValue(v, "cgGsw");
              if (sv?.ch === "c") this.payload(sv.rest || args[++k]?.value || "", env, o.depth);
              else if (sv && !sv.rest) k++;
            }
          }
          return;
        }
        case "ssh": {
          const k = skip("BbcDEeFIiJLlmOopQRSWw");
          const remote = words.slice(k + 1).map((x) => x.value).join(" ");
          // The remote command also reads this command's stdin (for example a local heredoc fed to a remote psql).
          if (remote) { this.payload(remote, env, o.depth, "", o.xargs); this.run(lex(remote, true).cmds[0]?.words || [], c, env, { ...o, marker: "" }); }
          return;
        }
        case "jev-tripwire": case "tripwire.mjs": {
          const k = words.findIndex((x) => x.value === "--");
          if (args[0]?.value === "heavy" && k > i) { i = k + 1; continue; }
          return;
        }
        case "npx": case "bunx": case "pnpx": {
          const call = wrapperCall(words, i + 1, "pw", ["package", "workspace"], "c", ["call"]);
          if (call !== undefined) return this.payload(call, env, o.depth);
          i = skip("pw", ["package", "workspace"]);
          continue;
        }
        case "npm": case "pnpm": case "yarn": {
          const k = skip("CwF", ["prefix", "dir", "workspace", "filter", "cwd"]);
          if (!/^(exec|dlx|x)$/.test(words[k]?.value)) return;
          const call = wrapperCall(words, k + 1, "pF", ["package", "filter"], "c", ["call"]);
          if (call !== undefined) return this.payload(call, env, o.depth);
          i = skip("pF", ["package", "filter"], k + 1);
          continue;
        }
        default:
          also();
          return this.final(name, args, c, env, o);
      }
    }
    also();
  }

  /** env with the command run from directory w (env -C, sudo -D): unknown when w is unknown or outside the repository. */
  chdir(env, w) {
    const to = this.movedFrom(env.cwds, w);
    return { ...env, cwds: to && !to.some((d) => this.outside(d)) ? to : null };
  }

  /** A command word that is not a literal: scan the whole command and refuse home or root as an argument. */
  dynamic(words) {
    scanCode(words.map((x) => x.value).join(" "));
    for (const w of words.slice(1)) {
      const v = w.value;
      if (/^(~[^/]*|\/|\$\{?HOME\}?)\/?$/.test(v) || (path.isAbsolute(v) && path.resolve(v) === home())) hit("forbidden-delete", "", v);
    }
  }

  final(name, args, c, env, o) {
    const values = args.map((x) => x.value);
    // Writer operands are normalised like redirect targets, also the path in a named operand (`of=…`, `--target=…`).
    if (WRITERS.has(name) && values.some((v) => OFF_PATH.test(v) || OFF_ENV.test(v) || offPath(v) || (v.includes("=") && offPath(v.slice(v.indexOf("=") + 1))))) hit("killswitch");
    if (name === "cd" || name === "pushd") {
      // A cd may fail or be skipped, so every directory reached so far stays possible; one unknown or outside makes all unknown.
      const arg = args.find((x) => !isOpt(x.value) || x.value === "-");
      const next = this.movedFrom(env.cwds, arg);
      env.cwds = !next || next.some((to) => this.outside(to)) ? null : this.dirSet([...env.cwds, ...next]);
      return;
    }
    if (name === "popd") { env.cwds = null; return; }
    if (DELETERS.has(name)) {
      if (o.xargs) hit("unknown", name === "rm" ? "xargs rm" : name);
      const opts = before(args).filter((x) => isOpt(x.value)).map((x) => x.value);
      const recursive = name === "rimraf" || (name === "rm" && opts.some((v) => /^-[a-zA-Z]*[rR]/.test(v) || /^--rec/.test(v)));
      if (!recursive) return;
      const k = args.findIndex((x) => x.value === "--");
      const targets = args.filter((x, j) => (k >= 0 && j > k) || (!isOpt(x.value) && (k < 0 || j < k)));
      // Only rm may name an app bundle: rimraf --glob reads patterns, and find -L or -exec can follow links inside it.
      // Only a lone top-level command: anything run before it in the same call could swap a parent folder for a link.
      return this.deletes("rm -rf", targets, env, o, false, name === "rm" && this.lone && !o.depth);
    }
    if (name === "find") return this.find(args, c, env, o);
    if (name === "git") return this.git(args, c, env, o);
    if (name === "dd") {
      if (values.some((v) => /^of=\/dev\//.test(v) && !/^of=\/dev\/(null|stdout|stderr)$/.test(v))) this.confirm("disk overwrite", ["/dev"], o);
      return;
    }
    if (/^(terraform|tofu|pulumi)$/.test(name)) {
      const sub = values.find((v) => !isOpt(v));
      if (sub === "destroy" || (sub === "apply" && values.some((v) => /^--?destroy$/.test(v)))) this.confirm("infra destroy", [], o);
      return;
    }
    if (name === "kubectl") {
      const k = values.indexOf("delete");
      if (k >= 0 && values.slice(k + 1).some((v) => /^(ns|namespaces?)(\/|$)/.test(v))) this.confirm("infra destroy", [], o);
      return;
    }
    // supabase db reset wipes the database; any other supabase db subcommand is read like a SQL client.
    const supabaseDb = name === "supabase" && values.includes("db");
    if (supabaseDb && values.slice(values.indexOf("db") + 1).find((v) => !isOpt(v)) === "reset") this.confirm("DB reset", [], o);
    if (SQL.has(name) || supabaseDb) {
      const parts = [...values, o.stdin()], text = parts.join("\n").replace(/\/\*[\s\S]*?\*\//g, " ");
      // A bare TRUNCATE counts only as a statement, not inside a string or a comment.
      if (/\b(drop\s+(table|database|schema)|truncate\s+table\s+[A-Za-z_"`])/i.test(text)
        || /\btruncate\s+(table\s+)?[A-Za-z_"`][\w"`.]*/i.test(sqlStatements(parts))) this.confirm("DB drop/truncate", [], o);
      return;
    }
    if (SHELLS.has(name)) return this.shell(name, args, c, env, o);
    if (CODE.has(name)) {
      const code = codeOf(name, values, o);
      if (code === null) hit("unknown", name + " reads its program from stdin");
      if (code) scanCode(code);
    }
  }

  shell(name, args, c, env, o) {
    let i = 0, cmode = false, smode = false, noexec = false, toggled = false;
    const setNoexec = (on) => { if (!on && noexec) toggled = true; noexec = on; };
    // An option name set with -o (sign "-") or +o: case, "_" and "-" are ignored as zsh does, and a "no" prefix negates.
    const option = (raw, sign) => {
      let opt = raw.toLowerCase().replace(/[_-]/g, ""), neg = false;
      while (opt.startsWith("no")) { opt = opt.slice(2); neg = !neg; }
      if (opt === "exec") setNoexec((sign === "-") === neg);
    };
    while (i < args.length) {
      const v = args[i].value;
      if (v === "--" || v === "-") { i++; break; }
      // zsh: a long option name may follow `--` or `+-` (unset), and an attached -o/+o name may hold "_" or "-".
      if (name === "zsh" && /^[-+]-./.test(v)) { option(v.slice(2), v[0]); i++; continue; }
      // zsh also has digit short options (-0 to -9), which may come before o in a bundle.
      if (/^[-+][a-zA-Z]+$/.test(v) || (name === "zsh" && /^[-+][a-zA-Z0-9]*(o[\w-]+)?$/.test(v) && v.length > 1)) {
        let names = 0;
        for (let j = 1; j < v.length; j++) {
          const ch = v[j];
          // zsh: -o takes the rest of the word (`-oexec`) or the next word, and -O is a flag. Other shells: each o/O
          // takes the next word.
          if (ch === "o" && name === "zsh" && j < v.length - 1) { option(v.slice(j + 1), v[0]); break; }
          if (ch === "o" || (ch === "O" && name !== "zsh")) { option(args[i + 1 + names++]?.value || "", v[0]); continue; }
          if (ch === "c" && v[0] === "-") cmode = true;
          if (ch === "s" && v[0] === "-") smode = true; // the program is stdin; operands are $1, $2, …
          if (ch === "n" && name !== "busybox") setNoexec(v[0] === "-"); // +n turns execution back on
        }
        i += 1 + names;
        continue;
      }
      if (v.startsWith("--")) {
        i += /^--(rcfile|init-file)$/.test(v) ? 2 : 1;
        continue;
      }
      break;
    }
    if (name === "busybox") return this.run(args, c, env, o);
    if (toggled) hit("unknown", name + " -n turned off again");
    let text, data = [];
    // Only the command string is code; the words after it are $0, $1, … (data, each read as one quoted word).
    if (cmode) {
      text = args[i]?.value ?? "";
      data = args.slice(i + 1).map((x) => "'" + x.value.replace(/'/g, "'\\''") + "'");
    } else {
      const file = args[i];
      if (!smode && file && !file.dyn && !/^(\/dev\/stdin|-|\/dev\/fd\/\d+)$/.test(file.value)) return;
      text = [o.stdin(), ...(file && !smode ? [file.value, ...file.subs] : [])].join("\n");
    }
    // With -n nothing runs, unless the code itself turns execution back on.
    if (noexec && !/\bset\s+(\+[a-zA-Z]*n|\+o\s+noexec)\b/.test(text)) return;
    if (!cmode && this.escapedPipe(c)) hit("unknown", "escaped text piped into " + name);
    // bash and zsh read `<<` inside `(( ))` as a shift; other shells may not.
    const dialect = name === "bash" || name === "zsh" ? name : "";
    const code = this.payload(text, env, o.depth, dialect, null, cmode && this.terminal(c, env, o));
    // The code may still run its data ("$@", eval "$1", git push "$@"): the data is scanned with the code, and $1, … as a command
    // unless the code, read directly from the call, only prints its operands to the terminal (no pipe or redirection).
    if (data.length) scanCode([code, ...data].join(" "));
    if (data.length > 1 && (env.nested || c.piped || c.redirs.length || !printsOnly(text))) this.payload(data.slice(1).join(" "), env, o.depth, dialect);
  }

  find(args, c, env, o) {
    const values = args.map((x) => x.value);
    const start = findStart(values, 0);
    const ex = findExpression(values, start.at);
    if (start.attached) hit("unknown", "find -f<path> (a start path in the option word is not read)");
    // BSD `-f <path>` start paths come first.
    if (start.paths.some((k) => k >= args.length)) hit("unknown", "find -f without a path");
    for (const k of ex.outputs) if (args[k] && offPath(args[k].value)) hit("killswitch");
    const roots = [...start.paths.map((k) => args[k]), ...args.slice(start.at, ex.at)];
    let destructive = ex.del;
    for (const e of ex.execs) {
      const sub = args.slice(e.from, e.to);
      const head = path.posix.basename(sub[0]?.value || "");
      if (!DELETERS.has(head)) { if (sub.length) this.run(sub, c, env, { ...o, xargs: true, marker: "" }); continue; }
      destructive = true;
      // Only the found paths ({}) may be deleted; a confirmation of the start paths never covers other operands.
      const dash = sub.findIndex((x, j) => j > 0 && x.value === "--");
      for (const [j, t] of sub.entries()) {
        if (j === 0 || t.value === "{}" || ((dash < 0 || j < dash) && isOpt(t.value)) || j === dash) continue;
        const bad = this.forbidden(t, env, false);
        hit(bad ? "forbidden-delete" : "unknown", "find -exec " + head, bad || t.value);
      }
    }
    if (!destructive) return;
    // BSD find reads `-false`, `-files0-from` … as `-f <path>`, and -files0-from reads its start paths from a file.
    if (start.gnu) hit("unknown", "find " + values[start.at] + " (a start path BSD find reads, or paths from a file)");
    // No start path: find uses ".", but only when every word before the expression was understood.
    if (!roots.length) {
      if (!FIND_PRIMARY.test(values[ex.at] || "") && !FIND_ONE.test(values[ex.at] || "") && !findOutput(values[ex.at] || "")) hit("unknown", "find: start path unclear (" + String(values[ex.at]).slice(0, 40) + ")");
      roots.push({ value: ".", dyn: false, glob: false, brace: false, subs: [] });
    }
    this.deletes("find -delete", roots, env, o, true);
  }

  git(args, c, env, o) {
    let gitCwds = env.cwds, moved = null;
    const aliases = {};
    let i = 0;
    while (i < args.length) {
      const v = args[i].value;
      if (/^-C/.test(v)) {
        moved = v === "-C" ? args[i + 1] : { ...args[i], value: v.slice(2) };
        gitCwds = this.movedFrom(gitCwds, moved);
        i += v === "-C" ? 2 : 1;
        continue;
      }
      if (/^-c/.test(v)) {
        const kv = (v === "-c" ? args[i + 1]?.value : v.slice(2)) || "";
        const eq = kv.indexOf("=");
        const key = eq < 0 ? kv : kv.slice(0, eq), val = eq < 0 ? "" : kv.slice(eq + 1);
        if (/^alias\./i.test(key)) aliases[key.slice(6).toLowerCase()] = val;
        else scanCode(val);
        i += v === "-c" ? 2 : 1;
        continue;
      }
      if (GIT_VALUE.test(v)) { i += 2; continue; }
      if (isOpt(v)) { i++; continue; }
      break;
    }
    const sub = args[i]?.value;
    const rest = args.slice(i + 1);
    if (sub && aliases[sub.toLowerCase()] !== undefined) {
      const alias = aliases[sub.toLowerCase()];
      if (alias.startsWith("!")) return this.payload([alias.slice(1), ...rest.map((x) => x.value)].join(" "), env, o.depth);
      if ((o.aliasDepth || 0) > 3) hit("unknown", "git alias");
      return this.git([...(lex(alias, true).cmds[0]?.words || []), ...rest], c, env, { ...o, aliasDepth: (o.aliasDepth || 0) + 1 });
    }
    // git grep -O<pager> / --open-files-in-pager=<pager> runs the pager it names.
    if (sub === "grep") {
      for (const x of before(rest)) {
        const v = x.value, sv = shortValue(v, "OefABCm");
        if (sv?.ch === "O") scanCode(sv.rest);
        else if (longOption(v, "open-files-in-pager", 1) && v.includes("=")) scanCode(v.slice(v.indexOf("=") + 1));
      }
    }
    // A file written by --output (also abbreviated, and archive -o) must be given and must not be the kill switch (a variable
    // destination is checked only as written). The words are
    // bound with the subcommand's option table; a word is skipped only when it is surely the value of the option
    // before it (`--grep '--output'`, `-pS '--output'`). After an option the table does not know (--output itself
    // included), the next word may be its value: it is read as an option too, and a missing value is not an error
    // there (git would stop). On subcommands known to have no --output only the kill switch is checked.
    const noOutput = GIT_NO_OUTPUT.test(sub || "");
    const b = bindOptions(rest, 0, gitTable(sub));
    for (let k = 0; k < rest.length; k++) {
      const v = rest[k].value, role = b.role[k];
      const so = sub === "archive" ? shortValue(v, "o") : null;
      if (role === "operand" || role === "end" || (role === "value" && !b.maybe[k]) || !(so || longOption(v, "output", 3))) continue;
      const out = so ? (so.rest ? { ...rest[k], value: so.rest } : rest[k + 1]) : v.includes("=") ? { ...rest[k], value: v.slice(v.indexOf("=") + 1) } : rest[k + 1];
      if (out && offPath(out.value)) hit("killswitch");
      if (!noOutput && (out ? !out.value : !b.maybe[k])) hit("unknown", "git --output without a file");
    }
    const { flags, plain, help, abbreviated } = gitOptions(sub, rest);
    if (help) return;
    // An abbreviated option that takes a value moves every later word; on push and clean the guard does not guess.
    if (abbreviated && (sub === "push" || sub === "clean")) hit("unknown", `abbreviated git ${sub} option`);
    const has = (re, ch) => flags.some((v) => re.test(v) || (ch && /^-[a-zA-Z0-9]$/.test(v) && v[1] === ch));
    // The last of -n / --dry-run / --no-dry-run wins; an abbreviated --no-d… turns dry-run off.
    let dry = false;
    for (const v of flags) { if (v === "-n" || v === "--dry-run") dry = true; else if (/^--no-d/.test(v)) dry = false; }
    let what = "", targets = null;
    if (sub === "reset" && has(/^--ha(rd?)?$/)) { what = "git reset --hard"; targets = plain; }
    if (sub === "clean" && has(/^--f(o(r(ce?)?)?)?$/, "f") && !dry) { what = "git clean -f"; targets = []; }
    if (sub === "push" && !dry) {
      if (has(/^--f(o(r(ce?)?)?)?$|^--mi(r(r(or?)?)?)?$/, "f") || plain.some((x) => x.value.startsWith("+"))) { what = "force push"; targets = plain; }
      // --force-with-lease (also abbreviated) stays allowed on a feature branch, not on main or master.
      else if (has(/^--force-w(i(t(h(-(l(e(a(se?)?)?)?)?)?)?)?)?(=|$)/) && plain.some((x) => /^(\S*:)?(refs\/heads\/)?(main|master)$/.test(x.value))) { what = "force push"; targets = plain; }
      else if (has(/^--del(e(te?)?)?$/, "d") || plain.some((x) => /^:./.test(x.value))) { what = "delete remote branch"; targets = plain; }
    }
    if (sub === "branch" && (has(/^-D$/, "D") || (has(/^--del(e(te?)?)?$/, "d") && has(/^--f(o(r(ce?)?)?)?$/, "f")))) { what = "git branch -D"; targets = plain; }
    if (!what) return;
    if (o.xargs) hit("unknown", what);
    if (moved && (!gitCwds || gitCwds.some((d) => this.outside(d)))) hit("forbidden-delete", "", moved.value);
    this.confirm(what, targets.map((x) => x.value), o);
  }

  deletes(what, targets, env, o, allowDot, apps = false) {
    if (o.xargs) hit("unknown", what);
    for (const t of targets) {
      const bad = this.forbidden(t, env, allowDot, apps);
      if (bad) hit("forbidden-delete", what, bad);
    }
    if (targets.some((t) => t.glob || t.brace)) hit("unknown", what);
    if (targets.length) this.confirm(what, targets.map((t) => t.value), o);
  }

  forbidden(t, env, allowDot, apps = false) {
    const v = t.value;
    if (t.dyn || /[$`]/.test(v)) return v;
    if (v === "") return "";
    // A confirmed rm -rf may name one of the folders outside the project that confirmableOutside names.
    if (apps && !t.glob && !t.brace && !t.ansi && path.isAbsolute(v) && !this.holdsBase(v) && confirmableOutside(v)) return "";
    let abs;
    // Absolute and ~ paths keep their ".." so that the physical reading walks them component by component.
    if (v === "~" || v.startsWith("~/")) abs = home() + v.slice(1);
    else if (v.startsWith("~")) return v;
    else if (!(allowDot && (v === "." || v === "./")) && /^(\/|\*|\.\.?\/?\*?)$/.test(v)) return v;
    else if (path.isAbsolute(v)) abs = v;
    else if (!env.cwds) return v;
    const all = abs ? this.paths.readings("/", abs) : env.cwds.flatMap((d) => this.paths.readings(d, v));
    return all.some((a) => this.outside(a)) ? v : "";
  }

  /**
   * A path that is home, root, outside the repository, or an ancestor of the repository or of home, both as written
   * and with the symlinks of its existing part resolved.
   */
  outside(abs) {
    const check = (a, base, h) => a === h || a === "/" || !inside(base, a) || encloses(a, base) || encloses(a, h);
    const real = this.paths.resolved(abs);
    // A path that is already physical is compared with the physical repository only.
    return (real !== abs && check(abs, this.base, home())) || check(real, this.paths.resolved(this.base), this.paths.resolved(home()));
  }

  confirm(what, targets, o) {
    const marker = o.marker || "";
    if (!marker) hit("irreversible", what, targets.join(" "));
    if (!targets.length) { if (marker.length < 3) hit("irreversible", what, ""); return; }
    const marks = markerWords(marker);
    if (!targets.every((t) => marks.has(norm(t)))) hit("irreversible", what, targets.join(" "));
  }
}

/**
 * Options of a git subcommand in order (one "-x" per letter of a bundle), the operands, whether --help is a real
 * option, and whether a long option was abbreviated. Read with the subcommand's option table; anything else is a flag.
 */
function gitOptions(sub, rest) {
  const b = bindOptions(rest, 0, gitTable(sub), "flag");
  return {
    flags: b.flags, plain: rest.filter((_, k) => b.role[k] === "operand"),
    help: rest.some((x, k) => x.value === "--help" && b.role[k] === "flag"), abbreviated: b.abbreviated,
  };
}

// Interpreter options that take the next word as a value, so that it is not read as the script path.
const CODE_VALUE = {
  node: ["rC", ["require", "import", "loader", "experimental-loader", "input-type", "env-file", "conditions", "title", "watch-path", "env-file-if-exists",
    "dns-result-order", "redirect-warnings", "test-reporter", "test-reporter-destination", "test-name-pattern", "test-skip-pattern", "test-concurrency", "test-timeout", "test-shard"]],
  bun: ["rc", ["preload", "cwd", "env-file", "config"]],
  python: ["WXQm", ["check-hash-based-pycs"]],
  ruby: ["rICE", ["encoding", "external-encoding", "internal-encoding", "disable", "enable", "backtrace-limit", "crash-report", "dump", "parser"]], perl: ["IMm", []], php: ["cdz", []], lua: ["l", []], osascript: ["ls", []],
};
// Interpreters whose option list the guard reads: options after which nothing is read as a program, and long
// options known to take no value. Any other long option is read both ways (flag, or taking the next word).
const CODE_STRICT = {
  node: [/^(-v|--version|-h|--help|--test|--run|--v8-options|-c|--check)$/,
    /^--(no-[\w-]+|test-only|watch|inspect|inspect-brk|inspect-wait|enable-source-maps|expose-gc|trace-warnings|trace-deprecation|trace-uncaught|throw-deprecation|pending-deprecation|abort-on-uncaught-exception|preserve-symlinks|preserve-symlinks-main|experimental-(strip-types|transform-types|vm-modules|test-coverage|detect-module|require-module|sqlite|wasm-modules|import-meta-resolve))$/],
  python: [/^(-V+|--version|-h|--help|--help-env|--help-xoptions|--help-all)$/, /^$/],
  ruby: [/^(-v|--version|-h|--help)$/, /^--(verbose|yjit|jit|disable-gems|enable-gems)$/],
  perl: [/^(-v|-V(:.*)?|-h|--version|--help)$/, /^$/],
};
// Inline-code letters of python/ruby/perl, and the letters before which a bundle ends because they take the rest
// of the word (or the next word) as their value: `-c'code'` is code, `-Mmodule` and `-i.bak` are not.
const INLINE = { python: ["c", "WXQm"], ruby: ["e", "rICEFxi"], perl: ["eE", "IMmCDFxi"] };
// Letters with an optional value that the bundle continues after (checked against ruby and perl): `-W0e`, `-0777e`,
// `-l012e`, `-Kue`, `-dte` and `-Ve` all run the -e code; `-W:name`, `-d:Mod` and `-V:name` take the rest of the word.
const OPTIONAL = {
  ruby: { 0: /^[0-7]*/, W: /^(:.*|[0-7]?)/, T: /^\d*/, K: /^.?/ },
  perl: { 0: /^(x[0-9a-fA-F]*|[0-7]*)/, l: /^[0-7]*/, d: /^t?([:=].*)?/, V: /^(:.*)?/ },
};
// A python program that only prints string literals (`print("rm -rf")`): it names a command without running one.
const PY_STRING = String.raw`(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')`;
const PY_PRINT = String.raw`print\(\s*(?:${PY_STRING}(?:\s*,\s*${PY_STRING})*\s*)?\)`;
const PRINTS_LITERALS = new RegExp(String.raw`^\s*${PY_PRINT}(?:\s*[;\n]\s*${PY_PRINT})*\s*;?\s*$`);
// A ruby or perl program that only prints string literals or the current line, optionally under `if /regex/`: double
// quotes and regexes hold no $, @, # or braces (no interpolation, no embedded code).
const RP_STRING = String.raw`(?:'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n$@#{}]|\\[^\n])*")`;
const RP_PRINT = String.raw`(?:print|puts)(?:\s*\(\s*(?:${RP_STRING}(?:\s*,\s*${RP_STRING})*)?\s*\)|\s+${RP_STRING}(?:\s*,\s*${RP_STRING})*)?(?:\s+if\s+\/(?:[^/\\\n$@#{}]|\\[^\n])*\/[imsx]*)?`;
const RP_PRINTS = new RegExp(String.raw`^\s*${RP_PRINT}(?:\s*[;\n]\s*${RP_PRINT})*\s*;?\s*$`);
// An awk program that only selects lines with a /regex/ and prints them, or prints line numbers, fields and string
// literals: no system(), getline, pipe or redirect, so it reads and prints only.
const AWK_ITEM = String.raw`(?:NR|FNR|NF|FILENAME|\$(?:\d+|NF)|"(?:[^"\\\n]|\\.)*")`;
const AWK_READS = new RegExp(String.raw`^\s*(?=\S)(?:\/(?:[^/\\\n]|\\.)+\/)?\s*(?:\{\s*print(?:\s+${AWK_ITEM}(?:\s*,?\s*${AWK_ITEM})*)?\s*;?\s*\})?\s*$`);

/**
 * Where each reading of an interpreter command line ends: "done" (nothing is read as a program), "script", or
 * "stdin". An unknown long option is also read as taking the next word.
 */
function codeReadings(key, values) {
  const [short, long] = CODE_VALUE[key] || ["", []];
  const [done, flag] = CODE_STRICT[key];
  const out = new Set();
  // Each option index is read once: every reading from the same index ends the same way (linear in the words).
  const seen = new Set();
  const read = (k) => {
    for (;;) {
      if (seen.has(k)) return;
      seen.add(k);
      if (k >= values.length || !isOpt(values[k])) break;
      const v = values[k];
      if (v === "--") { k++; break; }
      if (done.test(v.split("=")[0])) return out.add("done");
      if (v.startsWith("--")) {
        if (v.includes("=") || flag.test(v)) { k++; continue; }
        if (long.includes(v.slice(2))) { k += 2; continue; }
        read(k + 2);
        k++;
        continue;
      }
      const sv = shortValue(v, short);
      if (sv?.ch === "m" && key === "python") return out.add("done"); // -m runs a module
      k += sv && !sv.rest ? 2 : 1;
    }
    out.add(k < values.length && values[k] !== "-" ? "script" : "stdin");
  };
  read(0);
  return out;
}

/**
 * The code an interpreter runs: -e/-c text, an awk program, or stdin when no script file is named (or when some
 * reading of the options names none). null when every reading takes the program from a stdin the guard cannot read.
 */
function codeOf(name, values, o) {
  if (/awk$/.test(name)) {
    // -F <sep>, -v <var=value> (attached or the next word) and `--` come before the program.
    let k = 0;
    while (/^-[Fv]/.test(values[k] || "")) k += values[k].length === 2 ? 2 : 1;
    if (values[k] === "--") k++;
    return AWK_READS.test(values[k] || "") ? "" : values.join(" ");
  }
  const flag = {
    node: /^(-e|--eval|-p|--print)$/, bun: /^(-e|--eval|-p|--print)$/, deno: /^(-e|--eval|eval)$/,
    php: /^-r$/, osascript: /^-e$/, lua: /^-e$/, Rscript: /^-e$/, expect: /^-c$/,
  }[name];
  const key = /^python/.test(name) ? "python" : name;
  const [short, long] = CODE_VALUE[key] || ["", []];
  const code = [];
  let inPlace = false, script = null;
  // Every interpreter reads its options up to the script path (or "-", stdin); later words are the script's argv.
  for (let k = 0; k < values.length; k++) {
    const v = values[k];
    if (v === "-") { script = v; break; }
    if (v === "--") { script = values[k + 1] ?? null; break; }
    if (INLINE[key]) {
      // python, ruby and perl: python also stops at its -c code and at -m.
      if (!isOpt(v)) { script = v; break; }
      const sv = shortValue(v, INLINE[key].join(""), OPTIONAL[key]);
      if (sv && INLINE[key][0].includes(sv.ch)) {
        if (sv.rest || k + 1 < values.length) code.push(sv.rest || values[++k]);
        if (key === "python") break;
        continue;
      }
      if (sv?.ch === "m" && key === "python") break;
      if (sv?.ch === "i") inPlace = true;
      // A value in the next word is taken even when it starts with "-" (`python3 -W -cx`: -cx is the -W value).
      if ((sv && !sv.rest && short.includes(sv.ch)) || (v.startsWith("--") && !v.includes("=") && long.includes(v.slice(2)))) k++;
      continue;
    }
    // node also takes -pe and -ep (print and eval), which run the next word.
    if (flag && (flag.test(v) || (/^(node|bun)$/.test(key) && /^-(pe|ep)$/.test(v)))) { if (k + 1 < values.length) code.push(values[++k]); continue; }
    if (/^--(eval|print)=/.test(v)) { code.push(v.replace(/^--(eval|print)=/, "")); continue; }
    if (!isOpt(v)) {
      // `deno run` and `bun run` name the script next. After an unknown long option the word may be its value, so the
      // words after it are still read as options.
      if (/^(deno|bun)$/.test(key) && v === "run" && !values.slice(0, k).some((x) => !isOpt(x))) continue;
      const prev = values[k - 1] || "";
      const strict = CODE_STRICT[key];
      const unclear = /^--[^=]+$/.test(prev) && !long.includes(prev.slice(2)) && !(strict && (strict[0].test(prev) || strict[1].test(prev)));
      if (!unclear) { script = v; break; }
      continue;
    }
    const sv = shortValue(v, short);
    if ((sv && !sv.rest) || (v.startsWith("--") && !v.includes("=") && long.includes(v.slice(2)))) k++;
  }
  if (code.length) return (key === "python" ? PRINTS_LITERALS.test(code[0]) : /^(ruby|perl)$/.test(key) && !inPlace && RP_PRINTS.test(code.join("\n"))) ? "" : code.join("\n");
  if (CODE_STRICT[key]) {
    const ends = codeReadings(key, values);
    if (!ends.has("stdin")) return "";
    if (o.hasStdin()) { const text = o.stdin(); return key === "python" && PRINTS_LITERALS.test(text) ? "" : text; }
    // Every reading takes the program from a stdin the guard cannot see (inside a payload, stdin is the outer one).
    return ends.size === 1 && !o.depth ? null : "";
  }
  return !script || script === "-" ? o.stdin() : "";
}

const KNOWN = ["rm", "find", "git", "dd", "unlink", "rmdir", "xargs", "eval", "sh", "bash", "zsh", "dash", "ksh", "psql", "mysql", "sqlite3", "terraform", "kubectl"];
/** The known command a glob command word can match (linear-time matcher), or null. */
function globName(glob) {
  const toks = [];
  for (let k = 0; k < glob.length; k++) {
    const ch = glob[k];
    if (ch === "*") { if (toks[toks.length - 1] !== "*") toks.push("*"); }
    else if (ch === "?") toks.push("?");
    else if (ch === "[") {
      const e = glob.indexOf("]", k + 1);
      if (e < 0) return null;
      try { toks.push(new RegExp("[" + glob.slice(k + 1, e).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]")); } catch { return null; }
      k = e;
    } else toks.push({ ch });
  }
  const match = (name) => {
    let dp = Array(name.length + 1).fill(false);
    dp[0] = true;
    for (const t of toks) {
      const next = Array(name.length + 1).fill(false);
      if (t === "*") { let any = false; for (let j = 0; j <= name.length; j++) next[j] = any = any || dp[j]; }
      else for (let j = 1; j <= name.length; j++) next[j] = dp[j - 1] && (t === "?" || (t instanceof RegExp ? t.test(name[j - 1]) : t.ch === name[j - 1]));
      dp = next;
    }
    return dp[name.length];
  };
  return KNOWN.find(match) || null;
}

/**
 * New detections. Returns null or { rule, what, target }; rule is killswitch, forbidden-delete, irreversible or unknown.
 * `lx` is the top-level reading of cmd when the caller already has it; `stats`, when given, receives the work done
 * (dirs: the most possible directories, lookups: realpath calls, optionWords: wrapper option words read).
 * `lenient`: do not refuse text the bash reader finds unclosed (the host shell may not be bash).
 */
export function detect(cmd, cwd, root, lx = lex(cmd), stats = {}, lenient = false) {
  const d = new Detector(cwd, root, stats, lenient);
  // One top-level simple command with no substitution, pipe or redirection anywhere: nothing else runs in the call.
  const c0 = lx.cmds[0];
  d.lone = !lx.incomplete && lx.cmds.length === 1 && !c0.header && !c0.pipeIn && !c0.piped && !c0.subs.length && !c0.redirs.length
    && !c0.docs.length && !c0.strings.length && [...c0.words, ...c0.assigns].every((w) => !w.subs.length);
  try {
    d.walk(cmd, { cwds: [cwd], nested: false }, 0, lx);
    return null;
  } catch (e) {
    if (e instanceof Hit) return { rule: e.rule, what: e.what, target: e.target };
    throw e;
  } finally {
    stats.lookups = d.paths.lookups;
    stats.optionWords = d.memos.reduce((n, m) => n + m.size, 0);
  }
}

function shellOpts(words, i) {
  let cmode = false, noexec = false, j = i + 1;
  while (j < words.length) {
    const v = words[j].value;
    if (v === "--" || v === "-") { j++; break; }
    if (/^[-+][a-zA-Z]+$/.test(v)) {
      let extra = 0;
      for (let k = 1; k < v.length; k++) {
        if (v[k] === "o" || v[k] === "O") extra++;
        else if (v[k] === "c" && v[0] === "-") cmode = true;
        else if (v[k] === "n") noexec = v[0] === "-";
      }
      j += 1 + extra;
      continue;
    }
    if (v.startsWith("--")) {
      if (v === "--noexec" || v === "--no-execute") noexec = true;
      j += /^--(rcfile|init-file)$/.test(v) ? 2 : 1;
      continue;
    }
    break;
  }
  return { cmode, noexec, next: j };
}

// Extract the command string from `sh|bash|zsh|dash|ksh|mksh|fish -c "..."`, `eval ...`, or `script -c "..."` (also behind wrappers), ignoring `-n`.
function shellDashC(words) {
  const vals = words.map((w) => w.value);
  let i = 0;
  while (i < words.length) {
    const name = path.posix.basename(vals[i]);
    if (name === "script") {
      const [short, long] = WRAP_VALUE.script;
      const call = wrapperCall(words, i + 1, short, long, "c", ["command"]);
      if (call !== undefined) return call;
    }
    if (Object.hasOwn(WRAP_VALUE, name)) {
      const next = skipWrapArgs(vals, i, name);
      if (next <= i) return "";
      i = next;
      continue;
    }
    if (name === "eval") {
      let j = i + 1;
      if (vals[j] === "--") j++;
      return vals.slice(j).join(" ");
    }
    if (!/^(sh|bash|zsh|dash|ksh|mksh|fish)$/.test(name)) return "";
    const { cmode, noexec, next } = shellOpts(words, i);
    return cmode && !noexec ? vals[next] || "" : "";
  }
  return "";
}

// Extract sub-command word arrays from `find ... -exec|-execdir|-ok|-okdir <cmd> ;|+`.
function findExecCommands(words) {
  const vals = words.map((w) => w.value);
  const start = unwrapIndex(vals);
  if (path.posix.basename(vals[start] || "") !== "find") return [];
  const out = [];
  for (let i = start + 1; i < words.length; i++) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(vals[i])) continue;
    let j = i + 1;
    while (j < words.length && vals[j] !== ";" && vals[j] !== "+") j++;
    if (j > i + 1) out.push(words.slice(i + 1, j));
    i = j;
  }
  return out;
}

/** True when a command runs an opaque shell/eval/xargs/ssh/tmux/node -e/find -exec (or sudo -s/-i) that could hide a heavy job. */
export function hasOpaqueHeavyRunner(lx) {
  const jsValue = /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--title|--input-type|--env-file|--watch-path|--preload|--cwd|--config|-c|--import-map|--lock|--cert)$/;
  const hasJsEval = (rest) => {
    for (let k = 0; k < rest.length; k++) {
      const v = rest[k];
      if (v === "--" || !isOpt(v)) return false;
      if (/^(-e|--eval|-p|--print|-pe|-ep)$/.test(v) || /^--(eval|print)=/.test(v)) return true;
      if (jsValue.test(v)) k++;
    }
    return false;
  };
  const visit = (cmds, depth) => {
    if (depth > 4) return false;
    for (const c of cmds) {
      if (c.words.length && !c.header) {
        const vals = c.words.map((w) => w.value);
        let i = 0;
        while (i < vals.length) {
          const name = path.posix.basename(vals[i]);
          if (name === "sudo") {
            for (let k = i + 1; k < vals.length && isOpt(vals[k]) && vals[k] !== "--"; k++) {
              if (/^--(shell|login)$/.test(vals[k])) return true;
              const sv = shortValue(vals[k], WRAP_VALUE.sudo[0]);
              if (/[si]/.test(vals[k].slice(1, sv ? vals[k].length - sv.rest.length - 1 : vals[k].length))) return true;
              if (sv && !sv.rest) k++;
            }
          }
          if (name === "xargs") return true;
          if (!Object.hasOwn(WRAP_VALUE, name)) break;
          const next = skipWrapArgs(vals, i, name);
          if (next <= i) break;
          i = next;
        }
        const head = path.posix.basename(vals[i] || "");
        const rest = vals.slice(i + 1);
        if (SHELLS.has(head) && !shellOpts(c.words, i).noexec) return true;
        if (/^(eval|xargs|ssh|tmux)$/.test(head)) return true;
        if (/^(node|bun|deno)$/.test(head) && hasJsEval(rest)) return true;
        if (head === "find" && rest.some((v) => /^-(exec|execdir|ok|okdir)$/.test(v))) return true;
      }
      for (const w of c.words) for (const s of w.subs) if (visit(lex(s, true).cmds, depth + 1)) return true;
    }
    return false;
  };
  return visit(lx.cmds, 0);
}

/** Simple commands of a shell text (top level, from `lx` when given, `sh -c`/`eval`/`find -exec` strings, and substitutions), for heavy-job detection. */
export function commandWords(cmd, lx = lex(cmd)) {
  const out = [];
  const visit = (cmds, depth) => {
    if (depth > 4) return;
    for (const c of cmds) {
      if (c.words.length && !c.header) {
        out.push(c.words);
        const inner = shellDashC(c.words);
        if (inner) visit(lex(inner, true).cmds, depth + 1);
        for (const sub of findExecCommands(c.words)) {
          out.push(sub);
          const subInner = shellDashC(sub);
          if (subInner) visit(lex(subInner, true).cmds, depth + 1);
        }
      }
      for (const w of c.words) for (const s of w.subs) visit(lex(s, true).cmds, depth + 1);
    }
  };
  visit(lx.cmds, 0);
  return out;
}
