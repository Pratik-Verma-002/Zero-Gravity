import { fail, ProviderFailure } from "./errors";
import type { Secret } from "./secret";
import type { FetchLike, ProviderErrorCode } from "./types";

export interface HttpContext {
  provider: string;
  fetch: FetchLike;
  secrets: readonly Secret[];
  envVar?: string;
  endpoint?: string;
  /** Time allowed to receive response headers. */
  timeoutMs?: number;
  /** Connection refused means a local server is not running (Ollama), not "network down". */
  localServer?: boolean;
  /** Code for a 404 on this request. */
  notFoundCode?: ProviderErrorCode;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_ERROR_BODY = 4096;

export async function readLimitedText(res: Response, max = MAX_ERROR_BODY): Promise<string> {
  try {
    const text = await res.text();
    return text.length > max ? text.slice(0, max) : text;
  } catch {
    return "";
  }
}

function causeCode(err: unknown): string | undefined {
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause;
  const code = cause?.code ?? (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

function mapNetworkError(ctx: HttpContext, err: unknown, userAborted: boolean, timedOut: boolean): ProviderFailure {
  const base = { envVar: ctx.envVar, endpoint: ctx.endpoint, secrets: ctx.secrets } as const;
  if (userAborted) return fail(ctx.provider, "cancelled", base);
  if (timedOut) return fail(ctx.provider, "timeout", base);
  const code = causeCode(err);
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return fail(ctx.provider, ctx.localServer ? "server-unavailable" : "dns-failure", base);
  if (code === "ECONNREFUSED" && ctx.localServer) return fail(ctx.provider, "server-unavailable", base);
  if (code === "UND_ERR_CONNECT_TIMEOUT" || code === "ETIMEDOUT") return fail(ctx.provider, ctx.localServer ? "server-unavailable" : "timeout", base);
  if (ctx.localServer) return fail(ctx.provider, "server-unavailable", base);
  return fail(ctx.provider, "network-unavailable", { ...base, detail: code });
}

function parseRetryAfter(res: Response): number | undefined {
  const raw = res.headers.get("retry-after");
  if (!raw) return undefined;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(Math.ceil(secs), 3600);
  return undefined;
}

/** Map a non-success HTTP response to a normalized error. The body is redacted and truncated. */
export async function errorFromResponse(ctx: HttpContext, res: Response): Promise<ProviderFailure> {
  const body = await readLimitedText(res);
  const lower = body.toLowerCase();
  const base = { status: res.status, detail: body, envVar: ctx.envVar, endpoint: ctx.endpoint, secrets: ctx.secrets } as const;
  const s = res.status;

  if (s >= 300 && s < 400) {
    return fail(ctx.provider, "endpoint-error", {
      ...base,
      detail: undefined,
      message: "The endpoint tried to redirect the request. Redirects are not followed so your API key is never sent to another host.",
      status: s,
    });
  }
  if (s === 401) return fail(ctx.provider, "auth-failed", base);
  if (s === 403) return fail(ctx.provider, "permission-denied", base);
  if (s === 408) return fail(ctx.provider, "timeout", base);
  if (s === 413) return fail(ctx.provider, "context-length-exceeded", base);
  if (s === 429) {
    const retryAfterSeconds = parseRetryAfter(res);
    return fail(ctx.provider, "rate-limited", retryAfterSeconds === undefined ? base : { ...base, retryAfterSeconds });
  }
  if (s === 404) return fail(ctx.provider, ctx.notFoundCode ?? "endpoint-error", base);
  if (s === 400 || s === 422) {
    if (/context.?(length|window)|too many tokens|maximum context|prompt is too long|token limit|exceeds the (maximum|context)/.test(lower)) {
      return fail(ctx.provider, "context-length-exceeded", base);
    }
    if (/model/.test(lower) && /(not found|does not exist|not supported|invalid|unknown|unavailable)/.test(lower)) {
      return fail(ctx.provider, "invalid-model", base);
    }
    if (/api.?key|credential|unauthori[sz]ed/.test(lower)) return fail(ctx.provider, "auth-failed", base);
    return fail(ctx.provider, "invalid-request", base);
  }
  if (s === 500 || s === 502 || s === 503 || s === 504 || s === 529) return fail(ctx.provider, "service-unavailable", base);
  return fail(ctx.provider, "unknown", { ...base, message: `The provider returned HTTP ${s}.` });
}

/**
 * Perform a request. Never follows redirects (so credentials cannot be forwarded),
 * never retries (chat requests are not idempotent), and always returns a successful
 * (2xx) response or throws a ProviderFailure.
 */
export async function send(ctx: HttpContext, url: string, init: RequestInit, signal?: AbortSignal): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ctx.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onAbort = (): void => controller.abort();
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      throw fail(ctx.provider, "cancelled");
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    const res = await ctx.fetch(url, { ...init, redirect: "manual", signal: controller.signal });
    clearTimeout(timer);
    // Headers received: from here only the caller's signal can abort (the stream may legitimately run long).
    if (signal) {
      signal.removeEventListener("abort", onAbort);
      signal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    if (res.status < 200 || res.status >= 300) throw await errorFromResponse(ctx, res);
    return res;
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof ProviderFailure) throw err;
    throw mapNetworkError(ctx, err, signal?.aborted === true, timedOut);
  }
}

export function parseJsonSafe(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
