import { AuditLog } from "../../src/security/audit";
import { SecurityEngine } from "../../src/security/engine";
import { GrantStore } from "../../src/security/grants";
import { SecuritySettingsSchema, type SecurityPolicy, type SecuritySettings } from "../../src/security/policy";
import type { SecurityRequest } from "../../src/security/types";

export interface Rig {
  engine: SecurityEngine;
  settings: SecuritySettings;
  clock: { t: number };
}

export function secRig(over: Record<string, unknown> = {}, project: SecurityPolicy | null = null, files: { audit?: string | null; grants?: string | null } = {}): Rig {
  const settings = SecuritySettingsSchema.parse(over);
  const clock = { t: Date.UTC(2026, 11, 2, 12, 0, 0) };
  const now = (): Date => new Date(clock.t);
  const audit = new AuditLog({ file: files.audit ?? null, settings: () => settings.audit, now });
  const grants = new GrantStore({ file: files.grants ?? null, now });
  const engine = new SecurityEngine({ settings: () => settings, projectPolicy: () => project, audit, grants, now, session: "test" });
  return { engine, settings, clock };
}

export const req = (over: Partial<SecurityRequest> = {}): SecurityRequest => ({ level: "modify", operation: "edit file", resource: "file", target: "src/a.ts", component: "filesystem", actor: "user", ...over });

/** The error text of a rejected promise (the shim's toThrow cannot match classes). */
export async function failure(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "";
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
