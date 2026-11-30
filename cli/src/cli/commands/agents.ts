import type { Command } from "commander";
import type { AgentPatch, RunSummary } from "../../extensions/agents/custom-agent-manager";
import type { AgentView } from "../../extensions/agents/agent-types";
import { ZgError } from "../../utils/errors";
import { redactSecrets } from "../../utils/redact";
import type { CliContext } from "../context";
import { extGuard, openExtEnv, requireOn } from "../ext-context";
import { confirm, promptLine } from "../memory-context";

const collect = (v: string, prev: string[] = []): string[] => [...prev, v];

interface Flags {
  name?: string;
  description?: string;
  instructions?: string;
  provider?: string;
  model?: string;
  filesystem?: string;
  terminal?: string;
  git?: string;
  mcp?: string;
  skill?: string[];
  tool?: string[];
  maxSteps?: string;
  timeout?: string;
  format?: string;
  project?: boolean;
}

const row = (v: AgentView): string => `${v.id.padEnd(24)} ${v.scope.padEnd(9)} ${v.enabled ? "ready   " : "disabled"} fs:${v.permissions.filesystem} term:${v.permissions.terminal} git:${v.permissions.git} mcp:${v.permissions.mcp}  ${v.description}`;
const runLine = (r: RunSummary): string => `${r.id} ${r.agentId} ${r.status}${r.progress ? ` ${r.progress.completed}/${r.progress.total}` : ""}`;

function withFlags(cmd: Command): Command {
  return cmd
    .option("--name <text>", "display name")
    .option("--description <text>", "what the agent is for")
    .option("--instructions <text>", "the agent's role and rules (guidance only: it cannot grant itself permissions)")
    .option("--provider <id>", "provider this agent prefers (or inherit); it must already be set up")
    .option("--model <name>", "model for that provider (or inherit)")
    .option("--filesystem <none|read|edit>", "file access (edits still need your approval)")
    .option("--terminal <deny|ask>", "commands (each one still asks you)")
    .option("--git <none|read|change>", "Git access (changes still ask you)")
    .option("--mcp <none|ask>", "external MCP and plugin tools (each call still asks you)")
    .option("--skill <id>", "skill that guides it (repeatable)", collect)
    .option("--tool <pattern>", "external tool it may ask for: server.tool, server.*, plugin.tool (repeatable)", collect)
    .option("--max-steps <n>", "step limit (can only be stricter than your global setting)")
    .option("--timeout <seconds>", "time limit for one run")
    .option("--format <concise|detailed>", "answer style");
}

function patchFrom(o: Flags): AgentPatch {
  const p: AgentPatch = {};
  const perms: NonNullable<AgentPatch["permissions"]> = {};
  if (o.name) p.name = o.name;
  if (o.description) p.description = o.description;
  if (o.instructions) p.instructions = o.instructions;
  if (o.skill) p.skills = o.skill;
  if (o.tool) p.tools = o.tool;
  if (o.provider || o.model) p.model = { ...(o.provider ? { provider: o.provider } : {}), ...(o.model ? { name: o.model } : {}) };
  if (o.filesystem) perms.filesystem = o.filesystem as never;
  if (o.terminal) perms.terminal = o.terminal as never;
  if (o.git) perms.git = o.git as never;
  if (o.mcp) perms.mcp = o.mcp as never;
  if (Object.keys(perms).length) p.permissions = perms;
  const limits: NonNullable<AgentPatch["limits"]> = {};
  const int = (v: string, what: string): number => {
    const n = Number(v);
    if (!Number.isInteger(n)) throw new ZgError(`${what} must be a whole number.`);
    return n;
  };
  if (o.maxSteps) limits.maxSteps = int(o.maxSteps, "--max-steps");
  if (o.timeout) limits.timeoutSeconds = int(o.timeout, "--timeout");
  if (Object.keys(limits).length) p.limits = limits;
  if (o.format) p.output = { format: o.format as never };
  return p;
}

export function registerAgents(program: Command, ctx: CliContext): void {
  const say = (t: string): void => ctx.stdout(redactSecrets(t));
  const cmd = program.command("agents").description("Custom agents: named roles with their own instructions, skills and permissions (they never grant themselves more)");

  const list = async (): Promise<void> => {
    const env = await openExtEnv(ctx);
    if (!env.config.extensions.agents.enabled) say("Agents are off (turn on: zg config set extensions.agents.enabled true)");
    for (const v of await env.svc.agents.list()) say(row(v));
    for (const b of await env.svc.agents.broken()) say(`! ${b.id ?? b.file} (${b.scope}): ${b.message}`);
    say("\nUse one in chat: /agent use <id>. Delegate a task: /agent run <id> <request>");
  };
  cmd.action(list);
  cmd.command("list").description("List agents and what each may do").action(list);

  cmd
    .command("show <id>")
    .description("Show an agent's full configuration")
    .action(async (id: string) => {
      const env = await openExtEnv(ctx);
      const { view: v, record } = await extGuard(() => env.svc.agents.show(id));
      const d = record.def;
      say([`${d.name} (${d.id}) ${d.version} [${v.scope}] ${v.enabled ? "ready" : "disabled"}`, d.description, `Provider: ${d.model.provider}   Model: ${d.model.name}`, `Permissions: filesystem ${d.permissions.filesystem}, terminal ${d.permissions.terminal}, git ${d.permissions.git}, mcp ${d.permissions.mcp}`, `Capabilities it can actually use: ${v.capabilities.join(", ") || "none (reasoning only)"}`, `Skills: ${d.skills.join(", ") || "none"}   External tools: ${d.tools.join(", ") || "none"}`, `Limits: steps ${d.limits.maxSteps ?? "global"}, timeout ${d.limits.timeoutSeconds ?? "global"}s`, ...v.problems.map((p) => `! ${p}`), ...v.warnings.map((w) => `! ${w}`), "", d.instructions].join("\n"));
    });

  withFlags(cmd.command("create [id]").description("Create an agent. Give options, or you are asked. New agents are read-only unless you say otherwise."))
    .option("--project", "keep it with the current project only")
    .action(async (idArg: string | undefined, o: Flags) => {
      const env = await openExtEnv(ctx);
      requireOn(env, "agents");
      const id = idArg ?? (await promptLine(ctx, "Agent id (lowercase, dashes): "));
      if (!id) throw new ZgError("An agent needs an id.", { hint: "zg agents create <id> --description ... --instructions ..." });
      const description = o.description ?? (await promptLine(ctx, "What is it for (one line): "));
      const instructions = o.instructions ?? (await promptLine(ctx, "Its role and rules (one line): "));
      if (!description || !instructions) throw new ZgError("--description and --instructions are required when there is no terminal to ask in.");
      const patch = patchFrom(o);
      const rec = await extGuard(() =>
        env.svc.agents.create(
          {
            id,
            name: o.name ?? id.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" "),
            description,
            instructions,
            skills: patch.skills ?? [],
            tools: patch.tools ?? [],
            model: { provider: o.provider ?? "inherit", name: o.model ?? "inherit" },
            permissions: { filesystem: "read", terminal: "deny", git: "none", mcp: "none", ...(patch.permissions ?? {}) },
            limits: patch.limits ?? {},
            output: patch.output ?? {},
          },
          o.project ? "project" : "user",
        ),
      );
      say(`Created agent ${rec.id} (${rec.scope}) at ${rec.file}`);
      say(`Permissions: filesystem ${rec.def.permissions.filesystem}, terminal ${rec.def.permissions.terminal}, git ${rec.def.permissions.git}, mcp ${rec.def.permissions.mcp}. Approvals in chat still apply to everything it proposes.`);
    });

  withFlags(cmd.command("edit <id>").description("Change an agent (user and project agents only; a backup is kept)")).action(async (id: string, o: Flags) => {
    const env = await openExtEnv(ctx);
    const patch = patchFrom(o);
    if (Object.keys(patch).length === 0) throw new ZgError("Nothing to change.", { hint: "Pass at least one option, for example --filesystem edit" });
    await extGuard(() => env.svc.agents.update(id, patch));
    say(`Updated "${id}": ${Object.keys(patch).join(", ")}.`);
  });

  cmd
    .command("customize <id>")
    .description("Copy a built-in agent into your own agents so you can edit it")
    .action(async (id: string) => {
      const env = await openExtEnv(ctx);
      const rec = await extGuard(() => env.svc.agents.customize(id));
      say(`Copied to ${rec.file}. Change it with: zg agents edit ${id} ...`);
    });

  cmd
    .command("run <id> <request...>")
    .description("Plan a task with an agent, show the plan, and (after you approve) run it. From the CLI the agent has no file or command tools; use /agent run in chat for those.")
    .option("--yes", "approve the plan without asking")
    .action(async (id: string, request: string[], o: { yes?: boolean }) => {
      const env = await openExtEnv(ctx);
      requireOn(env, "agents");
      if (!env.backend) throw new ZgError("No provider is ready to run an agent.", { hint: "Set one up: zg provider  (then zg auth status)" });
      const a = env.svc.agents;
      const ac = new AbortController();
      const onInt = (): void => {
        ac.abort();
        a.cancelAll();
      };
      process.once("SIGINT", onInt);
      try {
        const s = await extGuard(() => a.start(id, request.join(" "), { signal: ac.signal }));
        const { summary, task } = a.status(s.id);
        say(`Run ${summary.id}: ${summary.agentName} is ${summary.status}.${summary.note ? ` ${summary.note}` : ""}`);
        for (const st of task?.steps ?? []) say(`  ${st.id} ${st.title}`);
        if (summary.status !== "awaiting-approval") return void (process.exitCode = summary.status === "failed" ? 1 : 0);
        if (!(await confirm(ctx, "Approve this plan?", o.yes === true))) {
          a.reject(s.id);
          return say("Rejected. Nothing was changed.");
        }
        const done = await extGuard(() => a.approve(s.id, { signal: ac.signal }));
        say(runLine(done));
        say(a.result(s.id));
        if (done.status === "failed" || done.status === "timed-out") process.exitCode = 1;
      } finally {
        process.off("SIGINT", onInt);
        await env.svc.shutdown();
      }
    });

  for (const on of [true, false]) {
    cmd
      .command(`${on ? "enable" : "disable"} <id>`)
      .description(on ? "Make an agent selectable (project agents start disabled)" : "Stop an agent from being selected or run")
      .action(async (id: string) => {
        const env = await openExtEnv(ctx);
        const v = await extGuard(() => env.svc.agents.setEnabled(id, on));
        say(`Agent "${v.id}" is ${v.enabled ? "enabled" : "disabled"}.`);
      });
  }

  cmd
    .command("remove <id>")
    .description("Delete a user or project agent (a backup is kept)")
    .option("--yes", "do not ask")
    .action(async (id: string, o: { yes?: boolean }) => {
      const env = await openExtEnv(ctx);
      await extGuard(() => env.svc.agents.show(id));
      if (!(await confirm(ctx, `Delete agent "${id}"?`, o.yes === true))) return say("Cancelled. Nothing was removed.");
      await extGuard(() => env.svc.agents.remove(id));
      say(`Removed "${id}".`);
    });

  cmd
    .command("doctor")
    .description("Check agent definitions, their skills and providers")
    .option("--json", "machine-readable output")
    .action(async (o: { json?: boolean }) => {
      const env = await openExtEnv(ctx);
      const r = await env.svc.agents.doctor();
      say(o.json ? JSON.stringify(r, null, 2) : r.lines.join("\n"));
      if (!r.ok) process.exitCode = 1;
    });
}
