import type { CommandSpec } from "./command-types";

export type ShellFlavor = "posix" | "windows";

export interface ShellSegment {
  tokens: string[];
  redirects: { op: string; target: string }[];
}

export interface ShellAnalysis {
  segments: ShellSegment[];
  /** Operators between segments, in order ("&&", "||", ";", "|", "newline", "&" on Windows). */
  operators: string[];
  /** Reasons the line cannot be assessed safely. Any entry makes the whole command blocked. */
  blocked: string[];
  warnings: string[];
}

const MAX_SEGMENTS = 10;
const MAX_LINE = 2_000;

/**
 * Reads a command line the way a shell would split it, WITHOUT running anything. It exists so the
 * policy can look at every part of a chained command, pipeline or redirection before it is shown to
 * the user. Anything it cannot reason about (substitution, subshells, background jobs, heredocs,
 * unbalanced quotes) is reported in `blocked` instead of being guessed at.
 */
export function analyzeShellLine(line: string, flavor: ShellFlavor): ShellAnalysis {
  const out: ShellAnalysis = { segments: [], operators: [], blocked: [], warnings: [] };
  if (line.length > MAX_LINE) {
    out.blocked.push("the command line is too long to assess");
    return out;
  }
  const win = flavor === "windows";
  let i = 0;
  let tokens: string[] = [];
  let redirects: ShellSegment["redirects"] = [];

  const block = (reason: string): void => {
    if (!out.blocked.includes(reason)) out.blocked.push(reason);
  };
  const warn = (w: string): void => {
    if (!out.warnings.includes(w)) out.warnings.push(w);
  };
  const endSegment = (op: string | null): void => {
    if (tokens.length === 0 && redirects.length === 0) {
      if (op !== null && (out.segments.length > 0 || op !== "newline")) {
        if (op !== "newline") block("a command in the chain is empty");
      }
    } else out.segments.push({ tokens, redirects });
    tokens = [];
    redirects = [];
    if (op !== null) out.operators.push(op);
  };

  /** Reads one word (quotes processed). Stops at whitespace or an unquoted operator character. */
  const readWord = (): string | null => {
    let buf = "";
    let any = false;
    for (; i < line.length; i++) {
      const c = line[i] as string;
      if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === ";" || c === "&" || c === "|" || c === "<" || c === ">" || c === "(" || c === ")") break;
      any = true;
      if (c === "`") {
        block("command substitution with backticks");
        continue;
      }
      if (win && (c === "%" || c === "^")) {
        block("cmd.exe variable expansion or escape characters (% and ^)");
        continue;
      }
      if (c === "'" && !win) {
        const end = line.indexOf("'", i + 1);
        if (end < 0) {
          block("an unbalanced quote");
          i = line.length;
          return buf;
        }
        buf += line.slice(i + 1, end);
        i = end;
        continue;
      }
      if (c === '"') {
        let j = i + 1;
        let closed = false;
        for (; j < line.length; j++) {
          const d = line[j] as string;
          if (d === '"') {
            closed = true;
            break;
          }
          if (d === "\\" && !win && j + 1 < line.length && '"\\$`'.includes(line[j + 1] as string)) {
            buf += line[j + 1];
            j++;
            continue;
          }
          if (d === "`") block("command substitution with backticks");
          else if (d === "$" && (line[j + 1] === "(" || line[j + 1] === "{")) block("command or parameter substitution ($( or ${)");
          else if (d === "$" && /[A-Za-z_?0-9@*#!$-]/.test(line[j + 1] ?? "")) warn("contains a $variable the shell would expand");
          else if (win && (d === "%" || d === "^")) block("cmd.exe variable expansion or escape characters (% and ^)");
          buf += d;
        }
        if (!closed) {
          block("an unbalanced quote");
          i = line.length;
          return buf;
        }
        i = j;
        continue;
      }
      if (c === "\\" && !win) {
        if (i + 1 < line.length) {
          buf += line[i + 1];
          i++;
        }
        continue;
      }
      if (c === "$") {
        const n = line[i + 1] ?? "";
        if (n === "(" || n === "{") block("command or parameter substitution ($( or ${)");
        else if (/[A-Za-z_?0-9@*#!$-]/.test(n)) warn("contains a $variable the shell would expand");
      }
      if (c === "#" && buf === "") block("shell comments");
      buf += c;
    }
    return any ? buf : null;
  };

  while (i < line.length) {
    const c = line[i] as string;
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === "\n") {
      if (win) block("multi-line commands on Windows");
      i++;
      endSegment("newline");
      continue;
    }
    if (c === ";") {
      i++;
      endSegment(";");
      continue;
    }
    if (c === "&") {
      if (line[i + 1] === "&") {
        i += 2;
        endSegment("&&");
      } else {
        i++;
        if (win) endSegment("&");
        else {
          block("background execution (&)");
          endSegment("&");
        }
      }
      continue;
    }
    if (c === "|") {
      if (line[i + 1] === "|") {
        i += 2;
        endSegment("||");
      } else {
        if (line[i + 1] === "&") block("piping stderr with |&");
        i++;
        endSegment("|");
      }
      continue;
    }
    if (c === "(" || c === ")") {
      block("grouping or a subshell");
      i++;
      continue;
    }
    if (c === "<" || c === ">") {
      let op = c;
      i++;
      if (line[i] === c) {
        op += c;
        i++;
        if (c === "<") {
          block("a here-document");
          continue;
        }
      }
      if (c === "<" && line[i] === "(") {
        block("process substitution");
        continue;
      }
      if (c === ">" && line[i] === "(") {
        block("process substitution");
        continue;
      }
      if (line[i] === "&") {
        // 2>&1 style descriptor duplication.
        const m = /^&(\d|-)/.exec(line.slice(i));
        if (m) {
          i += 2;
          if (tokens.length > 0 && /^\d$/.test(tokens[tokens.length - 1] as string)) tokens.pop();
          redirects.push({ op: "dup", target: m[1] as string });
          continue;
        }
        i++;
        op += "&";
      }
      while (line[i] === " " || line[i] === "\t") i++;
      const target = readWord();
      if (target === null || target === "") block("a redirection with no target");
      else redirects.push({ op, target });
      // A bare file-descriptor number before the operator ("2>") is not an argument.
      if (tokens.length > 0 && /^\d$/.test(tokens[tokens.length - 1] as string) && line[i - 1] !== " ") tokens.pop();
      continue;
    }
    const w = readWord();
    if (w !== null) tokens.push(w);
    else i++;
  }
  const dangling = tokens.length === 0 && redirects.length === 0 && ["&&", "||", "|"].includes(out.operators[out.operators.length - 1] ?? "");
  if (dangling) block("the command ends with an operator and nothing after it");
  endSegment(null);
  if (out.segments.length > MAX_SEGMENTS) block(`more than ${MAX_SEGMENTS} chained commands`);
  if (out.segments.length === 0 && out.blocked.length === 0) out.blocked.push("the command is empty");
  return out;
}

export type ParsedUserCommand = { ok: true; spec: CommandSpec; warnings: string[]; blocked: string[] } | { ok: false; error: string };

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/**
 * Parses text the USER typed. A plain "program arg arg" becomes direct mode (no shell). Anything that
 * needs a shell (pipes, chains, redirects, substitution) becomes shell mode, which is judged and
 * approved separately and is off unless the user enabled it.
 */
export function parseUserCommand(line: string, flavor: ShellFlavor): ParsedUserCommand {
  const text = line.trim();
  if (text === "") return { ok: false, error: "The command is empty." };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return { ok: false, error: "The command contains control characters." };
  const a = analyzeShellLine(text, flavor);
  const simple = a.segments.length === 1 && a.operators.length === 0 && (a.segments[0] as ShellSegment).redirects.length === 0 && a.blocked.length === 0;
  if (!simple) return { ok: true, spec: { kind: "shell", line: text }, warnings: a.warnings, blocked: a.blocked };
  const tokens = (a.segments[0] as ShellSegment).tokens;
  const program = tokens[0];
  if (program === undefined) return { ok: false, error: "The command is empty." };
  if (ENV_ASSIGNMENT.test(program)) return { ok: false, error: "Setting environment variables inline (NAME=value command) is not supported. Allowed variables are set with execution.envAllowlist." };
  const warnings = a.warnings.map((w) => `${w}; without a shell it is passed as literal text`);
  if (tokens.some((t) => /[*?]/.test(t))) warnings.push("wildcards (* ?) are not expanded without a shell; they are passed as literal text");
  return { ok: true, spec: { kind: "direct", program, args: tokens.slice(1) }, warnings, blocked: [] };
}
