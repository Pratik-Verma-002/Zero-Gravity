import { GUIDANCE_PREAMBLE } from "./fence";
import type { ToolGateway } from "../agent/execution/tool-gateway";
import type { ExtensionsSettings } from "../config/schema";
import type { ChatBackend } from "../providers/backend";
import { policyFromSettings } from "../context/context-policy";
import { projectIdFor } from "../memory/memory-store";
import type { OsFamily } from "../platform/detect";
import type { AgentDefinition } from "./agents/agent-types";
import type { RunConfig } from "./agents/agent-executor";
import { loadAgentDir } from "./agents/agent-loader";
import { Collaboration } from "./agents/collaboration";
import { CustomAgentManager } from "./agents/custom-agent-manager";
import { ExtLayout } from "./layout";
import { PluginManager } from "./plugins/plugin-manager";
import { PluginToolSource } from "./plugins/plugin-tools";
import { discoverFolders } from "./skills/skill-discovery";
import { loadSkillDir } from "./skills/skill-loader";
import { SkillManager } from "./skills/skill-manager";
import type { BrokenSkill, SkillRecord } from "./skills/skill-types";
import { AuditLog, StateStore } from "./state";

export interface ExtensionsEnv {
  dataDir: string;
  os: OsFamily;
  termux: boolean;
  env: Readonly<Record<string, string | undefined>>;
  projectRoot: string | null;
  zgVersion: string;
  settings: () => ExtensionsSettings;
  config: () => RunConfig;
  currentBackend: () => ChatBackend | null;
  backendFor?: (provider: string, model: string | null) => Promise<ChatBackend | null>;
  /** The global tool gateway, narrowed per agent. Optional: without it agents get no tools. */
  gatewayFor?: (def: AgentDefinition) => ToolGateway;
  /** Capabilities available right now (skills use this for compatibility notes). */
  available?: () => ReadonlySet<string> | undefined;
  readProjectFile?: (relativePath: string) => Promise<string>;
  permissionFlag?: () => string | null;
  now?: () => Date;
}

const NO_GATEWAY: ToolGateway = { available: () => new Set(), execute: () => Promise.resolve({ ok: false, summary: "", error: "No tools are available." }) };

/** Everything for skills, plugins and custom agents, built once and shared by the CLI commands and the chat. */
export class ExtensionService {
  readonly layout: ExtLayout;
  readonly state: StateStore;
  readonly audit: AuditLog;
  readonly skills: SkillManager;
  readonly plugins: PluginManager;
  readonly pluginTools: PluginToolSource;
  readonly agents: CustomAgentManager;
  readonly collab: Collaboration;

  constructor(e: ExtensionsEnv) {
    this.layout = new ExtLayout(e.dataDir, e.os);
    this.state = new StateStore(this.layout);
    this.audit = new AuditLog(this.layout);
    const host = { os: (e.os === "other" ? "other" : e.os) as "linux" | "macos" | "windows" | "android" | "other", termux: e.termux };
    let pid: Promise<string | null> | null = null;
    const projectId = (): Promise<string | null> => (pid ??= e.projectRoot ? projectIdFor(e.projectRoot, e.os).then((p) => p.id) : Promise.resolve(null));
    this.plugins = new PluginManager({
      layout: this.layout,
      audit: this.audit,
      host: { ...host, windows: e.os === "windows" },
      env: e.env,
      settings: () => e.settings().plugins,
      zgVersion: e.zgVersion,
      ...(e.permissionFlag ? { permissionFlag: e.permissionFlag } : {}),
      ...(e.readProjectFile ? { readProjectFile: e.readProjectFile } : {}),
    });
    this.pluginTools = new PluginToolSource(this.plugins, () => e.settings().plugins.enabled);
    const pluginSkills = async (): Promise<{ records: SkillRecord[]; broken: BrokenSkill[] }> => {
      const records: SkillRecord[] = [];
      const broken: BrokenSkill[] = [];
      for (const c of await this.plugins.contributions()) {
        if (!c.skills) continue;
        const found = await discoverFolders(c.skills);
        for (const f of found.candidates) {
          try {
            records.push(await loadSkillDir(f.dir, "plugin", f.folder));
          } catch (err) {
            broken.push({ scope: "plugin", dir: f.dir, id: f.folder, issues: [{ level: "error", message: `${c.plugin}: ${err instanceof Error ? err.message : "invalid skill"}` }] });
          }
        }
      }
      return { records, broken };
    };
    this.skills = new SkillManager({ layout: this.layout, state: this.state, audit: this.audit, host, projectRoot: () => e.projectRoot, projectId, settings: () => e.settings().skills, ...(e.available ? { available: e.available } : {}), extra: pluginSkills });
    this.agents = new CustomAgentManager({
      layout: this.layout,
      state: this.state,
      audit: this.audit,
      host,
      projectRoot: () => e.projectRoot,
      projectId,
      settings: () => e.settings().agents,
      skills: this.skills,
      extra: async () => {
        const out = { records: [] as Awaited<ReturnType<typeof loadAgentDir>>["records"], broken: [] as Awaited<ReturnType<typeof loadAgentDir>>["broken"] };
        for (const c of await this.plugins.contributions()) {
          if (!c.agents) continue;
          const l = await loadAgentDir(c.agents, "plugin");
          out.records.push(...l.records);
          out.broken.push(...l.broken);
        }
        return out;
      },
      currentBackend: e.currentBackend,
      ...(e.backendFor ? { backendFor: e.backendFor } : {}),
      gatewayFor: e.gatewayFor ?? (() => NO_GATEWAY),
      config: e.config,
      ...(e.now ? { now: e.now } : {}),
    });
    this.collab = new Collaboration({ agents: this.agents, backend: e.currentBackend, network: () => e.config().network, policy: () => policyFromSettings(e.config().context), maxAgents: () => e.settings().agents.maxConcurrent });
  }

  /** The text added to the AI's instructions: the selected agent's role and the active skills (empty when neither is in use). */
  guidance(): string {
    const a = this.agents.guidance();
    const s = this.skills.context();
    if (a === "") return s;
    if (s === "") return a;
    return `${a}\n\n${s.startsWith(GUIDANCE_PREAMBLE) ? s.slice(GUIDANCE_PREAMBLE.length).trim() : s}`;
  }

  /** Re-read everything (after install, enable, remove). */
  async refresh(): Promise<void> {
    await this.pluginTools.refresh();
    await this.skills.refresh();
    await this.agents.refresh();
  }

  async shutdown(): Promise<void> {
    await this.agents.shutdown();
    await this.plugins.shutdown();
  }
}
