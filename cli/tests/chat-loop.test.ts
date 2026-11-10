import { describe, expect, it } from "vitest";
import { MockBackend } from "../src/chat/backends/mock-backend";
import { UnconfiguredBackend } from "../src/chat/backends/unconfigured-backend";
import { startChat, waitFor } from "./helpers/harness";

const FIXED_NOW = () => new Date(2026, 10, 9, 13, 5, 30);

describe("chat loop, piped input (non-TTY)", () => {
  it("shows the startup screen with provider, session and status", async () => {
    const h = startChat({ backend: new UnconfiguredBackend() });
    h.input.end();
    expect(await h.done).toBe("eof");
    const t = h.text();
    expect(t).toContain("ZERO GRAVITY");
    expect(t).toContain("AI CODING TERMINAL");
    expect(t).toContain("Welcome to Zero Gravity!");
    expect(t).toContain("Provider  Not configured");
    expect(t).toContain("Session   Active");
    expect(t).toContain("Status    Ready");
    expect(t).toContain("Type /help to see available commands.");
  });

  it("does not pretend an AI replied when no provider is connected", async () => {
    const h = startChat({ backend: new UnconfiguredBackend() });
    h.input.write("hello there\n");
    h.input.end();
    await h.done;
    expect(h.text()).toContain("No AI provider is connected");
    expect(h.text()).toContain("next phase of development");
    expect(h.session.counts()).toEqual({ user: 1, assistant: 0, total: 1 });
    expect(h.session.messages[0]?.content).toBe("hello there");
  });

  it("shows the assistant reply and records both messages in order (mock backend)", async () => {
    const backend = new MockBackend({ replies: ["Hi from the mock."] });
    const h = startChat({ backend, now: FIXED_NOW });
    h.input.write("hello\n");
    h.input.end();
    await h.done;
    expect(h.text()).toContain("Hi from the mock.");
    expect(h.text()).toContain("13:05");
    expect(h.session.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "hello"],
      ["assistant", "Hi from the mock."],
    ]);
    expect(backend.requests).toHaveLength(1);
    expect(backend.requests[0]?.messages.map((m) => m.role)).toEqual(["user"]);
  });

  it("sends the whole conversation to the backend on later turns", async () => {
    const backend = new MockBackend({ replies: ["one", "two"] });
    const h = startChat({ backend });
    h.input.write("a\nb\n");
    h.input.end();
    await h.done;
    expect(backend.requests[1]?.messages.map((m) => m.content)).toEqual(["a", "one", "b"]);
  });

  it("never sends slash commands to the backend", async () => {
    const backend = new MockBackend();
    const h = startChat({ backend });
    h.input.write("/help\n/status\n/history\n/model\n/version\n/nope\n");
    h.input.end();
    await h.done;
    expect(backend.requests).toHaveLength(0);
    expect(h.session.counts().total).toBe(0);
  });

  it("/help, /version and /model print their output", async () => {
    const h = startChat();
    h.input.write("/help\n/VERSION\n/model\n");
    h.input.end();
    await h.done;
    const t = h.text();
    expect(t).toContain("Commands");
    expect(t).toContain("/history");
    expect(t).toContain("ZERO GRAVITY 9.9.9");
    expect(t).toContain("TestOS (x64)");
    expect(t).toContain("mock-model");
  });

  it("/status reflects the live session", async () => {
    const h = startChat({ backend: new MockBackend({ replies: ["r"] }), now: FIXED_NOW });
    h.input.write("hi\n/status\n");
    h.input.end();
    await h.done;
    const t = h.text();
    expect(t).toContain("test-session-0001");
    expect(t).toContain("Messages  2 (you 1, assistant 1)");
    expect(t).toContain("non-interactive (piped)");
  });

  it("/history lists messages with roles and times", async () => {
    const h = startChat({ backend: new MockBackend({ replies: ["answer"] }), now: FIXED_NOW });
    h.input.write("question\n/history\n");
    h.input.end();
    await h.done;
    const t = h.text();
    expect(t).toContain("Session history (2 messages)");
    expect(t).toMatch(/1\s+you\s+13:05\s+question/);
    expect(t).toMatch(/2\s+assistant\s+13:05\s+answer/);
  });

  it("/history on an empty session says so", async () => {
    const h = startChat();
    h.input.write("/history\n");
    h.input.end();
    await h.done;
    expect(h.text()).toContain("No messages in this session yet.");
  });

  it("/clear resets the conversation and writes no escape codes when piped", async () => {
    const h = startChat({ backend: new MockBackend() });
    h.input.write("hello\n/clear\n/history\n");
    h.input.end();
    await h.done;
    expect(h.session.messages).toHaveLength(0);
    expect(h.text()).toContain("Removed 2 messages");
    expect(h.text()).toContain("No messages in this session yet.");
    expect(h.raw().includes(String.fromCharCode(27))).toBe(false);
  });

  it("/exit ends the loop and ignores everything after it", async () => {
    const backend = new MockBackend();
    const h = startChat({ backend });
    h.input.write("/exit\nthis must not be processed\n");
    expect(await h.done).toBe("command");
    expect(backend.requests).toHaveLength(0);
    expect(h.session.counts().total).toBe(0);
    expect(h.text()).toContain("Session ended");
  });

  it("/quit behaves like /exit", async () => {
    const h = startChat();
    h.input.write("/QUIT\n");
    expect(await h.done).toBe("command");
  });

  it("end of input (Ctrl+D equivalent) exits cleanly", async () => {
    const h = startChat();
    h.input.end();
    expect(await h.done).toBe("eof");
  });

  it("ignores blank lines", async () => {
    const backend = new MockBackend();
    const h = startChat({ backend });
    h.input.write("\n   \n\t\n");
    h.input.end();
    await h.done;
    expect(backend.requests).toHaveLength(0);
  });

  it("recovers from a backend error and keeps chatting", async () => {
    const failing = new MockBackend({ failWith: new Error("upstream exploded") });
    const h = startChat({ backend: failing });
    h.input.write("one\ntwo\n");
    h.input.end();
    expect(await h.done).toBe("eof");
    expect(h.text()).toContain("upstream exploded");
    expect(failing.requests).toHaveLength(2); // the second message was still handled
  });

  it("redacts credential-looking text in error messages", async () => {
    const leaky = new MockBackend({ failWith: new Error("auth failed for sk-abcdefghijklmnopqrstuvwx") });
    const h = startChat({ backend: leaky });
    h.input.write("x\n");
    h.input.end();
    await h.done;
    expect(h.text()).toContain("[REDACTED]");
    expect(h.text().includes("sk-abcdefghijklmnopqrstuvwx")).toBe(false);
  });

  it("shows startup notices such as an unreadable config", async () => {
    const h = startChat({ notices: ["Configuration problem: bad file."] });
    h.input.end();
    await h.done;
    expect(h.text()).toContain("Configuration problem: bad file.");
  });

  it("strips terminal escape codes from user input and from replies", async () => {
    const esc = String.fromCharCode(27);
    const backend = new MockBackend({ replies: [`ok${esc}[2Jdone`] });
    const h = startChat({ backend });
    h.input.write(`hi${esc}[31m there\n/history\n`);
    h.input.end();
    await h.done;
    expect(h.raw().includes(esc)).toBe(false);
    expect(h.session.messages[0]?.content.includes(esc)).toBe(false);
  });

  it("wraps long replies to the terminal width", async () => {
    const long = "word ".repeat(80).trim();
    const h = startChat({ backend: new MockBackend({ replies: [long] }) });
    h.input.write("go\n");
    h.input.end();
    await h.done;
    for (const line of h.text().split("\n")) expect(line.length).toBeLessThanOrEqual(80);
  });

  it("falls back to plain ASCII when Unicode is unavailable", async () => {
    const h = startChat({ unicode: false, backend: new MockBackend({ replies: ["reply"] }) });
    h.input.write("hi\n/help\n/status\n/history\n/model\n/nope\n");
    h.input.end();
    await h.done;
    const nonAscii = [...h.raw()].filter((c) => (c.codePointAt(0) ?? 0) > 126);
    expect(nonAscii).toEqual([]);
  });

  it("emits no colour codes at colour level 0 and prints no prompt when piped", async () => {
    const h = startChat();
    h.input.write("/help\n");
    h.input.end();
    await h.done;
    expect(h.raw().includes(String.fromCharCode(27))).toBe(false);
    expect(h.text().includes("❯")).toBe(false);
  });

  it("emits colour codes when the terminal supports them", async () => {
    const h = startChat({ colorLevel: 3 });
    h.input.end();
    await h.done;
    expect(h.raw().includes(String.fromCharCode(27) + "[")).toBe(true);
  });
});

// These drive readline in real terminal mode through in-memory streams: keystrokes are
// raw bytes (\x03 = Ctrl+C, \x04 = Ctrl+D). This is a SIMULATED terminal, not a real TTY.
describe("chat loop, interactive key handling [SIMULATED terminal]", () => {
  it("Ctrl+D on an empty prompt exits", async () => {
    const h = startChat({ interactive: true });
    h.input.write("\x04");
    expect(await h.done).toBe("eof");
    expect(h.text()).toContain("Session ended");
  });

  it("Ctrl+C on an empty prompt exits gracefully", async () => {
    const h = startChat({ interactive: true });
    h.input.write("\x03");
    expect(await h.done).toBe("interrupt");
  });

  it("Ctrl+C with typed text cancels that input instead of exiting", async () => {
    const backend = new MockBackend();
    const h = startChat({ interactive: true, backend });
    h.input.write("draft that should vanish");
    await new Promise((r) => setTimeout(r, 20));
    h.input.write("\x03");
    await new Promise((r) => setTimeout(r, 20));
    h.input.write("/exit\r");
    expect(await h.done).toBe("command");
    expect(backend.requests).toHaveLength(0);
    expect(h.session.counts().total).toBe(0);
  });

  it("handles a message and a command typed with Enter", async () => {
    const h = startChat({ interactive: true, backend: new MockBackend({ replies: ["pong"] }) });
    h.input.write("ping\r");
    await waitFor(() => h.text().includes("pong"), "assistant reply");
    h.input.write("/exit\r");
    expect(await h.done).toBe("command");
    expect(h.session.counts()).toEqual({ user: 1, assistant: 1, total: 2 });
  });

  it("Ctrl+C during a running request cancels it and keeps the session alive", async () => {
    const backend = new MockBackend({ gate: new Promise<void>(() => undefined) });
    const h = startChat({ interactive: true, backend });
    h.input.write("slow question\r");
    await waitFor(() => backend.requests.length === 1, "request to start");
    h.input.write("\x03");
    await waitFor(() => h.text().includes("Request cancelled."), "cancel notice");
    expect(h.session.counts()).toEqual({ user: 1, assistant: 0, total: 1 });
    h.input.write("/exit\r");
    expect(await h.done).toBe("command");
  });

  it("clears the screen on /clear in a terminal", async () => {
    const h = startChat({ interactive: true, colorLevel: 3 });
    h.input.write("/clear\r");
    await waitFor(() => h.text().includes("Screen cleared"), "clear notice");
    h.input.write("\x04");
    await h.done;
    expect(h.raw().includes(String.fromCharCode(27) + "[0J")).toBe(true); // clear-screen-down
  });
});
