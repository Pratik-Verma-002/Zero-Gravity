import type { OsFamily } from "../platform/detect";
import { pathApiFor } from "../platform/paths";

/** Where extensions live. Pure: tests can ask for Windows, macOS or Termux layouts. Everything is under the zg data folder. */
export class ExtLayout {
  readonly dataDir: string;
  readonly #p: typeof import("node:path").posix;
  constructor(dataDir: string, os: OsFamily) {
    this.dataDir = dataDir;
    this.#p = pathApiFor(os);
  }
  join(...parts: string[]): string {
    return this.#p.join(this.dataDir, ...parts);
  }
  get skillsUser(): string {
    return this.join("skills", "user");
  }
  skillsProject(projectId: string): string {
    return this.join("skills", "projects", projectId);
  }
  /** Skills that sit inside a repository. They are untrusted until the user enables them. */
  workspaceDir(projectRoot: string, kind: "skills" | "agents"): string {
    return this.#p.join(projectRoot, ".zg", kind);
  }
  get agentsUser(): string {
    return this.join("agents", "custom");
  }
  agentsProject(projectId: string): string {
    return this.join("agents", "projects", projectId);
  }
  get pluginsDir(): string {
    return this.join("plugins", "installed");
  }
  pluginDir(id: string): string {
    return this.#p.join(this.pluginsDir, id);
  }
  pluginMeta(id: string): string {
    return this.join("plugins", "metadata", `${id}.json`);
  }
  get pluginMetaDir(): string {
    return this.join("plugins", "metadata");
  }
  get stateFile(): string {
    return this.join("extension-state", "state.json");
  }
  get stateBackups(): string {
    return this.join("extension-state", "backups");
  }
  get auditLog(): string {
    return this.join("extension-state", "audit.log");
  }
  get staging(): string {
    return this.join("extension-state", "staging");
  }
}
