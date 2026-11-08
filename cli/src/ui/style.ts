import { Chalk } from "chalk";
import type { Config } from "../config/schema";
import type { TerminalInfo } from "../platform/detect";

export interface Style {
  brand: (s: string) => string;
  accent: (s: string) => string;
  dim: (s: string) => string;
  ok: (s: string) => string;
  warn: (s: string) => string;
  fail: (s: string) => string;
  bold: (s: string) => string;
  unicode: boolean;
}

/** Colour is driven by terminal detection (which honours NO_COLOR) and the `mono` theme. */
export function createStyle(terminal: TerminalInfo, theme: Config["theme"] = "default"): Style {
  const level = theme === "mono" ? 0 : terminal.colorLevel;
  const c = new Chalk({ level });
  return {
    brand: (s) => c.bold.cyan(s),
    accent: (s) => c.hex("#3b82f6")(s),
    dim: (s) => c.dim(s),
    ok: (s) => c.green(s),
    warn: (s) => c.yellow(s),
    fail: (s) => c.red(s),
    bold: (s) => c.bold(s),
    unicode: terminal.unicode,
  };
}
