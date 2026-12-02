export interface LspServerSpec {
  /** zg's language id (typescript, python, ...). One server may serve several languages. */
  languages: string[];
  name: string;
  command: string;
  args: string[];
  /** Where the entry came from: your configuration, or zg's list of well-known servers found on this computer. */
  source: "configured" | "detected" | "known";
  /** Text only: how you could install it yourself. zg never runs this. */
  installHint: string | null;
}

export interface Position {
  /** 1-based, as shown to people. */
  line: number;
  column: number;
}

export interface LspLocation {
  path: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

export interface LspDiagnostic {
  path: string;
  line: number;
  column: number;
  severity: "error" | "warning" | "information" | "hint";
  message: string;
  code: string | null;
  source: string | null;
}

export interface LspSymbol {
  name: string;
  kind: string;
  line: number;
  endLine: number;
  container?: string;
  path?: string;
}

export interface LspTextEdit {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  newText: string;
}

export interface LspFileEdit {
  path: string;
  edits: LspTextEdit[];
}

export class LspUnavailable extends Error {
  readonly reason: "disabled" | "no-server" | "start-failed" | "unsupported" | "timeout" | "protocol" | "cancelled" | "outside-project";
  readonly hint: string | undefined;
  constructor(reason: LspUnavailable["reason"], message: string, hint?: string) {
    super(message);
    this.name = "LspUnavailable";
    this.reason = reason;
    this.hint = hint;
  }
}
