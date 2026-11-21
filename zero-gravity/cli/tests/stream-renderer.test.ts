import { describe, expect, it } from "vitest";
import { StreamRenderer } from "../src/ui/stream-renderer";

function make(width: number | (() => number) = 30, indent = "  ") {
  let out = "";
  const r = new StreamRenderer({ write: (t) => void (out += t), width: typeof width === "number" ? () => width : width, indent });
  return { r, out: () => out };
}

describe("StreamRenderer", () => {
  it("writes completed words immediately and holds only the unfinished word", () => {
    const { r, out } = make();
    r.push("Hello wor");
    expect(out()).toBe("  Hello");
    r.push("ld ");
    expect(out()).toBe("  Hello world");
    r.finish();
    expect(out()).toBe("  Hello world\n");
  });
  it("produces identical output regardless of how the text is chunked (no duplicates, no losses)", () => {
    const text = "The quick brown fox jumps over the lazy dog and keeps running far away.\nSecond line here.";
    const whole = make();
    whole.r.push(text);
    whole.r.finish();
    for (const size of [1, 2, 3, 7, 13]) {
      const parts = make();
      for (let i = 0; i < text.length; i += size) parts.r.push(text.slice(i, i + size));
      parts.r.finish();
      expect(parts.out()).toBe(whole.out());
    }
  });
  it("wraps at the terminal width with a hanging indent and never exceeds it", () => {
    const { r, out } = make(20, "  ");
    r.push("alpha beta gamma delta epsilon zeta eta theta");
    r.finish();
    for (const line of out().trimEnd().split("\n")) {
      expect(line.length).toBeLessThan(20);
      expect(line.startsWith("  ")).toBe(true);
    }
    expect(out().replace(/\n {2}/g, " ").trim()).toBe("alpha beta gamma delta epsilon zeta eta theta");
  });
  it("preserves line breaks and leading spaces (code, lists)", () => {
    const { r, out } = make(60);
    r.push("- item\n    indented code\n\nafter blank");
    r.finish();
    expect(out()).toBe("  - item\n      indented code\n\n  after blank\n");
  });
  it("splits a word longer than the line", () => {
    const { r, out } = make(14, "  ");
    r.push("x".repeat(40));
    r.finish();
    const lines = out().trimEnd().split("\n");
    expect(lines.length).toBeGreaterThan(2);
    expect(lines.join("").replace(/\s/g, "")).toBe("x".repeat(40));
    for (const l of lines) expect(l.length).toBeLessThan(14);
  });
  it("applies a terminal resize to the next wrap decision", () => {
    let width = 40;
    const { r, out } = make(() => width, "");
    r.push("aaaa bbbb cccc dddd ");
    width = 12;
    r.push("eeee ffff gggg");
    r.finish();
    const lines = out().trimEnd().split("\n");
    expect(lines[0]).toBe("aaaa bbbb cccc dddd");
    for (const l of lines.slice(1)) expect(l.length).toBeLessThan(12);
  });
  it("streams CJK text without waiting for spaces", () => {
    const { r, out } = make(80);
    r.push("你好世界");
    expect(out()).toContain("你好世界");
  });
  it("removes escape sequences and control characters from model output", () => {
    const { r, out } = make();
    r.push("a\u001b[31mred\u0007 b\u0000c");
    r.finish();
    expect(out()).not.toContain("\u001b");
    expect(out()).not.toContain("\u0007");
  });
  it("handles CRLF split across chunks as one newline", () => {
    const { r, out } = make();
    r.push("a\r");
    r.push("\nb");
    r.finish();
    expect(out()).toBe("  a\n  b\n");
  });
  it("reports whether it wrote anything and emits nothing for empty input", () => {
    const { r, out } = make();
    r.push("");
    expect(r.finish()).toBe(false);
    expect(out()).toBe("");
  });
});
