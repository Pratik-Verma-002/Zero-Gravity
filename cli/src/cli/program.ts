import type { Command } from "commander";
import { createBaseProgram } from "./program-base";
import { createContext, type CliContext } from "./context";
import { registerChat } from "./commands/chat";
import { registerConfig } from "./commands/config";
import { registerDoctor } from "./commands/doctor";
import { registerInit } from "./commands/init";
import { registerProviders } from "./commands/providers";
import { registerMemory } from "./commands/memory";
import { registerSessions } from "./commands/sessions";
import { registerMcp } from "./commands/mcp";
import { registerIntegrations } from "./commands/integrations";
import { registerSkills } from "./commands/skills";
import { registerPlugins } from "./commands/plugins";
import { registerRun } from "./commands/run";
import { registerAgents } from "./commands/agents";
import { registerAdvanced } from "./commands/advanced";
import { registerSecurity } from "./commands/security";

/** The full program with every command registered (used by tests and for help). The real entry point loads commands lazily, see lazy-program.ts. */
export function buildProgram(ctx: CliContext = createContext()): Command {
  const program = createBaseProgram(ctx);
  registerDoctor(program, ctx);
  registerInit(program, ctx);
  registerConfig(program, ctx);
  registerChat(program, ctx);
  registerRun(program, ctx);
  registerProviders(program, ctx);
  registerMemory(program, ctx);
  registerSessions(program, ctx);
  registerMcp(program, ctx);
  registerIntegrations(program, ctx);
  registerSkills(program, ctx);
  registerPlugins(program, ctx);
  registerAgents(program, ctx);
  registerAdvanced(program, ctx);
  registerSecurity(program, ctx);
  return program;
}
