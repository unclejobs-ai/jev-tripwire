// Shell guard and heavy lock tests. Nothing here runs a destructive command: inputs are only passed to
// evaluateToolCall as strings. HOME and TMPDIR are throwaway directories (fixture-env), and `ps` is a fake on PATH.
import { HOME } from "./fixture-env.test.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";

const BIN = path.join(HOME, "bin");
fs.mkdirSync(BIN);
// -Ao lists $GUARD_TEST_PS; -p prints $GUARD_TEST_START (or START when the pid is alive); GUARD_TEST_PS_FAIL makes ps fail.
const START = "Thu Jan  1 00:00:00 2026";
fs.writeFileSync(path.join(BIN, "ps"), [
  "#!/bin/sh",
  '[ -n "$GUARD_TEST_PS_FAIL" ] && exit 2',
  'if [ "$1" = "-p" ]; then',
  '  if [ -n "$GUARD_TEST_START" ]; then printf "%s\\n" "$GUARD_TEST_START"; exit 0; fi',
  `  kill -0 "$2" 2>/dev/null && { printf "%s\\n" "${START}"; exit 0; }`,
  "  exit 1",
  "fi",
  'printf "%s\\n" "$GUARD_TEST_PS"',
  "",
].join("\n"), { mode: 0o700 });
process.env.PATH = BIN + path.delimiter + process.env.PATH;
process.env.JEV_TRIPWIRE_LANG = "en";

const k = await import("./tripwire.mjs");
const { legacyCheck, detect, switchMentionOnly } = await import("./guard.mjs");
const { lex } = await import("./shell.mjs");
const cases = JSON.parse(fs.readFileSync(new URL("./guard-cases.json", import.meta.url), "utf8"));
const switchCases = JSON.parse(fs.readFileSync(new URL("./switch-cases.json", import.meta.url), "utf8"));

function repo() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jev-tripwire-")));
  execFileSync("git", ["init", "-q", d]);
  return d;
}
const d = repo();
const bash = (command, cwd = d) => k.evaluateToolCall({ tool: "Bash", input: { command }, cwd });
function setEnv(t, key, value) {
  const prev = process.env[key];
  if (value === undefined) delete process.env[key]; else process.env[key] = value;
  t.after(() => { if (prev === undefined) delete process.env[key]; else process.env[key] = prev; });
}
const lockDir = () => k.heavyLockDir();
const clearLock = () => fs.rmSync(lockDir(), { recursive: true, force: true });
const age = (p, ms = 6000) => { const past = new Date(Date.now() - ms); fs.utimesSync(p, past, past); };
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;
// An owner record as heavy run writes it (the old layout has no format).
const record = (fields) => JSON.stringify({ start: START, format: 2, cmd: "build", at: "2026-01-01T00:00:00Z", ...fields });
const oldRecord = (fields) => JSON.stringify({ start: "Sat Dec  6 18:00:00 2026", cmd: "build", at: "2026-01-01T00:00:00Z", ...fields });

test("HOME is a throwaway directory", () => {
  assert.equal(os.homedir(), HOME);
  assert.ok(!HOME.startsWith(path.join(os.userInfo().homedir, ".jev-tripwire")));
});

test("every bypass found in the hunt is blocked", () => {
  for (const command of cases.mustBlockHunt) assert.ok(bash(command).block, JSON.stringify(command));
});

test("every review finding input is blocked", () => {
  for (const command of cases.mustBlockReview) assert.ok(bash(command).block, JSON.stringify(command));
});

test("everyday commands and prose pass", () => {
  for (const command of cases.mustPass) assert.deepEqual(bash(command), {}, JSON.stringify(command));
});

test("every input from the third review round is blocked", () => {
  for (const command of cases.mustBlockReview3) assert.ok(bash(command).block, JSON.stringify(command));
});

test("option values and plain text from the third review round pass", () => {
  for (const command of cases.mustPassReview3) assert.deepEqual(bash(command), {}, JSON.stringify(command));
});

test("every input from the fourth review round is blocked", () => {
  for (const command of cases.mustBlockReview3b) assert.ok(bash(command).block, JSON.stringify(command));
});

test("read-only git formats from the fourth review round pass", () => {
  for (const command of cases.mustPassReview3b) assert.deepEqual(bash(command), {}, JSON.stringify(command));
});

test("every gap from the fifth review round is blocked", () => {
  for (const command of cases.mustBlockReview3c) assert.ok(bash(command).block, JSON.stringify(command));
});

test("newline escapes, git search values, bash shifts, backup names, sudo help and inline code from the fifth review round pass", () => {
  for (const command of cases.mustPassReview3c) assert.deepEqual(bash(command), {}, JSON.stringify(command));
});

test("fifth review round: the same reading holds for nearby spellings", () => {
  for (const command of [
    "printf 'x\\n' | sh -n", "echo -e 'ls\\tx' | sh", "git log -S '--output' -1", "git log --author '--output=x' -1",
    "zsh -c '(( (1 << 2) == 4 )) && echo ok'", "printf '%s' ok > ./.jev-tripwire/./off.bak", "echo x > ~/.jev-tripwire/offline",
    "perl -le'print 1'", "python3 -Bc'print(1)'", "perl -V", "ruby -e'puts 1' file.rb",
  ]) assert.deepEqual(bash(command), {}, command);
  for (const command of [
    "printf '\\x72m -rf ~' | sh", "printf '\\162m -rf ~' | bash", "echo -e '\\u0072m -rf ~' | sh", "printf 'rm -rf ~\\n' | sh",
    "git log --grep x --output .jev-tripwire/off", "sh -c '(( 1 << 2 ))'", "(( 1 << 2 ))", "echo x > .jev-tripwire/./off", "echo x > .jev-tripwire/off/",
    "sudo -h ls", "python3 -c'import os; os.system(\"rm -rf ~\")'", "perl -e'system(\"rm -rf ~\")'",
    "echo 'system(\"rm -rf ~\")' | perl -MFile::Temp", "echo 'import os; os.system(\"rm -rf ~\")' | python3 - -cx",
    "zsh -n -o EXEC -c 'rm -rf ~'", "zsh -n +o No_Exec -c 'rm -rf ~'", "bash -n -eo pipefail +o noexec -c 'rm -rf ~'",
  ]) assert.ok(bash(command).block, command);
  // Interpreter option readings are linear: many unknown long options neither slow the guard nor hide stdin.
  const t0 = performance.now();
  assert.deepEqual(bash("node " + "--x ".repeat(200) + "app.js"), {});
  assert.ok(bash("echo 'rm -rf ~' | node " + "--x y ".repeat(200)).block);
  assert.ok(performance.now() - t0 < 100);
});

test("every gap from the sixth review round is blocked", () => {
  for (const command of cases.mustBlockReview3d) assert.ok(bash(command).block, JSON.stringify(command));
});

test("literal-only python prints and program arguments from the sixth review round pass", () => {
  for (const command of cases.mustPassReview3d) assert.deepEqual(bash(command), {}, JSON.stringify(command));
});

test("sixth review round: the same reading holds for nearby spellings", () => {
  for (const command of [
    "python3 -c 'print(\"rm -rf ~\", \"x\"); print(\"git reset --hard\")'", "python3 cli.py -c'rm -r cache'", "python3 -m pytest -c 'rm -rf x'",
    "git log -1 --grep '--output'", "git log -S '--output' -1", "git log --grep '--output=.jev-tripwire/./off'", "sudo -h", "zsh -n -o noexec -c 'rm -rf ~'", "zsh -n --no-exec -c 'rm -rf ~'",
    "bash -c 'eval \"(( 1 << 2 ))\"'", "time ! printf 'ok\\n' | sh",
  ]) assert.deepEqual(bash(command), {}, command);
  for (const command of [
    "python3 -c 'print(\"rm -rf ~\")' | sh", "python3 -c 'print(\"x\"); import os; os.system(\"rm -rf ~\")'",
    "python3 -c 'print(\"x\") or exec(\"rm -rf\")'", "python3 -W ignore -c 'import os; os.system(\"rm -rf ~\")'",
    "ruby -e 'p 1' -e 'system(\"rm -rf ~\")'", "echo x | ruby -F -e'system(\"rm -rf ~\")'", "perl -I lib -e 'system(\"rm -rf ~\")'",
    "git log -S x --output .jev-tripwire/./off", "git shortlog --committer --output .jev-tripwire/./off",
    "zsh -O -c 'rm -rf ~'", "find . -exec sudo -h \\;", "nohup printf '\\x72m -rf ~' | sh",
    "bash -c 'sh -c \"(( 1 << 2 ))\"'", "bash -c 'script -c \"(( 1 << 2 ))\"'",
  ]) assert.ok(bash(command).block, command);
});

test("every gap from the seventh review round is blocked", () => {
  for (const command of cases.mustBlockReview3e) assert.ok(bash(command).block, JSON.stringify(command));
});

test("git search and format values from the seventh review round pass", () => {
  for (const command of cases.mustPassReview3e) assert.deepEqual(bash(command), {}, JSON.stringify(command));
});

test("seventh review round: the same reading holds for nearby spellings", () => {
  for (const command of [
    "ruby -W:deprecated -e 'p 1'", "perl -V:cc", "perl -d:NYTProf script.pl", "perl -0777 -ne 'print' f.txt", "ruby -Ku -e 'p 1'",
    "perl -pi -e 's/a/b/' f.txt", "ruby --encoding UTF-8 script.rb", "zsh -oerr_exit -c 'echo hi'", "zsh -n -o_no_exec -c 'rm -rf ~'",
    "git commit -m '--output'", "env -S 'sudo -h'", "xargs env -S 'ls -la'",
  ]) assert.deepEqual(bash(command), {}, command);
  for (const command of [
    "ruby --crash-report x -e 'system(\"rm -r ~\")'", "ruby -Kue 'system(\"rm -r ~\")'", "perl -dte 'system(\"rm -r ~\")'",
    "perl -0x1fpE 'system(\"rm -r ~\")'", "zsh -n --e-x-e-c -c 'rm -rf ~'", "zsh -n -oe-x-e-c -c 'rm -rf ~'",
    "git revert --output=.jev-tripwire/./off HEAD", "git archive --output=.jev-tripwire/./off HEAD", "git lg --output .jev-tripwire/./off",
    "git log -S '--output' --output .jev-tripwire/./off", "git log --output", "xargs watch sudo -h", "printf 'a\\n' | xargs ssh host sudo -h",
  ]) assert.ok(bash(command).block, command);
});

test("every gap from the eighth review round is blocked", () => {
  for (const command of cases.mustBlockReview3f) assert.ok(bash(command).block, JSON.stringify(command));
});

test("xargs -I help calls and literal ruby/perl prints from the eighth review round pass", () => {
  for (const command of cases.mustPassReview3f) assert.deepEqual(bash(command), {}, JSON.stringify(command));
});

test("eighth review round: the same reading holds for nearby spellings", () => {
  for (const command of [
    "printf '%s\\n' 2 | xargs -I{} watch -n {} sudo -h", "printf '%s\\n' C | xargs -0I{} env -S 'LC_ALL={} sudo -h'",
    "ruby -ne 'print if /rm -rf/' f.txt", "perl -e 'print(\"rm -rf x\"); print \"y\"'", "perl -e 'print \"a\", \"rm -rf x\"'",
    "git log --oneline --grep '--output'", "git log --oneline --grep '--output' notes.txt", "git blame --output x.txt README.md",
    "zsh -n -1 -c 'rm -rf ~'", "zsh -n -0onoexec -c 'rm -rf ~'",
  ]) assert.deepEqual(bash(command), {}, command);
  for (const command of [
    "xargs sudo -h", "xargs -I{} sudo -h {}", "xargs -I{} env -S 'sudo -h {}'", "xargs -I{} -n1 sudo -h", "xargs -I{} -L1 sudo -h",
    "xargs -lI{} sudo -h", "xargs -J% sudo -h",
    "perl -ne 'print if /(?{ system \"rm -rf ~\" })/'", "perl -e 'print \"@{[ system q(rm -rf ~) ]}\"'",
    "ruby -e 'puts \"#{system %q(rm -rf ~)}\"'", "perl -e 'print \"rm -rf ~\"' | sh", "ruby -e 'puts \"x\"; system(\"rm -rf ~\")'",
    "perl -e 'print `rm -rf ~`'", "perl -e 'print qx(rm -rf ~)'", "ruby -e 'puts \"rm -rf\" if system(\"rm -rf ~\")'",
    "git log --grep -- --output=.jev-tripwire/./off",
    "git grep --output .jev-tripwire/./off", "git branch --output=.jev-tripwire/./off", "git shortlog --committer --output .jev-tripwire/./off",
    "zsh -n -9oexec -c 'rm -rf ~'", "zsh -n +9onoexec -c 'rm -rf ~'", "zsh -n -0 -o exec -c 'rm -rf ~'", "zsh -n -1 +n -c 'rm -rf ~'",
  ]) assert.ok(bash(command).block, command);
});

test("every gap from the ninth review round is blocked", () => {
  for (const command of cases.mustBlockReview3g) assert.ok(bash(command).block, JSON.stringify(command));
});

test("git searches after known flags from the ninth review round pass", () => {
  for (const command of cases.mustPassReview3g) assert.deepEqual(bash(command), {}, JSON.stringify(command));
});

test("bypasses found in the whole-branch reviews are blocked", () => {
  for (const command of cases.mustBlockFull) assert.ok(bash(command).block, JSON.stringify(command));
});

test("read-only forms from the whole-branch reviews pass", () => {
  for (const command of cases.mustPassFull) assert.deepEqual(bash(command), {}, JSON.stringify(command));
});

test("kill switch: a command that only names it as text passes; one that sets, creates, writes or runs it blocks", () => {
  for (const command of switchCases.mentionsPass) {
    assert.equal(legacyCheck(command, d, d)?.rule, "killswitch", `the old text check blocked it: ${command}`);
    assert.deepEqual(bash(command), {}, command);
  }
  for (const command of switchCases.writesBlock) {
    assert.ok(legacyCheck(command, d, d), `the old text check blocked it: ${command}`);
    assert.ok(bash(command).block, command);
    assert.ok(k.evaluateToolCall({ tool: "PowerShell", input: { command }, cwd: d }).block, `PowerShell: ${command}`);
  }
  // PowerShell has no bash reading, so any text naming the switch still blocks there.
  for (const command of switchCases.mentionsPass) assert.ok(k.evaluateToolCall({ tool: "PowerShell", input: { command }, cwd: d }).block, `PowerShell: ${command}`);
});

test("a block of the original check always stands, except a kill-switch name used only as text", () => {
  for (const command of cases.originalBlocks) assert.ok(legacyCheck(command, d, d) && bash(command).block, command);
  // Property: across every fixture, whatever the original check blocks stays blocked, unless the only reason was the
  // switch name and the bash reading shows it is text (switchMentionOnly), or the words of an irreversible command are
  // quoted text that a printing command holds (destructiveTextOnly; mustPassQuoteOnly).
  // Papercut #662: for bash, a target with escaped spaces is read as the words the shell reads (the text reading
  // split it at the backslash). Confirmed app bundles need a folder and are covered in their own test below.
  const literalOnly = ["rm -rf build\\ dir # jev-tripwire:confirmed \"build dir\"", "rm -rf build\\ dir/x # jev-tripwire:confirmed 'build dir/x'"];
  for (const command of literalOnly) assert.ok(legacyCheck(command, d, d) && !legacyCheck(command, d, d, () => lex(command)) && !bash(command).block, command);
  for (const command of [...Object.values(cases).flat(), ...switchCases.writesBlock, ...literalOnly]) {
    const v = legacyCheck(command, d, d);
    if (v && !(v.rule === "killswitch" && switchMentionOnly(lex(command))) && !cases.mustPassQuoteOnly.includes(command) && !literalOnly.includes(command)) assert.ok(bash(command).block, command);
  }
});

test("a command the shell cannot read is blocked", () => {
  for (const command of ['echo "unfinished', "echo 'open", "echo $(ls", "echo `ls", "echo $'tab"]) {
    assert.match(bash(command).block || "", /unreadable command/, command);
  }
  for (const command of ['echo "done"', "echo $(ls)", "echo `ls`"]) assert.deepEqual(bash(command), {}, command);
});

test("PowerShell gets the original check only, and an unknown host is not refused for PowerShell escapes", () => {
  const call = (tool, command) => k.evaluateToolCall({ tool, input: { command }, cwd: d });
  for (const command of ['Write-Output "one`tTwo"', "Get-ChildItem -Path . `\n  -Recurse", 'Write-Output "cost `$5"']) {
    assert.deepEqual(call("PowerShell", command), {}, command);
    assert.deepEqual(call("run_command", command), {}, command);
  }
  assert.match(call("Bash", 'Write-Output "one`tTwo"').block, /unreadable command/);
  assert.match(call("run_command", "echo `ls").block, /unreadable command/);
  assert.match(call("PowerShell", "rm -rf ~").block, /forbidden target/);
  assert.match(call("run_command", 'bash -c "rm -rf ~" `t').block, /rm -rf/);
});

test("literal python stdin prints, git searches after --no- flags and literal or variable output files pass; a kill-switch output blocks", () => {
  for (const command of ["python3 - <<'PY'\nprint(\"rm -rf is dangerous\")\nPY", "git log --no-show-signature --grep '--output='",
    "git log --no-use-mailmap --no-follow --grep '--output=' -- a", "find . -name x -fprint out.txt", "git archive -o out.tar HEAD", "git archive -9vo out.tar HEAD",
    "git diff --output=\"$report\"", 'git archive --output "$archive" HEAD', 'git archive -o "$f" HEAD', "git log --no-show-signature --output=\"$x\""]) {
    assert.deepEqual(bash(command), {}, command);
  }
  for (const command of ["python3 - <<'PY' | bash\nprint(\"rm -rf ~\")\nPY", "python3 - <<'PY'\nimport os; print(\"rm -rf x\")\nPY"]) {
    assert.ok(bash(command).block, command);
  }
  for (const command of ["find . -name x -fprint .jev-tripwire//off", "find . -fprintf ./.jev-tripwire/./off %p", "find . -fls x/../.jev-tripwire/off",
    "git archive -o .jev-tripwire/./off HEAD", "git archive -vo.jev-tripwire//off HEAD", "git archive --output .jev-tripwire//off HEAD"]) {
    assert.match(bash(command).block, /kill switch/, command);
  }
});

test("env -C and sudo -D move the directory a delete runs in", () => {
  for (const command of ["env -C core rm -rf build # jev-tripwire:confirmed build", "sudo --chdir=core rm -rf build # jev-tripwire:confirmed build"]) {
    assert.deepEqual(bash(command), {}, command);
  }
  for (const command of ["env --chdir=/ rm -rf build # jev-tripwire:confirmed build", "sudo -D.. rm -rf build # jev-tripwire:confirmed build"]) {
    assert.match(bash(command).block, /forbidden target/, command);
  }
});

test("chained cd and long argument lists are read in bounded work", () => {
  const chain = (n) => Array.from({ length: n }, (_, i) => "cd d" + i).join(" && ") + " && rm -rf build # jev-tripwire:confirmed build";
  // Every cd may fail, so the possible directories double: 5 cds give 32, which are read; past 32 they are unknown
  // and a relative delete blocks.
  assert.deepEqual(bash(chain(5)), {});
  assert.match(bash(chain(6)).block, /forbidden target/);
  const work = (command) => { const stats = {}; detect(command, d, d, undefined, stats); return stats; };
  // The bounds are counts of work, not times: possible directories, realpath lookups (each path once per call), and
  // option words read by wrappers (each word once, however many unknown long options branch).
  let stats = work(chain(30));
  assert.ok(stats.dirs <= 33 && stats.lookups <= 80, JSON.stringify(stats));
  stats = work("cd a && ".repeat(20) + "rm -rf build # jev-tripwire:confirmed build");
  assert.ok(stats.dirs <= 21 && stats.lookups <= 64, JSON.stringify(stats));
  stats = work("env " + "--ignore-environment ".repeat(3000) + "printf hi");
  assert.ok(stats.optionWords <= 3002, JSON.stringify(stats));
  stats = work("sudo " + "--x y ".repeat(1000) + "ls");
  assert.ok(stats.optionWords <= 2 * 2002, JSON.stringify(stats));
  assert.deepEqual(bash("cd d0 && cd d1 && rm -rf build # jev-tripwire:confirmed build"), {});
  // A loose warmed latency smoke check only.
  const bulk = "git ls-files -- " + Array.from({ length: 35000 }, (_, i) => "core/f" + i + ".mjs").join(" ");
  bash(bulk);
  const t0 = performance.now();
  assert.deepEqual(bash(bulk), {});
  assert.ok(performance.now() - t0 < 500, `a 35,000-argument command took ${performance.now() - t0} ms`);
});

test("ninth review round: the same reading holds for nearby spellings", () => {
  for (const command of [
    "git log --oneline --grep --output .jev-tripwire/./off", "git log --fixed-strings --grep '--output=.jev-tripwire/./off'",
    "git shortlog -sn --grep '--output='", "git grep -nF -e '--output=.jev-tripwire/./off'",
    "git tag -l --format '--output=.jev-tripwire/./off'", "git log --oneline --output -- core",
    "git archive -v --output -- --output out.tar HEAD", "printf C | xargs -I{} env -S 'LC_ALL={} sudo -h'",
  ]) assert.deepEqual(bash(command), {}, command);
  for (const command of [
    "git log -n -S --output=.jev-tripwire/./off", "git log --exclude --grep -- --output=.jev-tripwire/./off",
    "git log --since --output -- --output=.jev-tripwire/./off", "git log --oneline --output -- --output=.jev-tripwire/./off",
    "git grep -f --output=.jev-tripwire/./off", "git tag -m --format --output=.jev-tripwire/./off",
    "echo a | xargs -I{} xargs -I% sudo -h", "parallel watch xargs -I{} sudo -h ::: host",
    "echo host | xargs env -S 'watch xargs -I{} sudo -h'",
  ]) assert.ok(bash(command).block, command);
});

test("git options: exact names, value binding by prefix, valid short bundles only", () => {
  for (const command of [
    "git branch --list --format '- %(refname:short) (Date: %(committerdate:short))'",
    "git branch --list --format='- %(refname:short) (Date: %(committerdate:short))'",
    "git branch --list --form '- %(refname:short) (Date: x)'", "git branch --sort -committerdate",
    "git log --output=changes.txt -n 1", "git push --push-option '-f' origin topic", "git log --output \"$F\"",
  ]) assert.deepEqual(bash(command), {}, command);
  for (const command of [
    "git branch -D topic", "git branch -fD topic", "git push --push-o x --forc origin main", "git push --exe x origin main",
    "git clean --excl x -n", "git log --output ./.jev-tripwire/./off -n 1", "git log --outp=.jev-tripwire/../.jev-tripwire/off",
    "git diff --output= > out.txt", "echo x > ./.jev-tripwire/./off", "echo x >> .jev-tripwire//off",
  ]) assert.ok(bash(command).block, command);
});

test("a path through a symlink and .. is checked where the kernel goes", () => {
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jev-tripwire-outside-")));
  fs.mkdirSync(path.join(outside, "nested"));
  fs.mkdirSync(path.join(outside, "sentinel"));
  fs.mkdirSync(path.join(d, "sentinel"), { recursive: true });
  fs.mkdirSync(path.join(d, "real"), { recursive: true });
  fs.symlinkSync(path.join(outside, "nested"), path.join(d, "hop"));
  try {
    assert.match(bash("rm -rf hop/../sentinel # jev-tripwire:confirmed hop/../sentinel").block, /forbidden target/);
    assert.match(bash("cd -P hop/.. && rm -rf sentinel # jev-tripwire:confirmed sentinel").block, /forbidden target/);
    assert.match(bash("cd hop && rm -rf ../sentinel # jev-tripwire:confirmed ../sentinel").block, /forbidden target/);
    assert.match(bash("git -C hop/.. reset --hard # jev-tripwire:confirmed x").block, /forbidden target/);
    assert.deepEqual(bash("rm -rf real/../sentinel # jev-tripwire:confirmed real/../sentinel"), {});
    // A cd may fail, so ../sentinel may also be read from the project root.
    assert.match(bash("cd real && rm -rf ../sentinel # jev-tripwire:confirmed ../sentinel").block, /forbidden target/);
  } finally {
    fs.unlinkSync(path.join(d, "hop"));
  }
});

test("an absolute or ~ path through a symlink and .. is checked where the kernel goes", () => {
  // Everything lives under the throwaway HOME: a repository with hop -> outside/nested, and outside/sentinel.
  const r = fs.mkdtempSync(path.join(HOME, "proj-"));
  execFileSync("git", ["init", "-q", r]);
  const outside = fs.mkdtempSync(path.join(HOME, "outside-"));
  fs.mkdirSync(path.join(outside, "nested"));
  fs.mkdirSync(path.join(outside, "sentinel"));
  fs.mkdirSync(path.join(r, "sentinel"));
  fs.mkdirSync(path.join(r, "real"));
  fs.symlinkSync(path.join(outside, "nested"), path.join(r, "hop"));
  const rel = "~/" + path.basename(r);
  const run = (command) => bash(command, r);
  for (const p of [r + "/hop/../sentinel", rel + "/hop/../sentinel"]) {
    assert.match(run(`rm -rf ${p} # jev-tripwire:confirmed ${p}`).block, /forbidden target/, p);
  }
  assert.match(run(`cd -P ${rel}/hop/.. && rm -rf sentinel # jev-tripwire:confirmed sentinel`).block, /forbidden target/);
  assert.match(run(`cd ${r}/hop/.. && rm -rf sentinel # jev-tripwire:confirmed sentinel`).block, /forbidden target/);
  assert.match(run(`git -C ${rel}/hop/.. reset --hard # jev-tripwire:confirmed x`).block, /forbidden target/);
  for (const p of [r + "/real/../sentinel", rel + "/real/../sentinel"]) {
    assert.deepEqual(run(`rm -rf ${p} # jev-tripwire:confirmed ${p}`), {}, p);
  }
});

test("unclear wrapper, interpreter, find and shell options block instead of guessing", () => {
  for (const command of [
    "sudo -hhost git -C . reset --hard", "sudo -h host ls", "sudo -Ah ls", "find -f. -print", "find -f ~ -- -delete", "find -Q -delete # jev-tripwire:confirmed .",
    "echo \"require('child_process').execSync('rm -rf ~')\" | node --some-new-flag app.js", "node", "python3 -", "bash -n -c 'set +n; rm -rf ~'", "bash -n +n -c 'echo hi'",
    "(( 1 << 2 ))", "time printf '\\x72m -rf ~' | bash", "coproc job { rm -rf ~; }",
    "command echo -e '\\x72m -rf ~' | sh",
    // GNU primaries BSD find reads as `-f <path>`, and start paths read from a file: a delete over them is unclear.
    "find -false -delete # jev-tripwire:confirmed .", "find -files0-from paths.nul -delete # jev-tripwire:confirmed .", "find -fstype x ~ -delete # jev-tripwire:confirmed .",
  ]) assert.ok(bash(command).block, command);
  for (const command of [
    "sudo -u root ls", "find -f . -print", "ssh host 'python3 -' < job.py", "sudo -hhost ls", "sudo -udeploy ls", "node --no-warnings app.js", "node --some-new-flag app.js",
    "find -name '*.log' -delete # jev-tripwire:confirmed .", "node --test", "node --experimental-strip-types x.ts", "node --version",
    "python3 -V", "python3 -m pytest -q", "python3 script.py", "python3 < script.py", "echo 'print(1)' | python3",
    "node --test-reporter spec --test", "bash -n script.sh", "bash -n -c 'rm -rf ~'", "(( n += 1 ))", "time (( n += 1 ))",
    "echo ls | sh", "printf '%s\\n' ls | sh", "sudo -h", "true; : ok", "[ -f x ] && echo yes", "find . -name '*.log' -delete # jev-tripwire:confirmed .",
    "find -files0-from paths.nul -maxdepth 0 -print", "find -false -print", "find -fstype nfs -print", "find -fls out.txt -name x",
    "find -fprintf report.txt '%p\\n'", "find -fprint0 list.bin -name x",
  ]) assert.deepEqual(bash(command), {}, command);
  // The file -fprintf writes is still checked, and a delete led by it is still unclear.
  for (const command of [`find -fprintf ${".jev-tripwire/" + "off"} '%p'`, "find -fprintf x '%p' -delete # jev-tripwire:confirmed ."]) assert.ok(bash(command).block, command);
});

test("env -S splits only its own string; the words after it stay whole", () => {
  for (const command of [`env -S 'printf %s' "don't"`, `env --split-string='printf %s' "it's"`, `env -S'printf %s\\n' "a b" "don't"`]) {
    assert.deepEqual(bash(command), {}, command);
  }
  for (const command of [`env -S 'rm -rf' "$HOME"`, `env -S 'sh -c' 'rm -rf ~'`, `env -S 'git push' --force origin main`, `env -S "bash -c" "git reset --hard"`]) {
    assert.ok(bash(command).block, command);
  }
});

test("a command that writes or runs the text it names is blocked", () => {
  for (const command of [
    "git clean -fdn", "git clean -f --dry-run", "git push --dry-run --force origin main", "git push -n -f origin main",
    "dd if=/dev/zero of=/dev/null bs=1m count=1", "dd if=disk.img of=/dev/stdout bs=1m count=1",
    'echo "DROP TABLE x" > q.sql', 'echo "DROP TABLE x" >> notes.sql', "printf 'DROP TABLE x' > a.sql && cat a.sql",
    'rg "DROP TABLE" . | tee out.txt', 'rg "DROP TABLE" . | sort -o out.txt', 'echo "DROP TABLE x" | uniq - out.txt',
    'git log --grep="DROP TABLE" --output q.sql', 'git log --grep="DROP TABLE" --output=q.sql', 'rg --pager less "DROP TABLE" .',
    'echo "DROP TABLE x" 2> q.sql', 'echo "DROP TABLE x" &> q.sql', 'echo "DROP TABLE x" <> q.sql',
    'find . -name "*.sql" -exec grep -l "DROP TABLE" {} + -fprint out', 'git stash list | grep "drop table"',
    "gh release download v1 --output .jev-tripwire/" + "off",
  ]) assert.ok(bash(command).block, command);
});

test("a pipe stays a pipe across a newline or a comment", () => {
  for (const command of ["echo 'rm -rf ~' |\n  sh", "echo 'rm -rf ~' | # run it\n  sh", "echo 'DROP TABLE x' |\n\n psql"]) {
    assert.ok(bash(command).block, command);
  }
});

test("a glob command word is matched in linear time", () => {
  for (const command of ["*".repeat(30) + "z", "?*".repeat(30) + "z", "/bin/" + "*".repeat(200) + "x -rf build"]) {
    const t0 = performance.now();
    bash(command);
    assert.ok(performance.now() - t0 < 50, command);
  }
  assert.ok(bash("/bin/r* -rf build").block);
});

test("confirmation markers apply to their own line and their own command", () => {
  const pass = (c) => assert.deepEqual(bash(c), {}, c);
  const block = (c, re) => { const v = bash(c).block; assert.ok(v, c); if (re) assert.match(v, re, c); };
  pass("rm -rf build # jev-tripwire:confirmed build");
  pass("ls\nrm -rf build # jev-tripwire:confirmed build");
  // The original check reads one marker for the whole input, so two marked lines still block.
  block("rm -rf dist # jev-tripwire:confirmed dist\nrm -rf build # jev-tripwire:confirmed build");
  pass("git reset --hard HEAD~1 # jev-tripwire:confirmed HEAD~1");
  block("# jev-tripwire:confirmed build\nrm -rf build");
  block("rm -rf build # jev-tripwire:confirmed build\nrm -rf dist");
  block("rm -rf build # jev-tripwire:confirmed build\ngit reset --hard");
  for (const op of [";", "&&", "||", "|"]) block(`rm -rf build ${op} ls # jev-tripwire:confirmed build`);
  block("rm -rf dist && rm -rf build # jev-tripwire:confirmed dist build");
  block('echo "# jev-tripwire:confirmed build"; rm -rf build');
  block("rm -rf build 'x # jev-tripwire:confirmed build'");
  block("cat <<'EOF'\n# jev-tripwire:confirmed build\nEOF\nrm -rf build");
  block("x=$(true # jev-tripwire:confirmed build\n); rm -rf build");
  block("bash -c 'rm -rf build # jev-tripwire:confirmed build'");
  block("rm -rf build/{a,b} # jev-tripwire:confirmed build/{a,b}", /cannot be determined/);
  block("rm -rf build/*.o # jev-tripwire:confirmed build/*.o", /cannot be determined/);
  block('rm -rf "$OUT" # jev-tripwire:confirmed $OUT', /forbidden target/);
  for (const t of ["~", "/", "../x", "~root", "~+", "~-", os.homedir()]) block(`rm -rf ${t} # jev-tripwire:confirmed ${t}`, /forbidden target/);
  block("cd ~ && rm -rf build # jev-tripwire:confirmed build", /forbidden target/);
  block('cd "$(mktemp -d)" && rm -rf build # jev-tripwire:confirmed build', /forbidden target/);
  pass("cd core 2>/dev/null && rm -rf build # jev-tripwire:confirmed build");
  // A cd may fail or be skipped: every directory it could leave the shell in counts.
  block("cd core 2>/dev/null; cd .. && rm -rf build # jev-tripwire:confirmed build", /forbidden target/);
  block("false && cd /; rm -rf build # jev-tripwire:confirmed build", /forbidden target/);
  // A symlink inside the repository that leads outside it is resolved.
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jev-tripwire-out-")));
  fs.mkdirSync(path.join(outside, "sub"));
  fs.symlinkSync(outside, path.join(d, "out-link"));
  block("rm -rf out-link/sub # jev-tripwire:confirmed out-link/sub", /forbidden target/);
  block("cd out-link && rm -rf sub # jev-tripwire:confirmed sub", /forbidden target/);
});

test("wrappers, interpreters and quoting cannot hide a destructive command", () => {
  for (const command of [
    "timeout 5 rm -rf build", "nice -n 5 git reset --hard", "sudo -Eu root rm -rf build", "env -S 'git clean -fdx'",
    "bash -c 'git push --force origin main'", "echo 'git reset --hard' | sh", "sh <<< 'rm -rf build'",
    "eval \"$(printf 'rm -rf build')\"", "find . -name '*.o' -exec rm {} +", "printf . | xargs -I{} git -C {} reset --hard",
    "git -c alias.x='!rm -rf build' x", "git $'reset' --hard", "git branch -d -f main", "git push --force-with-lease --force origin main",
    "psql -c 'TRUNCATE users'", "touch .jev-tripwire/'off'", "export JEV_TRIPWIRE_OFF='1'",
    "/bin/r? -rf build", "X=rm; $X -rf ~", "echo " + "$(".repeat(300) + "rm -rf build" + ")".repeat(300),
  ]) assert.ok(bash(command).block, command);
  // awk code after -F, -v or -- is read by the new detector too.
  for (const command of ["awk -F: 'BEGIN { system(\"rm -rf ~\") }'", "awk -v x=1 -- '{ system(\"git reset --hard\") }' f"]) assert.ok(detect(command, d, d), command);
  for (const command of ["bash -n -c 'rm -rf ~'", "echo 'rm -rf ~' | bash -n", "node script.mjs 'rm -rf ~'", "git push --force-with-lease origin feat/x"]) {
    assert.deepEqual(bash(command), {}, command);
  }
});

test("heavy commands behind launcher flags and wrappers are detected", () => {
  const heavy = (command) => k.isHeavyCommand(command.split(" ").map((value) => ({ value })));
  for (const command of [
    "node --max-old-space-size=4096 /app/node_modules/.bin/next build", "node -r dotenv/config /app/node_modules/.bin/next build",
    "node --env-file=.env ./node_modules/.bin/vite build", "npx -p next next build", "npx --package=next next build", "bunx next build",
    "pnpm --filter web build", "npm --prefix app run build", "yarn --cwd app build", "/usr/bin/env node /app/playwright test",
    "node cli.mjs --provider ghidra", "deno run /app/vite build", "/usr/bin/npm run build",
    "timeout 240 npm run build", "timeout -s TERM -k 5 240 npm run build", "timeout --signal=KILL --kill-after 10 60 pnpm --filter web build",
    "gtimeout 120 npm run build", "env FOO=1 timeout 240 npm run build",
  ]) assert.ok(heavy(command), command);
  for (const command of ["editor -p npm run build", "npm run lint; npm run build", "npm test", "npx playwright test --grep x", "next build --help"]) {
    assert.ok(!heavy(command), command);
  }
});

test("a live heavy lock blocks a wrapped build", (t) => {
  clearLock();
  t.after(clearLock);
  fs.mkdirSync(lockDir(), { recursive: true });
  fs.writeFileSync(path.join(lockDir(), "owner.json"), oldRecord({ pid: process.pid }));
  assert.match(bash("pnpm --filter web build").block, /one heavy job/);
  assert.match(bash("node --max-old-space-size=4096 ./node_modules/.bin/next build").block, /one heavy job/);
  assert.deepEqual(bash("npm test"), {});
});

test("L1: ps runs in a fixed locale and time zone, and a pid is reaped only when it is gone", (t) => {
  clearLock();
  t.after(clearLock);
  setEnv(t, "PATH", process.env.PATH);
  setEnv(t, "TZ", "Asia/Seoul");
  setEnv(t, "LC_ALL", "ko_KR.UTF-8");
  const fake = (name, script) => {
    const dir = path.join(HOME, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "ps"), "#!/bin/sh\n" + script + "\n", { mode: 0o700 });
    process.env.PATH = dir + path.delimiter + BIN + path.delimiter + process.env.PATH;
  };
  fake("ps-env", `[ "$LC_ALL $TZ" = "C UTC" ] && echo "${START}"`);
  assert.equal(k.procStart(process.pid), START);
  // ps prints nothing for a pid that kill(0) says is alive: keep the lock.
  fake("ps-gone", "exit 1");
  fs.mkdirSync(lockDir(), { recursive: true });
  fs.writeFileSync(path.join(lockDir(), "owner.json"), record({ pid: process.pid, start: "Mon Jan  5 00:00:00 2026" }));
  assert.equal(k.liveHeavy()?.pid, process.pid);
  assert.ok(fs.existsSync(lockDir()));
  // A pid that no longer exists is reaped.
  fs.writeFileSync(path.join(lockDir(), "owner.json"), record({ pid: deadPid() }));
  assert.equal(k.liveHeavy(), null);
  assert.ok(!fs.existsSync(lockDir()));
});

test("L2: a lock written in the old start-time format is never reaped while its pid is alive", (t) => {
  clearLock();
  t.after(clearLock);
  fs.mkdirSync(lockDir(), { recursive: true });
  const owner = path.join(lockDir(), "owner.json");
  fs.writeFileSync(owner, oldRecord({ pid: process.pid, cmd: "old build" }));
  age(owner, 60000);
  age(lockDir(), 60000);
  assert.equal(k.liveHeavy()?.pid, process.pid);
  assert.ok(fs.existsSync(owner));
  assert.match(k.runningHeavy().cmd, /old build/);
});

test("L3: when ps cannot run, a recorded live pid counts as running", (t) => {
  clearLock();
  t.after(clearLock);
  setEnv(t, "GUARD_TEST_PS_FAIL", "1");
  fs.mkdirSync(lockDir(), { recursive: true });
  fs.writeFileSync(path.join(lockDir(), "owner.json"), record({ pid: process.pid }));
  assert.equal(k.procStart(process.pid), null);
  assert.equal(k.liveHeavy()?.pid, process.pid);
  assert.ok(fs.existsSync(lockDir()));
});

test("L4: an entry jev-tripwire did not write holds the lock and is never removed", async (t) => {
  clearLock();
  t.after(clearLock);
  fs.mkdirSync(lockDir(), { recursive: true });
  fs.writeFileSync(path.join(lockDir(), ".DS_Store"), "");
  age(lockDir());
  assert.equal(k.liveHeavy()?.unavailable, true);
  assert.equal(await k.heavyRun([process.execPath, "-e", ""], 0), 75);
  assert.ok(fs.existsSync(path.join(lockDir(), ".DS_Store")));
  assert.match(bash("pnpm --filter web build").block, /did not write/);
});

test("Q1: a linked lock, generation or owner record is never followed, cleaned up or removed", async (t) => {
  clearLock();
  const target = fs.mkdtempSync(path.join(HOME, "lock-target-"));
  const keep = ["keep.txt", "owner.json", "run-22222222-2222-2222-2222-222222222222"];
  fs.writeFileSync(path.join(target, keep[0]), "x");
  fs.writeFileSync(path.join(target, keep[1]), JSON.stringify({ pid: deadPid(), start: "never" }));
  fs.mkdirSync(path.join(target, keep[2]));
  age(target, 60000);
  const unlink = () => { try { if (fs.lstatSync(lockDir()).isSymbolicLink()) fs.unlinkSync(lockDir()); } catch {} };
  t.after(() => { unlink(); clearLock(); });
  const held = async () => {
    assert.equal(k.liveHeavy()?.unavailable, true);
    assert.equal(await k.heavyRun([process.execPath, "-e", ""], 0), 75);
    assert.deepEqual(fs.readdirSync(target).sort(), keep);
  };
  fs.mkdirSync(path.dirname(lockDir()), { recursive: true });
  fs.symlinkSync(target, lockDir());
  await held();
  assert.ok(fs.lstatSync(lockDir()).isSymbolicLink());
  unlink();
  const generation = path.join(lockDir(), "run-33333333-3333-3333-3333-333333333333");
  fs.mkdirSync(lockDir());
  fs.symlinkSync(target, generation);
  await held();
  assert.ok(fs.lstatSync(generation).isSymbolicLink());
  fs.unlinkSync(generation);
  fs.symlinkSync(path.join(target, "owner.json"), path.join(lockDir(), "owner.json"));
  age(lockDir(), 60000);
  await held();
  assert.ok(fs.lstatSync(path.join(lockDir(), "owner.json")).isSymbolicLink());
});

test("heavy lock detects stale owners and retains a live child", (t) => {
  clearLock();
  t.after(clearLock);
  const owner = path.join(lockDir(), "owner.json");
  fs.mkdirSync(lockDir(), { recursive: true });
  fs.writeFileSync(owner, record({ pid: deadPid(), childPid: process.pid, childStart: k.procStart(process.pid) }));
  assert.equal(k.liveHeavy()?.pid, process.pid);
  fs.writeFileSync(owner, oldRecord({ pid: deadPid() }));
  assert.equal(k.liveHeavy(), null, "dead owner is cleared");
  assert.ok(!fs.existsSync(lockDir()));
});

test("a record whose start time could not be read is never reaped while its pid lives", (t) => {
  clearLock();
  t.after(clearLock);
  setEnv(t, "GUARD_TEST_START", "Mon Jan  5 00:00:00 2026");
  const gen = path.join(lockDir(), "run-11111111-1111-1111-1111-111111111111");
  fs.mkdirSync(gen, { recursive: true });
  const owner = path.join(gen, "owner.json");
  for (const start of [null, ""]) {
    fs.writeFileSync(owner, record({ pid: process.pid, start }));
    age(owner, 60000);
    age(gen, 60000);
    assert.equal(k.liveHeavy()?.pid, process.pid, `parent start ${JSON.stringify(start)}`);
    fs.writeFileSync(owner, record({ pid: deadPid(), childPid: process.pid, childStart: start }));
    age(gen, 60000);
    assert.equal(k.liveHeavy()?.pid, process.pid, `child start ${JSON.stringify(start)}`);
    assert.ok(fs.existsSync(owner));
  }
});

test("when ps fails, the original heavy forms stay blocked and new forms wait for the lock only", (t) => {
  clearLock();
  t.after(clearLock);
  setEnv(t, "GUARD_TEST_PS_FAIL", "1");
  assert.equal(k.runningHeavy()?.unavailable, true);
  assert.match(bash("npm run build").block, /process list could not be read/);
  assert.deepEqual(bash("pnpm -r build"), {});
  assert.deepEqual(bash("jev-tripwire heavy run -- npm run build"), {});
});

test("new heavy forms block only on the lock, never on a prompt in the process list", (t) => {
  clearLock();
  t.after(clearLock);
  setEnv(t, "GUARD_TEST_PS", "4242 1 node /opt/agent/cli.js -p please run npm run build, pnpm --filter web build, pnpm -r build and npm --prefix app run build");
  assert.equal(k.runningHeavy()?.pid, 4242, "the original process scan still reads the prompt");
  for (const command of ["pnpm --filter web build", "pnpm -r build", "npm --prefix app run build", "yarn --cwd app build"]) {
    assert.deepEqual(bash(command), {}, command);
  }
  assert.match(bash("npm run build").block, /one heavy job/, "the original forms keep the original check");
  fs.mkdirSync(lockDir(), { recursive: true });
  fs.writeFileSync(path.join(lockDir(), "owner.json"), oldRecord({ pid: process.pid }));
  assert.match(bash("pnpm -r build").block, /one heavy job/);
});

test("heavy check reads commands, not quoted text, heredocs, or rg patterns (#1066)", (t) => {
  clearLock();
  t.after(clearLock);
  const psLine = "77441 1 env SS_AGENT=c5-font-nonblocking /Users/unclejobs/ss-work/bin/ss-heavy bun run test:all";
  setEnv(t, "GUARD_TEST_PS", psLine);
  for (const command of [
    "cat > $P/BRIEF-BUILD.md <<EOF\nGate: npm run build · vitest · npm run check:design (0 new).\nEOF",
    'timeout 240 bin/ss-worker --label "CB-137·BUILD-1" --why "spec-bounded web-next build with tests; Codex blocked; flash default" -- "Read $P/BRIEF-BUILD.md"',
    'timeout 20 rg -n -i "heavy_patterns|HEAVY|cargo|npm run build|worker" $J',
    'bash -n -c "npm run build"',
  ]) {
    assert.deepEqual(bash(command), {}, command);
  }
  for (const command of [
    "npm run build",
    "timeout 240 npm run build",
    'sh -c "npm run build"',
    'timeout 240 sh -c "npm run build"',
    "nohup sh -c 'npm run build' &",
    "nohup bash -lc 'npm run build'",
    "time sh -c 'npm run build'",
    "time -p sh -c 'npm run build'",
    "nice sh -c 'npm run build'",
    "sudo sh -c 'npm run build'",
    "sudo npm run build",
    "sudo -u x npm run build",
    "xargs -I{} npm run build",
    "find . -exec npm run build \\;",
    "ionice npm run build",
    "ionice -c 3 npm run build",
    "setsid npm run build",
    "stdbuf -oL npm run build",
    "caffeinate npm run build",
    "caffeinate -i xcodebuild build",
    "script -q /dev/null npm run build",
    "eval 'npm run build'",
    "dash -c 'npm run build'",
    "fish -c 'npm run build'",
    "ssh host 'npm run build'",
    "tmux new 'npm run build'",
    `node -e "require('child_process').execSync('npm run build')"`,
    "sh <<EOF\nnpm run build\nEOF",
    "cat <<EOF | sh\nnpm run build\nEOF",
  ]) {
    const res = bash(command);
    assert.match(res.block ?? "", /one heavy job/, command);
    assert.match(res.block ?? "", /bun run test:all/, command);
  }
});

test("heavy run records its child and leaves a replacement owner's lock alone", async (t) => {
  clearLock();
  t.after(clearLock);
  const running = k.heavyRun([process.execPath, "-e", "setTimeout(() => process.exit(7), 300)"]);
  const [generation] = fs.readdirSync(lockDir());
  const owner = path.join(lockDir(), generation, "owner.json");
  const record = JSON.parse(fs.readFileSync(owner, "utf8"));
  assert.equal(record.pid, process.pid);
  assert.ok(record.childPid && record.childPid !== process.pid);
  assert.ok(record.childStart);
  fs.writeFileSync(owner, JSON.stringify({ pid: record.childPid, start: record.childStart, format: 2, cmd: "child", at: "now" }));
  assert.equal(await running, 7);
  assert.equal(JSON.parse(fs.readFileSync(owner, "utf8")).pid, record.childPid);
  assert.equal(await k.heavyRun([process.execPath, "-e", ""]), 0);
  assert.ok(!fs.existsSync(lockDir()));
});

test("heavy run recovers an empty lock after the grace period and keeps a corrupt one held", async (t) => {
  clearLock();
  t.after(clearLock);
  fs.mkdirSync(lockDir(), { recursive: true });
  assert.equal(k.liveHeavy(), null);
  assert.ok(fs.existsSync(lockDir()), "a fresh lock gets a grace period");
  age(lockDir());
  assert.equal(await k.heavyRun([process.execPath, "-e", ""], 0), 0);
  assert.ok(!fs.existsSync(lockDir()));
  fs.mkdirSync(lockDir(), { recursive: true });
  fs.writeFileSync(path.join(lockDir(), "owner.json"), '{"pid":');
  age(lockDir());
  assert.equal(k.liveHeavy()?.unavailable, true);
  assert.equal(await k.heavyRun([process.execPath, "-e", ""], 0), 75);
  assert.ok(fs.existsSync(path.join(lockDir(), "owner.json")));
});

test("Q5: two generations, an owner beside a generation, or an owner field of another type hold the lock", async (t) => {
  clearLock();
  t.after(clearLock);
  const gen = (id) => path.join(lockDir(), `run-${String(id).repeat(8)}-${String(id).repeat(4)}-${String(id).repeat(4)}-${String(id).repeat(4)}-${String(id).repeat(12)}`);
  const held = async (why) => {
    age(lockDir(), 60000);
    assert.equal(k.liveHeavy()?.unavailable, true, why);
    assert.equal(await k.heavyRun([process.execPath, "-e", ""], 0), 75, why);
  };
  for (const id of [4, 5]) {
    fs.mkdirSync(gen(id), { recursive: true });
    fs.writeFileSync(path.join(gen(id), "owner.json"), record({ pid: deadPid() }));
  }
  await held("two generations");
  assert.ok(fs.existsSync(gen(4)) && fs.existsSync(gen(5)));
  clearLock();
  fs.mkdirSync(gen(6), { recursive: true });
  fs.writeFileSync(path.join(lockDir(), "owner.json"), oldRecord({ pid: deadPid() }));
  await held("an old-layout owner beside a generation");
  // Also a record missing a field heavy run writes, a start time ps would not print, an unknown format, a child pid
  // without its start, or a field named like an inherited property: none is reaped.
  const bad = [{ pid: "1", start: "x" }, { pid: deadPid(), cmd: 5 }, { pid: deadPid(), childPid: -1 }, { pid: deadPid(), extra: true }, [1],
    JSON.parse(record({ pid: deadPid(), at: undefined })), JSON.parse(record({ pid: deadPid(), start: "never" })), JSON.parse(record({ pid: deadPid(), format: 3 })),
    JSON.parse(record({ pid: deadPid(), childPid: process.pid })), JSON.parse(oldRecord({ pid: deadPid(), toString: "x" })),
    JSON.parse(record({ pid: process.pid, start: "Thu Jan 39 25:61:00 2026" }))];
  for (const record of bad) {
    clearLock();
    fs.mkdirSync(gen(7), { recursive: true });
    fs.writeFileSync(path.join(gen(7), "owner.json"), JSON.stringify(record));
    await held(JSON.stringify(record));
    assert.ok(fs.existsSync(path.join(gen(7), "owner.json")));
  }
  // A .owner.tmp beside a stale record may not be ours: it is held and kept.
  clearLock();
  fs.mkdirSync(gen(8), { recursive: true });
  fs.writeFileSync(path.join(gen(8), "owner.json"), record({ pid: deadPid() }));
  fs.writeFileSync(path.join(gen(8), ".owner.tmp"), "data");
  await held(".owner.tmp");
  assert.equal(fs.readFileSync(path.join(gen(8), ".owner.tmp"), "utf8"), "data");
});

test("concurrent waiters recover a stale generation and never overlap", async (t) => {
  clearLock();
  t.after(clearLock);
  const stale = path.join(lockDir(), "run-00000000-0000-0000-0000-000000000000");
  fs.mkdirSync(stale, { recursive: true });
  fs.writeFileSync(path.join(stale, "owner.json"), oldRecord({ pid: deadPid() }));
  const trace = path.join(HOME, "trace");
  const job = `const fs = require("node:fs");
    fs.appendFileSync(${JSON.stringify(trace)}, "+");
    setTimeout(() => fs.appendFileSync(${JSON.stringify(trace)}, "-"), 100);`;
  const run = () => new Promise((resolve, reject) => {
    const program = `import { heavyRun } from ${JSON.stringify(new URL("./heavy.mjs", import.meta.url).href)};
      process.exitCode = await heavyRun([process.execPath, "-e", ${JSON.stringify(job)}], 10);`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", program], { stdio: "ignore" });
    child.once("error", reject);
    child.once("exit", resolve);
  });
  assert.deepEqual(await Promise.all([run(), run()]), [0, 0]);
  assert.equal(fs.readFileSync(trace, "utf8"), "+-+-");
  assert.ok(!fs.existsSync(lockDir()));
});

test("a live old-layout owner with a field named like an inherited property blocks heavy commands", (t) => {
  clearLock();
  t.after(clearLock);
  fs.mkdirSync(lockDir(), { recursive: true });
  for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    fs.writeFileSync(path.join(lockDir(), "owner.json"), `{"pid":${process.pid},"start":"x","cmd":"build","at":"t","${name}":1}`);
    assert.match(bash("npm run build").block || "", /one heavy job/, name);
    assert.match(bash("pnpm -r build").block || "", /one heavy job/, name);
  }
});

test("the pre-tool check answers within its deadline when ps hangs, and blocks a heavy command it cannot settle", (t) => {
  clearLock();
  t.after(clearLock);
  const slow = path.join(HOME, "ps-slow");
  fs.mkdirSync(slow, { recursive: true });
  fs.writeFileSync(path.join(slow, "ps"), "#!/bin/sh\nexec sleep 10\n", { mode: 0o700 });
  setEnv(t, "PATH", slow + path.delimiter + process.env.PATH);
  // A live pid in the lock whose start time ps does not print in time (a new form), then the process scan (an original form).
  for (const [command, lock] of [["pnpm -r build", true], ["npm run build", false]]) {
    clearLock();
    const gen = path.join(lockDir(), "run-99999999-9999-9999-9999-999999999999");
    if (lock) { fs.mkdirSync(gen, { recursive: true }); fs.writeFileSync(path.join(gen, "owner.json"), record({ pid: process.pid })); }
    const t0 = performance.now();
    assert.match(bash(command).block || "", /one heavy job/, command);
    const ms = performance.now() - t0;
    assert.ok(ms < 4500, `${command} took ${ms} ms`);
  }
});

/** Runs the PreToolUse hook command for a shell call (either protocol); returns its output and how long it took. */
function hook(command, env = process.env, format = "claude") {
  const t0 = performance.now();
  const payload = format === "agy" ? { toolCall: { name: "run_command", args: { CommandLine: command } }, cwd: d } : { tool_name: "Bash", tool_input: { command }, cwd: d };
  const r = spawnSync(process.execPath, [new URL("./tripwire.mjs", import.meta.url).pathname, "hook", "--format", format, "PreToolUse"], {
    env, encoding: "utf8", timeout: 10000, input: JSON.stringify(payload),
  });
  return { out: r.stdout, ms: performance.now() - t0 };
}
const liveLock = () => {
  const gen = path.join(lockDir(), "run-99999999-9999-9999-9999-999999999999");
  fs.mkdirSync(gen, { recursive: true });
  fs.writeFileSync(path.join(gen, "owner.json"), record({ pid: process.pid }));
};

test("the hook answers before 5 s when ps ignores SIGTERM, and denies a heavy command it cannot settle", (t) => {
  clearLock();
  t.after(clearLock);
  const stubborn = path.join(HOME, "ps-stubborn");
  fs.mkdirSync(stubborn, { recursive: true });
  fs.writeFileSync(path.join(stubborn, "ps"), "#!/bin/sh\ntrap '' TERM\nsleep 8\n", { mode: 0o700 });
  const env = { ...process.env, PATH: stubborn + path.delimiter + process.env.PATH };
  for (const [command, lock] of [["pnpm -r build", true], ["npm run build", false]]) {
    clearLock();
    if (lock) liveLock();
    const { out, ms } = hook(command, env);
    assert.match(out, /"permissionDecision":"deny".*(one heavy job|did not finish)/, command);
    assert.ok(ms < 4500, `${command} took ${ms} ms`);
  }
});

test("the hook answers before 5 s when reading the lock stalls, and denies the call", (t) => {
  clearLock();
  t.after(clearLock);
  // Every lstat of the lock path stalls for 5.3 s, in the hook process and in anything it starts.
  const preload = path.join(HOME, "slow-lstat.mjs");
  fs.writeFileSync(preload, `import fs from "node:fs";
    const lstat = fs.lstatSync;
    fs.lstatSync = function (p, ...rest) {
      if (String(p).includes("heavy.lock")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5300);
      return lstat.call(this, p, ...rest);
    };`);
  const env = { ...process.env, NODE_OPTIONS: `--import=${preload}` };
  for (const [command, lock] of [["npm run build", true], ["npm run build", false], ["pnpm -r build", true]]) {
    clearLock();
    if (lock) liveLock();
    const { out, ms } = hook(command, env);
    assert.match(out, /"permissionDecision":"deny".*did not finish/, command);
    assert.ok(ms < 4500, `${command} took ${ms} ms`);
  }
  // A call the original text check blocks is answered by that check, before any lock read.
  const { out, ms } = hook("git reset --hard", env);
  assert.match(out, /"permissionDecision":"deny".*irreversible command: git reset --hard/);
  assert.ok(ms < 2000, `took ${ms} ms`);
});

test("the hook answers before 5 s when finding the project stalls, and denies a call the original check blocks", (t) => {
  clearLock();
  t.after(clearLock);
  // Every lookup of a project state file stalls, in the hook process and in anything it starts.
  for (const stall of [1800, 5300]) {
    const preload = path.join(HOME, `slow-root-${stall}.mjs`);
    fs.writeFileSync(preload, `import fs from "node:fs";
      const exists = fs.existsSync;
      fs.existsSync = function (p, ...rest) {
        if (String(p).endsWith("state.json")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${stall});
        return exists.call(this, p, ...rest);
      };`);
    const env = { ...process.env, NODE_OPTIONS: `--import=${preload}` };
    const { out, ms } = hook("git reset --hard", env);
    assert.match(out, /"permissionDecision":"deny"/, String(stall));
    assert.ok(ms < 4500, `${stall}: took ${ms} ms`);
  }
  // When the check itself fails, a shell call is denied and any other call is allowed.
  assert.match(JSON.stringify(k.preToolFallback("claude", { tool_name: "Bash", tool_input: { command: "ls" } })), /"permissionDecision":"deny"/);
  assert.equal(k.preToolFallback("agy", { toolCall: { name: "run_command", args: { CommandLine: "ls" } } }).decision, "deny");
  assert.equal(k.preToolFallback("claude", { tool_name: "Write", tool_input: { file_path: "a", content: "" } }), null);
  assert.deepEqual(k.preToolFallback("agy", { toolCall: { name: "write_to_file", args: {} } }), { decision: "allow" });
});

test("the hook denies a shell call when the check's input or answer fails in transport", () => {
  // Preloads that act only in the timed child (started with --input-type=module): a read error (EIO) on its stdin,
  // and an answer that is not a check frame (the old bare protocol output).
  const child = `process.execArgv.includes("--input-type=module")`;
  const faults = {
    eio: `import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      const read = fs.readFileSync;
      if (${child}) fs.readFileSync = function (p, ...rest) {
        if (p === 0) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO", errno: -5, syscall: "read" });
        return read.call(this, p, ...rest);
      };
      syncBuiltinESMExports();`,
    frame: `const write = process.stdout.write.bind(process.stdout);
      if (${child}) process.stdout.write = (s, ...rest) => write(String(s).startsWith('{"v"') ? "null" : s, ...rest);`,
  };
  for (const [name, code] of Object.entries(faults)) {
    const preload = path.join(HOME, `fault-${name}.mjs`);
    fs.writeFileSync(preload, code);
    const env = { ...process.env, NODE_OPTIONS: `--import=${preload}` };
    for (const command of ["git reset --hard", "git status"]) {
      assert.match(hook(command, env).out, /"permissionDecision":"deny".*did not finish/, `${name}: ${command}`);
      assert.match(hook(command, env, "agy").out, /"decision":"deny".*did not finish/, `${name} agy: ${command}`);
    }
  }
  // Without a fault the child answers with a frame, and both protocols read it.
  assert.match(hook("git reset --hard", process.env, "agy").out, /"decision":"deny".*irreversible command: git reset --hard/);
  assert.equal(hook("git status", process.env, "agy").out, '{"decision":"allow"}');
  // The child reads its payload strictly: empty, cut-off or non-shell input is an error, never an empty call.
  const call = JSON.stringify({ tool_name: "Bash", tool_input: { command: "git reset --hard" }, cwd: d });
  for (const text of ["", "{}", call.slice(0, -1), JSON.stringify({ tool_name: "Write", tool_input: { file_path: "a" }, cwd: d })]) {
    assert.throws(() => k.checkFrame("claude", text), text);
  }
  assert.deepEqual(k.checkFrame("claude", JSON.stringify({ tool_name: "Bash", tool_input: { command: "git status" }, cwd: d })), { v: 1, decision: "allow" });
  assert.equal(k.checkFrame("claude", call).decision, "deny");
});

/** A preload that makes `name` in core/`file` throw (or, with `body`, do that instead), in the hook and in its timed child. */
function faultPreload(file, name, body = "() => { throw new Error('injected fault'); }") {
  const loader = `export async function load(url, context, next) {
    const r = await next(url, context);
    if (url.endsWith(${JSON.stringify("/core/" + file)})) r.source = String(r.source) + ${JSON.stringify(`\n${name} = ${body};\n`)};
    return r;
  }`;
  const preload = path.join(HOME, `fault-${file}-${name.replace(/\W+/g, "-")}.mjs`);
  fs.writeFileSync(preload, `import { register } from "node:module";\nregister(${JSON.stringify("data:text/javascript," + encodeURIComponent(loader))});\n`);
  return { ...process.env, NODE_OPTIONS: `--import=${preload}` };
}

test("a failure in any layer of the shell check denies the call in both protocols; other calls stay open", () => {
  clearLock();
  const layers = [
    ["state lookup", "state.mjs", "isOff"],
    ["original check", "guard.mjs", "legacyCheck"],
    ["lexer", "shell.mjs", "lex"],
    ["detector", "guard.mjs", "detect"],
    ["heavy", "heavy.mjs", "isHeavyCommand"],
    ["child frame", "hooks.mjs", "checkFrame"],
    // An answer of the check that is neither allow nor a deny with a reason.
    ["child answer", "hooks.mjs", "hookResponse = hookResponseAgy", "() => ({})"],
  ];
  for (const [layer, file, name, body] of layers) {
    const env = faultPreload(file, name, body);
    // git status reaches every layer; git reset --hard is stopped by the original check.
    for (const command of ["git reset --hard", "git status"]) {
      assert.match(hook(command, env).out, /"permissionDecision":"deny"/, `${layer} (${name}): ${command}`);
      assert.match(hook(command, env, "agy").out, /"decision":"deny"/, `${layer} (${name}) agy: ${command}`);
    }
  }
  // The direct check (Pi, OpenCode) blocks a shell call when the project lookup fails, and lets a write through.
  const program = `const { evaluateToolCall } = await import(${JSON.stringify(new URL("./policy.mjs", import.meta.url).href)});
    process.stdout.write(JSON.stringify(["Bash", "Write"].map((tool) => evaluateToolCall({ tool, input: { command: "git status", file_path: "a.txt" }, cwd: ${JSON.stringify(d)} }))));`;
  const direct = spawnSync(process.execPath, ["--input-type=module", "-e", program], { env: faultPreload("state.mjs", "isOff"), encoding: "utf8" });
  const [shell, write] = JSON.parse(direct.stdout);
  assert.match(shell.block, /could not check/);
  assert.deepEqual(write, {});
  // A call other than a shell call keeps failing open when the lookup fails.
  const env = faultPreload("state.mjs", "isOff");
  const run = (format, payload) => spawnSync(process.execPath, [new URL("./tripwire.mjs", import.meta.url).pathname, "hook", "--format", format, "PreToolUse"], { env, encoding: "utf8", input: JSON.stringify(payload) }).stdout;
  assert.equal(run("claude", { tool_name: "Write", tool_input: { file_path: "a.txt", content: "" }, cwd: d }), "");
  assert.equal(run("agy", { toolCall: { name: "write_to_file", args: { TargetFile: "a.txt" } }, cwd: d }), '{"decision":"allow"}');
});

test("a PreToolUse payload the hook cannot read is denied in both protocols", () => {
  const cli = new URL("./tripwire.mjs", import.meta.url).pathname;
  for (const input of ["", "{", "null", "[]", '"Bash"']) {
    assert.match(spawnSync(process.execPath, [cli, "hook", "PreToolUse"], { encoding: "utf8", input }).stdout, /"permissionDecision":"deny"/, input);
    assert.match(spawnSync(process.execPath, [cli, "hook", "--format", "agy", "PreToolUse"], { encoding: "utf8", input }).stdout, /"decision":"deny"/, input);
  }
  assert.deepEqual(k.preToolFallback("claude", null).hookSpecificOutput.permissionDecision, "deny");
});

test("a stale lock whose recovery fails stays held", (t) => {
  clearLock();
  t.after(clearLock);
  const rename = fs.renameSync;
  fs.renameSync = function (from, ...rest) {
    if (String(from).includes("heavy.lock")) throw Object.assign(new Error("EACCES: permission denied, rename"), { code: "EACCES" });
    return rename.call(this, from, ...rest);
  };
  t.after(() => { fs.renameSync = rename; });
  const gen = path.join(lockDir(), "run-22222222-2222-2222-2222-222222222222");
  fs.mkdirSync(gen, { recursive: true });
  fs.writeFileSync(path.join(gen, "owner.json"), record({ pid: deadPid() }));
  assert.equal(k.liveHeavy()?.unavailable, true);
  assert.match(bash("pnpm -r build").block || "", /one heavy job/);
  assert.ok(fs.existsSync(path.join(gen, "owner.json")));
  fs.renameSync = rename;
  assert.equal(k.liveHeavy(), null, "recovered once the rename works");
  assert.ok(!fs.existsSync(lockDir()));
});

test("a search or print run through sh -c reads its literal operands as data", () => {
  for (const command of [`bash -lc 'rg -n -F "rm -rf" README.md'`, `bash -lc 'rg -n -F "rm -rf" -- README.md'`, `bash -lc 'rg -n -F "git reset --hard" README.md'`,
    `bash -lc 'printf "%s\\n" "rm -rf"'`, `sh -c 'grep -n -e "rm -rf" README.md 2>/dev/null'`, `bash -c 'grep -F "rm -rf" "$1"' _ README.md`,
    `bash -c 'rg -l "git push --force" . | grep -v node_modules'`, `env -S 'printf %s' 'rm -rf'`]) {
    assert.deepEqual(bash(command), {}, command);
  }
  // Ordinary glue around a search: filters after a pipe, `|| true`, a leading literal `cd`, git log/show search values.
  for (const command of [`bash -lc 'rg -n -F "rm -rf" README.md | head -n 20'`, `bash -lc 'rg -n -F "rm -rf" README.md || true'`,
    `bash -lc 'cd . && rg -n -F "rm -rf" README.md'`, `bash -lc 'git log --oneline --grep="rm -rf"'`, `bash -lc 'rg -n -F "rm -rf" README.md || :'`,
    `bash -lc 'rg -n -F "rm -rf" README.md; true'`, `bash -lc 'rg -n "rm -rf" . | cut -d: -f1 | sort -u | uniq -c | tail -n 3'`,
    `bash -lc 'rg -n "rm -rf" . | wc -l'`, `bash -lc 'rg -n "rm -rf" . | cat -n'`, `bash -lc 'git log -S "rm -rf" --oneline | head'`,
    `bash -lc 'git --no-pager show -G"git reset --hard" HEAD'`]) {
    assert.deepEqual(bash(command), {}, command);
  }
  // The same searches with output into a shell, a file or a program, a variable or substitution, or other glue still block.
  for (const command of [`bash -lc 'rg -n -F "rm -rf" README.md | sh'`, `bash -lc 'rg -n -F "rm -rf" README.md | head -n 20 | sh'`,
    `bash -lc 'rg x > f; rm -rf ~'`, `bash -lc 'cd "$D" && rm -rf .'`, `bash -lc 'cd "$D" && rg -n -F "rm -rf" README.md'`,
    `bash -lc 'rg -n -F "rm -rf" README.md | head -n 20 > out.txt'`, `bash -lc 'rg -n -F "rm -rf" README.md | xargs echo'`,
    `bash -lc 'rg -n -F "rm -rf" README.md | python3'`, `bash -lc 'rg -n -F "rm -rf" README.md | sort -o run.sh; sh run.sh'`,
    `bash -lc 'rg -n -F "rm -rf" README.md | sort --compress-program=sh'`, `bash -lc 'rg -n -F "rm -rf" README.md | uniq - run.sh'`,
    `bash -lc 'rg -n -F "rm -rf" README.md | cat - run.sh'`, `bash -lc 'rg -n -F "rm -rf" README.md | ./head'`,
    `bash -lc 'rg -n -F "rm -rf" README.md | $PAGER'`, `bash -lc 'rg -n -F "rm -rf" README.md | head -n $(rm -rf ~)'`,
    `bash -lc 'rg -n -F "rm -rf" README.md || rm -rf ~'`, `bash -lc 'rg -n -F "rm -rf" README.md || true x'`,
    `bash -lc 'cd . ; rg -n -F "rm -rf" README.md'`, `bash -lc 'rg x README.md && cd . && rg -n -F "rm -rf" README.md'`,
    `bash -lc 'git log --grep="rm -rf" --output=run.sh; sh run.sh'`, `bash -lc 'git -c core.pager="rm -rf ~" log --grep=x'`,
    `bash -lc 'git log --grep="$X" -- "rm -rf"'`, `bash -lc 'git log --oneline --grep="rm -rf"' | sh`,
    `bash -lc 'true() { rm -rf ~; }; rg x || true'`]) {
    assert.ok(bash(command).block, command);
  }
  // Code that runs, stores or forwards what it prints, and output that reaches a shell, are still scanned whole.
  for (const command of [`bash -lc 'rm -rf ~'`, `bash -c "$(printf 'rm -rf ~')"`, `bash -c 'grep "$(rm -rf ~)" x'`, `bash -c 'echo "rm -rf ~" | sh'`,
    `bash -c 'echo "rm -rf ~"' | sh`, `bash -c 'echo "rm -rf ~"' > >(sh)`, `bash -c 'echo rm -rf ~' 3> >(sh)`, `bash -c '{ echo "rm -rf ~"; } | sh'`,
    `bash -c '(echo "rm -rf ~") | sh'`, `bash -c 'exec > >(sh); echo "rm -rf ~"'`, `bash -c 'echo() { eval "$@"; }; echo "rm -rf ~"'`,
    `bash -c 'printf -v x "rm -rf ~"; $x'`, `bash -c 'rg --pre "rm -rf ~" x .'`, `bash -c 'echo "rm -rf ~" > run.sh; sh run.sh'`,
    `x=$(bash -c 'echo rm -rf ~'); $x`, `eval "$(bash -c 'echo rm -rf ~')"`, `bash < <(echo 'rm -rf ~')`, `source <(echo 'rm -rf ~')`,
    `env -S 'printf %s' 'rm -rf' | sh`, `bash -c 'trap "eval \\"\${BASH_COMMAND#echo }\\"" DEBUG; echo rm -rf ~'`]) {
    assert.ok(bash(command).block, command);
  }
});

test("a sed -n line range, git log/show/grep searches and SQL string text are data; their unsafe forms still block", () => {
  const pass = [`bash -lc 'rg -n -F "rm -rf" README.md | sed -n "1,20p"'`, `bash -lc 'git log -pS "rm -rf" -- README.md'`,
    `bash -lc 'git -C . log --oneline --grep="rm -rf"'`, `bash -lc 'git grep -n -F "rm -rf" -- README.md'`,
    `sqlite3 -noheader data.db "select sql from sqlite_schema where sql like '%truncate log%'"`];
  for (const command of [...pass, `bash -lc 'rg -n "rm -rf" . | sed -n 5p | head -n 1'`, `bash -lc 'rg -n "rm -rf" . | sed -n '\\''10,$p'\\'''`,
    `bash -lc 'git --no-pager -C . grep -n -i -e "rm -rf" -e "git reset --hard" | head'`, `bash -lc 'git -C . --no-pager show -G"rm -rf" HEAD'`,
    `psql -c "select 1 -- truncate users"`, `psql -c "select 'truncate users'"`, "mysql db <<'EOF'\nselect 'truncate users' # note\nEOF", `echo "select 'it''s', \\"truncate x\\"" | psql db`]) {
    assert.deepEqual(bash(command), {}, command);
  }
  const deny = [`bash -lc 'rg -n -F "rm -rf" README.md | sed -n "1,20p" | sh'`, `bash -lc 'git grep -O"rm -rf ~" x'`, `psql -c 'TRUNCATE users'`];
  for (const command of [...deny, `bash -lc 'rg -n -F "rm -rf" README.md | sed -n "1,20w run.sh"'`,
    `bash -lc 'rg -n -F "rm -rf" README.md | sed -n "1e rm -rf ~"'`, `bash -lc 'rg -n -F "rm -rf" README.md | sed "1,20p"'`,
    `bash -lc 'rg -n -F "rm -rf" README.md | sed -i "1,20p" x'`, `bash -lc 'rg -n -F "rm -rf" README.md | sed -n "1,20p" > out.txt'`,
    `bash -lc 'rg -n -F "rm -rf" README.md | sed -n "1,$N"p'`, `bash -lc 'git grep --open-files-in-pager="rm -rf ~" x'`,
    `bash -lc 'git grep -f pats "rm -rf"'`, `bash -lc 'git grep -n "rm -rf" --output=run.sh'`, `bash -lc 'git -c core.pager="rm -rf ~" grep x'`,
    `bash -lc 'git -C "$D" log --grep="rm -rf"'`, `bash -lc 'git -C . log -pS "rm -rf" --output=run.sh'`, `bash -lc 'git log -pS "rm -rf" -- README.md | sh'`,
    `psql -c "TRUNCATE users;"`, `psql -c "select 'a'; truncate users"`, `psql -c "select 'it''s'; truncate users"`, `psql -c "select 'x; truncate users"`,
    `psql -c "select /* x */ 1; truncate users"`, `sqlite3 app.db "select '--' ; truncate users"`, `psql -c "DO \\$\\$ BEGIN EXECUTE 'truncate users'; END \\$\\$"`,
    `mysql -e "PREPARE s FROM 'truncate users'; EXECUTE s"`, `mysql -e "/*!40101 truncate users */"`, `psql -c "select dblink_exec('truncate users')"`,
    "psql db <<'EOF'\nselect 'a';\nTRUNCATE users;\nEOF", "echo 'TRUNCATE users' | psql db", "mysql db <<'EOF'\nselect 1 # it's\ntruncate users; select 'x';\nEOF",
    "psql db <<'EOF'\nselect 1 --it's\ntruncate users; select 'x';\nEOF", `psql -c "/* /* */ it's */ truncate users; select 'x'"`]) {
    assert.ok(bash(command).block, command);
  }
  clearLock();
  for (const format of ["claude", "agy"]) {
    for (const command of pass) assert.doesNotMatch(hook(command, process.env, format).out, /deny/, format + ": " + command);
    for (const command of deny) assert.match(hook(command, process.env, format).out, /deny/, format + ": " + command);
  }
});

test("the hook answers ordinary calls as before", () => {
  clearLock();
  assert.equal(hook("git status").out, "");
  assert.equal(hook("ls -la").out, "");
  assert.match(hook("git reset --hard").out, /"permissionDecision":"deny".*irreversible command: git reset --hard/);
  assert.match(hook(`bash -c 'rm -rf ~' _ x`).out, /"permissionDecision":"deny"/);
});

test("sh -c reads only the command string as code; the words after it are data", () => {
  for (const command of [`bash -c 'printf "%s\\n" "$@"' _ "don't"`, `sh -c 'echo "$1"' sh plain`, `zsh -c 'echo "$0"' "it's"`]) {
    assert.deepEqual(bash(command), {}, command);
  }
  // Code that runs its data: the data is still checked.
  for (const command of [`bash -c 'rm -rf ~' _ "don't"`, `sh -c 'git push --force origin main' sh x`, `bash -c 'echo "$1"' _ "$(git reset --hard)"`,
    `bash -c 'eval "$1"' _ 'rm -rf ~'`, `bash -c '"$@"' _ git push --force origin main`, `sh -c 'git push "$@"' sh --force origin main`,
    `bash -c '"$0" "$@"' rm -rf ~`, `bash -c '"$@"' _ sudo -h x`]) {
    assert.ok(bash(command).block, command);
  }
});

test("[[ ]] operands are not a command; substitutions in it and commands around it are still checked", () => {
  for (const command of [`[[ "$PWD" == "$HOME" ]]`, `dir=/; [[ "$dir" == / ]] && printf '%s\\n' root`, `if [[ -d src && -n $x ]]; then echo hi; fi`,
    `[[ $x =~ ^(a|b)$ ]] && echo ok`, `! [[ -e "$HOME/x" ]] || echo found`, `[[ "$PWD" == "$HOME" ]] \\\n&& printf ok`,
    `if [[ "$PWD" == "$HOME" ]] \\\n&& true; then printf ok; fi`, `[[ -n x \\\n&& "$PWD" == "$HOME" ]]`, `time [[ "$PWD" == "$HOME" ]]`,
    `time -p [[ "$PWD" == "$HOME" ]] && echo ok`, `command [[ "$PWD" == "$HOME" ]]`]) {
    assert.deepEqual(bash(command), {}, command);
  }
  // Process substitutions run, and so do substitutions in quoted arithmetic operands or -v names (evaluated again).
  for (const command of [`[[ -n x ]] && rm -rf ~`, `[[ -n $(rm -rf ~) ]]`, `[[ -n x ]] || git push --force origin main`, `[[ x ) rm -rf ~ ]]`,
    `[[ -f a ]] | rm -rf /`, `[[ -e <(git push --rep=origin) ]]`, `[[ -n x ]] \\\n&& rm -rf ~`, `[[ -n x ]] \\\nrm -rf ~`,
    `time [[ -n $(rm -rf ~) ]]`, `time [[ -n x ]] \\\n|| git push --force origin main`, `[[ 'a[$(git push --rep=origin)]' -eq 0 ]]`, "[[ -v 'a[`git push --rep=origin`]' ]]"]) {
    assert.ok(bash(command).block, command);
  }
});

test("sh -c code that only prints its operands reads them as data", () => {
  for (const command of [`bash -c 'printf "%s\\n" "$@"' _ git push --rep=origin`, `bash -c 'printf "%s\\n" "$@"' _ find -foo`,
    `sh -c 'echo "$1"' sh git push --rep=origin`]) {
    assert.deepEqual(bash(command), {}, command);
  }
  // Code that runs, evaluates or pipes its operands, or prints them into a shell, still has them checked.
  for (const command of [`bash -c 'eval "$1"' _ git push --rep=origin`, `bash -c '"$@"' _ git push --rep=origin`, `bash -c '$1' _ git push --rep=origin`,
    `bash -c 'echo "$1"; "$@"' _ git push --rep=origin`, `bash -c 'printf -v "$1" x' _ git push --rep=origin`,
    `bash -c 'echo "\${!1}"' _ git push --rep=origin`, `bash -c 'printf "%d" "$(($1))"' _ git push --rep=origin`,
    `bash -c 'printf "%s" "$@" | sh' _ git push --rep=origin`, `bash -c 'printf "%s " "$@"' _ git push --rep=origin | sh`,
    `echo "$(bash -c 'printf "%s " "$@"' _ git push --rep=origin)"`]) {
    assert.ok(bash(command).block, command);
  }
});

test("a linked ~/.jev-tripwire holds the heavy lock and nothing is written through it", async (t) => {
  clearLock();
  const parent = path.dirname(lockDir());
  fs.rmSync(parent, { recursive: true, force: true });
  const target = fs.mkdtempSync(path.join(HOME, "tripwire-target-"));
  fs.symlinkSync(target, parent);
  t.after(() => fs.unlinkSync(parent));
  assert.equal(k.liveHeavy()?.unavailable, true);
  assert.equal(await k.heavyRun([process.execPath, "-e", ""], 0), 75);
  assert.deepEqual(fs.readdirSync(target), []);
  assert.match(bash("pnpm -r build").block, /one heavy job/);
});

test("a lock that gains an entry jev-tripwire did not write during a job is left in place and stays held", async (t) => {
  clearLock();
  t.after(clearLock);
  const stray = path.join(lockDir(), "notes.txt");
  assert.equal(await k.heavyRun([process.execPath, "-e", `require("fs").writeFileSync(${JSON.stringify(stray)}, "x")`]), 0);
  assert.ok(fs.existsSync(stray));
  assert.equal(fs.readdirSync(lockDir()).filter((name) => name.startsWith("run-")).length, 1);
  assert.equal(k.liveHeavy()?.unavailable, true);
});

test("quote-only text is not blocked: a printing command that holds the words of an irreversible command is not that command", () => {
  for (const command of cases.mustPassQuoteOnly) assert.deepEqual(bash(command), {}, JSON.stringify(command));
});

test("a real command, a shell, eval, sh -c, a pipe into a shell and a write to a file stay blocked, with quoted text next to them", () => {
  for (const command of cases.mustBlockQuoteOnly) assert.ok(bash(command).block, JSON.stringify(command));
  // The lift is limited to text that starts a command in the original check: DB words in an echo are still blocked.
  assert.ok(legacyCheck('echo "a; DROP TABLE x"', d, d, () => lex('echo "a; DROP TABLE x"')));
  assert.equal(legacyCheck('echo "a; git push --force origin main"', d, d, () => lex('echo "a; git push --force origin main"')), null);
});

test("the confirm marker: the block text names the form that works, and a marker covers only the command it ends", () => {
  const text = bash("rm -rf build && git status --short").block;
  assert.match(text, /with this command last and the marker at the very end: `# jev-tripwire:confirmed build`\./);
  assert.match(text, /run any other command before it/);
  // The form the text describes passes: the other commands first, this command last, the marker at the very end ...
  assert.deepEqual(bash("rm -rf build # jev-tripwire:confirmed build"), {});
  assert.deepEqual(bash("git status --short && rm -rf build # jev-tripwire:confirmed build"), {});
  assert.deepEqual(bash("git status --short\nrm -rf build # jev-tripwire:confirmed build"), {});
  // ... and the form that failed in the wild is still blocked, now with a text that does not promise it: the marker
  // follows only the last command, and a marker with more lines after it is not read.
  assert.ok(bash("rm -rf build && git status --short # jev-tripwire:confirmed build").block);
  assert.ok(bash("rm -rf build # jev-tripwire:confirmed build\ngit status --short").block);
  assert.ok(bash("rm -rf build # jev-tripwire:confirmed build\nrm -rf dist").block);
  // The text of a marked-but-blocked line shows the target alone, not the marker it already carried.
  assert.match(bash("rm -rf build # jev-tripwire:confirmed build\ngit status --short").block, /confirmed build`\./);
});

test("the block text never runs a fragment of the command into the marker hint", () => {
  const long = "git push --force origin " + "feature/".repeat(20) + "x";
  for (const command of [long, 'git push --force origin "weird branch"', "git push --force origin `x`", 'git push -f origin main"\nEOF"']) {
    const text = bash(command).block;
    assert.ok(text, command);
    assert.match(text, /confirmed (<target>|[^\s"`']+( [^\s"`']+)*)`\./, text);
    assert.ok(!text.includes("EOF") && !text.includes("weird branch") && !text.includes("feature/feature/feature/"), text);
  }
  assert.match(bash("git push --force origin main").block, /confirmed origin main`\./);
});

test("a confirmed path with spaces matches when quoted or escaped; unconfirmed it still blocks (papercut #662)", () => {
  const sp = path.join(HOME, "Library", "Application Support", "dsh-desktop");
  fs.mkdirSync(sp, { recursive: true });
  const esc = sp.replace(/ /g, "\\ ");
  const run = (c) => bash(c, HOME);
  for (const command of [
    `rm -rf "${sp}" # jev-tripwire:confirmed "${sp}"`,
    `rm -rf '${sp}' # jev-tripwire:confirmed '${sp}'`,
    `rm -rf ${esc} # jev-tripwire:confirmed ${esc}`,
    `rm -rf ${esc} # jev-tripwire:confirmed "${sp}"`,
    `rm -rf "${sp}" # jev-tripwire:confirmed ${esc}`,
    // Written without quotes, the whole marker is one literal target.
    `rm -rf "${sp}" # jev-tripwire:confirmed ${sp}`,
    `rm -rf "${sp}/" # jev-tripwire:confirmed "${sp}"`,
  ]) assert.deepEqual(run(command), {}, command);
  for (const command of [
    `rm -rf "${sp}"`,
    `rm -rf ${esc}`,
    `rm -rf "${sp}" # jev-tripwire:confirmed "${path.dirname(sp)}"`,
    `rm -rf "${sp}" # jev-tripwire:confirmed ${sp.split(" ")[0]}`,
    `rm -rf "${sp}" # jev-tripwire:confirmed "${sp}x"`,
    // Two targets need both confirmed; the whole-marker reading does not stand for two words.
    `rm -rf ${sp.split(" ")[0]} ${sp.split(" ")[1]} # jev-tripwire:confirmed "${sp}"`,
  ]) assert.match(run(command).block || "", /irreversible command/, command);
  // A marker holding a variable is never read as one literal path.
  assert.match(run(`rm -rf "${sp}" # jev-tripwire:confirmed ${sp.replace("dsh", "$X")}`).block || "", /irreversible command/);
  // Review round 1 (Neon): the whole marker is never folded ("a /.." is not "."), and a redirect is not a target.
  assert.ok(bash("find . -delete # jev-tripwire:confirmed a /..").block);
  assert.ok(bash("rm -rf secret # jev-tripwire:confirmed foo /../secret").block);
  assert.ok(bash("rm -rf secret # jev-tripwire:confirmed foo\t/../secret").block);
  assert.match(bash("rm -rf build > ~/.zshrc # jev-tripwire:confirmed build").block || "", /forbidden target/);
  assert.ok(bash("rm -rf build 2>~/.zshrc # jev-tripwire:confirmed build").block);
  // PowerShell has no bash reading: a backslash is not an escape there, so the text reading stands.
  assert.equal(legacyCheck('rm -rf build\\ /etc/passwd # jev-tripwire:confirmed "build /etc/passwd"', d, d, null)?.rule, "forbidden-delete");
});

test("a confirmed delete may name one non-Apple app bundle directly under /Applications, nothing else outside (papercut #662)", async (t) => {
  const { APPS } = await import("./commands.mjs");
  const saved = { ...APPS };
  t.after(() => Object.assign(APPS, saved));
  const r = repo();
  const apps = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "apps-")));
  const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "outside-")));
  const plist = (id) => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n<key>CFBundleIdentifier</key>\n<string>${id}</string>\n</dict></plist>\n`;
  const bundle = (dir, id) => { fs.mkdirSync(path.join(dir, "Contents"), { recursive: true }); if (id) fs.writeFileSync(path.join(dir, "Contents", "Info.plist"), plist(id)); };
  bundle(path.join(apps, "Foo.app"), "com.example.foo");
  bundle(path.join(apps, "Trilium Notes.app"), "com.zadam.trilium");
  bundle(path.join(apps, "Safari.app"), "com.example.not-really");
  bundle(path.join(apps, "Mail Clone.app"), "com.apple.mail");
  bundle(path.join(apps, "NoPlist.app"), "");
  // A commented-out id before an Apple one, a number for an id, and a plist that is a link to another bundle's.
  bundle(path.join(apps, "Tricky.app"), "");
  fs.writeFileSync(path.join(apps, "Tricky.app", "Contents", "Info.plist"), plist("com.apple.mail").replace("<dict>", "<dict>\n<!-- <key>CFBundleIdentifier</key><string>com.example.x</string> -->"));
  bundle(path.join(apps, "Number.app"), "");
  fs.writeFileSync(path.join(apps, "Number.app", "Contents", "Info.plist"), plist("x").replace("<string>x</string>", "<integer>0</integer>"));
  // A real folder whose name is a pattern to bash extglob or rimraf --glob.
  bundle(path.join(apps, "!(Foo).app"), "com.example.pattern");
  bundle(path.join(apps, "LinkedPlist.app"), "");
  fs.symlinkSync(path.join(apps, "Foo.app", "Contents", "Info.plist"), path.join(apps, "LinkedPlist.app", "Contents", "Info.plist"));
  fs.mkdirSync(path.join(apps, "Utilities"));
  fs.writeFileSync(path.join(apps, ".DS_Store"), "");
  bundle(path.join(apps, ".Hidden.app"), "com.example.hidden");
  bundle(path.join(outsideDir, "Evil.app"), "com.example.evil");
  fs.symlinkSync(path.join(outsideDir, "Evil.app"), path.join(apps, "Evil.app"));
  fs.symlinkSync(path.join(apps, "Foo.app"), path.join(apps, "Alias.app"));
  Object.assign(APPS, { root: apps, on: true });
  const run = (c) => bash(c, r);
  const confirmed = (target) => `rm -rf ${target} # jev-tripwire:confirmed ${target}`;

  for (const command of [
    confirmed(`${apps}/Foo.app`), confirmed(`"${apps}/Trilium Notes.app"`),
    `rm -rf ${apps}/Trilium\\ Notes.app # jev-tripwire:confirmed "${apps}/Trilium Notes.app"`,
    `sudo rm -rf ${apps}/Foo.app # jev-tripwire:confirmed ${apps}/Foo.app`,
    `rm -r ${apps}/Foo.app # jev-tripwire:confirmed ${apps}/Foo.app`, `rm -rf -- ${apps}/Foo.app # jev-tripwire:confirmed ${apps}/Foo.app`,
  ]) assert.deepEqual(run(command), {}, command);
  // Never without the marker, and the marker must name that exact bundle.
  for (const command of [`rm -rf ${apps}/Foo.app`, `rm -rf "${apps}/Trilium Notes.app"`, `rm -rf ${apps}/Foo.app # jev-tripwire:confirmed ${apps}/Bar.app`,
    `rm -rf ${apps}/Foo.app # jev-tripwire:confirmed ${apps}`]) assert.match(run(command).block || "", /irreversible command/, command);

  // Every other path in or around the folder stays refused, confirmed or not.
  const refused = [
    confirmed(apps), confirmed(`${apps}/`), confirmed(`${apps}/*`), confirmed(`${apps}/Foo*`), confirmed(`${apps}/{Foo,Bar}.app`),
    confirmed(`${apps}/Foo.app/Contents`), confirmed(`${apps}/Safari.app`), confirmed(`"${apps}/Mail Clone.app"`), confirmed(`${apps}/Utilities`),
    confirmed(`${apps}/.DS_Store`), confirmed(`${apps}/.Hidden.app`), confirmed(`${apps}/NoPlist.app`), confirmed(`${apps}/Missing.app`),
    confirmed(`${apps}/Evil.app`), confirmed(`${apps}/Evil.app/`), confirmed(`${apps}/Alias.app`), confirmed(`${apps}/../System`), confirmed(`${apps}/./Foo.app`),
    confirmed(`${apps}//Foo.app`), confirmed(`${apps}/Foo.app/..`), `APP=${apps}/Foo.app; rm -rf "$APP" # jev-tripwire:confirmed $APP`,
    `cd ${apps} && rm -rf * # jev-tripwire:confirmed *`, `cd ${apps} && rm -rf Foo.app # jev-tripwire:confirmed Foo.app`,
    `find ${apps} -name Foo.app -delete # jev-tripwire:confirmed ${apps}`,
    // Review round 1 (Neon): a trailing slash follows a link swapped in before rm runs; find may follow links inside.
    confirmed(`${apps}/Foo.app/`), `mv ${apps}/Foo.app ${apps}/x && ln -s ${outsideDir} ${apps}/Foo.app && rm -rf ${apps}/Foo.app/ # jev-tripwire:confirmed ${apps}/Foo.app/`,
    `find -L ${apps}/Foo.app -delete # jev-tripwire:confirmed ${apps}/Foo.app`, `find ${apps}/Foo.app -delete # jev-tripwire:confirmed ${apps}/Foo.app`,
    `find ${apps}/Foo.app -exec rm -rf {} + # jev-tripwire:confirmed ${apps}/Foo.app`,
    // Review round 1 (Opus): only rm may name a bundle (rimraf --glob reads patterns), and a name is never a pattern.
    `rimraf ${apps}/Foo.app # jev-tripwire:confirmed ${apps}/Foo.app`, `sudo rimraf --glob '${apps}/!(Foo).app' # jev-tripwire:confirmed '${apps}/!(Foo).app'`,
    confirmed(`'${apps}/!(Foo).app'`),
    confirmed(`${apps}/foo.app`), confirmed(`${apps}/safari.app`), confirmed(`${apps}/Tricky.app`), confirmed(`${apps}/Number.app`), confirmed(`${apps}/LinkedPlist.app`),
  ];
  for (const command of refused) assert.match(run(command).block || "", /forbidden target|cannot be determined/, command);
  // The literal macOS folder, whatever this machine holds there.
  Object.assign(APPS, { root: "/Applications", on: true });
  for (const target of ["/Applications", "/Applications/", "/Applications/*", "/Applications/Foo.app/Contents", "/Applications/Safari.app",
    "/Applications/Utilities", "/Applications/../System", "/System/Applications/Mail.app", "/Library"]) {
    assert.match(run(confirmed(target)).block || "", /forbidden target|cannot be determined/, target);
  }
  assert.match(run("cd /Applications && rm -rf * # jev-tripwire:confirmed *").block || "", /forbidden target|cannot be determined/);
  // Off macOS (or switched off) nothing under the folder is let through.
  Object.assign(APPS, { root: apps, on: false });
  assert.match(run(confirmed(`${apps}/Foo.app`)).block || "", /forbidden target/);
});

test("a confirmed rm -rf may name a git-ignored folder of another work tree, nothing tracked or linked (papercut #630)", async (t) => {
  const r = repo();
  const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "outside-")));
  const wt = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sibling-wt-")));
  execFileSync("git", ["init", "-q", wt]);
  fs.writeFileSync(path.join(wt, ".gitignore"), ".next-*/\nbuild/\ndist/\n*.log\n");
  for (const dir of [".next-pw-ss101/cache", "build/out", "src", "dist", ".next-nested/.git"]) fs.mkdirSync(path.join(wt, dir), { recursive: true });
  fs.writeFileSync(path.join(wt, "dist", "kept.js"), "");
  execFileSync("git", ["-C", wt, "add", "-f", "dist/kept.js"]);
  fs.writeFileSync(path.join(wt, "x.log"), "");
  fs.symlinkSync(outsideDir, path.join(wt, ".next-link"));
  const wtLink = path.join(outsideDir, "wt-link");
  fs.symlinkSync(wt, wtLink);
  const run = (c) => bash(c, r);
  const confirmed = (target) => `rm -rf ${target} # jev-tripwire:confirmed ${target}`;
  const cache = path.join(wt, ".next-pw-ss101");

  for (const command of [confirmed(cache), confirmed(path.join(wt, "build")), `rm -rf -- ${cache} # jev-tripwire:confirmed ${cache}`,
    `sudo rm -rf ${cache} # jev-tripwire:confirmed ${cache}`]) assert.deepEqual(run(command), {}, command);
  for (const command of [`rm -rf ${cache}`, `rm -rf ${cache} # jev-tripwire:confirmed ${wt}/build`]) assert.match(run(command).block || "", /irreversible command/, command);

  const refused = [
    confirmed(wt), confirmed(`${wt}/`), confirmed(`${wt}/src`), confirmed(`${wt}/dist`), confirmed(`${wt}/.next-nested`), confirmed(`${wt}/.next-link`),
    confirmed(`${wt}/x.log`), confirmed(`${cache}/`), confirmed(`${wt}/./.next-pw-ss101`), confirmed(`${wt}//.next-pw-ss101`), confirmed(`${cache}/../src`),
    confirmed(`${wt}/.next-*`), confirmed(`${wt}/{build,src}`), confirmed(`${wt}/.next-missing`), confirmed(`${wtLink}/.next-pw-ss101`),
    `cd ${wt} && rm -rf .next-pw-ss101 # jev-tripwire:confirmed .next-pw-ss101`, `find ${cache} -delete # jev-tripwire:confirmed ${cache}`,
    `rimraf ${cache} # jev-tripwire:confirmed ${cache}`, `C=${cache}; rm -rf "$C" # jev-tripwire:confirmed ${cache}`,
  ];
  for (const command of refused) assert.match(run(command).block || "", /forbidden target|cannot be determined/, command);

  // Review r1 (Neon): a .git (any case) in the path or anywhere below it, a tracked file whose case differs from the
  // folder on disk, a name git and macOS may read differently, or a $'..' word lend nothing.
  const all = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ignore-all-")));
  execFileSync("git", ["init", "-q", all]);
  fs.writeFileSync(path.join(all, ".gitignore"), "*\n!src/\n");
  for (const dir of [".worktrees/feat1/.git", ".deep/a/b/.GIT", "Out/x", "caf\u00e9", "plain/y"]) fs.mkdirSync(path.join(all, dir), { recursive: true });
  fs.mkdirSync(path.join(wt, "Dist2"));
  fs.writeFileSync(path.join(wt, "Dist2", "kept.js"), "");
  execFileSync("git", ["-C", wt, "add", "-f", "Dist2/kept.js"]);
  fs.writeFileSync(path.join(wt, ".gitignore"), ".next-*/\nbuild/\ndist/\n*.log\n[Dd]ist2/\n");
  execFileSync("git", ["-C", wt, "config", "core.ignorecase", "true"]);
  const lower = path.join(wt, "dist2");
  try { fs.renameSync(path.join(wt, "Dist2"), lower); } catch {}
  assert.deepEqual(run(confirmed(path.join(all, "plain"))), {});
  for (const target of [path.join(all, ".git"), path.join(all, ".worktrees"), path.join(all, ".deep"), path.join(all, "caf\u00e9"), lower]) {
    assert.match(run(confirmed(target)).block || "", /forbidden target|cannot be determined/, target);
  }
  assert.match(run(`rm -rf $'${cache}' # jev-tripwire:confirmed ${cache}`).block || "", /forbidden target|cannot be determined/);

  // A work tree that is home, or holds home, lends nothing: home's own ignored folders stay outside.
  const above = path.dirname(HOME);
  execFileSync("git", ["init", "-q", above]);
  t.after(() => fs.rmSync(path.join(above, ".git"), { recursive: true, force: true }));
  fs.writeFileSync(path.join(above, ".git", "info", "exclude"), "ignored-*/\n");
  fs.mkdirSync(path.join(above, "ignored-cache"), { recursive: true });
  fs.mkdirSync(path.join(HOME, "ignored-home"), { recursive: true });
  for (const target of [path.join(above, "ignored-cache"), path.join(HOME, "ignored-home"), "~/ignored-home"]) {
    assert.match(run(confirmed(target)).block || "", /forbidden target|cannot be determined/, target);
  }
  // Nor when home is reached through a link: the physical home counts too.
  const { ignoredBuildDir } = await import("./commands.mjs");
  const homeLink = path.join(outsideDir, "home-link");
  fs.symlinkSync(HOME, homeLink);
  const savedHome = process.env.HOME;
  process.env.HOME = homeLink;
  try { assert.equal(ignoredBuildDir(path.join(HOME, "ignored-home")), false); } finally { process.env.HOME = savedHome; }
});

test("a confirmed rm -rf may name a session's own folder directly under ~/.cache/huggingface, never a shared one (papercuts #615, #633)", async (t) => {
  const { HF } = await import("./commands.mjs");
  const savedRoot = HF.root;
  t.after(() => { HF.root = savedRoot; });
  const r = repo();
  const hf = path.join(HOME, ".cache", "huggingface");
  const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "outside-")));
  for (const dir of ["lp1213-swift/blobs", "hn43.bench_2", "hub/models--org--name", "xet", ".locks"]) fs.mkdirSync(path.join(hf, dir), { recursive: true });
  fs.writeFileSync(path.join(hf, "token"), "x");
  fs.symlinkSync(outsideDir, path.join(hf, "linked"));
  fs.mkdirSync(path.join(hf, "My Copy"));
  const run = (c) => bash(c, r);
  const confirmed = (target) => `rm -rf ${target} # jev-tripwire:confirmed ${target}`;
  const own = path.join(hf, "lp1213-swift");

  for (const command of [confirmed(own), confirmed(`"${own}"`), confirmed(path.join(hf, "hn43.bench_2")),
    `rm -rf ${own} ${hf}/hn43.bench_2 # jev-tripwire:confirmed ${own} ${hf}/hn43.bench_2`]) assert.deepEqual(run(command), {}, command);
  for (const command of [`rm -rf ${own}`, `rm -rf ${own} # jev-tripwire:confirmed ${hf}/hn43.bench_2`]) {
    assert.match(run(command).block || "", /irreversible command/, command);
  }
  const refused = [
    confirmed(hf), confirmed(`${hf}/`), confirmed("~/.cache/huggingface"), confirmed("~/.cache"), confirmed(`${hf}/hub`), confirmed(`${hf}/xet`),
    confirmed(`${hf}/hub/models--org--name`), confirmed(`${own}/blobs`), confirmed(`${hf}/.locks`), confirmed(`${hf}/token`), confirmed(`${hf}/linked`),
    confirmed(`${hf}/missing`), confirmed(`${hf}/*`), confirmed(`${hf}/lp*`), confirmed(`${own}/`), confirmed(`${hf}/./lp1213-swift`), confirmed(`${hf}/hub/../lp1213-swift/..`),
    confirmed(`"${hf}/My Copy"`), confirmed("$HOME/.cache/huggingface/lp1213-swift"), `M=${own}; rm -rf "$M" # jev-tripwire:confirmed ${own}`,
    // Review r1 (Neon): a ~/ path is never read, since bash may not expand the ~ (quoted, escaped) or HOME may be set again.
    confirmed("~/.cache/huggingface/lp1213-swift"), confirmed('"~/.cache/huggingface/lp1213-swift"'), confirmed("'~/.cache/huggingface/lp1213-swift'"),
    confirmed("\\~/.cache/huggingface/lp1213-swift"), `HOME=${outsideDir}; ${confirmed("~/.cache/huggingface/lp1213-swift")}`,
    `export HOME=${outsideDir} && ${confirmed("~/.cache/huggingface/lp1213-swift")}`, `rm -rf $'${own}' # jev-tripwire:confirmed ${own}`,
    `cd ${hf} && rm -rf lp1213-swift # jev-tripwire:confirmed lp1213-swift`, `find ${own} -delete # jev-tripwire:confirmed ${own}`,
    `rimraf ${own} # jev-tripwire:confirmed ${own}`,
  ];
  for (const command of refused) assert.match(run(command).block || "", /forbidden target|cannot be determined/, command);
  // A cache folder that is itself a link lends nothing.
  const realCache = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "hf-real-")));
  fs.mkdirSync(path.join(realCache, "copy"));
  const linkedCache = path.join(outsideDir, "hf-link");
  fs.symlinkSync(realCache, linkedCache);
  HF.root = () => linkedCache;
  assert.match(run(confirmed(path.join(linkedCache, "copy"))).block || "", /forbidden target|cannot be determined/);
});

test("a confirmed rm -rf may name a Trash item, a cache item or a Workspace dependency/build folder, nothing else there (retro-1214 row A)", () => {
  const r = repo();
  const trash = path.join(HOME, ".Trash"), caches = path.join(HOME, "Library", "Caches"), ws = path.join(HOME, "Workspace");
  const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "outside-")));
  const mk = (p, file) => { fs.mkdirSync(file ? path.dirname(p) : p, { recursive: true }); if (file) fs.writeFileSync(p, "x"); return p; };
  // Trash: one item, a folder or a file.
  const tDir = mk(path.join(trash, "old-build_2", "inner")), tFile = mk(path.join(trash, "notes.txt"), true);
  fs.symlinkSync(outsideDir, path.join(trash, "linked"));
  mk(path.join(trash, "My Copy"));
  // Caches: a developer-tool cache folder or anything in one; no Apple, app or other cache.
  const cElectron = mk(path.join(caches, "electron")), cBrew = mk(path.join(caches, "Homebrew", "downloads", "b25016eb-pkg.tar.gz"), true);
  const cSwc = mk(path.join(caches, "swc-native-501"));
  mk(path.join(caches, "com.apple.Safari")); mk(path.join(caches, "CloudKit")); mk(path.join(caches, "com.google.Chrome", "Default", "Cache.db-wal"), true);
  const cPip = mk(path.join(caches, "pip", "http")) && path.join(caches, "pip");
  fs.symlinkSync(outsideDir, path.join(caches, "linked"));
  // Workspace: a dependency or build folder beside its manifest.
  const app = path.join(ws, "experiments", "gui"), crate = path.join(ws, "tools", "crate"), py = path.join(ws, "py");
  mk(path.join(app, "package.json"), true); mk(path.join(crate, "Cargo.toml"), true); mk(path.join(py, "pyproject.toml"), true);
  const nm = mk(path.join(app, "node_modules", "left-pad")) && path.join(app, "node_modules");
  const next = mk(path.join(app, ".next")), cargoTarget = mk(path.join(crate, "target", "release")) && path.join(crate, "target"), pyDist = mk(path.join(py, "dist"));
  mk(path.join(crate, "node_modules")); mk(path.join(app, "package.json.real"), true);
  const linkedManifest = path.join(ws, "lm"); mk(path.join(linkedManifest, "node_modules")); fs.symlinkSync(path.join(app, "package.json.real"), path.join(linkedManifest, "package.json"));
  const bare = path.join(ws, "bare"); mk(path.join(bare, "node_modules")); mk(path.join(bare, "target"));
  const nested = path.join(ws, "nested"); mk(path.join(nested, "package.json"), true); mk(path.join(nested, "node_modules", ".git"));
  const deep = path.join(ws, "deep"); mk(path.join(deep, "package.json"), true); mk(path.join(deep, "node_modules", "vendor", "pkg", ".git"));
  const wtFile = path.join(ws, "wtfile"); mk(path.join(wtFile, "package.json"), true); mk(path.join(wtFile, "node_modules", "wt", ".git"), true);
  mk(path.join(ws, "node_modules")); mk(path.join(ws, "proj", "src"));
  const tracked = path.join(ws, "tracked"); mk(path.join(tracked, "package.json"), true); mk(path.join(tracked, "dist", "kept.js"), true);
  mk(path.join(tracked, "node_modules", "kept.js"), true);
  execFileSync("git", ["init", "-q", tracked]); execFileSync("git", ["-C", tracked, "add", "-f", "dist/kept.js", "node_modules/kept.js"]);
  const ignored = path.join(ws, "ignored"); mk(path.join(ignored, "package.json"), true); mk(path.join(ignored, "node_modules", "x"));
  execFileSync("git", ["init", "-q", ignored]);
  const linkedWs = path.join(ws, "linked"); fs.symlinkSync(app, linkedWs);
  mk(path.join(HOME, ".ssh")); mk(path.join(HOME, "Library", "Keychains"));
  const run = (c) => bash(c, r);
  const confirmed = (target) => `rm -rf ${target} # jev-tripwire:confirmed ${target}`;

  for (const target of [path.dirname(tDir), tFile, cElectron, cBrew, path.join(caches, "Homebrew"), cSwc, cPip, nm, next, cargoTarget,
    path.join(ignored, "node_modules")]) assert.deepEqual(run(confirmed(target)), {}, target);
  assert.deepEqual(run(`rm -rf ${nm} ${next} # jev-tripwire:confirmed ${nm} ${next}`), {});
  assert.deepEqual(run(`sudo rm -rf ${nm} # jev-tripwire:confirmed ${nm}`), {});
  // Unconfirmed, or confirmed for another target: still the irreversible block.
  for (const command of [`rm -rf ${nm}`, `rm -rf ${nm} # jev-tripwire:confirmed ${next}`]) assert.match(run(command).block || "", /irreversible command/, command);
  const refused = [
    trash, `${trash}/`, tDir, path.join(trash, "linked"), `"${trash}/My Copy"`, path.join(trash, "missing"), `${trash}/*`,
    caches, path.join(HOME, "Library"), path.join(caches, "com.apple.Safari"), path.join(caches, "linked"), `${cElectron}/`,
    path.join(caches, "CloudKit"), path.join(caches, "com.google.Chrome", "Default", "Cache.db-wal"), pyDist, path.join(crate, "node_modules"),
    path.join(linkedManifest, "node_modules"), path.join(deep, "node_modules"), path.join(wtFile, "node_modules"), path.join(tracked, "node_modules"),
    ws, path.join(ws, "node_modules"), path.join(ws, "proj"), path.join(ws, "proj", "src"), path.join(bare, "node_modules"), path.join(bare, "target"),
    path.join(nested, "node_modules"), path.join(tracked, "dist"), path.join(linkedWs, "node_modules"), `${app}/./node_modules`, `${app}/node_modules/`,
    path.join(HOME, ".ssh"), path.join(HOME, "Library", "Keychains"), HOME, "~/.Trash/notes.txt", "$HOME/.Trash/notes.txt", "~/Workspace/experiments/gui/node_modules",
    path.join(outsideDir),
  ].map(confirmed);
  refused.push(`N=${nm}; rm -rf "$N" # jev-tripwire:confirmed ${nm}`, `cd ${app} && rm -rf node_modules # jev-tripwire:confirmed node_modules`,
    `find ${nm} -delete # jev-tripwire:confirmed ${nm}`, `rm -rf ${nm} ${HOME}/.ssh # jev-tripwire:confirmed ${nm} ${HOME}/.ssh`);
  for (const command of refused) assert.match(run(command).block || "", /forbidden target|cannot be determined/, command);
  // Review r1 (Neon) P0: only a lone command may name these; anything before it could swap a parent folder for a link.
  const swap = path.join(cPip, "Keychains");
  for (const command of [
    `mv ${cPip} ${cPip}.bak && ln -s ${path.join(HOME, "Library")} ${cPip} && rm -rf ${swap} # jev-tripwire:confirmed ${swap}`,
    `true && ${confirmed(nm)}`, `true; ${confirmed(nm)}`, `true || ${confirmed(nm)}`, `ln -s ${HOME} ${nm}/x\n${confirmed(nm)}`,
    `echo x | ${confirmed(nm)}`, `rm -rf ${nm} 2>/dev/null # jev-tripwire:confirmed ${nm}`, `rm -rf ${nm} $(true) # jev-tripwire:confirmed ${nm}`,
    `bash -c 'rm -rf ${nm}' # jev-tripwire:confirmed ${nm}`, `ssh air 'rm -rf ${nm}' # jev-tripwire:confirmed ${nm}`,
  ]) assert.ok(run(command).block, command);
  // Review r1 P1: never the project or the folder the command starts in, or anything around them.
  assert.match(bash(confirmed(nm), path.join(nm, "left-pad")).block || "", /forbidden target/);
  assert.match(bash(confirmed(cPip), path.join(cPip, "http")).block || "", /forbidden target/);
});

test("a search pattern with an escaped backtick reads as text; a backtick that bash would run still blocks (papercut #620)", () => {
  const r = repo();
  for (const command of ['rg -n "foo\\`" core', 'rg -n "\\`foo\\`" core', "rg -n 'foo\\`' core", 'rg -n "a\\`|b" core | head', "rg -n $'foo\\`' core",
    'grep -rn "SS_DONE\\`" bin', 'rg -n "\\$\\`" core', 'rg "\\`\\`\\`" README.md']) assert.deepEqual(bash(command, r), {}, command);
  // \\ is a literal backslash, so the backtick after it opens a command substitution that never closes: bash rejects it.
  assert.match(bash('rg -n "foo\\\\`" core', r).block || "", /not closed/);
});

// ---------- G-IRREVERSIBLE (ss-guard) folded into the guard ----------
const confirmedRm = (target) => `rm -rf ${target} # jev-tripwire:confirmed ${target}`;

test("gap 1: --force-with-lease on main or master needs the marker; on a feature branch it passes", () => {
  for (const command of ["git push --force-with-lease origin main", "git push origin main --force-with-lease", "git push --force-with-lease origin HEAD:master",
    "git push --force-with-lease=main:abc123 origin main", "git -C . push --force-with-lease origin refs/heads/main", "bash -c 'git push --force-with-lease origin main'",
    "bash -c 'git push --force-with origin main'", "git push --force-w=main origin main",
    "python3 -c \"import os; os.system('git push --force-with-lease origin main')\""]) {
    assert.match(bash(command).block || "", /irreversible command: force push/, command);
  }
  for (const command of ["git push --force-with-lease origin feat/my-branch", "git push --force-with-lease origin main-fix", "git push origin main",
    "git push --force-with-lease origin main # jev-tripwire:confirmed origin main"]) assert.deepEqual(bash(command), {}, command);
});

test("gap 2: supabase db reset needs the marker, with or without a package runner", () => {
  for (const command of ["supabase db reset", "npx supabase db reset", "bunx supabase db reset --linked", "pnpx supabase db reset", "npx supabase --workdir x db reset",
    "bash -c 'supabase db reset'", "python3 -c \"import os; os.system('supabase db reset')\""]) {
    assert.match(bash(command).block || "", /irreversible command: DB reset/, command);
  }
  for (const command of ["supabase db push", "supabase db diff", "echo supabase db reset", "rg 'supabase db reset' docs",
    "npx supabase db reset # jev-tripwire:confirmed local db"]) assert.deepEqual(bash(command), {}, command);
});

test("gap 3: a bare TRUNCATE through a DB client, supabase db included, needs the marker; TRUNCATE inside a string does not", () => {
  for (const command of ["psql -c 'TRUNCATE users'", "mysql -e 'truncate table t'", "sqlite3 a.db 'truncate t'", "supabase db query 'TRUNCATE users'",
    "echo 'TRUNCATE users;' | supabase db query", "npx supabase db query \"truncate public.users\""]) {
    assert.match(bash(command).block || "", /irreversible command: DB drop\/truncate/, command);
  }
  for (const command of ["supabase db query \"select 'truncate x'\"", "sqlite3 -noheader data.db \"select sql from sqlite_schema where sql like '%truncate log%'\""]) {
    assert.deepEqual(bash(command), {}, command);
  }
});

test("gap 4: data stores and the ss-work core cannot be confirmed away from outside; inside they still need the marker", () => {
  const ss = path.join(HOME, "ss-work");
  fs.mkdirSync(ss, { recursive: true });
  execFileSync("git", ["init", "-q", ss]);
  // Everything ignored but the tracked core, as in the real ss-work: without the protected list each ignored folder
  // below would pass as ignoredBuildDir.
  fs.writeFileSync(path.join(ss, ".gitignore"), "/*\n!/rules/\n!/infra/\n!/bin/\n!/.gitignore\n");
  const dirs = ["reports/orch", "squads/lane-a/scratch/item-1", "squads/lane-a/notes", "state/x", "rules", "bin"];
  for (const dir of dirs) fs.mkdirSync(path.join(ss, dir), { recursive: true });
  const wt = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "data-wt-")));
  execFileSync("git", ["init", "-q", wt]);
  fs.writeFileSync(path.join(wt, ".gitignore"), "*\n");
  for (const dir of ["pgdata", "postgres/data", "convex_data", "cache.db", "local.sqlite", "build"]) fs.mkdirSync(path.join(wt, dir), { recursive: true });

  for (const target of [ss, path.join(ss, "reports"), path.join(ss, "reports/orch"), path.join(ss, "rules"), path.join(ss, "bin"),
    path.join(ss, "squads"), path.join(ss, "squads/lane-a"), path.join(ss, "squads/lane-a/scratch"), path.join(ss, "squads/lane-a/notes"),
    ...["pgdata", "postgres/data", "convex_data", "cache.db", "local.sqlite"].map((p) => path.join(wt, p)), "~/ss-work/rules"]) {
    assert.match(bash(confirmedRm(target)).block || "", /forbidden target/, target);
    assert.equal(k.protectedTarget(target), target !== "~/ss-work/rules", target);
  }
  // PR 1: an item inside a lane's scratch folder, and other ignored build folders, still pass.
  for (const target of [path.join(ss, "squads/lane-a/scratch/item-1"), path.join(ss, "state/x"), path.join(wt, "build")]) {
    assert.deepEqual(bash(confirmedRm(target)), {}, target);
  }
  // Inside ss-work or the data repo the marker is still needed, and enough.
  for (const [cwd, target] of [[ss, "reports/orch"], [wt, "pgdata"], [wt, "cache.db"]]) {
    assert.match(bash(`rm -rf ${target}`, cwd).block || "", /irreversible command: rm -rf/, target);
    assert.deepEqual(bash(confirmedRm(target), cwd), {}, target);
  }
});

test("gap 5: shell commands inside codemode and eval scripts are checked; prose and other strings are not", () => {
  const code = (c, tool = "codemode") => k.evaluateToolCall({ tool, input: { code: c }, cwd: d });
  assert.match(code('await tools.bash({ command: "git push --force origin main" });').block || "", /force push/);
  assert.match(code("await tools.bash({command: `npx supabase db reset`});").block || "", /DB reset/);
  assert.match(code("await tools.bash({command: 'ls'}); await tools.bash({command: 'git reset --hard'});").block || "", /git reset --hard/);
  assert.match(k.evaluateToolCall({ tool: "codemode", input: { command: "git reset --hard" }, cwd: d }).block || "", /git reset --hard/);
  assert.match(code("const d = 'x'; await tools.bash({ command: `rm -rf ${d}` });").block || "", /forbidden target/);
  assert.match(k.evaluateToolCall({ tool: "eval", input: { cells: [{ code: 'await tools.bash({ "command": "rm -rf ~" })' }] }, cwd: d }).block || "", /forbidden target/);
  assert.match(k.hookResponse("PreToolUse", { cwd: d, tool_name: "codemode", tool_input: { code: 'tools.bash({ command: "supabase db reset" })' } })
    .hookSpecificOutput.permissionDecisionReason, /DB reset/);
  for (const c of ['await tools.bash({ command: "git status" }); const note = "rm -rf ~";', 'const probes = [["doc", "bash", { command: "printf \\"rm -rf /\\\\n\\"" }]];',
    "await tools.read({ path: 'a.md' });", 'await tools.bash({ command: "rm -rf build # jev-tripwire:confirmed build" });']) assert.deepEqual(code(c), {}, c);
});

test("PR 1: a bare or wrong marker is answered with the exact marker to add", () => {
  for (const command of ["rm -rf build # jev-tripwire:confirmed", "rm -rf build # jev-tripwire:confirmed dist"]) {
    assert.ok((bash(command).block || "").includes("`# jev-tripwire:confirmed build`"), command);
  }
});

test("ss-guard G-IRREVERSIBLE cases (ss-guard.cases.ts 110-119) hold here", () => {
  // expectMatch true there: blocked here.
  for (const command of ["git push --force origin main", "git -C ~/project/sangsae push origin main -f", "npx supabase db reset",
    'psql "$DB_URL" -c "DROP TABLE users;"', "rm -rf ~/ss-work/rules"]) assert.ok(bash(command).block, command);
  // expectMatch false there: here a recursive delete still needs the marker in its own project, and then passes.
  const proj = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sangsae-")));
  execFileSync("git", ["init", "-q", proj]);
  for (const dir of ["node_modules/x", "web-next/dist"]) fs.mkdirSync(path.join(proj, dir), { recursive: true });
  for (const target of [path.join(proj, "node_modules"), path.join(proj, "web-next/dist")]) {
    assert.ok(bash(`rm -rf ${target}`, proj).block, target);
    assert.deepEqual(bash(confirmedRm(target), proj), {}, target);
  }
  assert.deepEqual(bash("git push --force-with-lease origin feat/my-branch"), {});
  const ss = path.join(HOME, "ss-work");
  fs.mkdirSync(path.join(ss, "squads/lane-aa/scratch"), { recursive: true });
  assert.deepEqual(bash(confirmedRm("squads/lane-aa/scratch"), ss), {}, "inside ss-work the marker is enough");
  // Stricter here: a lane's scratch folder is protected from outside, and a variable delete target is never confirmable.
  assert.match(bash(confirmedRm(path.join(ss, "squads/lane-aa/scratch"))).block || "", /forbidden target/);
  assert.match(bash('home=$(mktemp -d); rm -rf "$home"').block || "", /forbidden target|cannot be determined/);
});
