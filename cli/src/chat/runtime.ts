import type { Config } from "../config/schema";
import type { ChatBackend } from "../providers/backend";
import { validateModelId } from "../providers/endpoint";
import { toProviderError } from "../providers/errors";
import {
  describeProviderStatus,
  knownModelList,
  PROVIDERS,
  requireProvider,
  type ProviderDescriptor,
  type ProviderStatus,
} from "../providers/registry";
import type { ConnectionResult, ConnectionState, FetchLike, ModelList, ProviderError } from "../providers/types";
import type { ProviderView } from "./view";

type Env = Readonly<Record<string, string | undefined>>;

export interface RuntimeDeps {
  config: Config;
  env: Env;
  fetch: FetchLike;
  timeoutMs?: number;
  /** Test seam: build the backend yourself instead of using the registry's factory. */
  backendFactory?: (desc: ProviderDescriptor, model: string | null) => ChatBackend;
}

/** Failures that mean "this provider/model/endpoint is not usable as configured" (vs transient ones). */
const HARD_FAILURES: ReadonlySet<string> = new Set([
  "auth-failed",
  "permission-denied",
  "missing-credentials",
  "invalid-credentials-format",
  "invalid-model",
  "server-unavailable",
  "dns-failure",
  "network-unavailable",
  "endpoint-error",
]);

/**
 * Holds the provider/model selected for THIS chat session, plus its connection
 * state. Selection here is session-only: it never writes the config file, so a
 * slash command cannot silently change saved settings.
 */
export class ChatRuntime {
  readonly #deps: RuntimeDeps;
  #desc: ProviderDescriptor | null = null;
  #backend: ChatBackend | null = null;
  #conn: ConnectionState = "unconfigured";
  #detail = "No AI provider is selected.";

  constructor(deps: RuntimeDeps) {
    this.#deps = deps;
  }

  get backend(): ChatBackend | null {
    return this.#backend;
  }

  get descriptor(): ProviderDescriptor | null {
    return this.#desc;
  }

  get config(): Config {
    return this.#deps.config;
  }

  get view(): ProviderView {
    const desc = this.#desc;
    if (!desc || !this.#backend) {
      return {
        providerId: desc?.id ?? null,
        providerName: desc?.displayName ?? "Not configured",
        model: null,
        connection: "unconfigured",
        detail: this.#detail,
        credentialEnv: null,
        supportsStreaming: false,
      };
    }
    const spec = desc.credentialSpec(this.#deps.config);
    return {
      providerId: desc.id,
      providerName: this.#backend.displayName,
      model: this.#backend.model,
      connection: this.#conn,
      detail: this.#detail,
      credentialEnv: spec.envVars[0] ?? null,
      supportsStreaming: this.#backend.supportsStreaming,
    };
  }

  /** Offline status of every provider (no network). */
  providerStatuses(): ProviderStatus[] {
    return PROVIDERS.map((p) => describeProviderStatus(p, this.#deps.config, this.#deps.env));
  }

  #build(desc: ProviderDescriptor, model: string | null): ChatBackend {
    if (this.#deps.backendFactory) return this.#deps.backendFactory(desc, model);
    return desc.createBackend({
      config: this.#deps.config,
      env: this.#deps.env,
      fetch: this.#deps.fetch,
      model,
      ...(this.#deps.timeoutMs ? { timeoutMs: this.#deps.timeoutMs } : {}),
    });
  }

  #applyLocalState(desc: ProviderDescriptor): void {
    const status = describeProviderStatus(desc, this.#deps.config, this.#deps.env);
    if (status.readiness === "missing-credentials" || status.readiness === "invalid-credentials-format") {
      this.#conn = "missing-credentials";
    } else {
      this.#conn = "unverified";
    }
    this.#detail = status.detail;
  }

  /**
   * Select a provider (and optionally a model) for this session. Throws
   * UnknownProviderError, a ProviderFailure (for example no model chosen) or
   * a ZgError-free Error; the previous selection is kept on failure.
   */
  select(providerId: string, model?: string | null): ProviderView {
    const desc = requireProvider(providerId);
    let chosen: string | null = model ?? null;
    if (chosen === null && desc.id === this.#desc?.id) chosen = this.#backend?.model ?? null;
    if (chosen !== null) {
      const v = validateModelId(chosen);
      if (!v.ok) throw new Error(v.reason);
      chosen = v.value;
    }
    const backend = this.#build(desc, chosen);
    this.#desc = desc;
    this.#backend = backend;
    this.#applyLocalState(desc);
    return this.view;
  }

  /** Change the model for the current provider (session only). Not verified until /connect or a reply. */
  setModel(model: string): ProviderView {
    const desc = this.#desc;
    if (!desc || !this.#backend) throw new Error("no provider is selected; use /provider first");
    const v = validateModelId(model);
    if (!v.ok) throw new Error(v.reason);
    this.#backend = this.#build(desc, v.value);
    this.#applyLocalState(desc);
    return this.view;
  }

  /** Return to the unconfigured state for this session. Saved config is untouched. */
  disconnect(): void {
    this.#backend = null;
    this.#desc = null;
    this.#conn = "unconfigured";
    this.#detail = "Disconnected for this session. Saved configuration was not changed. Use /provider to select one again.";
  }

  /** Real connection check. Never reports success unless the provider answered an authenticated request. */
  async connect(signal?: AbortSignal): Promise<ConnectionResult> {
    const backend = this.#backend;
    if (!backend) {
      const error: ProviderError = {
        code: "not-configured",
        provider: "none",
        message: "No AI provider is selected.",
        hint: "Use /provider <id> to select one.",
        retryable: false,
      };
      return { state: "failed", detail: error.message, modelVerified: null, error };
    }
    const result = await backend.validateConnection(signal);
    if (result.state === "connected") {
      this.#conn = "connected";
      this.#detail = result.detail;
    } else if (result.state === "unverified") {
      this.#conn = "unverified";
      this.#detail = result.detail;
    } else {
      this.#conn = "failed";
      this.#detail = result.detail;
    }
    return result;
  }

  /** A completed reply is proof the connection works. */
  markReplySucceeded(): void {
    if (!this.#backend) return;
    this.#conn = "connected";
    this.#detail = "Last request completed successfully.";
  }

  markReplyFailed(error: ProviderError): void {
    if (!this.#backend) return;
    if (HARD_FAILURES.has(error.code)) {
      this.#conn = "failed";
      this.#detail = error.message;
    }
  }

  /**
   * List models. Cloud and custom providers return a LIVE list when a request
   * succeeds; otherwise the caller can fall back to `known()`.
   */
  async listModels(providerId?: string, signal?: AbortSignal): Promise<{ list: ModelList; descriptor: ProviderDescriptor }> {
    const desc = providerId ? requireProvider(providerId) : this.#desc;
    if (!desc) throw new Error("no provider is selected; use /provider first");
    const backend = this.#desc?.id === desc.id && this.#backend ? this.#backend : this.#build(desc, null);
    return { list: await backend.listModels(signal), descriptor: desc };
  }

  known(providerId?: string): { list: ModelList; descriptor: ProviderDescriptor } {
    const desc = providerId ? requireProvider(providerId) : this.#desc;
    if (!desc) throw new Error("no provider is selected; use /provider first");
    return { list: knownModelList(desc), descriptor: desc };
  }

  /** Convert an unexpected failure into a safe normalized error. */
  normalize(err: unknown): ProviderError {
    return toProviderError(this.#desc?.id ?? "unknown", err);
  }
}
