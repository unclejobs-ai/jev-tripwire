// Jev Tripwire plugin for OpenCode. One default export serves both plugin APIs:
// V2 (OpenCode 2.x) reads { id, setup(ctx) }; V1 (1.18.29+) calls server().
// Installed as a symlink; relative imports resolve against the real jev-tripwire checkout.
import { evaluateToolCall } from "../../core/tripwire.mjs";

async function setup(ctx) {
  if (!ctx?.tool?.hook) return;
  const cwd = ctx.location?.directory || process.cwd();
  await ctx.tool.hook("execute.before", (e) => {
    const v = evaluateToolCall({ tool: e.tool, input: e.input, cwd });
    if (v.block) throw new Error(v.block);
  });
}

async function server({ directory } = {}) {
  const cwd = directory || process.cwd();
  return {
    "tool.execute.before": async (input, output) => {
      const v = evaluateToolCall({ tool: input.tool, input: output.args, cwd });
      if (v.block) throw new Error(v.block);
    },
  };
}

export default { id: "jev-tripwire", setup, server };
