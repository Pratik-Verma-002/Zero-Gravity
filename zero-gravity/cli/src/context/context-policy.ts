import type { ContextSettings } from "../config/schema";

export type ContextLevel = "ok" | "warn" | "compact" | "exceeded";

/** The user's context limits, validated by the config schema. Nothing here is model-specific. */
export interface ContextPolicy {
  windowSize: number;
  replyReserve: number;
  warnAtPercent: number;
  compactionEnabled: boolean;
  compactAtPercent: number;
  keepRecentMessages: number;
}

export function policyFromSettings(s: ContextSettings): ContextPolicy {
  return {
    windowSize: s.windowSize,
    replyReserve: s.replyReserve,
    warnAtPercent: s.warnAtPercent,
    compactionEnabled: s.compaction.enabled,
    compactAtPercent: s.compaction.thresholdPercent,
    keepRecentMessages: s.compaction.keepRecentMessages,
  };
}

/** Tokens available for the prompt: the window minus the space reserved for the reply. */
export function usableTokens(policy: ContextPolicy): number {
  return Math.max(1, policy.windowSize - policy.replyReserve);
}

export function levelFor(usedTokens: number, policy: ContextPolicy): ContextLevel {
  const usable = usableTokens(policy);
  if (usedTokens > usable) return "exceeded";
  const percent = (usedTokens / usable) * 100;
  if (policy.compactionEnabled && percent >= policy.compactAtPercent) return "compact";
  if (percent >= policy.warnAtPercent) return "warn";
  return "ok";
}
