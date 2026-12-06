import { ExtensionError } from "../errors";
import { validateRelPath, type TreeFile } from "../safe-fs";
import { describeZodIssues } from "../skills/skill-parser";
import { satisfies } from "../types";
import { PluginManifestSchema, type PluginManifest } from "./plugin-types";

export const MANIFEST_NAME = "plugin.json";
const MAX_MANIFEST_BYTES = 64 * 1024;

export interface PluginFiles {
  manifest: PluginManifest;
  warnings: string[];
}

export function parsePluginManifest(text: string): PluginManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ExtensionError("invalid-manifest", `${MANIFEST_NAME} is not valid JSON.`);
  }
  const res = PluginManifestSchema.safeParse(raw);
  if (!res.success) throw new ExtensionError("invalid-manifest", `The plugin manifest is not valid: ${describeZodIssues(res.error.issues).join("; ")}.`, "See docs/PLUGINS.md for the manifest format.");
  return res.data;
}

/** Validate a plugin's files (read safely into memory). Throws on anything that makes it unusable. */
export function validatePluginFiles(files: readonly TreeFile[], nodeVersion: string = process.versions.node): PluginFiles {
  const mf = files.find((f) => f.rel === MANIFEST_NAME);
  if (!mf) throw new ExtensionError("invalid-manifest", `No ${MANIFEST_NAME} found in the plugin.`);
  if (mf.data.length > MAX_MANIFEST_BYTES) throw new ExtensionError("too-large", `${MANIFEST_NAME} is larger than ${MAX_MANIFEST_BYTES / 1024} KB.`);
  const manifest = parsePluginManifest(mf.data.toString("utf8"));
  const warnings: string[] = [];
  let main: string;
  try {
    main = validateRelPath(manifest.main);
  } catch {
    throw new ExtensionError("invalid-manifest", `main: "${manifest.main}" is not a safe relative path.`);
  }
  if (!/\.(m?js|cjs)$/.test(main)) throw new ExtensionError("invalid-manifest", `main: "${main}" must be a JavaScript file (.js, .mjs or .cjs).`);
  if (!files.some((f) => f.rel === main)) throw new ExtensionError("invalid-manifest", `The entry file "${main}" is missing.`, "Build the plugin first, or fix `main` in plugin.json.");
  for (const [kind, names] of [["tool", manifest.tools.map((t) => t.name)], ["command", manifest.commands.map((c) => c.name)]] as const) {
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) throw new ExtensionError("invalid-manifest", `The ${kind} "${dup}" is declared twice.`);
  }
  for (const t of manifest.tools) if ((t.inputSchema as { type?: unknown }).type !== "object") throw new ExtensionError("invalid-manifest", `tools.${t.name}.inputSchema must describe an object (type: "object").`);
  for (const [k, dir] of [["skills", manifest.skills], ["agents", manifest.agents]] as const) {
    if (!dir) continue;
    try {
      const rel = validateRelPath(dir);
      if (!files.some((f) => f.rel.startsWith(`${rel}/`))) warnings.push(`${k}: the folder "${rel}" is empty or missing.`);
    } catch {
      throw new ExtensionError("invalid-manifest", `${k}: "${dir}" is not a safe relative path.`);
    }
  }
  const need = manifest.engines.node;
  if (need) {
    const ok = satisfies(nodeVersion, need);
    if (ok === null) warnings.push(`engines.node "${need}" was not understood and was not checked.`);
    else if (!ok) throw new ExtensionError("incompatible", `The plugin needs Node.js ${need}, but this is ${nodeVersion}.`);
  }
  if (manifest.permissions.includes("network") && !manifest.homepage) warnings.push("It asks for network access but gives no homepage to check who runs it.");
  if (manifest.tools.length === 0 && manifest.commands.length === 0 && !manifest.skills && !manifest.agents) warnings.push("It provides no tools, commands, skills or agents.");
  return { manifest, warnings };
}
