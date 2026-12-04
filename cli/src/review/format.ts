import type { Finding, ReviewReport } from "./types";

const wrap = (s: string, w: number, ind: string): string[] => {
  const out: string[] = [];
  let cur = "";
  for (const word of s.split(/\s+/)) {
    if ((cur + " " + word).trim().length > w) {
      out.push(ind + cur);
      cur = word;
    }
    else cur = (cur + " " + word).trim();
  }
  if (cur) out.push(ind + cur);
  return out;
};

export function renderFinding(f: Finding, width = 80): string {
  return [`[${f.severity.toUpperCase()}] ${f.title}  (${f.confidence}${f.origin === "ai" ? ", written by the model, NOT verified by zg" : ""})`, `  ${f.path}:${f.line}`, ...wrap(f.explanation, width - 4, "  "), `  evidence: ${f.evidence}`, ...wrap(`suggestion: ${f.suggestion}`, width - 4, "  ")].join("\n");
}

export function renderReview(r: ReviewReport, width = 80): string {
  const c = { high: 0, medium: 0, low: 0, info: 0 };
  for (const f of r.findings) c[f.severity]++;
  const out = [`Review of ${r.scope}: ${r.filesReviewed} file${r.filesReviewed === 1 ? "" : "s"}, ${r.findings.length} finding${r.findings.length === 1 ? "" : "s"} (high ${c.high}, medium ${c.medium}, low ${c.low}, info ${c.info})`, ""];
  for (const f of r.findings) out.push(renderFinding(f, width), "");
  if (r.findings.length === 0) out.push("No findings from zg's rules. This does not mean the code is correct.", "");
  for (const s of r.skipped) out.push(`skipped ${s.path}: ${s.reason}`);
  for (const n of r.notices) out.push(n);
  return out.join("\n");
}
