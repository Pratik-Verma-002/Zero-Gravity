import { access, lstat, mkdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { ExtensionError } from "../errors";
import type { ExtLayout } from "../layout";
import { hashTree, readArchive, readTree, writeTreeAtomic, type TreeFile } from "../safe-fs";
import type { AuditLog, StateStore } from "../state";
import type { HostFacts, Scope } from "../types";
import { builtinSkills } from "./builtin";
import { discoverFolders } from "./skill-discovery";
import { loadSkillDir } from "./skill-loader";
import { renderSkillsContext, validateOptions, type Activation } from "./skill-permissions";
import { SkillRegistry } from "./skill-registry";
import type { BrokenSkill, SkillManifest, SkillRecord, SkillView } from "./skill-types";
import { validateSkillFiles } from "./skill-validator";
import { describeExtensionError } from "../errors";

export interface SkillSettings {
  enabled: boolean;
  maxActive: number;
  maxContextChars: number;
}

export interface SkillManagerDeps {
  layout: ExtLayout;
  state: StateStore;
  audit: AuditLog;
  host: HostFacts;
  projectRoot: () => string | null;
  projectId: () => Promise<string | null>;
  settings: () => SkillSettings;
  /** Agent capabilities usable right now (for compatibility notes). */
  available?: () => ReadonlySet<string> | undefined;
  /** Skills that enabled plugins ship. They are validated like any other skill. */
  extra?: () => Promise<{ records: SkillRecord[]; broken: BrokenSkill[] }>;
}

export interface InstallPlan {
  id: string;
  version: string;
  author: string;
  description: string;
  scope: "user" | "project";
  source: string;
  files: number;
  bytes: number;
  capabilities: string[];
  tools: string[];
  dependencies: string[];
  replaces: { version: string; same: boolean } | null;
  shadowsBuiltin: boolean;
  warnings: string[];
}

export interface Recommendation {
  id: string;
  score: number;
  reasons: string[];
}

export interface ValidationReport {
  ok: boolean;
  manifest: SkillManifest | null;
  errors: string[];
  warnings: string[];
  files: number;
}

const REMOTE = /^(https?:|git[+@:]|ssh:|ftp:|github:|gitlab:|npm:)/i;

export class SkillManager {
  readonly #d: SkillManagerDeps;
  #reg: SkillRegistry | null = null;
  readonly #active = new Map<string, Activation>();

  constructor(deps: SkillManagerDeps) {
    this.#d = deps;
  }

  // ---- discovery ---------------------------------------------------------------------------

  /** Re-read every skill source. Never throws for a bad skill: it is listed as broken instead. */
  async refresh(): Promise<SkillRegistry> {
    const records: SkillRecord[] = [];
    const broken: BrokenSkill[] = [];
    for (const b of builtinSkills()) records.push({ id: b.manifest.name, scope: "builtin", dir: "", manifest: b.manifest, instructions: b.instructions, resources: [], issues: [], hash: null });
    const roots: { scope: Scope; dir: string }[] = [{ scope: "user", dir: this.#d.layout.skillsUser }];
    const pid = await this.#d.projectId();
    if (pid) roots.push({ scope: "project", dir: this.#d.layout.skillsProject(pid) });
    const root = this.#d.projectRoot();
    if (root) roots.push({ scope: "workspace", dir: this.#d.layout.workspaceDir(root, "skills") });
    for (const r of roots) {
      const found = await discoverFolders(r.dir);
      for (const s of found.skipped) broken.push({ scope: r.scope, dir: path.join(r.dir, s.folder), id: null, issues: [{ level: "error", message: `Skipped: ${s.reason}.` }] });
      for (const c of found.candidates) {
        try {
          records.push(await loadSkillDir(c.dir, r.scope, c.folder));
        } catch (err) {
          broken.push({ scope: r.scope, dir: c.dir, id: c.folder, issues: [{ level: "error", message: describeExtensionError(err) }] });
        }
      }
    }
    if (this.#d.extra) {
      const x = await this.#d.extra();
      records.push(...x.records);
      broken.push(...x.broken);
    }
    const state = await this.#d.state.load();
    const wsEnabled = new Set(pid ? (state.workspaceEnabled[pid]?.skills ?? []) : []);
    const available = this.#d.available?.();
    this.#reg = new SkillRegistry({ records, broken, host: this.#d.host, disabled: new Set(state.disabled.skills), workspaceEnabled: wsEnabled, ...(available ? { available } : {}) });
    // anything active that is no longer usable is dropped (a skill removed or disabled in the meantime)
    for (const id of [...this.#active.keys()]) if (!this.#reg.usable(id)) this.#active.delete(id);
    return this.#reg;
  }

  async registry(): Promise<SkillRegistry> {
    return this.#reg ?? this.refresh();
  }

  async list(): Promise<SkillView[]> {
    return (await this.registry()).views();
  }

  async broken(): Promise<BrokenSkill[]> {
    return (await this.registry()).broken;
  }

  async show(id: string): Promise<{ view: SkillView; record: SkillRecord }> {
    const reg = await this.registry();
    const r = reg.get(id);
    if (!r) throw new ExtensionError("not-found", `There is no skill "${id}".`, "See: zg skills list");
    return { view: reg.view(id)!, record: r.record };
  }

  async search(query: string): Promise<SkillView[]> {
    const words = query.toLowerCase().split(/\s+/).filter((w) => w !== "");
    if (words.length === 0) throw new ExtensionError("invalid-state", "Say what to search for, for example: zg skills search android.");
    const reg = await this.registry();
    const scored = reg.views().map((v) => {
      const r = reg.get(v.id)!.record.manifest;
      const hay = [v.id, v.title, v.description, ...r.triggers.keywords, r.author].join(" ").toLowerCase();
      return { v, score: words.reduce((n, w) => n + (hay.includes(w) ? 1 : 0), 0) };
    });
    return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score || a.v.id.localeCompare(b.v.id)).map((s) => s.v);
  }

  // ---- enable / disable --------------------------------------------------------------------

  async setEnabled(id: string, on: boolean): Promise<SkillView> {
    const reg = await this.registry();
    const r = reg.get(id);
    if (!r) throw new ExtensionError("not-found", `There is no skill "${id}".`, "See: zg skills list");
    const pid = await this.#d.projectId();
    if (r.record.scope === "workspace") {
      if (!pid) throw new ExtensionError("invalid-state", "Repository skills belong to a project; run zg inside it.");
      await this.#d.state.update((s) => {
        const e = (s.workspaceEnabled[pid] ??= { skills: [], agents: [] });
        e.skills = on ? [...new Set([...e.skills, id])] : e.skills.filter((x) => x !== id);
      });
    } else {
      await this.#d.state.update((s) => {
        s.disabled.skills = on ? s.disabled.skills.filter((x) => x !== id) : [...new Set([...s.disabled.skills, id])];
      });
    }
    await this.#d.audit.record("user", on ? "skill-enable" : "skill-disable", id);
    if (!on) this.#active.delete(id);
    return (await this.refresh()).view(id)!;
  }

  // ---- validate / install / update / remove -------------------------------------------------

  async #readSource(source: string): Promise<{ files: TreeFile[]; resolved: string }> {
    if (REMOTE.test(source)) throw new ExtensionError("unsupported-source", "Installing from the network is not available in this version.", "Download the skill yourself, check it, and install the local folder or archive: zg skills install <path>");
    const resolved = path.resolve(source);
    let st;
    try {
      st = await lstat(resolved);
    } catch {
      throw new ExtensionError("not-found", `"${source.slice(0, 120)}" does not exist.`);
    }
    if (st.isSymbolicLink()) throw new ExtensionError("unsafe-path", "The source is a symbolic link; give the real path.");
    if (st.isDirectory()) return { files: await readTree(resolved), resolved };
    if (st.isFile()) return { files: await readArchive(resolved), resolved };
    throw new ExtensionError("unsupported-source", "The source must be a folder or an archive.");
  }

  /** Check a skill folder or archive without installing it. */
  async validatePath(source: string): Promise<ValidationReport> {
    let read;
    try {
      read = await this.#readSource(source);
    } catch (err) {
      return { ok: false, manifest: null, errors: [describeExtensionError(err)], warnings: [], files: 0 };
    }
    try {
      const l = validateSkillFiles(read.files.filter((f) => f.rel !== ".zg-install.json"));
      const errors = l.issues.filter((i) => i.level === "error").map((i) => i.message);
      return { ok: errors.length === 0, manifest: l.manifest, errors, warnings: l.issues.filter((i) => i.level === "warning").map((i) => i.message), files: read.files.length };
    } catch (err) {
      return { ok: false, manifest: null, errors: [describeExtensionError(err)], warnings: [], files: read.files.length };
    }
  }

  /** Describe what installing would do. Nothing is written. */
  async planInstall(source: string, scope: "user" | "project" = "user", opts: { update?: boolean } = {}): Promise<{ plan: InstallPlan; files: TreeFile[]; target: string }> {
    const read = await this.#readSource(source);
    const files = read.files.filter((f) => f.rel !== ".zg-install.json");
    const l = validateSkillFiles(files);
    const errs = l.issues.filter((i) => i.level === "error");
    if (errs.length) throw new ExtensionError("invalid-manifest", errs[0]!.message);
    const id = l.manifest.name;
    let target: string;
    if (scope === "project") {
      const pid = await this.#d.projectId();
      if (!pid) throw new ExtensionError("invalid-state", "A project skill needs a project folder; run zg inside it.");
      target = path.join(this.#d.layout.skillsProject(pid), id);
    } else target = path.join(this.#d.layout.skillsUser, id);
    const existing = await lstat(target).then(() => true, () => false);
    let replaces: InstallPlan["replaces"] = null;
    if (existing) {
      if (!opts.update) throw new ExtensionError("duplicate", `A ${scope} skill "${id}" is already installed. It was not changed.`, `To replace it with this version: zg skills install ${source} --update`);
      const old = await loadSkillDir(target, scope).catch(() => null);
      replaces = { version: old?.manifest.version ?? "unknown", same: old?.hash === hashTree(files) };
    } else if (opts.update) throw new ExtensionError("not-found", `No ${scope} skill "${id}" is installed to update.`, "Install it without --update.");
    const reg = await this.registry();
    const bytes = files.reduce((n, f) => n + f.data.length, 0);
    const plan: InstallPlan = {
      id,
      version: l.manifest.version,
      author: l.manifest.author,
      description: l.manifest.description,
      scope,
      source: read.resolved,
      files: files.length,
      bytes,
      capabilities: l.manifest.capabilities,
      tools: l.manifest.tools,
      dependencies: l.manifest.dependencies,
      replaces,
      shadowsBuiltin: reg.get(id)?.record.scope === "builtin",
      warnings: l.issues.filter((i) => i.level === "warning").map((i) => i.message),
    };
    return { plan, files, target };
  }

  /** Install only after `approve` returns true. Skills are data, so nothing is run, but they steer the AI, hence the approval. */
  async install(source: string, o: { scope?: "user" | "project"; update?: boolean; approve: (plan: InstallPlan) => Promise<boolean> }): Promise<InstallPlan> {
    const { plan, files, target } = await this.planInstall(source, o.scope ?? "user", o.update === true ? { update: true } : {});
    if (!(await o.approve(plan))) throw new ExtensionError("not-approved", "Installation was not approved. Nothing was installed.");
    const meta: TreeFile = { rel: ".zg-install.json", data: Buffer.from(JSON.stringify({ source: plan.source, installedAt: new Date().toISOString(), version: plan.version, hash: hashTree(files) }, null, 2)) };
    let backup: string | null = null;
    try {
      if (plan.replaces) {
        backup = path.join(this.#d.layout.stateBackups, `skill-${plan.id}-${Date.now()}`);
        await mkdir(path.dirname(backup), { recursive: true, mode: 0o700 });
        await rename(target, backup);
      }
      await writeTreeAtomic([...files, meta], target, this.#d.layout.staging);
    } catch (err) {
      if (backup) await rename(backup, target).catch(() => undefined); // put the old version back
      throw err instanceof ExtensionError ? err : new ExtensionError("install-failed", "The skill could not be installed. Nothing was changed.");
    }
    await this.#d.audit.record("user", plan.replaces ? "skill-update" : "skill-install", `${plan.id}@${plan.version} (${plan.scope}) from ${plan.source}`);
    await this.refresh();
    return plan;
  }

  /** Re-install a skill from the place it was installed from (it must still exist), after approval. */
  async update(id: string, approve: (plan: InstallPlan) => Promise<boolean>): Promise<InstallPlan> {
    const reg = await this.registry();
    const r = reg.get(id);
    if (!r || (r.record.scope !== "user" && r.record.scope !== "project")) throw new ExtensionError("not-found", `"${id}" is not an installed user or project skill.`, r?.record.scope === "builtin" ? "Built-in skills update with zg itself." : undefined);
    let src: string;
    try {
      src = (JSON.parse(await readFile(path.join(r.record.dir, ".zg-install.json"), "utf8")) as { source: string }).source;
    } catch {
      throw new ExtensionError("not-found", `zg does not know where "${id}" came from.`, "Install the new version with: zg skills install <path> --update");
    }
    return this.install(src, { scope: r.record.scope, update: true, approve });
  }

  async remove(id: string): Promise<void> {
    const reg = await this.registry();
    const r = reg.get(id);
    if (!r) throw new ExtensionError("not-found", `There is no skill "${id}".`);
    if (r.record.scope === "builtin") throw new ExtensionError("invalid-state", `"${id}" is built in and cannot be removed.`, `Turn it off instead: zg skills disable ${id}`);
    if (r.record.scope === "workspace") throw new ExtensionError("invalid-state", `"${id}" lives in your repository (${r.record.dir}). zg does not delete repository files.`, `Delete the folder yourself, or: zg skills disable ${id}`);
    const roots = [this.#d.layout.skillsUser, (await this.#d.projectId().then((p) => (p ? this.#d.layout.skillsProject(p) : null))) ?? ""];
    // compare resolved paths; Windows file names are not case-sensitive
    const norm = (v: string): string => (process.platform === "win32" ? path.resolve(v).toLowerCase() : path.resolve(v));
    if (!roots.some((x) => x !== "" && norm(path.dirname(r.record.dir)) === norm(x))) throw new ExtensionError("unsafe-path", "That skill is not inside zg's skill folders, so zg will not delete it.");
    await rm(r.record.dir, { recursive: true, force: true });
    this.#active.delete(id);
    await this.#d.audit.record("user", "skill-remove", `${id} (${r.record.scope})`);
    await this.refresh();
  }

  /** Copy a built-in skill into the user's folder so it can be edited. The copy then replaces the built-in one. */
  async customize(id: string): Promise<string> {
    const reg = await this.registry();
    const r = reg.get(id);
    if (!r || r.record.scope !== "builtin") throw new ExtensionError("not-found", `"${id}" is not a built-in skill.`);
    const target = path.join(this.#d.layout.skillsUser, id);
    if (await lstat(target).then(() => true, () => false)) throw new ExtensionError("duplicate", `You already have a user skill "${id}". It was not changed.`);
    const m = { ...r.record.manifest, author: `${r.record.manifest.author} (customized)` };
    const manifest = Object.entries(m).filter(([, v]) => !(Array.isArray(v) && v.length === 0) && !(typeof v === "object" && v !== null && !Array.isArray(v) && Object.keys(v).length === 0));
    const json = JSON.stringify(Object.fromEntries(manifest), null, 2);
    await writeTreeAtomic([{ rel: "skill.json", data: Buffer.from(`${json}\n`) }, { rel: "SKILL.md", data: Buffer.from(`${r.record.instructions}\n`) }], target, this.#d.layout.staging);
    await this.#d.audit.record("user", "skill-customize", id);
    await this.refresh();
    return target;
  }

  // ---- activation (this session only) -------------------------------------------------------

  active(): { record: SkillRecord; activation: Activation }[] {
    return [...this.#active.values()].flatMap((a) => {
      const rec = this.#reg?.get(a.id)?.record;
      return rec ? [{ record: rec, activation: a }] : [];
    });
  }

  /** Switch a skill on for this session. Its dependencies come with it. Nothing is activated unless the user asks. */
  async activate(id: string, o: { reason?: string; options?: Record<string, string> } = {}): Promise<Activation[]> {
    const st = this.#d.settings();
    if (!st.enabled) throw new ExtensionError("disabled", "Skills are turned off.", "Turn them on with: zg config set extensions.skills.enabled true");
    const reg = await this.refresh();
    const r = reg.get(id);
    if (!r) throw new ExtensionError("not-found", `There is no skill "${id}".`, "See: /skills list");
    if (!r.enabled) throw new ExtensionError("disabled", `"${id}" is disabled.`, `Enable it first: zg skills enable ${id}`);
    if (r.problems.length) throw new ExtensionError("incompatible", `"${id}" cannot be used here: ${r.problems.join("; ")}.`);
    const chain = reg.closure(id);
    const needed = chain.filter((x) => !this.#active.has(x));
    if (this.#active.size + needed.length > st.maxActive) throw new ExtensionError("limit-reached", `At most ${st.maxActive} skills can be active at once (${[...this.#active.keys()].join(", ") || "none"} are).`, "Deactivate one with /skills deactivate <id>, or raise extensions.skills.maxActive.");
    let options: Record<string, string | number | boolean>;
    try {
      options = validateOptions(r.record.manifest, o.options ?? {});
    } catch (err) {
      throw new ExtensionError("invalid-manifest", err instanceof Error ? err.message : "Invalid setting.");
    }
    const out: Activation[] = [];
    for (const x of chain) {
      if (this.#active.has(x)) {
        if (x === id) this.#active.set(x, { ...this.#active.get(x)!, via: "requested", reason: o.reason ?? this.#active.get(x)!.reason, options });
        continue;
      }
      const a: Activation = x === id ? { id: x, via: "requested", reason: o.reason ?? "you asked for it", options } : { id: x, via: "dependency", reason: `needed by ${id}`, options: validateOptions(reg.get(x)!.record.manifest, {}) };
      this.#active.set(x, a);
      out.push(a);
    }
    const ctx = renderSkillsContext(this.active(), st.maxContextChars);
    if (ctx.length > st.maxContextChars + 2000) {
      for (const a of out) this.#active.delete(a.id);
      throw new ExtensionError("limit-reached", "The active skills together are too long for the guidance limit.");
    }
    await this.#d.audit.record("user", "skill-activate", `${id}${o.reason ? ` (${o.reason.slice(0, 60)})` : ""}`);
    return out;
  }

  /** Switch a skill off. Dependencies that nothing else needs are switched off too. */
  async deactivate(id: string): Promise<string[]> {
    const a = this.#active.get(id);
    if (!a) throw new ExtensionError("not-found", `"${id}" is not active.`, "See: /skills");
    this.#active.delete(id);
    const removed = [id];
    for (let changed = true; changed; ) {
      changed = false;
      for (const x of this.#active.values()) {
        if (x.via !== "dependency") continue;
        const needed = [...this.#active.keys()].some((k) => k !== x.id && this.#reg?.get(k)?.record.manifest.dependencies.some((d) => d.split("@")[0] === x.id));
        if (!needed) {
          this.#active.delete(x.id);
          removed.push(x.id);
          changed = true;
        }
      }
    }
    await this.#d.audit.record("user", "skill-deactivate", removed.join(","));
    return removed;
  }

  deactivateAll(): void {
    this.#active.clear();
  }

  /** The text to add to the AI's instructions (empty when nothing is active). */
  context(): string {
    return renderSkillsContext(this.active(), this.#d.settings().maxContextChars);
  }

  /** Guidance text for skills an agent lists (not session activation). Unusable skills are reported in `missing`. */
  async contextFor(ids: readonly string[]): Promise<{ text: string; missing: string[] }> {
    const reg = await this.registry();
    const st = this.#d.settings();
    const missing: string[] = [];
    const chosen: { record: SkillRecord; activation: Activation }[] = [];
    const seen = new Set<string>();
    for (const id of ids) {
      if (!st.enabled || !reg.usable(id)) {
        missing.push(id);
        continue;
      }
      for (const x of reg.closure(id)) {
        if (seen.has(x)) continue;
        seen.add(x);
        const r = reg.get(x)!.record;
        chosen.push({ record: r, activation: { id: x, via: x === id ? "requested" : "dependency", reason: "listed by the selected agent", options: validateOptions(r.manifest, {}) } });
      }
    }
    return { text: renderSkillsContext(chosen, st.maxContextChars), missing };
  }

  // ---- recommendations ---------------------------------------------------------------------

  /** Suggest skills for the project and request. Suggestions are never activated by themselves. */
  async recommend(input: { text?: string; limit?: number } = {}): Promise<Recommendation[]> {
    const reg = await this.registry();
    const root = this.#d.projectRoot();
    const text = (input.text ?? "").toLowerCase();
    const out: Recommendation[] = [];
    for (const id of reg.ids()) {
      if (this.#active.has(id) || !reg.usable(id)) continue;
      const t = reg.get(id)!.record.manifest.triggers;
      const reasons: string[] = [];
      let score = 0;
      for (const f of t.files) {
        if (root && !f.includes("/") && !f.includes("\\") && !f.includes("..") && (await access(path.join(root, f)).then(() => true, () => false))) {
          score += 3;
          reasons.push(`the project has ${f}`);
        }
      }
      for (const k of t.keywords) {
        if (text !== "" && new RegExp(`(^|[^a-z0-9])${k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(text)) {
          score += 2;
          reasons.push(`your request mentions "${k}"`);
        }
      }
      if (score > 0) out.push({ id, score, reasons });
    }
    return out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, input.limit ?? 5);
  }
}
