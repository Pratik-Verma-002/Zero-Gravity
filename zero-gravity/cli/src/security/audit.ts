import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { redactSecrets } from "../utils/redact";

export type AuditStatus = "denied" | "needs-approval" | "allowed" | "approved" | "completed" | "failed" | "info";

export interface AuditRecord {
  seq: number;
  ts: string;
  /** The decision id; the records of one operation share it. */
  id: string;
  status: AuditStatus;
  operation: string;
  level: string;
  resource: string;
  target: string;
  component: string;
  actor: string;
  rule: string;
  risk: string;
  session: string;
  task?: string;
  note?: string;
  /** Hash chain: sha256 of the previous record's hash plus this record's content. Detects edits and deletions in the middle. */
  prev: string;
  hash: string;
}

export type NewAuditRecord = Omit<AuditRecord, "seq" | "ts" | "prev" | "hash">;

export interface AuditSettings {
  enabled: boolean;
  retentionDays: number;
  maxBytes: number;
}

export interface AuditOptions {
  /** The JSONL file, or null for an in-memory log (tests, or when the data folder cannot be written). */
  file: string | null;
  settings: () => AuditSettings;
  now?: () => Date;
}

const GENESIS = "0".repeat(64);
const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Record text is redacted and bounded: audit must never become a place secrets or file contents leak to. */
// eslint-disable-next-line no-control-regex -- control characters are matched on purpose (sanitising untrusted text)
const clean = (s: string, n: number): string => clip(redactSecrets(s).replace(/[\u0000-\u001f\u007f]+/g, " "), n);

function hashOf(prev: string, r: Omit<AuditRecord, "hash">): string {
  return createHash("sha256").update(prev).update(JSON.stringify(r)).digest("hex");
}

export interface AuditFilter {
  limit?: number;
  status?: AuditStatus;
  since?: Date;
  level?: string;
  resource?: string;
}

export interface VerifyResult {
  ok: boolean;
  records: number;
  /** The first record whose chain does not match, when not ok. */
  brokenAt?: number;
  problem?: string;
}

/**
 * Append-only, structured audit log. Only the SecurityEngine holds the writer; plugins, agents and skills are never given
 * it. The hash chain makes edits or deletions in the middle of the file detectable ("tamper-evident"); it does not stop a
 * person who owns the file from deleting it or its tail, and the documentation says so.
 */
export class AuditLog {
  readonly #file: string | null;
  readonly #settings: () => AuditSettings;
  readonly #now: () => Date;
  #mem: AuditRecord[] = [];
  #seq = 0;
  #last = GENESIS;
  #ready: Promise<void> | null = null;
  #queue: Promise<void> = Promise.resolve();
  #failed: string | null = null;

  constructor(o: AuditOptions) {
    this.#file = o.file;
    this.#settings = o.settings;
    this.#now = o.now ?? (() => new Date());
  }

  get file(): string | null {
    return this.#file;
  }
  /** Non-null when the log file could not be written (the problem is shown by `zg security doctor`). */
  get writeProblem(): string | null {
    return this.#failed;
  }

  async #init(): Promise<void> {
    if (!this.#file) return;
    try {
      await fs.mkdir(path.dirname(this.#file), { recursive: true, mode: 0o700 });
      const text = await fs.readFile(this.#file, "utf8").catch(() => "");
      const lines = text.split("\n").filter(Boolean);
      const lastLine = lines[lines.length - 1];
      if (lastLine) {
        const r = JSON.parse(lastLine) as AuditRecord;
        this.#seq = r.seq;
        this.#last = r.hash;
      }
    } catch (err) {
      this.#failed = err instanceof Error ? err.message : "audit log unavailable";
    }
  }

  /** Queue a record. Resolves after it is written (or kept in memory). Never throws: a broken log must not become a bypass or a crash. */
  append(rec: NewAuditRecord): Promise<void> {
    const s = this.#settings();
    if (!s.enabled) return Promise.resolve();
    this.#queue = this.#queue.then(async () => {
      this.#ready ??= this.#init();
      await this.#ready;
      const base = {
        seq: ++this.#seq,
        ts: this.#now().toISOString(),
        id: clean(rec.id, 40),
        status: rec.status,
        operation: clean(rec.operation, 80),
        level: rec.level,
        resource: rec.resource,
        target: clean(rec.target, 300),
        component: clean(rec.component, 80),
        actor: rec.actor,
        rule: clean(rec.rule, 80),
        risk: rec.risk,
        session: clean(rec.session, 40),
        ...(rec.task ? { task: clean(rec.task, 60) } : {}),
        ...(rec.note ? { note: clean(rec.note, 300) } : {}),
        prev: this.#last,
      };
      const full: AuditRecord = { ...base, hash: hashOf(this.#last, base) };
      this.#last = full.hash;
      if (!this.#file || this.#failed) {
        this.#mem.push(full);
        if (this.#mem.length > 2000) this.#mem.splice(0, this.#mem.length - 2000);
        return;
      }
      try {
        await fs.appendFile(this.#file, `${JSON.stringify(full)}\n`, { mode: 0o600 });
        const st = await fs.stat(this.#file);
        if (st.size > s.maxBytes) await this.#rotate();
      } catch (err) {
        this.#failed = err instanceof Error ? err.message : "audit log unavailable";
        this.#mem.push(full);
      }
    });
    return this.#queue;
  }

  async #rotate(): Promise<void> {
    if (!this.#file) return;
    await fs.rename(this.#file, `${this.#file}.1`).catch(() => undefined);
  }

  async flush(): Promise<void> {
    await this.#queue;
  }

  async #load(): Promise<AuditRecord[]> {
    await this.#queue;
    if (!this.#file) return [...this.#mem];
    const out: AuditRecord[] = [];
    for (const f of [`${this.#file}.1`, this.#file]) {
      const text = await fs.readFile(f, "utf8").catch(() => "");
      for (const line of text.split("\n")) {
        if (!line) continue;
        try {
          out.push(JSON.parse(line) as AuditRecord);
        } catch {
          /* a damaged line is reported by verify() */
        }
      }
    }
    return [...out, ...this.#mem.filter((m) => m.seq > (out[out.length - 1]?.seq ?? 0))];
  }

  async read(f: AuditFilter = {}): Promise<AuditRecord[]> {
    let rows = await this.#load();
    if (f.status) rows = rows.filter((r) => r.status === f.status);
    if (f.level) rows = rows.filter((r) => r.level === f.level);
    if (f.resource) rows = rows.filter((r) => r.resource === f.resource);
    const since = f.since;
    if (since) rows = rows.filter((r) => Date.parse(r.ts) >= since.getTime());
    return rows.slice(-(f.limit ?? 50));
  }

  async verify(): Promise<VerifyResult> {
    const rows = await this.#load();
    let prev: string | null = null;
    for (const r of rows) {
      const { hash, ...rest } = r;
      if (prev !== null && r.prev !== prev) return { ok: false, records: rows.length, brokenAt: r.seq, problem: "a record is missing or was changed before this one" };
      if (hashOf(r.prev, rest) !== hash) return { ok: false, records: rows.length, brokenAt: r.seq, problem: "this record's content does not match its hash" };
      prev = hash;
    }
    return { ok: true, records: rows.length };
  }

  /** CSV or JSON for sharing. Records are already redacted; the export adds nothing else. */
  async export(format: "json" | "csv", f: AuditFilter = {}): Promise<string> {
    const rows = await this.read({ limit: 100_000, ...f });
    if (format === "json") return `${JSON.stringify(rows, null, 2)}\n`;
    const cols = ["seq", "ts", "id", "status", "operation", "level", "resource", "target", "component", "actor", "rule", "risk", "session", "task", "note"] as const;
    const esc = (v: unknown): string => {
      let s = v === undefined ? "" : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return `${cols.join(",")}\n${rows.map((r) => cols.map((c) => esc((r as unknown as Record<string, unknown>)[c])).join(",")).join("\n")}\n`;
  }

  /** Remove records older than the retention period. The chain stays valid: the first kept record keeps its `prev`. */
  async prune(): Promise<number> {
    await this.#queue;
    const days = this.#settings().retentionDays;
    const cutoff = this.#now().getTime() - days * 86_400_000;
    if (!this.#file) {
      const before = this.#mem.length;
      this.#mem = this.#mem.filter((r) => Date.parse(r.ts) >= cutoff);
      return before - this.#mem.length;
    }
    const rows = await this.#load();
    const keep = rows.filter((r) => Date.parse(r.ts) >= cutoff);
    const removed = rows.length - keep.length;
    if (removed > 0) {
      const tmp = `${this.#file}.tmp`;
      await fs.writeFile(tmp, keep.map((r) => JSON.stringify(r)).join("\n") + (keep.length ? "\n" : ""), { mode: 0o600 });
      await fs.rename(tmp, this.#file);
      await fs.rm(`${this.#file}.1`, { force: true });
    }
    return removed;
  }

  /** POSIX permission check of the log file; Windows uses ACLs, which this cannot inspect, and says so. */
  async permissionNote(): Promise<string> {
    if (!this.#file) return "in memory only";
    if (process.platform === "win32") return "file permissions are controlled by Windows ACLs, which zg does not inspect";
    const st = await fs.stat(this.#file).catch(() => null);
    if (!st) return "no log file yet";
    return (st.mode & 0o077) === 0 ? "private to your user (mode 600)" : `readable by other users (mode ${(st.mode & 0o777).toString(8)}) — run: chmod 600 "${this.#file}"`;
  }
}
