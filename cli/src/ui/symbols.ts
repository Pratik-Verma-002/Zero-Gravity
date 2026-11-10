export interface Symbols {
  prompt: string;
  assistant: string;
  info: string;
  warn: string;
  error: string;
  ok: string;
  rule: string;
  ring: string;
  core: string;
  ellipsis: string;
  spinner: readonly string[];
}

const UNICODE: Symbols = {
  prompt: "❯",
  assistant: "◆",
  info: "•",
  warn: "▲",
  error: "✖",
  ok: "✔",
  rule: "─",
  ring: "━",
  core: "◉",
  ellipsis: "…",
  spinner: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
};

/** Plain ASCII for terminals without reliable Unicode (older Windows consoles, some serial/SSH setups). */
const ASCII: Symbols = {
  prompt: ">",
  assistant: "*",
  info: "i",
  warn: "!",
  error: "x",
  ok: "+",
  rule: "-",
  ring: "-",
  core: "O",
  ellipsis: "...",
  spinner: ["-", "\\", "|", "/"],
};

export function symbolsFor(unicode: boolean): Symbols {
  return unicode ? UNICODE : ASCII;
}
