import type { Command } from "commander";
import os from "node:os";
import { runDiagnostics, type Check, type CheckStatus, type DiagnosticsReport } from "../../core/diagnostics";
import { VERSION } from "../../core/version";
import { describePlatform } from "../../platform/detect";
import { systemChecks } from "../sys-checks";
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

/** Everything `zg doctor` and `zg diagnostics` report, in one place so the two cannot drift apart. */
export async function collectReport(ctx: CliContext): Promise<DiagnosticsReport> {
  const report = await runDiagnostics(ctx.platform, ctx.configDir);
  report.checks.unshift(...(await systemChecks(ctx)));
  report.checks.push(await providerCheck(ctx));
  report.checks.push(...(await mcpChecks(ctx)));
  report.checks.push(...(await extensionChecks(ctx)));
  report.checks.push(...(await advancedChecks(ctx)));
  report.checks.push(...(await securityChecks(ctx)));
  report.ok = !report.checks.some((c) => c.status === "fail");
  return report;
}

function printReport(ctx: CliContext, report: DiagnosticsReport, title: string): void {
  const style = createStyle(ctx.platform.terminal);
  const paint: Record<CheckStatus, (s: string) => string> = { pass: style.ok, warn: style.warn, fail: style.fail, info: style.dim };
  ctx.stdout("");
  ctx.stdout(style.bold(`  ${title}`));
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

/** Facts only: no secret values. Environment variables are listed by name and whether they are set, never by value. */
export function systemInfo(ctx: CliContext): Record<string, unknown> {
  const p = ctx.platform;
  const watched = ["ZG_CONFIG_DIR", "TERM", "NO_COLOR", "FORCE_COLOR", "SHELL", "PREFIX", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "OLLAMA_API_KEY"];
  return {
    version: VERSION,
    node: process.versions.node,
    v8: process.versions.v8,
    os: p.os,
    platform: p.rawPlatform,
    arch: p.rawArch,
    kernel: p.kernelRelease,
    distro: p.distro?.name ?? null,
    termux: p.isTermux,
    android: p.isAndroid,
    shell: p.shell,
    terminal: { tty: p.terminal.isTTY, colorLevel: p.terminal.colorLevel, unicode: p.terminal.unicode, columns: p.terminal.columns, rows: p.terminal.rows },
    cpus: os.cpus().length,
    totalMemoryMB: Math.round(os.totalmem() / 1048576),
    freeMemoryMB: Math.round(os.freemem() / 1048576),
    processRssMB: Math.round(process.memoryUsage().rss / 1048576),
    configDir: ctx.configDir,
    environment: Object.fromEntries(watched.map((k) => [k, ctx.env[k] ? "set" : "not set"])),
  };
}

export function registerDoctor(program: Command, ctx: CliContext): void {
  program
    .command("doctor")
    .description("Check this system and your configuration")
    .option("--json", "print machine-readable JSON")
    .action(async (opts: { json?: boolean }) => {
      const report = await collectReport(ctx);
      if (opts.json) ctx.stdout(redactSecrets(JSON.stringify(report, null, 2)));
      else printReport(ctx, report, "zg doctor");
      if (!report.ok) process.exitCode = 1;
    });

  program
    .command("diagnostics")
    .description("Everything `zg doctor` checks, plus system facts, for bug reports (no secret values)")
    .option("--json", "print machine-readable JSON")
    .action(async (opts: { json?: boolean }) => {
      const started = performance.now();
      const report = await collectReport(ctx);
      const full = { ...report, system: systemInfo(ctx), checkedInMs: Math.round(performance.now() - started) };
      if (opts.json) ctx.stdout(redactSecrets(JSON.stringify(full, null, 2)));
      else {
        printReport(ctx, report, "zg diagnostics");
        for (const [k, v] of Object.entries(full.system)) ctx.stdout(`  ${k.padEnd(16)} ${typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)}`);
        ctx.stdout("");
      }
      if (!report.ok) process.exitCode = 1;
    });

  program
    .command("version")
    .description("Print the version and the runtime it runs on")
    .option("--json", "print machine-readable JSON")
    .action((opts: { json?: boolean }) => {
      const p = ctx.platform;
      const info = { version: VERSION, node: process.versions.node, os: p.os, arch: p.rawArch, termux: p.isTermux };
      if (opts.json) ctx.stdout(JSON.stringify(info, null, 2));
      else ctx.stdout(`zg ${VERSION} (Node.js ${info.node}, ${describePlatform(p)} ${p.rawArch}${p.isTermux ? ", Termux" : ""})`);
    });

  program
    .command("status")
    .description("A short summary: configuration, provider, security mode and project")
    .option("--json", "print machine-readable JSON")
    .action(async (opts: { json?: boolean }) => {
      const { config, exists, file } = await ctx.manager.load();
      let provider = "none selected";
      if (config.defaultProvider) {
        const d = getProvider(config.defaultProvider);
        provider = d ? `${d.displayName}: ${describeProviderStatus(d, config, ctx.credentialEnv).detail}` : `unknown provider "${config.defaultProvider.slice(0, 40)}"`;
      }
      const { openSecEnv } = await import("../sec-context");
      const sec = await openSecEnv(ctx);
      const eff = sec.report.engine.levels();
      const st = { version: VERSION, configFile: exists ? file : "(not created; defaults in use)", provider, model: config.defaultModel ?? "(provider default)", securityMode: eff.mode, project: sec.report.projectRoot ?? "(none)", approvalMode: config.approvalMode, mcp: config.mcp.enabled ? "on" : "off", extensions: { skills: config.extensions.skills.enabled, plugins: config.extensions.plugins.enabled, agents: config.extensions.agents.enabled } };
      if (opts.json) ctx.stdout(redactSecrets(JSON.stringify(st, null, 2)));
      else for (const [k, v] of Object.entries(st)) ctx.stdout(`${k.padEnd(14)} ${typeof v === "object" ? JSON.stringify(v) : String(v)}`);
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
    const status = describeProviderStatus(desc, config, ctx.credentialEnv);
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
