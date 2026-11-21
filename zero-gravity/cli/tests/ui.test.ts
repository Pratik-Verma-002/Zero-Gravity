import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { createStyle } from "../src/ui/style";
import { renderStartup } from "../src/ui/banner";
import { Spinner } from "../src/ui/spinner";
import { getTerminalWidth, isInteractive } from "../src/ui/terminal";
import { formatClock, formatDuration, sanitizeForDisplay, truncate, wrapText } from "../src/utils/text";
import type { ProviderView } from "../src/chat/view";
import { plain, terminalInfo } from "./helpers/harness";

describe("text utilities", () => {
  it("wraps at word boundaries and preserves blank lines", () => {
    expect(wrapText("aaa bbb ccc", 8)).toEqual(["aaa bbb", "ccc"]);
    expect(wrapText("a\n\nb", 20)).toEqual(["a", "", "b"]);
  });
  it("hard-breaks words longer than the width", () => {
    expect(wrapText("x".repeat(20), 8).map((l) => l.length)).toEqual([8, 8, 4]);
  });
  it("sanitizes control characters but keeps newlines", () => {
    const esc = String.fromCharCode(27);
    expect(sanitizeForDisplay(`a${esc}[31mb\r\nc\t`)).toBe("a[31mb\nc  ");
  });
  it("truncates with an ellipsis", () => {
    expect(truncate("hello world", 8)).toBe("hello w…");
    expect(truncate("hi", 8)).toBe("hi");
  });
  it("formats clocks and durations", () => {
    expect(formatClock(new Date(2026, 0, 1, 9, 5))).toBe("09:05");
    expect(formatDuration(2000)).toBe("just now");
    expect(formatDuration(65_000)).toBe("1m 5s");
    expect(formatDuration(3_900_000)).toBe("1h 5m");
  });
});

describe("terminal helpers", () => {
  it("reads the width fresh each time, so resizing is picked up", () => {
    const out = new PassThrough() as PassThrough & { columns?: number };
    out.columns = 120;
    expect(getTerminalWidth(out)).toBe(100); // capped
    out.columns = 60;
    expect(getTerminalWidth(out)).toBe(60);
    out.columns = 10;
    expect(getTerminalWidth(out)).toBe(30); // floor
  });
  it("falls back to 80 columns when the width is unknown", () => {
    expect(getTerminalWidth(new PassThrough())).toBe(80);
  });
  it("is interactive only when both input and output are TTYs", () => {
    const tty = Object.assign(new PassThrough(), { isTTY: true });
    expect(isInteractive({ input: tty, output: tty })).toBe(true);
    expect(isInteractive({ input: tty, output: new PassThrough() })).toBe(false);
    expect(isInteractive({ input: new PassThrough(), output: tty })).toBe(false);
  });
});

const view = (over: Partial<ProviderView> = {}): ProviderView => ({
  providerId: null,
  providerName: "Not configured",
  model: null,
  connection: "unconfigured",
  detail: "none",
  credentialEnv: null,
  supportsStreaming: false,
  ...over,
});

describe("startup screen", () => {
  const backend = view();
  it("matches the required structure", () => {
    const text = plain(renderStartup(createStyle(terminalInfo()), { version: "0.1.0", sessionId: "abcd1234", view: backend, streaming: true, width: 80 }));
    for (const part of ["ZERO GRAVITY", "AI CODING TERMINAL", "Welcome to Zero Gravity!", "Provider", "Not configured", "Active", "Status", "/help"]) {
      expect(text).toContain(part);
    }
  });
  it("adapts to narrow terminals without overflowing", () => {
    const text = plain(renderStartup(createStyle(terminalInfo()), { version: "0.1.0", sessionId: "abcd1234", view: backend, streaming: true, width: 36 }));
    for (const line of text.split("\n")) expect(line.length).toBeLessThanOrEqual(52);
    expect(text).toContain("ZERO GRAVITY");
  });
  it("is pure ASCII in ASCII mode", () => {
    const text = renderStartup(createStyle(terminalInfo({ unicode: false })), { version: "0.1.0", sessionId: "abcd1234", view: backend, streaming: true, width: 80 });
    expect([...text].filter((c) => (c.codePointAt(0) ?? 0) > 126)).toEqual([]);
  });
  it("never shows Connected for a provider that has not been verified", () => {
    const sel = view({ providerId: "openai", providerName: "OpenAI", model: "gpt-x", connection: "unverified", supportsStreaming: true });
    const text = plain(renderStartup(createStyle(terminalInfo()), { version: "0.1.0", sessionId: "x", view: sel, streaming: true, width: 80 }));
    expect(text).toContain("OpenAI · gpt-x");
    expect(text).toContain("Configured, not verified");
    expect(text).not.toContain("Connected");
    expect(text).toContain("Streaming");
  });
  it("tells the user which variable to set when the key is missing", () => {
    const sel = view({ providerId: "openai", providerName: "OpenAI", model: "gpt-x", connection: "missing-credentials", credentialEnv: "OPENAI_API_KEY" });
    const text = plain(renderStartup(createStyle(terminalInfo()), { version: "0.1.0", sessionId: "x", view: sel, streaming: true, width: 80 }));
    expect(text).toContain("API key missing (set OPENAI_API_KEY)");
  });
  it("shows Connected only for a connected provider", () => {
    const sel = view({ providerId: "openai", providerName: "OpenAI", model: "m", connection: "connected", supportsStreaming: true });
    expect(plain(renderStartup(createStyle(terminalInfo()), { version: "0.1.0", sessionId: "x", view: sel, streaming: true, width: 80 }))).toContain("Connected");
  });
});

describe("spinner", () => {
  it("prints nothing when disabled (non-TTY)", () => {
    const out = new PassThrough();
    let written = "";
    out.on("data", (d) => (written += d.toString()));
    const s = new Spinner({ output: out, enabled: false, style: createStyle(terminalInfo()) });
    s.start("working");
    s.tick();
    s.stop();
    expect(written).toBe("");
    expect(s.active).toBe(false);
  });
  it("draws frames when enabled and cleans up when stopped", () => {
    const out = new PassThrough();
    let written = "";
    out.on("data", (d) => (written += d.toString()));
    const s = new Spinner({ output: out, enabled: true, style: createStyle(terminalInfo()), intervalMs: 100_000 });
    s.start("working");
    expect(s.active).toBe(true);
    s.stop();
    expect(s.active).toBe(false);
    expect(plain(written)).toContain("working");
  });
});
