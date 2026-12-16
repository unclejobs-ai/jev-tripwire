// Jev Tripwire · command-line interface (`jev-tripwire <command>`).
import { resolveLang } from "./i18n.mjs";
import { VERSION, readEvents, repoOf, scopeOf } from "./state.mjs";
import { heavyRun } from "./heavy.mjs";
import { readPreToolPayload, boundedPreToolUse, preToolFallback } from "./hooks.mjs";

/**
 * `jev-tripwire hook [--format claude|agy] PreToolUse`. A shell call, or a payload that cannot be read, is denied on
 * any failure (boundedPreToolUse); other calls fail open. Any other event gets no answer.
 */
function hook(args) {
  const format = str(flag(args, "format", "claude")).toLowerCase();
  const event = args.shift();
  const write = (out) => { if (out) process.stdout.write(JSON.stringify(out)); return 0; };
  if (event !== "PreToolUse") return write(format === "agy" ? {} : null);
  const payload = readPreToolPayload();
  return boundedPreToolUse(format, payload).then(write, () => write(preToolFallback(format, payload)));
}

function flag(args, name, def = undefined) {
  const i = args.indexOf("--" + name);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, v && !v.startsWith("--") ? 2 : 1);
  return v && !v.startsWith("--") ? v : true;
}
const str = (v) => (typeof v === "string" ? v : "");

export function main(argv = process.argv.slice(2)) {
  const args = [...argv];
  const first = args.shift();
  // `--help` / `-h` anywhere (outside the hook) prints the usage.
  const cmd = first !== "hook" && [first, ...args].some((a) => a === "--help" || a === "-h") ? "help" : first;
  // The hook reads neither the working directory nor the language first: a pre-tool call is classified before any lookup.
  if (cmd === "hook") return hook(args);
  try {
    switch (cmd) {
      case "heavy": {
        if (args[0] !== "run") throw new Error("jev-tripwire heavy run [--wait sec] -- <cmd>");
        const wait = Number(flag(args, "wait", 3600)) || 3600;
        const rest = args.indexOf("--") >= 0 ? args.slice(args.indexOf("--") + 1) : [];
        if (!rest.length) throw new Error("jev-tripwire heavy run -- <cmd>");
        return heavyRun(rest, wait);
      }
      case "stats": {
        // The rows of this repo in the home log.
        const ev = readEvents(repoOf(scopeOf(process.cwd())));
        const by = {}, outcomes = {};
        for (const e of ev) {
          by[e.rule] = (by[e.rule] || 0) + 1;
          if (e.rule === "outcome") outcomes[`${e.fired} → ${e.outcome}`] = (outcomes[`${e.fired} → ${e.outcome}`] || 0) + 1;
        }
        if (flag(args, "json")) { console.log(JSON.stringify({ total: ev.length, byRule: by, outcomes }, null, 2)); return 0; }
        const rows = [...Object.entries(by), ...Object.entries(outcomes)];
        console.log(rows.length ? rows.map(([k, v]) => `${k}\t${v}`).join("\n") : (resolveLang() === "ko" ? "아직 기록 없음" : "No events yet"));
        return 0;
      }
      case "version":
      case "--version":
        console.log(VERSION);
        return 0;
      default:
        console.log(`jev-tripwire ${VERSION} — a guard before irreversible agent commands
  jev-tripwire heavy run [--wait sec] -- <cmd>
  jev-tripwire stats [--json]
  jev-tripwire version
  jev-tripwire hook [--format claude|agy] PreToolUse`);
        return cmd && cmd !== "help" ? 1 : 0;
    }
  } catch (e) {
    console.error(e.message);
    return 1;
  }
}
