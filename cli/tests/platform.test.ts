import { describe, expect, it } from "vitest";
import { detectHost, detectPlatform, parseOsRelease, type DetectInput } from "../src/platform/detect";

function input(over: Partial<DetectInput>): DetectInput {
  return {
    platform: "linux",
    arch: "x64",
    release: "6.0.0",
    env: {},
    nodeVersion: "v22.1.0",
    osReleaseText: null,
    isTTY: true,
    columns: 80,
    rows: 24,
    ...over,
  };
}

// NOTE: Everything in this block feeds FAKE environment data into the pure
// detector. These are SIMULATED tests. They prove the logic, not that zg
// works on those real systems.
describe("platform detection [SIMULATED environments]", () => {
  it("detects Ubuntu from os-release", () => {
    const info = detectPlatform(
      input({ osReleaseText: 'NAME="Ubuntu"\nID=ubuntu\nPRETTY_NAME="Ubuntu 24.04 LTS"\n' }),
    );
    expect(info.os).toBe("linux");
    expect(info.isAndroid).toBe(false);
    expect(info.distro?.id).toBe("ubuntu");
    expect(info.distro?.name).toBe("Ubuntu 24.04 LTS");
  });

  it("detects Termux via TERMUX_VERSION and reports Android separately", () => {
    const info = detectPlatform(
      input({
        arch: "arm64",
        env: { TERMUX_VERSION: "0.118", PREFIX: "/data/data/com.termux/files/usr" },
      }),
    );
    expect(info.isTermux).toBe(true);
    expect(info.isAndroid).toBe(true);
    expect(info.os).toBe("android");
    expect(info.arch).toBe("arm64");
    expect(info.terminal.unicode).toBe(true);
  });

  it("detects Termux when Node reports platform 'android'", () => {
    const info = detectPlatform(
      input({ platform: "android", env: { HOME: "/data/data/com.termux/files/home" } }),
    );
    expect(info.isTermux).toBe(true);
    expect(info.os).toBe("android");
  });

  it("detects Android that is not Termux", () => {
    const info = detectPlatform(
      input({ platform: "android", env: { ANDROID_ROOT: "/system", ANDROID_DATA: "/data" } }),
    );
    expect(info.isAndroid).toBe(true);
    expect(info.isTermux).toBe(false);
  });

  it("does not mistake ordinary Linux for Android", () => {
    const info = detectPlatform(input({ env: { HOME: "/home/me" } }));
    expect(info.isAndroid).toBe(false);
    expect(info.isTermux).toBe(false);
  });

  it("detects macOS Apple Silicon and Intel", () => {
    expect(detectPlatform(input({ platform: "darwin", arch: "arm64" })).arch).toBe("arm64");
    const intel = detectPlatform(input({ platform: "darwin", arch: "x64" }));
    expect(intel.os).toBe("macos");
    expect(intel.arch).toBe("x64");
  });

  it("detects Windows and distinguishes cmd from PowerShell heuristically", () => {
    const cmd = detectPlatform(input({ platform: "win32", env: { PROMPT: "$P$G", PSModulePath: "x" } }));
    expect(cmd.os).toBe("windows");
    expect(cmd.shell).toBe("cmd");
    const ps = detectPlatform(input({ platform: "win32", env: { PSModulePath: "x" } }));
    expect(ps.shell).toBe("powershell");
  });

  it("flags unsupported Node versions", () => {
    expect(detectPlatform(input({ nodeVersion: "v20.11.0" })).node.supported).toBe(false);
    expect(detectPlatform(input({ nodeVersion: "v22.0.0" })).node.supported).toBe(true);
  });

  it("respects NO_COLOR and non-TTY output", () => {
    expect(detectPlatform(input({ env: { NO_COLOR: "1", TERM: "xterm-256color" } })).terminal.colorLevel).toBe(0);
    expect(detectPlatform(input({ isTTY: false, env: { TERM: "xterm" } })).terminal.colorLevel).toBe(0);
    expect(detectPlatform(input({ env: { COLORTERM: "truecolor" } })).terminal.colorLevel).toBe(3);
    expect(detectPlatform(input({ env: { TERM: "xterm-256color" } })).terminal.colorLevel).toBe(2);
  });

  it("ZG_ASCII forces ASCII output even on a Unicode terminal", () => {
    expect(detectPlatform(input({ env: { LANG: "en_US.UTF-8" } })).terminal.unicode).toBe(true);
    expect(detectPlatform(input({ env: { LANG: "en_US.UTF-8", ZG_ASCII: "1" } })).terminal.unicode).toBe(false);
    expect(detectPlatform(input({ env: { LANG: "en_US.UTF-8", ZG_ASCII: "0" } })).terminal.unicode).toBe(true);
  });

  it("parses os-release and tolerates garbage", () => {
    expect(parseOsRelease("ID=debian\nNAME=Debian")?.name).toBe("Debian");
    expect(parseOsRelease("not a file")).toBeNull();
  });
});

// This block runs against the machine executing the tests: an ACTUAL test of
// whichever platform that happens to be. CI runs it on Linux, Windows and macOS.
describe("platform detection [ACTUAL host]", () => {
  it("produces coherent results on the real host", () => {
    const info = detectHost();
    expect(info.node.major).toBeGreaterThanOrEqual(22);
    expect(["linux", "macos", "windows", "android", "other"]).toContain(info.os);
    expect(info.rawArch.length).toBeGreaterThan(0);
  });
});
