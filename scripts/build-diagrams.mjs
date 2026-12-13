#!/usr/bin/env node
// Builds the README diagrams and demo captures (dark + light) into assets/. Monochrome, transparent background, no dependencies.
// The demo text is copied from real runs: Claude Code hook output and a Pi session in a throwaway repo and HOME.
// Usage: node scripts/build-diagrams.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "assets");
const THEMES = { dark: { fg: "#fbfbfb", muted: "#b8b8b8", inv: "#252525" }, light: { fg: "#252525", muted: "#737373", inv: "#ffffff" } };
const SANS = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace";
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function kit(t) {
  const a = (o) => 'stroke="' + t.fg + '" stroke-opacity="' + o + '"';
  return {
    head: (x, y, s) => '<text x="' + x + '" y="' + y + '" font-family="' + MONO + '" font-size="11" letter-spacing="0.06em" fill="' + t.muted + '">' + esc(s) + "</text>",
    note: (x, y, s, anchor = "middle", mono = false) => '<text x="' + x + '" y="' + y + '" text-anchor="' + anchor + '" font-family="' + (mono ? MONO : SANS) + '" font-size="' + (mono ? 10.5 : 11.5) + '" fill="' + t.muted + '">' + esc(s) + "</text>",
    pill: (x, y, w, s, kind = "") => {
      const box = kind === "focal"
        ? '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="28" rx="14" fill="' + t.fg + '"/>'
        : '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="28" rx="14" fill="' + (kind === "hatch" ? "url(#hatch)" : t.fg) + '" fill-opacity="' + (kind === "hatch" ? 1 : 0.06) + '" ' + a(0.28) + ' stroke-width="1"/>';
      return box + '<text x="' + (x + w / 2) + '" y="' + (y + 18.5) + '" text-anchor="middle" font-family="' + SANS + '" font-size="12.5" font-weight="' + (kind === "focal" ? 600 : 500) + '" fill="' + (kind === "focal" ? t.inv : t.fg) + '">' + esc(s) + "</text>";
    },
    // straight arrow ending in an open chevron at (x2, y)
    arrow: (x1, y, x2) => '<path d="M' + x1 + " " + y + "H" + (x2 - 1) + '" fill="none" ' + a(0.5) + ' stroke-width="1.2"/>' + chev(x2, y, 0, a),
    curve: (x1, y1, x2, y2) => { const m = (x1 + x2) / 2; return '<path d="M' + x1 + " " + y1 + "C" + m + " " + y1 + " " + m + " " + y2 + " " + (x2 - 1) + " " + y2 + '" fill="none" ' + a(0.5) + ' stroke-width="1.2"/>' + chev(x2, y2, 0, a); },
    // right, then up into the bottom of a node at (x2, y2)
    elbowUp: (x1, y1, x2, y2) => '<path d="M' + x1 + " " + y1 + "H" + (x2 - 12) + "Q" + x2 + " " + y1 + " " + x2 + " " + (y1 - 12) + "V" + (y2 + 1) + '" fill="none" ' + a(0.5) + ' stroke-width="1.2"/>' + chev(x2, y2, -90, a),
    dash: (x1, y, x2) => '<path d="M' + x1 + " " + y + "H" + x2 + '" fill="none" ' + a(0.28) + ' stroke-width="1" stroke-dasharray="4 4"/>',
    rule: (x1, y, x2) => '<path d="M' + x1 + " " + y + "H" + x2 + '" fill="none" ' + a(0.28) + ' stroke-width="1"/>',
    defs: '<defs><pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V7" stroke="' + t.fg + '" stroke-opacity="0.13" stroke-width="2.5"/></pattern></defs>',
  };
}
function chev(x, y, rot, a) {
  return '<path d="M-8 -4L0 0L-8 4" transform="translate(' + x + " " + y + ") rotate(" + rot + ')" fill="none" ' + a(0.5) + ' stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>';
}
// A terminal capture: [style, text] rows wrapped at 84 columns; continuation lines keep the row's leading spaces + 2.
// Styles: "b" bold, "m" muted, anything else plain.
function term(t, head, label, rows) {
  const lines = [];
  for (const [style, text] of rows) {
    const indent = " ".repeat(text.length - text.trimStart().length + 2);
    let rest = text;
    while (rest.length > 84) { let cut = rest.lastIndexOf(" ", 84); if (cut < 20) cut = 84; lines.push([style, rest.slice(0, cut)]); rest = indent + rest.slice(cut).trimStart(); }
    lines.push([style, rest]);
  }
  const h = 44 + 18 + lines.length * 19 + 16;
  const body = lines.map(([style, s], i) => s.trim() ? '<text x="40" y="' + (75 + i * 19) + '" font-family="' + MONO + '" font-size="12.5" xml:space="preserve" fill="' + (style === "m" ? t.muted : t.fg) + '"' + (style === "b" ? ' font-weight="600"' : "") + ">" + esc(s) + "</text>" : "").filter(Boolean);
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 ' + h + '" width="720" height="' + h + '" role="img" aria-label="' + esc(label) + '">\n' +
    kit(t).head(24, 28, head) + "\n" + '<rect x="24.5" y="44.5" width="671" height="' + (h - 53) + '" rx="10" fill="' + t.fg + '" fill-opacity="0.04" stroke="' + t.fg + '" stroke-opacity="0.22"/>\n' + body.join("\n") + "\n</svg>\n";
}
const DEMOS = {
  "demo-resume": ["NEXT SESSION · PI RESUME PICKER", "Pi asks 'Resume thread?' with the last unfinished thread and three choices: Continue, Done, Drop", [
    ["", "Resume thread?                                                  1 open"], ["", ""],
    ["b", "Ship the inbox v1 slice: list, read and…"], ["m", "today · inbox-app"], ["", ""],
    ["m", "Esc  Later (116s)"], ["", ""],
    ["b", "→ Continue  ·  Keep open"], ["", "  Done  ·  Mark finished"], ["", "  Drop  ·  Close unfinished"], ["", ""],
    ["m", "after Done:"], ["", "✓ closed · Ship the inbox v1 slice: list, read and…"],
  ]],
  "demo-pull": ["MID-TASK PULL → PARK · CLAUDE CODE", "A mid-task pull toward Svelte gets a one-line note naming the current thread, and is parked in one command", [
    ["b", "› Ship the inbox v1 slice: list, read and archive messages"], ["m", "  (becomes this session's thread)"], ["", ""],
    ["b", "› should we rewrite the UI in Svelte first? found a new framework that looks great"],
    ["", "  open-adhd · thread: Ship the inbox v1 slice: list, read and archive messages · park this instead? open-adhd park \"<idea>\""], ["", ""],
    ["b", "$ open-adhd park \"Rewrite the UI in Svelte\""], ["", "Parked: Rewrite the UI in Svelte"],
  ]],
  "demo-guard": ["GUARD · AGENT TOOL CALLS DENIED · CLAUDE CODE", "rm -rf on a home path is denied outright; a force push is denied until the agent shows the target and confirms it", [
    ["b", "agent ▸ rm -rf ~/code"],
    ["", "  ✗ open-adhd (forbidden target: ~/code) — filesystem root, home, outside-project paths, or unexpanded variables cannot be confirmed away by an agent. Ask the user to run it directly."], ["", ""],
    ["b", "agent ▸ git push --force origin main"],
    ["", "  ✗ open-adhd (irreversible command: force push) — first show the exact target (ls, git status, git log, SELECT count). Then re-run with this command last and the marker at the very end: `# open-adhd:confirmed origin main`. …"],
  ]],
};
const svg = (h, label, k, body) => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 ' + h + '" width="720" height="' + h + '" role="img" aria-label="' + esc(label) + '">\n' + k.defs + "\n" + body.join("\n") + "\n</svg>\n";

const DIAGRAMS = {
  "flow-guard": (k) => {
    const b = [k.head(24, 28, "BEFORE A COMMAND RUNS")];
    b.push(k.pill(24, 126, 88, "tool call"), k.arrow(118, 140, 142), k.pill(148, 126, 80, "guard", "focal"));
    b.push(k.curve(234, 140, 284, 70), k.pill(290, 56, 72, "safe"), k.arrow(368, 70, 594), k.pill(600, 56, 72, "runs"));
    b.push(k.arrow(234, 140, 284), k.pill(290, 126, 104, "irreversible"), k.arrow(400, 140, 420), k.pill(426, 126, 124, "show the target"), k.elbowUp(556, 140, 636, 84));
    b.push(k.note(290, 176, "then re-run ending with  # open-adhd:confirmed <target>", "start", true));
    b.push(k.curve(234, 140, 284, 224), k.pill(290, 210, 196, "root · home · outside project"), k.arrow(492, 224, 566), k.pill(572, 210, 100, "human only", "hatch"));
    b.push(k.note(290, 256, "an agent cannot confirm these", "start"));
    return svg(276, "Guard flow: safe commands run; irreversible ones need the target shown and confirmed; root, home, and outside paths are human only", k, b);
  },
};

for (const [name, build] of Object.entries(DIAGRAMS)) {
  for (const [theme, t] of Object.entries(THEMES)) fs.writeFileSync(path.join(OUT, name + "-" + theme + ".svg"), build(kit(t)));
}
for (const [name, [head, label, rows]] of Object.entries(DEMOS)) {
  for (const [theme, t] of Object.entries(THEMES)) fs.writeFileSync(path.join(OUT, name + "-" + theme + ".svg"), term(t, head, label, rows));
}
console.log("built " + (Object.keys(DIAGRAMS).length + Object.keys(DEMOS).length) * 2 + " diagrams in assets/");
