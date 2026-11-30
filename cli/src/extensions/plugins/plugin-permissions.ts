import { PLUGIN_PERMISSIONS, type IsolationReport, type PluginManifest, type PluginPermission } from "./plugin-types";

export const PERMISSION_TEXT: Record<PluginPermission, { summary: string; enforcement: string }> = {
  network: {
    summary: "make network connections (send data to, and receive data from, other computers)",
    enforcement: "A guard inside the plugin process blocks network use when this is NOT granted, but it is best effort: the plugin runs ordinary Node.js code and zg cannot technically stop a determined plugin from using the network.",
  },
  "project-read": {
    summary: "read files in your project through zg",
    enforcement: "Enforced by zg: reads go through zg, which refuses protected files (such as .env and keys), large files and paths outside the project.",
  },
};

/** The permissions a plugin asked for, minus anything that is not a known permission (the schema already rejects those). */
export function requestedPermissions(m: Pick<PluginManifest, "permissions">): PluginPermission[] {
  return PLUGIN_PERMISSIONS.filter((p) => m.permissions.includes(p));
}

/** Permissions requested now that the user has not granted yet. */
export function newPermissions(requested: readonly PluginPermission[], granted: readonly PluginPermission[]): PluginPermission[] {
  return requested.filter((p) => !granted.includes(p));
}

/**
 * What zg can and cannot promise about running this plugin here. `permissionFlag` is the Node.js flag that switches the
 * permission model on (null when this Node.js does not have it).
 */
export function assessIsolation(permissionFlag: string | null): IsolationReport {
  const guarantees = [
    "The plugin runs in a separate process, not inside zg. A crash or endless loop there cannot crash zg; calls time out and the process is stopped.",
    "It gets a tiny environment: none of your API keys, tokens or other variables are passed to it.",
    "It can only talk to zg through a small request/response channel; it cannot change zg's tools, settings or commands.",
  ];
  const limits = ["Network access cannot be blocked by zg. The network permission is a declaration plus a best-effort guard, not a sandbox."];
  if (permissionFlag) {
    guarantees.push("Node.js's permission model is on: the plugin process cannot read files outside its own folder, write files, start programs, load native add-ons or create worker threads.");
    limits.push("Node.js's permission model is a safety net, not a security boundary against a determined attacker, and it is still marked experimental in some Node.js versions.");
    return { level: "process-and-permission-model", guarantees, limits };
  }
  limits.unshift("This Node.js version has no permission model, so zg CANNOT stop the plugin from reading or writing your files or starting programs. Enable it only if you fully trust its author.");
  return { level: "process-only", guarantees, limits };
}
