import type { Config } from "../config/schema";
import { resolveCredentialStatus, readCredential, type CredentialSpec, type CredentialStatus } from "./auth";
import type { ChatBackend } from "./backend";
import { AnthropicBackend } from "./anthropic";
import { validateEndpoint, validateModelId } from "./endpoint";
import { fail } from "./errors";
import { GeminiBackend } from "./gemini";
import { OllamaBackend, OLLAMA_DEFAULT_ENDPOINT } from "./ollama";
import { OpenAIBackend } from "./openai";
import { OpenAICompatibleBackend } from "./openai-compatible";
import { BUILTIN_PROVIDER_IDS, type BuiltinProviderId, type FetchLike, type ModelList } from "./types";

type Env = Readonly<Record<string, string | undefined>>;

export interface BackendInput {
  config: Config;
  env: Env;
  fetch: FetchLike;
  /** Explicit model for this session; otherwise config / provider default. */
  model?: string | null;
  timeoutMs?: number;
}

export interface ProviderDescriptor {
  id: BuiltinProviderId;
  displayName: string;
  description: string;
  /** null means the user must choose (Ollama installs differ; custom servers differ). */
  defaultModel: string | null;
  /** Static identifiers shipped with zg. Never proof that your account can use them. */
  knownModels: readonly string[];
  knownModelsNote: string;
  supportsStreaming: boolean;
  /** Human-readable requirements, shown by `zg providers`. */
  configRequirements: readonly string[];
  credentialSpec(config: Config): CredentialSpec;
  createBackend(input: BackendInput): ChatBackend;
}

const KNOWN_NOTE = "Static identifiers bundled with zg; not verified against your account or the live API. Use `zg models list <provider>` for a live list.";

function insecureOk(env: Env): boolean {
  return env["ZG_ALLOW_INSECURE_HTTP"] === "1";
}

function pickModel(desc: { id: string; defaultModel: string | null }, input: BackendInput): string | null {
  const explicit = input.model ?? (input.config.defaultProvider === desc.id ? input.config.defaultModel : null);
  return explicit ?? desc.defaultModel;
}

function requireModel(id: string, model: string | null): string {
  if (!model) {
    throw fail(id, "invalid-model", { message: "No model is selected for this provider.", hint: "Pick one with /model <id> or `zg provider use <provider> --model <id>`." });
  }
  const v = validateModelId(model);
  if (!v.ok) throw fail(id, "invalid-model", { message: v.reason });
  return v.value;
}

function simpleCreds(envVar: string): (config: Config) => CredentialSpec {
  return () => ({ kind: "required", envVars: [envVar] });
}

/** OpenAI-compatible cloud services with a fixed, official endpoint (so a key can never be redirected). */
function preset(opts: { id: BuiltinProviderId; displayName: string; description: string; endpoint: string; envVar: string; note: string }): ProviderDescriptor {
  return {
    id: opts.id,
    displayName: opts.displayName,
    description: opts.description,
    defaultModel: null,
    knownModels: [],
    knownModelsNote: opts.note,
    supportsStreaming: true,
    configRequirements: [`${opts.envVar} environment variable, or a key saved with \`zg auth set ${opts.id}\``, "a model id (pick one from the live list)"],
    credentialSpec: simpleCreds(opts.envVar),
    createBackend(input) {
      const cred = readCredential(this.credentialSpec(input.config), input.env);
      return new OpenAICompatibleBackend({
        id: opts.id,
        displayName: opts.displayName,
        model: requireModel(opts.id, pickModel(this, input)),
        endpoint: opts.endpoint,
        secret: cred?.secret ?? null,
        envVar: opts.envVar,
        authRequired: true,
        fetch: input.fetch,
        ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
      });
    },
  };
}

export const PROVIDERS: readonly ProviderDescriptor[] = [
  preset({
    id: "openrouter",
    displayName: "OpenRouter",
    description: "OpenRouter (openrouter.ai): one key for many hosted models.",
    endpoint: "https://openrouter.ai/api/v1",
    envVar: "OPENROUTER_API_KEY",
    note: "OpenRouter's catalogue changes often and has no static list here. Use `zg models list openrouter` for the live list.",
  }),
  preset({
    id: "groq",
    displayName: "Groq",
    description: "Groq Cloud (api.groq.com), fast hosted open models.",
    endpoint: "https://api.groq.com/openai/v1",
    envVar: "GROQ_API_KEY",
    note: "Groq's model list changes often and has no static list here. Use `zg models list groq` for the live list.",
  }),
  {
    id: "openai",
    displayName: "OpenAI",
    description: "OpenAI API (api.openai.com), streaming chat completions.",
    defaultModel: "gpt-4o-mini",
    knownModels: ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-4.1-mini"],
    knownModelsNote: KNOWN_NOTE,
    supportsStreaming: true,
    configRequirements: ["OPENAI_API_KEY environment variable"],
    credentialSpec: simpleCreds("OPENAI_API_KEY"),
    createBackend(input) {
      const spec = this.credentialSpec(input.config);
      const cred = readCredential(spec, input.env);
      return new OpenAIBackend({ model: requireModel("openai", pickModel(this, input)), secret: cred?.secret ?? null, envVar: "OPENAI_API_KEY", fetch: input.fetch, ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}) });
    },
  },
  {
    id: "anthropic",
    displayName: "Anthropic Claude",
    description: "Anthropic Messages API (api.anthropic.com), streaming.",
    defaultModel: "claude-sonnet-5-5",
    knownModels: ["claude-fable-5-1", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
    knownModelsNote: KNOWN_NOTE,
    supportsStreaming: true,
    configRequirements: ["ANTHROPIC_API_KEY environment variable"],
    credentialSpec: simpleCreds("ANTHROPIC_API_KEY"),
    createBackend(input) {
      const cred = readCredential(this.credentialSpec(input.config), input.env);
      return new AnthropicBackend({ model: requireModel("anthropic", pickModel(this, input)), secret: cred?.secret ?? null, envVar: "ANTHROPIC_API_KEY", fetch: input.fetch, ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}) });
    },
  },
  {
    id: "gemini",
    displayName: "Google Gemini",
    description: "Google Gemini API (generativelanguage.googleapis.com), streaming.",
    defaultModel: "gemini-2.5-flash",
    knownModels: ["gemini-2.5-pro", "gemini-2.5-flash"],
    knownModelsNote: KNOWN_NOTE,
    supportsStreaming: true,
    configRequirements: ["GEMINI_API_KEY environment variable"],
    credentialSpec: simpleCreds("GEMINI_API_KEY"),
    createBackend(input) {
      const cred = readCredential(this.credentialSpec(input.config), input.env);
      return new GeminiBackend({ model: requireModel("gemini", pickModel(this, input)), secret: cred?.secret ?? null, envVar: "GEMINI_API_KEY", fetch: input.fetch, ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}) });
    },
  },
  {
    id: "ollama",
    displayName: "Ollama (local)",
    description: "A local Ollama server. No cloud account; models run on your machine.",
    defaultModel: null,
    knownModels: [],
    knownModelsNote: "Ollama models are whatever is installed locally. Use `zg models list ollama` (the server must be running).",
    supportsStreaming: true,
    configRequirements: [`Ollama running (default ${OLLAMA_DEFAULT_ENDPOINT}; change with \`zg config set ollamaEndpoint <url>\`)`, "a model you have pulled yourself (zg never downloads models)", "OLLAMA_API_KEY only if your server sits behind authentication (optional)"],
    credentialSpec: () => ({ kind: "optional", envVars: ["OLLAMA_API_KEY"] }),
    createBackend(input) {
      const raw = input.config.ollamaEndpoint ?? OLLAMA_DEFAULT_ENDPOINT;
      const v = validateEndpoint(raw, { allowInsecureHttp: insecureOk(input.env) });
      if (!v.ok) throw fail("ollama", "invalid-request", { message: `Invalid Ollama endpoint: ${v.reason}`, hint: "Fix it with `zg config set ollamaEndpoint <url>`." });
      const cred = readCredential(this.credentialSpec(input.config), input.env);
      const model = pickModel(this, input);
      return new OllamaBackend({ model: model ? requireModel("ollama", model) : null, endpoint: v.value, secret: cred?.secret ?? null, envVar: "OLLAMA_API_KEY", fetch: input.fetch, ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}) });
    },
  },
  {
    id: "openai-compatible",
    displayName: "OpenAI-compatible endpoint",
    description: "Any server that implements POST <url>/chat/completions (LM Studio, vLLM, OpenRouter, LiteLLM, ...). Compatibility varies by server.",
    defaultModel: null,
    knownModels: [],
    knownModelsNote: "Depends on the endpoint. Use `zg models list openai-compatible` if the server implements /models.",
    supportsStreaming: true,
    configRequirements: ["endpoint URL (https, or http for localhost)", "model name", "name of the env var holding the key (not the key itself), unless the server needs none"],
    credentialSpec(config) {
      const ce = config.customEndpoint;
      if (!ce) return { kind: "none", envVars: [] };
      if (!ce.requiresKey) return { kind: "none", envVars: [] };
      return { kind: "required", envVars: ce.envVar ? [ce.envVar] : [] };
    },
    createBackend(input) {
      const ce = input.config.customEndpoint;
      if (!ce) {
        throw fail("openai-compatible", "not-configured", { message: "No custom endpoint is configured.", hint: "Run `zg provider use openai-compatible --endpoint <url> --model <id> --env-var <NAME>`." });
      }
      const v = validateEndpoint(ce.url, { allowInsecureHttp: insecureOk(input.env) });
      if (!v.ok) throw fail("openai-compatible", "invalid-request", { message: `Invalid endpoint: ${v.reason}` });
      const spec = this.credentialSpec(input.config);
      const cred = readCredential(spec, input.env);
      return new OpenAICompatibleBackend({
        model: requireModel("openai-compatible", pickModel(this, input)),
        endpoint: v.value,
        ...(ce.displayName ? { displayName: ce.displayName } : {}),
        secret: cred?.secret ?? null,
        envVar: ce.envVar,
        authRequired: ce.requiresKey,
        fetch: input.fetch,
        ...(input.timeoutMs ? { timeoutMs: input.timeoutMs } : {}),
      });
    },
  },
];

export function listProviderIds(): readonly string[] {
  return BUILTIN_PROVIDER_IDS;
}

export function getProvider(id: string): ProviderDescriptor | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

/** Like getProvider but throws a user-facing error with the valid ids. */
export function requireProvider(id: string): ProviderDescriptor {
  const found = getProvider(id.trim().toLowerCase());
  if (!found) throw new UnknownProviderError(id);
  return found;
}

export class UnknownProviderError extends Error {
  constructor(id: string) {
    super(`unknown provider "${id.slice(0, 40)}". Valid providers: ${BUILTIN_PROVIDER_IDS.join(", ")}`);
    this.name = "UnknownProviderError";
  }
}

export type ConfigReadiness = "ready" | "missing-credentials" | "invalid-credentials-format" | "needs-config";

export interface ProviderStatus {
  id: string;
  displayName: string;
  readiness: ConfigReadiness;
  credential: CredentialStatus;
  /** Plain-language explanation. Never contains a key. */
  detail: string;
  model: string | null;
  /** Always false here: readiness is local-only. Use validateConnection for a real check. */
  connectionVerified: false;
}

/** Local, offline status: is the provider configured and is a key present? Does NOT contact the network. */
export function describeProviderStatus(desc: ProviderDescriptor, config: Config, env: Env): ProviderStatus {
  const credential = resolveCredentialStatus(desc.credentialSpec(config), env);
  const model = pickModel(desc, { config, env, fetch: undefined as never });
  const base = { id: desc.id, displayName: desc.displayName, credential, model, connectionVerified: false as const };

  if (desc.id === "openai-compatible") {
    const ce = config.customEndpoint;
    if (!ce) return { ...base, readiness: "needs-config", detail: "No custom endpoint configured." };
    const v = validateEndpoint(ce.url, { allowInsecureHttp: insecureOk(env) });
    if (!v.ok) return { ...base, readiness: "needs-config", detail: `Endpoint invalid: ${v.reason}` };
    if (!model) return { ...base, readiness: "needs-config", detail: "No model selected." };
    if (ce.requiresKey && !ce.envVar) return { ...base, readiness: "needs-config", detail: "The endpoint requires a key but no environment variable name is configured." };
  }
  switch (credential.state) {
    case "missing":
      return { ...base, readiness: "missing-credentials", detail: `${credential.envVars.join(" or ")} is not set.` };
    case "invalid":
      return { ...base, readiness: "invalid-credentials-format", detail: `${credential.envVar} is set but contains characters that are not valid in a key (quotes, spaces or line breaks?).` };
    case "present":
      return { ...base, readiness: "ready", detail: `Key found in ${credential.envVar} (not verified until you connect).` };
    case "optional-absent":
      return { ...base, readiness: "ready", detail: "No key needed unless your server requires one." };
    case "not-required":
      return { ...base, readiness: "ready", detail: "No key required." };
  }
}

/** The static, bundled catalog. Always labelled source "known". */
export function knownModelList(desc: ProviderDescriptor): ModelList {
  return { source: "known", models: desc.knownModels.map((id) => ({ id })), note: desc.knownModelsNote };
}
