import { randomBytes } from "node:crypto";
import { sensitiveReason } from "../filesystem/sensitive-files";
import { redactSecrets } from "../utils/redact";
import { AuditLog, type AuditStatus } from "./audit";
import { buildApproval, type ApprovalChoice, type ApprovalRequest } from "./approval";
import { GrantStore, type Grant } from "./grants";
import { TaintTracker, scanText, warningFor } from "./injection";
import { validateUrl } from "./network";
import { effectiveLevels, hostMatches, matchesAny, mergePolicies, stricter, type MergedPolicy, type SecurityPolicy, type SecuritySettings } from "./policy";
import { currentTask } from "./context";
import { LEVELS, LEVEL_NUMBER, SecurityError, riskAtLeast, type Effect, type Level, type Risk, type ScanResult, type SecurityDecision, type SecurityGuard, type SecurityRequest } from "./types";

/** Paths no setting can open for writing: repository internals, zg's own project policy, installed packages. */
export const MANDATORY_WRITE_PROTECTED: readonly string[] = [".git/**", ".zg/**", "node_modules/**"];
/** File names that hold zg's own security state; reading them is fine, writing them is administrative. */
const ADMIN_PATHS: readonly string[] = [".zg/**"];

export interface EngineDeps {
  settings: () => SecuritySettings;
  /** The project's own policy (restrict-only), or null. */
  projectPolicy: () => SecurityPolicy | null;
  audit: AuditLog;
  grants: GrantStore;
  session?: string;
  now?: () => Date;
}

const WRITE_LEVELS: ReadonlySet<Level> = new Set<Level>(["modify", "dependency", "git", "admin"]);

/**
 * The single place that decides whether a sensitive operation may happen. Every guard in the file system, command, Git, MCP,
 * plugin and agent layers calls `authorize`. The engine can only make things stricter than the layer's own checks: those
 * checks (and the user's approval prompts) still run afterwards, and "allow" here never skips them.
 */
export class SecurityEngine implements SecurityGuard {
  readonly session: string;
  readonly taint = new TaintTracker();
  readonly #d: EngineDeps;
  readonly #now: () => Date;
  #n = 0;

  constructor(deps: EngineDeps) {
    this.#d = deps;
    this.#now = deps.now ?? (() => new Date());
    this.session = deps.session ?? randomBytes(4).toString("hex");
  }

  get audit(): AuditLog {
    return this.#d.audit;
  }
  get grants(): GrantStore {
    return this.#d.grants;
  }
  get settings(): SecuritySettings {
    return this.#d.settings();
  }

  policy(): MergedPolicy {
    return mergePolicies(this.settings.policy, this.#d.projectPolicy());
  }

  levels(): ReturnType<typeof effectiveLevels> {
    return effectiveLevels(this.settings);
  }

  #id(): string {
    return `d${++this.#n}-${randomBytes(3).toString("hex")}`;
  }

  /** Pure decision: no side effects, no audit. */
  evaluate(r0: SecurityRequest): SecurityDecision {
    const r = this.#norm(r0);
    const id = this.#id();
    const eff = this.levels();
    const pol = this.policy().policy;
    const base: SecurityDecision = { id, effect: eff.levels[r.level], reasons: [], rule: `mode:${eff.mode}`, level: r.level, risk: r.risk ?? "low", mandatory: false, rememberable: true };
    const deny = (reason: string, rule: string, mandatory: boolean): SecurityDecision => ({ ...base, effect: "deny", reasons: [reason], rule, mandatory, rememberable: false });

    // ---- mandatory protections: no mode, project file or grant changes these ----
    if (!LEVELS.includes(r.level)) return deny(`unknown permission level "${String(r.level)}"`, "mandatory:unknown-level", true);
    if (r.level === "admin" && r.actor !== "user") return deny(`administrative operations can only be requested by you, not by ${r.actor === "ai" ? "the AI" : `an ${r.actor}`}`, "mandatory:admin-user-only", true);
    if (r.ceiling && !r.ceiling.includes(r.level)) return deny(`this task was not given the "${r.level}" permission (privilege escalation is not allowed)`, "mandatory:ceiling", true);
    if (r.resource === "file") {
      if (r.outsideWorkspace) return deny("the path is outside the project folder", "mandatory:workspace-boundary", true);
      const writes = WRITE_LEVELS.has(r.level);
      const rel = r.target.replace(/\\/g, "/");
      const why = sensitiveReason(rel) ?? (r.sensitive ? "the file looks like it holds secrets" : null);
      if (why && (writes || r.actor !== "user")) return deny(`${rel} is protected: ${why}`, "mandatory:sensitive-file", true);
      if (writes) {
        const hit = matchesAny(rel, MANDATORY_WRITE_PROTECTED);
        if (hit) return deny(`${rel} is protected (${hit}) and is never modified by zg`, "mandatory:protected-path", true);
      }
      const cfg = matchesAny(rel, pol.protectedPaths);
      if (cfg && (writes || r.actor !== "user")) return deny(`${rel} matches the protected path pattern "${cfg}"`, "policy:protected-path", false);
    }
    if (r.resource === "command") {
      if (r.risk === "critical") return deny("this command is blocked as too dangerous to run", "mandatory:blocked-command", true);
      const prog = r.target.toLowerCase().replace(/\.(exe|cmd|bat)$/, "");
      if (pol.blockedPrograms.some((b) => b.toLowerCase() === prog)) return deny(`the program "${prog}" is blocked by your security policy`, "policy:blocked-program", false);
    }
    if (r.resource === "network" || r.resource === "mcp") {
      const url = r.resource === "network" ? r.detail ?? r.target : null;
      if (url) {
        const c = validateUrl(url, { allowedHosts: pol.network.allowedHosts, blockedHosts: pol.network.blockedHosts });
        if (!c.ok) return deny(c.problems[0] ?? "the address is not allowed", "mandatory:network", true);
      }
    }
    if (r.resource === "mcp" && r.server) {
      const s = pol.mcp.servers[r.server];
      const toolEffect = r.tool ? s?.tools[r.tool] : undefined;
      if (s?.effect === "deny" || toolEffect === "deny") return deny(`${r.server}${r.tool ? `/${r.tool}` : ""} is denied by your security policy`, "policy:mcp", false);
    }
    if (r.resource === "plugin" && r.detail && pol.plugins.denyCapabilities.includes(r.detail)) return deny(`the plugin capability "${r.detail}" is denied by your security policy`, "policy:plugin-capability", false);

    // ---- configured level effect, then things that can only raise it ----
    let effect: Effect = eff.levels[r.level];
    let rule = base.rule;
    const reasons: string[] = [];
    if (effect === "deny") {
      return { ...base, effect, reasons: [`${r.level} operations (level ${LEVEL_NUMBER[r.level]}) are turned off in ${eff.mode} mode`], rule, rememberable: false };
    }
    let rememberable = true;
    let risk: Risk = r.risk ?? "low";
    if (r.destructive && !riskAtLeast(risk, "high")) risk = "high";
    if (r.outsideWorkspace || r.sensitive) {
      rememberable = false;
      effect = stricter(effect, "ask");
    }
    if (riskAtLeast(risk, "high") || r.destructive) {
      rememberable = false;
      effect = stricter(effect, "ask");
      reasons.push(`${risk} risk${r.destructive ? " and destructive" : ""}: needs your approval each time`);
      rule = "risk";
    }
    if (r.resource === "mcp" && r.server) {
      const s = pol.mcp.servers[r.server];
      const e = stricter(s?.effect ?? "allow", r.tool ? s?.tools[r.tool] ?? "allow" : "allow");
      if (e === "ask") {
        effect = stricter(effect, "ask");
        reasons.push(`your security policy asks before using ${r.server}${r.tool ? `/${r.tool}` : ""}`);
        rule = "policy:mcp";
      }
    }
    if (r.actor !== "user" && LEVEL_NUMBER[r.level] >= LEVEL_NUMBER.modify && effect === "allow") {
      effect = "ask";
      reasons.push(`a request from ${r.actor === "ai" ? "the AI" : r.actor} always needs your approval`);
      rule = "actor";
    }
    if (this.taint.tainted && LEVEL_NUMBER[r.level] >= LEVEL_NUMBER.modify) {
      effect = stricter(effect, "ask");
      rememberable = false;
      reasons.push(`text from ${this.taint.sources.join(", ")} looked like instructions to the AI, so this needs your approval each time`);
      rule = "taint";
    }
    if (!this.settings.allowSessionGrants || eff.mode === "strict") rememberable = false;
    if (r.level === "admin") rememberable = false;

    const out: SecurityDecision = { ...base, effect, reasons: reasons.length ? reasons : [effect === "allow" ? `${r.level} is allowed` : `${r.level} operations need your approval`], rule, risk, rememberable };
    if (effect === "ask" && rememberable) {
      const g = this.#d.grants.find(r);
      if (g) return { ...out, effect: "allow", reasons: [`you approved this earlier (${g.label})`], rule: `grant:${g.id}`, viaGrant: g.id };
    }
    return out;
  }

  async #record(r: SecurityRequest, d: SecurityDecision, status: AuditStatus, note?: string): Promise<void> {
    await this.#d.audit.append({ id: d.id, status, operation: r.operation, level: r.level, resource: r.resource, target: r.resource === "command" ? `${r.target}${r.detail ? ` :: ${redactSecrets(r.detail)}` : ""}` : r.target, component: r.component, actor: r.actor, rule: d.rule, risk: d.risk, session: this.session, ...(r.task ? { task: r.task } : {}), ...(note ? { note } : {}) });
  }

  /** Inside an agent task every request is the agent's: it gets the task's ceiling and can never be treated as the user's. */
  #norm(r: SecurityRequest): SecurityRequest {
    const t = currentTask();
    if (!t) return r;
    const ceiling = r.ceiling ? r.ceiling.filter((l) => t.ceiling.includes(l)) : t.ceiling;
    return { ...r, actor: r.actor === "user" ? "agent" : r.actor, ceiling, task: r.task ?? t.task };
  }

  async authorize(r0: SecurityRequest, opts: { approved?: boolean } = {}): Promise<SecurityDecision> {
    const r = this.#norm(r0);
    await this.#d.grants.load();
    const d = this.evaluate(r);
    if (d.effect === "deny") {
      await this.#record(r, d, "denied", d.reasons[0]);
      throw new SecurityError(d);
    }
    if (d.effect === "ask" && !opts.approved) {
      await this.#record(r, d, "needs-approval", d.reasons[0]);
      throw new SecurityError({ ...d }, "This needs your approval. Approve it in the normal approval step, then it will run.");
    }
    // Ordinary allowed reads are not audited (they would drown out everything else); every refusal and every change is.
    if (d.effect === "allow" && (r.level === "read-only" || r.level === "analyze")) return d;
    const status: AuditStatus = d.effect === "ask" ? "approved" : "allowed";
    const final: SecurityDecision = d.effect === "ask" ? { ...d, effect: "allow", reasons: [...d.reasons, "approved by you"] } : d;
    await this.#record(r, final, status, d.viaGrant ? `grant ${d.viaGrant}` : undefined);
    return final;
  }

  async complete(d: SecurityDecision, outcome: "completed" | "failed", note?: string): Promise<void> {
    await this.#d.audit.append({ id: d.id, status: outcome, operation: "outcome", level: d.level, resource: "-", target: "-", component: "-", actor: "-", rule: d.rule, risk: d.risk, session: this.session, ...(note ? { note } : {}) });
  }

  /** What the user is shown for a request that needs approval. */
  approvalFor(r: SecurityRequest): ApprovalRequest {
    const d = this.evaluate(r);
    const s = this.settings;
    return buildApproval(r, d, { sessionGrants: s.allowSessionGrants && this.levels().mode !== "strict", persistentGrants: s.allowPersistentGrants && this.levels().mode !== "strict", tainted: this.taint.tainted });
  }

  /**
   * Apply the user's choice. Only "once", "session" and "always" mean yes; everything else (including a choice that was
   * not offered) means no. Remembered grants cover exactly this operation, target and command, never anything else.
   */
  async resolve(r: SecurityRequest, choice: ApprovalChoice): Promise<{ approved: boolean; grant?: Grant }> {
    const offered = this.approvalFor(r).choices;
    if (!offered.includes(choice)) return { approved: false };
    if (choice === "once") return { approved: true };
    if (choice === "session" || choice === "always") {
      const scope = r.server && r.tool && r.risk === "low" ? "tool" : "exact";
      const grant = await this.#d.grants.add(r, scope, { persistent: choice === "always", minutes: this.settings.grantMinutes, label: `${r.operation}: ${redactSecrets(r.detail ?? r.target).slice(0, 120)}` });
      await this.#d.audit.append({ id: grant.id, status: "info", operation: `remember (${choice})`, level: r.level, resource: r.resource, target: r.target, component: "security", actor: "user", rule: "grant", risk: r.risk ?? "low", session: this.session });
      return { approved: true, grant };
    }
    return { approved: false };
  }

  /** Scan text from an outside source. Suspicious wording raises caution for the rest of the session and is audited (rule names only). */
  scanUntrusted(source: string, text: string): ScanResult {
    const r = scanText(source, text);
    if (r.findings.length) {
      this.taint.note(r);
      void this.#d.audit.append({ id: this.#id(), status: "info", operation: "untrusted text", level: "read-only", resource: "-", target: source, component: "injection-scanner", actor: "-", rule: [...new Set(r.findings.map((f) => f.rule))].join(","), risk: r.suspicious ? "medium" : "low", session: this.session });
    }
    return r;
  }

  /** The warning to show above untrusted text, or "". */
  warningFor(r: ScanResult): string {
    return warningFor(r);
  }

  /** Test or check a host against the effective network policy (used by `zg security doctor` and URL guards). */
  hostAllowed(host: string): boolean {
    const p = this.policy().policy.network;
    return !hostMatches(host, p.blockedHosts);
  }
}
