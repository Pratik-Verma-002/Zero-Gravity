import { sanitizeForDisplay } from "../utils/text";
import type { CatalogEntry } from "./catalog/types";
import { describeServerLines } from "./config";
import type { McpToolInfo, RemotePrompt, RemoteResource, ServerStatus } from "./types";

/** Plain text only (no colour, no box drawing): the same lines work in Termux, over SSH and in logs. */
const clean = (s: string, n = 200): string => sanitizeForDisplay(s).replace(/\s+/g, " ").slice(0, n);

export function statusLine(s: ServerStatus): string {
  const caps = s.state === "connected" ? `  tools:${s.toolCount}${s.capabilities.resources ? " resources" : ""}${s.capabilities.prompts ? " prompts" : ""}` : "";
  return `${s.name.padEnd(18)} ${s.state.padEnd(13)} ${s.transport.padEnd(5)} ${s.integration ? `[${s.integration}] ` : ""}${clean(s.target, 60)}${caps}`;
}

export function statusDetail(s: ServerStatus): string[] {
  const l = [`Server: ${s.name}   State: ${s.state}${s.state === "connected" ? " (initialized, tools discovered)" : ""}`, `Transport: ${s.transport}   Auth: ${s.authMethod}   Target: ${clean(s.target, 120)}`];
  if (s.serverName) l.push(`Reports itself as: ${clean(s.serverName, 80)} ${clean(s.serverVersion ?? "", 30)} (text from the server)`);
  if (s.protocolVersion) l.push(`Protocol: ${clean(s.protocolVersion, 20)}`);
  if (s.state === "connected") l.push(`Offers: ${s.toolCount} tool(s)${s.capabilities.resources ? ", resources" : ""}${s.capabilities.prompts ? ", prompts" : ""}`, `Connected since: ${s.connectedAt ?? "?"}${s.pid ? `   process id: ${s.pid}` : ""}`);
  if (s.lastError) l.push(`Last problem: ${clean(s.lastError, 300)}`);
  return l;
}

export function toolLine(t: McpToolInfo, policy: string): string {
  return `${t.id.padEnd(34)} ${t.sensitivity.padEnd(11)} ${policy.padEnd(5)} ${clean(t.description, 70)}`;
}

export function resourceLine(r: RemoteResource): string {
  return `${clean(r.uri, 70)}  ${r.mimeType ?? "?"}${r.size !== null ? `  ${r.size}B` : ""}  ${clean(r.name || r.description, 50)}`;
}

export function promptLine(p: RemotePrompt): string {
  return `${p.name.padEnd(24)} ${p.arguments.map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`)).join(" ")}  ${clean(p.description, 60)}`;
}

const AVAIL: Record<CatalogEntry["availability"], string> = { verified: "verified", restricted: "restricted", "unverified-details": "details-unverified", "community-dependent": "community-only", unavailable: "unavailable" };

export function entryRow(e: CatalogEntry, connected: readonly string[]): string {
  const badge = `[${e.publisher === "official" ? "official" : e.publisher === "community" ? "community" : "-"}]`;
  return `${e.id.padEnd(13)} ${e.name.padEnd(12)} ${e.category.padEnd(19)} ${badge.padEnd(11)} ${AVAIL[e.availability].padEnd(18)} ${connected.length ? `connected as ${connected.join(", ")}` : "not connected"}`;
}

export function entryDetail(e: CatalogEntry): string[] {
  const l = [`${e.name}  (${e.id})`, `${e.description}`, "", `Publisher: ${e.publisher}   Availability: ${AVAIL[e.availability]}   Category: ${e.category}`, `Docs: ${e.docs.join(" ")}`];
  if (e.repo) l.push(`Repo: ${e.repo}`);
  l.push("", "Access requested:", ...e.access.map((a) => `  - ${a}`), "", `Auth: ${e.auth.kinds.join(" / ") || "unknown"}`, `  ${e.auth.note}`);
  if (e.permissions.length) l.push("Permissions:", ...e.permissions.map((p) => `  - ${p}`));
  if (e.capabilities.length) l.push("Capabilities (from the vendor's docs):", ...e.capabilities.map((c) => `  - ${c}`));
  if (e.requires.length) l.push("Requires:", ...e.requires.map((c) => `  - ${c}`));
  l.push("Platforms:", `  linux: ${e.platforms.linux}`, `  macos: ${e.platforms.macos}`, `  windows: ${e.platforms.windows}`, `  termux: ${e.platforms.termux}`);
  if (e.template) l.push("Config zg would create:", `  ${e.template.transport === "http" ? e.template.url : [e.template.command, ...(e.template.args ?? [])].join(" ")}`, ...(e.template.env ? [`  env variable names: ${Object.values(e.template.env).join(", ")}`] : []));
  else l.push("Config: none (zg will not guess one).");
  if (e.warnings.length) l.push("Please note:", ...e.warnings.map((w) => `  ! ${w}`));
  l.push("", `Verified on ${e.verification.checked} against:`, ...e.verification.sources.map((s) => `  ${s}`), `  confirmed: ${e.verification.verified.join("; ") || "-"}`, `  NOT confirmed: ${e.verification.unverified.join("; ") || "-"}`);
  return l;
}

export { describeServerLines };
