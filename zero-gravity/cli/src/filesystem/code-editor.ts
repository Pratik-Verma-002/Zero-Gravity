import { z } from "zod";
import { FsError } from "./filesystem-errors";
import { splitLines } from "./file-metadata";

const text = z.string().max(500_000);
const lineNo = z.number().int().min(1).max(10_000_000);

export const EditSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("replace-text"), find: z.string().min(1).max(100_000), replace: text, all: z.boolean().optional() }).strict(),
  z.object({ type: z.literal("replace-lines"), startLine: lineNo, endLine: lineNo, expected: z.string().min(1).max(100_000), text }).strict(),
  z.object({ type: z.literal("insert-lines"), afterLine: z.number().int().min(0).max(10_000_000), text: z.string().min(1).max(500_000) }).strict(),
  z.object({ type: z.literal("delete-lines"), startLine: lineNo, endLine: lineNo, expected: z.string().min(1).max(100_000) }).strict(),
  z.object({ type: z.literal("replace-file"), content: z.string().min(1).max(500_000) }).strict(),
]);
export type Edit = z.infer<typeof EditSchema>;

export const MAX_EDITS = 50;

function lineOf(textBefore: string, index: number): number {
  let n = 1;
  for (let i = 0; i < index; i++) if (textBefore.charCodeAt(i) === 10) n++;
  return n;
}

function asBlock(t: string): string[] {
  const body = t.endsWith("\n") ? t.slice(0, -1) : t;
  return body.split("\n");
}

/**
 * Apply edits to LF-normalised text. Strict by design: expected text must match, ambiguous
 * replacements are refused, and replacing a non-empty file with nothing is refused.
 *
 * Text edits (`replace-text`) run in order against the evolving text. Line edits all refer to the
 * ORIGINAL line numbers and must not overlap. The two kinds cannot be mixed in one operation.
 */
export function applyEdits(original: string, edits: readonly Edit[]): string {
  if (edits.length === 0) throw new FsError("invalid-operation", "No edits were given.");
  if (edits.length > MAX_EDITS) throw new FsError("invalid-operation", `At most ${MAX_EDITS} edits are allowed in one operation.`);
  const whole = edits.filter((e) => e.type === "replace-file");
  if (whole.length > 0) {
    if (edits.length > 1) throw new FsError("unsupported", "A full-file replacement cannot be combined with other edits.");
    const e = whole[0] as Extract<Edit, { type: "replace-file" }>;
    if (e.content.trim() === "" && original.trim() !== "") throw new FsError("empty-replacement", "Replacing a file that has content with an empty file is refused.", "To remove a file, delete it (with approval) instead.");
    return e.content.replace(/\r\n/g, "\n");
  }
  const textEdits = edits.filter((e): e is Extract<Edit, { type: "replace-text" }> => e.type === "replace-text");
  const lineEdits = edits.filter((e) => e.type !== "replace-text");
  if (textEdits.length > 0 && lineEdits.length > 0) throw new FsError("unsupported", "Text replacements and line edits cannot be mixed in one operation.", "Use separate operations, or only one kind.");

  let out = original;
  if (textEdits.length > 0) {
    for (const e of textEdits) {
      const find = e.find.replace(/\r\n/g, "\n");
      const rep = e.replace.replace(/\r\n/g, "\n");
      const first = out.indexOf(find);
      if (first === -1) throw new FsError("no-match", `The text to replace was not found: "${preview(find)}".`, "The file may have changed, or the expected text is not exact.");
      let count = 0;
      for (let at = out.indexOf(find); at !== -1; at = out.indexOf(find, at + find.length)) count++;
      if (count > 1 && !e.all) throw new FsError("ambiguous", `The text "${preview(find)}" occurs ${count} times (first at line ${lineOf(out, first)}).`, "Include more surrounding text so it matches once, or set all: true.");
      out = e.all ? out.split(find).join(rep) : out.slice(0, first) + rep + out.slice(first + find.length);
    }
    return finish(original, out);
  }

  const lines = splitLines(original);
  const trailingNewline = original.endsWith("\n");
  const ranges = lineEdits.map((e) => {
    if (e.type === "insert-lines") return { s: e.afterLine + 1, e: e.afterLine, edit: e };
    const le = e as Extract<Edit, { type: "replace-lines" | "delete-lines" }>;
    return { s: le.startLine, e: le.endLine, edit: le };
  });
  for (const r of ranges) {
    if (r.edit.type !== "insert-lines" && r.e < r.s) throw new FsError("invalid-operation", "endLine must not be before startLine.");
    if (r.edit.type === "insert-lines" ? r.edit.afterLine > lines.length : r.e > lines.length) throw new FsError("no-match", `The file has ${lines.length} line${lines.length === 1 ? "" : "s"}; line ${r.edit.type === "insert-lines" ? r.edit.afterLine : r.e} does not exist.`);
  }
  const sorted = [...ranges].sort((x, y) => x.s - y.s || x.e - y.e);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1] as (typeof sorted)[number];
    const cur = sorted[i] as (typeof sorted)[number];
    const curInsert = cur.edit.type === "insert-lines";
    if (prev.edit.type !== "insert-lines" && !curInsert && cur.s <= prev.e) throw new FsError("invalid-operation", "Line edits overlap.");
  }
  for (const r of ranges) {
    if (r.edit.type === "replace-lines" || r.edit.type === "delete-lines") {
      const actual = lines.slice(r.s - 1, r.e).join("\n");
      if (actual !== r.edit.expected.replace(/\r\n/g, "\n").replace(/\n$/, "")) throw new FsError("no-match", `The lines ${r.s}-${r.e} do not contain the expected text.`, "Read the file again before editing it.");
    }
  }
  const result = [...lines];
  // Apply from the bottom up so earlier line numbers stay valid. Inserts at the same line keep their given order.
  const ordered = ranges.map((r, idx) => ({ ...r, idx })).sort((x, y) => y.s - x.s || y.idx - x.idx);
  for (const r of ordered) {
    if (r.edit.type === "insert-lines") result.splice(r.edit.afterLine, 0, ...asBlock(r.edit.text.replace(/\r\n/g, "\n")));
    else if (r.edit.type === "replace-lines") result.splice(r.s - 1, r.e - r.s + 1, ...(r.edit.text === "" ? [] : asBlock(r.edit.text.replace(/\r\n/g, "\n"))));
    else result.splice(r.s - 1, r.e - r.s + 1);
  }
  const joined = result.join("\n");
  return finish(original, result.length === 0 ? "" : trailingNewline || original === "" ? `${joined}\n` : joined);
}

function finish(original: string, next: string): string {
  if (next === original) throw new FsError("no-change", "The edit would not change the file.");
  if (next.trim() === "" && original.trim() !== "") throw new FsError("empty-replacement", "The edit would leave the file empty, which is refused.", "To remove a file, delete it (with approval) instead.");
  return next;
}

function preview(s: string): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > 60 ? `${one.slice(0, 57)}...` : one;
}
