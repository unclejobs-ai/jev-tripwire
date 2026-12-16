#!/usr/bin/env node
// Jev Tripwire: a zero-dependency guard that blocks irreversible agent commands until the target is shown and
// confirmed. A shell call fails closed: any error in its check blocks it. Other calls fail open.
// This file is the entry point (CLI bin, hook command, public API). The logic lives in the modules re-exported below.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { main } from "./cli.mjs";

export { resolveLang } from "./i18n.mjs";
export * from "./state.mjs";
export * from "./commands.mjs";
export * from "./heavy.mjs";
export * from "./policy.mjs";
export * from "./hooks.mjs";
export * from "./cli.mjs";

const isMain = (() => {
  try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) Promise.resolve(main()).then(
  (code) => { process.exitCode = code; },
  (error) => { console.error(error.message); process.exitCode = 1; },
);
