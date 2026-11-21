import { describe, expect, it } from "vitest";
import { MockBackend } from "../src/chat/backends/mock-backend";
import { providerError } from "../src/providers/errors";
import { startChat, waitFor } from "./helpers/harness";

const FIXED_NOW = () => new Date(2026, 10, 9, 13, 5, 30);

describe("chat loop, piped input (non-TTY)", () => {
  it("shows the startup screen with provider, session and status", async () => {
    const h = startChat({ unconfigured: true });
    h.input.end();
    expect(await h.done).toBe("eof");
    const t = h.text();
    expect(t).toContain("ZERO GRAVITY");
    expect(t).toContain("AI CODING TERMINAL");
    expect(t).toContain("Welcome to Zero Gravity!");
    expect(t).toContain("Provider   Not configured");
    expect(t).toContain("Session    Active");
    expect(t).toContain("Status     Not configured");
    expect(t).toContain("Type /help to see available commands.");
  });

  it("does not pretend an AI replied when no provider is connected", async () => {
    const h = startChat({ unconfigured: true });
    h.input.write("hello there\n");
    h.input.end();
    await h.done;
    expect(h.text()).toContain("No AI provider is connected");
    expect(h.text().replace(/\s+/g, " ")).toContain("not sent anywhere");
    expect(h.session.counts().total).toBe(0);
  });

  it("shows the assistant reply and records both messages in order (mock backend)", async () => {
    const backend = new MockBackend({ replies: ["Hi from the mock."] });
    const h = startChat({ backend, now: FIXED_NOW });
    h.input.write("hello\n");
    h.input.end();
    await h.done;
    expect(h.text()).toContain("Hi from the mock.");
    expect(h.text()).toContain("Mock provider");
    expect(h.text()).toContain("Response complete");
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
    h.input.write("/help\n/status\n/history\n/model\n/version\n/usage\n/provider\n/connect\n/models\n/nope\n");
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
    expect(t).toContain("mock-1");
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

  it("recovers from a provider error and keeps chatting", async () => {
    const failing = new MockBackend({ failWith: providerError("mock", "service-unavailable") });
    const h = startChat({ backend: failing, config: { network: { requestTimeoutSeconds: 120, retry: { maxAttempts: 1, baseDelayMs: 100 } } } });
    h.input.write("one\ntwo\n");
    h.input.end();
    expect(await h.done).toBe("eof");
    expect(h.text()).toContain("temporary service problem");
    expect(failing.requests).toHaveLength(2); // the second message was still handled
    expect(h.session.counts().total).toBe(0); // nothing from failed turns is stored
  });

  it("redacts credential-looking text in error messages", async () => {
    const leaky = new MockBackend({ failWith: providerError("mock", "invalid-request", { detail: "bad key sk-abcdefghijklmnopqrstuvwx" }) });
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

  it("streams every chunk once, in order, without duplication or loss", async () => {
    const h = startChat({ backend: new MockBackend({ replies: ["abcdefghij"], chunkSize: 3 }) });
    h.input.write("go\n");
    h.input.end();
    await h.done;
    expect(h.text().split("abcdefghij").length - 1).toBe(1);
    expect(h.session.messages[1]?.content).toBe("abcdefghij");
  });

  it("indents multi-line streamed replies and strips control characters", async () => {
    const h = startChat({ backend: new MockBackend({ replies: ["line one\nline two"], chunkSize: 5 }) });
    h.input.write("go\n");
    h.input.end();
    await h.done;
    expect(h.text()).toContain("    line one\n    line two");
  });

  it("shows token usage exactly as reported, and 'not reported' otherwise", async () => {
    const withUsage = startChat({ backend: new MockBackend({ usage: { inputTokens: 12, outputTokens: 34, totalTokens: 46 } }) });
    withUsage.input.write("go\n/usage\n");
    withUsage.input.end();
    await withUsage.done;
    expect(withUsage.text()).toContain("tokens: 12 in · 34 out · 46 total");
    expect(withUsage.text()).toContain("12 in · 34 out · 46 total");

    const without = startChat();
    without.input.write("go\n");
    without.input.end();
    await without.done;
    expect(without.text()).toContain("token usage not reported");
  });

  it("does NOT mark a stream complete or save it when it ends without a done event", async () => {
    const h = startChat({ backend: new MockBackend({ replies: ["partial answer"], chunkSize: 4, interruptAfterChunks: 2 }) });
    h.input.write("go\n");
    h.input.end();
    await h.done;
    const t = h.text();
    expect(t).toContain("partial");
    expect(t).toContain("incomplete");
    expect(t).not.toContain("Response complete");
    expect(h.session.counts().total).toBe(0);
  });

  it("an error in the middle of a stream keeps nothing and reports the error", async () => {
    const h = startChat({ backend: new MockBackend({ replies: ["abcdefgh"], chunkSize: 2, failWith: providerError("mock", "stream-interrupted"), failAfterChunks: 2 }) });
    h.input.write("go\n");
    h.input.end();
    await h.done;
    expect(h.text()).toContain("ended before it was complete");
    expect(h.text()).not.toContain("Response complete");
    expect(h.session.counts().total).toBe(0);
  });

  it("with streaming disabled, asks the provider for a non-streamed response", async () => {
    const backend = new MockBackend();
    const h = startChat({ backend, streaming: false });
    h.input.write("go\n");
    h.input.end();
    await h.done;
    expect(backend.requests[0]?.options.stream).toBe(false);
  });

  it("piped EOF while a request is still running lets the request finish", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const backend = new MockBackend({ gate, replies: ["late reply"] });
    const h = startChat({ backend });
    h.input.write("slow\n");
    h.input.end();
    await waitFor(() => backend.requests.length === 1, "request to start");
    release();
    await h.done;
    expect(h.text()).toContain("late reply");
    expect(h.session.counts().total).toBe(2);
  });

  it("/disconnect then chatting sends nothing, and /provider reconnects", async () => {
    const backend = new MockBackend();
    const h = startChat({ backend });
    h.input.write("/disconnect\nhello\n/provider openai\nagain\n");
    h.input.end();
    await h.done;
    expect(h.text().replace(/\s+/g, " ")).toContain("not sent anywhere");
    expect(backend.requests).toHaveLength(1); // only "again"
    expect(h.session.messages.map((m) => m.content)).toEqual(["again", "mock reply"]);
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
    expect(h.session.counts().total).toBe(0);
    expect(h.text()).toContain("Nothing from this turn was added");
    h.input.write("/exit\r");
    expect(await h.done).toBe("command");
  });

  it("Ctrl+C mid-stream cancels, keeps the partial text out of history, and the app keeps running", async () => {
    const backend = new MockBackend({ replies: ["abc def ghi jkl"], chunkSize: 4, stallAfterChunks: 2 });
    const h = startChat({ interactive: true, backend });
    h.input.write("go\r");
    await waitFor(() => h.text().includes("abc def"), "first chunks");
    h.input.write("\x03");
    await waitFor(() => h.text().includes("Request cancelled."), "cancel notice");
    expect(h.text()).toContain("partial response above was not saved");
    expect(h.text()).not.toContain("Response complete");
    expect(h.session.counts().total).toBe(0);
    h.input.write("/exit\r");
    expect(await h.done).toBe("command");
  });

  it("Ctrl+D while a response is streaming abandons it, saves nothing, and releases stdin so the process can exit", async () => {
    const backend = new MockBackend({ replies: ["abc def ghi jkl"], chunkSize: 4, stallAfterChunks: 1 });
    const h = startChat({ interactive: true, backend });
    h.input.write("go\r");
    await waitFor(() => h.text().includes("abc"), "first chunk");
    h.input.write("\x04");
    expect(await h.done).toBe("eof");
    expect(h.session.counts().total).toBe(0);
    expect(h.input.isPaused()).toBe(true); // a flowing stdin would keep a real process alive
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
