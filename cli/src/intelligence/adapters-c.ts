import { blockEnd, braceDepths, docAbove, mask } from "./mask";
import type { FileFacts, ImportInfo, SymbolInfo, SymbolKind } from "./types";

const KEYWORDS = new Set(["if", "for", "while", "switch", "catch", "return", "else", "do", "new", "throw", "sizeof", "typeof", "await", "synchronized", "try", "case", "when", "elif", "with", "assert"]);
const sig = (s: string): string => s.trim().replace(/\s+/g, " ").slice(0, 160);

interface Ctx {
  original: string[];
  code: string[];
  depths: { start: number[]; end: number[] };
}

function ctxOf(text: string): Ctx {
  const code = mask(text, "c", false).split("\n");
  return { original: text.split("\n"), code, depths: braceDepths(code) };
}

function add(out: SymbolInfo[], c: Ctx, i: number, name: string, kind: SymbolKind, exported: boolean, container?: string): void {
  const end = blockEnd(c.code, c.depths, i);
  const doc = docAbove(c.original, i, "c");
  out.push({ name, kind, line: i + 1, endLine: end + 1, exported, signature: sig(c.original[i] as string), ...(container ? { container } : {}), ...(doc ? { doc } : {}) });
}

/** Tracks which type declaration a member line sits in, by brace depth. */
class Containers {
  readonly #stack: { name: string; depth: number; kind: SymbolKind }[] = [];
  /** Forget declarations whose block has ended before a line at `depth`. */
  prune(depth: number): void {
    while (this.#stack.length && (this.#stack[this.#stack.length - 1] as { depth: number }).depth >= depth) this.#stack.pop();
  }
  enter(name: string, depth: number, kind: SymbolKind = "class"): void {
    this.#stack.push({ name, depth, kind });
  }
  top(): string | undefined {
    return this.#stack[this.#stack.length - 1]?.name;
  }
  /** The enclosing type, ignoring namespaces and modules. */
  type(): string | undefined {
    for (let k = this.#stack.length - 1; k >= 0; k--) if ((this.#stack[k] as { kind: SymbolKind }).kind !== "module") return (this.#stack[k] as { name: string }).name;
    return undefined;
  }
}

// ---- Java / Kotlin ------------------------------------------------------------------------------

export function extractJvm(text: string, kotlin: boolean): FileFacts {
  const c = ctxOf(text);
  const keep = mask(text, "c", true).split("\n");
  const symbols: SymbolInfo[] = [];
  const imports: ImportInfo[] = [];
  const cont = new Containers();
  const typeRe = kotlin ? /^\s*((?:public|private|protected|internal|abstract|open|final|sealed|data|enum|annotation|inner|value|inline|fun)\s+)*(class|interface|object)\s+(\w+)/ : /^\s*((?:public|private|protected|static|abstract|final|sealed|non-sealed|strictfp)\s+)*(class|interface|enum|record|@interface)\s+(\w+)/;
  const memberRe = kotlin ? /^\s*((?:public|private|protected|internal|override|open|abstract|final|suspend|inline|operator|infix|tailrec)\s+)*fun\s+(?:<[^>]+>\s*)?(?:[\w.<>?,\s]+\.)?(\w+)\s*\(/ : /^\s*((?:public|private|protected|static|final|abstract|synchronized|native|default)\s+)*(?:<[^>]+>\s+)?[\w<>\[\],.?& ]+?\s+(\w+)\s*\([^;]*$/;
  const propRe = /^\s*((?:public|private|protected|internal|override|open|const|lateinit)\s+)*(val|var)\s+(\w+)/;
  for (let i = 0; i < c.code.length; i++) {
    const line = c.code[i] as string;
    const kline = keep[i] as string;
    const im = /^\s*import\s+(static\s+)?([\w.*]+)(?:\s+as\s+(\w+))?\s*;?/.exec(kline);
    if (im) {
      imports.push({ spec: im[2] as string, names: [(im[3] ?? (im[2] as string).split(".").pop()) as string], line: i + 1, kind: "import" });
      continue;
    }
    const depth = c.depths.start[i] as number;
    cont.prune(depth);
    const t = typeRe.exec(line);
    if (t) {
      const name = t[3] as string;
      const container = cont.top();
      const mods = t[0];
      const exported = kotlin ? !/\bprivate\b/.test(mods) : /\bpublic\b/.test(mods);
      add(symbols, c, i, name, t[2] === "interface" || t[2] === "@interface" ? "interface" : t[2] === "enum" ? "enum" : "class", exported, container);
      cont.enter(name, depth);
      continue;
    }
    const container = cont.top();
    if (kotlin) {
      const m = memberRe.exec(line);
      if (m && !KEYWORDS.has(m[2] as string)) {
        add(symbols, c, i, m[2] as string, container ? "method" : "function", !/\bprivate\b/.test(line), container);
        continue;
      }
      const p = propRe.exec(line);
      if (p && depth <= 1) add(symbols, c, i, p[3] as string, p[2] === "val" ? "constant" : "variable", !/\bprivate\b/.test(line), container);
    } else if (depth >= 1) {
      const m = memberRe.exec(line);
      if (m && !KEYWORDS.has(m[2] as string) && !/^\s*(return|new|throw|else)\b/.test(line) && !/=/.test(line.split("(")[0] as string)) add(symbols, c, i, m[2] as string, "method", /\bpublic\b/.test(line), container);
    }
  }
  const pkg = /^\s*package\s+([\w.]+)/m.exec(text);
  return { language: kotlin ? "kotlin" : "java", lines: c.original.length, symbols, imports, exports: symbols.filter((s) => s.exported && !s.container).map((s) => s.name), notes: ["Symbols come from text patterns, not a compiler.", ...(pkg ? [`package ${pkg[1]}`] : [])] };
}

// ---- C / C++ ------------------------------------------------------------------------------------

export function extractC(text: string, cpp: boolean): FileFacts {
  const c = ctxOf(text);
  const keep = mask(text, "c", true).split("\n");
  const symbols: SymbolInfo[] = [];
  const imports: ImportInfo[] = [];
  const cont = new Containers();
  for (let i = 0; i < c.code.length; i++) {
    const line = c.code[i] as string;
    const inc = /^\s*#\s*include\s*([<"])([^>"]+)[>"]/.exec(keep[i] as string);
    if (inc) {
      imports.push({ spec: inc[1] === "<" ? `<${inc[2]}>` : (inc[2] as string), names: [], line: i + 1, kind: "include" });
      continue;
    }
    const def = /^\s*#\s*define\s+(\w+)/.exec(line);
    if (def) {
      add(symbols, c, i, def[1] as string, "constant", true);
      continue;
    }
    const depth = c.depths.start[i] as number;
    cont.prune(depth);
    const ty = /^\s*(?:typedef\s+)?(struct|union|enum(?:\s+class)?|class|namespace)\s+(\w+)/.exec(line);
    if (ty && !/;\s*$/.test(line.replace(/\{.*$/, ""))) {
      const kind: SymbolKind = ty[1] === "namespace" ? "module" : ty[1] === "class" || ty[1]?.startsWith("enum") ? (ty[1] === "class" ? "class" : "enum") : ty[1] === "union" ? "struct" : "struct";
      add(symbols, c, i, ty[2] as string, kind, true, cont.top());
      cont.enter(ty[2] as string, depth, kind);
      continue;
    }
    const fn = /^\s*(?:(?:static|inline|extern|virtual|constexpr|explicit|friend|const|unsigned|signed|struct|template\s*<[^>]*>)\s+)*[\w:<>,*&~\s]+?[\s*&]+((?:\w+::)*~?\w+)\s*\([^;{]*(?:\{.*)?$/.exec(line);
    if (fn && depth <= (cpp ? 2 : 0) && !KEYWORDS.has((fn[1] as string).split("::").pop() as string) && !/^\s*(return|else|using|typedef)\b/.test(line) && !/=/.test(line.split("(")[0] as string)) {
      const container = cont.type();
      const fname = fn[1] as string;
      add(symbols, c, i, fname, container || fname.includes("::") ? "method" : "function", !/\bstatic\b/.test(line), container ?? (fname.includes("::") ? fname.split("::")[0] : undefined));
    }
  }
  return { language: cpp ? "cpp" : "c", lines: c.original.length, symbols, imports, exports: symbols.filter((s) => s.exported && !s.container && s.kind !== "constant").map((s) => s.name), notes: ["Symbols come from text patterns. Macros, templates and conditional compilation are not understood; treat results as hints."] };
}

// ---- Go -----------------------------------------------------------------------------------------

export function extractGo(text: string): FileFacts {
  const c = ctxOf(text);
  const keep = mask(text, "c", true).split("\n");
  const symbols: SymbolInfo[] = [];
  const imports: ImportInfo[] = [];
  let inBlock = false;
  for (let i = 0; i < c.code.length; i++) {
    const line = c.code[i] as string;
    const k = keep[i] as string;
    if (inBlock) {
      if (/^\s*\)/.test(line)) inBlock = false;
      else {
        const m = /^\s*(?:(\w+|\.|_)\s+)?"([^"]+)"/.exec(k);
        if (m) imports.push({ spec: m[2] as string, names: m[1] ? [m[1]] : [], line: i + 1, kind: "import" });
      }
      continue;
    }
    if (/^\s*import\s*\(\s*$/.test(line)) {
      inBlock = true;
      continue;
    }
    const one = /^\s*import\s+(?:(\w+|\.|_)\s+)?"([^"]+)"/.exec(k);
    if (one) {
      imports.push({ spec: one[2] as string, names: one[1] ? [one[1]] : [], line: i + 1, kind: "import" });
      continue;
    }
    const cap = (n: string): boolean => /^[A-Z]/.test(n);
    const f = /^func\s+(?:\((?:\w+\s+)?\*?(\w+)(?:\[[^\]]*\])?\)\s*)?(\w+)\s*(?:\[[^\]]*\])?\(/.exec(line);
    if (f) {
      add(symbols, c, i, f[2] as string, f[1] ? "method" : "function", cap(f[2] as string), f[1]);
      continue;
    }
    const t = /^type\s+(\w+)(?:\[[^\]]*\])?\s+(struct|interface)?/.exec(line);
    if (t) {
      add(symbols, c, i, t[1] as string, t[2] === "interface" ? "interface" : t[2] === "struct" ? "struct" : "type", cap(t[1] as string));
      continue;
    }
    const v = /^(const|var)\s+(\w+)/.exec(line);
    if (v) add(symbols, c, i, v[2] as string, v[1] === "const" ? "constant" : "variable", cap(v[2] as string));
  }
  const pkg = /^\s*package\s+(\w+)/m.exec(text);
  return { language: "go", lines: c.original.length, symbols, imports, exports: symbols.filter((s) => s.exported && !s.container).map((s) => s.name), notes: ["Symbols come from text patterns, not the Go toolchain.", ...(pkg ? [`package ${pkg[1]}`] : [])] };
}

// ---- Rust ---------------------------------------------------------------------------------------

export function extractRust(text: string): FileFacts {
  const c = ctxOf(text);
  const keep = mask(text, "c", true).split("\n");
  const symbols: SymbolInfo[] = [];
  const imports: ImportInfo[] = [];
  const cont = new Containers();
  for (let i = 0; i < c.code.length; i++) {
    const line = c.code[i] as string;
    const depth = c.depths.start[i] as number;
    cont.prune(depth);
    const u = /^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+([^;]+);?/.exec(line);
    if (u) {
      const spec = (u[1] as string).trim();
      const brace = /^(.*?)::\{(.+)\}$/.exec(spec);
      imports.push({ spec: brace ? (brace[1] as string) : spec.replace(/\s+as\s+\w+$/, ""), names: brace ? (brace[2] as string).split(",").map((s) => s.trim()).filter(Boolean) : [spec.split("::").pop() as string], line: i + 1, kind: "import" });
      continue;
    }
    const m = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/.exec(line);
    if (m) {
      imports.push({ spec: `mod ${m[1]}`, names: [m[1] as string], line: i + 1, kind: "import" });
      add(symbols, c, i, m[1] as string, "module", /\bpub\b/.test(line));
      continue;
    }
    const pub = /^\s*pub(\([^)]*\))?\s/.test(line);
    const impl = /^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(?:[\w:<>]+\s+for\s+)?(\w+)/.exec(line);
    if (impl) {
      cont.enter(impl[1] as string, depth, "struct");
      continue;
    }
    const d = /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+|const\s+|unsafe\s+|extern\s+"[^"]*"\s+)*(fn|struct|enum|trait|type|const|static|mod)\s+(?:mut\s+)?(\w+)/.exec(line);
    if (d) {
      const kindWord = d[1] as string;
      const container = cont.top();
      const kind: SymbolKind = kindWord === "fn" ? (container ? "method" : "function") : kindWord === "struct" ? "struct" : kindWord === "enum" ? "enum" : kindWord === "trait" ? "trait" : kindWord === "type" ? "type" : kindWord === "mod" ? "module" : "constant";
      add(symbols, c, i, d[2] as string, kind, pub, container);
      if (kindWord === "trait") cont.enter(d[2] as string, depth, "trait");
    }
  }
  void keep;
  return { language: "rust", lines: c.original.length, symbols, imports, exports: symbols.filter((s) => s.exported && !s.container).map((s) => s.name), notes: ["Symbols come from text patterns, not rustc. Macros are not expanded."] };
}
