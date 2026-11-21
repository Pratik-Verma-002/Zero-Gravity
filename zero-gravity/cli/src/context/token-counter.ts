import type { ChatMessage } from "../providers/types";

/**
 * Token counting.
 *
 * Exact counts come ONLY from the provider (`reported`). Before a request is sent there is no exact
 * number, so zg uses a documented heuristic (`estimate`), optionally scaled by how far previous
 * estimates were from what the same provider/model reported (`calibrated`). Estimates are always
 * labelled as such and are never presented as exact.
 *
 * Provider-official counting endpoints exist for some providers but are not implemented: they need
 * an extra network call per request, and zg does not send conversation content anywhere the user
 * did not ask. The `TokenCounter` interface is where such a counter would plug in.
 */
export type TokenCountKind = "estimate" | "calibrated" | "reported";

export interface TokenCount {
  tokens: number;
  kind: TokenCountKind;
}

export interface TokenCounter {
  readonly id: string;
  readonly kind: Exclude<TokenCountKind, "reported">;
  count(messages: readonly ChatMessage[]): number;
}

/** Per-message framing (role markers, separators) that providers add. Typical values are 3-4. */
export const MESSAGE_OVERHEAD_TOKENS = 4;
/** Tokens a provider adds to prime the reply. */
export const REPLY_PRIMING_TOKENS = 3;

function isWideScript(cp: number): boolean {
  return (
    (cp >= 0x3040 && cp <= 0x30ff) || // Hiragana, Katakana
    (cp >= 0x3400 && cp <= 0x9fff) || // CJK ideographs
    (cp >= 0xac00 && cp <= 0xd7af) || // Hangul
    (cp >= 0xf900 && cp <= 0xfaff) || // CJK compatibility
    (cp >= 0x20000 && cp <= 0x2ffff) // CJK extensions
  );
}

/**
 * Heuristic token estimate for text.
 * - ASCII: about 4 characters per token (common for English prose and code).
 * - Chinese/Japanese/Korean: about 1 token per character.
 * - Other non-ASCII (accented, Cyrillic, Arabic, emoji ...): about 1 token per 2 characters.
 * Real tokenizers differ by model; the result can be off by a wide margin, in either direction.
 */
export function estimateTextTokens(text: string): number {
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < 0x80) units += 0.25;
    else if (isWideScript(cp)) units += 1;
    else units += 0.5;
  }
  return Math.ceil(units);
}

export class HeuristicTokenCounter implements TokenCounter {
  readonly id = "heuristic-v1";
  readonly kind = "estimate" as const;

  count(messages: readonly ChatMessage[]): number {
    let total = messages.length > 0 ? REPLY_PRIMING_TOKENS : 0;
    for (const m of messages) total += estimateTextTokens(m.content) + MESSAGE_OVERHEAD_TOKENS;
    return total;
  }
}

const MIN_RATIO = 0.5;
const MAX_RATIO = 2;
const WINDOW = 5;

/**
 * Learns, per provider+model, how the heuristic compares with the provider's own prompt-token count,
 * and scales future estimates by that ratio (clamped to 0.5-2). Nothing is assumed for a model that
 * has not reported usage yet.
 */
export class Calibration {
  readonly #samples = new Map<string, { estimated: number; reported: number }[]>();

  static key(provider: string, model: string | null): string {
    return `${provider}\u0000${model ?? ""}`;
  }

  observe(provider: string, model: string | null, estimatedInput: number, reportedInput: number): void {
    if (!(estimatedInput > 0) || !(reportedInput > 0)) return;
    const key = Calibration.key(provider, model);
    const list = this.#samples.get(key) ?? [];
    list.push({ estimated: estimatedInput, reported: reportedInput });
    if (list.length > WINDOW) list.shift();
    this.#samples.set(key, list);
  }

  /** Ratio reported/estimated, or null if there is no data for this provider+model. */
  ratio(provider: string, model: string | null): number | null {
    const list = this.#samples.get(Calibration.key(provider, model));
    if (!list || list.length === 0) return null;
    let e = 0;
    let r = 0;
    for (const s of list) {
      e += s.estimated;
      r += s.reported;
    }
    return Math.min(MAX_RATIO, Math.max(MIN_RATIO, r / e));
  }

  samples(provider: string, model: string | null): number {
    return this.#samples.get(Calibration.key(provider, model))?.length ?? 0;
  }
}

/** Count a message list with the given counter, applying calibration if available. */
export function countPrompt(
  counter: TokenCounter,
  calibration: Calibration | undefined,
  provider: string,
  model: string | null,
  messages: readonly ChatMessage[],
): TokenCount {
  const base = counter.count(messages);
  const ratio = calibration?.ratio(provider, model) ?? null;
  if (ratio === null) return { tokens: base, kind: counter.kind };
  return { tokens: Math.ceil(base * ratio), kind: "calibrated" };
}
