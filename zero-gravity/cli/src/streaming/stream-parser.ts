/** Wire-format parsers shared by the provider adapters (SSE for OpenAI/Anthropic/Gemini, NDJSON for Ollama). */
export { parseSse, parseNdjson } from "../providers/sse";
export type { SseEvent } from "../providers/sse";
