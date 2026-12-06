import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createStyle } from "../src/ui/style";
import { renderStartup } from "../src/ui/banner";
import { terminalInfo } from "./helpers/harness";

const cliDir = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(`${cliDir}package.json`, "utf8")) as Record<string, unknown> & { scripts: Record<string, string>; files: string[]; bin: Record<string, string> };

describe("phase 15: package identity", () => {
  it("registers the zg executable from the build output, as an ES module", () => {
    expect(pkg.bin["zg"]).toBe("./dist/index.js");
    expect(pkg["type"]).toBe("module");
    expect(pkg["name"]).toBe("@zero-gravity/zero-gravity");
  });
  it("ships only the intended files and runs nothing at install time", () => {
    expect(pkg.files).toEqual(["dist", "README.md", "LICENSE", "CHANGELOG.md", "THIRD-PARTY-NOTICES.md"]);
    for (const s of ["preinstall", "install", "postinstall"]) expect(pkg.scripts[s]).toBe(undefined);
  });
  it("release:check (metadata only) passes", () => {
    const out = execFileSync(process.execPath, [`${cliDir}scripts/release-check.mjs`], { encoding: "utf8" });
    expect(out).toMatch(/All checks passed/);
  });
});

describe("phase 15: first run", () => {
  const view = { providerId: null, providerName: "", model: null, connection: "unconfigured", credentialEnv: null, supportsStreaming: false } as never;
  it("explains that no provider is set up and how to fix it, without needing a key", () => {
    const text = renderStartup(createStyle(terminalInfo({ colorLevel: 0 })), { version: "0.1.0", sessionId: "x", view, streaming: true, width: 80 });
    expect(text).toMatch(/no AI provider is set up yet/);
    expect(text).toMatch(/zg provider/);
    expect(text).toMatch(/zg auth/);
  });
});
