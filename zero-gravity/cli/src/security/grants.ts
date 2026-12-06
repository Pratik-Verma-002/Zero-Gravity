import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { LEVELS, type SecurityRequest } from "./types";

export type GrantScope = "exact" | "tool";

export interface Grant {
  id: string;
  level: string;
  resource: string;
  scope: GrantScope;
  key: string;
  /** What the user approved, in words (shown in `zg security grants`). */
  label: string;
  createdAt: string;
  /** null for a persistent grant (it never expires by time; the user revokes it). */
  expiresAt: string | null;
  persistent: boolean;
}

const GrantSchema = z.object({ id: z.string(), level: z.enum(LEVELS), resource: z.string(), scope: z.enum(["exact", "tool"]), key: z.string(), label: z.string().max(400), createdAt: z.string(), expiresAt: z.string().nullable(), persistent: z.boolean() });
const FileSchema = z.object({ version: z.literal(1), grants: z.array(GrantSchema).max(500) });

const sha = (s: string): string => createHash("sha256").update(s).digest("hex").slice(0, 32);

/**
 * The key that a grant must match exactly. For "exact" grants it covers the operation, the target AND the exact command or
 * URL, so an approval for `npm test` can never authorize `npm publish`, and an approval for one file never covers another.
 */
export function grantKey(r: SecurityRequest, scope: GrantScope): string {
  if (scope === "tool" && r.server && r.tool) return `${r.server}/${r.tool}`;
  return sha(`${r.level}\0${r.resource}\0${r.operation}\0${r.target}\0${r.detail ?? ""}`);
}

export interface GrantStoreOptions {
  /** The persistent grants file, or null (persistent grants are then unavailable). */
  file: string | null;
  now?: () => Date;
}

/** Session grants live in memory only. Persistent grants (optional, off by default) are saved to a private file. */
export class GrantStore {
  readonly #file: string | null;
  readonly #now: () => Date;
  readonly #session = new Map<string, Grant>();
  #persistent: Grant[] = [];
  #loaded = false;
  #n = 0;

  constructor(o: GrantStoreOptions) {
    this.#file = o.file;
    this.#now = o.now ?? (() => new Date());
  }

  async load(): Promise<string | null> {
    if (this.#loaded || !this.#file) {
      this.#loaded = true;
      return null;
    }
    this.#loaded = true;
    try {
      const text = await fs.readFile(this.#file, "utf8");
      this.#persistent = FileSchema.parse(JSON.parse(text)).grants;
      return null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      this.#persistent = [];
      return "The saved grants file could not be read, so no saved grants are in effect.";
    }
  }

  #live(g: Grant): boolean {
    return g.expiresAt === null || Date.parse(g.expiresAt) > this.#now().getTime();
  }

  list(): Grant[] {
    return [...this.#session.values(), ...this.#persistent].filter((g) => this.#live(g));
  }

  find(r: SecurityRequest): Grant | null {
    for (const g of this.list()) {
      if (g.level !== r.level || g.resource !== r.resource) continue;
      if (g.key === grantKey(r, g.scope)) return g;
    }
    return null;
  }

  async add(r: SecurityRequest, scope: GrantScope, o: { persistent: boolean; minutes: number; label: string }): Promise<Grant> {
    const g: Grant = {
      id: `g${++this.#n}${sha(String(this.#now().getTime()) + this.#n).slice(0, 4)}`,
      level: r.level,
      resource: r.resource,
      scope,
      key: grantKey(r, scope),
      label: o.label.slice(0, 300),
      createdAt: this.#now().toISOString(),
      expiresAt: o.persistent ? null : new Date(this.#now().getTime() + o.minutes * 60_000).toISOString(),
      persistent: o.persistent,
    };
    if (o.persistent) {
      this.#persistent.push(g);
      await this.#save();
    } else this.#session.set(g.id, g);
    return g;
  }

  async revoke(idOrAll: string): Promise<number> {
    let n = 0;
    if (idOrAll === "all") {
      n = this.list().length;
      this.#session.clear();
      this.#persistent = [];
      await this.#save();
      return n;
    }
    if (this.#session.delete(idOrAll)) n++;
    const before = this.#persistent.length;
    this.#persistent = this.#persistent.filter((g) => g.id !== idOrAll);
    if (this.#persistent.length !== before) {
      n++;
      await this.#save();
    }
    return n;
  }

  async #save(): Promise<void> {
    if (!this.#file) return;
    await fs.mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 });
    const tmp = `${this.#file}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify({ version: 1, grants: this.#persistent }, null, 2)}\n`, { mode: 0o600 });
    await fs.rename(tmp, this.#file);
  }
}
