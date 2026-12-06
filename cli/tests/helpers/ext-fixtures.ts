import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { defaultConfig, type ExtensionsSettings } from "../../src/config/schema";
import { ExtensionService } from "../../src/extensions/service";
import type { ChatBackend } from "../../src/providers/backend";
import type { ToolGateway } from "../../src/agent/execution/tool-gateway";
import type { AgentDefinition } from "../../src/extensions/agents/agent-types";
import type { OsFamily } from "../../src/platform/detect";

const made: string[] = [];
const services: ExtensionService[] = [];
/** Stops every plugin process the tests started, then deletes the temp folders. */
export async function cleanupExt(): Promise<void> {
  await Promise.all(services.splice(0).map((s) => s.shutdown().catch(() => undefined)));
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

export interface ExtRig {
  base: string;
  data: string;
  project: string;
  svc: ExtensionService;
  settings: ExtensionsSettings;
  /** Folder for source skills/plugins/archives that tests create. */
  src: string;
  rebuild(over?: Partial<Opts>): ExtensionService;
}

export interface Opts {
  os: OsFamily;
  termux: boolean;
  backend: ChatBackend | null;
  backendFor: (p: string, m: string | null) => Promise<ChatBackend | null>;
  gatewayFor: (d: AgentDefinition) => ToolGateway;
  settings: Partial<{ skills: Partial<ExtensionsSettings["skills"]>; plugins: Partial<ExtensionsSettings["plugins"]>; agents: Partial<ExtensionsSettings["agents"]> }>;
  permissionFlag: () => string | null;
  env: Record<string, string | undefined>;
  projectRoot: string | null | undefined;
  readProjectFile: (p: string) => Promise<string>;
  available: () => ReadonlySet<string> | undefined;
}

/** A throwaway data folder + project, with plugins switched on (they are off by default). */
export function extRig(o: Partial<Opts> = {}): ExtRig {
  const base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "zg-ext-")));
  made.push(base);
  const data = path.join(base, "data");
  const project = path.join(base, "project");
  const src = path.join(base, "src");
  for (const d of [data, project, src]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(project, "package.json"), "{}");
  const cfg = defaultConfig();
  const settings: ExtensionsSettings = { ...cfg.extensions, plugins: { ...cfg.extensions.plugins, enabled: true } };
  const rig: ExtRig = {
    base,
    data,
    project,
    src,
    settings,
    svc: undefined as never,
    rebuild: (over = {}) => {
      const x = { ...o, ...over };
      const merged: ExtensionsSettings = { skills: { ...settings.skills, ...x.settings?.skills }, plugins: { ...settings.plugins, ...x.settings?.plugins }, agents: { ...settings.agents, ...x.settings?.agents } };
      rig.settings = merged;
      rig.svc = new ExtensionService({
        dataDir: data,
        os: x.os ?? "linux",
        termux: x.termux ?? false,
        env: x.env ?? { PATH: process.env["PATH"] },
        projectRoot: x.projectRoot === undefined ? project : x.projectRoot,
        zgVersion: "0.1.0",
        settings: () => rig.settings,
        config: () => defaultConfig(),
        currentBackend: () => x.backend ?? null,
        ...(x.backendFor ? { backendFor: x.backendFor } : {}),
        ...(x.gatewayFor ? { gatewayFor: x.gatewayFor } : {}),
        ...(x.permissionFlag ? { permissionFlag: x.permissionFlag } : {}),
        ...(x.readProjectFile ? { readProjectFile: x.readProjectFile } : {}),
        ...(x.available ? { available: x.available } : {}),
      });
      services.push(rig.svc);
      return rig.svc;
    },
  };
  rig.rebuild();
  return rig;
}

const yamlList = (a: readonly string[]): string => (a.length ? `\n${a.map((x) => `  - ${x}`).join("\n")}` : " []");

export interface SkillSpec {
  id: string;
  version?: string;
  description?: string;
  body?: string;
  dependencies?: string[];
  platforms?: string[];
  capabilities?: string[];
  extra?: string;
}

/** Writes a skill folder (skill.yaml + SKILL.md) under `parent` and returns its path. */
export function writeSkill(parent: string, s: SkillSpec): string {
  const dir = path.join(parent, s.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, "skill.yaml"),
    [`schema: 1`, `name: ${s.id}`, `description: ${s.description ?? `The ${s.id} skill`}`, `version: ${s.version ?? "1.0.0"}`, `author: Test Author`, `platforms:${yamlList(s.platforms ?? ["any"])}`, `capabilities:${yamlList(s.capabilities ?? [])}`, `dependencies:${yamlList(s.dependencies ?? [])}`, s.extra ?? ""].join("\n") + "\n",
  );
  writeFileSync(path.join(dir, "SKILL.md"), s.body ?? `# ${s.id}\nPrefer small functions.\n`);
  return dir;
}

export interface PluginSpec {
  id: string;
  version?: string;
  permissions?: string[];
  commands?: string[];
  tools?: string[];
  code?: string;
  manifest?: Record<string, unknown>;
  main?: string;
}

export const ECHO_PLUGIN = `
export function activate(api) {
  api.registerCommand("greet", (a) => "hello " + a.join(" "));
  api.registerTool("echo", async (args) => "echo:" + String(args.t));
}
`;

/** Writes a plugin folder (plugin.json + main) under `parent`. */
export function writePlugin(parent: string, s: PluginSpec): string {
  const dir = path.join(parent, s.id);
  mkdirSync(dir, { recursive: true });
  const main = s.main ?? "index.mjs";
  const commands = (s.commands ?? ["greet"]).map((n) => ({ name: n, description: `The ${n} command` }));
  const tools = (s.tools ?? ["echo"]).map((n) => ({ name: n, description: `The ${n} tool`, inputSchema: { type: "object", properties: { t: { type: "string" } } } }));
  writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ id: s.id, name: s.id, version: s.version ?? "1.0.0", description: `The ${s.id} plugin`, author: "Test Author", main, apiVersion: "1", permissions: s.permissions ?? [], commands, tools, ...s.manifest }, null, 2));
  writeFileSync(path.join(dir, main), s.code ?? ECHO_PLUGIN);
  return dir;
}

export const YES = (): Promise<boolean> => Promise.resolve(true);
export const NO = (): Promise<boolean> => Promise.resolve(false);
