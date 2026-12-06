import fs from "node:fs/promises";
import path from "node:path";
import { AuditLog } from "./audit";
import { SecurityEngine } from "./engine";
import { GrantStore } from "./grants";
import { SecurityPolicySchema, SecuritySettingsSchema, defaultSecuritySettings, type SecurityPolicy, type SecuritySettings } from "./policy";

export const PROJECT_POLICY_FILE = ".zg/security.json";

export interface LoadedProjectPolicy {
  policy: SecurityPolicy | null;
  problem: string | null;
}

/** Read the project's own policy file. A broken file is ignored (never treated as "allow everything") and reported. */
export async function loadProjectPolicy(root: string): Promise<LoadedProjectPolicy> {
  const file = path.join(root, PROJECT_POLICY_FILE);
  let text: string;
  try {
    const st = await fs.stat(file);
    if (!st.isFile() || st.size > 65_536) return { policy: null, problem: `${PROJECT_POLICY_FILE} is not a regular file under 64 KB, so it was ignored` };
    text = await fs.readFile(file, "utf8");
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? { policy: null, problem: null } : { policy: null, problem: `${PROJECT_POLICY_FILE} could not be read` };
  }
  try {
    return { policy: SecurityPolicySchema.parse(JSON.parse(text)), problem: null };
  } catch (err) {
    return { policy: null, problem: `${PROJECT_POLICY_FILE} is invalid and was ignored (${err instanceof Error ? err.message.split("\n")[0]?.slice(0, 120) : "unreadable"})` };
  }
}

export interface OpenSecurityOptions {
  configDir: string;
  projectRoot: string | null;
  settings: () => SecuritySettings;
  /** Tests pass null to keep the audit log in memory. */
  persist?: boolean;
  now?: () => Date;
  session?: string;
}

export interface OpenedSecurity {
  engine: SecurityEngine;
  projectPolicyProblem: string | null;
  projectPolicyFile: string | null;
}

export async function openSecurity(o: OpenSecurityOptions): Promise<OpenedSecurity> {
  const dir = path.join(o.configDir, "security");
  const persist = o.persist !== false;
  const loaded = o.projectRoot ? await loadProjectPolicy(o.projectRoot) : { policy: null, problem: null };
  const audit = new AuditLog({ file: persist ? path.join(dir, "audit.jsonl") : null, settings: () => o.settings().audit, ...(o.now ? { now: o.now } : {}) });
  const grants = new GrantStore({ file: persist ? path.join(dir, "grants.json") : null, ...(o.now ? { now: o.now } : {}) });
  const engine = new SecurityEngine({ settings: o.settings, projectPolicy: () => loaded.policy, audit, grants, ...(o.now ? { now: o.now } : {}), ...(o.session ? { session: o.session } : {}) });
  return { engine, projectPolicyProblem: loaded.problem, projectPolicyFile: loaded.policy ? path.join(o.projectRoot ?? "", PROJECT_POLICY_FILE) : null };
}

export { SecuritySettingsSchema, defaultSecuritySettings };
