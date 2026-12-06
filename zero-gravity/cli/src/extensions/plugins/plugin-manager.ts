import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { looksLikeSecretKey, looksLikeSecretValue, redactSecrets } from "../../utils/redact";
import { buildChildEnv } from "../../mcp/transport";
import type { McpServerConfig } from "../../config/schema";
import { describeExtensionError, ExtensionError } from "../errors";
import type { ExtLayout } from "../layout";
import { hashTree, readArchive, readTree, writeTreeAtomic, type TreeFile } from "../safe-fs";
import type { AuditLog } from "../state";
import { satisfies, type HostFacts } from "../types";
import { assessIsolation, newPermissions, PERMISSION_TEXT, requestedPermissions } from "./plugin-permissions";
import { PLUGIN_HOST_SOURCE, HOST_VERSION } from "./plugin-host-source";
import { PluginRuntime } from "./plugin-lifecycle";
import { PluginRegistry, type PluginEntry } from "./plugin-registry";
import { validatePluginFiles } from "./plugin-validator";
import type { IsolationReport, PluginManifest, PluginPermission, PluginRecord, PluginView } from "./plugin-types";

export interface PluginSettings {
  enabled: boolean;
  startTimeoutSeconds: number;
  callTimeoutSeconds: number;
  maxResultBytes: number;
}

export interface PluginManagerDeps {
  layout: ExtLayout;
  audit: AuditLog;
  host: HostFacts & { windows: boolean };
  env: Readonly<Record<string, string | undefined>>;
  settings: () => PluginSettings;
  zgVersion: string;
  /** Node.js flag that turns the permission model on, or null. Injectable for tests. */
  permissionFlag?: () => string | null;
  nodePath?: string;
  /** Read a project file for plugins that hold project-read. Must apply zg's file protections. */
  readProjectFile?: (relativePath: string) => Promise<string>;
}

export interface PluginInstallPlan {
  id: string;
  name: string;
  version: string;
  author: string;
  publisher: string | null;
  source: string;
  files: number;
  bytes: number;
  hash: string;
  permissions: PluginPermission[];
  commands: string[];
  tools: string[];
  ships: string[];
  replaces: string | null;
  warnings: string[];
}

export interface TrustStatement {
  id: string;
  version: string;
  publisher: string | null;
  source: string;
  permissions: { name: PluginPermission; summary: string; enforcement: string }[];
  newPermissions: PluginPermission[];
  isolation: IsolationReport;
}

const REMOTE = /^(https?:|git[+@:]|ssh:|ftp:|github:|gitlab:|npm:)/i;

export function detectPermissionFlag(): string | null {
  const f = process.allowedNodeEnvironmentFlags;
  if (f.has("--permission")) return "--permission";
  if (f.has("--experimental-permission")) return "--experimental-permission";
  return null;
}

export class PluginManager {
  readonly #d: PluginManagerDeps;
  readonly registry: PluginRegistry;
  readonly #runtimes = new Map<string, PluginRuntime>();
  #hostFile: string | null = null;

  constructor(deps: PluginManagerDeps) {
    this.#d = deps;
    this.registry = new PluginRegistry(deps.layout);
  }

  isolation(): IsolationReport {
    return assessIsolation((this.#d.permissionFlag ?? detectPermissionFlag)());
  }

  // ---- queries -----------------------------------------------------------------------------

  #view(e: PluginEntry): PluginView {
    const rt = this.#runtimes.get(e.id);
    const m = e.manifest;
    const r = e.record;
    const state = e.problems.length && !m ? "broken" : rt && rt.state !== "enabled" ? rt.state : r?.enabled ? "enabled" : "disabled";
    return {
      id: e.id,
      name: m?.name ?? e.id,
      version: m?.version ?? r?.pluginVersion ?? "?",
      description: m?.description ?? "",
      author: m?.author ?? "?",
      publisher: r?.publisher ?? m?.publisher ?? null,
      state: e.problems.length && r?.enabled ? "broken" : state,
      enabled: r?.enabled === true,
      trusted: r?.trusted === true,
      requested: m ? requestedPermissions(m) : [],
      granted: r?.granted ?? [],
      commands: m?.commands.map((c) => c.name) ?? [],
      tools: m?.tools.map((t) => t.name) ?? [],
      lastError: rt?.lastError ?? null,
      problems: e.problems,
    };
  }

  async list(): Promise<PluginView[]> {
    return (await this.registry.scan()).map((e) => this.#view(e));
  }

  async inspect(id: string): Promise<{ view: PluginView; entry: PluginEntry; isolation: IsolationReport; pid: number | null }> {
    const e = await this.registry.entry(id);
    if (!e.record && !e.manifest) throw new ExtensionError("not-found", `There is no plugin "${id}".`, "See: zg plugins list");
    return { view: this.#view(e), entry: e, isolation: this.isolation(), pid: this.#runtimes.get(id)?.pid ?? null };
  }

  // ---- install -----------------------------------------------------------------------------

  async #read(source: string): Promise<{ files: TreeFile[]; resolved: string; kind: "directory" | "archive" }> {
    if (REMOTE.test(source)) throw new ExtensionError("unsupported-source", "Installing plugins from the network is not available in this version.", "Download the plugin yourself, read its code, and install the local folder or archive: zg plugins install <path>");
    const resolved = path.resolve(source);
    let st;
    try {
      st = await lstat(resolved);
    } catch {
      throw new ExtensionError("not-found", `"${source.slice(0, 120)}" does not exist.`);
    }
    if (st.isSymbolicLink()) throw new ExtensionError("unsafe-path", "The source is a symbolic link; give the real path.");
    if (st.isDirectory()) return { files: await readTree(resolved), resolved, kind: "directory" };
    if (st.isFile()) return { files: await readArchive(resolved), resolved, kind: "archive" };
    throw new ExtensionError("unsupported-source", "The source must be a folder or an archive.");
  }

  async validatePath(source: string): Promise<{ ok: boolean; manifest: PluginManifest | null; errors: string[]; warnings: string[]; files: number }> {
    try {
      const r = await this.#read(source);
      const v = validatePluginFiles(r.files);
      return { ok: true, manifest: v.manifest, errors: [], warnings: v.warnings, files: r.files.length };
    } catch (err) {
      return { ok: false, manifest: null, errors: [describeExtensionError(err)], warnings: [], files: 0 };
    }
  }

  async planInstall(source: string, opts: { update?: boolean } = {}): Promise<{ plan: PluginInstallPlan; files: TreeFile[]; kind: "directory" | "archive" }> {
    const r = await this.#read(source);
    const v = validatePluginFiles(r.files);
    const m = v.manifest;
    const existing = await this.registry.readRecord(m.id);
    const dirExists = await lstat(this.registry.dirOf(m.id)).then(() => true, () => false);
    if ((existing || dirExists) && !opts.update) throw new ExtensionError("duplicate", `A plugin "${m.id}" is already installed. It was not changed.`, `To replace it with this version: zg plugins install ${source} --update`);
    if (!existing && !dirExists && opts.update) throw new ExtensionError("not-found", `No plugin "${m.id}" is installed to update.`);
    const plan: PluginInstallPlan = {
      id: m.id,
      name: m.name,
      version: m.version,
      author: m.author,
      publisher: m.publisher ?? null,
      source: r.resolved,
      files: r.files.length,
      bytes: r.files.reduce((n, f) => n + f.data.length, 0),
      hash: hashTree(r.files),
      permissions: requestedPermissions(m),
      commands: m.commands.map((c) => c.name),
      tools: m.tools.map((t) => t.name),
      ships: [...(m.skills ? ["skills"] : []), ...(m.agents ? ["custom agents"] : [])],
      replaces: existing?.pluginVersion ?? null,
      warnings: v.warnings,
    };
    return { plan, files: r.files, kind: r.kind };
  }

  /** Copies the plugin into zg's folder. Nothing is run and no install script exists. It is installed DISABLED. */
  async install(source: string, o: { update?: boolean; approve: (plan: PluginInstallPlan) => Promise<boolean> }): Promise<PluginInstallPlan> {
    const { plan, files, kind } = await this.planInstall(source, o.update === true ? { update: true } : {});
    if (!(await o.approve(plan))) throw new ExtensionError("not-approved", "Installation was not approved. Nothing was installed.");
    const dest = this.registry.dirOf(plan.id);
    const old = await this.registry.readRecord(plan.id);
    let backup: string | null = null;
    try {
      await this.#runtimes.get(plan.id)?.stop();
      if (await lstat(dest).then(() => true, () => false)) {
        backup = path.join(this.#d.layout.stateBackups, `plugin-${plan.id}-${Date.now()}`);
        await mkdir(path.dirname(backup), { recursive: true, mode: 0o700 });
        await rename(dest, backup);
      }
      await writeTreeAtomic(files, dest, this.#d.layout.staging);
      const rec: PluginRecord = { version: 1, id: plan.id, pluginVersion: plan.version, enabled: false, trusted: false, granted: [], config: old?.config ?? {}, source: { kind, path: plan.source }, installedAt: new Date().toISOString(), hash: plan.hash, publisher: plan.publisher };
      await this.registry.writeRecord(rec);
    } catch (err) {
      if (backup) {
        await rm(dest, { recursive: true, force: true });
        await rename(backup, dest).catch(() => undefined);
      }
      throw err instanceof ExtensionError ? err : new ExtensionError("install-failed", "The plugin could not be installed. Nothing was changed.");
    }
    await this.#d.audit.record("user", plan.replaces ? "plugin-update" : "plugin-install", `${plan.id}@${plan.version} hash ${plan.hash.slice(0, 12)} from ${plan.source}`);
    return plan;
  }

  async update(id: string, approve: (plan: PluginInstallPlan) => Promise<boolean>): Promise<PluginInstallPlan> {
    const rec = await this.registry.readRecord(id);
    if (!rec) throw new ExtensionError("not-found", `There is no plugin "${id}".`);
    return this.install(rec.source.path, { update: true, approve });
  }

  // ---- enable / disable / remove -------------------------------------------------------------

  async trustStatement(id: string): Promise<TrustStatement> {
    const e = await this.registry.entry(id);
    if (!e.record || !e.manifest) throw new ExtensionError("not-found", `There is no usable plugin "${id}".`, e.problems[0]);
    const req = requestedPermissions(e.manifest);
    return { id, version: e.manifest.version, publisher: e.record.publisher, source: e.record.source.path, permissions: req.map((p) => ({ name: p, ...PERMISSION_TEXT[p] })), newPermissions: newPermissions(req, e.record.granted), isolation: this.isolation() };
  }

  /** Turn a plugin on. The user must accept the trust statement (isolation level, permissions, source) first. */
  async enable(id: string, approve: (t: TrustStatement) => Promise<boolean>): Promise<PluginView> {
    if (!this.#d.settings().enabled) throw new ExtensionError("disabled", "Plugins are turned off.", "Turn them on with: zg config set extensions.plugins.enabled true");
    const e = await this.registry.entry(id);
    if (!e.record || !e.manifest) throw new ExtensionError("not-found", `There is no usable plugin "${id}".`, e.problems[0]);
    if (e.problems.length) throw new ExtensionError("invalid-state", `Plugin "${id}" cannot be enabled: ${e.problems.join("; ")}.`, "Reinstall it: zg plugins install <path> --update");
    for (const dep of e.manifest.dependencies) {
      const [did, range] = dep.includes("@") ? [dep.split("@")[0]!, dep.split("@")[1]!] : [dep, "*"];
      const d = await this.registry.entry(did);
      if (!d.record?.enabled || !d.manifest) throw new ExtensionError("missing-dependency", `Plugin "${id}" needs the plugin "${did}" to be installed and enabled.`);
      if (satisfies(d.manifest.version, range) === false) throw new ExtensionError("missing-dependency", `Plugin "${id}" needs "${did}" ${range}, but ${d.manifest.version} is installed.`);
    }
    const st = await this.trustStatement(id);
    if (!(await approve(st))) throw new ExtensionError("not-approved", "Not approved. The plugin stays disabled.");
    await this.registry.writeRecord({ ...e.record, enabled: true, trusted: true, granted: requestedPermissions(e.manifest) });
    this.#runtimes.delete(id);
    await this.#d.audit.record("user", "plugin-enable", `${id}@${e.manifest.version} granted ${requestedPermissions(e.manifest).join(",") || "nothing"} isolation ${st.isolation.level}`);
    return (await this.inspect(id)).view;
  }

  async disable(id: string): Promise<PluginView> {
    const rec = await this.registry.readRecord(id);
    if (!rec) throw new ExtensionError("not-found", `There is no plugin "${id}".`);
    await this.#runtimes.get(id)?.stop();
    this.#runtimes.delete(id);
    await this.registry.writeRecord({ ...rec, enabled: false, trusted: false, granted: [] });
    await this.#d.audit.record("user", "plugin-disable", id);
    return (await this.inspect(id)).view;
  }

  async remove(id: string): Promise<void> {
    const e = await this.registry.entry(id);
    if (!e.record && !e.manifest && !(await lstat(e.dir).then(() => true, () => false))) throw new ExtensionError("not-found", `There is no plugin "${id}".`);
    await this.#runtimes.get(id)?.stop();
    this.#runtimes.delete(id);
    await rm(e.dir, { recursive: true, force: true });
    await this.registry.deleteRecord(id);
    await this.#d.audit.record("user", "plugin-remove", id);
  }

  async restart(id: string): Promise<void> {
    const rt = this.#runtimes.get(id);
    await rt?.stop();
    this.#runtimes.delete(id);
  }

  /** Save a value for an option the plugin declared. Values that look like credentials are refused. */
  async setConfig(id: string, key: string, raw: string): Promise<void> {
    const e = await this.registry.entry(id);
    if (!e.record || !e.manifest) throw new ExtensionError("not-found", `There is no usable plugin "${id}".`);
    const spec = e.manifest.config[key];
    if (!spec) throw new ExtensionError("invalid-state", `Plugin "${id}" has no option "${key}". Options: ${Object.keys(e.manifest.config).join(", ") || "none"}.`);
    if (looksLikeSecretKey(key) || looksLikeSecretValue(raw)) throw new ExtensionError("invalid-state", "That looks like a credential. Plugins do not get credentials from zg's settings.", "Do not store secrets in plugin options.");
    let v: string | number | boolean = raw.slice(0, 200);
    if (spec.type === "number") {
      v = Number(raw);
      if (!Number.isFinite(v)) throw new ExtensionError("invalid-state", `"${key}" must be a number.`);
    } else if (spec.type === "boolean") {
      if (raw !== "true" && raw !== "false") throw new ExtensionError("invalid-state", `"${key}" must be true or false.`);
      v = raw === "true";
    }
    await this.registry.writeRecord({ ...e.record, config: { ...e.record.config, [key]: v } });
    await this.#runtimes.get(id)?.stop();
    this.#runtimes.delete(id);
    await this.#d.audit.record("user", "plugin-config", `${id}.${key}`);
  }

  // ---- running -----------------------------------------------------------------------------

  async #hostFilePath(): Promise<string> {
    if (this.#hostFile) return this.#hostFile;
    const file = path.join(this.#d.layout.join("extension-state", "plugin-host"), `plugin-host-v${HOST_VERSION}.mjs`);
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const cur = await readFile(file, "utf8").catch(() => null);
    if (cur !== PLUGIN_HOST_SOURCE) await writeFile(file, PLUGIN_HOST_SOURCE, { mode: 0o600 });
    this.#hostFile = file;
    return file;
  }

  async #usable(id: string): Promise<{ entry: PluginEntry; record: PluginRecord; manifest: PluginManifest }> {
    const st = this.#d.settings();
    if (!st.enabled) throw new ExtensionError("disabled", "Plugins are turned off.", "Turn them on with: zg config set extensions.plugins.enabled true");
    const entry = await this.registry.entry(id);
    const { record, manifest } = entry;
    if (!record || !manifest) throw new ExtensionError("not-found", `There is no usable plugin "${id}".`);
    if (!record.enabled || !record.trusted) throw new ExtensionError("disabled", `Plugin "${id}" is not enabled.`, `Enable it: zg plugins enable ${id}`);
    if (entry.problems.length) throw new ExtensionError("invalid-state", `Plugin "${id}" will not run: ${entry.problems.join("; ")}.`);
    return { entry, record, manifest };
  }

  async #runtime(id: string, record: PluginRecord, manifest: PluginManifest): Promise<PluginRuntime> {
    let rt = this.#runtimes.get(id);
    if (!rt) {
      const hostFile = await this.#hostFilePath();
      const st = this.#d.settings();
      const config: Record<string, string | number | boolean> = {};
      for (const [k, spec] of Object.entries(manifest.config)) if (spec.default !== undefined) config[k] = spec.default;
      Object.assign(config, record.config);
      const env = buildChildEnv({ env: {} } as unknown as McpServerConfig, { env: this.#d.env, windows: this.#d.host.windows, termux: this.#d.host.termux });
      rt = new PluginRuntime(() => ({
        nodePath: this.#d.nodePath ?? process.execPath,
        hostFile,
        pluginDir: this.registry.dirOf(id),
        main: manifest.main,
        permissionFlag: (this.#d.permissionFlag ?? detectPermissionFlag)(),
        env,
        init: { pluginId: id, permissions: record.granted, config, declaredTools: manifest.tools.map((t) => t.name), declaredCommands: manifest.commands.map((c) => c.name) },
        startTimeoutMs: st.startTimeoutSeconds * 1000,
        callTimeoutMs: st.callTimeoutSeconds * 1000,
        maxMessageBytes: st.maxResultBytes + 4096,
        onHost: (method, params) => this.#onHost(id, record, method, params),
      }));
      this.#runtimes.set(id, rt);
    }
    return rt;
  }

  async #onHost(id: string, record: PluginRecord, method: string, params: unknown): Promise<unknown> {
    const p = (params ?? {}) as { level?: string; message?: string; path?: string };
    if (method === "log") {
      await this.#d.audit.record(`plugin:${id}`, `log-${String(p.level ?? "info").slice(0, 6)}`, String(p.message ?? ""));
      return null;
    }
    if (method === "readProjectFile") {
      if (!record.granted.includes("project-read")) {
        await this.#d.audit.record(`plugin:${id}`, "denied", "readProjectFile without permission");
        throw new Error("This plugin has not been granted the project-read permission.");
      }
      if (!this.#d.readProjectFile) throw new Error("Reading project files is not available here.");
      const rel = String(p.path ?? "");
      await this.#d.audit.record(`plugin:${id}`, "read-file", rel);
      return (await this.#d.readProjectFile(rel)).slice(0, 256 * 1024);
    }
    throw new Error("Unknown request.");
  }

  async #invoke(id: string, type: "call-tool" | "run-command", name: string, args: unknown, signal?: AbortSignal): Promise<string> {
    const { record, manifest } = await this.#usable(id);
    const declared = type === "call-tool" ? manifest.tools.map((t) => t.name) : manifest.commands.map((c) => c.name);
    if (!declared.includes(name)) throw new ExtensionError("not-found", `Plugin "${id}" has no ${type === "call-tool" ? "tool" : "command"} "${name.slice(0, 40)}".`);
    const rt = await this.#runtime(id, record, manifest);
    try {
      const proc = await rt.ensure();
      await this.#d.audit.record(`plugin:${id}`, type === "call-tool" ? "tool" : "command", name);
      const res = await proc.call(type, name, args, signal);
      const max = this.#d.settings().maxResultBytes;
      return redactSecrets(res.text.length > max ? `${res.text.slice(0, max)}\n[output was cut to the size limit]` : res.text);
    } catch (err) {
      rt.noteFailure(err);
      await this.#d.audit.record(`plugin:${id}`, "failed", describeExtensionError(err));
      throw err instanceof ExtensionError ? err : new ExtensionError("plugin-failed", "The plugin failed.");
    }
  }

  runCommand(id: string, name: string, args: string[], signal?: AbortSignal): Promise<string> {
    return this.#invoke(id, "run-command", name, args.slice(0, 20).map((a) => a.slice(0, 500)), signal);
  }

  callTool(id: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    return this.#invoke(id, "call-tool", tool, args, signal);
  }

  /** Commands of every enabled plugin, for listing in the chat. */
  async commands(): Promise<{ plugin: string; name: string; description: string; usage: string | null }[]> {
    const out: { plugin: string; name: string; description: string; usage: string | null }[] = [];
    for (const e of await this.registry.scan()) if (e.record?.enabled && e.manifest && e.problems.length === 0) for (const c of e.manifest.commands) out.push({ plugin: e.id, name: c.name, description: c.description, usage: c.usage ?? null });
    return out;
  }

  /** Enabled, intact plugins with their tool declarations (the agent's tool source reads this). */
  async enabledTools(): Promise<{ plugin: string; manifest: PluginManifest }[]> {
    if (!this.#d.settings().enabled) return [];
    const out: { plugin: string; manifest: PluginManifest }[] = [];
    for (const e of await this.registry.scan()) if (e.record?.enabled && e.record.trusted && e.manifest && e.problems.length === 0 && e.manifest.tools.length) out.push({ plugin: e.id, manifest: e.manifest });
    return out;
  }

  /** Skill and agent folders that enabled plugins ship. */
  async contributions(): Promise<{ plugin: string; skills: string | null; agents: string | null }[]> {
    if (!this.#d.settings().enabled) return [];
    const out: { plugin: string; skills: string | null; agents: string | null }[] = [];
    for (const e of await this.registry.scan()) {
      if (!e.record?.enabled || !e.record.trusted || !e.manifest || e.problems.length) continue;
      if (!e.manifest.skills && !e.manifest.agents) continue;
      out.push({ plugin: e.id, skills: e.manifest.skills ? path.join(e.dir, ...e.manifest.skills.split("/")) : null, agents: e.manifest.agents ? path.join(e.dir, ...e.manifest.agents.split("/")) : null });
    }
    return out;
  }

  async doctor(): Promise<{ ok: boolean; lines: string[] }> {
    const lines: string[] = [];
    let ok = true;
    const iso = this.isolation();
    lines.push(`Isolation: ${iso.level === "process-and-permission-model" ? "separate process + Node.js permission model" : "separate process only (NO permission model in this Node.js)"}`);
    if (iso.level === "process-only") ok = false;
    for (const e of await this.registry.scan()) {
      lines.push(`${e.problems.length ? "!" : "-"} ${e.id}: ${e.problems.length ? e.problems.join("; ") : e.record?.enabled ? "enabled, files intact" : "installed, disabled"}`);
      if (e.problems.length) ok = false;
    }
    if (lines.length === 1) lines.push("- no plugins installed");
    return { ok, lines };
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.#runtimes.values()].map((r) => r.stop().catch(() => undefined)));
    this.#runtimes.clear();
  }
}
