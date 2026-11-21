import { describe, expect, it } from "vitest";
import { getConfigDir } from "../src/platform/paths";

// Pure path logic with injected environments (SIMULATED hosts).
describe("config directory resolution [SIMULATED]", () => {
  it("uses XDG_CONFIG_HOME on Linux when absolute", () => {
    expect(getConfigDir({ os: "linux", env: { XDG_CONFIG_HOME: "/x/cfg" }, homedir: "/home/a" })).toBe(
      "/x/cfg/zero-gravity",
    );
  });

  it("ignores a relative XDG_CONFIG_HOME", () => {
    expect(getConfigDir({ os: "linux", env: { XDG_CONFIG_HOME: "rel" }, homedir: "/home/a" })).toBe(
      "/home/a/.config/zero-gravity",
    );
  });

  it("uses Termux's own home on Android", () => {
    const home = "/data/data/com.termux/files/home";
    expect(getConfigDir({ os: "android", env: {}, homedir: home })).toBe(`${home}/.config/zero-gravity`);
  });

  it("uses Application Support on macOS", () => {
    expect(getConfigDir({ os: "macos", env: {}, homedir: "/Users/a" })).toBe(
      "/Users/a/Library/Application Support/zero-gravity",
    );
  });

  it("uses APPDATA with Windows separators on Windows", () => {
    expect(
      getConfigDir({ os: "windows", env: { APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, homedir: "C:\\Users\\a" }),
    ).toBe("C:\\Users\\a\\AppData\\Roaming\\zero-gravity");
  });

  it("falls back to the Windows home when APPDATA is missing", () => {
    expect(getConfigDir({ os: "windows", env: {}, homedir: "C:\\Users\\a" })).toBe(
      "C:\\Users\\a\\AppData\\Roaming\\zero-gravity",
    );
  });

  it("honours an absolute ZG_CONFIG_DIR override", () => {
    expect(getConfigDir({ os: "linux", env: { ZG_CONFIG_DIR: "/tmp/zg" }, homedir: "/home/a" })).toBe("/tmp/zg");
  });
});
