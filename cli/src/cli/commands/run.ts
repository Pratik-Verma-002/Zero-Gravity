import type { Command } from "commander";
import { ChatRuntime } from "../../chat/runtime";
import { formatProviderError } from "../../chat/slash-commands";
import { ProviderFailure } from "../../providers/errors";
import { UnknownProviderError } from "../../providers/registry";
import { isInteractive } from "../../ui/terminal";
import { ZgError } from "../../utils/errors";
import { redactSecrets } from "../../utils/redact";
import type { CliContext } from "../context";

const MAX_STDIN_BYTES = 200 * 1024;

async function readPiped(input: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of input) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(String(c));
    size += b.length;
    if (size > MAX_STDIN_BYTES) throw new ZgError(`piped input is larger than ${MAX_STDIN_BYTES / 1024} KB`, { hint: "pass a smaller piece, for example `head -c 100000 file | zg run \"summarize\"`" });
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** One question, one answer, no screen control: for scripts and pipes. Plain text reply; no tools, no file changes. */
export async function runOnce(ctx: CliContext, words: string[], opts: { model?: string }): Promise<void> {
  const { config } = await ctx.manager.load();
  const providerId = config.defaultProvider;
  if (providerId === null) throw new ZgError("no AI provider is set up", { hint: "run `zg provider setup` first" });
  let prompt = words.join(" ").trim();
  if (!isInteractive(ctx.io) || prompt === "") {
    const piped = isInteractive(ctx.io) ? "" : (await readPiped(ctx.io.input)).trim();
    if (piped !== "") prompt = prompt === "" ? piped : `${prompt}\n\n${piped}`;
  }
  if (prompt === "") throw new ZgError("nothing to send", { hint: 'usage: zg run "your question"   or   cat file | zg run "summarize this"' });

  const runtime = new ChatRuntime({ config, env: ctx.credentialEnv, fetch: ctx.fetch, timeoutMs: config.network.requestTimeoutSeconds * 1000 });
  try {
    runtime.select(providerId, opts.model ?? config.defaultModel);
  } catch (err) {
    const why = err instanceof ProviderFailure ? formatProviderError(err.error) : err instanceof UnknownProviderError || err instanceof Error ? err.message : "unknown problem";
    throw new ZgError(`could not use provider ${providerId}: ${why}`);
  }
  const backend = runtime.backend;
  if (backend === null) throw new ZgError("the provider is not ready", { hint: "run `zg auth status`" });

  const controller = new AbortController();
  const onSigint = (): void => controller.abort();
  process.once("SIGINT", onSigint);
  let wrote = false;
  try {
    for await (const ev of backend.chat([{ role: "user", content: prompt }], { stream: config.streaming, signal: controller.signal })) {
      if (ev.type === "text") {
        ctx.io.output.write(redactSecrets(ev.text));
        wrote = true;
      } else if (ev.type === "error") {
        if (wrote) ctx.io.output.write("\n");
        throw new ZgError(formatProviderError(ev.error));
      }
    }
    if (wrote) ctx.io.output.write("\n");
  } finally {
    process.off("SIGINT", onSigint);
  }
}

export function registerRun(program: Command, ctx: CliContext): void {
  program
    .command("run [prompt...]")
    .description("Send one prompt and print the reply (for scripts; text only, no tools, no file changes)")
    .option("--model <name>", "model to use for this run")
    .action((words: string[], opts: { model?: string }) => runOnce(ctx, words, opts));
}
