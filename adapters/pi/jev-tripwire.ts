// Jev Tripwire extension for Pi (pi-mono) and Oh My Pi (omp). Plain TypeScript, Node built-ins only.
// tool_call blocks irreversible and heavy commands (both hosts); nothing else is hooked.
// Installed as a symlink; omp imports the real path. Pi loads through jiti — if the import fails there,
// copy the core/ folder next to this file (see DESIGN.md).
import { evaluateToolCall } from "../../core/tripwire.mjs";

interface ToolCallEvent { toolName: string; input: unknown }
// Pi (docs/extensions.md, ctx.sessionManager): handlers get (event, ctx); getSessionId() names the session, so
// block records are kept per session. omp may pass no ctx: then the repo is the scope.
interface HandlerContext { sessionManager?: { getSessionId?: () => string } }
interface HostAPI { on(event: string, handler: (event: any, ctx?: any) => any): void }

const sessionOf = (ctx?: HandlerContext): string => {
  try { const id = ctx?.sessionManager?.getSessionId?.(); return typeof id === "string" ? id : ""; } catch { return ""; }
};

export default function jevTripwire(pi: HostAPI): void {
  pi.on("tool_call", (event: ToolCallEvent, ctx?: HandlerContext) => {
    try {
      const v = evaluateToolCall({ tool: event.toolName, input: event.input as Record<string, unknown>, cwd: process.cwd(), session: sessionOf(ctx) });
      return v.block ? { block: true, reason: v.block } : undefined;
    } catch {
      return undefined;
    }
  });
}
