import type { Message } from "../chat/message";
import type { ChatSession } from "../chat/session";
import type { ChatMessage, TokenUsage } from "../providers/types";
import { planCompaction, type CompactionPlan, type Compactor } from "./compaction";
import { buildContext } from "./context-builder";
import { ContextError } from "./context-errors";
import type { ContextLevel, ContextPolicy } from "./context-policy";
import { computeBudget, type ContextBudget } from "./context-window";
import { Calibration, countPrompt, HeuristicTokenCounter, type TokenCounter } from "./token-counter";

export interface PrepareInput {
  text: string;
  provider: string;
  model: string | null;
  systemPrompt: string | null;
}

export interface PreparedRequest {
  /** The exact payload to send. Never mutated afterwards. */
  messages: ChatMessage[];
  budget: ContextBudget;
  /** Set when the level rose since the last request, so the user is warned once, not every message. */
  warn: ContextLevel | null;
}

export interface ContextStatus {
  budget: ContextBudget;
  messages: number;
  archived: number;
  /** Tokens the compaction note alone is expected to use. */
  compactionNoteTokens: number;
  plan: CompactionPlan | null;
  calibrationSamples: number;
  calibrationRatio: number | null;
}

/**
 * Owns the conversation payload and the budget for one chat session. It reuses the session's
 * messages; it never edits them except through `session.applyCompaction` (which archives, not deletes).
 */
export class ContextManager {
  readonly #session: ChatSession;
  readonly #policy: () => ContextPolicy;
  readonly #counter: TokenCounter;
  readonly #calibration = new Calibration();
  #lastWarned: ContextLevel = "ok";
  /** Estimate of the last prepared prompt, paired with the provider's report when it arrives. */
  #pending: { provider: string; model: string | null; estimated: number } | null = null;

  constructor(session: ChatSession, policy: () => ContextPolicy, counter: TokenCounter = new HeuristicTokenCounter()) {
    this.#session = session;
    this.#policy = policy;
    this.#counter = counter;
  }

  /**
   * Build the next request and check it against the budget. Throws ContextError("too-large") instead
   * of returning an oversized request; the session is not touched either way.
   */
  prepare(input: PrepareInput): PreparedRequest {
    const messages = buildContext({
      systemPrompt: input.systemPrompt,
      compactionNote: this.#session.compaction?.note ?? null,
      history: this.#session.messages,
      newUserMessage: input.text,
    });
    const count = countPrompt(this.#counter, this.#calibration, input.provider, input.model, messages);
    const policy = this.#policy();
    const budget = computeBudget(count.tokens, count.kind, policy);
    if (budget.level === "exceeded") {
      throw new ContextError(
        "too-large",
        `This request is estimated at about ${budget.used.toLocaleString("en-US")} tokens, more than the ${budget.usable.toLocaleString("en-US")} available (window ${budget.windowSize.toLocaleString("en-US")} minus ${budget.replyReserve.toLocaleString("en-US")} reserved for the reply). It was not sent.`,
        policy.compactionEnabled
          ? "Use /context to see the budget, /compact to free space (nothing is removed without your command), /clear to start over, or raise context.windowSize if your model allows more."
          : "Use /clear to start over, or raise context.windowSize if your model allows more.",
      );
    }
    this.#pending = { provider: input.provider, model: input.model, estimated: count.tokens };
    const warn = budget.level !== "ok" && budget.level !== this.#lastWarned ? budget.level : null;
    return { messages, budget, warn };
  }

  /** Call after the request was prepared: remembers the level that was reported to the user. */
  markWarned(level: ContextLevel): void {
    this.#lastWarned = level;
  }

  /** Estimate of the last prepared prompt, for recording alongside provider-reported usage. */
  lastEstimate(): number | undefined {
    return this.#pending?.estimated;
  }

  /** Feed the provider's own prompt-token count back so later estimates are scaled by it. */
  recordReported(usage: TokenUsage | undefined): void {
    const p = this.#pending;
    this.#pending = null;
    if (p && usage?.inputTokens !== undefined) {
      // Compare the raw heuristic with the report, not an already-calibrated figure.
      const raw = this.#rawEstimate(p);
      if (raw !== null) this.#calibration.observe(p.provider, p.model, raw, usage.inputTokens);
    }
  }

  #rawEstimate(p: { estimated: number; provider: string; model: string | null }): number | null {
    const ratio = this.#calibration.ratio(p.provider, p.model);
    return ratio === null ? p.estimated : Math.round(p.estimated / ratio);
  }

  /** Forget the warning state (after /clear or /compact) so a new warning can appear. */
  resetWarnings(): void {
    this.#lastWarned = "ok";
    this.#pending = null;
  }

  status(provider: string, model: string | null, systemPrompt: string | null): ContextStatus {
    const history = this.#session.messages;
    const note = this.#session.compaction?.note ?? null;
    const payload = this.#statusPayload(systemPrompt, note, history);
    const count = countPrompt(this.#counter, this.#calibration, provider, model, payload);
    const policy = this.#policy();
    const noteTokens = note ? this.#counter.count([{ role: "system", content: note }]) : 0;
    return {
      budget: computeBudget(count.tokens, count.kind, policy),
      messages: history.length,
      archived: this.#session.archive.length,
      compactionNoteTokens: noteTokens,
      plan: policy.compactionEnabled ? planCompaction(history, policy.keepRecentMessages) : null,
      calibrationSamples: this.#calibration.samples(provider, model),
      calibrationRatio: this.#calibration.ratio(provider, model),
    };
  }

  #statusPayload(systemPrompt: string | null, note: string | null, history: readonly Message[]): ChatMessage[] {
    const system = [systemPrompt?.trim(), note?.trim()].filter((s): s is string => !!s).join("\n\n");
    const out: ChatMessage[] = system ? [{ role: "system", content: system }] : [];
    for (const m of history) out.push({ role: m.role, content: m.content });
    return out;
  }

  /**
   * Compact the oldest turns with `compactor`. All-or-nothing: if the compactor fails, the session is unchanged.
   */
  async compact(compactor: Compactor, signal: AbortSignal): Promise<{ compacted: number; kept: number; method: Compactor["method"]; note: string }> {
    const policy = this.#policy();
    if (!policy.compactionEnabled) throw new ContextError("compaction-disabled", "Compaction is turned off (context.compaction.enabled).", "Turn it on with: zg config set context.compaction.enabled true");
    const plan = planCompaction(this.#session.messages, policy.keepRecentMessages);
    if (!plan) throw new ContextError("nothing-to-compact", "There are not enough older messages to compact yet.", `The most recent ${policy.keepRecentMessages} messages are always kept.`);
    const result = await compactor.compact({ previous: this.#session.compaction?.note ?? null, messages: plan.messages, signal });
    if (signal.aborted) throw new ContextError("compaction-failed", "Compaction was cancelled. Nothing was changed.");
    this.#session.applyCompaction(plan.count, result);
    this.resetWarnings();
    return { compacted: plan.count, kept: plan.keep, method: result.method, note: result.note };
  }
}
