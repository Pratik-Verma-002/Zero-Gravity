import type { Command } from "commander";
import type { CliContext } from "./context";

type Register = (program: Command, ctx: CliContext) => void;

export interface CommandModule {
  /** Every top-level command (and alias) the module registers. A test keeps this in sync with the real registrations. */
  names: readonly string[];
  load: () => Promise<Register>;
}

/**
 * Command modules are loaded on demand: `zg config list` does not pay for the chat, MCP, agent or index code. The full
 * program (help, bare `zg`, unknown commands) loads them all.
 */
export const COMMAND_MODULES: readonly CommandModule[] = [
  { names: ["doctor", "diagnostics", "version", "status"], load: async () => (await import("./commands/doctor")).registerDoctor },
  { names: ["init"], load: async () => (await import("./commands/init")).registerInit },
  { names: ["config"], load: async () => (await import("./commands/config")).registerConfig },
  { names: ["chat"], load: async () => (await import("./commands/chat")).registerChat },
  { names: ["run"], load: async () => (await import("./commands/run")).registerRun },
  { names: ["providers", "provider", "models", "auth"], load: async () => (await import("./commands/providers")).registerProviders },
  { names: ["memory"], load: async () => (await import("./commands/memory")).registerMemory },
  { names: ["sessions"], load: async () => (await import("./commands/sessions")).registerSessions },
  { names: ["mcp"], load: async () => (await import("./commands/mcp")).registerMcp },
  { names: ["integrations"], load: async () => (await import("./commands/integrations")).registerIntegrations },
  { names: ["skills"], load: async () => (await import("./commands/skills")).registerSkills },
  { names: ["plugins"], load: async () => (await import("./commands/plugins")).registerPlugins },
  { names: ["agents"], load: async () => (await import("./commands/agents")).registerAgents },
  { names: ["analyze", "search", "index", "explain", "debug", "review", "refactor", "test", "docs", "lsp"], load: async () => (await import("./commands/advanced")).registerAdvanced },
  { names: ["security"], load: async () => (await import("./commands/security")).registerSecurity },
];
