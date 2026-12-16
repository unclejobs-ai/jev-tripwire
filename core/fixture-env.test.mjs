// Imported first by every test file: a throwaway HOME and TMPDIR, with git and XDG config inside that HOME, for this
// process and every fixture subprocess. Inherited GIT_* variables (GIT_DIR, GIT_COMMON_DIR, GIT_TEMPLATE_DIR, …) and
// the kill switch are dropped, so no test reads or writes the caller's repository, config or home.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
delete process.env.JEV_TRIPWIRE_OFF;
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "jev-tripwire-test-")));
export const HOME = path.join(root, "home");
fs.mkdirSync(HOME);
fs.mkdirSync(path.join(root, "tmp"));
Object.assign(process.env, {
  HOME, TMPDIR: path.join(root, "tmp"), XDG_CONFIG_HOME: path.join(HOME, ".config"),
  GIT_CONFIG_GLOBAL: path.join(HOME, ".gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
});
