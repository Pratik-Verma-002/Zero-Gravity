/**
 * Heuristics for credential-looking strings. Used to (a) scrub output and
 * (b) refuse to persist secrets in the config file. Not a guarantee.
 */
const SECRET_VALUE_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/g, // generic "sk-" style API keys
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack tokens
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, // PEM private keys (even when cut off)
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JSON web tokens
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g, // Stripe-style keys
  /\bnpm_[A-Za-z0-9]{30,}/g, // npm tokens
  /\b(?:glpat|github_pat)_[A-Za-z0-9_-]{20,}/g, // GitLab / fine-grained GitHub tokens
  /(?<=:\/\/[^\s:@/]{1,100}:)[^\s@/]{3,200}(?=@)/g, // password inside a URL: scheme://user:PASSWORD@host
  /(?<=(?<![A-Za-z0-9])(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\s*[=:]\s*["']?)[^\s"',;&]{6,}/gi, // key=value assignments
];

const SECRET_KEY_PATTERN = /(api[-_]?key|secret|token|passw(or)?d|credential|auth)/i;

export function redactSecrets(text: string): string {
  let out = text;
  for (const pattern of SECRET_VALUE_PATTERNS) out = out.replace(pattern, "[REDACTED]");
  return out;
}

export function looksLikeSecretValue(value: string): boolean {
  return SECRET_VALUE_PATTERNS.some((p) => {
    p.lastIndex = 0;
    return p.test(value);
  });
}

export function looksLikeSecretKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}
