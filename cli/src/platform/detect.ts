import { readFileSync } from "node:fs";
import os from "node:os";
import { MIN_NODE_MAJOR } from "../core/version";

export type OsFamily = "linux" | "macos" | "windows" | "android" | "other";
export type Arch = "x64" | "arm64" | "other";

export interface TerminalInfo {
  isTTY: boolean;
  /** 0 = no colour, 1 = 16 colours, 2 = 256 colours, 3 = truecolor */
  colorLevel: 0 | 1 | 2 | 3;
  unicode: boolean;
  columns: number | null;
  rows: number | null;
}

export interface PlatformInfo {
  os: OsFamily;
  /** Raw value of process.platform */
  rawPlatform: string;
  /** Android of any kind (Termux or otherwise). */
  isAndroid: boolean;
  /** Running inside Termux specifically. */
  isTermux: boolean;
  arch: Arch;
  rawArch: string;
  kernelRelease: string;
  /** Linux distribution from /etc/os-release, when readable. */
  distro: { id: string; name: string } | null;
  node: { version: string; major: number; supported: boolean };
  /** Best-effort shell name. On Windows this is a heuristic, not a guarantee. */
  shell: string | null;
  terminal: TerminalInfo;
}

/** Everything detection needs, injectable so it can be tested without a real host. */
export interface DetectInput {
  platform: string;
  arch: string;
  release: string;
  env: Record<string, string | undefined>;
  nodeVersion: string;
  osReleaseText: string | null;
  isTTY: boolean;
  columns: number | null;
  rows: number | null;
}

export function parseOsRelease(text: string): { id: string; name: string } | null {
  const fields: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (!match || match[1] === undefined || match[2] === undefined) continue;
    fields[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
  const id = fields["ID"];
  if (!id) return null;
  return { id, name: fields["PRETTY_NAME"] ?? fields["NAME"] ?? id };
}

function detectTermux(input: DetectInput): boolean {
  const { env, platform } = input;
  if (env["TERMUX_VERSION"]) return true;
  if (env["PREFIX"]?.includes("com.termux")) return true;
  // Some Node builds on Termux report "android"; treat that plus a Termux-style HOME as Termux.
  return platform === "android" && (env["HOME"]?.includes("com.termux") ?? false);
}

function detectAndroid(input: DetectInput, isTermux: boolean): boolean {
  if (isTermux || input.platform === "android") return true;
  // Plain Linux platform string but Android userland markers present.
  return input.platform === "linux" && Boolean(input.env["ANDROID_ROOT"] && input.env["ANDROID_DATA"]);
}

function osFamily(platform: string, isAndroid: boolean): OsFamily {
  if (isAndroid) return "android";
  if (platform === "linux") return "linux";
  if (platform === "darwin") return "macos";
  if (platform === "win32") return "windows";
  return "other";
}

function archOf(raw: string): Arch {
  if (raw === "x64") return "x64";
  if (raw === "arm64") return "arm64";
  return "other";
}

function detectShell(family: OsFamily, env: DetectInput["env"]): string | null {
  if (family === "windows") {
    // Heuristic: cmd.exe sets PROMPT; PowerShell does not (unless inherited from cmd).
    if (env["PROMPT"]) return "cmd";
    if (env["PSModulePath"]) return "powershell";
    return null;
  }
  const shell = env["SHELL"];
  if (!shell) return null;
  const parts = shell.split("/");
  return parts[parts.length - 1] || null;
}

function detectTerminal(family: OsFamily, input: DetectInput): TerminalInfo {
  const { env, isTTY } = input;
  let colorLevel: TerminalInfo["colorLevel"] = 0;
  if (env["NO_COLOR"] !== undefined && env["NO_COLOR"] !== "") {
    colorLevel = 0;
  } else if (!isTTY && !env["FORCE_COLOR"]) {
    colorLevel = 0;
  } else if (env["TERM"] === "dumb") {
    colorLevel = 0;
  } else if (/^(truecolor|24bit)$/i.test(env["COLORTERM"] ?? "")) {
    colorLevel = 3;
  } else if (/256/.test(env["TERM"] ?? "")) {
    colorLevel = 2;
  } else {
    colorLevel = 1;
  }

  const locale = `${env["LC_ALL"] ?? ""}${env["LC_CTYPE"] ?? ""}${env["LANG"] ?? ""}`;
  let unicode: boolean;
  if (family === "windows") {
    unicode = Boolean(env["WT_SESSION"] || env["ConEmuANSI"] || env["TERM_PROGRAM"] === "vscode");
  } else if (family === "android") {
    unicode = true; // Termux defaults to UTF-8
  } else {
    unicode = /utf-?8/i.test(locale);
  }

  // Escape hatch for terminals or fonts that mis-render Unicode: ZG_ASCII=1.
  if (env["ZG_ASCII"] !== undefined && env["ZG_ASCII"] !== "" && env["ZG_ASCII"] !== "0") unicode = false;

  return { isTTY, colorLevel, unicode, columns: input.columns, rows: input.rows };
}

/** Pure detection: the same input always yields the same output. */
export function detectPlatform(input: DetectInput): PlatformInfo {
  const isTermux = detectTermux(input);
  const isAndroid = detectAndroid(input, isTermux);
  const family = osFamily(input.platform, isAndroid);
  const major = Number.parseInt(input.nodeVersion.replace(/^v/, "").split(".")[0] ?? "0", 10) || 0;

  return {
    os: family,
    rawPlatform: input.platform,
    isAndroid,
    isTermux,
    arch: archOf(input.arch),
    rawArch: input.arch,
    kernelRelease: input.release,
    distro: input.osReleaseText ? parseOsRelease(input.osReleaseText) : null,
    node: { version: input.nodeVersion, major, supported: major >= MIN_NODE_MAJOR },
    shell: detectShell(family, input.env),
    terminal: detectTerminal(family, input),
  };
}

function readOsRelease(): string | null {
  for (const file of ["/etc/os-release", "/usr/lib/os-release"]) {
    try {
      return readFileSync(file, "utf8");
    } catch {
      // try next
    }
  }
  return null;
}

export function collectHostInput(): DetectInput {
  const platform = process.platform as string;
  return {
    platform,
    arch: process.arch,
    release: os.release(),
    env: process.env,
    nodeVersion: process.version,
    osReleaseText: platform === "linux" || platform === "android" ? readOsRelease() : null,
    isTTY: Boolean(process.stdout.isTTY),
    columns: process.stdout.columns ?? null,
    rows: process.stdout.rows ?? null,
  };
}

export function detectHost(): PlatformInfo {
  return detectPlatform(collectHostInput());
}

export function describePlatform(info: PlatformInfo): string {
  if (info.isTermux) return "Android (Termux)";
  if (info.isAndroid) return "Android";
  if (info.os === "linux") return info.distro?.name ?? "Linux";
  if (info.os === "macos") return "macOS";
  if (info.os === "windows") return "Windows";
  return info.rawPlatform;
}
