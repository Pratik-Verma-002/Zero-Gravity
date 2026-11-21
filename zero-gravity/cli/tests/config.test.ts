import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getConfigValue, setConfigValue } from "../src/config/keys";
import { ConfigManager } from "../src/config/manager";
import { ConfigSchema, defaultConfig } from "../src/config/schema";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "zg-config-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("config schema", () => {
  it("provides safe defaults", () => {
    const c = defaultConfig();
    expect(c.defaultProvider).toBeNull();
    expect(c.streaming).toBe(true);
    expect(c.approvalMode).toBe("ask");
    expect(c.theme).toBe("default");
  });

  it("rejects unknown keys such as an apiKey", () => {
    expect(ConfigSchema.safeParse({ apiKey: "abc" }).success).toBe(false);
  });

  it("rejects bad enum values", () => {
    expect(ConfigSchema.safeParse({ approvalMode: "yolo" }).success).toBe(false);
  });
});

describe("setConfigValue", () => {
  it("sets and clears provider/model", () => {
    let c = setConfigValue(defaultConfig(), "defaultProvider", "my-provider");
    expect(c.defaultProvider).toBe("my-provider");
    c = setConfigValue(c, "defaultProvider", "none");
    expect(c.defaultProvider).toBeNull();
  });

  it("parses booleans and preferences", () => {
    let c = setConfigValue(defaultConfig(), "streaming", "off");
    expect(c.streaming).toBe(false);
    c = setConfigValue(c, "preferences.fontSize", "14");
    expect(getConfigValue(c, "preferences.fontSize")).toBe(14);
  });

  it("does not mutate its input", () => {
    const original = defaultConfig();
    setConfigValue(original, "theme", "mono");
    expect(original.theme).toBe("default");
  });

  it("refuses credential-looking keys and values", () => {
    expect(() => setConfigValue(defaultConfig(), "preferences.apiKey", "x")).toThrow();
    expect(() => setConfigValue(defaultConfig(), "defaultModel", "sk-abcdefghijklmnopqrstuvwx")).toThrow();
  });

  it("rejects unknown keys and invalid values", () => {
    expect(() => setConfigValue(defaultConfig(), "nope", "1")).toThrow();
    expect(() => setConfigValue(defaultConfig(), "streaming", "maybe")).toThrow();
    expect(() => setConfigValue(defaultConfig(), "theme", "neon")).toThrow();
  });
});

describe("ConfigManager (real filesystem, temp dir)", () => {
  it("returns defaults when no file exists", async () => {
    const m = new ConfigManager(dir);
    const loaded = await m.load();
    expect(loaded.exists).toBe(false);
    expect(loaded.config.streaming).toBe(true);
  });

  it("init creates the file once and does not clobber without force", async () => {
    const m = new ConfigManager(path.join(dir, "nested"));
    expect(await m.init()).toBe(true);
    await m.save(setConfigValue(defaultConfig(), "theme", "mono"));
    expect(await m.init()).toBe(false);
    expect((await m.load()).config.theme).toBe("mono");
    expect(await m.init(true)).toBe(true);
    expect((await m.load()).config.theme).toBe("default");
  });

  it("round-trips and writes valid JSON", async () => {
    const m = new ConfigManager(dir);
    await m.save(setConfigValue(defaultConfig(), "defaultModel", "some-model"));
    const raw = JSON.parse(await readFile(m.file, "utf8"));
    expect(raw.defaultModel).toBe("some-model");
  });

  it("reports invalid JSON and schema violations clearly", async () => {
    const m = new ConfigManager(dir);
    await writeFile(m.file, "{ nope");
    await expect(m.load()).rejects.toThrow(/not valid JSON/);
    await writeFile(m.file, JSON.stringify({ theme: "neon" }));
    await expect(m.load()).rejects.toThrow(/failed validation/);
  });

  it.skipIf(process.platform === "win32")("refuses to write through a symlink", async () => {
    const m = new ConfigManager(dir);
    const target = path.join(dir, "elsewhere.json");
    await writeFile(target, "{}");
    await symlink(target, m.file);
    await expect(m.save(defaultConfig())).rejects.toThrow(/symbolic link/);
  });
});
