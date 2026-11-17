import type { OsFamily } from "../platform/detect";
import { Secret } from "./secret";

/** How a provider authenticates. Credentials come from environment variables only. */
export interface CredentialSpec {
  kind: "required" | "optional" | "none";
  /** Environment variable names in priority order. */
  envVars: readonly string[];
}

export type CredentialStatus =
  | { state: "present"; envVar: string }
  | { state: "missing"; envVars: readonly string[] }
  | { state: "invalid"; envVar: string }
  | { state: "optional-absent"; envVars: readonly string[] }
  | { state: "not-required" };

type Env = Readonly<Record<string, string | undefined>>;

// Visible ASCII only: rejects spaces, quotes handled below, control characters and line breaks.
const VALID_KEY = /^[\x21-\x7E]+$/;

function clean(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function looksQuoted(value: string): boolean {
  return /^["']|["']$/.test(value);
}

/** Report whether a credential is available WITHOUT returning it. */
export function resolveCredentialStatus(spec: CredentialSpec, env: Env): CredentialStatus {
  if (spec.kind === "none") return { state: "not-required" };
  for (const name of spec.envVars) {
    const value = clean(env[name]);
    if (value === null) continue;
    if (!VALID_KEY.test(value) || looksQuoted(value)) return { state: "invalid", envVar: name };
    return { state: "present", envVar: name };
  }
  return spec.kind === "optional" ? { state: "optional-absent", envVars: spec.envVars } : { state: "missing", envVars: spec.envVars };
}

/** The only function that reads a key. The result is a Secret, which cannot be printed by accident. */
export function readCredential(spec: CredentialSpec, env: Env): { secret: Secret; envVar: string } | null {
  const status = resolveCredentialStatus(spec, env);
  if (status.state !== "present") return null;
  const value = clean(env[status.envVar]);
  return value === null ? null : { secret: new Secret(value), envVar: status.envVar };
}

export interface ShellInstructions {
  shell: string;
  set: string[];
  unset: string[];
}

/** Copy-paste instructions per shell. Placeholders only: never a real key. */
export function shellInstructions(envVar: string, os: OsFamily): ShellInstructions[] {
  const posix: ShellInstructions = {
    shell: os === "android" ? "Termux (bash)" : os === "macos" ? "macOS (zsh/bash)" : "Linux (bash/zsh)",
    set: [
      `export ${envVar}="<your-key>"          # this terminal session only`,
      `# To keep it: add that line to ${os === "macos" ? "~/.zshrc" : "~/.bashrc"}, then restart the terminal`,
    ],
    unset: [`unset ${envVar}`, `# and delete the export line from your shell profile if you added one`],
  };
  const powershell: ShellInstructions = {
    shell: "Windows PowerShell",
    set: [
      `$env:${envVar} = "<your-key>"          # this session only`,
      `[Environment]::SetEnvironmentVariable("${envVar}", "<your-key>", "User")   # persistent; open a new terminal`,
    ],
    unset: [`Remove-Item Env:${envVar}`, `[Environment]::SetEnvironmentVariable("${envVar}", $null, "User")   # remove the persistent value`],
  };
  const cmd: ShellInstructions = {
    shell: "Windows CMD",
    set: [`set ${envVar}=<your-key>          (this window only; do not add quotes)`, `setx ${envVar} "<your-key>"   (persistent; open a new window)`],
    unset: [`set ${envVar}=`, `reg delete HKCU\\Environment /v ${envVar} /f   (remove the persistent value)`],
  };
  return os === "windows" ? [powershell, cmd] : [posix];
}

export { Secret };
