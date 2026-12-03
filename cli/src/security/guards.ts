import type { CommandRisk } from "../execution/command-types";
import { redactSecrets } from "../utils/redact";
import type { Level, Risk, SecurityRequest } from "./types";

const DEPENDENCY_PROGRAMS = new Set(["npm", "pnpm", "yarn", "bun", "pip", "pip3", "pipx", "poetry", "uv", "cargo", "go", "gem", "bundle", "composer", "dotnet", "nuget", "apt", "apt-get", "dnf", "yum", "pacman", "apk", "brew", "choco", "winget", "scoop", "pkg"]);
const DEPENDENCY_VERBS = /^(install|i|add|remove|rm|uninstall|update|upgrade|up|ci|get|dedupe|prune|link|unlink|publish)$/;

const baseName = (p: string): string => p.replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();

const RISK: Record<CommandRisk, Risk> = { low: "low", medium: "medium", high: "high", blocked: "critical" };

export interface CommandLike {
  display: string;
  request: { spec: { kind: "direct"; program: string; args: string[] } | { kind: "shell"; line: string }; source: string; purpose: string; expectedEffect: string };
  cwdRel: string;
  assessment: { risk: CommandRisk; reasons: string[]; usesShell: boolean };
}

/** Commands that install, update or remove packages are level 5 (dependency management); everything else is level 4. */
export function commandLevel(spec: CommandLike["request"]["spec"]): Level {
  if (spec.kind === "direct") {
    const prog = baseName(spec.program);
    const verb = spec.args.find((a) => !a.startsWith("-"));
    if (DEPENDENCY_PROGRAMS.has(prog) && verb && DEPENDENCY_VERBS.test(verb)) return "dependency";
    if ((prog === "pip" || prog === "pip3" || prog === "python" || prog === "python3") && spec.args.includes("pip") && spec.args.some((a) => /^(install|uninstall)$/.test(a))) return "dependency";
    return "command";
  }
  return /\b(npm|pnpm|yarn|pip3?|cargo|apt(-get)?|brew|gem|composer)\s+(install|add|remove|uninstall|update|upgrade|i)\b/.test(spec.line) ? "dependency" : "command";
}

export function commandRequest(p: CommandLike, actor: SecurityRequest["actor"] = "user"): SecurityRequest {
  const spec = p.request.spec;
  const risk = RISK[p.assessment.risk];
  return {
    level: commandLevel(spec),
    operation: p.assessment.usesShell ? "run shell command" : "run command",
    resource: "command",
    target: spec.kind === "direct" ? baseName(spec.program) : "shell",
    detail: redactSecrets(p.display).slice(0, 1000),
    component: "command-engine",
    actor: p.request.source === "agent" || p.request.source === "ai-proposed" ? "ai" : actor,
    risk: p.assessment.usesShell && risk === "low" ? "medium" : risk,
    reason: p.request.purpose,
    consequences: p.request.expectedEffect,
  };
}

export function fileRequest(rel: string, op: "create" | "edit" | "delete" | "rename" | "move" | "read", extra: Partial<SecurityRequest> = {}): SecurityRequest {
  const read = op === "read";
  return {
    level: read ? "analyze" : "modify",
    operation: read ? "read file" : `${op} file`,
    resource: "file",
    target: rel,
    component: "filesystem",
    actor: read ? "ai" : "user",
    risk: op === "delete" ? "high" : "low",
    destructive: op === "delete",
    ...extra,
  };
}
