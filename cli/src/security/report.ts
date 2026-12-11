import fs from "node:fs/promises";
import path from "node:path";
import { sensitiveReason } from "../filesystem/sensitive-files";
import { looksLikeSecretValue } from "../utils/redact";
import { SecurityEngine, MANDATORY_WRITE_PROTECTED } from "./engine";
import { LEVELS, LEVEL_DESCRIPTION, LEVEL_NUMBER } from "./types";
import { effectiveLevels } from "./policy";

export interface Check {
  id: string;
  label: string;
  status: "ok" | "warn" | "fail" | "info";
  detail: string;
  hint?: string;
}

export interface ReportEnv {
  engine: SecurityEngine;
  projectRoot: string | null;
  projectPolicyProblem: string | null;
  projectPolicyFile: string | null;
  platform: string;
  configDir: string;
  env: Readonly<Record<string, string | undefined>>;
}

const pad = (s: string, n: number): string => s.padEnd(n);

export function statusText(r: ReportEnv): string {
  const e = r.engine;
  const eff = e.levels();
  const m = e.policy();
  const lines = [`Security mode: ${eff.mode}`, `Project: ${r.projectRoot ?? "(none)"}`, `Project policy: ${r.projectPolicyFile ?? "none"}${r.projectPolicyProblem ? ` — ${r.projectPolicyProblem}` : ""}`, "", "Permission levels (effective):"];
  for (const l of LEVELS) lines.push(`  ${LEVEL_NUMBER[l]}. ${pad(l, 11)} ${pad(eff.levels[l], 6)} ${LEVEL_DESCRIPTION[l]}`);
  for (const n of eff.notes) lines.push(`  note: ${n}`);
  for (const i of m.ignored) lines.push(`  ignored project setting: ${i}`);
  lines.push("", `Protected paths: ${MANDATORY_WRITE_PROTECTED.length} built in, ${m.policy.protectedPaths.length} configured (plus secret/key files, always)`);
  lines.push(`Active grants: ${e.grants.list().length}`);
  lines.push(`Audit log: ${e.settings.audit.enabled ? `on, kept ${e.settings.audit.retentionDays} days` : "OFF"}`);
  if (e.taint.tainted) lines.push(`Caution: text from ${e.taint.sources.join(", ")} looked like instructions to the AI; changes now need approval every time.`);
  lines.push("", 'Note: "allow" never skips the normal approval steps for file changes, commands, Git changes or external tools; it only means this layer adds no extra question.');
  return lines.join("\n");
}

export function permissionsText(r: ReportEnv): string {
  const eff = effectiveLevels(r.engine.settings);
  const lines = ["Level            Effect  What it covers", ...LEVELS.map((l) => `${LEVEL_NUMBER[l]}. ${pad(l, 12)} ${pad(eff.levels[l], 7)} ${LEVEL_DESCRIPTION[l]}`)];
  lines.push("", "Modes: strict (dependency changes and external services are off), balanced (default, everything beyond reading asks), custom (your own per-level settings).", "Change with: zg config set security.mode <strict|balanced|custom>   zg config set security.levels.<level> <allow|ask|deny>   (custom mode)", "Always on, in every mode: protected files, project boundary, blocked commands, network checks, approvals for changes.");
  return lines.join("\n");
}

export function grantsText(e: SecurityEngine): string {
  const g = e.grants.list();
  if (!g.length) return "No remembered approvals. (Each approval so far was for one operation only.)";
  return ["Remembered approvals (each covers exactly the operation shown):", ...g.map((x) => `  ${x.id}  ${x.persistent ? "saved " : "session"}  level ${x.level}  ${x.label}${x.expiresAt ? `  (expires ${x.expiresAt})` : ""}`), "", "Revoke one: zg security revoke <id>    Revoke all: zg security revoke all"].join("\n");
}

export async function auditText(e: SecurityEngine, o: { limit?: number; status?: string } = {}): Promise<string> {
  const rows = await e.audit.read({ limit: o.limit ?? 30, ...(o.status ? { status: o.status as never } : {}) });
  const v = await e.audit.verify();
  const lines = rows.length ? rows.map((r) => `${r.ts.slice(0, 19)}  ${pad(r.status, 14)} L${LEVEL_NUM(r.level)} ${pad(r.resource, 8)} ${r.operation}: ${r.target.slice(0, 70)}  [${r.rule}]${r.note ? `  ${r.note.slice(0, 60)}` : ""}`) : ["(no records yet)"];
  lines.push("", `Log integrity: ${v.ok ? `chain intact (${v.records} records)` : `PROBLEM at record ${v.brokenAt}: ${v.problem}`}`, `File: ${e.audit.file ?? "(memory only)"}`);
  if (e.audit.writeProblem) lines.push(`Warning: the log file could not be written (${e.audit.writeProblem}); records are kept in memory only.`);
  lines.push("Export: zg security audit --export json|csv");
  return lines.join("\n");
}
const LEVEL_NUM = (l: string): string => String((LEVEL_NUMBER as Record<string, number>)[l] ?? "-");

export function protectedPathsText(r: ReportEnv): string {
  const m = r.engine.policy().policy;
  return [
    "Always protected (cannot be changed):",
    ...MANDATORY_WRITE_PROTECTED.map((p) => `  ${p}   never written`),
    "  .env, .env.*, *.pem, *.key, id_rsa*, .npmrc, .netrc, cloud/SSH credential folders, service-account keys   never read or written",
    "",
    `Configured (global): ${m.protectedPaths.length ? "" : "none"}`,
    ...m.protectedPaths.map((p) => `  ${p}`),
    "Project policy can add patterns in .zg/security.json (it can never remove one).",
  ].join("\n");
}

export function policiesText(r: ReportEnv): string {
  const m = r.engine.policy();
  const p = m.policy;
  const servers = Object.entries(p.mcp.servers).map(([n, s]) => `  mcp ${n}: ${s.effect ?? "default"}${Object.keys(s.tools).length ? `, tools ${Object.entries(s.tools).map(([t, e]) => `${t}=${e}`).join(" ")}` : ""}`);
  return ["Effective policy (global + project, project can only tighten):", `  blocked programs: ${p.blockedPrograms.join(", ") || "none extra"}`, `  blocked hosts: ${p.network.blockedHosts.join(", ") || "none"}`, `  allowed hosts: ${p.network.allowedHosts.join(", ") || "none"}`, `  denied plugin capabilities: ${p.plugins.denyCapabilities.join(", ") || "none"}`, ...(servers.length ? servers : ["  mcp: no per-server rules"]), ...m.ignored.map((i) => `  ignored from project: ${i}`)].join("\n");
}

const SKIP = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage"]);

export interface SecretScan {
  sensitiveFiles: string[];
  contentHits: string[];
  envIgnored: boolean | null;
  scanned: number;
  truncated: boolean;
}

/** Looks for secret-looking files and values in the project. Reports file names and line numbers only, never the values. */
export async function scanProjectSecrets(root: string, limit = 800): Promise<SecretScan> {
  const out: SecretScan = { sensitiveFiles: [], contentHits: [], envIgnored: null, scanned: 0, truncated: false };
  const gi = await fs.readFile(path.join(root, ".gitignore"), "utf8").catch(() => null);
  if (gi !== null) out.envIgnored = gi.split(/\r?\n/).some((l) => /^\/?\.env(\*|\.\*)?$/.test(l.trim()) || l.trim() === ".env*");
  const queue: { dir: string; rel: string; depth: number }[] = [{ dir: root, rel: "", depth: 0 }];
  while (queue.length) {
    const cur = queue.shift()!;
    const entries = await fs.readdir(cur.dir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      const rel = cur.rel ? `${cur.rel}/${ent.name}` : ent.name;
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (!SKIP.has(ent.name) && cur.depth < 6) queue.push({ dir: path.join(cur.dir, ent.name), rel, depth: cur.depth + 1 });
        continue;
      }
      if (!ent.isFile()) continue;
      if (++out.scanned > limit) {
        out.truncated = true;
        return out;
      }
      if (sensitiveReason(rel)) {
        out.sensitiveFiles.push(rel);
        continue; // never opened
      }
      const abs = path.join(cur.dir, ent.name);
      const st = await fs.stat(abs).catch(() => null);
      if (!st || st.size > 200_000) continue;
      const text = await fs.readFile(abs, "utf8").catch(() => "");
      if (text.includes("\0")) continue;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length && out.contentHits.length < 50; i++) if (looksLikeSecretValue(lines[i] as string)) out.contentHits.push(`${rel}:${i + 1}`);
    }
  }
  return out;
}

export async function secretsText(r: ReportEnv): Promise<string> {
  const names = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OLLAMA_API_KEY"];
  const lines = [
    "How zg handles credentials:",
    "  - API keys come from environment variables or the OS key store; zg never writes them to its config, sessions, memory or logs.",
    "  - Secrets in output, logs, audit records and the command history are redacted by pattern (a heuristic, not a guarantee).",
    "  - Commands do not inherit your provider keys (they are removed from the environment passed to them).",
    "  - zg can keep a key in the operating system's own key store (macOS Keychain, Linux Secret Service via secret-tool, Windows DPAPI) when you run `zg auth set`; it has no vault of its own. An environment variable always wins over a saved key. Where no key store exists (for example Termux) use environment variables.",
    "",
    "Provider key variables (names only, values are never shown):",
    ...names.map((n) => `  ${pad(n, 18)} ${r.env[n] ? "set" : "not set"}`),
  ];
  if (r.projectRoot) {
    const s = await scanProjectSecrets(r.projectRoot);
    lines.push("", `Project scan (${s.scanned} files${s.truncated ? ", stopped at the limit" : ""}):`);
    lines.push(s.sensitiveFiles.length ? `  secret-type files present (never read by zg): ${s.sensitiveFiles.slice(0, 15).join(", ")}${s.sensitiveFiles.length > 15 ? ", …" : ""}` : "  no secret-type files found");
    if (s.envIgnored === false && s.sensitiveFiles.some((f) => /(^|\/)\.env/.test(f))) lines.push("  warning: .gitignore does not list .env files; they could be committed by mistake.");
    lines.push(s.contentHits.length ? `  possible secrets inside files (file:line, value not shown): ${s.contentHits.slice(0, 15).join(", ")}` : "  no secret-looking values found in text files");
  }
  lines.push("", "If a key leaked: revoke it at the provider, create a new one, update your environment variable. zg holds no copy to rotate.");
  return lines.join("\n");
}

export async function doctorChecks(r: ReportEnv): Promise<Check[]> {
  const e = r.engine;
  const eff = e.levels();
  const out: Check[] = [{ id: "sec-mode", label: "Security mode", status: eff.notes.some((n) => n.includes("looser")) ? "warn" : "ok", detail: eff.mode + (eff.notes.length ? ` (${eff.notes.length} note${eff.notes.length === 1 ? "" : "s"}: see zg security status)` : "") }];
  out.push({ id: "sec-audit", label: "Audit log", status: !e.settings.audit.enabled ? "warn" : e.audit.writeProblem ? "warn" : "ok", detail: !e.settings.audit.enabled ? "turned off" : e.audit.writeProblem ? `not writable: ${e.audit.writeProblem}` : await e.audit.permissionNote(), ...(!e.settings.audit.enabled ? { hint: "zg config set security.audit.enabled true" } : {}) });
  const v = await e.audit.verify();
  out.push({ id: "sec-chain", label: "Audit integrity", status: v.ok ? "ok" : "fail", detail: v.ok ? `${v.records} records, chain intact` : `broken at record ${v.brokenAt}: ${v.problem}` });
  if (r.projectPolicyProblem) out.push({ id: "sec-project", label: "Project policy", status: "warn", detail: r.projectPolicyProblem });
  out.push({ id: "sec-platform", label: "Platform checks", status: "info", detail: r.platform === "windows" ? "Windows: file permission (mode) checks are not available; credential files are protected by the folder's ACLs, which zg does not inspect" : "POSIX file permissions are checked for zg's own files" });
  if (r.platform !== "windows") {
    const st = await fs.stat(r.configDir).catch(() => null);
    if (st) out.push({ id: "sec-configdir", label: "zg data folder", status: (st.mode & 0o077) === 0 ? "ok" : "warn", detail: (st.mode & 0o077) === 0 ? "private to your user" : `readable by others (mode ${(st.mode & 0o777).toString(8)})`, ...((st.mode & 0o077) === 0 ? {} : { hint: `chmod 700 "${r.configDir}"` }) });
  }
  out.push({ id: "sec-secrets", label: "Credential storage", status: "info", detail: "environment variables, or the OS key store when saved with `zg auth set` (see: zg security secrets)" });
  return out;
}
