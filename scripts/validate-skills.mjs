#!/usr/bin/env node
// Deterministic validator for open-adhd skills, role agents, and public OSS hygiene.
// Enforces: the exact skill set (3), strict agentskills.io frontmatter plus `disable-model-invocation`, <120 lines per SKILL.md,
// valid relative references/ links, zero Claude-Code-only !`...` syntax, zero private leaks.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// The tree to check: the repository this script lives in, or a directory given as the first argument (the tests use it).
const ROOT = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The skills the plugin ships. Adding or removing one is a decision, so this list is exact (and also under the cap of 7).
const EXPECTED_SKILLS = ["focus", "ship", "learn"];
// Skills only the person starts (frontmatter `disable-model-invocation: true`). `focus` stays model-invocable: it is for the moments a pull arrives mid-task.
const USER_INVOKED_SKILLS = ["ship", "learn"];
const ALLOWED_SKILL_KEYS = new Set(["name", "description", "license", "compatibility", "allowed-tools", "metadata", "disable-model-invocation"]);
const REQUIRED_SKILL_KEYS = ["name", "description", "license"];
// The one role agent left. Adding or removing an agent is a decision, so this list is exact.
const REQUIRED_AGENTS = ["verifier.md"];
const PRIVATE_LEAK_RE = /(UncleJobs|ss-work|ss-arch|대표님|gyeokmul|말주머니\.md|owner canon|canon A\d+|격물|엉클잡스|법전)/;

const errors = [];

function parseFrontmatter(text, file) {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) {
    errors.push(`${file}: missing YAML frontmatter`);
    return { keys: [], body: text };
  }
  const keys = [];
  for (const line of m[1].split("\n")) {
    if (!line.trim() || /^\s+/.test(line) || line.startsWith("#")) continue;
    const km = line.match(/^([a-zA-Z0-9_-]+):/);
    if (km) keys.push(km[1]);
  }
  return { keys, body: text.slice(m[0].length) };
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

// 1. Validate skills (<=7 cap + 6-key agentskills.io + links + no !`...`)
const skillsDir = path.join(ROOT, "skills");
const skillDirs = fs.readdirSync(skillsDir).filter((d) => fs.existsSync(path.join(skillsDir, d, "SKILL.md")));
if (skillDirs.length > 7) {
  errors.push(`skills/: found ${skillDirs.length} skills, exceeds non-goal cap of 7`);
}
if (skillDirs.length === 0) {
  errors.push("skills/: no SKILL.md files found");
}
for (const n of EXPECTED_SKILLS) if (!skillDirs.includes(n)) errors.push(`skills/${n}: expected skill is missing`);
for (const n of skillDirs) if (!EXPECTED_SKILLS.includes(n)) errors.push(`skills/${n}: not in the expected skill set (${EXPECTED_SKILLS.join(", ")})`);

for (const name of skillDirs) {
  const file = path.join(skillsDir, name, "SKILL.md");
  const rel = path.relative(ROOT, file);
  const text = fs.readFileSync(file, "utf8");
  const lineCount = text.split("\n").length;
  if (lineCount > 120) errors.push(`${rel}: ${lineCount} lines exceeds 120-line crisp skill budget`);
  if (/!`[^`]+`/.test(text)) errors.push(`${rel}: contains Claude-Code-only !\`...\` shell preprocessing syntax`);

  const { keys } = parseFrontmatter(text, rel);
  for (const k of keys) {
    if (!ALLOWED_SKILL_KEYS.has(k)) errors.push(`${rel}: non-standard frontmatter key '${k}'`);
  }
  for (const req of REQUIRED_SKILL_KEYS) {
    if (!keys.includes(req)) errors.push(`${rel}: missing required frontmatter key '${req}'`);
  }
  const userInvoked = /^disable-model-invocation:\s*true\s*$/m.test(text.split("\n---\n")[0]);
  if (USER_INVOKED_SKILLS.includes(name) && !userInvoked) errors.push(`${rel}: must set 'disable-model-invocation: true' (the person starts this skill)`);
  if (!USER_INVOKED_SKILLS.includes(name) && userInvoked) errors.push(`${rel}: must stay model-invocable (no 'disable-model-invocation')`);

  for (const m of text.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    const href = m[1].trim();
    if (/^(https?:|mailto:|#)/.test(href)) continue;
    const resolved = path.resolve(path.dirname(file), href.split("#")[0]);
    if (!fs.existsSync(resolved)) errors.push(`${rel}: broken relative link '${href}'`);
  }
}

// 2. Validate Layer 2 Role Agents
const agentsDir = path.join(ROOT, "agents");
for (const a of REQUIRED_AGENTS) {
  const file = path.join(agentsDir, a);
  const rel = path.relative(ROOT, file);
  if (!fs.existsSync(file)) {
    errors.push(`${rel}: missing required Layer 2 role agent`);
    continue;
  }
  const { keys } = parseFrontmatter(fs.readFileSync(file, "utf8"), rel);
  for (const req of ["name", "description", "license"]) {
    if (!keys.includes(req)) errors.push(`${rel}: missing frontmatter key '${req}'`);
  }
}

for (const a of fs.existsSync(agentsDir) ? fs.readdirSync(agentsDir) : []) {
  if (!REQUIRED_AGENTS.includes(a)) errors.push(`agents/${a}: not in the expected agent set (${REQUIRED_AGENTS.join(", ")})`);
}

// 3. Validate public OSS hygiene across all shipped dirs, manifests, docs, and tracked .openadhd state
const scanDirs = ["skills", "agents", "core", "adapters", "workflows", ".claude-plugin", "hooks"];
const scanFiles = [
  "AGENTS.md", "README.md", "DESIGN.md", "GUARDS.md", "PHILOSOPHY.md", "LICENSE",
  "package.json", "install.mjs",
  ".openadhd/state.json", ".openadhd/lessons.jsonl", ".openadhd/decisions.jsonl", ".openadhd/now.jsonl",
];
for (const dir of scanDirs) {
  for (const file of walkFiles(path.join(ROOT, dir))) {
    if (!/\.(md|mjs|js|ts|py|json)$/.test(file)) continue;
    const text = fs.readFileSync(file, "utf8");
    const m = text.match(PRIVATE_LEAK_RE);
    if (m) errors.push(`${path.relative(ROOT, file)}: private/personal leak string found ('${m[0]}')`);
  }
}
for (const rel of scanFiles) {
  const file = path.join(ROOT, rel);
  if (!fs.existsSync(file)) continue;
  const text = fs.readFileSync(file, "utf8");
  const m = text.match(PRIVATE_LEAK_RE);
  if (m) errors.push(`${rel}: private/personal leak string found ('${m[0]}')`);
}

if (errors.length) {
  console.error(`open-adhd skill/hygiene validation FAILED (${errors.length} issue(s)):`);
  for (const e of errors) console.error("  - " + e);
  process.exit(1);
}
console.log(`✅ open-adhd skill/hygiene validation PASSED (${skillDirs.length} skills, ${REQUIRED_AGENTS.length} role agents, 0 leaks)`);
