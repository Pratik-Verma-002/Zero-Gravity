import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { AdvancedSettings } from "../config/schema";
import type { CodeIntel } from "../intelligence/code-intel";
import { resolveExecutable } from "../execution/executable-resolver";
import { KNOWN_SERVERS } from "./catalog";
import { LspConnection } from "./lsp-process";
import { LspUnavailable, type LspDiagnostic, type LspFileEdit, type LspLocation, type LspServerSpec, type LspSymbol } from "./types";

export type Method = "semantic (language server)" | "textual (index, not a language server)";

export interface Answer<T> {
  method: Method;
  server: string | null;
  items: T;
  /** Why the fallback was used, or a limit of the result. Always shown with the result. */
  note: string | null;
}

export interface ServerStatus {
  language: string;
  server: string | null;
  command: string | null;
  source: LspServerSpec["source"] | null;
  available: boolean;
  resolvedPath: string | null;
  installHint: string | null;
  running: boolean;
}

export interface LspManagerOptions {
  intel: CodeIntel;
  env: Readonly<Record<string, string | undefined>>;
  windows: boolean;
  settings: () => AdvancedSettings;
}

const SEVERITY = ["error", "error", "warning", "information", "hint"] as const;
const KINDS = ["", "file", "module", "namespace", "package", "class", "method", "property", "field", "constructor", "enum", "interface", "function", "variable", "constant", "string", "number", "boolean", "array", "object", "key", "null", "enum member", "struct", "event", "operator", "type parameter"];
const LANG_ID: Record<string, string> = { typescript: "typescript", javascript: "javascript", python: "python", java: "java", kotlin: "kotlin", c: "c", cpp: "cpp", go: "go", rust: "rust", html: "html", css: "css", json: "json" };

// A language server answers with arbitrary JSON; every field is read defensively where it is used.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = Record<string, any>;

export class LspManager {
  readonly #o: LspManagerOptions;
  readonly #conns = new Map<string, Promise<LspConnection>>();
  readonly #diags = new Map<string, LspDiagnostic[]>();
  readonly #opened = new Set<string>();

  constructor(o: LspManagerOptions) {
    this.#o = o;
  }

  get enabled(): boolean {
    return this.#o.settings().lsp.enabled;
  }

  /** The server entries for a language: your configuration first, then well-known names. */
  specsFor(lang: string): LspServerSpec[] {
    const out: LspServerSpec[] = [];
    const cfg = this.#o.settings().lsp.servers[lang];
    if (cfg) out.push({ languages: [lang], name: `configured (${cfg.command})`, command: cfg.command, args: cfg.args, source: "configured", installHint: null });
    for (const k of KNOWN_SERVERS) if (k.languages.includes(lang)) out.push(k);
    return out;
  }

  async #resolve(spec: LspServerSpec): Promise<string | null> {
    try {
      const r = await resolveExecutable({ program: spec.command, cwdAbs: this.#o.intel.root, root: this.#o.intel.root, env: this.#o.env, windows: this.#o.windows });
      return r.cmdScript ? null : r.file;
    } catch {
      return null;
    }
  }

  async serverFor(lang: string): Promise<{ spec: LspServerSpec; file: string } | null> {
    for (const s of this.specsFor(lang)) {
      const file = await this.#resolve(s);
      if (file) return { spec: s, file };
    }
    return null;
  }

  /** What is installed, per language found in this project. Starts nothing. */
  async status(languages: string[]): Promise<ServerStatus[]> {
    const rows: ServerStatus[] = [];
    for (const language of languages) {
      const specs = this.specsFor(language);
      if (specs.length === 0) {
        rows.push({ language, server: null, command: null, source: null, available: false, resolvedPath: null, installHint: null, running: false });
        continue;
      }
      const found = await this.serverFor(language);
      const spec = found?.spec ?? specs[0]!;
      rows.push({ language, server: spec.name, command: spec.command, source: found ? (spec.source === "known" ? "detected" : spec.source) : spec.source, available: found !== null, resolvedPath: found?.file ?? null, installHint: found ? null : spec.installHint, running: this.#conns.has(`${found?.spec.command ?? ""}`) });
    }
    return rows;
  }

  async #connect(lang: string, signal?: AbortSignal): Promise<{ conn: LspConnection; name: string }> {
    if (!this.enabled) throw new LspUnavailable("disabled", "Language servers are turned off.", "Turn them on with: zg config set advanced.lsp.enabled true");
    const found = await this.serverFor(lang);
    if (!found) {
      const s = this.specsFor(lang)[0];
      throw new LspUnavailable("no-server", `No language server was found for ${lang}.`, s?.installHint ? `Install one yourself (zg never installs it): ${s.installHint}` : "Set one with: zg lsp configure <language> <command> [args...]");
    }
    const key = `${found.spec.command}\u0000${found.spec.args.join(" ")}`;
    let p = this.#conns.get(key);
    if (!p) {
      p = this.#init(found.file, found.spec, signal);
      this.#conns.set(key, p);
      p.catch(() => this.#conns.delete(key));
    }
    const conn = await p;
    if (!conn.alive) {
      this.#conns.delete(key);
      throw new LspUnavailable("start-failed", "The language server is no longer running.");
    }
    return { conn, name: found.spec.name };
  }

  async #init(file: string, spec: LspServerSpec, signal?: AbortSignal): Promise<LspConnection> {
    const s = this.#o.settings().lsp;
    const conn = LspConnection.start(file, spec.args, this.#o.intel.root, this.#o.env);
    conn.on("textDocument/publishDiagnostics", (params) => {
      const p = params as J;
      const abs = safeFromUri(String(p["uri"] ?? ""));
      const rel = abs ? this.#rel(abs) : null;
      if (!rel) return;
      this.#diags.set(
        rel,
        ((p["diagnostics"] ?? []) as J[]).map((d) => ({ path: rel, line: (d["range"]?.start?.line ?? 0) + 1, column: (d["range"]?.start?.character ?? 0) + 1, severity: SEVERITY[d["severity"] ?? 1] ?? "error", message: String(d["message"] ?? "").slice(0, 500), code: d["code"] === undefined ? null : String(d["code"]), source: d["source"] ? String(d["source"]) : null })),
      );
    });
    try {
      await conn.request("initialize", { processId: process.pid, rootUri: pathToFileURL(this.#o.intel.root).href, workspaceFolders: [{ uri: pathToFileURL(this.#o.intel.root).href, name: path.basename(this.#o.intel.root) }], capabilities: { textDocument: { publishDiagnostics: {}, hover: { contentFormat: ["plaintext", "markdown"] }, definition: {}, references: {}, documentSymbol: { hierarchicalDocumentSymbolSupport: false }, completion: { completionItem: { snippetSupport: false } }, rename: { prepareSupport: true } }, workspace: { symbol: {}, workspaceFolders: true } } }, s.startTimeoutSeconds * 1000, signal);
      conn.notify("initialized", {});
    } catch (e) {
      await conn.stop();
      throw e instanceof LspUnavailable ? e : new LspUnavailable("start-failed", String((e as Error).message));
    }
    return conn;
  }

  #rel(abs: string): string | null {
    const r = path.relative(this.#o.intel.root, abs).split(path.sep).join("/");
    return r === "" || r.startsWith("..") || path.isAbsolute(r) ? null : r;
  }

  #abs(rel: string): string {
    const abs = path.resolve(this.#o.intel.root, rel);
    if (this.#rel(abs) === null) throw new LspUnavailable("outside-project", `${rel} is outside the project.`);
    return abs;
  }

  async #open(conn: LspConnection, rel: string, lang: string): Promise<string> {
    const uri = pathToFileURL(this.#abs(rel)).href;
    if (!this.#opened.has(uri)) {
      const text = await this.#o.intel.read(rel);
      if (text === null) throw new LspUnavailable("unsupported", `${rel} cannot be read (protected, binary, too large or missing).`);
      conn.notify("textDocument/didOpen", { textDocument: { uri, languageId: LANG_ID[lang] ?? lang, version: 1, text } });
      this.#opened.add(uri);
    }
    return uri;
  }

  async #lang(rel: string): Promise<string> {
    const a = this.#o.intel.languages.detect(rel);
    if (!a) throw new LspUnavailable("unsupported", `zg does not know the language of ${rel}.`);
    return a.id;
  }

  /** Runs `semantic`; when a server is not usable, runs `fallback` and says why. Never reports a fallback as semantic. */
  async #either<T>(rel: string, semantic: (conn: LspConnection, uri: string, name: string) => Promise<T>, fallback: () => Promise<T>, signal?: AbortSignal): Promise<Answer<T>> {
    let lang: string;
    try {
      lang = await this.#lang(rel);
      const { conn, name } = await this.#connect(lang, signal);
      const uri = await this.#open(conn, rel, lang);
      return { method: "semantic (language server)", server: name, items: await semantic(conn, uri, name), note: null };
    } catch (e) {
      if (!(e instanceof LspUnavailable) || e.reason === "cancelled" || e.reason === "outside-project") throw e;
      return { method: "textual (index, not a language server)", server: null, items: await fallback(), note: `${e.message}${e.hint ? ` ${e.hint}` : ""} Showing index results instead; they are text patterns, not a compiler's answer.` };
    }
  }

  #t(): number {
    return this.#o.settings().lsp.requestTimeoutSeconds * 1000;
  }

  async #wordAt(rel: string, line: number, column: number): Promise<string | null> {
    const text = await this.#o.intel.read(rel);
    const l = text?.split(/\r?\n/)[line - 1];
    if (l === undefined) return null;
    const re = /[A-Za-z_$][A-Za-z0-9_$]*/g;
    for (let m = re.exec(l); m; m = re.exec(l)) if (column - 1 >= m.index && column - 1 <= m.index + m[0].length) return m[0];
    return null;
  }

  #locs(res: unknown): LspLocation[] {
    const arr = (Array.isArray(res) ? res : res ? [res] : []) as J[];
    const out: LspLocation[] = [];
    for (const r of arr) {
      const uri = String(r["uri"] ?? r["targetUri"] ?? "");
      const range = r["range"] ?? r["targetSelectionRange"] ?? r["targetRange"];
      const abs = safeFromUri(uri);
      const rel = abs ? this.#rel(abs) : null;
      if (!rel || !range) continue;
      out.push({ path: rel, line: range.start.line + 1, column: range.start.character + 1, endLine: range.end.line + 1, endColumn: range.end.character + 1 });
    }
    return out;
  }

  async definition(rel: string, line: number, column: number, signal?: AbortSignal): Promise<Answer<LspLocation[]>> {
    return this.#either(
      rel,
      async (c, uri) => this.#locs(await c.request("textDocument/definition", { textDocument: { uri }, position: { line: line - 1, character: column - 1 } }, this.#t(), signal)),
      async () => {
        const w = await this.#wordAt(rel, line, column);
        return w ? (await this.#o.intel.symbols(w, { limit: 20 })).filter((h) => h.symbol.name === w).map((h) => ({ path: h.path, line: h.symbol.line, column: 1, endLine: h.symbol.endLine, endColumn: 1 })) : [];
      },
      signal,
    );
  }

  async references(rel: string, line: number, column: number, signal?: AbortSignal): Promise<Answer<LspLocation[]>> {
    return this.#either(
      rel,
      async (c, uri) => this.#locs(await c.request("textDocument/references", { textDocument: { uri }, position: { line: line - 1, character: column - 1 }, context: { includeDeclaration: true } }, this.#t(), signal)),
      async () => {
        const w = await this.#wordAt(rel, line, column);
        if (!w) return [];
        const r = await this.#o.intel.references(w, signal ? { signal } : {});
        return r.references.map((x) => ({ path: x.path, line: x.line, column: x.column, endLine: x.line, endColumn: x.column + w.length }));
      },
      signal,
    );
  }

  async hover(rel: string, line: number, column: number, signal?: AbortSignal): Promise<Answer<string | null>> {
    return this.#either(
      rel,
      async (c, uri) => {
        const r = (await c.request("textDocument/hover", { textDocument: { uri }, position: { line: line - 1, character: column - 1 } }, this.#t(), signal)) as J | null;
        const cts = r?.["contents"];
        const text = typeof cts === "string" ? cts : Array.isArray(cts) ? cts.map((x: J | string) => (typeof x === "string" ? x : x["value"])).join("\n") : (cts?.["value"] ?? null);
        return text ? String(text).slice(0, 2000) : null;
      },
      async () => {
        const w = await this.#wordAt(rel, line, column);
        const h = w ? (await this.#o.intel.symbols(w, { limit: 5 })).find((x) => x.symbol.name === w) : undefined;
        return h ? `${h.symbol.signature}  (${h.path}:${h.symbol.line})${h.symbol.doc ? `\n${h.symbol.doc}` : ""}` : null;
      },
      signal,
    );
  }

  async documentSymbols(rel: string, signal?: AbortSignal): Promise<Answer<LspSymbol[]>> {
    return this.#either(
      rel,
      async (c, uri) => {
        const res = ((await c.request("textDocument/documentSymbol", { textDocument: { uri } }, this.#t(), signal)) ?? []) as J[];
        const out: LspSymbol[] = [];
        const walk = (s: J, container?: string): void => {
          const r = s["range"] ?? s["location"]?.range;
          if (!r) return;
          out.push({ name: String(s["name"]), kind: KINDS[s["kind"]] ?? "symbol", line: r.start.line + 1, endLine: r.end.line + 1, ...(container ? { container } : {}) });
          for (const ch of (s["children"] ?? []) as J[]) walk(ch, String(s["name"]));
        };
        for (const s of res) walk(s);
        return out;
      },
      async (): Promise<LspSymbol[]> => ((await this.#o.intel.file(rel))?.symbols ?? []).map((s) => ({ name: s.name, kind: s.kind as string, line: s.line, endLine: s.endLine, ...(s.container ? { container: s.container } : {}) })),
      signal,
    );
  }

  async workspaceSymbols(query: string, language: string, signal?: AbortSignal): Promise<Answer<LspSymbol[]>> {
    const fallback = async (): Promise<LspSymbol[]> => (await this.#o.intel.symbols(query, { limit: 50 })).map((h) => ({ name: h.symbol.name, kind: h.symbol.kind, line: h.symbol.line, endLine: h.symbol.endLine, path: h.path }));
    try {
      const { conn, name } = await this.#connect(language, signal);
      const res = ((await conn.request("workspace/symbol", { query }, this.#t(), signal)) ?? []) as J[];
      const items: LspSymbol[] = [];
      for (const s of res.slice(0, 100)) {
        const abs = safeFromUri(String(s["location"]?.uri ?? ""));
        const rel = abs ? this.#rel(abs) : null;
        if (rel) items.push({ name: String(s["name"]), kind: KINDS[s["kind"]] ?? "symbol", line: (s["location"]?.range?.start?.line ?? 0) + 1, endLine: (s["location"]?.range?.end?.line ?? 0) + 1, path: rel });
      }
      return { method: "semantic (language server)", server: name, items, note: null };
    } catch (e) {
      if (!(e instanceof LspUnavailable) || e.reason === "cancelled") throw e;
      return { method: "textual (index, not a language server)", server: null, items: await fallback(), note: `${e.message}${e.hint ? ` ${e.hint}` : ""} Showing index results instead.` };
    }
  }

  async completion(rel: string, line: number, column: number, signal?: AbortSignal): Promise<Answer<string[]>> {
    return this.#either(
      rel,
      async (c, uri) => {
        const r = (await c.request("textDocument/completion", { textDocument: { uri }, position: { line: line - 1, character: column - 1 } }, this.#t(), signal)) as J | J[] | null;
        const list = (Array.isArray(r) ? r : (r?.["items"] ?? [])) as J[];
        return list.slice(0, 50).map((i) => String(i["label"]));
      },
      async () => {
        const text = await this.#o.intel.read(rel);
        const l = text?.split(/\r?\n/)[line - 1] ?? "";
        const prefix = /[A-Za-z_$][A-Za-z0-9_$]*$/.exec(l.slice(0, column - 1))?.[0] ?? "";
        return prefix ? [...new Set((await this.#o.intel.symbols(prefix, { limit: 40 })).filter((h) => h.symbol.name.startsWith(prefix)).map((h) => h.symbol.name))] : [];
      },
      signal,
    );
  }

  /** Diagnostics a server publishes for a file. Index fallback has none: zg does not compile code, and says so. */
  async diagnostics(rel: string, signal?: AbortSignal): Promise<Answer<LspDiagnostic[]>> {
    return this.#either(
      rel,
      async (c) => {
        const deadline = Date.now() + Math.min(this.#t(), 5000);
        while (!this.#diags.has(rel) && Date.now() < deadline) {
          if (signal?.aborted) throw new LspUnavailable("cancelled", "Cancelled.");
          await new Promise((r) => setTimeout(r, 50));
        }
        void c;
        return this.#diags.get(rel) ?? [];
      },
      async () => [],
      signal,
    );
  }

  /**
   * Prepares a rename and returns the edits it would make, WITHOUT applying anything. With a server the edits are the server's;
   * without one they are every textual mention of the name (flagged as such) so the caller can show a preview and warn.
   */
  async renamePreview(rel: string, line: number, column: number, newName: string, signal?: AbortSignal): Promise<Answer<LspFileEdit[]>> {
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(newName)) throw new LspUnavailable("unsupported", "The new name must be a plain identifier (letters, digits, _ and $).");
    return this.#either(
      rel,
      async (c, uri) => {
        const pos = { line: line - 1, character: column - 1 };
        const prep = await c.request("textDocument/prepareRename", { textDocument: { uri }, position: pos }, this.#t(), signal).catch(() => undefined);
        if (prep === null) throw new LspUnavailable("unsupported", "The language server says this position cannot be renamed.");
        const we = (await c.request("textDocument/rename", { textDocument: { uri }, position: pos, newName }, this.#t(), signal)) as J | null;
        const files: LspFileEdit[] = [];
        const add = (u: string, edits: J[]): void => {
          const abs = safeFromUri(u);
          const r = abs ? this.#rel(abs) : null;
          if (r) files.push({ path: r, edits: edits.map((e) => ({ line: e["range"].start.line + 1, column: e["range"].start.character + 1, endLine: e["range"].end.line + 1, endColumn: e["range"].end.character + 1, newText: String(e["newText"]) })) });
        };
        for (const [u, edits] of Object.entries((we?.["changes"] ?? {}) as Record<string, J[]>)) add(u, edits);
        for (const dc of (we?.["documentChanges"] ?? []) as J[]) if (dc["textDocument"]) add(String(dc["textDocument"].uri), dc["edits"] ?? []);
        return files;
      },
      async () => {
        const w = await this.#wordAt(rel, line, column);
        if (!w) return [];
        const r = await this.#o.intel.references(w, signal ? { signal } : {});
        const by = new Map<string, LspFileEdit>();
        for (const x of r.references) {
          const f = by.get(x.path) ?? { path: x.path, edits: [] };
          f.edits.push({ line: x.line, column: x.column, endLine: x.line, endColumn: x.column + w.length, newText: newName });
          by.set(x.path, f);
        }
        return [...by.values()];
      },
      signal,
    );
  }

  /** Stops every server this manager started. Call when zg is done with them. */
  async stopAll(): Promise<void> {
    const all = [...this.#conns.values()];
    this.#conns.clear();
    this.#opened.clear();
    await Promise.all(all.map((p) => p.then((c) => c.stop()).catch(() => undefined)));
  }
}

function safeFromUri(uri: string): string | null {
  try {
    return uri.startsWith("file:") ? fileURLToPath(uri) : null;
  } catch {
    return null;
  }
}
