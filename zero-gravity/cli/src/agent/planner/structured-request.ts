import { runTurn } from "../../chat/engine";
import type { NetworkSettings } from "../../config/schema";
import { computeBudget } from "../../context/context-window";
import type { ContextPolicy } from "../../context/context-policy";
import { HeuristicTokenCounter } from "../../context/token-counter";
import type { ChatBackend } from "../../providers/backend";
import type { ChatMessage, ProviderError, TokenUsage } from "../../providers/types";
import { redactSecrets } from "../../utils/redact";
import { AgentError } from "../agent-errors";
import { correctionMessage } from "./plan-prompts";
import { extractJsonObject, JsonExtractError } from "./json-extract";

export type ParseOutcome<T> = { ok: true; value: T } | { ok: false; feedback: string };

export interface StructuredRequest<T> {
  backend: ChatBackend;
  messages: ChatMessage[];
  /** Validate the parsed JSON. `feedback` is shown to the model when it must correct itself. */
  parse: (raw: unknown) => ParseOutcome<T>;
  /** How many corrections to ask for after the first reply. */
  repairs: number;
  signal: AbortSignal;
  network: NetworkSettings;
  policy: ContextPolicy;
  onUsage?: (usage: TokenUsage | undefined) => void;
  /** Called after each reply was checked. */
  onAttempt?: (attempt: number, outcome: { ok: boolean; feedback?: string }) => void;
}

export type StructuredResult<T> =
  | { status: "ok"; value: T; attempts: number }
  | { status: "invalid"; feedback: string; attempts: number }
  | { status: "failed"; error: ProviderError; attempts: number }
  | { status: "cancelled" };

const counter = new HeuristicTokenCounter();
const MAX_ECHO = 4_000;

/**
 * Ask the configured provider for one JSON object, validate it, and (a bounded number of times) ask
 * for a correction. This always makes a REAL request: there is no fallback that invents a result.
 */
export async function requestStructured<T>(req: StructuredRequest<T>): Promise<StructuredResult<T>> {
  const messages = [...req.messages];
  let attempts = 0;
  let feedback = "";
  for (;;) {
    attempts += 1;
    const budget = computeBudget(counter.count(messages), "estimate", req.policy);
    if (budget.level === "exceeded") {
      throw new AgentError("context-too-large", `This request is too large for the configured context window (estimated ${budget.used.toLocaleString("en-US")} of ${budget.usable.toLocaleString("en-US")} tokens).`, "Shorten the request, or raise context.windowSize if your model allows more.");
    }
    const turn = await runTurn(req.backend, messages, {
      signal: req.signal,
      stream: false,
      idleTimeoutMs: req.network.requestTimeoutSeconds * 1000,
      retry: { maxAttempts: req.network.retry.maxAttempts, baseDelayMs: req.network.retry.baseDelayMs, maxDelayMs: 30_000 },
    });
    if (turn.status === "cancelled") return { status: "cancelled" };
    if (turn.status === "failed") return { status: "failed", error: turn.error, attempts };
    req.onUsage?.(turn.usage);

    let outcome: ParseOutcome<T>;
    try {
      outcome = req.parse(extractJsonObject(turn.text));
    } catch (err) {
      outcome = { ok: false, feedback: err instanceof JsonExtractError ? err.message : "The reply could not be read as JSON." };
    }
    req.onAttempt?.(attempts, outcome.ok ? { ok: true } : { ok: false, feedback: outcome.feedback });
    if (outcome.ok) return { status: "ok", value: outcome.value, attempts };
    feedback = outcome.feedback;
    if (attempts > req.repairs) return { status: "invalid", feedback, attempts };
    messages.push({ role: "assistant", content: redactSecrets(turn.text).slice(0, MAX_ECHO) || "(empty)" }, { role: "user", content: correctionMessage(feedback) });
  }
}

