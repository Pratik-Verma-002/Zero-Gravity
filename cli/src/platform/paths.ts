import path from "node:path";
import type { OsFamily } from "./detect";

type PathApi = typeof path.posix;

const APP_DIR = "zero-gravity";
export const CONFIG_FILE_NAME = "config.json";

export interface PathInput {
  os: OsFamily;
  env: Record<string, string | undefined>;
  homedir: string;
}

/** Use Windows path rules for Windows, POSIX rules everywhere else. Pure and testable on any host. */
export function pathApiFor(family: OsFamily): PathApi {
  return family === "windows" ? path.win32 : path.posix;
}

/**
 * Resolve the per-user configuration directory.
 *
 * Order: ZG_CONFIG_DIR override, then per-OS convention:
 * - Linux / Android (incl. Termux): $XDG_CONFIG_HOME/zero-gravity, else ~/.config/zero-gravity
 *   (On Termux, ~ is Termux's own HOME, e.g. /data/data/com.termux/files/home.)
 * - macOS: ~/Library/Application Support/zero-gravity
 * - Windows: %APPDATA%\zero-gravity, else <home>\AppData\Roaming\zero-gravity
 */
export function getConfigDir(input: PathInput): string {
  const p = pathApiFor(input.os);
  const { env, homedir } = input;

  const override = env["ZG_CONFIG_DIR"];
  if (override && p.isAbsolute(override)) return p.normalize(override);

  switch (input.os) {
    case "windows": {
      const appData = env["APPDATA"];
      const base = appData && p.isAbsolute(appData) ? appData : p.join(homedir, "AppData", "Roaming");
      return p.join(base, APP_DIR);
    }
    case "macos":
      return p.join(homedir, "Library", "Application Support", APP_DIR);
    default: {
      // XDG spec: relative XDG_CONFIG_HOME values must be ignored.
      const xdg = env["XDG_CONFIG_HOME"];
      const base = xdg && p.isAbsolute(xdg) ? xdg : p.join(homedir, ".config");
      return p.join(base, APP_DIR);
    }
  }
}

export function getConfigFile(configDir: string, family: OsFamily): string {
  return pathApiFor(family).join(configDir, CONFIG_FILE_NAME);
}
