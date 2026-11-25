import { promises as fsp } from "node:fs";
import path from "node:path";
import type { FilesystemManager } from "../filesystem/filesystem-manager";

const LOCKFILES: readonly [string, string][] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lockb", "bun"],
  ["bun.lock", "bun"],
  ["package-lock.json", "npm"],
];

/**
 * Facts the AI may use to pick a command: project type, the scripts that really exist in package.json
 * and which package manager the lockfile suggests. Read through the workspace rules (protected files
 * are never read). The text is untrusted data when it reaches a model.
 */
export async function gatherProjectFacts(fs: FilesystemManager): Promise<string> {
  const info = await fs.project();
  const lines = [`Project types: ${info.types.join(", ") || "not recognised"}`, `Config files: ${info.configFiles.join(", ") || "none found"}`, `Source folders: ${info.sourceDirs.join(", ") || "none found"}`];
  for (const [file, pm] of LOCKFILES) {
    try {
      await fsp.access(path.join(fs.root, file));
      lines.push(`Package manager (from ${file}): ${pm}`);
      break;
    } catch {
      /* not present */
    }
  }
  try {
    const pkg = await fs.readForModel("package.json");
    const json = JSON.parse(pkg.content) as { scripts?: Record<string, unknown>; packageManager?: unknown };
    if (typeof json.packageManager === "string") lines.push(`packageManager field: ${json.packageManager.slice(0, 60)}`);
    const scripts = Object.entries(json.scripts ?? {}).filter(([, v]) => typeof v === "string").slice(0, 30);
    lines.push(scripts.length > 0 ? "package.json scripts:" : "package.json has no scripts.");
    for (const [name, value] of scripts) lines.push(`  ${name}: ${String(value).slice(0, 200)}`);
  } catch {
    /* no package.json, unreadable or not JSON: simply no script facts */
  }
  return lines.join("\n");
}
