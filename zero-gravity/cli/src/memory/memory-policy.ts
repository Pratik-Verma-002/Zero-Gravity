import { createHash } from "node:crypto";
import { MemoryError, MEMORY_KINDS, type MemoryEntry, type MemoryKind } from "./memory-types";

/**
 * Sensitive-data detection. It is a set of patterns, NOT a guarantee: it finds common key and token
 * shapes, private-key blocks, password-looking assignments and credentials inside URLs. It cannot
 * recognise a secret that has no recognisable shape (a passphrase typed as a sentence, say).
 */
const PATTERNS: readonly { name: string; re: RegExp }[] = [
  { name: "private key", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g },
  { name: "API key", re: /\bsk-[A-Za-z0-9_-]{16,}/g },
  { name: "API key", re: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { name: "GitHub token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { name: "GitLab token", re: /\bglpat-[A-Za-z0-9_-]{16,}/g },
  { name: "npm token", re: /\bnpm_[A-Za-z0-9]{30,}/g },
  { name: "AWS access key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{30,}/g },
  { name: "Slack token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { name: "bearer token", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi },
  { name: "JSON web token", re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { name: "credentials in a URL", re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@[^\s/]+/gi },
  { name: "password or token assignment", re: /\b(?:pass(?:word|wd)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|auth(?:orization)?|credential)s?\b["']?\s*[:=]\s*["']?[^\s"',;]{6,}/gi },
];

export interface SensitiveFinding {
  kind: string;
  count: number;
}

export function detectSensitive(text: string): SensitiveFinding[] {
  const found = new Map<string, number>();
  for (const { name, re } of PATTERNS) {
    re.lastIndex = 0;
    const m = text.match(re);
    if (m) found.set(name, (found.get(name) ?? 0) + m.length);
  }
  return [...found].map(([kind, count]) => ({ kind, count }));
}

export function redactSensitive(text: string): string {
  let out = text;
  for (const { re } of PATTERNS) out = out.replace(re, "[REDACTED]");
  return out;
}

export function hasSensitive(text: string): boolean {
  return detectSensitive(text).length > 0;
}

export function normaliseText(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim();
}

export function textHash(text: string): string {
  return createHash("sha256").update(normaliseText(text).toLowerCase()).digest("hex").slice(0, 32);
}

/** Remove control characters (except newline and tab) so stored text cannot disturb a terminal. */
export function cleanText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.normalize("NFC").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f‪-‮⁦-⁩]/g, "").replace(/\r\n?/g, "\n").trim();
}

export interface PolicyLimits {
  maxEntries: number;
  maxEntryChars: number;
}

/** Check a user-supplied memory text. Sensitive text is REFUSED, never stored in redacted form. */
export function checkEntryText(raw: string, limits: PolicyLimits): string {
  const text = cleanText(raw);
  if (text === "") throw new MemoryError("invalid", "A memory entry cannot be empty.");
  if (text.length > limits.maxEntryChars) throw new MemoryError("invalid", `That entry is ${text.length} characters; the limit is ${limits.maxEntryChars} (memory.maxEntryChars).`, "Keep entries short and specific.");
  const found = detectSensitive(text);
  if (found.length > 0) {
    throw new MemoryError("sensitive", `That text looks like it contains sensitive information (${found.map((f) => f.kind).join(", ")}), so it was not saved.`, "Memory never stores passwords, keys, tokens or credentials. Remove the secret and save the rest. Detection is pattern-based and not perfect: you are responsible for what you save.");
  }
  return text;
}

export function parseKind(raw: string | undefined): MemoryKind {
  const k = (raw ?? "context").toLowerCase();
  if (!(MEMORY_KINDS as readonly string[]).includes(k)) throw new MemoryError("invalid", `Unknown kind "${raw}". Use one of: ${MEMORY_KINDS.join(", ")}.`);
  return k as MemoryKind;
}

export function findDuplicate(entries: readonly MemoryEntry[], text: string, exceptId?: string): MemoryEntry | undefined {
  const h = textHash(text);
  return entries.find((e) => e.hash === h && e.id !== exceptId);
}
