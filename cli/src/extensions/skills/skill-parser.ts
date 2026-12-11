import { ExtensionError } from "../errors";
import { parseYaml } from "../yaml-lite";
import { SkillManifestSchema, type SkillManifest } from "./skill-types";

export const MANIFEST_FILES = ["skill.yaml", "skill.yml", "skill.json"] as const;

export function parseManifestText(text: string, file: string): unknown {
  if (file.endsWith(".json")) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ExtensionError("invalid-yaml", `${file} is not valid JSON.`);
    }
  }
  return parseYaml(text);
}

export function describeZodIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string[] {
  return issues.slice(0, 8).map((i) => `${i.path.length ? i.path.map(String).join(".") : "manifest"}: ${i.message}`);
}

/** Parse and validate manifest text. Throws an ExtensionError that lists what is wrong. */
export function parseSkillManifest(text: string, file = "skill.yaml"): SkillManifest {
  const raw = parseManifestText(text, file);
  const res = SkillManifestSchema.safeParse(raw);
  if (!res.success) throw new ExtensionError("invalid-manifest", `The skill manifest is not valid: ${describeZodIssues(res.error.issues).join("; ")}.`, "See docs/SKILLS.md for the manifest format.");
  return res.data;
}
