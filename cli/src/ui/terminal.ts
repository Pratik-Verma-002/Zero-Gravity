import readline from "node:readline";

export interface TerminalIO {
  input: NodeJS.ReadableStream;
  output: NodeJS.WritableStream;
}

const MIN_WIDTH = 30;
const MAX_WIDTH = 100;

function isTTY(stream: unknown): boolean {
  return Boolean((stream as { isTTY?: boolean } | null)?.isTTY);
}

/** Interactive only when both ends are a real terminal. Anything else is treated as piped text. */
export function isInteractive(io: TerminalIO): boolean {
  return isTTY(io.input) && isTTY(io.output);
}

/**
 * Current usable width, read fresh on every call so output adapts after the
 * terminal is resized. Falls back to 80 when the width is unknown (non-TTY).
 */
export function getTerminalWidth(output: NodeJS.WritableStream, fallback = 80): number {
  const columns = (output as { columns?: unknown }).columns;
  const raw = typeof columns === "number" && Number.isFinite(columns) && columns > 0 ? columns : fallback;
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.floor(raw)));
}

/** Clear the visible screen using portable readline helpers (no raw escape strings). */
export function clearScreen(output: NodeJS.WritableStream): void {
  readline.cursorTo(output, 0, 0);
  readline.clearScreenDown(output);
}
