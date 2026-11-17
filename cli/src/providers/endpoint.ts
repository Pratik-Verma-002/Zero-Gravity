export type Validation<T> = { ok: true; value: T } | { ok: false; reason: string };

/** localhost, 127.0.0.0/8 and ::1 only. LAN addresses are deliberately NOT treated as local. */
export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

export interface EndpointOptions {
  /**
   * Explicit local-development exception: allow plain http to non-loopback hosts
   * (for example a LAN Ollama server). Off by default; enabled by ZG_ALLOW_INSECURE_HTTP=1.
   */
  allowInsecureHttp?: boolean;
}

/**
 * Validate an endpoint base URL. Rules:
 * - http(s) only; no embedded username/password; no query string or fragment
 *   (so keys can never ride along in a URL);
 * - https required for remote hosts; plain http only for loopback, or with the explicit opt-in.
 * Returns the URL without a trailing slash.
 */
export function validateEndpoint(raw: string, options: EndpointOptions = {}): Validation<string> {
  const text = raw.trim();
  if (text === "" || text.length > 300) return { ok: false, reason: "endpoint must be a URL of at most 300 characters" };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, reason: "that is not a valid URL (example: https://api.example.com/v1)" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, reason: "endpoint must start with https:// (or http:// for localhost)" };
  if (url.username || url.password) return { ok: false, reason: "endpoint must not contain a username or password; keys belong in an environment variable" };
  if (url.search || url.hash) return { ok: false, reason: "endpoint must not contain a query string or fragment" };
  if (url.protocol === "http:" && !isLoopbackHost(url.hostname) && !options.allowInsecureHttp) {
    return {
      ok: false,
      reason: "remote endpoints must use https:// so credentials are encrypted in transit (plain http is allowed for localhost only; set ZG_ALLOW_INSECURE_HTTP=1 to override for a trusted network)",
    };
  }
  return { ok: true, value: `${url.origin}${url.pathname.replace(/\/+$/, "")}` };
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/** Names that hold another provider's key. A custom endpoint must never be pointed at them. */
export const RESERVED_ENV_VARS: ReadonlySet<string> = new Set([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "OLLAMA_API_KEY",
]);

/** Validates the NAME of an environment variable (never a key). A pasted key fails this check. */
export function validateEnvVarName(raw: string, opts: { allowReserved?: boolean } = {}): Validation<string> {
  const name = raw.trim();
  if (!ENV_NAME.test(name)) {
    return { ok: false, reason: "must be an environment variable NAME such as MY_PROVIDER_API_KEY (letters, digits, underscore). Never paste the key itself." };
  }
  if (!opts.allowReserved && RESERVED_ENV_VARS.has(name.toUpperCase())) {
    return { ok: false, reason: `${name} belongs to a built-in provider; use a different variable for a custom endpoint so that key is never sent to another host` };
  }
  return { ok: true, value: name };
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;

export function validateModelId(raw: string): Validation<string> {
  const id = raw.trim();
  if (!MODEL_ID.test(id)) {
    return { ok: false, reason: "that is not a valid model identifier (letters, digits and . _ : / @ + - only, up to 128 characters)" };
  }
  return { ok: true, value: id };
}

export function validateDisplayName(raw: string): Validation<string> {
  const name = raw.trim();
  if (name === "" || name.length > 60) return { ok: false, reason: "display name must be 1 to 60 characters" };
  for (const ch of name) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return { ok: false, reason: "display name must not contain control characters" };
  }
  return { ok: true, value: name };
}
