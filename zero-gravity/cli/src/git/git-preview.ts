import type { GitOperation } from "./git-operation";
import type { GitDiff } from "./git-types";

/** The text shown for approval (and stored with an agent step): title, exact command, details, warnings. */
export function operationPreview(op: GitOperation): string {
  return [`Operation: ${op.title}`, `Command: ${op.command}`, "", ...op.lines, ...(op.warnings.length > 0 ? ["", ...op.warnings.map((w) => `Warning: ${w}`)] : [])].join("\n");
}

/** Plain text of a diff for a model prompt, cut at `maxChars`. Secret files are already hidden by the parser. */
export function diffToText(diff: GitDiff, maxChars: number): string {
  const out: string[] = [];
  let used = 0;
  for (const f of diff.files) {
    const head = `--- ${f.oldPath ? `${f.oldPath} -> ` : ""}${f.path} (${f.status}, +${f.insertions} -${f.deletions})${f.hidden ? ` [${f.hidden}]` : ""}`;
    out.push(head);
    used += head.length;
    for (const l of f.lines) {
      const text = `${l.type === "add" ? "+" : l.type === "del" ? "-" : l.type === "context" ? " " : ""}${l.text}`;
      if (used + text.length > maxChars) return `${out.join("\n")}\n[diff cut here]`;
      out.push(text);
      used += text.length + 1;
    }
  }
  return out.join("\n");
}
