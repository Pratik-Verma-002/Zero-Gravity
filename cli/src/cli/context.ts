import os from "node:os";
import { ConfigManager } from "../config/manager";
import { detectHost, type PlatformInfo } from "../platform/detect";
import { getConfigDir } from "../platform/paths";
import { detectKeyStore, type KeyStore } from "../providers/keystore";
import type { FetchLike } from "../providers/types";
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
  /** Environment variables (credentials are read from here, and only here). */
  env: Readonly<Record<string, string | undefined>>;
  /**
   * The environment providers read keys from: `env` plus keys saved with `zg auth set`.
   * Filled in before a command runs. Never handed to child processes: those still get `env` only.
   */
  credentialEnv: Readonly<Record<string, string | undefined>>;
  /** Names of the variables in `credentialEnv` that came from the saved-key store rather than the real environment. */
  savedKeyVars: ReadonlySet<string>;
  /** The system key store (macOS Keychain, Linux keyring, Windows DPAPI), or null where there is none. Looked up once, on first use. */
  keyStore: () => Promise<KeyStore | null>;
  /** HTTP client for providers. Tests inject a fake; unit tests never touch the network. */
  fetch: FetchLike;
}

export function createContext(overrides: Partial<CliContext> = {}): CliContext {
  const platform = overrides.platform ?? detectHost();
  const configDir =
    overrides.configDir ?? getConfigDir({ os: platform.os, env: process.env, homedir: os.homedir() });
  let store: Promise<KeyStore | null> | null = null;
  const env = overrides.env ?? process.env;
  return {
    platform,
    configDir,
    manager: overrides.manager ?? new ConfigManager(configDir),
    stdout: overrides.stdout ?? ((t) => process.stdout.write(`${t}\n`)),
    stderr: overrides.stderr ?? ((t) => process.stderr.write(`${t}\n`)),
    io: overrides.io ?? { input: process.stdin, output: process.stdout },
    env,
    credentialEnv: overrides.credentialEnv ?? env,
    savedKeyVars: overrides.savedKeyVars ?? new Set<string>(),
    keyStore: overrides.keyStore ?? (() => (store ??= detectKeyStore({ os: platform.os, isTermux: platform.isTermux, dataDir: configDir }))),
    fetch: overrides.fetch ?? ((input, init) => fetch(input, init)),
  };
}
