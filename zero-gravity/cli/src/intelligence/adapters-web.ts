import { mask } from "./mask";
import type { FileFacts, ImportInfo, SymbolInfo } from "./types";

export function extractHtml(text: string): FileFacts {
  const lines = text.split("\n");
  const code = mask(text, "html", true).split("\n");
  const symbols: SymbolInfo[] = [];
  const imports: ImportInfo[] = [];
  for (let i = 0; i < code.length; i++) {
    const l = code[i] as string;
    for (const m of l.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) imports.push({ spec: m[1] as string, names: [], line: i + 1, kind: "include" });
    for (const m of l.matchAll(/<link\b[^>]*\bhref\s*=\s*["']([^"']+)["']/gi)) imports.push({ spec: m[1] as string, names: [], line: i + 1, kind: "include" });
    for (const m of l.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)) symbols.push({ name: `#${m[1]}`, kind: "selector", line: i + 1, endLine: i + 1, exported: true, signature: (lines[i] as string).trim().slice(0, 160) });
  }
  return { language: "html", lines: lines.length, symbols, imports, exports: [], notes: ["Structure only: element ids and linked files. No DOM or script analysis."] };
}

export function extractCss(text: string): FileFacts {
  const lines = text.split("\n");
  const code = mask(text, "css", true).split("\n");
  const symbols: SymbolInfo[] = [];
  const imports: ImportInfo[] = [];
  for (let i = 0; i < code.length; i++) {
    const l = code[i] as string;
    const im = /^\s*@(?:import|use|forward)\s+(?:url\()?["']?([^"');]+)/.exec(l);
    if (im) {
      imports.push({ spec: im[1] as string, names: [], line: i + 1, kind: "import" });
      continue;
    }
    const v = /^\s*(--[\w-]+)\s*:/.exec(l);
    if (v) symbols.push({ name: v[1] as string, kind: "variable", line: i + 1, endLine: i + 1, exported: true, signature: (lines[i] as string).trim().slice(0, 160) });
    const sel = /^\s*([.#][\w-]+(?:[^{}@;]*?))\s*\{/.exec(l);
    if (sel) for (const part of (sel[1] as string).split(",")) {
      const mm = /([.#][\w-]+)/.exec(part);
      if (mm) symbols.push({ name: mm[1] as string, kind: "selector", line: i + 1, endLine: i + 1, exported: true, signature: (lines[i] as string).trim().slice(0, 160) });
    }
  }
  return { language: "css", lines: lines.length, symbols, imports, exports: [], notes: ["Structure only: selectors, custom properties and imports. No cascade or specificity analysis."] };
}

export function extractJson(text: string): FileFacts {
  const lines = text.split("\n");
  const symbols: SymbolInfo[] = [];
  const notes = ["Structure only: top-level keys."];
  try {
    const v: unknown = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const key of Object.keys(v)) {
        const idx = lines.findIndex((l) => new RegExp(`^\\s{0,8}"${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"\\s*:`).test(l));
        symbols.push({ name: key, kind: "key", line: idx + 1 || 1, endLine: idx + 1 || 1, exported: true, signature: key });
      }
    }
  } catch {
    notes.push("The file is not valid JSON (it may contain comments, as tsconfig.json does); no keys were read.");
  }
  return { language: "json", lines: lines.length, symbols, imports: [], exports: [], notes };
}
