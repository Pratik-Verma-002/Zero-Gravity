# Context management (Phase 4)

zg keeps the conversation in memory (nothing is saved to disk) and builds each request from it. This page explains the budget, token counting and compaction. Status: **Implemented** unless marked otherwise.

## What is sent

One request = one system message (your `systemPrompt` setting, then the compaction note if any) + the conversation so far in order + your new message. Providers receive the same shape and each adapter maps it to its own wire format. Before sending, the sequence is validated: it must alternate user/assistant, start and end with a user message, and contain no empty messages. An invalid sequence is refused locally rather than sent.

## Token counting

| Kind | Source | Shown as |
| --- | --- | --- |
| **Reported** | The provider's own usage numbers for a completed request | "reported by the provider" in `/context`, "tokens: ..." after each reply, `/usage` |
| **Estimate** | zg's heuristic, before a request is sent | "estimated" |
| **Calibrated estimate** | The heuristic scaled by how far earlier estimates for the *same provider and model* were from what it reported (ratio clamped to 0.5-2, last 5 requests) | "estimated, adjusted by the provider's earlier reports" |

The heuristic (`cli/src/context/token-counter.ts`): about 4 ASCII characters per token, about 1 token per CJK character, about 1 token per 2 other non-ASCII characters, plus 4 tokens of framing per message and 3 for reply priming. It is **not a tokenizer for any model** and can be wrong by a wide margin. It is never presented as exact, and estimates are never added to provider-reported totals (`/usage` lists them on separate lines). No provider's tokenization is hard-coded.

**Partial:** provider-official counting endpoints (for example Anthropic's token-count API) are not implemented; each would need an extra network call carrying your conversation. The `TokenCounter` interface is where one would plug in. **Planned.**

When a provider reports no usage, zg says so and keeps working from estimates.

## Budget and thresholds

```
usable = context.windowSize - context.replyReserve
```

| Level | Reached when | What zg does |
| --- | --- | --- |
| ok | below the warning threshold | nothing |
| warn | >= `context.warnAtPercent` (75) | one notice, again only if the level rises |
| compact | >= `context.compaction.thresholdPercent` (85) and compaction is on | notice pointing to `/context` and `/compact` |
| exceeded | estimate > usable | **the request is not sent**; your message is not added to the conversation; the notice says how to recover |

The window size is **your setting** (default 128,000 tokens). zg does not know each model's real window; set `context.windowSize` to what your model supports. If a provider itself rejects a request as too long, zg shows that error with the same next steps. Nothing is ever dropped silently, and the latest user message is never removed.

## Compaction

`/compact` shows a preview and changes nothing. Compaction only happens when you run one of:

| Command | Needs | What it does |
| --- | --- | --- |
| `/compact ai` | a connected provider | Sends the older messages (not the recent ones) to your provider's model with instructions to preserve requirements, decisions, open tasks, constraints and file/project references, and not to invent anything. The result is labelled "written by the AI model; it may omit or distort details". **This sends those messages to the provider.** If the request fails, is cancelled or returns nothing, nothing changes. zg never writes a summary itself |
| `/compact excerpt` | nothing | Fallback with no AI: keeps only **your own** earlier messages, verbatim (long ones shortened with a visible `[shortened]`). **It is not a summary**: assistant replies are no longer sent, and the note says so |

Rules: only whole oldest turns are selected, and the most recent `context.compaction.keepRecentMessages` (default 6) messages are never touched. The originals move to a session **archive** (not deleted, just not sent); view them with `/history archive`. Compacting again accumulates; an AI summary is passed to the next AI summary so nothing is lost. `/clear` removes the compaction note and the archive. Compaction is off if `context.compaction.enabled` is `false`.

`/context` shows window, reserve, usage bar, basis (estimated/calibrated), status, active/archived message counts, calibration, last reported input tokens, and compaction status.

## Settings

See [CONFIGURATION.md](CONFIGURATION.md#context-and-network-settings-phase-4). Setting names avoid the word "token" because `zg config set` refuses keys that look like credentials.

## Known limitations

- Estimates can be far off for code, non-English text and unusual content; the calibration only helps after a provider has reported usage.
- Compaction is manual. There is no automatic compaction, by design.
- Summaries written by a model can be wrong; review them if accuracy matters (`/history archive` shows the originals).
- The conversation is not persisted between runs; resume is a later phase.
- The archive stays in memory and is still counted against process memory, not the token budget.
