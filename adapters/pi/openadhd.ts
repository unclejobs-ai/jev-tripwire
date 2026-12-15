// open-adhd extension for Pi (pi-mono) and Oh My Pi (omp). Plain TypeScript, Node built-ins only.
// tool_call blocks irreversible / heavy / frozen writes (both hosts).
// tool_result counts the finished call (failure streak, pull outcomes) and appends soft warnings to its result.
// session_start / input / before_agent_start / agent_settled / session_shutdown give the thread moments Claude Code gets
// from its hooks (threadMoment: thread capture, last-thread line, dropped recall, pull note, close-ask, end), as one
// appended message per run, and the person's lines through notify.
// before_agent_start also adds the compass, frozen per session: Pi passes systemPrompt as a string, omp as string[].
// Installed as a symlink; omp imports the real path. Pi loads through jiti — if the import fails there,
// copy the core/ folder next to this file (see DESIGN.md).
import childProcess from "node:child_process";
import { basename } from "node:path";
import { closeNow, findRoot, isOff, compass, evaluateToolCall, recordToolResult, repoOf, threadMoment, threadShown, scopeOf, updateSession } from "../../core/openadhd.mjs";
import { t } from "../../core/i18n.mjs";

interface ToolCallEvent { toolName: string; input: unknown }
interface TextContent { type: "text"; text: string }
interface ToolResultEvent { toolName: string; input: unknown; content?: unknown[]; structuredContent?: unknown; isError?: boolean }
interface StartEvent {
  messageType?: "user" | "custom"; prompt?: string;
  systemPrompt?: string | string[]; systemPromptOptions?: { sections?: Record<string, string> };
}
interface InputEvent { text?: string; source?: "interactive" | "rpc" | "extension"; streamingBehavior?: string }
interface SessionEvent { reason?: string }
interface SettledEvent { aborted?: boolean }
// Pi (docs/extensions.md, ctx.sessionManager): handlers get (event, ctx); getSessionId() names the session, so
// records, failure streaks and warning dedupe are kept per session. omp may pass no ctx: then the repo is the scope.
interface HandlerContext {
  sessionManager?: { getSessionId?: () => string; getEntries?: () => { type?: string }[] };
  mode?: string;
  hasUI?: boolean;
  ui?: {
    notify?: (text: string, level?: string) => void;
    setWidget?: (key: string, content: string[] | undefined) => void;
    select?: (title: string, options: string[], opts?: { signal?: AbortSignal; timeout?: number }) => Promise<string | undefined>;
  };
}
const sessionOf = (ctx?: HandlerContext): string => {
  try { const id = ctx?.sessionManager?.getSessionId?.(); return typeof id === "string" ? id : ""; } catch { return ""; }
};
// The line for the person (Claude Code's systemMessage), with a UI only (not in -p or json mode). A notify toast
// disappears after a few seconds, so the line is put in a widget above the editor (docs/extensions.md, setWidget),
// where it stays until the person acts: the next prompt clears it (clearLine) before its own line, if any, is shown.
// Hosts with no widget fall back to a notify. Returns true when the line was handed to the UI.
const WIDGET = "open-adhd";
// Terminal columns of a text: Korean, Chinese and Japanese characters take two.
const cols = (text: string): number => Array.from(text).reduce((n, c) => n + ((c.codePointAt(0) ?? 0) >= 0x1100 && /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(c) ? 2 : 1), 0);
const wrap = (text: string, width: number): string[] => {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && cols(line) + 1 + cols(word) > width) { lines.push(line); line = word; } else line = line ? line + " " + word : word;
  }
  return line ? [...lines, line] : lines;
};
const notify = (ctx: HandlerContext | undefined, text: string): boolean => {
  try {
    if (!text || !ctx?.hasUI || !ctx.ui) return false;
    if (typeof ctx.ui.setWidget === "function") ctx.ui.setWidget(WIDGET, wrap(text, Math.max(40, (process.stdout?.columns || 100) - 4)));
    else if (typeof ctx.ui.notify === "function") ctx.ui.notify(text, "info");
    else return false;
    return true;
  } catch { return false; }
};
const clearLine = (ctx: HandlerContext | undefined): void => {
  try { if (ctx?.hasUI) ctx.ui?.setWidget?.(WIDGET, undefined); } catch {}
};
type ResumeChoice = "continue" | "done" | "drop";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const clipLine = (text: string, width: number): string => {
  const line = text.replace(/[\s\p{Cc}]+/gu, " ").trim();
  let used = 0, visible = "";
  for (const { segment } of graphemes.segment(line)) {
    // The existing column helper counts CJK; budget at least two cells for emoji and astral glyphs.
    used += Math.max(cols(segment), /[\p{Extended_Pictographic}\u{10000}-\u{10ffff}\u20e3]/u.test(segment) ? 2 : 0);
    if (used > width) return visible.trimEnd() + "…";
    if (used < width) visible += segment; // Reserve the last cell for the ellipsis if more text follows.
  }
  return line;
};
const resumeChoices = () => new Map<string, ResumeChoice>([
  [`${t("resumeContinue")}  ·  ${t("resumeContinueDetail")}`, "continue"],
  [`${t("resumeDone")}  ·  ${t("resumeDoneDetail")}`, "done"],
  [`${t("resumeDrop")}  ·  ${t("resumeDropDetail")}`, "drop"],
]);
type ResumeAnswer = ResumeChoice | "later";
interface RexResumeArgs {
  thread: string; title: string; age: string; project: string; open: number;
  labels: Record<ResumeAnswer | "question", string>;
}
// adapters/rex/CONTRACT.md: Rex only asks. Null means it failed; Later means the person dismissed it.
async function askViaRex(block: string, args: RexResumeArgs, signal: AbortSignal): Promise<ResumeAnswer | null> {
  try {
    const argv = ["do", "openadhd_resume", "-b", block, "--autostart=false", "--timeout", "60s", "--json", "--args", JSON.stringify(args)];
    const stdout = await new Promise<string>((resolve, reject) => {
      childProcess.execFile("rex", argv, { signal, timeout: 60_000, maxBuffer: 64 * 1024 },
        (error, output) => error ? reject(error) : resolve(output));
    });
    const result = JSON.parse(stdout);
    if (result?.thread !== args.thread) return null;
    const choice = result.choice;
    if (choice === "continue" || choice === "done" || choice === "drop" || choice === "later") return choice;
  } catch {}
  return null;
}
const textOf = (content: unknown[]): string =>
  content.map((c) => (c && typeof c === "object" && (c as TextContent).type === "text" ? String((c as TextContent).text ?? "") : "")).join("\n").trim();
interface HostAPI {
  on(event: string, handler: (event: any, ctx?: any) => any): void;
}

// Worker sessions: one-task worker tabs (SS_DONE_ATTEMPT + PI_INTERCOM_STABLE_ID) and pi-subagents children
// (PI_SUBAGENT_CHILD=1). They have an assignment, so their prompts never start a thread. A lead has only
// OPENADHD_RESUME=widget and still records the prompts typed at it.
const worker = () => process.env.PI_SUBAGENT_CHILD === "1" || !!process.env.SS_DONE_ATTEMPT?.trim() || !!process.env.PI_INTERCOM_STABLE_ID?.trim();
// Env a session is started with when no person is there to answer a modal: a dedicated lead, or a worker tab
// spawned with a done attempt or a stable intercom id. A person's own session has none of them.
const unattended = () => process.env.OPENADHD_RESUME === "widget" || worker();

export default function openadhd(pi: HostAPI): void {
  pi.on("tool_call", (event: ToolCallEvent, ctx?: HandlerContext) => {
    try {
      // blocksOnly: soft warnings are left for tool_result, so their 6 h dedupe stamp is set only when they are delivered.
      const v = evaluateToolCall({ tool: event.toolName, input: event.input as Record<string, unknown>, cwd: process.cwd(), blocksOnly: true, session: sessionOf(ctx) });
      if (v.block) return { block: true, reason: v.block };
      return undefined;
    } catch {
      return undefined;
    }
  });
  pi.on("tool_result", (event: ToolResultEvent, ctx?: HandlerContext) => {
    try {
      // Pi (docs/extensions.md, tool_result): a handler may return a content patch for the call that just finished.
      // Appending one text block to this result reaches the model without touching the system prompt or earlier
      // turns. structuredContent is passed through because replacing content alone drops it.
      if (!Array.isArray(event.content)) return undefined;
      const session = sessionOf(ctx);
      const input = event.input as Record<string, unknown>;
      // As Claude Code's PostToolUse / PostToolUseFailure: soft warnings only for calls that ran; every call is counted
      // (failure streak, and `open-adhd park|drop|now` settling a pull note or dropped recall of this session).
      const v = event.isError ? {} : evaluateToolCall({ tool: event.toolName, input, cwd: process.cwd(), session });
      const r = recordToolResult({ tool: event.toolName, input, error: event.isError ? textOf(event.content) || "error" : "", cwd: process.cwd(), session });
      const warn = [v.warn, r.warn].filter(Boolean).join("\n");
      if (!warn) return undefined;
      const note: TextContent = { type: "text", text: warn };
      return { content: [...event.content, note], structuredContent: event.structuredContent };
    } catch {
      return undefined;
    }
  });

  // Thread moments. Pi (docs/extensions.md): session_start carries reason startup | reload | new | resume | fork, and a
  // process started on an existing session (-c, --session, --session-id) reports "startup", so a session that already
  // has messages counts as resumed. The last-thread line waits for the first run's message.
  const pending = new Map<string, string[]>();
  const typed = new Map<string, { text: string; extension: boolean }>();
  const resumeAsked = new Map<string, { controller: AbortController; prompted: boolean }>();
  pi.on("session_start", (event: SessionEvent, ctx?: HandlerContext) => {
    try {
      const session = sessionOf(ctx);
      const cwd = process.cwd();
      let source = event?.reason || "startup";
      if (source === "new") source = "clear";
      else if (source === "startup" && (ctx?.sessionManager?.getEntries?.() || []).some((e) => e?.type === "message")) source = "resume";
      const m = threadMoment("start", { cwd, session, source });
      if (m.notes.length) pending.set(session, m.notes);
      if (!m.shown) return;
      const scope = scopeOf(cwd, session);
      let recorded = false;
      const recordShown = () => {
        if (recorded) return;
        threadShown(scope, m.shown, "session-start");
        recorded = true;
      };
      const fallback = () => { if (notify(ctx, m.user)) recordShown(); };
      // An unattended session already has an assignment: a dedicated lead (OPENADHD_RESUME=widget) or a worker tab
      // spawned with a done attempt or a stable intercom id. Keep the reminder, not a modal choice.
      if (unattended()) return fallback();
      // Pi RPC has a UI protocol but no terminal picker; keep forwarding the old widget there.
      if (!m.resume || !ctx?.hasUI || ctx.mode === "rpc" || !ctx.ui?.select) return fallback();
      if (resumeAsked.has(session)) return;
      const controller = new AbortController();
      const { signal } = controller;
      const picker = { controller, prompted: false };
      resumeAsked.set(session, picker);
      const ui = ctx.ui;
      // Pi's native selector pads the heading one cell on each side and accepts multiline text.
      const width = Math.max(1, (process.stdout.columns || 100) - 2);
      const labels = { question: t("resumeQuestion"), continue: t("resumeContinue"), done: t("resumeDone"), drop: t("resumeDrop"), later: t("resumeLater") };
      const { question } = labels;
      const count = t("resumeOpen", { n: m.resume.open });
      const title = clipLine(m.resume.title, width);
      const project = basename(repoOf(scope));
      const detail = clipLine(`${m.resume.age} · ${project}`, width);
      const heading = cols(question) + cols(count) < width
        ? question + " ".repeat(width - cols(question) - cols(count)) + count
        : clipLine(`${question}  ${count}`, width);
      const choices = resumeChoices();
      // Do not await in session_start: Pi awaits its startup handlers, not just their synchronous work.
      void (async () => {
        const block = process.env.REX_BLOCK;
        const rex = block ? await askViaRex(block, { thread: m.shown.id, title, age: m.resume.age, project, open: m.resume.open, labels }, signal) : null;
        if (signal.aborted) return;
        let action = rex;
        if (rex) {
          // A valid receipt (including Later) is the Rex contract's proof that it showed the picker.
          recordShown();
        } else {
          if (picker.prompted || typed.has(session)) return;
          try {
            const answer = ui.select!(`${heading}\n\n${title}\n${detail}\n\nEsc  ${labels.later}`, [...choices.keys()], { signal, timeout: 120_000 });
            recordShown();
            action = choices.get((await answer) ?? "") ?? null;
          } catch {
            if (!signal.aborted && !picker.prompted && !typed.has(session)) fallback();
            return;
          }
        }
        if (signal.aborted || (action !== "done" && action !== "drop")) return;
        try {
          if (!closeNow(scope, action, "", m.shown.id)) throw new Error();
        } catch {
          ui.notify?.(t("resumeCloseFailed"), "warning");
          return;
        }
        if (pending.get(session) === m.notes) pending.delete(session); // No longer open when the first prompt runs.
        if (!picker.prompted) clearLine(ctx); // A newer prompt may own the widget now.
        ui.notify?.(clipLine(t("resumeClosed", { text: title }), width), "info");
      })().catch(() => {});
    } catch {}
    return undefined;
  });
  // input sees the raw text (before /skill: and template expansion) and who sent it. A steer or follow-up typed while a
  // run is going joins that run without a before_agent_start, so it is not kept.
  pi.on("input", (event: InputEvent, ctx?: HandlerContext) => {
    try {
      const session = sessionOf(ctx);
      if (event?.streamingBehavior || typeof event?.text !== "string") typed.delete(session);
      else typed.set(session, { text: event.text, extension: event.source === "extension" });
    } catch {}
    return undefined;
  });
  // The close-ask, as on Claude Code's Stop: once per thread, to the person only. Pi (docs/extensions.md): agent_settled is
  // the final idle signal and notification-only, so nothing here keeps the agent going; agent_before_settle could
  // request a continuation and is not used. ctx.hasUI is false in print (-p) and json mode: no person, no question.
  // An aborted run (Escape) is not a finished one.
  pi.on("agent_settled", (event: SettledEvent, ctx?: HandlerContext) => {
    try {
      if (event?.aborted || !ctx?.hasUI) return undefined;
      notify(ctx, threadMoment("stop", { cwd: process.cwd(), session: sessionOf(ctx), subagent: worker(), attended: true }).user);
    } catch {}
    return undefined;
  });
  pi.on("session_shutdown", (event: SessionEvent, ctx?: HandlerContext) => {
    try {
      const session = sessionOf(ctx);
      resumeAsked.get(session)?.controller.abort();
      resumeAsked.delete(session);
      pending.delete(session);
      typed.delete(session);
      // A reload keeps the same session running.
      if (event?.reason !== "reload") threadMoment("end", { cwd: process.cwd(), session });
    } catch {}
    return undefined;
  });

  // The compass names the thread, which can change mid-session. It is computed once per session and kept in the
  // session's state file (so a later process on the same session, e.g. pi -c, gives the same text), once per process
  // when the host gives no session id. The same text is given on every run, so the system prompt is never rewritten
  // between requests: no section patch, no whole-prompt replacement after the first.
  const shown = new Map<string, string>();
  pi.on("before_agent_start", (event: StartEvent, ctx?: HandlerContext) => {
    try {
      const cwd = process.cwd();
      const session = sessionOf(ctx);
      // A run started by a prompt (typed, RPC, or sent by an extension), not by an extension's custom message.
      const kept = typed.get(session);
      typed.delete(session);
      const picker = resumeAsked.get(session);
      if (picker) picker.prompted = true;
      // The line of the last moment (the park offer, the close question) stays until this turn starts.
      clearLine(ctx);
      const text = kept?.text ?? event.prompt;
      const p = event.messageType !== "custom" && typeof text === "string"
        ? threadMoment("prompt", { cwd, session, text, subagent: !!kept?.extension || worker(), attended: !!ctx?.hasUI })
        : { notes: [], user: "", captured: false };
      const notes = [...(pending.get(session) || []), ...p.notes];
      pending.delete(session);
      notify(ctx, p.user);

      let systemPrompt: string | string[] | undefined;
      const root = findRoot(cwd);
      if (root && !isOff(root)) {
        const key = `${session}\0${root}`;
        let c = shown.get(key);
        if (c === undefined) {
          // Computed after this prompt's capture, so the first value already names a thread set by it.
          let computed = false;
          const fresh = () => { computed = true; return compass(root, { session }); };
          if (session) updateSession(scopeOf(cwd, session), (ses: any) => {
            const m = (ses.piCompass && typeof ses.piCompass === "object") ? ses.piCompass : (ses.piCompass = {});
            c = typeof m[root] === "string" ? m[root] : (m[root] = fresh());
          });
          if (c === undefined) c = fresh();
          shown.set(key, c);
          // As in Claude Code's hook: a compass computed now already names a thread set by this prompt (one kept from
          // an earlier process of the session does not, so the capture line stays).
          if (p.captured && computed) notes.splice(notes.indexOf(p.notes[0]), 1);
        }
        // Pi (docs/extensions.md, before_agent_start): editing systemPromptOptions.sections lets Pi patch only the
        // changed section with an appended system message; the frozen text above means it never changes after the first.
        // Returning systemPrompt replaces the whole prompt — kept only as the fallback for hosts without sections (omp).
        const sections = event.systemPromptOptions?.sections;
        if (sections && typeof sections === "object") sections["open-adhd"] = c;
        else if (Array.isArray(event.systemPrompt)) systemPrompt = [...event.systemPrompt, c];
        else if (typeof event.systemPrompt === "string") systemPrompt = event.systemPrompt + "\n\n" + c;
      }
      // Everything that changes mid-session goes in a message after this run's prompt (stored in the session and sent
      // to the model; not shown in the transcript), never into the system prompt or earlier turns.
      const message = notes.length ? { customType: "open-adhd", content: notes.join("\n"), display: false } : undefined;
      if (!message && systemPrompt === undefined) return undefined;
      return { ...(message ? { message } : {}), ...(systemPrompt !== undefined ? { systemPrompt } : {}) };
    } catch {
      return undefined;
    }
  });
}
