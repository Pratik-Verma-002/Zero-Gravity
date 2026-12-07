import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { defaultCommands } from "../src/chat/slash-commands";
import { fsCommands } from "../src/chat/fs-commands";
import { execCommands } from "../src/chat/exec-commands";
import type { ProviderView } from "../src/chat/view";
import { createStyle } from "../src/ui/style";
import { WELCOME_ACTIONS, WELCOME_TIPS, renderWelcome, statusText, welcomeTier } from "../src/ui/welcome";
import { InputDock, renderInputPrompt } from "../src/ui/welcome/dock";
import { visibleWidth } from "../src/ui/welcome/panel";
import { plain, startChat, terminalInfo } from "./helpers/harness";

const view = (over: Partial<ProviderView> = {}): ProviderView =>
  ({ providerId: "openai", providerName: "OpenAI", model: "gpt-4o-mini", connection: "connected", supportsStreaming: true, credentialEnv: "OPENAI_API_KEY", ...over }) as ProviderView;

const known = new Set([...defaultCommands, ...fsCommands, ...execCommands].flatMap((c) => [c.name, ...(c.aliases ?? [])]));

describe("welcome screen: honesty", () => {
  it("every Quick Tip and every button points at a command that exists", () => {
    for (const t of WELCOME_TIPS) expect(known.has(t.command.slice(1))).toBe(true);
    for (const a of WELCOME_ACTIONS) if (a.command) expect(known.has(a.command.slice(1))).toBe(true);
    expect(WELCOME_ACTIONS.map((a) => a.label)).toEqual(["Ask AI", "Manage Project", "Run Command", "Explore Features", "View Docs"]);
  });
  it("does not advertise commands that are not there", () => {
    const style = createStyle(terminalInfo({ colorLevel: 0 }));
    const text = plain(renderWelcome(style, { version: "0.1.0", sessionId: "x", view: view(), width: 100, rows: 40 }).top.join("\n"));
    expect(text).not.toContain("/features");
    expect(text).not.toContain("/install");
  });
  it("status follows the real connection state", () => {
    expect(statusText(view()).text).toBe("Ready to assist you...");
    expect(statusText(view({ connection: "failed" })).level).toBe("fail");
    expect(statusText(view({ connection: "missing-credentials" })).text).toContain("OPENAI_API_KEY");
    expect(statusText(view({ providerId: null, connection: "unconfigured" })).text).toContain("/provider");
  });
});

describe("welcome screen: layout", () => {
  it("picks a layout by terminal size", () => {
    expect(welcomeTier(110, 40)).toBe("full");
    expect(welcomeTier(110, null)).toBe("full");
    expect(welcomeTier(60, 30)).toBe("medium");
    expect(welcomeTier(80, 22)).toBe("medium");
    expect(welcomeTier(36, 30)).toBe("compact");
  });
  for (const unicode of [true, false]) {
    for (const colorLevel of [0, 1, 3] as const) {
      it(`never exceeds the terminal width (unicode=${unicode}, colour=${colorLevel})`, () => {
        const style = createStyle(terminalInfo({ colorLevel, unicode }));
        for (const width of [40, 42, 45, 52, 60, 76, 80, 100, 140]) {
          for (const rows of [20, 24, 30, 50]) {
            const w = renderWelcome(style, { version: "0.1.0", sessionId: "x", view: view(), width, rows });
            if (w.tier === "compact") continue;
            for (const line of [...w.top, w.inputTop, ...w.below]) expect(visibleWidth(line)).toBeLessThanOrEqual(width - (width >= 76 ? 0 : 0));
          }
        }
      });
    }
  }
  it("uses only ASCII without Unicode, and no colour codes without colour", () => {
    const style = createStyle(terminalInfo({ colorLevel: 0, unicode: false }));
    const w = renderWelcome(style, { version: "0.1.0", sessionId: "x", view: view(), width: 100, rows: 40 });
    const all = [...w.top, w.inputTop, ...w.below].join("\n");
    expect(/[^\x20-\x7e\n]/.test(all)).toBe(false);
    expect(all).toContain("ZERO GRAVITY");
  });
  it("shows header, welcome text, features, tips, buttons and status in the full layout", () => {
    const style = createStyle(terminalInfo({ colorLevel: 0 }));
    const w = renderWelcome(style, { version: "0.1.0", sessionId: "x", view: view(), width: 110, rows: 40 });
    const all = [...w.top, w.inputTop, ...w.below].join("\n");
    for (const s of ["Your AI Coding Terminal. Without Limits.", "Welcome to Zero Gravity!", "An intelligent CLI powered by AI", "v0.1.0", "Multi-Provider AI Support", "Task Planning & Execution", "And much more...", "Quick Tips", "Ask AI", "Manage Project", "Run Command", "Explore Features", "View Docs", "Ready to assist you..."]) expect(all).toContain(s);
  });
});

describe("input dock", () => {
  const make = (line = "") => {
    const input = new PassThrough();
    const chunks: string[] = [];
    const output = new PassThrough();
    output.on("data", (d: Buffer) => chunks.push(d.toString()));
    const style = createStyle(terminalInfo({ colorLevel: 0 }));
    let current = line;
    const dock = new InputDock({ input, output, style, currentLine: () => current });
    return { input, dock, out: () => chunks.join(""), set: (l: string) => (current = l) };
  };
  it("prints rows under the input, moves back up, and moves down again when the line is submitted", () => {
    const t = make();
    t.dock.dock(["a", "b", "c"]);
    expect(t.out()).toBe("\na\nb\nc\n\x1b[4A\r");
    t.dock.undock(true);
    expect(t.out().endsWith("\x1b[3B\r")).toBe(true);
    t.dock.undock(true); // second call does nothing
    expect(t.out().match(/\[3B/g)).toHaveLength(1);
  });
  it("moves one row further when the chat ends without a submitted line", () => {
    const t = make();
    t.dock.dock(["a", "b"]);
    t.dock.undock(false);
    expect(t.out().endsWith("\x1b[3B\r")).toBe(true);
  });
  it("shows the placeholder only on an empty line and clears it on the first key", () => {
    const t = make();
    t.dock.start();
    t.dock.showPlaceholder();
    expect(t.out()).toContain("What would you like to do?");
    t.input.emit("keypress", "h", { name: "h", sequence: "h" });
    expect(t.out().endsWith("\x1b[K")).toBe(true);
    const u = make("typed");
    u.dock.showPlaceholder();
    expect(u.out()).toBe("");
  });
  it("does not erase the rows below when Enter is pressed", () => {
    const t = make();
    t.dock.start();
    t.dock.showPlaceholder();
    const before = t.out();
    t.input.emit("keypress", "\r", { name: "return", sequence: "\r" });
    expect(t.out()).toBe(before);
  });
  it("repaints the docked rows after keys that make readline clear below the cursor", () => {
    const t = make();
    t.dock.start();
    t.dock.dock(["a", "b"]);
    const before = t.out();
    t.input.emit("keypress", undefined, { name: "up", sequence: "\x1b[A" });
    expect(t.out().slice(before.length)).toContain("\x1b7");
    expect(t.out().endsWith("\x1b8")).toBe(true);
    const mid = t.out();
    t.input.emit("keypress", "x", { name: "x", sequence: "x" });
    expect(t.out()).toBe(mid);
  });
  it("uses a glowing left bar prompt, ASCII when needed", () => {
    expect(plain(renderInputPrompt(createStyle(terminalInfo({ colorLevel: 0 }))))).toBe("┃ ❯ ");
    expect(plain(renderInputPrompt(createStyle(terminalInfo({ colorLevel: 0, unicode: false })), 2))).toBe("  | > ");
  });
});

describe("welcome screen in the real chat loop [SIMULATED terminal]", () => {
  it("/links shows real links and the chat keeps working", async () => {
    const h = startChat({ interactive: true });
    h.input.write("/links\r");
    await new Promise((r) => setTimeout(r, 50));
    h.input.write("/exit\r");
    expect(await h.done).toBe("command");
    const t = h.text();
    expect(t).toContain("DOCS AND LINKS");
    expect(t).toContain("github.com/Pratik-Verma-002/Zero-Gravity");
    expect(t).toContain("What would you like to do?");
  });
  it("piped input keeps the plain startup screen", async () => {
    const h = startChat({ unconfigured: true });
    h.input.end();
    await h.done;
    expect(h.text()).toContain("Welcome to Zero Gravity!");
    expect(h.text()).not.toContain("Quick Tips");
  });
});
