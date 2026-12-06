import { describeMcpError, McpError } from "../mcp/errors";
import { entryDetail, entryRow, promptLine, resourceLine, statusDetail, statusLine, toolLine } from "../mcp/format";
import { fencePrompt } from "../mcp/prompt-manager";
import { fenceResource } from "../mcp/resource-manager";
import type { McpService } from "../mcp/service";
import { CATEGORIES, type Category } from "../mcp/catalog/types";
import { wrapText } from "../utils/text";
import { splitArgs } from "./git-commands";
import type { OutputBlock } from "./output";
import type { CommandOutcome, SlashCommand, SlashContext } from "./slash-commands";

const notice = (level: "info" | "warn" | "error", text: string): OutputBlock => ({ kind: "notice", level, text });
/** Long lines are wrapped (not cut) so warnings and verification notes are never hidden on a narrow terminal. */
const WIDTH = 68;
const wrap = (line: string): string[] => {
  if (line.length <= WIDTH) return [line];
  const indent = /^\s*(?:[-!] )?/.exec(line)?.[0] ?? "";
  const pad = " ".repeat(indent.length);
  return wrapText(line.slice(indent.length), WIDTH - indent.length).map((l, i) => (i === 0 ? indent : pad) + l);
};
const view = (title: string, lines: string[], footer?: string): OutputBlock => ({ kind: "fs-view", title, lines: lines.flatMap(wrap), diff: false, ...(footer ? { footer } : {}) });

const MCP_HELP = [
  "/mcp                         Servers and their state",
  "/mcp connect <server>        Connect (starts the program or opens the HTTPS connection)",
  "/mcp disconnect <server>     Disconnect (stops the process zg started)",
  "/mcp tools [server]          Tools offered (zg's risk label and your saved decision)",
  "/mcp resources <server>      List resources;  read <uri> shows one;  use <uri> adds it to the chat",
  "/mcp prompts <server>        List prompts;  show <name>;  use <name> key=value ...",
  "Add, remove, enable and disable servers with the zg mcp command (outside the chat).",
  "Nothing from a server is given to the AI unless you use it, and every tool call asks you first.",
];

function need(ctx: SlashContext): McpService | OutputBlock {
  return ctx.mcp ?? notice("warn", "MCP is not set up in this session.");
}

const fail = (err: unknown): CommandOutcome => ({ blocks: [notice(err instanceof McpError && ["disabled", "unknown-server", "not-connected", "wrong-project", "denied", "invalid-input"].includes(err.code) ? "warn" : "error", describeMcpError(err))] });

function parseKv(tokens: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of tokens) {
    const i = t.indexOf("=");
    if (i > 0) out[t.slice(0, i)] = t.slice(i + 1);
  }
  return out;
}

async function mcpCommand(args: string, ctx: SlashContext): Promise<CommandOutcome> {
  const svc = need(ctx);
  if (!("manager" in svc)) return { blocks: [svc] };
  const [sub = "list", server, ...rest] = splitArgs(args);
  const name = sub.toLowerCase();
  try {
    if (name === "help") return { blocks: [view("MCP", MCP_HELP)] };
    if (name === "list" || name === "status") {
      if (server) return { blocks: [view("MCP SERVER", statusDetail(svc.manager.status(server)))] };
      const sts = svc.manager.statuses();
      const lines = svc.settings.enabled ? (sts.length ? sts.map(statusLine) : ["No MCP servers yet. Browse integrations: /integrations   Add one: zg mcp add"]) : ["MCP is off. Turn it on: zg config set mcp.enabled true"];
      return { blocks: [view("MCP", lines, "Details: /mcp status <server>   Help: /mcp help")] };
    }
    if (name === "connect") {
      if (!server) return { blocks: [notice("warn", "Usage: /mcp connect <server>")] };
      const st = await svc.manager.connect(server, ctx.signal);
      return { blocks: [view("MCP CONNECTED", [...statusDetail(st)], "Use /mcp tools to see what it offers.")] };
    }
    if (name === "disconnect") {
      if (!server) return { blocks: [notice("warn", "Usage: /mcp disconnect <server>")] };
      await svc.manager.disconnect(server);
      return { blocks: [notice("info", `Disconnected ${server}.`)] };
    }
    if (name === "tools") {
      const all = svc.manager.tools({ includeDenied: true }).filter((t) => !server || t.server === server);
      if (all.length === 0) return { blocks: [notice("info", server ? `No tools from "${server}" (is it connected? /mcp connect ${server})` : "No tools: no server is connected. /mcp connect <server>")] };
      return { blocks: [view("MCP TOOLS", all.map((t) => toolLine(t, svc.settings.servers[t.server]?.toolPolicy[t.name] ?? "ask")), "Columns: id, risk (decided by zg), your decision. Every call still shows a preview.")] };
    }
    if (name === "resources") {
      if (!server) return { blocks: [notice("warn", "Usage: /mcp resources <server> [read|use <uri>]")] };
      const [action, uri] = rest;
      if (action === "read" || action === "use") {
        if (!uri) return { blocks: [notice("warn", `Usage: /mcp resources ${server} ${action} <uri>`)] };
        const items = await svc.resources.read(server, uri, ctx.signal);
        const lines: string[] = [];
        for (const it of items) {
          if (it.kind === "binary") lines.push(`[binary ${it.mimeType ?? "data"}, ${it.bytes} bytes: not shown and not saved]`);
          else {
            lines.push(`${it.uri}${it.truncated ? "  (cut to the size limit)" : ""}`, it.text ?? "");
            if (action === "use") ctx.session.add("user", fenceResource(server, it));
          }
        }
        return { blocks: [view("MCP RESOURCE", lines, action === "use" ? "Added to the conversation as untrusted data because you asked." : "Shown only. Use '/mcp resources <server> use <uri>' to add it to the chat.")] };
      }
      const list = await svc.resources.list(server, ctx.signal);
      return { blocks: [view("MCP RESOURCES", list.length ? list.map(resourceLine) : ["(none)"], "Listing a resource does not give it to the AI.")] };
    }
    if (name === "prompts") {
      if (!server) return { blocks: [notice("warn", "Usage: /mcp prompts <server> [show|use <name> key=value ...]")] };
      const [action, pname, ...kv] = rest;
      if (action === "show" && pname) {
        const p = await svc.prompts.show(server, pname, ctx.signal);
        return { blocks: [view("MCP PROMPT", [promptLine(p), ...p.arguments.map((a) => `  ${a.required ? "required" : "optional"} ${a.name}: ${a.description}`)])] };
      }
      if (action === "use" && pname) {
        const got = await svc.prompts.get(server, pname, parseKv(kv), ctx.signal);
        const fenced = fencePrompt(server, pname, got.messages);
        ctx.session.add("user", fenced);
        return { blocks: [view("MCP PROMPT", got.messages.map((m) => `[${m.role}] ${m.text}`), "Added to the conversation as UNTRUSTED text because you asked. It is not from you.")] };
      }
      const list = await svc.prompts.list(server, ctx.signal);
      return { blocks: [view("MCP PROMPTS", list.length ? list.map(promptLine) : ["(none)"], "Prompts are never used unless you run 'use'.")] };
    }
    return { blocks: [notice("warn", `Unknown /mcp command "${name}". Try /mcp help`)] };
  } catch (err) {
    return fail(err);
  }
}

const INTEG_HELP = [
  "/integrations                    Browse the catalog (official / community, verification status)",
  "/integrations search <words>     Search by name, category or description",
  "/integrations categories         Categories and counts",
  "/integrations inspect <id>       Everything known about an entry, and what was NOT verified",
  "/integrations connect <id>       Shows what it would access; add 'confirm' to proceed",
  "    options: name=<n>  project-ref=<id>",
  "/integrations status             Connected integrations",
  "/integrations disconnect <name>  Disconnect a server",
  "Removing credentials or a server: zg integrations remove <name> (outside the chat).",
];

async function integrationsCommand(args: string, ctx: SlashContext): Promise<CommandOutcome> {
  const svc = need(ctx);
  if (!("manager" in svc)) return { blocks: [svc] };
  const tokens = splitArgs(args);
  const sub = (tokens[0] ?? "browse").toLowerCase();
  const rest = tokens.slice(1);
  const row = (e: Parameters<typeof entryRow>[0]): string => entryRow(e, svc.catalog.connectedAs(svc.settings, e.id));
  try {
    if (sub === "help") return { blocks: [view("INTEGRATIONS", INTEG_HELP)] };
    if (sub === "browse" || sub === "list") return { blocks: [view("INTEGRATIONS", svc.catalog.all().map(row), "Inspect: /integrations inspect <id>. 'restricted' or 'details-unverified' entries explain their limit there.")] };
    if (sub === "categories") return { blocks: [view("CATEGORIES", svc.catalog.categories().map((c) => `${c.category.padEnd(20)} ${c.count}`))] };
    if (sub === "search") {
      const cat = rest.find((w) => (CATEGORIES as readonly string[]).includes(w)) as Category | undefined;
      const q = rest.filter((w) => w !== cat).join(" ");
      const hits = svc.catalog.search(q, cat);
      return { blocks: [hits.length ? view("INTEGRATIONS", hits.map(row)) : notice("info", `Nothing in the catalog matches "${q}".`)] };
    }
    if (sub === "inspect") {
      if (!rest[0]) return { blocks: [notice("warn", "Usage: /integrations inspect <id>")] };
      return { blocks: [view("INTEGRATION", entryDetail(svc.catalog.get(rest[0])))] };
    }
    if (sub === "status") {
      const lines = svc.manager.statuses().filter((s) => s.integration).map(statusLine);
      return { blocks: [view("INTEGRATIONS CONNECTED", lines.length ? lines : ["No integration is configured yet. /integrations browse"])] };
    }
    if (sub === "disconnect") {
      if (!rest[0]) return { blocks: [notice("warn", "Usage: /integrations disconnect <name>")] };
      await svc.manager.disconnect(rest[0]);
      return { blocks: [notice("info", `Disconnected ${rest[0]}.`)] };
    }
    if (sub === "connect") {
      const id = rest[0];
      if (!id) return { blocks: [notice("warn", "Usage: /integrations connect <id> [name=<n>] [project-ref=<id>] [confirm]")] };
      const kv = parseKv(rest.slice(1));
      const confirmed = rest.includes("confirm");
      if (!svc.settings.enabled) return { blocks: [notice("warn", "MCP is off. Turn it on first: zg config set mcp.enabled true")] };
      const plan = svc.catalog.plan(id, { settings: svc.settings, ...(kv["name"] ? { name: kv["name"] } : {}), ...(kv["project-ref"] ? { projectRef: kv["project-ref"] } : {}) });
      if (!confirmed) return { blocks: [view("CONNECT", [...plan.summary, "", `To proceed: /integrations connect ${id}${kv["name"] ? ` name=${kv["name"]}` : ""}${kv["project-ref"] ? ` project-ref=${kv["project-ref"]}` : ""} confirm`], "Nothing has been added or connected yet.")] };
      const lines: string[] = [];
      const st = await svc.connectPlan(plan, { onUrl: (u) => ctx.live?.write(`\nOpen this address in your browser to sign in (copy it if it does not open):\n${u}\nWaiting for the browser to return (up to 5 minutes)…`) ?? lines.push(`Open: ${u}`), signal: ctx.signal });
      return { blocks: [view("CONNECTED", [...lines, ...statusDetail(st), "", "Choose which tools may run without asking with: zg mcp policy. By default every call asks."])] };
    }
    return { blocks: [notice("warn", `Unknown /integrations command "${sub}". Try /integrations help`)] };
  } catch (err) {
    return fail(err);
  }
}

export const mcpCommands: SlashCommand[] = [
  { name: "mcp", summary: "MCP servers: status, connect, disconnect, tools, resources, prompts (/mcp help)", run: (args, ctx) => mcpCommand(args, ctx) },
  { name: "integrations", summary: "Browse and connect integrations: GitHub, Supabase, Firebase and more (/integrations help)", run: (args, ctx) => integrationsCommand(args, ctx) },
];
