import { ExtensionError } from "../errors";
import { hashTree, readTree } from "../safe-fs";
import type { Scope } from "../types";
import { validateSkillFiles } from "./skill-validator";
import type { SkillRecord } from "./skill-types";

/** Read one skill folder from disk. Throws ExtensionError when it cannot be used. */
export async function loadSkillDir(dir: string, scope: Scope, expectedId?: string): Promise<SkillRecord> {
  let files;
  try {
    files = (await readTree(dir)).filter((f) => f.rel !== ".zg-install.json");
  } catch (err) {
    if (err instanceof ExtensionError) throw err;
    throw new ExtensionError("not-found", "The skill folder could not be read.");
  }
  const loaded = validateSkillFiles(files);
  if (expectedId && loaded.manifest.name !== expectedId) throw new ExtensionError("invalid-manifest", `The folder is named "${expectedId}" but the manifest name is "${loaded.manifest.name}". They must match.`);
  return { id: loaded.manifest.name, scope, dir, manifest: loaded.manifest, instructions: loaded.instructions, resources: loaded.resources, issues: loaded.issues, hash: hashTree(files) };
}
