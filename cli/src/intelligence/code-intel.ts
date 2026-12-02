import { promises as fsp } from "node:fs";
import path from "node:path";
import { readTextFile } from "../filesystem/file-reader";
import { PathValidator } from "../filesystem/path-validator";
import { Indexer } from "../indexing/indexer";
import { IndexStore } from "../indexing/store";
import type { IndexData, IndexedFile, IndexUpdate } from "../indexing/types";
import { retrieveContext, type RetrievedContext } from "../search/context";
import { searchFiles, searchSymbols, type FileHit, type SymbolHit } from "../search/search";
import { summarize, type ArchitectureSummary } from "./architecture";
import { buildGraph, dependentsOf, type Graph } from "./graph";
import { defaultLanguages, type LanguageRegistry } from "./languages";
import { detectFacts, type ProjectFacts } from "./project";
import { findReferences, type ReferenceResult } from "./references";
import { projectIdFor } from "../memory/memory-store";
import type { OsFamily } from "../platform/detect";
import type { AdvancedSettings, FilesystemSettings } from "../config/schema";

export interface CodeIntelOptions {
  root: string;
  dataDir: string;
  os: OsFamily;
  advanced: () => AdvancedSettings;
  filesystem: () => Pick<FilesystemSettings, "ignoredDirs" | "ignoredPatterns" | "maxFileBytes">;
  languages?: LanguageRegistry;
}

const MANIFESTS = ["package.json", "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "pnpm-workspace.yaml", "bun.lockb", "bun.lock", "tsconfig.json", "requirements.txt", "pyproject.toml", "poetry.lock", "Pipfile", "setup.py", "go.mod", "go.sum", "Cargo.toml", "Cargo.lock", "pom.xml", "build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts", "CMakeLists.txt", "Makefile", "Dockerfile", "README.md", "app/build.gradle", "app/build.gradle.kts", "app/src/main/AndroidManifest.xml"];

/**
 * One place for everything that understands the project. It reads files only through the Phase 6 reader (so protected files and
 * size limits apply), keeps the index optional, and labels every result with how it was found (index text patterns or a language server).
 */
export class CodeIntel {
  readonly root: string;
  readonly indexer: Indexer;
  readonly languages: LanguageRegistry;
  readonly validator: PathValidator;
  readonly #o: CodeIntelOptions;
  #graph: { key: string; g: Graph } | null = null;

  private constructor(o: CodeIntelOptions, v: PathValidator, store: IndexStore | null) {
    this.#o = o;
    this.root = v.root;
    this.validator = v;
    this.languages = o.languages ?? defaultLanguages;
    this.indexer = new Indexer({ validator: v, store, languages: this.languages, maxFiles: o.advanced().indexing.maxFiles, maxFileBytes: Math.min(o.advanced().indexing.maxFileBytes, o.filesystem().maxFileBytes), ignoredDirs: o.filesystem().ignoredDirs, ignoredPatterns: o.filesystem().ignoredPatterns });
  }

  static async open(o: CodeIntelOptions): Promise<CodeIntel> {
    const v = await PathValidator.create(o.root);
    const pid = await projectIdFor(v.root, o.os);
    return new CodeIntel(o, v, new IndexStore(o.dataDir, pid.id));
  }

  get settings(): AdvancedSettings {
    return this.#o.advanced();
  }

  /** Text of a project file through the safe reader, or null (sensitive, binary, too large, missing). */
  readonly read = async (rel: string): Promise<string | null> => {
    try {
      return (await readTextFile(this.validator, rel, { maxBytes: Math.min(this.#o.advanced().indexing.maxFileBytes, this.#o.filesystem().maxFileBytes) })).content;
    } catch {
      return null;
    }
  };

  async index(o: { persist: boolean; rebuild?: boolean; signal?: AbortSignal; onProgress?: (d: number, t: number) => void }): Promise<IndexUpdate> {
    this.#graph = null;
    return this.indexer.update(o);
  }

  /** The index to answer questions with: the stored one, or one built in memory just now (never written without being asked). */
  async data(signal?: AbortSignal): Promise<IndexData> {
    return this.indexer.ensure(signal);
  }

  async graph(signal?: AbortSignal): Promise<Graph> {
    const d = await this.data(signal);
    if (!this.#graph || this.#graph.key !== d.updatedAt) this.#graph = { key: d.updatedAt, g: buildGraph(d) };
    return this.#graph.g;
  }

  async file(rel: string): Promise<IndexedFile | null> {
    const d = await this.data();
    return d.files[rel.replace(/\\/g, "/").replace(/^\.\//, "")] ?? null;
  }

  /** Non-source project files that matter for detection (manifests, lockfiles), by name, at the root and one level down. */
  async manifestFiles(): Promise<string[]> {
    const out: string[] = [];
    for (const m of MANIFESTS) {
      try {
        await fsp.lstat(path.join(this.root, ...m.split("/")));
        out.push(m);
      } catch {
        /* absent */
      }
    }
    return out;
  }

  async facts(signal?: AbortSignal): Promise<ProjectFacts> {
    return detectFacts(await this.data(signal), await this.graph(signal), this.read, await this.manifestFiles());
  }

  async architecture(signal?: AbortSignal): Promise<ArchitectureSummary> {
    return summarize(await this.data(signal), await this.graph(signal), await this.facts(signal));
  }

  async search(query: string, o: { limit?: number; includeTests?: boolean; under?: string } = {}): Promise<FileHit[]> {
    return searchFiles(await this.data(), query, o);
  }

  async symbols(name: string, o: { kind?: string; limit?: number } = {}): Promise<SymbolHit[]> {
    return searchSymbols(await this.data(), name, o);
  }

  async references(name: string, o: { signal?: AbortSignal; maxResults?: number } = {}): Promise<ReferenceResult> {
    return findReferences(await this.data(o.signal), this.languages, this.read, name, o);
  }

  async impact(rel: string): Promise<{ path: string; depth: number }[]> {
    return dependentsOf(await this.graph(), rel);
  }

  async context(query: string, o: { budgetChars?: number; include?: string[]; signal?: AbortSignal } = {}): Promise<RetrievedContext> {
    return retrieveContext(await this.data(o.signal), this.read, query, { budgetChars: o.budgetChars ?? this.#o.advanced().indexing.contextChars, ...(o.include ? { include: o.include } : {}), ...(o.signal ? { signal: o.signal } : {}) });
  }
}
