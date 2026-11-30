import { fenceUntrusted, GUIDANCE_PREAMBLE } from "../fence";
import type { SkillManifest, SkillRecord } from "./skill-types";

export interface Activation {
  id: string;
  /** Why this skill is active (shown to the user). */
  reason: string;
  /** `requested` by the user, or `dependency` of another active skill. */
  via: "requested" | "dependency";
  options: Record<string, string | number | boolean>;
}

/**
 * A skill is guidance only. This reports which of the tools it would like are actually usable, for display. It decides nothing:
 * every capability still goes through the permission gate and the approval steps of the agent, whatever a skill says.
 */
export function toolAdvice(m: SkillManifest, available: ReadonlySet<string>, mcpToolIds: readonly string[] = []): { usable: string[]; unavailable: string[] } {
  const usable: string[] = [];
  const unavailable: string[] = [];
  for (const t of m.tools) (available.has(t) || mcpToolIds.includes(t) ? usable : unavailable).push(t);
  return { usable, unavailable };
}

export function validateOptions(m: SkillManifest, given: Record<string, string>): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [k, spec] of Object.entries(m.config)) if (spec.default !== undefined) out[k] = spec.default;
  for (const [k, raw] of Object.entries(given)) {
    const spec = m.config[k];
    if (!spec) throw new Error(`The skill "${m.name}" has no setting "${k}". Settings: ${Object.keys(m.config).join(", ") || "none"}.`);
    if (spec.type === "number") {
      const n = Number(raw);
      if (!Number.isFinite(n)) throw new Error(`Setting "${k}" must be a number.`);
      out[k] = n;
    } else if (spec.type === "boolean") {
      if (raw !== "true" && raw !== "false") throw new Error(`Setting "${k}" must be true or false.`);
      out[k] = raw === "true";
    } else out[k] = raw.slice(0, 200);
  }
  return out;
}

/** The text added to the AI's instructions for the active skills. Empty when none are active. */
export function renderSkillsContext(active: readonly { record: SkillRecord; activation: Activation }[], maxChars: number): string {
  if (active.length === 0) return "";
  const parts = [GUIDANCE_PREAMBLE];
  let used = parts[0]!.length;
  for (const { record, activation } of active) {
    const opts = Object.entries(activation.options).map(([k, v]) => `${k}=${String(v)}`);
    const header = `Skill ${record.id} ${record.manifest.version} (${record.scope}${opts.length ? `; settings: ${opts.join(", ")}` : ""})`;
    const room = Math.max(0, maxChars - used - header.length - 80);
    const body = record.instructions.length > room ? `${record.instructions.slice(0, room)}\n[cut: the guidance limit was reached]` : record.instructions;
    const block = `${header}\n${fenceUntrusted(`skill:${record.id}@${record.manifest.version}`, body)}`;
    parts.push(block);
    used += block.length;
  }
  return parts.join("\n\n");
}
