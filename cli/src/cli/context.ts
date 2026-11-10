import os from "node:os";
import { ConfigManager } from "../config/manager";
import { detectHost, type PlatformInfo } from "../platform/detect";
import { getConfigDir } from "../platform/paths";
import type { TerminalIO } from "../ui/terminal";

/** Everything a command needs from the outside world. Tests substitute their own. */
export interface CliContext {
  platform: PlatformInfo;
  configDir: string;
  manager: ConfigManager;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Raw streams for the interactive chat. Tests substitute in-memory streams. */
  io: TerminalIO;
}

export function createContext(overrides: Partial<CliContext> = {}): CliContext {
  const platform = overrides.platform ?? detectHost();
  const configDir =
    overrides.configDir ?? getConfigDir({ os: platform.os, env: process.env, homedir: os.homedir() });
  return {
    platform,
    configDir,
    manager: overrides.manager ?? new ConfigManager(configDir),
    stdout: overrides.stdout ?? ((t) => process.stdout.write(`${t}\n`)),
    stderr: overrides.stderr ?? ((t) => process.stderr.write(`${t}\n`)),
    io: overrides.io ?? { input: process.stdin, output: process.stdout },
  };
}
