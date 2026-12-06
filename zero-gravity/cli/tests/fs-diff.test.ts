import { describe, expect, it } from "vitest";
import { applyEdits, type Edit } from "../src/filesystem/code-editor";
import { diffLines, unifiedDiff } from "../src/filesystem/diff-engine";
import { FsError } from "../src/filesystem/filesystem-errors";
import { renderChangePreview, summaryLine } from "../src/filesystem/change-preview";
import type { ChangeSet } from "../src/filesystem/operations";

/** Minimal patch applier used only to prove the diff text is a faithful description of the change. */
function applyUnified(oldText: string, diff: string): string {
  if (diff === "") return oldText;
  const oldLines = oldText === "" ? [] : oldText.replace(/\n$/, "").split("\n");
  const out: string[] = [];
  let pos = 0;
  const lines = diff.split("\n");
  let i = 2;
  let newNoEol = false;
  while (i < lines.length) {
    const h = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(lines[i] as string);
    if (!h) throw new Error(`bad hunk header: ${lines[i]}`);
    const start = Number(h[2]) === 0 ? Number(h[1]) : Number(h[1]) - 1;
    while (pos < start) out.push(oldLines[pos++] as string);
    i++;
    while (i < lines.length && !(lines[i] as string).startsWith("@@")) {
      const l = lines[i] as string;
      if (l.startsWith("\\")) {
        if (!(lines[i - 1] as string).startsWith("-")) newNoEol = true;
      } else if (l.startsWith(" ")) {
        expect(oldLines[pos]).toBe(l.slice(1));
        out.push(oldLines[pos++] as string);
      } else if (l.startsWith("-")) {
        expect(oldLines[pos]).toBe(l.slice(1));
        pos++;
      } else if (l.startsWith("+")) out.push(l.slice(1));
      i++;
    }
  }
  while (pos < oldLines.length) out.push(oldLines[pos++] as string);
  return out.length === 0 ? "" : out.join("\n") + (newNoEol ? "" : "\n");
}

function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

describe("diff engine", () => {
  it("produces the exact unified diff for a simple change", () => {
    const d = unifiedDiff("a\nb\nc\n", "a\nB\nc\n", { oldLabel: "a/x", newLabel: "b/x" });
    expect(d.text).toBe("--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c");
    expect([d.added, d.removed, d.changed]).toEqual([1, 1, true]);
  });
  it("reports no change for identical text", () => {
    const d = unifiedDiff("same\n", "same\n", { oldLabel: "a", newLabel: "b" });
    expect(d).toEqual({ text: "", added: 0, removed: 0, changed: false });
  });
  it("handles new files, deleted files, and a missing final newline", () => {
    expect(unifiedDiff("", "x\ny\n", { oldLabel: "/dev/null", newLabel: "b/n" }).text).toBe("--- /dev/null\n+++ b/n\n@@ -0,0 +1,2 @@\n+x\n+y");
    expect(unifiedDiff("x\ny\n", "", { oldLabel: "a/n", newLabel: "/dev/null" }).text).toBe("--- a/n\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-x\n-y");
    const d = unifiedDiff("a\nb", "a\nb\n", { oldLabel: "a", newLabel: "b" });
    expect(d.changed).toBe(true);
    expect(d.text).toContain("\\ No newline at end of file");
  });
  it("splits distant changes into separate hunks with 3 lines of context", () => {
    const old = Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n") + "\n";
    const nw = old.replace("l2\n", "L2\n").replace("l35\n", "L35\n");
    const d = unifiedDiff(old, nw, { oldLabel: "a", newLabel: "b" });
    expect(d.text.match(/^@@/gm)).toHaveLength(2);
    expect(d.text).toContain("@@ -1,6 +1,6 @@");
    expect(d.text).toContain("@@ -33,7 +33,7 @@");
  });
  it("counts are exact and the diff, applied to the old text, yields the new text (random property test)", () => {
    const next = rng(42);
    for (let round = 0; round < 300; round++) {
      const alphabet = ["a", "b", "c", "d", "e", "f"];
      const mk = () => Array.from({ length: Math.floor(next() * 14) }, () => alphabet[Math.floor(next() * alphabet.length)] as string);
      const a = mk();
      const b = next() < 0.5 ? mk() : a.map((l) => (next() < 0.2 ? `${l}'` : l)).filter(() => next() > 0.1);
      const oldText = a.length ? `${a.join("\n")}\n` : "";
      const newText = b.length ? `${b.join("\n")}\n` : "";
      const d = unifiedDiff(oldText, newText, { oldLabel: "a", newLabel: "b" });
      const ops = diffLines(a, b);
      expect(ops.filter((o) => o.t !== "add").map((o) => o.line)).toEqual(a);
      expect(ops.filter((o) => o.t !== "del").map((o) => o.line)).toEqual(b);
      expect(d.added).toBe(ops.filter((o) => o.t === "add").length);
      expect(applyUnified(oldText, d.text)).toBe(newText);
    }
  });
  it("is minimal on a classic example and stays fast on large inputs", () => {
    const ops = diffLines("ABCABBA".split(""), "CBABAC".split(""));
    expect(ops.filter((o) => o.t !== "eq")).toHaveLength(5);
    const big = Array.from({ length: 5_000 }, (_, i) => `line ${i}`);
    const changed = big.map((l, i) => (i % 500 === 0 ? `${l} changed` : l));
    const t0 = Date.now();
    const d = unifiedDiff(`${big.join("\n")}\n`, `${changed.join("\n")}\n`, { oldLabel: "a", newLabel: "b" });
    expect(Date.now() - t0).toBeLessThan(3_000);
    expect([d.added, d.removed]).toEqual([10, 10]);
  });
  it("falls back to a full replacement when files are wildly different, still correct", () => {
    const a = Array.from({ length: 2_000 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 2_000 }, (_, i) => `b${i}`);
    const d = unifiedDiff(`${a.join("\n")}\n`, `${b.join("\n")}\n`, { oldLabel: "a", newLabel: "b" });
    expect([d.added, d.removed]).toEqual([2_000, 2_000]);
  });
  it("truncates very long diffs with a clear note", () => {
    const d = unifiedDiff("", Array.from({ length: 500 }, (_, i) => `n${i}`).join("\n") + "\n", { oldLabel: "/dev/null", newLabel: "b/x", maxLines: 20 });
    expect(d.text.split("\n")).toHaveLength(21);
    expect(d.text).toContain("more diff lines not shown");
  });
});

describe("code editor", () => {
  const e = (x: Edit[]) => x;
  it("replace-text with all=true and multiple sequential edits", () => {
    expect(applyEdits("a b a\n", e([{ type: "replace-text", find: "a", replace: "X", all: true }]))).toBe("X b X\n");
    expect(applyEdits("one two\n", e([{ type: "replace-text", find: "one", replace: "1" }, { type: "replace-text", find: "two", replace: "2" }]))).toBe("1 2\n");
  });
  it("a later text edit sees the result of an earlier one", () => {
    expect(applyEdits("a\n", e([{ type: "replace-text", find: "a", replace: "b" }, { type: "replace-text", find: "b", replace: "c" }]))).toBe("c\n");
  });
  it("reports the line of an ambiguous match and rejects line numbers past the end", () => {
    try {
      applyEdits("x\nfoo\nfoo\n", e([{ type: "replace-text", find: "foo", replace: "bar" }]));
      throw new Error("should have thrown");
    } catch (err) {
      expect((err as FsError).code).toBe("ambiguous");
      expect((err as FsError).message).toContain("line 2");
    }
    expect(() => applyEdits("a\n", e([{ type: "insert-lines", afterLine: 5, text: "x" }]))).toThrow();
  });
  it("inserting and replacing keep a file without a final newline without one", () => {
    expect(applyEdits("a\nb", e([{ type: "replace-lines", startLine: 2, endLine: 2, expected: "b", text: "B" }]))).toBe("a\nB");
    expect(applyEdits("a\nb\n", e([{ type: "insert-lines", afterLine: 1, text: "x\ny\n" }]))).toBe("a\nx\ny\nb\n");
  });
  it("normalises CRLF in model-supplied text", () => {
    expect(applyEdits("a\nb\n", e([{ type: "replace-text", find: "a\r\nb", replace: "x\r\ny" }]))).toBe("x\ny\n");
  });
  it("refuses to empty a file but allows emptying one that is already empty or whitespace", () => {
    expect(() => applyEdits("a\n", e([{ type: "delete-lines", startLine: 1, endLine: 1, expected: "a" }]))).toThrow(/empty/);
    expect(applyEdits("  \n", e([{ type: "replace-file", content: "x\n" }]))).toBe("x\n");
  });
  it("limits the number of edits", () => {
    const many = Array.from({ length: 51 }, () => ({ type: "replace-text" as const, find: "a", replace: "a", all: true }));
    expect(() => applyEdits("a", many)).toThrow(/At most 50/);
    expect(() => applyEdits("a", [])).toThrow();
  });
});

describe("change preview", () => {
  const set = {
    id: "cs-1",
    createdAt: new Date(0),
    root: "/p",
    needsDeleteConfirmation: false,
    totals: { created: 0, modified: 1, deleted: 0, renamed: 0, moved: 0, added: 1, removed: 1 },
    changes: [{ kind: "edit", path: "src/app.ts", baseHash: "h", content: "", hash: "h2", mode: 0o644, bom: false, bytes: 1, added: 1, removed: 1, diff: '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,1 @@\n-console.log("Hello");\n+console.log("Welcome to Zero Gravity");' }],
  } as ChangeSet;
  it("matches the layout of the brief and states the totals", () => {
    const p = renderChangePreview(set, { backups: true });
    expect(p).toContain("File: src/app.ts  (modified, +1 -1)");
    expect(p).toContain('-console.log("Hello");');
    expect(p).toContain('+console.log("Welcome to Zero Gravity");');
    expect(p).toContain("1 file modified; 1 line added, 1 line removed");
    expect(p).toContain("Originals will be backed up");
    expect(renderChangePreview(set, { backups: false })).toContain("will NOT be saved");
    expect(summaryLine(set)).toBe("1 file modified; 1 line added, 1 line removed");
  });
  it("bounds very large previews", () => {
    const big = { ...set, changes: [{ ...set.changes[0]!, diff: Array.from({ length: 1_000 }, (_, i) => `+l${i}`).join("\n") }] } as ChangeSet;
    const p = renderChangePreview(big, { backups: true });
    expect(p.split("\n").length).toBeLessThan(140);
    expect(p).toContain("more diff lines not shown");
  });
});
