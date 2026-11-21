import readline from "node:readline";
import type { Command } from "commander";
import { ChatRuntime } from "../../chat/runtime";
import { formatProviderError } from "../../chat/slash-commands";
import type { Config } from "../../config/schema";
import { defaultConfig } from "../../config/schema";
import { resolveCredentialStatus, shellInstructions } from "../../providers/auth";
import { validateDisplayName, validateEndpoint, validateEnvVarName, validateModelId } from "../../providers/endpoint";
import { ProviderFailure } from "../../providers/errors";
import { describeProviderStatus, knownModelList, PROVIDERS, requireProvider, UnknownProviderError, type ProviderDescriptor } from "../../providers/registry";
import type { ModelList } from "../../providers/types";
import { createStyle } from "../../ui/style";
import { isInteractive } from "../../ui/terminal";
import { ZgError } from "../../utils/errors";
import { redactSecrets } from "../../utils/redact";
import type { CliContext } from "../context";

const MODEL_SOURCE_TITLE: Record<ModelList["source"], string> = {
  known: "Known identifiers (static list bundled with zg; NOT verified for your account)",
  live: "Live list from the provider's API",
  local: "Installed locally",
};

function toZg(err: unknown): never {
  if (err instanceof ZgError) throw err;
  if (err instanceof UnknownProviderError) throw new ZgError(err.message);
  if (err instanceof ProviderFailure) throw new ZgError(formatProviderError(err.error));
  throw err;
}

function insecureOk(ctx: CliContext): boolean {
  return ctx.env["ZG_ALLOW_INSECURE_HTTP"] === "1";
}

function out(ctx: CliContext): (text: string) => void {
  return (text) => ctx.stdout(redactSecrets(text));
}

/** Offline, per-provider summary rows. Never contains a key and never uses the network. */
function providerRows(ctx: CliContext, config: Config) {
  return PROVIDERS.map((p) => {
    const status = describeProviderStatus(p, config, ctx.env);
    const spec = p.credentialSpec(config);
    return {
      id: p.id,
      name: p.displayName,
      default: config.defaultProvider === p.id,
      readiness: status.readiness,
      detail: status.detail,
      defaultModel: config.defaultProvider === p.id ? (config.defaultModel ?? p.defaultModel) : p.defaultModel,
      credential: spec.kind === "none" ? "not required" : `${spec.envVars.join(" / ") || "(env var not configured)"}${spec.kind === "optional" ? " (optional)" : ""}`,
      streaming: p.supportsStreaming,
    };
  });
}

function printProviderTable(ctx: CliContext, config: Config, json: boolean): void {
  const rows = providerRows(ctx, config);
  const say = out(ctx);
  if (json) {
    say(JSON.stringify({ defaultProvider: config.defaultProvider, defaultModel: config.defaultModel, providers: rows }, null, 2));
    return;
  }
  const style = createStyle(ctx.platform.terminal, config.theme);
  const idW = Math.max(...rows.map((r) => r.id.length)) + 2;
  say("");
  say(`  ${style.bold("Providers")}  ${style.dim("(local status only: no network used, no key is read aloud)")}`);
  say("");
  for (const r of rows) {
    const mark = r.default ? style.cyan(style.unicode ? "❯" : ">") : " ";
    const state = r.readiness === "ready" ? style.ok("ready") : style.gold(r.readiness.replace(/-/g, " "));
    say(`  ${mark} ${style.gold(r.id.padEnd(idW))}${r.name}  ${style.dim("-")} ${state}`);
    say(`      ${style.dim("model:")} ${r.defaultModel ?? style.dim("choose one")}   ${style.dim("key:")} ${r.credential}`);
    if (r.readiness !== "ready") say(`      ${style.dim(r.detail)}`);
  }
  say("");
  say(`  ${style.dim("Select one with: zg provider use <id> [--model <name>]    Details: zg provider status")}`);
  say("");
}

export interface UseOptions {
  model?: string;
  endpoint?: string;
  envVar?: string;
  name?: string;
  /** Commander sets this to false for --no-key. */
  key?: boolean;
}

/** Compute the next config for `zg provider use`. Pure: validates everything, writes nothing. */
export function applyProviderChoice(config: Config, rawId: string, opts: UseOptions, allowInsecureHttp: boolean): Config {
  let desc: ProviderDescriptor;
  try {
    desc = requireProvider(rawId);
  } catch (err) {
    return toZg(err);
  }
  const next: Config = { ...config, defaultProvider: desc.id };

  if (opts.model !== undefined) {
    const v = validateModelId(opts.model);
    if (!v.ok) throw new ZgError(`invalid model: ${v.reason}`);
    next.defaultModel = v.value;
  } else if (config.defaultProvider !== desc.id) {
    next.defaultModel = null; // never carry one provider's model name over to another
  }

  const isCustom = desc.id === "openai-compatible";
  if (!isCustom && (opts.envVar !== undefined || opts.name !== undefined || opts.key === false)) {
    throw new ZgError("--env-var, --name and --no-key apply only to the openai-compatible provider");
  }
  if (desc.id !== "ollama" && !isCustom && opts.endpoint !== undefined) {
    throw new ZgError(`--endpoint applies only to ollama and openai-compatible, not ${desc.id}`, {
      hint: "built-in cloud providers always use their official endpoints, so keys cannot be redirected.",
    });
  }

  if (desc.id === "ollama" && opts.endpoint !== undefined) {
    const v = validateEndpoint(opts.endpoint, { allowInsecureHttp });
    if (!v.ok) throw new ZgError(`invalid endpoint: ${v.reason}`);
    next.ollamaEndpoint = v.value;
  }

  if (isCustom) {
    const existing = config.customEndpoint;
    const rawUrl = opts.endpoint ?? existing?.url;
    if (!rawUrl) throw new ZgError("the openai-compatible provider needs --endpoint <url>", { hint: "example: zg provider use openai-compatible --endpoint https://api.example.com/v1 --model my-model --env-var MY_API_KEY" });
    const url = validateEndpoint(rawUrl, { allowInsecureHttp });
    if (!url.ok) throw new ZgError(`invalid endpoint: ${url.reason}`);

    const needsKey = opts.key !== false;
    let envVar: string | null = null;
    if (needsKey) {
      const rawEnv = opts.envVar ?? existing?.envVar ?? undefined;
      if (rawEnv === undefined) throw new ZgError("name the environment variable that holds the key with --env-var <NAME>, or pass --no-key if the server needs none");
      // A changed host must be paired with an explicit key choice, so a key is never silently sent somewhere new.
      if (existing && opts.endpoint !== undefined && opts.envVar === undefined && existing.url !== url.value && existing.requiresKey) {
        throw new ZgError(`the endpoint is changing from ${existing.url} to ${url.value}`, {
          hint: `pass --env-var ${rawEnv} to confirm that key may be sent to the new host (or --no-key).`,
        });
      }
      const env = validateEnvVarName(rawEnv);
      if (!env.ok) throw new ZgError(`invalid environment variable name: ${env.reason}`);
      envVar = env.value;
    }
    let displayName = existing?.displayName ?? null;
    if (opts.name !== undefined) {
      const n = validateDisplayName(opts.name);
      if (!n.ok) throw new ZgError(`invalid name: ${n.reason}`);
      displayName = n.value;
    }
    if (next.defaultModel === null) throw new ZgError("the openai-compatible provider needs --model <name>");
    next.customEndpoint = { url: url.value, envVar, displayName, requiresKey: needsKey };
  }
  return next;
}

async function interactiveSetup(ctx: CliContext, config: Config): Promise<void> {
  const say = out(ctx);
  const rl = readline.createInterface({ input: ctx.io.input, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  // Line-buffered: answers that arrive before the question is asked are not lost.
  const ask = async (question: string): Promise<string> => {
    ctx.io.output.write(question);
    const next = await lines.next();
    if (next.done) throw new ZgError("input ended before the setup finished; nothing was changed");
    ctx.io.output.write("\n");
    return next.value;
  };
  try {
    say("");
    say("Choose a provider:");
    PROVIDERS.forEach((p, i) => say(`  ${i + 1}. ${p.displayName}  (${p.id})`));
    const pick = (await ask("Number or id (blank to cancel): ")).trim().toLowerCase();
    if (pick === "") {
      say("Cancelled. Nothing was changed.");
      return;
    }
    const byNumber = /^\d+$/.test(pick) ? PROVIDERS[Number(pick) - 1] : undefined;
    const desc = byNumber ?? PROVIDERS.find((p) => p.id === pick);
    if (!desc) throw new ZgError(`unknown provider. Valid providers: ${PROVIDERS.map((p) => p.id).join(", ")}`);

    const opts: UseOptions = {};
    if (desc.id === "openai-compatible") {
      opts.endpoint = (await ask("Endpoint base URL (https://..., or http://localhost...): ")).trim();
      opts.model = (await ask("Model name: ")).trim();
      const envName = (await ask("Name of the environment variable that holds the key (NOT the key; blank if none needed): ")).trim();
      if (envName === "") opts.key = false;
      else opts.envVar = envName;
      const name = (await ask("Display name (optional): ")).trim();
      if (name !== "") opts.name = name;
    } else {
      const hint = desc.defaultModel ? ` [${desc.defaultModel}]` : "";
      const model = (await ask(`Model${hint}${desc.defaultModel ? "" : " (required)"}: `)).trim();
      if (model !== "") opts.model = model;
      else if (!desc.defaultModel) throw new ZgError(`${desc.displayName} needs a model name. For Ollama, run \`ollama list\` to see installed models.`);
      if (desc.id === "ollama") {
        const ep = (await ask("Ollama endpoint [http://localhost:11434]: ")).trim();
        if (ep !== "") opts.endpoint = ep;
      }
    }
    const next = applyProviderChoice(config, desc.id, opts, insecureOk(ctx));
    await ctx.manager.save(next);
    reportSelection(ctx, next);
  } finally {
    rl.close();
  }
}

function reportSelection(ctx: CliContext, config: Config): void {
  const say = out(ctx);
  const desc = requireProvider(config.defaultProvider ?? "");
  const status = describeProviderStatus(desc, config, ctx.env);
  say(`Default provider: ${desc.displayName} (${desc.id})`);
  say(`Model: ${config.defaultModel ?? desc.defaultModel ?? "(none: choose one with --model)"}`);
  say(`Status: ${status.readiness === "ready" ? "ready" : status.readiness.replace(/-/g, " ")}. ${status.detail}`);
  say("This is configuration only; nothing was contacted. Check the connection with `zg provider status --check`.");
  const spec = desc.credentialSpec(config);
  if (status.readiness === "missing-credentials" && spec.envVars[0]) {
    say(`Set your key first: run \`zg auth status\` for ${spec.envVars[0]} setup instructions for your shell.`);
  }
}

async function showStatus(ctx: CliContext, id: string | undefined, check: boolean): Promise<void> {
  const say = out(ctx);
  const { config } = await ctx.manager.load();
  const chosen = id ?? config.defaultProvider;
  if (!chosen) throw new ZgError("no default provider is configured", { hint: "run `zg provider use <id>` or `zg provider` to choose one." });
  let desc: ProviderDescriptor;
  try {
    desc = requireProvider(chosen);
  } catch (err) {
    return toZg(err);
  }
  const probe: Config = id && id !== config.defaultProvider ? { ...config, defaultProvider: desc.id, defaultModel: null } : config;
  const status = describeProviderStatus(desc, probe, ctx.env);
  const spec = desc.credentialSpec(probe);
  say(`Provider:    ${desc.displayName} (${desc.id})${config.defaultProvider === desc.id ? "  [default]" : ""}`);
  say(`Model:       ${status.model ?? "none selected"}`);
  say(`Streaming:   ${desc.supportsStreaming ? (config.streaming ? "supported, enabled" : "supported, disabled (config: streaming=false)") : "not supported"}`);
  say(`Key source:  ${spec.kind === "none" ? "not required" : `${spec.envVars.join(" / ") || "not configured"}${spec.kind === "optional" ? " (optional)" : ""}`}`);
  say(`Key status:  ${credentialWords(resolveCredentialStatus(spec, ctx.env))}`);
  say(`Config:      ${status.readiness === "ready" ? "ready" : status.readiness.replace(/-/g, " ")}. ${status.detail}`);

  if (!check) {
    say("Connection:  not verified (local status only). Add --check to make a real request.");
    return;
  }
  let backend;
  try {
    backend = desc.createBackend({ config: probe, env: ctx.env, fetch: ctx.fetch, model: null });
  } catch (err) {
    say("Connection:  NOT verified");
    return toZg(err);
  }
  const result = await backend.validateConnection();
  if (result.state === "failed") {
    say("Connection:  FAILED");
    process.exitCode = 1;
    throw new ZgError(result.error ? formatProviderError(result.error) : result.detail);
  }
  say(`Connection:  ${result.state === "connected" ? "CONNECTED" : "unverified"}. ${result.detail}${result.latencyMs !== undefined ? ` (${result.latencyMs} ms)` : ""}`);
}

function credentialWords(s: ReturnType<typeof resolveCredentialStatus>): string {
  switch (s.state) {
    case "present":
      return `found in ${s.envVar} (value hidden)`;
    case "missing":
      return `NOT SET (${s.envVars.join(" or ") || "no variable configured"})`;
    case "invalid":
      return `${s.envVar} is set but malformed (quotes, spaces or line breaks?)`;
    case "optional-absent":
      return "not set (not needed unless your server requires it)";
    case "not-required":
      return "not required";
  }
}

async function listModels(ctx: CliContext, id: string | undefined, live: boolean): Promise<void> {
  const say = out(ctx);
  const { config } = await ctx.manager.load();
  const chosen = id ?? config.defaultProvider;
  const targets: ProviderDescriptor[] = chosen ? [safeProvider(chosen)] : [...PROVIDERS];
  for (const desc of targets) {
    const probe: Config = chosen && chosen !== config.defaultProvider ? { ...config, defaultProvider: desc.id, defaultModel: null } : config;
    const current = probe.defaultProvider === desc.id ? (probe.defaultModel ?? desc.defaultModel) : desc.defaultModel;
    // Cloud providers: static list unless --live. Local/custom servers have no static list, so they are queried.
    const wantLive = live || desc.knownModels.length === 0;
    say("");
    if (!wantLive) {
      printModels(say, desc.displayName, current, knownModelList(desc));
      say(`  Add --live to ask the API which models your key can use.`);
      continue;
    }
    try {
      const runtime = new ChatRuntime({ config: probe, env: ctx.env, fetch: ctx.fetch });
      const { list } = await runtime.listModels(desc.id);
      printModels(say, desc.displayName, current, list);
    } catch (err) {
      const message = err instanceof ProviderFailure ? formatProviderError(err.error) : err instanceof Error ? err.message : "unknown error";
      say(`${desc.displayName}: could not fetch a live list. ${message}`);
      if (desc.knownModels.length > 0) printModels(say, desc.displayName, current, knownModelList(desc));
      if (chosen) process.exitCode = 1;
    }
  }
  say("");
}

function safeProvider(id: string): ProviderDescriptor {
  try {
    return requireProvider(id);
  } catch (err) {
    return toZg(err);
  }
}

function printModels(say: (t: string) => void, name: string, current: string | null, list: ModelList): void {
  say(`${name}: ${MODEL_SOURCE_TITLE[list.source]}`);
  if (list.models.length === 0) say("  (none)");
  for (const m of list.models) say(`  ${m.id === current ? "*" : " "} ${m.id}`);
  say(`  ${list.note}`);
}

export function registerProviders(program: Command, ctx: CliContext): void {
  const say = out(ctx);

  program
    .command("providers")
    .description("List AI providers and whether each is ready (local status, no network)")
    .option("--json", "print machine-readable JSON")
    .action(async (opts: { json?: boolean }) => {
      const { config } = await ctx.manager.load();
      printProviderTable(ctx, config, opts.json === true);
    });

  const provider = program
    .command("provider")
    .description("Choose and inspect the AI provider (interactive when run with no subcommand)");

  provider.action(async () => {
    const { config } = await ctx.manager.load();
    if (!isInteractive(ctx.io)) {
      printProviderTable(ctx, config, false);
      say("Not an interactive terminal. Use: zg provider use <id> [--model <name>]");
      return;
    }
    await interactiveSetup(ctx, config);
  });

  provider
    .command("list")
    .description("List AI providers (same as `zg providers`)")
    .option("--json", "print machine-readable JSON")
    .action(async (opts: { json?: boolean }) => {
      const { config } = await ctx.manager.load();
      printProviderTable(ctx, config, opts.json === true);
    });

  provider
    .command("status [provider]")
    .description("Show the provider's local configuration and key status")
    .option("--check", "also make a real request to verify the connection")
    .action((id: string | undefined, opts: { check?: boolean }) => showStatus(ctx, id, opts.check === true));

  provider
    .command("use <provider>")
    .description("Set the default provider (saved in config; no key is stored)")
    .option("--model <name>", "model to use with this provider")
    .option("--endpoint <url>", "ollama or openai-compatible endpoint URL")
    .option("--env-var <NAME>", "openai-compatible: NAME of the environment variable that holds the key")
    .option("--name <text>", "openai-compatible: display name")
    .option("--no-key", "openai-compatible: the server needs no key")
    .action(async (id: string, opts: UseOptions) => {
      const { config } = await ctx.manager.load();
      const next = applyProviderChoice(config, id, opts, insecureOk(ctx));
      await ctx.manager.save(next);
      reportSelection(ctx, next);
    });

  const models = program
    .command("models")
    .description("List model identifiers (known / live / local are labelled separately)")
    .argument("[provider]", "provider id (default: your default provider)")
    .option("--live", "ask the provider's API instead of the bundled list");
  models.action((id: string | undefined, opts: { live?: boolean }) => listModels(ctx, id, opts.live === true));
  models
    .command("list [provider]")
    .description("Same as `zg models`")
    .option("--live", "ask the provider's API instead of the bundled list")
    .action((id: string | undefined, opts: { live?: boolean }) => listModels(ctx, id, opts.live === true));

  const auth = program.command("auth").description("Check API-key setup (keys live in environment variables, never in zg's files)");

  auth
    .command("status")
    .description("Show which provider keys are set (values are never shown)")
    .action(async () => {
      let config = defaultConfig();
      try {
        config = (await ctx.manager.load()).config;
      } catch {
        /* a broken config must not hide key status */
      }
      say("");
      say("API keys are read from environment variables only. Values are never printed or stored.");
      say("");
      for (const p of PROVIDERS) {
        const spec = p.credentialSpec(config);
        say(`  ${p.id.padEnd(18)} ${credentialWords(resolveCredentialStatus(spec, ctx.env))}`);
      }
      const missing = PROVIDERS.map((p) => ({ p, spec: p.credentialSpec(config) })).filter((x) => x.spec.kind === "required" && resolveCredentialStatus(x.spec, ctx.env).state !== "present" && x.spec.envVars[0]);
      if (missing.length > 0) {
        say("");
        say("To set a key (replace <your-key>; run it in your own terminal, not in chat):");
        const first = missing[0]!.spec.envVars[0]!;
        for (const block of shellInstructions(first, ctx.platform.os)) {
          say(`  ${block.shell}`);
          for (const line of block.set) say(`    ${line}`);
        }
        say(`  Other variables: ${PROVIDERS.flatMap((p) => p.credentialSpec(config).envVars).filter((v) => v !== first).join(", ")}`);
      }
      say("");
    });

  auth
    .command("logout [provider]")
    .description("Explain how to remove a key (zg never stores keys, so there is nothing for it to delete)")
    .action(async (id: string | undefined) => {
      let config = defaultConfig();
      try {
        config = (await ctx.manager.load()).config;
      } catch {
        /* ignore */
      }
      const targets = id ? [safeProvider(id)] : PROVIDERS.filter((p) => p.credentialSpec(config).envVars.length > 0);
      say("");
      say("zg does not store API keys, so there is no stored login to delete, and zg will not edit your shell configuration.");
      say("To log out, remove the variable yourself:");
      for (const p of targets) {
        for (const envVar of p.credentialSpec(config).envVars) {
          say("");
          say(`  ${p.displayName}: ${envVar}`);
          for (const block of shellInstructions(envVar, ctx.platform.os)) {
            say(`    ${block.shell}`);
            for (const line of block.unset) say(`      ${line}`);
          }
        }
      }
      say("");
      say("Then open a new terminal. If you pasted a key anywhere else (shell history, notes), remove it there too.");
      say("To make a key unusable everywhere, revoke it in the provider's dashboard.");
      say("");
    });
}
