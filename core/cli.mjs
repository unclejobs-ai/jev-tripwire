// open-adhd core · command-line interface (`open-adhd <command>`).
import { resolveLang, verdictLabel, t } from "./i18n.mjs";
import { analyzePatterns } from "./patterns.mjs";
import { VERSION, DEFAULT_BUDGET, DEFAULT_BET_WEEKS, findRoot, load, save, init, readEvents, repoOf } from "./state.mjs";
import { betAdd, betDone, notNow, lesson, setNow, closeNow, nowThing, triage } from "./work.mjs";
import { lastThread, currentThread, targetThread, keepThread, daysAgo, oneLine } from "./thread.mjs";
import { openParked, findParked, dropIdea } from "./parked.mjs";
import { weekReport, weekLines } from "./week.mjs";
import { check } from "./check.mjs";
import { compass, statusSnapshot } from "./compass.mjs";
import { gitRoot } from "./commands.mjs";
import { heavyRun } from "./heavy.mjs";
import { readStdin, readPreToolPayload, hookResponse, hookResponseAgy, boundedPreToolUse, preToolFallback } from "./hooks.mjs";

/**
 * `open-adhd hook [--format claude|agy] <Event>`. PreToolUse: a shell call, or a payload that cannot be read, is denied
 * on any failure (boundedPreToolUse); other calls and events fail open.
 */
function hook(args) {
  const format = str(flag(args, "format", "claude")).toLowerCase();
  const event = args.shift();
  const write = (out) => { if (out) process.stdout.write(JSON.stringify(out)); return 0; };
  if (event === "PreToolUse") {
    const payload = readPreToolPayload();
    return boundedPreToolUse(format, payload).then(write, () => write(preToolFallback(format, payload)));
  }
  let out = null;
  try {
    out = format === "agy" ? hookResponseAgy(event, readStdin()) : hookResponse(event, readStdin());
  } catch {
    out = format === "agy" ? {} : null;
  }
  return write(out);
}

function flag(args, name, def = undefined) {
  const i = args.indexOf("--" + name);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, v && !v.startsWith("--") ? 2 : 1);
  return v && !v.startsWith("--") ? v : true;
}
const ICON = { ok: "✅", warn: "⚠️ ", fail: "❌" };
function need(root) {
  if (!root) { console.error(t("noStateErr")); process.exit(2); }
  return root;
}
// The replacement each folded command points to (printed with removedFolded).
const FOLDED = { verdict: "foldedVerdict", decide: "foldedDecide", demo: "foldedDemo" };
const str = (v) => (typeof v === "string" ? v : "");
// The host session a shell command runs in: Claude Code's Bash tool sets CLAUDE_CODE_SESSION_ID; pi's bash tool sets
// PI_SESSION_ID (pi docs/environment-variables.md). "" in a plain terminal.
const hostSession = () => process.env.CLAUDE_CODE_SESSION_ID || process.env.PI_SESSION_ID || "";

export function main(argv = process.argv.slice(2)) {
  const args = [...argv];
  const first = args.shift();
  // `--help` / `-h` anywhere (outside the hook) prints the usage instead of becoming a thread or an argument.
  const cmd = first !== "hook" && [first, ...args].some((a) => a === "--help" || a === "-h") ? "help" : first;
  // The hook reads neither the working directory nor the language first: a pre-tool call is classified before any lookup.
  if (cmd === "hook") return hook(args);
  const cwd = process.cwd();
  const lang = resolveLang();
  const ko = lang === "ko";
  try {
    switch (cmd) {
      case "init": {
        const r = init(cwd, { name: str(flag(args, "name")) });
        if (flag(args, "json")) console.log(JSON.stringify(r, null, 2));
        else console.log(r.created
          ? (ko ? `openadhd를 시작했습니다: ${r.root}/.openadhd/\n다음: /open-adhd:ship으로 누구·고통·약속을 정하세요.` : `Initialized open-adhd: ${r.root}/.openadhd/\nNext: run /open-adhd:ship to set target user, pain, and promise.`)
          : (ko ? `이미 있습니다: ${r.root}/.openadhd/` : `Already initialized: ${r.root}/.openadhd/`));
        return 0;
      }
      case "status":
      case "compass": {
        const root = need(findRoot(cwd));
        if (flag(args, "json")) console.log(JSON.stringify(statusSnapshot(root, { includePatterns: true }), null, 2));
        else console.log(compass(root));
        return 0;
      }
      case "patterns": {
        const root = need(findRoot(cwd));
        const p = analyzePatterns(root, { lang });
        if (flag(args, "json")) { console.log(JSON.stringify(p, null, 2)); return 0; }
        console.log(`open-adhd patterns · mode: ${p.mode} · signals: ${p.signals.length}`);
        if (!p.signals.length) console.log(ko ? "✅ 감지된 주의 패턴 없음" : "✅ No active warning patterns detected.");
        for (const sig of p.signals) console.log(`- [${sig.severity}] ${sig.id}: ${sig.short} → ${sig.action}`);
        console.log(`rhythm: NOW done ${p.rhythm.nowDone14d}/${p.rhythm.nowDone14d + p.rhythm.nowNot14d} (14d) · pulls 24h=${p.rhythm.pulls24h} · NOT NOW=${p.rhythm.notnowCount}`);
        return 0;
      }
      case "set": {
        // Removed settings answer before the repo is looked up, so the pointer is shown in any folder.
        if (args[0] === "stage" || args[0] === "freeze") throw new Error(t("removedStages", { what: `set ${args[0]}` }));
        const root = need(findRoot(cwd));
        const key = args.shift(); const val = args.join(" ");
        const s = load(root);
        if (key === "north") s.northStar.sentence = val;
        else if (["who", "pain", "promise"].includes(key)) s.northStar[key] = val;
        else if (key === "nongoal") s.nonGoals.push(val);
        else if (key === "channel") s.channel = val;
        else if (key === "budget") s.budget = Math.max(1, Number(val) || DEFAULT_BUDGET);
        else throw new Error("set north|who|pain|promise|nongoal|channel|budget <value>");
        save(root, s);
        console.log(ko ? "저장했습니다." : "Saved.");
        return 0;
      }
      case "bet": {
        const root = need(findRoot(cwd));
        const asJson = !!flag(args, "json");
        const sub = args.shift();
        if (sub === "add") {
          const paths = str(flag(args, "paths", "")).split(",").map((x) => x.trim()).filter(Boolean);
          const weeks = Number(flag(args, "weeks", DEFAULT_BET_WEEKS)) || DEFAULT_BET_WEEKS;
          const id = betAdd(root, args.join(" "), paths, weeks);
          const b = load(root).bets.find((x) => x.id === id);
          if (asJson) console.log(JSON.stringify(b, null, 2));
          else console.log(b.status === "active"
            ? (ko ? `내기 ${id} 시작 · 기한 ${b.due.slice(0, 10)} (${weeks}주). 기한이 지나면 연장보다 좁히거나 접기.` : `Started bet ${id} · due ${b.due.slice(0, 10)} (${weeks}w). Narrow or drop if overdue.`)
            : (ko ? `내기 ${id}는 대기열에 들어갔습니다 (진행 중인 내기를 끝내면 자동 시작).` : `Queued bet ${id} (auto-starts when active bet finishes).`));
        } else if (sub === "done" || sub === "drop") {
          const next = betDone(root, args[0], sub === "done" ? "done" : "dropped");
          if (asJson) console.log(JSON.stringify({ id: args[0], status: sub === "done" ? "done" : "dropped", nextActive: next }, null, 2));
          else console.log(`${args[0]}: ${sub === "done" ? (ko ? "끝" : "done") : (ko ? "접음" : "dropped")}${next ? (ko ? ` · 대기 중이던 ${next} 시작` : ` · started queued ${next}`) : ""}`);
        } else {
          const bets = load(root).bets;
          if (asJson) console.log(JSON.stringify(bets, null, 2));
          else for (const b of bets) console.log(`${b.id}\t${b.status}\t${b.title}\t${(b.paths || []).join(",")}\t${b.due ? b.due.slice(0, 10) : ""}`);
        }
        return 0;
      }
      // Folded into closing the thread (proposal: verdict → close, decide receipts → the why, demo → the artifact).
      case "decide":
      case "verdict":
      case "demo":
        throw new Error(t("removedFolded", { what: cmd, use: t(FOLDED[cmd]) }));
      case "lesson": {
        const root = need(findRoot(cwd));
        const rule = str(flag(args, "rule"));
        const n = lesson(root, args.join(" "), rule);
        console.log(ko ? `교훈 ${n}개째. AGENTS.md의 open-adhd lessons 블록에 반영했습니다.` : `Lesson #${n} recorded in AGENTS.md open-adhd lessons block.`);
        return 0;
      }
      case "now":
      case "done":
      case "not":
      case "drop": {
        // Works with no init: the thread of this repo in ~/.openadhd. Inside a Claude Code or pi session the CLI acts for
        // that session (hostSession); without one, the newest thread of the repo.
        const scope = { root: findRoot(cwd), cwd, session: hostSession() };
        const asJson = !!flag(args, "json");
        const id = str(flag(args, "thread", ""));
        // `drop "<idea>" --why "<reason>"` drops an idea (parked.mjs); `drop ["<why>"] [--thread <id>]` closes the thread.
        const why = cmd === "drop" && !id ? flag(args, "why") : undefined;
        if (why !== undefined) {
          if (typeof why !== "string" || !why.trim() || !args.length) throw new Error(t("dropUsage"));
          const d = dropIdea(scope, args.join(" "), why);
          if (asJson) console.log(JSON.stringify({ dropped: d.text, why: d.why, id: d.id }, null, 2));
          else console.log(t("droppedSaved", { text: oneLine(d.text) }));
          return 0;
        }
        // `now <id>` with the id of a parked idea sets that idea as the thread (setNow takes it out of Parked).
        if (cmd === "now" && args.length === 1) { const p = findParked(scope, args[0]); if (p && p.id === args[0]) args[0] = p.text; }
        const out = str(flag(args, "output", ""));
        const how = cmd !== "now" ? cmd : (args[0] === "done" || args[0] === "not") ? args.shift() : "";
        if (how) {
          const th = closeNow(scope, how, out || args.join(" "), id);
          if (asJson) console.log(JSON.stringify({ closed: true, how, did: how === "done", thread: th.text, output: out || args.join(" ") }, null, 2));
          else console.log(how === "done"
            ? (ko ? "끝. 낸 것까지 적었으면 한 바퀴." : "Closed NOW as done.")
            : how === "not" ? (ko ? "안 했다 — 사실대로 적었습니다. 다음 NOW 하나만." : "Closed NOW honestly as not done. Pick one next NOW.")
            : t("threadDropped", { text: oneLine(th.text) }));
        } else if (args.length) {
          const thing = args.join(" ");
          setNow(scope, thing);
          if (asJson) console.log(JSON.stringify({ now: thing }, null, 2));
          else console.log(ko ? `NOW: ${thing}. 끝나면 open-adhd now done --output "<낸 것>"` : `NOW: ${thing}. Close with open-adhd now done --output "<artifact>"`);
        } else {
          const cur = nowThing(scope);
          const { last } = cur ? { last: null } : lastThread({ ...scope, session: "" });
          if (asJson) console.log(JSON.stringify({ now: cur || null, last: last ? { id: last.id, text: last.text, at: last.at } : null }, null, 2));
          else if (cur) console.log(cur);
          else if (last) { const n = daysAgo(last.at); console.log(t("threadLastUser", { age: n === 0 ? t("ageToday") : n === 1 ? t("ageYesterday") : t("ageDays", { n }), text: oneLine(last.text), more: "" })); }
          else console.log(ko ? "NOW 없음" : "No active NOW");
        }
        return 0;
      }
      case "keep": {
        // Keep the thread for next time (the answer to a close-ask): it stays open and is shown at the next session start.
        const scope = { root: findRoot(cwd), cwd, session: hostSession() };
        const asJson = !!flag(args, "json");
        const id = flag(args, "thread", "");
        if (id === true) throw new Error("open-adhd keep [--thread <id>]");
        const th = targetThread(scope, str(id));
        if (!th) throw new Error(t("nowMissing"));
        if (!keepThread(scope, th)) throw new Error(t("switchedOff"));
        if (asJson) console.log(JSON.stringify({ kept: th.text, thread: th.id }, null, 2));
        else console.log(t("threadKept", { text: oneLine(th.text) }));
        return 0;
      }
      case "park":
      case "notnow": {
        // Works with no init: parked ideas (NOT NOW) of this repo in ~/.openadhd. `notnow` is the old name.
        const scope = { root: findRoot(cwd), cwd, session: hostSession() };
        const asJson = !!flag(args, "json");
        const it = notNow(scope, args.join(" "));
        const th = currentThread(scope);
        if (asJson) console.log(JSON.stringify({ parked: it.text, id: it.id, thread: th?.text || null }, null, 2));
        else console.log(t("parkedSaved", { text: oneLine(it.text), back: th ? t("parkedBack", { thread: oneLine(th.text) }) : "" }));
        return 0;
      }
      case "parked": {
        const scope = { root: findRoot(cwd), cwd, session: "" };
        const items = openParked(scope);
        if (flag(args, "json")) { console.log(JSON.stringify(items.map((it) => ({ id: it.id, text: it.text, why: it.why || null, at: it.at })), null, 2)); return 0; }
        if (!items.length) { console.log(t("parkedNone")); return 0; }
        for (const it of items) { const n = daysAgo(it.at); console.log(t("parkedLine", { id: it.id, age: n === 0 ? t("ageToday") : n === 1 ? t("ageYesterday") : t("ageDays", { n }), text: oneLine(it.text) })); }
        console.log(t("parkedHint", { n: items.length }));
        return 0;
      }
      case "triage": {
        const root = need(findRoot(cwd));
        const v = str(flag(args, "verdict")); const why = str(flag(args, "why", ""));
        triage(root, args.join(" "), v, why);
        console.log(ko
          ? `판정: ${verdictLabel(v, "ko")}. ${v === "now" ? "NOW가 바뀌었습니다. 가장 작은 판으로만." : "NOW로 돌아가세요: " + (nowThing(root) || "(없음)")}`
          : `Verdict: ${verdictLabel(v, "en")}. ${v === "now" ? "NOW updated — keep it to the thinnest slice." : "Return to NOW: " + (nowThing(root) || "(none)")}`);
        return 0;
      }
      case "check": {
        const root = findRoot(cwd) || gitRoot(cwd) || cwd;
        const r = check(root);
        if (flag(args, "json")) { console.log(JSON.stringify(r, null, 2)); return 0; }
        console.log(`open-adhd check · ${root} · ${r.score}/100`);
        for (const i of r.items) console.log(`${ICON[i.status]} ${i.label}${i.detail ? " — " + i.detail : ""}`);
        return 0;
      }
      case "gate":
      case "stage":
        // Removed: a pointer, not a silent success.
        throw new Error(t("removedStages", { what: cmd }));
      case "heavy": {
        if (args[0] !== "run") throw new Error("open-adhd heavy run [--wait sec] -- <cmd>");
        const wait = Number(flag(args, "wait", 3600)) || 3600;
        const rest = args.indexOf("--") >= 0 ? args.slice(args.indexOf("--") + 1) : [];
        if (!rest.length) throw new Error("open-adhd heavy run -- <cmd>");
        return heavyRun(rest, wait);
      }
      case "stats": {
        // Works with no init: the rows of this repo in the home log, plus old rows in .openadhd/runtime.
        const ev = readEvents(findRoot(cwd) || repoOf({ root: null, cwd }));
        const by = {}, outcomes = {};
        for (const e of ev) {
          by[e.rule] = (by[e.rule] || 0) + 1;
          if (e.rule === "outcome") outcomes[`${e.fired} → ${e.outcome}`] = (outcomes[`${e.fired} → ${e.outcome}`] || 0) + 1;
        }
        if (flag(args, "json")) { console.log(JSON.stringify({ total: ev.length, byRule: by, outcomes }, null, 2)); return 0; }
        const rows = [...Object.entries(by), ...Object.entries(outcomes)];
        console.log(rows.length ? rows.map(([k, v]) => `${k}\t${v}`).join("\n") : (ko ? "아직 기록 없음" : "No events yet"));
        return 0;
      }
      case "week": {
        // Works with no init: the last days of this repo from the home records.
        const days = Number(flag(args, "days", 7)) || 7;
        const r = weekReport({ root: findRoot(cwd), cwd, session: "" }, { days });
        if (flag(args, "json")) console.log(JSON.stringify(r, null, 2));
        else console.log(weekLines(r).join("\n"));
        return 0;
      }
      case "version":
      case "--version":
        console.log(VERSION);
        return 0;
      default:
        console.log(`open-adhd ${VERSION} — Aim · Decide · Hold · Deliver
  open-adhd init [--json]
  open-adhd status [--json]
  open-adhd patterns [--json]
  open-adhd now ["<one thing>"] [--json] · works in any repo, no init
  open-adhd done ["<artifact>"] | not | drop ["<why>"] [--thread <id>] [--json]
  open-adhd keep [--thread <id>] [--json] · keep the thread for next time
  open-adhd park "<idea>" · open-adhd parked [--json] · any repo, no init (notnow is the old name)
  open-adhd drop "<idea>" --why "<reason>" · remembered: a later prompt or install naming it says so
  open-adhd triage "<pull>" --verdict now|notnow|never --why "..."
  open-adhd set north|who|pain|promise|nongoal|channel|budget <val>
  open-adhd bet add "<title>" --paths "src/a/**" [--weeks 2] | done|drop <id> [--json]
  open-adhd lesson "<mistake>" --rule "<guard>"
  open-adhd check [--json]
  open-adhd heavy run [--wait sec] -- <cmd>
  open-adhd stats [--json]
  open-adhd week [--days 7] [--json] · what closed, stayed open, was parked or dropped, and what each note led to
  open-adhd hook [--format claude|agy] <Event>`);
        return cmd && cmd !== "help" ? 1 : 0;
    }
  } catch (e) {
    console.error(e.message);
    return 1;
  }
}
