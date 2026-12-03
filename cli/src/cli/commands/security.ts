import type { Command } from "commander";
import { ZgError } from "../../utils/errors";
import { redactSecrets } from "../../utils/redact";
import { auditText, grantsText, permissionsText, policiesText, protectedPathsText, doctorChecks, secretsText, statusText } from "../../security/report";
import { defaultSecuritySettings } from "../../security/policy";
import type { CliContext } from "../context";
import { confirm } from "../memory-context";
import { openSecEnv } from "../sec-context";

export function registerSecurity(program: Command, ctx: CliContext): void {
  const say = (t: string): void => ctx.stdout(redactSecrets(t));
  const sec = program.command("security").description("Permissions, approvals, protected files, audit log and secret handling");
  sec.action(async () => say(statusText((await openSecEnv(ctx)).report)));
  sec.command("status").description("Active security mode and effective permissions").action(async () => say(statusText((await openSecEnv(ctx)).report)));
  sec.command("permissions").description("The eight permission levels and what each allows").action(async () => say(permissionsText((await openSecEnv(ctx)).report)));
  sec.command("policies").description("Effective policy (global settings plus the project policy)").action(async () => say(policiesText((await openSecEnv(ctx)).report)));
  sec.command("protected-paths").description("Files and folders zg will not change or read").action(async () => say(protectedPathsText((await openSecEnv(ctx)).report)));
  sec.command("secrets").description("How credentials are handled, and a scan of this project for secrets").action(async () => say(await secretsText((await openSecEnv(ctx)).report)));
  sec.command("grants").description("Remembered approvals (saved ones; session approvals live only inside a chat)").action(async () => {
    const { report } = await openSecEnv(ctx);
    await report.engine.grants.load();
    say(grantsText(report.engine));
  });
  sec.command("revoke <id>").description('Revoke a remembered approval by id, or "all"').action(async (id: string) => {
    const { report } = await openSecEnv(ctx);
    await report.engine.grants.load();
    const n = await report.engine.grants.revoke(id);
    if (n === 0) throw new ZgError(`No remembered approval "${id}".`, { hint: "See them with: zg security grants" });
    await report.engine.audit.append({ id: `rv-${id}`.slice(0, 40), status: "info", operation: "revoke grant", level: "admin", resource: "config", target: id, component: "cli", actor: "user", rule: "grant", risk: "low", session: report.engine.session });
    say(`Revoked ${n} remembered approval${n === 1 ? "" : "s"}.`);
  });
  sec
    .command("audit")
    .description("Show the audit log (every refusal, approval and change)")
    .option("--limit <n>", "how many records to show", "30")
    .option("--status <s>", "only denied | approved | allowed | completed | failed | needs-approval | info")
    .option("--export <format>", "print the whole log as json or csv")
    .option("--prune", "remove records older than the retention period")
    .action(async (o: { limit: string; status?: string; export?: string; prune?: boolean }) => {
      const { report } = await openSecEnv(ctx);
      const e = report.engine;
      if (o.export) {
        if (o.export !== "json" && o.export !== "csv") throw new ZgError('Choose --export json or --export csv.');
        ctx.stdout((await e.audit.export(o.export)).trimEnd());
        return;
      }
      if (o.prune) {
        const n = await e.audit.prune();
        await e.audit.append({ id: "prune", status: "info", operation: "prune audit log", level: "admin", resource: "config", target: `${n} records`, component: "cli", actor: "user", rule: "retention", risk: "low", session: e.session });
        say(`Removed ${n} record${n === 1 ? "" : "s"} older than ${e.settings.audit.retentionDays} days.`);
        return;
      }
      const limit = Number(o.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new ZgError("--limit must be a whole number from 1 to 1000.");
      say(await auditText(e, { limit, ...(o.status ? { status: o.status } : {}) }));
    });
  sec.command("doctor").description("Check the security setup on this computer").action(async () => {
    const { report } = await openSecEnv(ctx);
    for (const c of await doctorChecks(report)) say(`${c.status === "ok" ? "[ok]  " : c.status === "warn" ? "[warn]" : c.status === "fail" ? "[fail]" : "[info]"} ${c.label}: ${c.detail}${c.hint ? `\n        hint: ${c.hint}` : ""}`);
  });
  sec
    .command("reset")
    .description("Put security settings back to the defaults (balanced mode) and revoke all remembered approvals. The audit log is kept.")
    .option("--yes", "do not ask")
    .action(async (o: { yes?: boolean }) => {
      const ok = await confirm(ctx, "Reset security settings to the defaults and revoke all remembered approvals?", o.yes === true);
      if (!ok) return say("Nothing was changed.");
      const { report, config } = await openSecEnv(ctx);
      await ctx.manager.save({ ...config, security: defaultSecuritySettings() });
      await report.engine.grants.load();
      await report.engine.grants.revoke("all");
      await report.engine.audit.append({ id: "reset", status: "info", operation: "reset security settings", level: "admin", resource: "config", target: "security", component: "cli", actor: "user", rule: "reset", risk: "medium", session: report.engine.session });
      say("Security settings are back to the defaults (balanced mode). Remembered approvals were revoked. The audit log was kept.");
    });
}
