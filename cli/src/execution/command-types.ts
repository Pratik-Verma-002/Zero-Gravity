import { z } from "zod";

/**
 * What a command is. Direct mode is a program plus an argument list that is passed to the operating
 * system as-is (no shell reads it). Shell mode is one line interpreted by a shell and is a
 * higher-risk mode that needs its own policy setting and the stronger confirmation.
 */
export type CommandSpec = { kind: "direct"; program: string; args: string[] } | { kind: "shell"; line: string };

export type CommandSource = "agent" | "typed" | "ai-proposed" | "git";

export interface CommandRequest {
  spec: CommandSpec;
  /** Folder to run in, relative to the workspace root ("." is the root). */
  cwd: string;
  purpose: string;
  expectedEffect: string;
  /** Can only lower the configured timeout, never raise it. */
  timeoutSeconds?: number;
  source: CommandSource;
}

export const RISK_ORDER = ["low", "medium", "high", "blocked"] as const;
export type CommandRisk = (typeof RISK_ORDER)[number];

export function maxRisk(a: CommandRisk, b: CommandRisk): CommandRisk {
  return RISK_ORDER.indexOf(a) >= RISK_ORDER.indexOf(b) ? a : b;
}

const text = (min: number, max: number) => z.string().trim().min(min).max(max);

/** What the AI model is asked to return. Untrusted: it only ever becomes a CommandRequest after validation. */
export const CommandProposalSchema = z
  .object({
    clarify: text(1, 400).optional(),
    program: z.string().min(1).max(260).optional(),
    args: z.array(z.string().max(2_000)).max(100).default([]),
    shell: z.string().min(1).max(2_000).optional(),
    cwd: z.string().min(1).max(260).optional(),
    purpose: text(3, 300).optional(),
    expectedEffect: text(3, 500).optional(),
    timeoutSeconds: z.number().int().min(1).max(3_600).optional(),
  })
  .strict();
export type CommandProposal = z.infer<typeof CommandProposalSchema>;

/** Human-readable command line for previews and history. Display only; never executed. */
export function displayCommand(spec: CommandSpec): string {
  if (spec.kind === "shell") return spec.line;
  return [spec.program, ...spec.args].map(quoteForDisplay).join(" ");
}

function quoteForDisplay(token: string): string {
  if (token === "") return '""';
  return /^[A-Za-z0-9_@%+=:,./\\-]+$/.test(token) ? token : `"${token.replace(/(["\\])/g, "\\$1")}"`;
}
