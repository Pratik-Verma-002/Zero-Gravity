import { ChatRuntime } from "../chat/runtime";
import { formatProviderError } from "../chat/slash-commands";
import { type Config } from "../config/schema";
import { resolveCredentialStatus, shellInstructions } from "../providers/auth";
import { ProviderFailure } from "../providers/errors";
import { isStorableKey, removeKey, saveKey } from "../providers/keystore";
import { describeProviderStatus, PROVIDERS, requireProvider, type ProviderDescriptor } from "../providers/registry";
import { createStyle } from "../ui/style";
import { ZgError } from "../utils/errors";
import { redactSecrets } from "../utils/redact";
import { applyProviderChoice, type UseOptions } from "./commands/providers";
import type { CliContext } from "./context";
import { Prompter, PromptCancelled } from "./prompter";

const DEFAULT_CUSTOM_ENV = "ZG_CUSTOM_API_KEY";
const MAX_MODELS_SHOWN = 25;

export interface SetupResult {
  /** The provider was chosen and saved as the default. */
  configured: boolean;
  providerId: string | null;
}

function writer(ctx: CliContext): (text: string) => void {
  return (text) => ctx.stdout(redactSecrets(text));
}

async function yes(p: Prompter, question: string, dflt: boolean): Promise<boolean> {
  const a = (await p.ask(`${question} ${dflt ? "[Y/n]" : "[y/N]"} `)).toLowerCase();
  if (a === "") return dflt;
  return a === "y" || a === "yes";
}

/** Try a key against the provider without saving anything. Returns an error text, or null when it worked or could not be judged. */
async function checkKey(ctx: CliContext, desc: ProviderDescriptor, config: Config, envVar: string, key: string, model: string | null): Promise<string | null> {
  const env = { ...ctx.credentialEnv, [envVar]: key };
  try {
    const runtime = new ChatRuntime({ config: { ...config, defaultProvider: desc.id, defaultModel: model }, env, fetch: ctx.fetch, timeoutMs: 20_000 });
    // Listing models is a safe, read-only request and also proves the key; fall back to the provider's own check.
    await runtime.listModels(desc.id);
    return null;
  } catch (err) {
    if (err instanceof ProviderFailure) {
      const code = err.error.code;
      // These mean the key itself was refused or the service could not be reached: the user must know.
      if (code === "auth-failed" || code === "permission-denied" || code === "network-unavailable" || code === "dns-failure" || code === "timeout" || code === "rate-limited" || code === "invalid-credentials-format") {
        return formatProviderError(err.error);
      }
      return null; // e.g. "this service has no model list": not a key problem
    }
    return err instanceof Error ? redactSecrets(err.message) : "unknown problem";
  }
}

/**
 * Get a working key for one provider and keep it: ask (hidden), check it with a safe request, then save it in the
 * system key store, or use it for this run only when the computer has no key store.
 * Returns false when the user gave up. Nothing is written until the key has been accepted.
 */
export async function acquireKey(ctx: CliContext, p: Prompter, desc: ProviderDescriptor, config: Config, opts: { model?: string | null } = {}): Promise<boolean> {
  const say = writer(ctx);
  const spec = desc.credentialSpec(config);
  if (spec.kind !== "required" || spec.envVars.length === 0) return true;
  const envVar = spec.envVars[0]!;
  const status = resolveCredentialStatus(spec, ctx.credentialEnv);
  if (status.state === "present") {
    const fromStore = ctx.savedKeyVars.has(envVar);
    const keep = await yes(p, `${desc.displayName} already has a key (${fromStore ? "saved with zg" : `from ${envVar}`}). Keep using it?`, true);
    if (keep) return true;
  }
  const store = await ctx.keyStore();
  for (let attempt = 0; attempt < 3; attempt++) {
    const key = await p.ask(`Paste your ${desc.displayName} API key (hidden; blank to skip): `, { secret: true });
    if (key === "") return false;
    if (!isStorableKey(key)) {
      say("That does not look like an API key (letters, digits and . _ ~ + / = : @ - only, no spaces or quotes). Try again.");
      continue;
    }
    say("Checking the key with a read-only request...");
    const problem = await checkKey(ctx, desc, config, envVar, key, opts.model ?? null);
    if (problem !== null) {
      say(`The key was not accepted: ${problem}`);
      if (!(await yes(p, "Try another key?", true))) return false;
      continue;
    }
    say("The key works.");
    if (store) {
      try {
        await saveKey(store, ctx.configDir, desc.id, key);
        ctx.credentialEnv = { ...ctx.credentialEnv, [envVar]: key };
        ctx.savedKeyVars = new Set([...ctx.savedKeyVars, envVar]);
        say(`Saved in ${store.label}. It is never written to a project file or shown again.`);
        return true;
      } catch (err) {
        say(`Could not save the key: ${err instanceof Error ? err.message : "unknown problem"}.`);
      }
    } else {
      say("This computer has no secure key store that zg can use (for example Termux).");
    }
    if (await yes(p, "Use this key for this run only (it will not be saved)?", true)) {
      ctx.credentialEnv = { ...ctx.credentialEnv, [envVar]: key };
      say(`To keep it, put it in the ${envVar} environment variable:`);
      for (const block of shellInstructions(envVar, ctx.platform.os)) {
        say(`  ${block.shell}`);
        for (const line of block.set) say(`    ${line}`);
      }
      return true;
    }
    return false;
  }
  say("Too many tries. Nothing was saved.");
  return false;
}

/** The numbered list of providers with a plain status. */
function listProviders(ctx: CliContext, config: Config, say: (t: string) => void): void {
  const style = createStyle(ctx.platform.terminal, config.theme);
  say("");
  say(style.bold("Choose an AI provider:"));
  PROVIDERS.forEach((p, i) => {
    const st = describeProviderStatus(p, config, ctx.credentialEnv);
    const mark = config.defaultProvider === p.id ? style.cyan("*") : " ";
    const state = st.readiness === "ready" ? style.ok(ctx.savedKeyVars.has(p.credentialSpec(config).envVars[0] ?? "") ? "key saved" : "ready") : style.dim("needs setup");
    say(` ${mark} ${String(i + 1).padStart(2)}. ${p.displayName.padEnd(28)} ${style.dim(p.id.padEnd(18))} ${state}`);
  });
  say("");
}

async function pickModel(ctx: CliContext, p: Prompter, desc: ProviderDescriptor, config: Config, say: (t: string) => void): Promise<string | null> {
  let ids: string[] = [];
  try {
    const runtime = new ChatRuntime({ config: { ...config, defaultProvider: desc.id, defaultModel: null }, env: ctx.credentialEnv, fetch: ctx.fetch, timeoutMs: 20_000 });
    const { list } = await runtime.listModels(desc.id);
    ids = list.models.map((m) => m.id);
  } catch {
    say("Could not fetch the model list; you can type a model id.");
  }
  if (ids.length > 0) {
    say("");
    say("Available models:");
    ids.slice(0, MAX_MODELS_SHOWN).forEach((id, i) => say(`  ${String(i + 1).padStart(2)}. ${id}`));
    if (ids.length > MAX_MODELS_SHOWN) say(`  ... and ${ids.length - MAX_MODELS_SHOWN} more. Type part of a name to search, or the full id.`);
  }
  const dflt = desc.defaultModel;
  for (let i = 0; i < 3; i++) {
    const a = await p.ask(`Model${dflt ? ` [${dflt}]` : ""} (number, id, or text to search): `);
    if (a === "") {
      if (dflt) return dflt;
      continue;
    }
    if (/^\d+$/.test(a) && ids[Number(a) - 1]) return ids[Number(a) - 1]!;
    if (ids.includes(a)) return a;
    const matches = ids.filter((id) => id.toLowerCase().includes(a.toLowerCase()));
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) {
      say(`${matches.length} models match:`);
      matches.slice(0, MAX_MODELS_SHOWN).forEach((id, j) => say(`  ${String(j + 1).padStart(2)}. ${id}`));
      const m = (await p.ask("Number or full id: ")).trim();
      if (/^\d+$/.test(m) && matches[Number(m) - 1]) return matches[Number(m) - 1]!;
      if (m !== "") return m;
      continue;
    }
    if (ids.length === 0) return a; // no list to check against: take what was typed (validated later)
    say("No model matches that.");
  }
  return null;
}

/**
 * The guided setup: choose a provider, give a key (checked before it is saved), pick a model, save the choice.
 * `firstRun` only changes the wording. Cancelling (Ctrl+C, blank choice) leaves everything unchanged.
 */
export async function runProviderSetup(ctx: CliContext, opts: { firstRun?: boolean } = {}): Promise<SetupResult> {
  const say = writer(ctx);
  const p = new Prompter(ctx.io);
  try {
    const { config } = await ctx.manager.load();
    say("");
    say(opts.firstRun ? "Welcome. Let's connect an AI provider. You can change this any time with `zg provider setup`." : "Provider setup");
    listProviders(ctx, config, say);
    const pick = (await p.ask("Number or id (blank to cancel): ")).toLowerCase();
    if (pick === "") {
      say("Cancelled. Nothing was changed.");
      return { configured: false, providerId: null };
    }
    const desc = (/^\d+$/.test(pick) ? PROVIDERS[Number(pick) - 1] : undefined) ?? PROVIDERS.find((x) => x.id === pick);
    if (!desc) throw new ZgError(`unknown provider. Valid providers: ${PROVIDERS.map((x) => x.id).join(", ")}`);

    const use: UseOptions = {};
    let working: Config = { ...config };
    if (desc.id === "openai-compatible") {
      use.endpoint = (await p.ask("Endpoint base URL (https://..., or http://localhost...): ")).trim();
      const needsKey = await yes(p, "Does the server need an API key?", true);
      if (needsKey) use.envVar = config.customEndpoint?.envVar ?? DEFAULT_CUSTOM_ENV;
      else use.key = false;
      const name = (await p.ask("Display name (optional): ")).trim();
      if (name !== "") use.name = name;
      use.model = "placeholder-model"; // replaced below once the real list is known
      working = applyProviderChoice(config, desc.id, use, ctx.env["ZG_ALLOW_INSECURE_HTTP"] === "1");
    } else if (desc.id === "ollama") {
      const ep = (await p.ask("Ollama endpoint [http://localhost:11434]: ")).trim();
      if (ep !== "") {
        use.endpoint = ep;
        working = applyProviderChoice(config, desc.id, use, ctx.env["ZG_ALLOW_INSECURE_HTTP"] === "1");
      }
    }

    if (!(await acquireKey(ctx, p, desc, working))) {
      say("No key was set up, so nothing was changed.");
      if (desc.credentialSpec(working).envVars[0]) say(`You can also set ${desc.credentialSpec(working).envVars[0]} in your shell and run this again.`);
      return { configured: false, providerId: null };
    }

    const model = await pickModel(ctx, p, desc, working, say);
    if (model === null) throw new ZgError("no model was chosen; nothing was changed");
    const next = applyProviderChoice(config, desc.id, { ...use, model }, ctx.env["ZG_ALLOW_INSECURE_HTTP"] === "1");
    await ctx.manager.save(next);
    say("");
    say(`Ready: ${desc.displayName}, model ${model}.`);
    say("Switch providers or models any time: /provider and /model in the chat, or `zg provider setup`.");
    return { configured: true, providerId: desc.id };
  } catch (err) {
    if (err instanceof PromptCancelled) {
      say("");
      say("Cancelled. Nothing was changed.");
      return { configured: false, providerId: null };
    }
    throw err;
  } finally {
    p.close();
  }
}

/** `zg auth set [provider]`: set or replace one provider's key. */
export async function runAuthSet(ctx: CliContext, providerId: string | undefined): Promise<void> {
  const say = writer(ctx);
  const p = new Prompter(ctx.io);
  try {
    const { config } = await ctx.manager.load();
    const id = providerId ?? config.defaultProvider;
    if (!id) throw new ZgError("name a provider: zg auth set <provider>", { hint: `providers: ${PROVIDERS.map((x) => x.id).join(", ")}` });
    const desc = requireProvider(id);
    if (desc.credentialSpec(config).kind !== "required") {
      say(`${desc.displayName} does not need an API key here.`);
      return;
    }
    const ok = await acquireKey(ctx, p, desc, config);
    say(ok ? "Done." : "No key was changed.");
  } catch (err) {
    if (err instanceof PromptCancelled) {
      say("Cancelled. Nothing was changed.");
      return;
    }
    throw err;
  } finally {
    p.close();
  }
}

/** `zg auth remove <provider>`: delete the saved key (a key in an environment variable is yours to unset). */
export async function runAuthRemove(ctx: CliContext, providerId: string): Promise<void> {
  const say = writer(ctx);
  const desc = requireProvider(providerId);
  const store = await ctx.keyStore();
  if (!store) {
    say("This computer has no key store that zg uses, so zg has no saved key to remove.");
  } else {
    await removeKey(store, ctx.configDir, desc.id);
    say(`Removed the saved ${desc.displayName} key from ${store.label} (if there was one).`);
  }
  const { config } = await ctx.manager.load().catch(() => ({ config: undefined }));
  const name = config ? desc.credentialSpec(config).envVars[0] : undefined;
  if (name && (ctx.env[name] ?? "") !== "") {
    say(`${name} is still set in your environment. zg does not change your environment; unset it yourself:`);
    for (const block of shellInstructions(name, ctx.platform.os)) {
      say(`  ${block.shell}`);
      for (const line of block.unset) say(`    ${line}`);
    }
  }
}
