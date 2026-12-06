import { ExtensionError } from "./errors";

/**
 * A deliberately small YAML subset for extension manifests (no dependency, no surprises):
 * mappings, block lists, inline lists `[a, b]`, `{}` and `[]`, quoted or plain scalars, `|` and `>` block text and `#` comments.
 * Refused on purpose: anchors, aliases, tags, merge keys, flow mappings with content, tabs, duplicate keys, multiple documents.
 */
export const YAML_MAX_BYTES = 64 * 1024;
const MAX_DEPTH = 8;
const BAD_KEYS = new Set(["__proto__", "constructor", "prototype"]);

interface Line {
  indent: number;
  text: string;
  no: number;
}

const fail = (no: number, msg: string): never => {
  throw new ExtensionError("invalid-yaml", `Line ${no}: ${msg}`, "zg reads a small YAML subset; JSON files (skill.json, agent.json) are accepted too.");
};

function stripComment(s: string): string {
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      if (c === "\\" && q === '"') i++;
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:[,\-{]/.test(s[i - 1]!)) q = c;
    } else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]!))) return s.slice(0, i);
  }
  return s;
}

function scalar(raw: string, no: number): unknown {
  const t = raw.trim();
  if (t === "" || t === "~" || t === "null") return null;
  if (t === "true") return true;
  if (t === "false") return false;
  if (/^-?\d+$/.test(t)) return Number(t);
  if (/^-?\d+\.\d+$/.test(t)) return Number(t);
  if (t.startsWith('"')) {
    if (!t.endsWith('"') || t.length < 2) return fail(no, "unterminated double-quoted text");
    try {
      return JSON.parse(t) as string;
    } catch {
      return fail(no, "invalid escape in quoted text");
    }
  }
  if (t.startsWith("'")) {
    if (!t.endsWith("'") || t.length < 2) return fail(no, "unterminated single-quoted text");
    return t.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[&*!]/.test(t)) return fail(no, "anchors, aliases and tags are not supported");
  if (t.startsWith("{")) return t === "{}" ? {} : fail(no, "inline mappings with content are not supported; use an indented block");
  if (t.startsWith("[")) {
    if (!t.endsWith("]")) return fail(no, "unterminated inline list");
    const inner = t.slice(1, -1).trim();
    if (inner === "") return [];
    return splitInline(inner, no).map((p) => scalar(p, no));
  }
  if (t === "|" || t === ">" || /^[|>][+-]?$/.test(t)) return fail(no, "block text is only allowed as the value of a key");
  return t;
}

function splitInline(s: string, no: number): string[] {
  const out: string[] = [];
  let cur = "";
  let q: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (q) {
      cur += c;
      if (c === "\\" && q === '"') cur += s[++i] ?? "";
      else if (c === q) q = null;
    } else if (c === '"' || c === "'") {
      q = c;
      cur += c;
    } else if (c === "[" || c === "{") return fail(no, "nested inline collections are not supported");
    else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  if (q) return fail(no, "unterminated quote in inline list");
  out.push(cur);
  return out;
}

function splitKey(text: string, no: number): { key: string; rest: string } | null {
  let m = /^"((?:[^"\\]|\\.)*)"\s*:(?:\s+(.*))?$/.exec(text);
  if (m) return { key: JSON.parse(`"${m[1]}"`) as string, rest: m[2] ?? "" };
  m = /^'([^']*)'\s*:(?:\s+(.*))?$/.exec(text);
  if (m) return { key: m[1]!, rest: m[2] ?? "" };
  m = /^([A-Za-z0-9_][A-Za-z0-9_.\-/ ]*?)\s*:(?:\s+(.*))?$/.exec(text);
  if (!m) return null;
  const key = m[1]!.trim();
  if (BAD_KEYS.has(key)) return fail(no, `the key "${key}" is not allowed`);
  return { key, rest: m[2] ?? "" };
}

export function parseYaml(source: string): unknown {
  if (Buffer.byteLength(source, "utf8") > YAML_MAX_BYTES) throw new ExtensionError("too-large", `The file is larger than ${YAML_MAX_BYTES / 1024} KB.`);
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
  const raw = source.replace(/\r\n?/g, "\n").split("\n");
  const lines: Line[] = [];
  let sawDoc = false;
  raw.forEach((l, i) => {
    const no = i + 1;
    if (/^---\s*$/.test(l)) {
      if (sawDoc || lines.length > 0) fail(no, "multiple documents are not supported");
      sawDoc = true;
      return;
    }
    if (/^\.\.\.\s*$/.test(l)) return;
    if (/\t/.test(l.match(/^\s*/)![0])) fail(no, "tabs are not allowed for indentation");
    lines.push({ indent: l.match(/^ */)![0].length, text: l, no });
  });
  const kept = lines.map((l) => ({ ...l, body: stripComment(l.text).trimEnd() }));
  let pos = 0;
  const peek = (): (typeof kept)[number] | undefined => {
    while (pos < kept.length && kept[pos]!.body.trim() === "") {
      if (kept[pos]!.text.trim() !== "" && !kept[pos]!.text.trim().startsWith("#")) break;
      pos++;
    }
    return kept[pos];
  };

  function blockText(parentIndent: number, style: string): string {
    const rows: string[] = [];
    let blockIndent = -1;
    while (pos < lines.length) {
      const l = lines[pos]!;
      if (l.text.trim() === "") {
        rows.push("");
        pos++;
        continue;
      }
      if (l.indent <= parentIndent) break;
      if (blockIndent < 0) blockIndent = l.indent;
      if (l.indent < blockIndent) break;
      rows.push(l.text.slice(blockIndent));
      pos++;
    }
    while (rows.length && rows[rows.length - 1] === "") rows.pop();
    const folded = style.startsWith(">") ? rows.join("\n").replace(/([^\n])\n(?=[^\n])/g, "$1 ") : rows.join("\n");
    return style.endsWith("-") ? folded : `${folded}\n`;
  }

  function parseValue(rest: string, indent: number, no: number, depth: number): unknown {
    const t = stripComment(rest).trim();
    if (/^[|>][+-]?$/.test(t)) return blockText(indent, t);
    if (t !== "") return scalar(t, no);
    const next = peek();
    if (!next || next.indent <= indent) {
      // a list may sit at the same indent as its key
      if (next && next.indent === indent && /^\s*-(\s|$)/.test(next.body)) return parseList(indent, depth + 1);
      return null;
    }
    return parseNode(next.indent, depth + 1);
  }

  function parseNode(indent: number, depth: number): unknown {
    if (depth > MAX_DEPTH) return fail(peek()?.no ?? 0, "nesting is too deep");
    const l = peek();
    if (!l) return null;
    return /^\s*-(\s|$)/.test(l.body) ? parseList(indent, depth) : parseMap(indent, depth);
  }

  function parseList(indent: number, depth: number): unknown[] {
    const out: unknown[] = [];
    for (let l = peek(); l && l.indent === indent && /^\s*-(\s|$)/.test(l.body); l = peek()) {
      const after = l.body.trim().slice(1).trim();
      pos++;
      if (after === "") {
        const next = peek();
        out.push(next && next.indent > indent ? parseNode(next.indent, depth + 1) : null);
        continue;
      }
      const kv = splitKey(after, l.no);
      if (kv && !after.startsWith('"[') && !/^[[{"']/.test(after.slice(0, 1)) || (kv && /^["']/.test(after))) {
        // a mapping item: its first key sits on the dash line; further keys are indented to the same column
        const col = indent + (l.body.length - l.body.trimStart().length - indent) + 2;
        const obj: Record<string, unknown> = {};
        obj[kv!.key] = parseValue(kv!.rest, col, l.no, depth + 1);
        const next = peek();
        if (next && next.indent >= col && !/^\s*-(\s|$)/.test(next.body)) Object.assign(obj, parseMap(next.indent, depth + 1, obj));
        out.push(obj);
      } else out.push(scalar(after, l.no));
    }
    const l = peek();
    if (l && l.indent > indent) fail(l.no, "unexpected indentation");
    return out;
  }

  function parseMap(indent: number, depth: number, into: Record<string, unknown> = {}): Record<string, unknown> {
    for (let l = peek(); l && l.indent === indent && !/^\s*-(\s|$)/.test(l.body); l = peek()) {
      const kv = splitKey(l.body.trim(), l.no);
      if (!kv) return fail(l.no, "expected 'key: value'");
      if (Object.prototype.hasOwnProperty.call(into, kv.key)) return fail(l.no, `the key "${kv.key}" appears twice`);
      pos++;
      into[kv.key] = parseValue(kv.rest, indent, l.no, depth);
    }
    const l = peek();
    if (l && l.indent > indent) fail(l.no, "unexpected indentation");
    return into;
  }

  const first = peek();
  if (!first) return null;
  if (first.indent !== 0) fail(first.no, "the document must start at the left margin");
  const value = parseNode(0, 0);
  const rest = peek();
  if (rest) fail(rest.no, "unexpected content");
  return value;
}

/** Write plain data in the same subset (round-trips through parseYaml). Strings are double-quoted JSON unless they are multi-line. */
export function stringifyYaml(value: unknown, indent = 0): string {
  const pad = " ".repeat(indent);
  const scalar = (v: unknown): string => (typeof v === "string" ? JSON.stringify(v) : v === null || v === undefined ? "null" : String(v));
  if (Array.isArray(value)) {
    if (value.length === 0) return `${pad}[]\n`;
    return value
      .map((v) => (typeof v === "object" && v !== null ? `${pad}-\n${stringifyYaml(v, indent + 2)}` : `${pad}- ${scalar(v)}\n`))
      .join("");
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return `${pad}{}\n`;
    return entries
      .map(([k, v]) => {
        const key = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(k) ? k : JSON.stringify(k);
        if (typeof v === "string" && v.includes("\n")) return `${pad}${key}: |\n${v.replace(/\n$/, "").split("\n").map((l) => (l === "" ? "" : `${pad}  ${l}`)).join("\n")}\n`;
        if (Array.isArray(v)) return v.length === 0 ? `${pad}${key}: []\n` : `${pad}${key}:\n${stringifyYaml(v, indent + 2)}`;
        if (typeof v === "object" && v !== null) return Object.keys(v).length === 0 ? `${pad}${key}: {}\n` : `${pad}${key}:\n${stringifyYaml(v, indent + 2)}`;
        return `${pad}${key}: ${scalar(v)}\n`;
      })
      .join("");
  }
  return `${pad}${scalar(value)}\n`;
}
