import { validateServer } from "../config";
import { CATEGORIES, type CatalogEntry } from "./types";

/** Problems with a catalog entry (empty = fine). Run over every built-in entry by the tests and by `zg integrations doctor`. */
export function validateEntry(e: CatalogEntry): string[] {
  const p: string[] = [];
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(e.id)) p.push("bad id");
  if (!CATEGORIES.includes(e.category)) p.push("unknown category");
  if (e.name.trim() === "" || e.description.trim() === "") p.push("missing name or description");
  if (e.docs.length === 0) p.push("no documentation link");
  for (const u of [...e.docs, ...(e.repo ? [e.repo] : []), ...e.verification.sources]) if (!/^https:\/\//.test(u)) p.push(`link is not https: ${u}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(e.verification.checked)) p.push("no verification date");
  if (e.verification.sources.length === 0) p.push("no verification source");
  if (e.availability === "verified" || e.availability === "restricted") {
    if (e.verification.verified.length === 0) p.push("verified entry lists nothing as verified");
    if (e.publisher === "none") p.push("verified entry has no publisher");
  }
  if (e.availability === "verified" && e.template === null) p.push("verified entry has no config template");
  if ((e.availability === "unverified-details" || e.availability === "community-dependent" || e.availability === "unavailable") && e.template !== null) p.push("an entry whose details are unverified must not ship a config template");
  if (e.availability === "community-dependent" && e.publisher === "official") p.push("community-dependent entry cannot be marked official");
  if ((e.availability === "unverified-details" || e.availability === "community-dependent" || e.availability === "restricted") && e.warnings.length === 0) p.push("needs a warning explaining the limit");
  if (e.template) {
    try {
      validateServer({ ...e.template, args: e.template.args ?? [], env: e.template.env ?? {} });
    } catch (err) {
      p.push(`template invalid: ${(err as Error).message}`);
    }
    if (e.template.transport === "http" && /\/sse\/?$/.test(e.template.url ?? "")) p.push("template uses the deprecated SSE endpoint");
    if (JSON.stringify(e.template).match(/(ghp_|sk-[A-Za-z0-9]{10}|Bearer\s+[A-Za-z0-9])/)) p.push("template contains a credential");
  }
  return p;
}

export function validateCatalog(entries: readonly CatalogEntry[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    if (seen.has(e.id)) out.push(`${e.id}: duplicate id`);
    seen.add(e.id);
    for (const x of validateEntry(e)) out.push(`${e.id}: ${x}`);
  }
  return out;
}
