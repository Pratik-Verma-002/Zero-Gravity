import { createHash } from "node:crypto";
import type { CodeIntel } from "../intelligence/code-intel";
import { sensitiveReason } from "../filesystem/sensitive-files";
import type { GitDiff } from "../git/git-types";
import { RULES } from "./rules";
import type { Finding, ReviewReport } from "./types";

const redact = (s: string): string => s.replace(/(["'])[^"']{8,}\1/g, '"[redacted]"').trim().slice(0, 200);

/** Added lines of a diff file, with their line numbers in the new file (read from the hunk headers). */
export function addedLines(diffFile: GitDiff["files"][number]): Set<number> {
  const out = new Set<number>();
  let n = 0;
  for (const l of diffFile.lines) {
    if (l.type === "note") {
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(l.text);
      if (m) n = Number(m[1]);
      continue;
    }
    if (l.type === "add") out.add(n++);
    else if (l.type === "context") n++;
  }
  return out;
}

export async function reviewFiles(intel: CodeIntel, files: { path: string; only?: Set<number> }[], scope: string, o: { signal?: AbortSignal } = {}): Promise<ReviewReport> {
  const findings: Finding[] = [];
  const skipped: ReviewReport["skipped"] = [];
  let reviewed = 0;
  for (const f of files) {
    if (o.signal?.aborted) break;
    const adapter = intel.languages.detect(f.path);
    const text = await intel.read(f.path);
    if (text === null) {
      skipped.push({ path: f.path, reason: sensitiveReason(f.path) ? "protected file" : "cannot be read (missing, binary or too large)" });
      continue;
    }
    reviewed++;
    const lang = adapter?.id ?? "text";
    const lines = text.split(/\r?\n/);
    lines.forEach((line, i) => {
      const no = i + 1;
      if (f.only && !f.only.has(no)) return;
      if (line.length > 2000) return;
      for (const r of RULES) {
        if (r.languages !== "*" && !r.languages.includes(lang)) continue;
        if (!r.test.test(line)) continue;
        if (r.skip?.(line, f.path)) continue;
        findings.push({ id: createHash("sha1").update(`${r.id}|${f.path}|${no}`).digest("hex").slice(0, 8), title: r.title, severity: r.severity, path: f.path, line: no, explanation: r.explanation, evidence: redact(line), suggestion: r.suggestion, confidence: r.confidence, origin: "rule" });
      }
    });
  }
  const order = { high: 0, medium: 1, low: 2, info: 3 } as const;
  findings.sort((a, b) => order[a.severity] - order[b.severity] || (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  return { scope, filesReviewed: reviewed, findings, skipped, notices: ["Findings come from a fixed list of text rules. 'confirmed' means the text itself proves the statement; 'likely' and 'possible' need a human check. zg did not run or compile the code."] };
}

/** Reviews only the lines a diff adds (so old code is not blamed on the change). */
export function reviewDiffTargets(diff: GitDiff): { path: string; only: Set<number> }[] {
  return diff.files.filter((f) => f.status !== "deleted" && !f.binary && !f.hidden).map((f) => ({ path: f.path, only: addedLines(f) }));
}
