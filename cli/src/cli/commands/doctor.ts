import type { Command } from "commander";
import { runDiagnostics, type Check, type CheckStatus } from "../../core/diagnostics";
import { describeProviderStatus, getProvider } from "../../providers/registry";
import { createStyle } from "../../ui/style";
import { redactSecrets } from "../../utils/redact";
import type { CliContext } from "../context";

const SYMBOLS: Record<CheckStatus, { unicode: string; ascii: string }> = {
  pass: { unicode: "✔", ascii: "[ok]" },
  warn: { unicode: "!", ascii: "[warn]" },
  fail: { unicode: "✖", ascii: "[fail]" },
  info: { unicode: "•", ascii: "[info]" },
};

export function registerDoctor(program: Command, ctx: CliContext): void {
  program
    .command("doctor")
    .description("Check this system and your configuration")
    .option("--json", "print machine-readable JSON")
    .action(async (opts: { json?: boolean }) => {
      const report = await runDiagnostics(ctx.platform, ctx.configDir);
      report.checks.push(await providerCheck(ctx));
      report.checks.push(...(await mcpChecks(ctx)));
      report.checks.push(...(await extensionChecks(ctx)));
      report.checks.push(...(await advancedChecks(ctx)));
      report.checks.push(...(await securityChecks(ctx)));

      if (opts.json) {
        ctx.stdout(redactSecrets(JSON.stringify(report, null, 2)));
      } else {
        const style = createStyle(ctx.platform.terminal);
        const paint: Record<CheckStatus, (s: string) => string> = {
          pass: style.ok,
          warn: style.warn,
          fail: style.fail,
          info: style.dim,
        };
        ctx.stdout("");
        ctx.stdout(style.bold("  zg doctor"));
        ctx.stdout("");
        for (const check of report.checks) {
          const sym = SYMBOLS[check.status];
          const mark = paint[check.status]((style.unicode ? sym.unicode : sym.ascii).padEnd(6));
          ctx.stdout(`  ${mark} ${style.bold(check.label.padEnd(18))} ${check.detail}`);
          if (check.hint) ctx.stdout(`    ${style.dim(`hint: ${check.hint}`)}`);
        }
        ctx.stdout("");
        ctx.stdout(
          report.ok
            ? `  ${style.ok("No problems found.")} ${style.dim("This reports what was detected on this machine; it does not certify compatibility.")}`
            : `  ${style.fail("Problems found.")} See the items marked as failed above.`,
        );
        ctx.stdout("");
      }

      if (!report.ok) process.exitCode = 1;
    });
}

/** Local-only MCP summary: off, or a short line per server and the catalog check. Never connects, never shows a credential. */
async function mcpChecks(ctx: CliContext): Promise<Check[]> {
  try {
    const { openMcpEnv } = await import("../mcp-context");
    const env = await openMcpEnv(ctx);
    const cat = env.svc.catalogDoctor()[0];
    const servers = env.svc.settings.enabled ? await env.svc.doctor() : [];
    return env.svc.settings.enabled ? [...servers, ...(cat ? [cat] : [])] : [{ id: "mcp", label: "MCP", status: "info", detail: "off", hint: "turn on with: zg config set mcp.enabled true" }];
  } catch {
    return [{ id: "mcp", label: "MCP", status: "info", detail: "unknown (config file could not be read)" }];
  }
}

/** Local-only: index and language-server state. Never starts a server or reads file contents. */
async function advancedChecks(ctx: CliContext): Promise<Check[]> {
  try {
    const { openAdvanced } = await import("../adv-context");
    const env = await openAdvanced(ctx);
    const a = env.config.advanced;
    const st = await env.svc.intel.indexer.status();
    const checks: Check[] = [{ id: "index", label: "Code index", status: "info", detail: `${a.indexing.enabled ? "on" : "off"}; ${st.exists ? `${st.files} files, ${st.persisted ? "saved" : "in memory"}${st.stale ? `, ${st.stale} changed since` : ""}` : "none yet"}`, ...(a.indexing.enabled ? {} : { hint: "optional: zg config set advanced.indexing.enabled true" }) }];
    const langs = (await env.svc.intel.facts()).languages.map((l) => l.id);
    const rows = await env.svc.lsp.status(langs);
    const found = rows.filter((r) => r.available).length;
    checks.push({ id: "lsp", label: "Language servers", status: "info", detail: `${a.lsp.enabled ? "on" : "off"}; ${found} of ${rows.length} project language(s) have a server installed`, hint: "see `zg lsp status`" });
    return checks;
  } catch {
    return [{ id: "index", label: "Code index", status: "info", detail: "not checked (run inside a project folder)" }];
  }
}

async function extensionChecks(ctx: CliContext): Promise<Check[]> {
  try {
    const { openExtEnv } = await import("../ext-context");
    const env = await openExtEnv(ctx);
    const x = env.config.extensions;
    const checks: Check[] = [];
    const skills = await env.svc.skills.list();
    const bad = (await env.svc.skills.broken()).length + skills.filter((s) => s.problems.length > 0 && s.enabled).length;
    checks.push({ id: "skills", label: "Skills", status: bad ? "warn" : "pass", detail: `${x.skills.enabled ? "on" : "off"}, ${skills.length} found${bad ? `, ${bad} unusable` : ""}`, ...(bad ? { hint: "run `zg skills list`" } : {}) });
    const pl = await env.svc.plugins.doctor();
    const installed = (await env.svc.plugins.list()).length;
    checks.push({ id: "plugins", label: "Plugins", status: pl.ok ? "pass" : installed === 0 ? "info" : "warn", detail: `${x.plugins.enabled ? "on" : "off"}, ${installed} installed; ${pl.lines[0] ?? ""}`, ...(pl.ok ? {} : { hint: "run `zg plugins doctor`" }) });
    const ag = await env.svc.agents.doctor();
    checks.push({ id: "agents", label: "Agents", status: ag.ok ? "pass" : "warn", detail: `${x.agents.enabled ? "on" : "off"}; ${ag.lines[0] ?? ""}`, ...(ag.ok ? {} : { hint: "run `zg agents doctor`" }) });
    return checks;
  } catch {
    return [{ id: "extensions", label: "Extensions", status: "info", detail: "unknown (could not be read)" }];
  }
}

/** Local-only: reports whether the default provider is configured and a key is present. Never contacts a provider. */
async function providerCheck(ctx: CliContext): Promise<Check> {
  const label = "AI provider";
  try {
    const { config } = await ctx.manager.load();
    if (config.defaultProvider === null) {
      return { id: "provider", label, status: "info", detail: "none selected", hint: "run `zg provider` to choose one." };
    }
    const desc = getProvider(config.defaultProvider);
    if (!desc) return { id: "provider", label, status: "warn", detail: `unknown provider "${config.defaultProvider.slice(0, 40)}"`, hint: "run `zg providers` for valid ids." };
    const status = describeProviderStatus(desc, config, ctx.env);
    return status.readiness === "ready"
      ? { id: "provider", label, status: "pass", detail: `${desc.displayName}: ${status.detail}` }
      : { id: "provider", label, status: "warn", detail: `${desc.displayName}: ${status.detail}`, hint: "run `zg auth status` or `zg provider status`." };
  } catch {
    return { id: "provider", label, status: "info", detail: "unknown (config file could not be read)" };
  }
}

async function securityChecks(ctx: CliContext): Promise<Check[]> {
  try {
    const { openSecEnv } = await import("../sec-context");
    const { doctorChecks } = await import("../../security/report");
    const env = await openSecEnv(ctx);
    return (await doctorChecks(env.report)).map((c) => ({ id: c.id, label: c.label, status: c.status === "ok" ? ("pass" as const) : c.status, detail: c.detail, ...(c.hint ? { hint: c.hint } : {}) }));
  } catch {
    return [{ id: "sec-unavailable", label: "Security", status: "warn", detail: "the security status could not be read" }];
  }
}
