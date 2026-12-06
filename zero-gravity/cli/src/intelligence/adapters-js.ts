import { blockEnd, braceDepths, docAbove, mask } from "./mask";
import type { FileFacts, ImportInfo, SymbolInfo, SymbolKind } from "./types";

const NOT_METHOD = new Set(["if", "for", "while", "switch", "catch", "function", "return", "with", "else", "do", "try", "super", "constructor_", "new", "typeof", "await", "import", "export"]);
const sig = (s: string): string => s.trim().replace(/\s+/g, " ").slice(0, 160);
const names = (list: string): string[] => list.split(",").map((s) => s.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop() as string).filter((s) => /^[\w$]+$/.test(s));

export function extractJs(text: string, ts: boolean): FileFacts {
  const original = text.split("\n");
  const code = mask(text, "c", false).split("\n");
  const keep = mask(text, "c", true).split("\n");
  const depths = braceDepths(code);
  const symbols: SymbolInfo[] = [];
  const imports: ImportInfo[] = [];
  const exports = new Set<string>();
  const stack: { name: string; depth: number }[] = [];

  const push = (i: number, name: string, kind: SymbolKind, exported: boolean, container?: string): void => {
    const doc = docAbove(original, i, "c");
    symbols.push({ name, kind, line: i + 1, endLine: blockEnd(code, depths, i) + 1, exported, signature: sig(original[i] as string), ...(container ? { container } : {}), ...(doc ? { doc } : {}) });
    if (exported && !container) exports.add(name);
  };

  for (let i = 0; i < code.length; i++) {
    const line = code[i] as string;
    const k = keep[i] as string;
    const depth = depths.start[i] as number;
    while (stack.length && (stack[stack.length - 1] as { depth: number }).depth >= depth) stack.pop();

    // ---- imports and re-exports (use the string-preserving text) ----
    let m = /^\s*import\s+(type\s+)?(?:([\w$]+)\s*,?\s*)?(?:\*\s+as\s+([\w$]+)|\{([^}]*)\})?\s*(?:from\s*)?["']([^"']+)["']/.exec(k);
    if (m && /^\s*import\b/.test(line)) {
      imports.push({ spec: m[5] as string, names: [m[2], m[3], ...(m[4] ? names(m[4]) : [])].filter((x): x is string => !!x), line: i + 1, kind: "import", ...(m[1] ? { typeOnly: true } : {}) });
      continue;
    }
    m = /^\s*import\s+(type\s+)?\{([^}]*)$/.exec(k); // multi-line named import
    if (m && /^\s*import\b/.test(line)) {
      let j = i;
      let body = m[2] as string;
      while (j + 1 < keep.length && !/\}\s*from/.test(keep[j] as string)) body += ` ${keep[++j] as string}`;
      const end = /(.*)\}\s*from\s*["']([^"']+)["']/.exec(body);
      if (end) {
        imports.push({ spec: end[2] as string, names: names(end[1] as string), line: i + 1, kind: "import", ...(m[1] ? { typeOnly: true } : {}) });
        continue;
      }
    }
    m = /^\s*export\s+(type\s+)?(?:\*(?:\s+as\s+([\w$]+))?|\{([^}]*)\})\s*from\s*["']([^"']+)["']/.exec(k);
    if (m) {
      imports.push({ spec: m[4] as string, names: m[3] ? names(m[3]) : [], line: i + 1, kind: "reexport" });
      for (const n of m[3] ? names(m[3]) : m[2] ? [m[2]] : ["*"]) exports.add(n);
      continue;
    }
    for (const [re, kind] of [[/\brequire\s*\(\s*["']/g, "require"], [/\bimport\s*\(\s*["']/g, "dynamic"]] as const) {
      for (const r of line.matchAll(re)) {
        const rest = k.slice((r.index ?? 0) + r[0].length);
        const spec = /^([^"']+)["']/.exec(rest)?.[1];
        if (spec) imports.push({ spec, names: [], line: i + 1, kind });
      }
    }

    // ---- export lists ----
    m = /^\s*export\s*\{([^}]*)\}\s*;?\s*$/.exec(line);
    if (m) {
      for (const n of names(m[1] as string)) exports.add(n);
      continue;
    }
    m = /^\s*export\s+default\s+(?!(?:async\s+)?function\b|class\b|abstract\b)([\w$]+)\s*;?\s*$/.exec(line);
    if (m) {
      exports.add("default");
      continue;
    }
    m = /^\s*module\.exports\s*=\s*\{([^}]*)\}/.exec(line);
    if (m) for (const n of names((m[1] as string).replace(/:\s*[^,]+/g, ""))) exports.add(n);
    m = /^\s*(?:module\.)?exports\.([\w$]+)\s*=/.exec(line);
    if (m) exports.add(m[1] as string);

    // ---- declarations ----
    const exp = /^\s*export\b/.test(line);
    const def = /^\s*export\s+default\b/.test(line);
    const container = stack[stack.length - 1]?.name;
    const dm = /^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(abstract\s+)?class\s+([\w$]+)/.exec(line);
    if (dm && depth === 0) {
      push(i, dm[2] as string, "class", exp);
      if (def) exports.add("default");
      stack.push({ name: dm[2] as string, depth });
      continue;
    }
    if (ts) {
      const im = /^\s*(?:export\s+)?(?:declare\s+)?interface\s+([\w$]+)/.exec(line);
      if (im && depth === 0) {
        push(i, im[1] as string, "interface", exp);
        continue;
      }
      const tm = /^\s*(?:export\s+)?(?:declare\s+)?type\s+([\w$]+)\s*(?:<[^=]*>)?\s*=/.exec(line);
      if (tm && depth === 0) {
        push(i, tm[1] as string, "type", exp);
        continue;
      }
      const em = /^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([\w$]+)/.exec(line);
      if (em && depth === 0) {
        push(i, em[1] as string, "enum", exp);
        continue;
      }
    }
    const fm = /^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)/.exec(line);
    if (fm && depth === 0) {
      push(i, fm[1] as string, "function", exp);
      if (def) exports.add("default");
      continue;
    }
    const vm = /^\s*(?:export\s+)?(?:declare\s+)?(const|let|var)\s+([\w$]+)\s*(?::[^=]+)?=\s*(.*)$/.exec(line);
    if (vm && depth === 0) {
      const rest = vm[3] as string;
      const arrow = /^(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*(?::\s*[^=]+)?=>/.test(rest) || /^(?:async\s+)?function\b/.test(rest) || (/^(?:async\s*)?\(/.test(rest) && !/\)\s*[;,]?\s*$/.test(rest.replace(/\{.*$/, "")));
      push(i, vm[2] as string, arrow ? "function" : vm[1] === "const" ? "constant" : "variable", exp);
      continue;
    }
    // class members (one level inside a class)
    if (container && stack.length && depth === (stack[stack.length - 1] as { depth: number }).depth + 1) {
      const mm = /^\s*(?:(?:public|private|protected|static|async|readonly|override|abstract|declare)\s+)*(?:(?:get|set)\s+)?\*?\s*(#?[\w$]+)\s*(?:<[^>]*>)?\s*\(/.exec(line);
      if (mm && !NOT_METHOD.has(mm[1] as string) && !/^\s*(?:return|new|throw|await)\b/.test(line)) {
        const priv = /\bprivate\b/.test(line) || (mm[1] as string).startsWith("#");
        push(i, mm[1] as string, "method", !priv, container);
        continue;
      }
      const pm = /^\s*(?:(?:public|private|protected|static|readonly|override|declare)\s+)+([\w$#]+)\s*[?!]?\s*[:=;]/.exec(line);
      if (pm) push(i, pm[1] as string, "property", !/\bprivate\b/.test(line), container);
    }
  }
  for (const sy of symbols) if (!sy.container && exports.has(sy.name)) sy.exported = true;
  // a member is only reachable from outside when the type that holds it is
  for (const sy of symbols) if (sy.container) sy.exported = sy.exported && (symbols.find((x) => !x.container && x.name === sy.container)?.exported ?? true);
  return { language: ts ? "typescript" : "javascript", lines: original.length, symbols, imports, exports: [...exports], notes: ["Symbols and imports come from text patterns, not the TypeScript or JavaScript compiler. Dynamic or computed code is not understood."] };
}

// ---- Python --------------------------------------------------------------------------------------

export function extractPython(text: string): FileFacts {
  const original = text.split("\n");
  const code = mask(text, "python", false).split("\n");
  const keep = mask(text, "python", true).split("\n");
  const symbols: SymbolInfo[] = [];
  const imports: ImportInfo[] = [];
  const stack: { name: string; indent: number }[] = [];
  const indentOf = (s: string): number => (/^(\s*)/.exec(s) as RegExpExecArray)[1]!.replace(/\t/g, "    ").length;
  const endOf = (i: number, indent: number): number => {
    let last = i;
    for (let j = i + 1; j < code.length; j++) {
      const l = code[j] as string;
      if (l.trim() === "") continue;
      if (indentOf(l) <= indent) break;
      last = j;
    }
    return last;
  };
  let all: string[] | null = null;
  for (let i = 0; i < code.length; i++) {
    const line = code[i] as string;
    if (line.trim() === "") continue;
    const indent = indentOf(line);
    while (stack.length && (stack[stack.length - 1] as { indent: number }).indent >= indent) stack.pop();
    const container = stack[stack.length - 1]?.name;
    let m = /^\s*import\s+(.+)$/.exec(keep[i] as string);
    if (m && /^\s*import\b/.test(line)) {
      for (const part of (m[1] as string).split(",")) {
        const [spec, alias] = part.trim().split(/\s+as\s+/);
        if (spec) imports.push({ spec, names: [alias ?? (spec.split(".")[0] as string)], line: i + 1, kind: "import" });
      }
      continue;
    }
    m = /^\s*from\s+([.\w]+)\s+import\s+(.+)$/.exec(keep[i] as string);
    if (m) {
      let rest = m[2] as string;
      let j = i;
      if (rest.includes("(") && !rest.includes(")")) while (j + 1 < keep.length && !rest.includes(")")) rest += ` ${(keep[++j] as string).trim()}`;
      imports.push({ spec: m[1] as string, names: rest.replace(/[()]/g, "").split(",").map((s) => s.trim().split(/\s+as\s+/).pop() as string).filter(Boolean), line: i + 1, kind: "import" });
      continue;
    }
    m = /^\s*(async\s+)?def\s+(\w+)\s*\(/.exec(line);
    if (m) {
      const doc = /^\s*(?:"""|''')(.*?)(?:"""|''')?\s*$/.exec(keep[i + 1] ?? "")?.[1]?.trim();
      symbols.push({ name: m[2] as string, kind: container ? "method" : "function", line: i + 1, endLine: endOf(i, indent) + 1, exported: !(m[2] as string).startsWith("_") && !container, signature: (original[i] as string).trim().slice(0, 160), ...(container ? { container } : {}), ...(doc ? { doc: doc.slice(0, 200) } : {}) });
      stack.push({ name: m[2] as string, indent });
      continue;
    }
    m = /^\s*class\s+(\w+)/.exec(line);
    if (m) {
      const doc = /^\s*(?:"""|''')(.*?)(?:"""|''')?\s*$/.exec(keep[i + 1] ?? "")?.[1]?.trim();
      symbols.push({ name: m[1] as string, kind: "class", line: i + 1, endLine: endOf(i, indent) + 1, exported: !(m[1] as string).startsWith("_") && !container, signature: (original[i] as string).trim().slice(0, 160), ...(container ? { container } : {}), ...(doc ? { doc: doc.slice(0, 200) } : {}) });
      stack.push({ name: m[1] as string, indent });
      continue;
    }
    if (indent === 0) {
      m = /^([A-Za-z_]\w*)\s*(?::[^=]+)?=\s*(?!=)/.exec(line);
      if (m) {
        if (m[1] === "__all__") {
          const body = /\[([^\]]*)\]|\(([^)]*)\)/.exec(keep.slice(i, i + 20).join(" "));
          all = body ? [...(body[1] ?? body[2] ?? "").matchAll(/["']([^"']+)["']/g)].map((x) => x[1] as string) : [];
          continue;
        }
        symbols.push({ name: m[1] as string, kind: /^[A-Z][A-Z0-9_]*$/.test(m[1] as string) ? "constant" : "variable", line: i + 1, endLine: i + 1, exported: !(m[1] as string).startsWith("_"), signature: (original[i] as string).trim().slice(0, 160) });
      }
    }
  }
  const exports = all ?? symbols.filter((s) => s.exported && !s.container).map((s) => s.name);
  return { language: "python", lines: original.length, symbols, imports, exports, notes: ["Symbols come from text patterns, not the Python interpreter. Dynamically created names are not seen."] };
}
