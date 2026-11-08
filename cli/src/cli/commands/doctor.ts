import type { Command } from "commander";
import { runDiagnostics, type CheckStatus } from "../../core/diagnostics";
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
