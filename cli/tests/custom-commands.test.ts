import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MockBackend } from "../src/chat/backends/mock-backend";
import { expandTemplate, loadCustomCommands, splitArgs, splitFrontMatter } from "../src/chat/custom-commands";
import { startChat } from "./helpers/harness";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "zg-cc-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("expandTemplate", () => {
  it("fills $ARGUMENTS and positional words; quotes group; the last placeholder takes the rest", () => {
    expect(expandTemplate("Review $ARGUMENTS now", "a b")).toBe("Review a b now");
    expect(expandTemplate("$1 then $2", 'one "two words" three')).toBe("one then two words three");
    expect(expandTemplate("$1 / $2 / $3", "x")).toBe("x /  / ");
  });
  it("appends arguments when the template has no placeholder", () => {
    expect(expandTemplate("Explain the repo", "briefly")).toBe("Explain the repo\n\nbriefly");
    expect(expandTemplate("Explain the repo", "")).toBe("Explain the repo");
  });
  it("never expands placeholders that appear inside what the user typed", () => {
    expect(expandTemplate("Do: $ARGUMENTS | $1", "$1 $ARGUMENTS")).toBe("Do: $1 $ARGUMENTS | $1 $ARGUMENTS");
    expect(expandTemplate("$ARGUMENTS", "$&")).toBe("$&");
  });
  it("splitArgs handles quotes", () => {
    expect(splitArgs(`a 'b c' "d e" f`)).toEqual(["a", "b c", "d e", "f"]);
  });
});

describe("front matter", () => {
  it("reads description and strips the block", () => {
    expect(splitFrontMatter("---\ndescription: \"Do it\"\n---\nBody")).toEqual({ description: "Do it", body: "Body" });
    expect(splitFrontMatter("No front matter")).toEqual({ description: "", body: "No front matter" });
  });
});

describe("loadCustomCommands", () => {
  it("loads global and project commands, namespaces folders, and the project wins", async () => {
    const g = path.join(dir, "g");
    const p = path.join(dir, "p");
    await mkdir(path.join(p, "team"), { recursive: true });
    await mkdir(g, { recursive: true });
    await writeFile(path.join(g, "review.md"), "---\ndescription: Global review\n---\nGlobal $ARGUMENTS");
    await writeFile(path.join(p, "review.md"), "Project review $ARGUMENTS");
    await writeFile(path.join(p, "team", "release.md"), "Release notes");
    const set = await loadCustomCommands({ globalDir: g, projectDir: p, reserved: new Set() });
    expect(set.commands.map((c) => `${c.name}:${c.scope}`)).toEqual(["review:project", "team/release:project"]);
    expect(set.problems).toEqual([]);
  });
  it("skips built-in names, bad names, empty files, big files and links, and says why", async () => {
    const p = path.join(dir, "p");
    await mkdir(p, { recursive: true });
    await writeFile(path.join(p, "help.md"), "x");
    await writeFile(path.join(p, "Bad Name.md"), "x");
    await writeFile(path.join(p, "empty.md"), "---\ndescription: d\n---\n");
    await writeFile(path.join(p, "big.md"), "x".repeat(70 * 1024));
    await writeFile(path.join(dir, "outside.md"), "secret");
    if (process.platform !== "win32") await symlink(path.join(dir, "outside.md"), path.join(p, "link.md"));
    await writeFile(path.join(p, "ok.md"), "fine");
    const set = await loadCustomCommands({ globalDir: null, projectDir: p, reserved: new Set(["help"]) });
    expect(set.commands.map((c) => c.name)).toEqual(["ok"]);
    expect(set.problems.length).toBeGreaterThanOrEqual(4);
    expect(set.problems.join("\n")).toContain("built-in");
  });
  it("a missing folder is not a problem", async () => {
    const set = await loadCustomCommands({ globalDir: path.join(dir, "none"), projectDir: null, reserved: new Set() });
    expect(set).toEqual({ commands: [], problems: [] });
  });
});

describe("in the chat", () => {
  it("/name args sends the expanded prompt to the AI; built-ins and unknown names are unchanged", async () => {
    const g = path.join(dir, "commands");
    await mkdir(g, { recursive: true });
    await writeFile(path.join(g, "fix.md"), "---\ndescription: Fix a bug\n---\nPlease fix: $ARGUMENTS");
    const backend = new MockBackend({ replies: ["ok"] });
    const h = startChat({ backend, customCommands: { globalDir: g } });
    h.input.write("/commands\n/fix the login bug\n/nope\n");
    h.input.end();
    await h.done;
    expect(backend.requests).toHaveLength(1);
    expect(backend.requests[0]!.messages.at(-1)!.content).toBe("Please fix: the login bug");
    expect(h.text()).toContain("/fix");
    expect(h.text()).toContain("Fix a bug");
    expect(h.text()).toContain("Unknown command /nope");
  });
  it("/commands with no files explains how to add one", async () => {
    const h = startChat({ customCommands: { globalDir: path.join(dir, "none") } });
    h.input.write("/commands\n");
    h.input.end();
    await h.done;
    expect(h.text()).toContain("No custom commands yet");
  });
});
