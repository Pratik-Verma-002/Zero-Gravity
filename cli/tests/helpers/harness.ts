import { PassThrough, Writable } from "node:stream";
import { MockBackend } from "../../src/chat/backends/mock-backend";
import type { ChatBackend } from "../../src/chat/chat-backend";
import { runChat, type ChatExitReason } from "../../src/chat/chat-loop";
import { ChatSession } from "../../src/chat/session";
import type { TerminalInfo } from "../../src/platform/detect";
import { createStyle } from "../../src/ui/style";

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, "g");

/** Remove terminal escape sequences and carriage returns so assertions read plain text. */
export function plain(text: string): string {
  return text.replace(ANSI, "").replace(/\r/g, "");
}

export function terminalInfo(over: Partial<TerminalInfo> = {}): TerminalInfo {
  return { isTTY: false, colorLevel: 0, unicode: true, columns: 80, rows: 24, ...over };
}

export interface Harness {
  input: PassThrough;
  session: ChatSession;
  backend: ChatBackend;
  /** Everything written to the terminal so far, with escape codes removed. */
  text(): string;
  /** Everything written, raw. */
  raw(): string;
  /** Resolves when the chat loop has ended. */
  done: Promise<ChatExitReason>;
}

export interface HarnessOptions {
  interactive?: boolean;
  backend?: ChatBackend;
  unicode?: boolean;
  colorLevel?: 0 | 1 | 2 | 3;
  now?: () => Date;
  notices?: string[];
}

/** Starts the real chat loop on in-memory streams. Fully deterministic: no TTY, no network, no API keys. */
export function startChat(options: HarnessOptions = {}): Harness {
  const input = new PassThrough();
  let collected = "";
  const output = new Writable({
    write(chunk: Buffer | string, _enc, cb) {
      collected += chunk.toString();
      cb();
    },
  });
  const backend = options.backend ?? new MockBackend();
  const session = new ChatSession({ id: "test-session-0001", now: options.now ?? (() => new Date(2026, 10, 9, 13, 5, 0)) });
  const terminal = terminalInfo({ colorLevel: options.colorLevel ?? 0, unicode: options.unicode ?? true });
  const done = runChat({
    input,
    output,
    interactive: options.interactive ?? false,
    style: createStyle(terminal),
    backend,
    session,
    version: "9.9.9",
    terminal,
    runtime: { node: "v22.0.0", platform: "TestOS (x64)" },
    notices: options.notices ?? [],
    now: options.now ?? (() => new Date(2026, 10, 9, 13, 5, 30)),
  });
  return { input, session, backend, text: () => plain(collected), raw: () => collected, done };
}

export async function waitFor(condition: () => boolean, label: string, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for: ${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
