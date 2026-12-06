import { auditText, grantsText, permissionsText, policiesText, protectedPathsText, secretsText, statusText } from "../security/report";
import type { OutputBlock } from "./output";
import type { SlashCommand, SlashContext } from "./slash-commands";

const notice = (level: "info" | "warn" | "error", text: string): OutputBlock => ({ kind: "notice", level, text });
const body = (title: string, text: string): OutputBlock => ({ kind: "fs-view", title, lines: text.split("\n"), diff: false });

const HELP = [
  "/security                show the mode and effective permissions",
  "/security status         same as above",
  "/security permissions    the eight permission levels",
  "/security grants         remembered approvals",
  "/security revoke <id|all>  revoke remembered approvals (takes effect immediately)",
  "/security audit [n]      the last n audit records (default 20) and the log integrity check",
  "/security policies       effective policy (global + project)",
  "/security protected-paths  what zg will not change or read",
  "/security secrets        credential handling and a project scan",
  "Changing the mode or levels is done outside the chat: zg config set security.mode <strict|balanced|custom>",
].join("\n");

async function run(args: string, ctx: SlashContext): Promise<{ blocks: OutputBlock[] }> {
  const env = ctx.sec;
  if (!env) return { blocks: [notice("warn", "The security system is not available in this session.")] };
  const [sub = "status", ...rest] = args.trim().split(/\s+/).filter(Boolean);
  switch (sub.toLowerCase()) {
    case "status":
      return { blocks: [body("Security", statusText(env))] };
    case "permissions":
      return { blocks: [body("Permissions", permissionsText(env))] };
    case "policies":
      return { blocks: [body("Policies", policiesText(env))] };
    case "protected-paths":
      return { blocks: [body("Protected paths", protectedPathsText(env))] };
    case "secrets":
      return { blocks: [body("Secrets", await secretsText(env))] };
    case "grants":
      return { blocks: [body("Remembered approvals", grantsText(env.engine))] };
    case "revoke": {
      const id = rest[0];
      if (!id) return { blocks: [notice("warn", "Usage: /security revoke <id|all>")] };
      const n = await env.engine.grants.revoke(id);
      if (n === 0) return { blocks: [notice("warn", `No remembered approval "${id}". See: /security grants`)] };
      await env.engine.audit.append({ id: `rv-${id}`.slice(0, 40), status: "info", operation: "revoke grant", level: "admin", resource: "config", target: id, component: "chat", actor: "user", rule: "grant", risk: "low", session: env.engine.session });
      return { blocks: [notice("info", `Revoked ${n} remembered approval${n === 1 ? "" : "s"}.`)] };
    }
    case "audit": {
      const n = Number(rest[0] ?? 20);
      return { blocks: [body("Audit log", await auditText(env.engine, { limit: Number.isInteger(n) && n > 0 && n <= 200 ? n : 20 }))] };
    }
    case "help":
      return { blocks: [body("Security commands", HELP)] };
    default:
      return { blocks: [notice("warn", `Unknown: /security ${sub}. Try /security help`)] };
  }
}

export const secCommands: SlashCommand[] = [{ name: "security", summary: "Security: /security [status|permissions|grants|revoke|audit|policies|protected-paths|secrets|help]", run: (args, ctx) => run(args, ctx) }];
