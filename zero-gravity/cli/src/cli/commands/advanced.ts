import type { Command } from "commander";
import { ZgError } from "../../utils/errors";
import type { DocKind } from "../../documentation/generate";
import { redactSecrets } from "../../utils/redact";
import { advGuard, openAdvanced } from "../adv-context";
import type { CliContext } from "../context";
import { confirm } from "../memory-context";
import type { PendingChange } from "../../workflows/service";
import type { AdvEnv } from "../adv-context";

/** Runs `fn` with an AbortSignal that Ctrl+C triggers, so long work stops cleanly and nothing is left half-written. */
export async function withCancel<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  const onSigint = (): void => ac.abort();
  process.once("SIGINT", onSigint);
  try {
    return await fn(ac.signal);
  } finally {
    process.removeListener("SIGINT", onSigint);
  }
}

async function readStdin(ctx: CliContext): Promise<string> {
  const input = ctx.io.input as NodeJS.ReadableStream & { isTTY?: boolean };
  if (input.isTTY) return "";
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of input) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(String(c));
    size += b.length;
    if (size > 2_000_000) throw new ZgError("The piped text is larger than 2 MB; pipe only the failing part (for example | tail -n 300).");
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function registerAdvanced(program: Command, ctx: CliContext): void {
  const say = (t: string): void => ctx.stdout(redactSecrets(t));
  const open = (): Promise<AdvEnv> => openAdvanced(ctx);

  /** Shows a staged change and applies it only after the user says yes (or passed --yes). Without a terminal and without --yes, it only previews. */
  const offerApply = async (env: AdvEnv, p: PendingChange, yes: boolean, apply: boolean): Promise<void> => {
    if (!apply) {
      say("\nPreview only. Add --apply to write these changes (you will be asked to confirm).");
      return;
    }
    const ok = await confirm(ctx, `Apply these changes (${p.set.changes.length} file${p.set.changes.length === 1 ? "" : "s"})?`, yes);
    if (!ok) {
      env.svc.discard(p.id);
      say("Nothing was changed.");
      return;
    }
    say(await advGuard(() => env.svc.apply(p.id, { confirmDelete: p.set.needsDeleteConfirmation && yes })));
  };

  program
    .command("analyze")
    .description("Understand the project: structure, languages, entry points, dependencies, a file's symbols and imports")
    .option("--file <path>", "analyze one file")
    .option("--architecture", "architecture summary (the default)")
    .option("--dependencies", "package managers, manifests, lockfiles, duplicates, unused packages")
    .action(async (o: { file?: string; architecture?: boolean; dependencies?: boolean }) => {
      const env = await open();
      say(await advGuard(() => withCancel((signal) => env.svc.analyze({ ...(o.file ? { file: o.file } : {}), ...(o.architecture ? { architecture: true } : {}), ...(o.dependencies ? { dependencies: true } : {}), signal }))));
    });

  program
    .command("search [query...]")
    .description("Search the project by keyword or symbol name (text index, not semantic search)")
    .option("--symbol <name>", "find a function/class/type by name")
    .option("--limit <n>", "maximum results", (v) => Number(v))
    .action(async (query: string[], o: { symbol?: string; limit?: number }) => {
      const q = o.symbol ?? query.join(" ");
      if (!q.trim()) throw new ZgError("Say what to search for.", { hint: "zg search <words>   or   zg search --symbol <name>" });
      const env = await open();
      say(await advGuard(() => withCancel((signal) => env.svc.search(q, { ...(o.symbol ? { symbol: true } : {}), ...(o.limit && o.limit > 0 ? { limit: Math.min(o.limit, 200) } : {}), signal }))));
    });

  program
    .command("index")
    .description("Build, update or clear zg's local code index (optional; never stores file contents or secrets)")
    .option("--rebuild", "throw the old index away and build again")
    .option("--clear", "delete the saved index")
    .option("--status", "show what the index contains")
    .action(async (o: { rebuild?: boolean; clear?: boolean; status?: boolean }) => {
      const env = await open();
      say(await advGuard(() => withCancel((signal) => env.svc.index({ ...o, signal }))));
    });

  program
    .command("explain [file]")
    .description("Explain a file or symbol using the configured AI provider (sends that file's text to the provider)")
    .option("--symbol <name>", "explain a function/class by name")
    .action(async (file: string | undefined, o: { symbol?: string }) => {
      const env = await open();
      say(await advGuard(() => withCancel((signal) => env.svc.explain({ ...(file ? { file } : {}), ...(o.symbol ? { symbol: o.symbol } : {}) }, signal))));
    });

  program
    .command("debug")
    .description("Analyze a build/compile/test/runtime failure: pipe the output in, or use --file")
    .option("--file <path>", "a saved log in the project, or a source file to check with a language server")
    .action(async (o: { file?: string }) => {
      const env = await open();
      const text = o.file ? "" : await readStdin(ctx);
      say(await advGuard(() => withCancel((signal) => env.svc.debug({ ...(o.file ? { file: o.file } : {}), text, signal }))));
      await env.svc.lsp.stopAll();
    });

  program
    .command("review [files...]")
    .description("Review changes (--staged or --diff) or named files with zg's rules; shows severity, line, evidence and confidence")
    .option("--staged", "review staged changes")
    .option("--diff", "review uncommitted changes (the default without files)")
    .option("--ai", "also ask the AI provider (its findings are marked unverified)")
    .action(async (files: string[], o: { staged?: boolean; diff?: boolean; ai?: boolean }) => {
      const env = await open();
      const r = await advGuard(() => withCancel((signal) => env.svc.review({ ...(files.length ? { files } : {}), ...(o.staged ? { staged: true } : { diff: true }), ...(o.ai ? { ai: true } : {}), signal })));
      say(r.text);
    });

  program
    .command("refactor")
    .description("Refactoring suggestions with evidence, or a previewed rename (--symbol <name> --to <new>)")
    .option("--symbol <name>", "symbol to rename")
    .option("--to <name>", "new name (previews every edit; nothing changes without --apply and confirmation)")
    .option("--path <path>", "limit suggestions to a file or folder")
    .option("--ai", "ask the AI provider for suggestions on --path <file>")
    .option("--apply", "apply the previewed change after confirmation")
    .option("--yes", "do not ask")
    .action(async (o: { symbol?: string; to?: string; path?: string; ai?: boolean; apply?: boolean; yes?: boolean }) => {
      const env = await open();
      const r = await advGuard(() => withCancel((signal) => env.svc.refactor({ ...(o.symbol ? { symbol: o.symbol } : {}), ...(o.to ? { to: o.to } : {}), ...(o.path ? { path: o.path } : {}), ...(o.ai ? { ai: true } : {}), signal })));
      say(r.text.replace(/\nNothing is changed yet\. Approve with:.*$/s, ""));
      if (r.pending) await offerApply(env, r.pending, o.yes === true, o.apply === true);
      await env.svc.lsp.stopAll();
    });

  const test = program.command("test").description("Test assistance: discover tests, find gaps, draft new tests (zg never runs them itself)");
  test.command("discover").description("Frameworks, test files, case counts").action(async () => say(await advGuard(async () => (await open()).svc.testDiscover())));
  test.command("analyze").description("Also list source files with no matching test, and coverage if a report exists").action(async () => say(await advGuard(async () => (await open()).svc.testDiscover({ analyze: true }))));
  test
    .command("generate <file>")
    .description("Draft a test file with the AI provider and preview it (writes only with --apply and confirmation)")
    .option("--out <path>", "where to save the test file")
    .option("--apply", "create the file after confirmation")
    .option("--yes", "do not ask")
    .action(async (file: string, o: { out?: string; apply?: boolean; yes?: boolean }) => {
      const env = await open();
      const r = await advGuard(() => withCancel((signal) => env.svc.testGenerate(file, { ...(o.out ? { out: o.out } : {}), signal })));
      say(r.text.replace(/\nNothing is created yet\. Approve with:.*$/s, ""));
      if (r.pending) {
        await offerApply(env, r.pending, o.yes === true, o.apply === true);
        if (o.apply) say("Run the tests yourself, or in chat with /exec, to see real results. zg has not run this file.");
      }
    });

  const docs = program.command("docs").description("Documentation drafts built from your code (always previewed; written only with --apply)");
  docs
    .command("generate [kind]")
    .description("kind: readme (default), architecture, onboarding, config, module, api")
    .option("--path <folder>", "folder for module/api docs")
    .option("--out <path>", "where to save")
    .option("--apply", "write the file after confirmation")
    .option("--yes", "do not ask")
    .action(async (kind: string | undefined, o: { path?: string; out?: string; apply?: boolean; yes?: boolean }) => {
      const k = (kind ?? "readme") as DocKind;
      if (!["readme", "architecture", "onboarding", "config", "module", "api"].includes(k)) throw new ZgError(`Unknown document kind "${kind}".`, { hint: "Use one of: readme, architecture, onboarding, config, module, api." });
      const env = await open();
      const r = await advGuard(() => withCancel((signal) => env.svc.docsGenerate(k, { ...(o.path ? { target: o.path } : {}), ...(o.out ? { out: o.out } : {}), signal })));
      say(r.text.replace(/\nNothing is written yet\. Approve with:.*$/s, ""));
      if (r.pending) await offerApply(env, r.pending, o.yes === true, o.apply === true);
    });
  docs
    .command("explain <file>")
    .description("Explain a file in plain language (same as: zg explain <file>)")
    .action(async (file: string) => {
      const env = await open();
      say(await advGuard(() => withCancel((signal) => env.svc.explain({ file }, signal))));
    });

  const lsp = program.command("lsp").description("Language servers: see what is installed, set your own command (zg never installs one)");
  const status = async (): Promise<void> => {
    const env = await open();
    say(await advGuard(() => env.svc.lspStatus()));
  };
  lsp.action(status);
  lsp.command("status").description("Which language servers are available, and whether they are turned on").action(status);
  lsp.command("servers").description("Same as status, for every language zg knows").action(async () => {
    const env = await open();
    say(await advGuard(() => env.svc.lspStatus()));
  });
  lsp
    .command("configure <language> <command> [args...]")
    .description("Use your own language server for a language (saved in your zg config; nothing is started or installed)")
    .allowUnknownOption()
    .action(async (language: string, command: string, args: string[]) => {
      if (!/^[a-z][a-z0-9+_-]{0,29}$/.test(language)) throw new ZgError(`"${language}" is not a language name.`, { hint: "Use the language id shown by `zg lsp status`, for example typescript or python." });
      if (/[\s;&|<>`$]/.test(command)) throw new ZgError("The command must be a single program name (no spaces or shell characters). Put its arguments after it.", { hint: "zg lsp configure python pylsp" });
      const { config } = await ctx.manager.load();
      const next = { ...config, advanced: { ...config.advanced, lsp: { ...config.advanced.lsp, servers: { ...config.advanced.lsp.servers, [language]: { command, args } } } } };
      await ctx.manager.save(next);
      say(`Saved: ${language} will use "${command}${args.length ? ` ${args.join(" ")}` : ""}" (found on your PATH when needed; zg does not check it now).${config.advanced.lsp.enabled ? "" : "\nLanguage servers are OFF: turn on with zg config set advanced.lsp.enabled true"}`);
    });
}
