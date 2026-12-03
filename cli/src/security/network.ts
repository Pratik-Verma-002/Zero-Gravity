import { hostMatches } from "./policy";

export interface UrlCheck {
  ok: boolean;
  /** The normalized URL (credentials removed) when ok. */
  url?: string;
  host?: string;
  /** "public", "private", "loopback", "link-local", "metadata", "reserved", "name" (not yet resolved). */
  kind?: string;
  problems: string[];
  /** True when the destination is local or private (allowed only when the caller says so explicitly). */
  local?: boolean;
}

export interface UrlOptions {
  /** The user explicitly configured a local/private endpoint (for example Ollama). Never set from model or project input. */
  allowLocal?: boolean;
  allowedHosts?: readonly string[];
  blockedHosts?: readonly string[];
  /** Allow plain http for public hosts (default false: https only; http is allowed for explicitly local endpoints). */
  allowInsecureHttp?: boolean;
}

const METADATA_HOSTS = new Set(["metadata.google.internal", "metadata", "instance-data", "metadata.azure.com", "169.254.169.254", "100.100.100.200", "fd00:ec2::254"]);

function ipv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.every((n) => n <= 255) ? p : null;
}

export function classifyIPv4(p: readonly number[]): string {
  const [a, b] = [p[0] as number, p[1] as number];
  if (a === 127) return "loopback";
  if (a === 0) return "reserved";
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return "private";
  if (a === 169 && b === 254) return p[2] === 169 && p[3] === 254 ? "metadata" : "link-local";
  if (a === 100 && b >= 64 && b <= 127) return "private"; // carrier-grade NAT (also 100.100.100.200, a cloud metadata address)
  if (a >= 224) return "reserved"; // multicast, reserved, broadcast
  if (a === 192 && b === 0 && p[2] === 0) return "reserved";
  if (a === 198 && (b === 18 || b === 19)) return "private";
  return "public";
}

/** Expand an IPv6 literal (without brackets) to 8 groups, or null when malformed. */
function expandV6(h: string): number[] | null {
  let s = h.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4) {
    const p = ipv4(v4[1] as string);
    if (!p) return null;
    s = s.slice(0, s.length - (v4[1] as string).length) + `${((p[0] as number) << 8 | (p[1] as number)).toString(16)}:${((p[2] as number) << 8 | (p[3] as number)).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? (halves[0] as string).split(":") : [];
  const tail = halves.length === 2 && halves[1] ? (halves[1] as string).split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 0) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

export function classifyIPv6(h: string): string {
  const g = expandV6(h);
  if (!g) return "reserved";
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  if (g.every((x) => x === 0)) return "reserved";
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) return "loopback";
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::/96): judge the embedded IPv4 address.
  const embedded = (hi: number, lo: number): string => classifyIPv4([hi >> 8, hi & 255, lo >> 8, lo & 255]);
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) return embedded(g6, g7);
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return embedded(g6, g7);
  if (g0 === 0xfd00 && g1 === 0x0ec2) return "metadata";
  if ((g0 & 0xfe00) === 0xfc00) return "private"; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return "link-local";
  if ((g0 & 0xff00) === 0xff00) return "reserved"; // multicast
  if (g0 === 0x2002) return embedded(g1, g2); // 6to4
  return "public";
}

/** Classify an address string (IPv4 or IPv6 literal), or null when it is not an IP literal. */
export function classifyAddress(addr: string): string | null {
  const h = addr.replace(/^\[|\]$/g, "");
  const v4 = ipv4(h);
  if (v4) return classifyIPv4(v4);
  if (h.includes(":")) return classifyIPv6(h);
  return null;
}

/**
 * Validate a URL before zg contacts it. This looks at the URL as written (the WHATWG parser already turns decimal, hex and
 * octal IPv4 spellings into dotted form) and, for names, at the well-known local names. A name that resolves to a private
 * address is caught by `checkResolved`, which the caller must run on the addresses it is about to connect to.
 */
export function validateUrl(input: string, o: UrlOptions = {}): UrlCheck {
  const problems: string[] = [];
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return { ok: false, problems: ["not a valid URL"] };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, problems: [`the "${u.protocol.replace(":", "")}" scheme is not allowed (http or https only)`] };
  if (u.username || u.password) problems.push("the URL contains a user name or password; credentials in URLs are not allowed");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!host) return { ok: false, problems: ["the URL has no host"] };
  if (o.blockedHosts && hostMatches(host, o.blockedHosts)) problems.push(`the host ${host} is blocked by your security policy`);
  let kind = classifyAddress(host);
  if (!kind) {
    if (METADATA_HOSTS.has(host)) kind = "metadata";
    else if (host === "localhost" || host.endsWith(".localhost")) kind = "loopback";
    else if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan") || host.endsWith(".home.arpa") || !host.includes(".")) kind = "private";
    else kind = "name";
  }
  const local = kind !== "public" && kind !== "name";
  if (kind === "metadata") problems.push("cloud metadata addresses are never allowed");
  else if (local && !o.allowLocal) problems.push(`${host} is a ${kind} address; local and private network access is only allowed for endpoints you configured yourself`);
  else if (kind === "reserved" || kind === "link-local") problems.push(`${host} is a ${kind} address`);
  if (u.protocol === "http:" && !local && !o.allowInsecureHttp) problems.push("plain http is not allowed for remote hosts (use https)");
  const noCreds = new URL(u.href);
  noCreds.username = "";
  noCreds.password = "";
  return { ok: problems.length === 0, url: noCreds.href, host, kind, local, problems };
}

/** Check the addresses a host name actually resolved to (defence against names that point at private addresses). */
export function checkResolved(addresses: readonly string[], o: { allowLocal?: boolean } = {}): { ok: boolean; problems: string[] } {
  const problems: string[] = [];
  if (addresses.length === 0) problems.push("the host name did not resolve");
  for (const a of addresses) {
    const k = classifyAddress(a);
    if (k === null) problems.push(`"${a}" is not an IP address`);
    else if (k === "metadata") problems.push(`${a} is a cloud metadata address`);
    else if (k !== "public" && !o.allowLocal) problems.push(`the name resolves to ${a}, a ${k} address`);
  }
  return { ok: problems.length === 0, problems };
}

/** Validate one redirect hop: the target must pass the same checks, never downgrade https to http, and stay within `maxHops`. */
export function validateRedirect(from: string, to: string, hop: number, o: UrlOptions & { maxHops?: number } = {}): UrlCheck {
  const max = o.maxHops ?? 5;
  if (hop > max) return { ok: false, problems: [`more than ${max} redirects`] };
  let target: string;
  try {
    target = new URL(to, from).href;
  } catch {
    return { ok: false, problems: ["the redirect target is not a valid URL"] };
  }
  const r = validateUrl(target, o);
  if (new URL(from).protocol === "https:" && new URL(target).protocol === "http:") return { ...r, ok: false, problems: [...r.problems, "the redirect downgrades https to http"] };
  return r;
}
