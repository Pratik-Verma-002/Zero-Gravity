import { describe, expect, it } from "vitest";
import { defaultCommands } from "../src/chat/slash-commands";
import { fsCommands } from "../src/chat/fs-commands";
import { execCommands } from "../src/chat/exec-commands";
import type { ProviderView } from "../src/chat/view";
import { createStyle } from "../src/ui/style";
import { WELCOME_ACTIONS, WELCOME_TIPS, renderWelcome, statusText, welcomeTier } from "../src/ui/welcome";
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
