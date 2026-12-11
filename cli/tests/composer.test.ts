import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { Composer } from "../src/ui/composer/composer";
import { EditBuffer, History } from "../src/ui/composer/buffer";
import { layoutText, renderComposer } from "../src/ui/composer/render";
import { SuggestionList, filterCommands, slashQuery, type CommandEntry } from "../src/ui/composer/suggest";
import { createStyle } from "../src/ui/style";
import { visibleWidth } from "../src/ui/welcome/panel";
import { plain, terminalInfo } from "./helpers/harness";

const commands: CommandEntry[] = [
  { name: "help", aliases: [], summary: "Show commands" },
  { name: "model", aliases: [], summary: "Show or change the model" },
  { name: "models", aliases: [], summary: "List models" },
  { name: "memory", aliases: [], summary: "Memory" },
  { name: "mcp", aliases: [], summary: "MCP servers" },
  { name: "clear", aliases: ["new"], summary: "Clear and start a new conversation" },
  { name: "sessions", aliases: [], summary: "Saved sessions" },
  { name: "settings", aliases: [], summary: "Show settings" },
  { name: "status", aliases: [], summary: "Status" },
  { name: "docs", aliases: [], summary: "Docs" },
  { name: "debug", aliases: [], summary: "Debug" },
  { name: "exit", aliases: ["quit"], summary: "Exit" },
];

describe("edit buffer", () => {
  it("inserts, splits lines and moves across them", () => {
    const b = new EditBuffer();
    b.insert("hello");
    b.newline();
    b.insert("world");
    expect(b.text).toBe("hello\nworld");
    b.up();
    expect([b.row, b.col]).toEqual([0, 5]);
    b.home();
    b.insert(">> ");
    expect(b.text).toBe(">> hello\nworld");
  });
  it("backspace joins lines; delete joins forward", () => {
    const b = new EditBuffer();
    b.text = "ab\ncd";
    b.home();
    b.backspace();
    expect(b.text).toBe("abcd");
    expect(b.col).toBe(2);
    b.left();
    b.left();
    b.del();
    expect(b.text).toBe("bcd");
  });
  it("keeps the wanted column across short lines", () => {
    const b = new EditBuffer();
    b.text = "abcdef\nx\nabcdef";
    b.up();
    expect(b.col).toBe(1);
    b.up();
    expect(b.col).toBe(6);
  });
  it("never splits an emoji and drops control characters and escape codes", () => {
    const b = new EditBuffer();
    b.insert("a😀b\u001b[31m\u0007");
    expect(b.text).toBe("a😀b[31m");
    b.text = "😀";
    b.backspace();
    expect(b.text).toBe("");
  });
  it("word moves and deletes", () => {
    const b = new EditBuffer();
    b.text = "one two three";
    b.wordLeft();
    expect(b.col).toBe(8);
    b.deleteWordBack();
    expect(b.text).toBe("one three");
    b.killToLineStart();
    expect(b.text).toBe("three");
  });
});

describe("history", () => {
  it("steps back and forward and restores the draft", () => {
    const h = new History();
    h.push("one");
    h.push("two");
    h.push("two");
    expect(h.older("draft")).toBe("two");
    expect(h.older("x")).toBe("one");
    expect(h.older("x")).toBeNull();
    expect(h.newer()).toBe("two");
    expect(h.newer()).toBe("draft");
    expect(h.newer()).toBeNull();
  });
});

describe("slash suggestions", () => {
  it("only offers the panel for a single word starting with /", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/Mo")).toBe("mo");
    expect(slashQuery("/model gpt")).toBeNull();
    expect(slashQuery("hello /x")).toBeNull();
  });
  it('"/" lists every command', () => {
    expect(filterCommands(commands, "").map((s) => s.name)).toHaveLength(commands.length);
  });
  it("filters by what the name starts with", () => {
    expect(filterCommands(commands, "d").map((s) => s.name)).toEqual(["debug", "docs"]);
    expect(filterCommands(commands, "m").map((s) => s.name)).toEqual(["mcp", "memory", "model", "models"]);
    expect(filterCommands(commands, "s").map((s) => s.name)).toEqual(["sessions", "settings", "status"]);
  });
  it("matches aliases and says which one matched", () => {
    const r = filterCommands(commands, "ne");
    expect(r.map((s) => [s.name, s.alias])).toEqual([["clear", "new"]]);
    expect(filterCommands(commands, "qu")[0]?.name).toBe("exit");
  });
  it("falls back to names that merely contain the text, and to nothing", () => {
    expect(filterCommands(commands, "ode").map((s) => s.name)).toEqual(["model", "models"]);
    expect(filterCommands(commands, "zzz")).toEqual([]);
  });
  it("selection wraps, scrolls and keeps the same command while typing", () => {
    const l = new SuggestionList(3);
    l.update(commands, "/");
    expect(l.visible).toHaveLength(3);
    l.move(-1);
    expect(l.current?.name).toBe(filterCommands(commands, "").at(-1)?.name);
    expect(l.offset).toBeGreaterThan(0);
    l.update(commands, "/m");
    l.move(1);
    const name = l.current?.name;
    l.update(commands, "/mo");
    expect(l.current?.name).toBe(name === "model" || name === "models" ? name : "model");
  });
  it("Esc closes the panel until the text changes", () => {
    const l = new SuggestionList();
    l.update(commands, "/h");
    expect(l.open).toBe(true);
    l.dismiss();
    expect(l.open).toBe(false);
    l.update(commands, "/he");
    expect(l.open).toBe(true);
    l.update(commands, "hello");
    expect(l.open).toBe(false);
  });
});

describe("composer rendering", () => {
  const view = (over = {}) => ({ lines: ["hello"], row: 0, col: 5, width: 80, rows: 30, indent: 0, right: "OpenAI · gpt-4o", placeholder: "What would you like to do?", suggestions: null, footer: [], sent: false, ...over });
  it("wraps long lines and finds the cursor", () => {
    const lay = layoutText(["abcdefghij"], 0, 10, 5);
    expect(lay.rows.map((r) => r.text)).toEqual(["abcde", "fghij", ""]);
    expect([lay.cursorRow, lay.cursorCol]).toEqual([2, 0]);
    const mid = layoutText(["abcdefghij", "xy"], 0, 7, 5);
    expect([mid.cursorRow, mid.cursorCol]).toEqual([1, 2]);
  });
  for (const unicode of [true, false]) {
    it(`stays inside the terminal width for every size (unicode=${unicode})`, () => {
      const style = createStyle(terminalInfo({ colorLevel: 0, unicode }));
      const list = new SuggestionList();
      list.update(commands, "/m");
      for (const width of [24, 30, 40, 60, 80, 140]) {
        for (const lines of [["hi"], ["a".repeat(150)], ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"]]) {
          const f = renderComposer(style, view({ width, lines, row: lines.length - 1, col: lines.at(-1)!.length, suggestions: list }));
          for (const l of f.lines) expect(visibleWidth(l)).toBeLessThanOrEqual(width - 1);
          expect(f.cursorRow).toBeLessThan(f.lines.length);
        }
      }
    });
  }
  it("shows the provider and model, the placeholder and the shortcuts", () => {
    const style = createStyle(terminalInfo({ colorLevel: 0 }));
    const text = plain(renderComposer(style, view({ lines: [""], col: 0 })).lines.join("\n"));
    expect(text).toContain("OpenAI · gpt-4o");
    expect(text).toContain("What would you like to do?");
    expect(text).toContain("Enter send");
    expect(text).toContain("Ctrl+J newline");
  });
  it("lists suggestions with a marker, descriptions, and a message when nothing matches", () => {
    const style = createStyle(terminalInfo({ colorLevel: 0 }));
    const list = new SuggestionList();
    list.update(commands, "/d");
    const text = plain(renderComposer(style, view({ lines: ["/d"], col: 2, suggestions: list })).lines.join("\n"));
    expect(text).toContain("› /debug");
    expect(text).toContain("/docs");
    expect(text).not.toContain("/help");
    list.update(commands, "/zzz");
    expect(plain(renderComposer(style, view({ lines: ["/zzz"], col: 4, suggestions: list })).lines.join("\n"))).toContain("No matching commands");
  });
  it("scrolls a tall message to keep the cursor visible and says how much is hidden", () => {
    const style = createStyle(terminalInfo({ colorLevel: 0 }));
    const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
    const text = plain(renderComposer(style, view({ lines, row: 19, col: 7 })).lines.join("\n"));
    expect(text).toContain("line 19");
    expect(text).not.toContain("line 0\n");
    expect(text).toMatch(/↑\d+/);
  });
});

// A SIMULATED terminal: raw bytes through in-memory streams.
describe("composer key handling [SIMULATED terminal]", () => {
  function rig() {
    const input = new PassThrough();
    const output = new PassThrough() as PassThrough & { columns: number; rows: number };
    output.columns = 80;
    output.rows = 30;
    const chunks: string[] = [];
    output.on("data", (d: Buffer) => chunks.push(d.toString()));
    const style = createStyle(terminalInfo({ colorLevel: 0 }));
    const c = new Composer({ input: input as never, output: output as never, style, commands: () => commands, right: () => "OpenAI · gpt-4o", placeholder: "What would you like to do?", indent: () => 0 });
    const lines: string[] = [];
    void (async () => {
      for await (const l of c) lines.push(l);
    })();
    const type = async (s: string) => {
      input.write(s);
      await new Promise((r) => setTimeout(r, 25));
    };
    return { c, type, lines, out: () => plain(chunks.join("")), closed: { v: false }, input };
  }
  it("sends a line on Enter and keeps the typed text out of the next prompt", async () => {
    const r = rig();
    r.c.prompt();
    await r.type("hello\r");
    expect(r.lines).toEqual(["hello"]);
    expect(r.c.line).toBe("hello"); // until the next prompt() clears it
    r.c.prompt();
    expect(r.c.line).toBe("");
    r.c.close();
  });
  it("Alt+Enter and Ctrl+J add a line; a trailing backslash continues; Enter sends all of it", async () => {
    const r = rig();
    r.c.prompt();
    await r.type("one\x1b\r");
    await r.type("two\n");
    await r.type("three\\\r");
    await r.type("four\r");
    expect(r.lines).toEqual(["one\ntwo\nthree\nfour"]);
    r.c.close();
  });
  it("a bracketed paste keeps its line breaks as text and does not send", async () => {
    const r = rig();
    r.c.prompt();
    await r.type("\x1b[200~a\rb\x1b[201~");
    expect(r.lines).toEqual([]);
    expect(r.c.line).toBe("a\nb");
    await r.type("\r");
    expect(r.lines).toEqual(["a\nb"]);
    r.c.close();
  });
  it("a pasted escape sequence cannot move the cursor or change colours", async () => {
    const r = rig();
    r.c.prompt();
    await r.type("\x1b[200~x\x1b[2Jy\x1b[201~");
    expect(r.c.line).not.toContain("\u001b");
    r.c.close();
  });
  it("typing / opens suggestions; Tab completes with a space; Enter on a suggestion fills, then runs", async () => {
    const r = rig();
    r.c.prompt();
    await r.type("/he");
    expect(r.out()).toContain("› /help");
    await r.type("\t");
    expect(r.c.line).toBe("/help ");
    r.c.prompt();
    await r.type("/mo");
    await r.type("\r"); // fills the first match
    expect(r.lines).toEqual([]);
    expect(r.c.line).toBe("/model");
    await r.type("\r"); // runs it
    expect(r.lines).toEqual(["/model"]);
    r.c.close();
  });
  it("arrow keys move the suggestion selection; Esc closes the panel", async () => {
    const r = rig();
    r.c.prompt();
    await r.type("/m");
    await r.type("\x1b[B");
    await r.type("\t");
    expect(r.c.line).toBe("/memory ");
    r.c.prompt();
    await r.type("/s");
    await r.type("\x1b");
    await new Promise((x) => setTimeout(x, 600));
    await r.type("\r"); // panel closed, so this sends "/s"
    expect(r.lines).toEqual(["/s"]);
    r.c.close();
  });
  it("an unknown command is sent as typed (the chat explains it)", async () => {
    const r = rig();
    r.c.prompt();
    await r.type("/zzz\r");
    expect(r.lines).toEqual(["/zzz"]);
    r.c.close();
  });
  it("Up and Down recall earlier messages", async () => {
    const r = rig();
    r.c.prompt();
    await r.type("first\r");
    r.c.prompt();
    await r.type("second\r");
    r.c.prompt();
    await r.type("\x1b[A");
    expect(r.c.line).toBe("second");
    await r.type("\x1b[A");
    expect(r.c.line).toBe("first");
    await r.type("\x1b[B\x1b[B");
    expect(r.c.line).toBe("");
    r.c.close();
  });
  it("Ctrl+C reports an interrupt; Ctrl+D on an empty box closes", async () => {
    const r = rig();
    let interrupts = 0;
    let closes = 0;
    r.c.on("SIGINT", () => interrupts++);
    r.c.on("close", () => closes++);
    r.c.prompt();
    await r.type("abc");
    await r.type("\x03");
    expect(interrupts).toBe(1);
    r.c.clearLine();
    expect(r.c.line).toBe("");
    await r.type("\x04");
    expect(closes).toBe(1);
  });
  it("ignores typing while a request is running, but still honours Ctrl+C", async () => {
    const r = rig();
    let interrupts = 0;
    r.c.on("SIGINT", () => interrupts++);
    r.c.prompt();
    await r.type("go\r");
    await r.type("typed while waiting");
    expect(r.c.line).toBe("go");
    await r.type("\x03");
    expect(interrupts).toBe(1);
    r.c.close();
  });
  it("redraws in place: the frame is cleared with cursor-up, never by printing blank lines", async () => {
    const r = rig();
    r.c.prompt();
    await r.type("a");
    await r.type("b");
    const raw = r.out();
    expect(raw).not.toContain("\n\n\n");
    r.c.close();
  });
});
