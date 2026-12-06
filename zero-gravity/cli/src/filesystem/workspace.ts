import path from "node:path";
import type { ApprovalMode, FilesystemSettings } from "../config/schema";
import { FilesystemManager } from "./filesystem-manager";
import { FsError } from "./filesystem-errors";
import { findProjectRoot } from "./project-scanner";

export interface WorkspaceInput {
  /** The folder zg was started in. */
  cwd: string;
  homedir: string;
  /** The zg data folder (backups live below it). */
  dataDir: string;
}

export interface Workspace {
  manager: FilesystemManager | null;
  /** The root zg chose (even when it could not be opened), for messages. */
  root: string;
  /** True when found by looking for project markers, false when configured or just the start folder. */
  detected: boolean;
  explicit: boolean;
  /** Why file access is off, when manager is null. */
  problem: string | null;
}

/**
 * Choose and open the one workspace zg may work in: the configured `filesystem.projectRoot`, otherwise
 * the project containing the folder zg was started in. The home directory and the filesystem root are
 * never chosen automatically, so zg cannot end up scanning a whole device by accident.
 */
export async function openWorkspace(input: WorkspaceInput, settings: () => FilesystemSettings, approvalMode: () => ApprovalMode, now?: () => Date): Promise<Workspace> {
  const configured = settings().projectRoot;
  const explicit = configured !== null;
  let root: string;
  let detected = false;
  if (explicit) root = path.resolve(input.cwd, configured);
  else {
    const found = await findProjectRoot(input.cwd, input.homedir);
    root = found.root;
    detected = found.detected;
  }
  const isFsRoot = path.parse(root).root === root;
  const isHome = path.resolve(input.homedir) === root;
  if (!explicit && (isFsRoot || isHome)) {
    return { manager: null, root, detected, explicit, problem: `zg does not use ${isHome ? "your home folder" : "the filesystem root"} as a project automatically. Start zg inside a project folder, or choose one with: zg config set filesystem.projectRoot <folder>` };
  }
  try {
    const manager = await FilesystemManager.open({ root, settings, approvalMode, dataDir: input.dataDir, ...(now ? { now } : {}) });
    return { manager, root: manager.root, detected, explicit, problem: null };
  } catch (err) {
    return { manager: null, root, detected, explicit, problem: err instanceof FsError ? `${err.message}${err.hint ? ` ${err.hint}` : ""}` : "The project folder could not be opened." };
  }
}
