export type Severity = "high" | "medium" | "low" | "info";
export type Confidence = "confirmed" | "likely" | "possible";

export interface Finding {
  id: string;
  title: string;
  severity: Severity;
  path: string;
  line: number;
  explanation: string;
  /** The exact source text the finding is based on (secrets redacted). */
  evidence: string;
  suggestion: string;
  /**
   * confirmed: the text itself proves the statement (for example a literal debugger statement).
   * likely/possible: a pattern that is often a problem; needs a human check.
   */
  confidence: Confidence;
  /** rule: found by zg's fixed rules. ai: written by the model and NOT verified by zg. */
  origin: "rule" | "ai";
}

export interface ReviewReport {
  scope: string;
  filesReviewed: number;
  findings: Finding[];
  skipped: { path: string; reason: string }[];
  notices: string[];
}
