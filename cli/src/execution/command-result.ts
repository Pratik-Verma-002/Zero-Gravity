import type { CommandRisk, CommandSource } from "./command-types";
import type { RunStatus } from "./process-manager";
import type { Termination } from "./cancellation";

export interface CommandResult {
  id: string;
  command: string;
  cwd: string;
  risk: CommandRisk;
  status: RunStatus;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  termination?: Termination;
  spawnError?: { kind: "not-found" | "permission" | "other"; message: string };
  /** Bounded, redacted, display-safe output (first and last part when long). */
  output: string;
  outputTruncated: boolean;
  omittedBytes: number;
  startedAt: string;
  source: CommandSource;
  /** Only for Git inspection: standard output exactly as written (untrusted; clean it before showing). */
  stdoutRaw?: string;
}

export const STATUS_WORD: Record<RunStatus, string> = {
  completed: "Completed",
  failed: "Failed",
  "timed-out": "Timed out",
  cancelled: "Cancelled",
  "spawn-error": "Could not start",
};

export function formatMs(ms: number): string {
  if (ms < 1_000) return `${ms} ms`;
  const s = ms / 1_000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

/** One-line outcome, for history lists and step errors. Built from recorded facts only. */
export function outcomeLine(r: CommandResult): string {
  switch (r.status) {
    case "completed":
      return "Completed with exit code 0";
    case "failed":
      return r.exitCode !== null ? `Failed with exit code ${r.exitCode}` : `Failed (stopped by signal ${r.signal ?? "unknown"})`;
    case "timed-out":
      return `Timed out after ${formatMs(r.durationMs)} and was stopped${terminationNote(r)}`;
    case "cancelled":
      return `Cancelled${terminationNote(r)}`;
    case "spawn-error":
      return r.spawnError?.message ?? "Could not be started";
  }
}

function terminationNote(r: CommandResult): string {
  if (r.termination === "graceful") return " (it stopped when asked)";
  if (r.termination === "forced") return " (it had to be force-stopped)";
  if (r.termination === "failed") return " (WARNING: the process may still be running)";
  return "";
}

/** The deterministic report stored as a step result. It states only what was recorded, never what the AI hoped. */
export function describeResult(r: CommandResult, maxChars = 4_000): string {
  const lines = [`Command: ${r.command}`, `Directory: ${r.cwd}`, `Result: ${outcomeLine(r)} (${formatMs(r.durationMs)})`];
  if (r.output !== "") {
    const text = r.output.length > maxChars ? `[...]\n${r.output.slice(-maxChars)}` : r.output;
    lines.push("Output:", text);
  } else lines.push("Output: (none)");
  if (r.outputTruncated) lines.push(`Output was long: ${r.omittedBytes} bytes in the middle were not kept.`);
  return lines.join("\n");
}
