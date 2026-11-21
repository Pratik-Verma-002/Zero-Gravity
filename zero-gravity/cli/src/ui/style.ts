import { Chalk } from "chalk";
import type { Config } from "../config/schema";
import type { TerminalInfo } from "../platform/detect";

export interface Style {
  brand: (s: string) => string;
  accent: (s: string) => string;
  /** Cyan: user-facing prompts and labels. */
  cyan: (s: string) => string;
  /** Gold: used sparingly for highlights. */
  gold: (s: string) => string;
  dim: (s: string) => string;
  ok: (s: string) => string;
  warn: (s: string) => string;
  fail: (s: string) => string;
  bold: (s: string) => string;
  unicode: boolean;
}

/**
 * Palette: cyan and electric blue as the base, gold for rare emphasis.
 * Colour level comes from terminal detection (which honours NO_COLOR and
 * non-TTY output) and the `mono` theme. Chalk down-converts hex colours on
 * 16- and 256-colour terminals.
 */
export function createStyle(terminal: TerminalInfo, theme: Config["theme"] = "default"): Style {
  const level = theme === "mono" ? 0 : terminal.colorLevel;
  const c = new Chalk({ level });
  return {
    brand: (s) => c.bold.hex("#22d3ee")(s),
    accent: (s) => c.hex("#3b82f6")(s),
    cyan: (s) => c.hex("#22d3ee")(s),
    gold: (s) => c.hex("#f5b942")(s),
    dim: (s) => c.dim(s),
    ok: (s) => c.green(s),
    warn: (s) => c.yellow(s),
    fail: (s) => c.red(s),
    bold: (s) => c.bold(s),
    unicode: terminal.unicode,
  };
}
