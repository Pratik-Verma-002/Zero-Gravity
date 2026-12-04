import type { DocKind } from "../documentation/generate";
import { AdvancedError, type AdvancedService, type Reply } from "../workflows/service";
import { splitArgs } from "./git-commands";
import type { OutputBlock } from "./output";
import type { SlashCommand, SlashContext } from "./slash-commands";

type Outcome = { blocks: OutputBlock[] };
const notice = (level: "info" | "warn" | "error", text: string): OutputBlock => ({ kind: "notice", level, text });
const body = (title: string, text: string): OutputBlock => ({ kind: "fs-view", title, lines: text.split("\n"), diff: false });
const NOT_READY = "This needs a project folder. Start zg inside a project (a folder with .git, package.json, etc.).";

function flags(args: string[]): { flags: Map<string, string | true>; rest: string[] } {
  const f = new Map<string, string | true>();
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith("--")) {
      const next = args[i + 1];
      if (["--symbol", "--to", "--path", "--out", "--limit"].includes(a) && next !== undefined && !next.startsWith("--")) {
        f.set(a.slice(2), next);
        i++;
      }
      else f.set(a.slice(2), true);
    } else rest.push(a);
  }
  return { flags: f, rest };
}

const str = (v: string | true | undefined): string | undefined => (typeof v === "string" ? v : undefined);

async function guarded(ctx: SlashContext, title: string, fn: (adv: AdvancedService, signal: AbortSignal) => Promise<string | Reply>): Promise<Outcome> {
  const adv = ctx.adv;
  if (!adv) return { blocks: [notice("warn", NOT_READY)] };
  try {
    const r = await fn(adv, ctx.signal);
    const text = typeof r === "string" ? r : r.text;
    return { blocks: [body(title, text)] };
  } catch (e) {
    if (ctx.signal.aborted) return { blocks: [notice("warn", "Cancelled. Nothing was changed.")] };
    if (e instanceof AdvancedError) return { blocks: [notice("error", e.hint ? `${e.message} ${e.hint}` : e.message)] };
    return { blocks: [notice("error", e instanceof Error ? e.message : "unexpected error")] };
  }
}

/** /x apply [id] and /x discard [id]: the user's explicit approval of a staged change set. */
async function approval(ctx: SlashContext, verb: string, id: string | undefined): Promise<Outcome | null> {
  const adv = ctx.adv;
  if (!adv) return { blocks: [notice("warn", NOT_READY)] };
  if (verb === "discard") {
    const p = adv.pending(id);
    if (!p) return { blocks: [notice("info", "Nothing is waiting.")] };
    adv.discard(p.id);
    return { blocks: [notice("info", `Discarded ${p.title}. No file was changed.`)] };
  }
  const p = adv.pending(id);
  if (!p) return { blocks: [notice("info", "Nothing is waiting for approval.")] };
  try {
    return { blocks: [body("Applied", await adv.apply(p.id))] };
  } catch (e) {
    return { blocks: [notice("error", e instanceof Error ? (e instanceof AdvancedError && e.hint ? `${e.message} ${e.hint}` : e.message) : "unexpected error")] };
  }
}

const DOC_KINDS = ["readme", "architecture", "onboarding", "config", "module", "api"];

/**
 * `/search` already exists from Phase 6 (exact text and file-name search), so it keeps working unchanged. Phase 12 adds two forms:
 * `/search --symbol <name>` and `/search --index <words>` (ranked keyword search over zg's code index).
 * Returns null when the arguments are the old form.
 */
export function indexSearch(args: string, ctx: SlashContext): Promise<Outcome> | null {
  const { flags: f, rest } = flags(splitArgs(args));
  if (!f.has("symbol") && !f.has("index")) return null;
  const sym = str(f.get("symbol"));
  const q = sym ?? rest.join(" ");
  if (!q.trim()) return Promise.resolve({ blocks: [notice("info", "Usage: /search --symbol <name>   or   /search --index <words>")] });
  return guarded(ctx, "Code search", (a, signal) => a.search(q, { ...(sym ? { symbol: true } : {}), signal }));
}

export const advCommands: SlashCommand[] = [
  {
    name: "analyze",
    summary: "Understand the project or one file: /analyze [file | --dependencies]",
    run: (args, ctx) => {
      const { flags: f, rest } = flags(splitArgs(args));
      return guarded(ctx, "Analysis", (a, signal) => a.analyze({ ...(rest[0] ? { file: rest[0] } : {}), ...(f.has("dependencies") ? { dependencies: true } : {}), signal }));
    },
  },
  {
    name: "explain",
    summary: "Explain a file or symbol with the AI: /explain <file> | /explain --symbol <name>",
    run: (args, ctx) => {
      const { flags: f, rest } = flags(splitArgs(args));
      const sym = str(f.get("symbol"));
      if (!sym && !rest[0]) return { blocks: [notice("info", "Usage: /explain <file>   or   /explain --symbol <name>")] };
      return guarded(ctx, "Explanation", (a, signal) => a.explain({ ...(rest[0] ? { file: rest[0] } : {}), ...(sym ? { symbol: sym } : {}) }, signal));
    },
  },
  {
    name: "debug",
    summary: "Analyze an error: /debug <file> (log or source) | /debug <pasted error text>",
    run: (args, ctx) => {
      if (!args.trim()) return { blocks: [notice("info", "Usage: /debug <path to a log or source file>   or paste the error text after /debug. For command output use /exec first, then paste the failing part.")] };
      const isPath = !/\s/.test(args.trim()) && /[./\\]/.test(args.trim());
      return guarded(ctx, "Debug", (a, signal) => a.debug({ ...(isPath ? { file: args.trim() } : { text: args }), signal }));
    },
  },
  {
    name: "review",
    summary: "Review changes or files: /review [--staged] [--ai] [files...]",
    run: (args, ctx) => {
      const { flags: f, rest } = flags(splitArgs(args));
      return guarded(ctx, "Code review", async (a, signal) => (await a.review({ ...(rest.length ? { files: rest } : {}), ...(f.has("staged") ? { staged: true } : {}), ...(f.has("ai") ? { ai: true } : {}), signal })).text);
    },
  },
  {
    name: "refactor",
    summary: "Suggestions, or a previewed rename: /refactor [--symbol n --to m] | apply | discard",
    run: async (args, ctx) => {
      const { flags: f, rest } = flags(splitArgs(args));
      if (rest[0] === "apply" || rest[0] === "discard") return (await approval(ctx, rest[0], rest[1]))!;
      const sym = str(f.get("symbol"));
      const to = str(f.get("to"));
      const path = str(f.get("path")) ?? rest[0];
      return guarded(ctx, "Refactoring", (a, signal) => a.refactor({ ...(sym ? { symbol: sym } : {}), ...(to ? { to } : {}), ...(path ? { path } : {}), ...(f.has("ai") ? { ai: true } : {}), signal }));
    },
  },
  {
    name: "test",
    summary: "Tests: /test discover | analyze | generate <file> [--out p] | apply | discard",
    run: async (args, ctx) => {
      const { flags: f, rest } = flags(splitArgs(args));
      const sub = rest[0] ?? "discover";
      if (sub === "apply" || sub === "discard") return (await approval(ctx, sub, rest[1]))!;
      if (sub === "discover" || sub === "analyze") return guarded(ctx, "Tests", (a) => a.testDiscover({ ...(sub === "analyze" ? { analyze: true } : {}), signal: ctx.signal }));
      if (sub === "generate" && rest[1]) {
        const out = str(f.get("out"));
        return guarded(ctx, "Test draft", (a, signal) => a.testGenerate(rest[1]!, { ...(out ? { out } : {}), signal }));
      }
      return { blocks: [notice("info", "Usage: /test discover | /test analyze | /test generate <file> [--out <path>] | /test apply | /test discard. zg does not run tests itself: use /exec.")] };
    },
  },
  {
    name: "docs",
    summary: "Documentation drafts: /docs generate [kind] [--path p] | explain <file> | apply | discard",
    run: async (args, ctx) => {
      const { flags: f, rest } = flags(splitArgs(args));
      const sub = rest[0] ?? "";
      if (sub === "apply" || sub === "discard") return (await approval(ctx, sub, rest[1]))!;
      if (sub === "explain" && rest[1]) return guarded(ctx, "Explanation", (a, signal) => a.explain({ file: rest[1]! }, signal));
      if (sub === "generate") {
        const kind = rest[1] ?? "readme";
        if (!DOC_KINDS.includes(kind)) return { blocks: [notice("error", `Unknown document kind "${kind}". Use: ${DOC_KINDS.join(", ")}.`)] };
        const target = str(f.get("path"));
        const out = str(f.get("out"));
        return guarded(ctx, "Document draft", (a, signal) => a.docsGenerate(kind as DocKind, { ...(target ? { target } : {}), ...(out ? { out } : {}), signal }));
      }
      return { blocks: [notice("info", `Usage: /docs generate [${DOC_KINDS.join("|")}] [--path <folder>] [--out <file>] | /docs explain <file> | /docs apply | /docs discard`)] };
    },
  },
  {
    name: "index",
    summary: "Code index: /index [--rebuild | --clear | --status]",
    run: (args, ctx) => {
      const { flags: f } = flags(splitArgs(args));
      return guarded(ctx, "Index", (a, signal) => a.index({ ...(f.has("rebuild") ? { rebuild: true } : {}), ...(f.has("clear") ? { clear: true } : {}), ...(f.has("status") ? { status: true } : {}), signal }));
    },
  },
  {
    name: "lsp",
    summary: "Language servers found on this computer: /lsp [status]",
    run: (_args, ctx) => guarded(ctx, "Language servers", (a) => a.lspStatus()),
  },
];
