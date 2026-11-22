import { levelFor, usableTokens, type ContextLevel, type ContextPolicy } from "./context-policy";
import type { TokenCountKind } from "./token-counter";

export interface ContextBudget {
  windowSize: number;
  replyReserve: number;
  /** windowSize - replyReserve */
  usable: number;
  /** Tokens the prompt is expected to use. See `kind`: this is never exact before a request is sent. */
  used: number;
  kind: TokenCountKind;
  remaining: number;
  /** used / usable, 0-100+ (may exceed 100). */
  percent: number;
  level: ContextLevel;
}

export function computeBudget(used: number, kind: TokenCountKind, policy: ContextPolicy): ContextBudget {
  const usable = usableTokens(policy);
  return {
    windowSize: policy.windowSize,
    replyReserve: policy.replyReserve,
    usable,
    used,
    kind,
    remaining: usable - used,
    percent: (used / usable) * 100,
    level: levelFor(used, policy),
  };
}
