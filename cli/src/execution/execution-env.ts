import { NEVER_PASS_ENV } from "../config/schema";

const BASE_ALLOW = [
  "PATH", "HOME", "USERPROFILE", "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "LC_MESSAGES", "TERM", "TZ", "NO_COLOR", "TMPDIR", "TEMP", "TMP",
  // Windows needs these for programs to start at all.
  "SYSTEMROOT", "SYSTEMDRIVE", "COMSPEC", "PATHEXT", "WINDIR", "APPDATA", "LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMDATA", "USERNAME", "OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS",
  // Termux and Android.
  "PREFIX", "ANDROID_ROOT", "ANDROID_DATA", "TERMUX_VERSION",
  "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_RUNTIME_DIR",
] as const;

export interface ChildEnv {
  env: Record<string, string>;
  /** Names that were passed (never values). */
  passed: string[];
}

/**
 * The environment a command starts with: a small allowlist, not a copy of ours. Provider keys, zg's own
 * variables and anything credential-shaped never pass, even if the user listed them.
 */
export function buildChildEnv(parent: Readonly<Record<string, string | undefined>>, opts: { windows: boolean; allowlist: readonly string[]; denyNames?: readonly (string | null | undefined)[] }): ChildEnv {
  const norm = (n: string): string => (opts.windows ? n.toUpperCase() : n);
  const denied = new Set<string>([...NEVER_PASS_ENV, ...(opts.denyNames ?? []).filter((x): x is string => typeof x === "string")].map(norm));
  const allowed = new Set<string>([...BASE_ALLOW, ...opts.allowlist].map(norm));
  const env: Record<string, string> = {};
  const passed: string[] = [];
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    const key = norm(name);
    if (!allowed.has(key) || denied.has(key) || /^ZG_/.test(key)) continue;
    if (!BASE_ALLOW.map(norm).includes(key) && /(api[-_]?key|secret|token|passw(or)?d|credential|auth|private)/i.test(name)) continue;
    env[name] = value;
    passed.push(name);
  }
  return { env, passed: passed.sort() };
}

/** Values of environment variables that must never appear in output (provider keys and the custom key). */
export function secretValuesToHide(parent: Readonly<Record<string, string | undefined>>, extraNames: readonly (string | null | undefined)[]): string[] {
  const names = [...NEVER_PASS_ENV, ...extraNames.filter((x): x is string => typeof x === "string")];
  const out: string[] = [];
  for (const n of names) {
    const v = parent[n];
    if (typeof v === "string" && v.length >= 8) out.push(v);
  }
  return out;
}
