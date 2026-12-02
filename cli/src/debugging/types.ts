export type ErrorKind = "compiler" | "runtime" | "test" | "build" | "dependency";

export interface Diagnostic {
  kind: ErrorKind;
  tool: string;
  message: string;
  code: string | null;
  /** Project-relative path when the location is inside the project. */
  path: string | null;
  line: number | null;
  column: number | null;
  severity: "error" | "warning";
}

export interface StackFrame {
  fn: string | null;
  path: string;
  line: number;
  column: number | null;
  /** True when the frame is a file inside the project (not node_modules, stdlib, etc.). */
  inProject: boolean;
}

export interface ParsedFailure {
  diagnostics: Diagnostic[];
  stack: StackFrame[];
}
