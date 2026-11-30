import { ExtensionError } from "../errors";
import { validateRelPath, type TreeFile } from "../safe-fs";
import { platformMatches, satisfies, type HostFacts } from "../types";
import { MANIFEST_FILES, parseSkillManifest } from "./skill-parser";
import { MAX_INSTRUCTION_BYTES, type SkillIssue, type SkillManifest } from "./skill-types";

export interface LoadedFiles {
  manifest: SkillManifest;
  instructions: string;
  resources: string[];
  issues: SkillIssue[];
}

/** Validate a skill folder's files (already read safely into memory). Errors make the skill unusable; warnings do not. */
export function validateSkillFiles(files: readonly TreeFile[]): LoadedFiles {
  const manifestFile = MANIFEST_FILES.map((n) => files.find((f) => f.rel === n)).find((f) => f !== undefined);
  if (!manifestFile) throw new ExtensionError("invalid-manifest", `No manifest found. Add one of: ${MANIFEST_FILES.join(", ")}.`);
  const present = MANIFEST_FILES.filter((n) => files.some((f) => f.rel === n));
  const manifest = parseSkillManifest(manifestFile.data.toString("utf8"), manifestFile.rel);
  const issues: SkillIssue[] = [];
  if (present.length > 1) issues.push({ level: "warning", message: `More than one manifest file; ${manifestFile.rel} is used.` });
  let rel: string;
  try {
    rel = validateRelPath(manifest.instructions);
  } catch {
    throw new ExtensionError("invalid-manifest", `instructions: "${manifest.instructions}" is not a safe relative path.`);
  }
  const ins = files.find((f) => f.rel === rel);
  if (!ins) throw new ExtensionError("invalid-manifest", `The instructions file "${rel}" is missing.`, "Create it, or change `instructions:` in the manifest.");
  if (ins.data.length > MAX_INSTRUCTION_BYTES) throw new ExtensionError("too-large", `The instructions file is larger than ${MAX_INSTRUCTION_BYTES / 1024} KB.`);
  if (ins.data.includes(0)) throw new ExtensionError("invalid-manifest", "The instructions file is not text.");
  const instructions = ins.data.toString("utf8").trim();
  if (instructions === "") issues.push({ level: "error", message: "The instructions file is empty." });
  const resources = files.filter((f) => f.rel.startsWith("resources/")).map((f) => f.rel);
  if (manifest.examples.length === 0) issues.push({ level: "warning", message: "No usage examples are given." });
  // Resources mentioned in the instructions but absent are tolerated and reported, never fatal.
  for (const m of instructions.matchAll(/\(\s*(resources\/[A-Za-z0-9._\-/]+)\s*\)/g)) if (!resources.includes(m[1]!)) issues.push({ level: "warning", message: `The instructions refer to ${m[1]!}, which is not in the skill.` });
  return { manifest, instructions, resources, issues };
}

export interface CompatInput {
  manifest: SkillManifest;
  host: HostFacts;
  /** Agent capabilities that can run right now. Undefined means "not checked". */
  available?: ReadonlySet<string>;
  zgVersion?: string;
}

/** Why a skill cannot be used here (empty means it can). Missing capabilities are reported as warnings by `capabilityNotes`. */
export function compatibilityProblems(i: CompatInput): string[] {
  const out: string[] = [];
  if (!platformMatches(i.manifest.platforms, i.host)) out.push(`supports ${i.manifest.platforms.join(", ")}, not this system`);
  return out;
}

export function capabilityNotes(m: SkillManifest, available: ReadonlySet<string> | undefined): string[] {
  if (!available) return [];
  return m.capabilities.filter((c) => !available.has(c)).map((c) => `needs "${c}", which is not available right now (it depends on your approval mode and settings)`);
}

export function parseDependency(spec: string): { id: string; range: string } {
  const at = spec.indexOf("@");
  return at < 0 ? { id: spec, range: "*" } : { id: spec.slice(0, at), range: spec.slice(at + 1) };
}

export function checkDependency(spec: string, found: { version: string } | undefined): string | null {
  const d = parseDependency(spec);
  if (!found) return `requires the skill "${d.id}", which is not installed`;
  const ok = satisfies(found.version, d.range);
  if (ok === null) return `has an unreadable version requirement "${d.range}" for "${d.id}"`;
  return ok ? null : `requires "${d.id}" ${d.range}, but ${found.version} is installed`;
}
