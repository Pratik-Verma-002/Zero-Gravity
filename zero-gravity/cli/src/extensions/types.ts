/** Where an extension came from. Later entries in this list win when two scopes define the same id. */
export const SCOPES = ["builtin", "plugin", "user", "project", "workspace"] as const;
export type Scope = (typeof SCOPES)[number];

export const PLATFORM_NAMES = ["linux", "macos", "windows", "android", "termux", "any"] as const;
export type PlatformName = (typeof PLATFORM_NAMES)[number];

/** What the current machine is, for compatibility checks. Termux counts as android as well. */
export interface HostFacts {
  os: "linux" | "macos" | "windows" | "android" | "other";
  termux: boolean;
}

export function platformMatches(supported: readonly PlatformName[], host: HostFacts): boolean {
  if (supported.length === 0 || supported.includes("any")) return true;
  if (host.termux) return supported.includes("termux") || supported.includes("android");
  if (host.os === "android") return supported.includes("android");
  return host.os !== "other" && supported.includes(host.os);
}

export const ID_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export function compareVersions(a: string, b: string): number {
  const pa = a.split("-")[0]!.split(".").map(Number);
  const pb = b.split("-")[0]!.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0) ? -1 : 1;
  return 0;
}

/** `>=1.2.0`, `^1.2.0`, `1.x` style requirements, kept simple on purpose. Returns null when the text is not understood. */
export function satisfies(version: string, range: string): boolean | null {
  const r = range.trim();
  if (r === "" || r === "*") return true;
  let m = /^>=\s*(\d+\.\d+\.\d+)$/.exec(r);
  if (m) return compareVersions(version, m[1]!) >= 0;
  m = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(r);
  if (m) return Number(version.split(".")[0]) === Number(m[1]) && compareVersions(version, `${m[1]}.${m[2]}.${m[3]}`) >= 0;
  m = /^(\d+)\.x$/.exec(r);
  if (m) return Number(version.split(".")[0]) === Number(m[1]);
  if (SEMVER.test(r)) return compareVersions(version, r) === 0;
  return null;
}
