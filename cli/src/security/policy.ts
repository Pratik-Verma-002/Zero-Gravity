import { z } from "zod";
import { LEVELS, type Effect, type Level } from "./types";

export const SECURITY_MODES = ["strict", "balanced", "custom"] as const;
export type SecurityMode = (typeof SECURITY_MODES)[number];

const effect = z.enum(["allow", "ask", "deny"]);
const hostPattern = z.string().min(1).max(255).regex(/^[a-z0-9*.-]+$/i, "a host name such as example.com or *.example.com");
const pathPattern = z.string().min(1).max(300).refine((p) => !p.includes("\0") && !p.startsWith("/") && !/^[a-z]:/i.test(p) && !p.split(/[\\/]/).includes(".."), "a project-relative pattern such as secrets/** or *.pem");

export const LevelEffectsSchema = z.object(Object.fromEntries(LEVELS.map((l) => [l, effect.optional()])) as Record<Level, z.ZodOptional<typeof effect>>).strict();

/** The part of the policy that both the global config and a project policy file can carry. */
export const SecurityPolicySchema = z
  .object({
    /** Extra protected paths (patterns). They block writes and make reads need explicit authorization. */
    protectedPaths: z.array(pathPattern).max(200).default([]),
    /** Programs that may never be run, in addition to the built-in blocked list. */
    blockedPrograms: z.array(z.string().min(1).max(100).regex(/^[\w.+-]+$/)).max(200).default([]),
    mcp: z
      .object({
        /** server name -> effect for the whole server, and per tool. Only "deny" and "ask" can be set by a project. */
        servers: z.record(z.string().min(1).max(64), z.object({ effect: effect.optional(), tools: z.record(z.string().min(1).max(100), effect).prefault({}) }).strict()).prefault({}),
      })
      .strict()
      .prefault({}),
    network: z
      .object({
        /** Hosts that may be contacted without an extra question. Private and local addresses are never covered by this list. */
        allowedHosts: z.array(hostPattern).max(200).default([]),
        blockedHosts: z.array(hostPattern).max(200).default([]),
      })
      .strict()
      .prefault({}),
    plugins: z.object({ denyCapabilities: z.array(z.string().min(1).max(40)).max(20).default([]) }).strict().prefault({}),
  })
  .strict();
export type SecurityPolicy = z.infer<typeof SecurityPolicySchema>;

export const SecuritySettingsSchema = z
  .object({
    mode: z.enum(SECURITY_MODES).default("balanced"),
    /** Used only in custom mode: the effect of each level. Missing levels use the balanced setting. */
    levels: LevelEffectsSchema.prefault({}),
    audit: z
      .object({
        enabled: z.boolean().default(true),
        retentionDays: z.number().int().min(1).max(3650).default(90),
        maxBytes: z.number().int().min(100_000).max(500_000_000).default(20_000_000),
      })
      .strict()
      .prefault({}),
    /** Whether "remember for this session" is offered at all (strict mode never offers it). */
    allowSessionGrants: z.boolean().default(true),
    /** Whether a persistent (cross-session) grant may be saved. Off by default. */
    allowPersistentGrants: z.boolean().default(false),
    /** Session grants expire after this many minutes. */
    grantMinutes: z.number().int().min(1).max(1440).default(60),
    policy: SecurityPolicySchema.prefault({}),
  })
  .strict();
export type SecuritySettings = z.infer<typeof SecuritySettingsSchema>;

export const defaultSecuritySettings = (): SecuritySettings => SecuritySettingsSchema.parse({});

/** The built-in level table of each named mode. Custom starts from balanced and applies the user's `levels`. */
export const MODE_LEVELS: Readonly<Record<"strict" | "balanced", Readonly<Record<Level, Effect>>>> = {
  strict: { "read-only": "allow", analyze: "allow", modify: "ask", command: "ask", dependency: "deny", git: "ask", external: "deny", admin: "ask" },
  balanced: { "read-only": "allow", analyze: "allow", modify: "ask", command: "ask", dependency: "ask", git: "ask", external: "ask", admin: "ask" },
};

const ORDER: Record<Effect, number> = { allow: 0, ask: 1, deny: 2 };
/** The stricter of two effects. */
export const stricter = (a: Effect, b: Effect): Effect => (ORDER[a] >= ORDER[b] ? a : b);

/** Mandatory floors: no mode, setting or project file can make these less strict. */
const FLOOR: Readonly<Partial<Record<Level, Effect>>> = { modify: "ask", command: "ask", dependency: "ask", git: "ask", external: "ask", admin: "ask" };

export interface EffectiveLevels {
  mode: SecurityMode;
  levels: Record<Level, Effect>;
  /** Plain-words notes about settings that were raised to a mandatory floor, or that are looser than balanced. */
  notes: string[];
}

export function effectiveLevels(s: SecuritySettings): EffectiveLevels {
  const notes: string[] = [];
  const base = s.mode === "strict" ? MODE_LEVELS.strict : MODE_LEVELS.balanced;
  const out = { ...base } as Record<Level, Effect>;
  if (s.mode === "custom") {
    for (const l of LEVELS) {
      const wanted = s.levels[l];
      if (!wanted) continue;
      const floor = FLOOR[l] ?? "allow";
      out[l] = stricter(wanted, floor);
      if (out[l] !== wanted) notes.push(`${l}: "${wanted}" was raised to "${out[l]}" because this level always needs approval`);
      if (ORDER[out[l]] < ORDER[base[l]]) notes.push(`${l}: looser than the balanced mode`);
    }
  }
  return { mode: s.mode, levels: out, notes };
}

export interface MergedPolicy {
  policy: SecurityPolicy;
  /** Project settings that were ignored because they would loosen a protection. */
  ignored: string[];
}

/**
 * Combine the user's global policy with a project policy. A project file can only ADD restrictions: more protected
 * paths, more blocked programs and hosts, deny/ask effects for MCP servers and tools, more denied plugin capabilities.
 * Everything that would loosen something (allowedHosts, an "allow" effect) is ignored and reported.
 */
export function mergePolicies(global: SecurityPolicy, project: SecurityPolicy | null): MergedPolicy {
  if (!project) return { policy: global, ignored: [] };
  const ignored: string[] = [];
  const uniq = (a: readonly string[], b: readonly string[]): string[] => [...new Set([...a, ...b])];
  if (project.network.allowedHosts.length) ignored.push("network.allowedHosts (a project cannot allow more hosts)");
  const servers: SecurityPolicy["mcp"]["servers"] = { ...global.mcp.servers };
  for (const [name, p] of Object.entries(project.mcp.servers)) {
    const g = servers[name] ?? { tools: {} };
    const merged: { effect?: Effect; tools: Record<string, Effect> } = { tools: { ...g.tools } };
    const se = p.effect ? stricter(p.effect, g.effect ?? "allow") : g.effect;
    if (p.effect === "allow") ignored.push(`mcp.servers.${name}.effect=allow (a project cannot allow a server)`);
    if (se) merged.effect = se;
    for (const [tool, e] of Object.entries(p.tools)) {
      if (e === "allow") ignored.push(`mcp.servers.${name}.tools.${tool}=allow (a project cannot allow a tool)`);
      merged.tools[tool] = stricter(e, g.tools[tool] ?? "allow");
    }
    servers[name] = merged;
  }
  return {
    policy: {
      protectedPaths: uniq(global.protectedPaths, project.protectedPaths),
      blockedPrograms: uniq(global.blockedPrograms, project.blockedPrograms),
      mcp: { servers },
      network: { allowedHosts: global.network.allowedHosts, blockedHosts: uniq(global.network.blockedHosts, project.network.blockedHosts) },
      plugins: { denyCapabilities: uniq(global.plugins.denyCapabilities, project.plugins.denyCapabilities) },
    },
    ignored,
  };
}

/** Compile a project-relative pattern ("*" within a folder, "**" across folders, a trailing "/" for a whole folder). */
export function patternToRegExp(pattern: string): RegExp {
  let p = pattern.replace(/\\/g, "/").replace(/^\.\//, "");
  if (p.endsWith("/")) p += "**";
  let re = "";
  for (let i = 0; i < p.length; i++) {
    const c = p[i] as string;
    if (c === "*") {
      if (p[i + 1] === "*") {
        re += ".*";
        i++;
        if (p[i + 1] === "/") i++;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  // A pattern without "/" matches the name at any depth ("*.pem", ".env.local").
  const anywhere = !p.includes("/");
  return new RegExp(`^${anywhere ? "(?:.*/)?" : ""}${re}$`, "i");
}

export function matchesAny(rel: string, patterns: readonly string[]): string | null {
  const norm = rel.replace(/\\/g, "/").replace(/^\.\//, "");
  for (const p of patterns) if (patternToRegExp(p).test(norm)) return p;
  return null;
}

export function hostMatches(host: string, patterns: readonly string[]): boolean {
  const h = host.toLowerCase();
  return patterns.some((p) => {
    const q = p.toLowerCase();
    return q.startsWith("*.") ? h === q.slice(2) || h.endsWith(q.slice(1)) : h === q;
  });
}
