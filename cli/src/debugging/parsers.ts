import type { Diagnostic, ParsedFailure, StackFrame } from "./types";

// eslint-disable-next-line no-control-regex -- control characters are matched on purpose (sanitising untrusted text)
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const clip = (s: string, n = 400): string => (s.length > n ? `${s.slice(0, n)}…` : s);

export function normalizePath(p: string, root: string): string | null {
  let x = p.replace(/\\/g, "/").replace(/^file:\/\//, "");
  const r = root.replace(/\\/g, "/").replace(/\/+$/, "");
  if (x.startsWith(`${r}/`)) x = x.slice(r.length + 1);
  else if (/^([A-Za-z]:)?\//.test(x)) return null;
  x = x.replace(/^\.\//, "");
  if (x.startsWith("../") || /(^|\/)node_modules\//.test(x)) return null;
  return x;
}

const D = (d: Partial<Diagnostic> & Pick<Diagnostic, "tool" | "message">): Diagnostic => ({ kind: "compiler", code: null, path: null, line: null, column: null, severity: "error", ...d });

/** Parses the text of a failed build, compile, test run or crash. Everything found is quoted from the text; nothing is inferred. */
export function parseFailure(raw: string, root: string): ParsedFailure {
  const text = raw.replace(ANSI, "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  const diagnostics: Diagnostic[] = [];
  const stack: StackFrame[] = [];
  const seen = new Set<string>();
  const add = (d: Diagnostic): void => {
    const k = `${d.tool}|${d.path}|${d.line}|${d.column}|${d.message}`;
    if (!seen.has(k)) {
      seen.add(k);
      diagnostics.push(d);
    }
  };
  const frame = (fn: string | null, p: string, line: number, column: number | null): void => {
    const rel = normalizePath(p, root);
    stack.push({ fn, path: rel ?? p, line, column, inProject: rel !== null });
  };

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    let m: RegExpExecArray | null;
    // TypeScript: src/a.ts(12,5): error TS2322: msg   |   src/a.ts:12:5 - error TS2322: msg
    if ((m = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.*)$/.exec(l)) || (m = /^(.+?):(\d+):(\d+)\s+-\s+(error|warning)\s+(TS\d+):\s+(.*)$/.exec(l))) {
      add(D({ tool: "typescript", path: normalizePath(m[1]!, root), line: +m[2]!, column: +m[3]!, severity: m[4] as "error" | "warning", code: m[5]!, message: clip(m[6]!) }));
      continue;
    }
    // gcc / clang / rustc-less: file:line:col: error: msg
    if ((m = /^(.+?):(\d+):(\d+):\s+(fatal error|error|warning):\s+(.*)$/.exec(l)) && !/^\s*at /.test(l)) {
      add(D({ tool: "c/c++ compiler", path: normalizePath(m[1]!, root), line: +m[2]!, column: +m[3]!, severity: m[4] === "warning" ? "warning" : "error", message: clip(m[5]!) }));
      continue;
    }
    // Rust: error[E0308]: msg \n  --> src/main.rs:4:5
    if ((m = /^(error|warning)(?:\[(E\d+)\])?:\s+(.*)$/.exec(l)) && /^\s*--> /.test(lines[i + 1] ?? "")) {
      const loc = /--> (.+?):(\d+):(\d+)/.exec(lines[i + 1]!);
      add(D({ tool: "rustc", path: loc ? normalizePath(loc[1]!, root) : null, line: loc ? +loc[2]! : null, column: loc ? +loc[3]! : null, severity: m[1] as "error" | "warning", code: m[2] ?? null, message: clip(m[3]!) }));
      continue;
    }
    // Go: ./main.go:10:2: msg   (also "# package" header lines are ignored)
    if ((m = /^(?:\.\/)?([\w./-]+\.go):(\d+):(\d+):\s+(.*)$/.exec(l))) {
      add(D({ tool: "go", path: normalizePath(m[1]!, root), line: +m[2]!, column: +m[3]!, message: clip(m[4]!) }));
      continue;
    }
    // Java/Kotlin (javac): Main.java:5: error: msg   |   kotlinc: e: file:///x/A.kt:3:5: msg
    if ((m = /^(.+?\.java):(\d+):\s+(error|warning):\s+(.*)$/.exec(l))) {
      add(D({ tool: "javac", path: normalizePath(m[1]!, root), line: +m[2]!, severity: m[3] as "error" | "warning", message: clip(m[4]!) }));
      continue;
    }
    if ((m = /^([ew]): (.+?\.kts?):(\d+):(\d+)\s*:?\s*(.*)$/.exec(l))) {
      add(D({ tool: "kotlinc", path: normalizePath(m[2]!, root), line: +m[3]!, column: +m[4]!, severity: m[1] === "w" ? "warning" : "error", message: clip(m[5]!) }));
      continue;
    }
    // Python traceback frame
    if ((m = /^\s*File "(.+?)", line (\d+)(?:, in (.+))?$/.exec(l))) {
      frame(m[3] ?? null, m[1]!, +m[2]!, null);
      continue;
    }
    // Python exception line (after a traceback)
    if ((m = /^([A-Z][A-Za-z0-9_.]*(?:Error|Exception|Exit|Interrupt|Warning)):\s*(.*)$/.exec(l)) && stack.length > 0 && lines.slice(Math.max(0, i - 6), i).some((x) => /^Traceback|^\s+File "/.test(x))) {
      const top = [...stack].reverse().find((f) => f.inProject) ?? stack[stack.length - 1]!;
      add(D({ kind: "runtime", tool: "python", code: m[1]!, path: top.inProject ? top.path : null, line: top.line, message: clip(m[2] || m[1]!) }));
      continue;
    }
    // Node stack frame
    if ((m = /^\s+at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(l))) {
      frame(m[1] ?? null, m[2]!, +m[3]!, +m[4]!);
      continue;
    }
    if ((m = /Cannot find module '([^']+)'/.exec(l)) || (m = /Cannot find package '([^']+)'/.exec(l))) {
      add(D({ kind: "dependency", tool: "node", code: "MODULE_NOT_FOUND", message: `Cannot find module '${m[1]}'` }));
      continue;
    }
    // Node / JS error line
    if ((m = /^(?:Uncaught )?((?:Type|Reference|Syntax|Range|Eval|URI)?Error|AssertionError(?: \[[A-Z_]+\])?|Error \[[A-Z_]+\]):\s+(.*)$/.exec(l)) || (m = /^Error:\s+(.*)$/.exec(l) && /^()Error:\s+(.*)$/.exec(l))) {
      const nextFrames = lines.slice(i + 1, i + 12).some((x) => /^\s+at /.test(x));
      add(D({ kind: nextFrames ? "runtime" : "build", tool: "node", code: m[1] || "Error", message: clip(m[2] ?? m[1]!) }));
      continue;
    }
    // Java exception
    if ((m = /^(?:Exception in thread "[^"]+" )?((?:[a-z][\w]*\.)+[A-Z]\w*(?:Exception|Error))(?::\s*(.*))?$/.exec(l))) {
      add(D({ kind: "runtime", tool: "jvm", code: m[1]!, message: clip(m[2] ?? m[1]!) }));
      continue;
    }
    if ((m = /^\s+at ([\w.$<>]+)\((\w+\.(?:java|kt)):(\d+)\)$/.exec(l))) {
      frame(m[1]!, m[2]!, +m[3]!, null);
      continue;
    }
    // Go panic frame:   /path/main.go:12 +0x1d
    if ((m = /^\s+(.+\.go):(\d+)(?: \+0x[0-9a-f]+)?$/.exec(l))) {
      frame(lines[i - 1]?.replace(/\(.*$/, "").trim() ?? null, m[1]!, +m[2]!, null);
      continue;
    }
    if ((m = /^panic: (.*)$/.exec(l))) {
      add(D({ kind: "runtime", tool: "go", message: clip(m[1]!) }));
      continue;
    }
    if ((m = /^thread '.*' panicked at (?:(.+?):(\d+):(\d+):)?\s*$/.exec(l)) || (m = /^thread '.*' panicked at (.+?):(\d+):(\d+):$/.exec(l))) {
      add(D({ kind: "runtime", tool: "rust", path: m[1] ? normalizePath(m[1], root) : null, line: m[2] ? +m[2] : null, column: m[3] ? +m[3] : null, message: clip(lines[i + 1] ?? "panic") }));
      continue;
    }
    // Dependency / build-system messages
    if ((m = /^npm (?:ERR!|error) (code E\w+|ERESOLVE.*|Could not resolve dependency.*|peer dep.*)$/.exec(l)) || (m = /^npm (?:ERR!|error) (404.*|notarget.*)$/.exec(l))) {
      add(D({ kind: "dependency", tool: "npm", message: clip(m[1]!) }));
      continue;
    }
    if ((m = /^(?:ModuleNotFoundError|ImportError): (.*)$/.exec(l))) {
      add(D({ kind: "dependency", tool: "python", code: "ModuleNotFoundError", message: clip(m[1]!) }));
      continue;
    }
    if ((m = /^error: (could not compile|failed to select a version|no matching package).*$/.exec(l))) {
      add(D({ kind: "build", tool: "cargo", message: clip(l.replace(/^error: /, "")) }));
      continue;
    }
    if ((m = /^FAILURE: Build failed with an exception\.?$/.exec(l)) || (m = /^\[ERROR\] Failed to execute goal (.*)$/.exec(l))) {
      add(D({ kind: "build", tool: m[1] ? "maven" : "gradle", message: clip(m[1] ?? (lines.slice(i + 1, i + 6).find((x) => /^\* What went wrong:/.test(x)) ? (lines[i + 3] ?? "build failed") : "build failed")) }));
      continue;
    }
    // Test runner failures
    if ((m = /^\s*(?:FAIL|✖|✗|×)\s+(.+)$/.exec(l)) || (m = /^(FAILED) (\S+.*)$/.exec(l))) {
      add(D({ kind: "test", tool: "tests", message: clip((m[2] ?? m[1])!.trim()) }));
    }
  }
  return { diagnostics, stack };
}
