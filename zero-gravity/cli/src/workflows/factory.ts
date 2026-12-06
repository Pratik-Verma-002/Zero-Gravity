import type { Config } from "../config/schema";
import { policyFromSettings } from "../context/context-policy";
import type { FilesystemManager } from "../filesystem/filesystem-manager";
import type { GitManager } from "../git/git-manager";
import { CodeIntel } from "../intelligence/code-intel";
import { LspManager } from "../lsp/manager";
import type { OsFamily } from "../platform/detect";
import type { ChatBackend } from "../providers/backend";
import { AdvancedService } from "./service";

export interface AdvancedFactoryInput {
  fs: FilesystemManager;
  dataDir: string;
  os: OsFamily;
  env: Readonly<Record<string, string | undefined>>;
  /** Read each time, so `zg config set` takes effect without restarting chat. */
  config: () => Pick<Config, "advanced" | "filesystem" | "network" | "context">;
  backend: () => ChatBackend | null;
  git: () => GitManager | null;
  width?: () => number;
}

/** Builds the advanced-coding service for one project. Nothing is started: language servers launch only when a command needs one. */
export async function createAdvancedService(i: AdvancedFactoryInput): Promise<AdvancedService> {
  const intel = await CodeIntel.open({ root: i.fs.root, dataDir: i.dataDir, os: i.os, advanced: () => i.config().advanced, filesystem: () => i.config().filesystem });
  const lsp = new LspManager({ intel, env: i.env, windows: i.os === "windows", settings: () => i.config().advanced });
  return new AdvancedService({ intel, lsp, fs: i.fs, git: i.git, ai: { backend: i.backend, network: () => i.config().network, policy: () => policyFromSettings(i.config().context) }, ...(i.width ? { width: i.width } : {}) });
}
