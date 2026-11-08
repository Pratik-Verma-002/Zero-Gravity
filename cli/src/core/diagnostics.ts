import { access, constants, stat } from "node:fs/promises";
import path from "node:path";
import { ConfigManager } from "../config/manager";
import { describePlatform, type PlatformInfo } from "../platform/detect";
import { MIN_NODE_MAJOR } from "./version";
import { ZgError } from "../utils/errors";

export type CheckStatus = "pass" | "warn" | "fail" | "info";

export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  hint?: string;
}

export interface DiagnosticsReport {
  ok: boolean;
  checks: Check[];
  platform: PlatformInfo;
  configDir: string;
}

/** Find the closest existing ancestor of a path, so we can check if it could be created. */
async function nearestExisting(target: string): Promise<string | null> {
  let current = target;
  for (let i = 0; i < 64; i++) {
    try {
      await stat(current);
      return current;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
  return null;
}

async function checkConfigDir(configDir: string): Promise<Check> {
  const label = "Config directory";
  const existing = await nearestExisting(configDir);
  if (!existing) {
    return { id: "config-dir", label, status: "fail", detail: `${configDir} (no existing parent found)` };
  }
  try {
    await access(existing, constants.W_OK);
  } catch {
    return {
      id: "config-dir",
      label,
      status: "fail",
      detail: `${configDir} (${existing} is not writable)`,
      hint: "set ZG_CONFIG_DIR to a writable absolute path.",
    };
  }
  const created = existing === configDir;
  return {
    id: "config-dir",
    label,
    status: "pass",
    detail: created ? configDir : `${configDir} (will be created by \`zg init\`)`,
  };
}

async function checkConfigFile(manager: ConfigManager): Promise<Check> {
  const label = "Config file";
  try {
    const { exists, file } = await manager.load();
    return exists
      ? { id: "config-file", label, status: "pass", detail: `${file} (valid)` }
      : {
          id: "config-file",
          label,
          status: "info",
          detail: "not created yet; defaults in use",
          hint: "run `zg init` to create it.",
        };
  } catch (err) {
    const message = err instanceof ZgError ? err.message : "could not read config file";
    return {
      id: "config-file",
      label,
      status: "fail",
      detail: message,
      ...(err instanceof ZgError && err.hint ? { hint: err.hint } : {}),
    };
  }
}

export async function runDiagnostics(platform: PlatformInfo, configDir: string): Promise<DiagnosticsReport> {
  const checks: Check[] = [];

  checks.push({
    id: "node",
    label: "Node.js",
    status: platform.node.supported ? "pass" : "fail",
    detail: platform.node.supported
      ? `${platform.node.version} (requires >= ${MIN_NODE_MAJOR})`
      : `${platform.node.version} is too old; zg requires Node.js ${MIN_NODE_MAJOR} or newer`,
    ...(platform.node.supported ? {} : { hint: "install a current Node.js LTS release." }),
  });

  const osKnown = platform.os !== "other";
  checks.push({
    id: "os",
    label: "Operating system",
    status: osKnown ? "pass" : "warn",
    detail: `${describePlatform(platform)} (${platform.rawPlatform}, kernel ${platform.kernelRelease})`,
    ...(osKnown ? {} : { hint: "this platform is outside the designed support list." }),
  });

  if (platform.isAndroid) {
    checks.push({
      id: "android",
      label: "Android / Termux",
      status: "info",
      detail: platform.isTermux ? "Termux detected" : "Android detected (not Termux)",
    });
  }

  const archKnown = platform.arch !== "other";
  checks.push({
    id: "arch",
    label: "CPU architecture",
    status: archKnown ? "pass" : "warn",
    detail: platform.rawArch,
    ...(archKnown ? {} : { hint: "only x64 and arm64 are in the design scope." }),
  });

  const t = platform.terminal;
  const size = t.columns && t.rows ? `${t.columns}x${t.rows}` : "size unknown";
  checks.push({
    id: "terminal",
    label: "Terminal",
    status: "info",
    detail: `${t.isTTY ? "interactive" : "not a TTY"}, colour level ${t.colorLevel}, unicode ${t.unicode ? "yes" : "no"}, ${size}${platform.shell ? `, shell ${platform.shell}` : ""}`,
  });

  checks.push(await checkConfigDir(configDir));
  checks.push(await checkConfigFile(new ConfigManager(configDir)));

  return { ok: !checks.some((c) => c.status === "fail"), checks, platform, configDir };
}
