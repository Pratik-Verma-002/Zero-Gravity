import { cleanLine } from "../execution/output-stream";

/** Everything that comes out of Git (file names, branch names, commit messages) is untrusted text. */
export function safeText(raw: string, hidden: readonly string[] = []): string {
  return cleanLine(raw, hidden);
}

/** Cap one line for display. */
export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 3))}...` : text;
}

/**
 * Git prints unusual file names in double quotes with C-style escapes (octal for non-ASCII bytes when
 * core.quotepath is on). This undoes that so names compare equal to the names we send back.
 */
export function unquoteGitPath(raw: string): string {
  if (!(raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"'))) return raw;
  const inner = raw.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i] as string;
    if (ch !== "\\") {
      bytes.push(...Buffer.from(ch, "utf8"));
      continue;
    }
    const n = inner[++i] as string | undefined;
    if (n === undefined) break;
    if (/[0-7]/.test(n)) {
      let oct = n;
      while (oct.length < 3 && /[0-7]/.test(inner[i + 1] ?? "")) oct += inner[++i] as string;
      bytes.push(parseInt(oct, 8) & 0xff);
    } else {
      const map: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, "\\": 92 };
      bytes.push(map[n] ?? n.charCodeAt(0));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/**
 * Remove credentials from a remote URL: user:password@, tokens in the user part, and secret-looking query
 * values. scp-style addresses (git@host:path) keep their plain user name, which is not a secret.
 */
export function sanitizeRemoteUrl(raw: string): { url: string; changed: boolean } {
  const text = raw.trim();
  let out = text;
  const proto = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)(.*)$/i.exec(text);
  if (proto) {
    const scheme = proto[1] as string;
    let authority = proto[2] as string;
    const rest = proto[3] as string;
    const at = authority.lastIndexOf("@");
    if (at >= 0) {
      const userInfo = authority.slice(0, at);
      const host = authority.slice(at + 1);
      // ssh://git@host/... is an ordinary account name; anything with a password or token part is removed
      const plainSsh = /^ssh|^git\+ssh/i.test(scheme) && /^[A-Za-z0-9_.-]{1,32}$/.test(userInfo);
      authority = plainSsh ? authority : host;
    }
    out = `${scheme}://${authority}${rest}`;
  } else {
    const scp = /^([^@/\s]+)@([^:/\s]+):(.*)$/.exec(text);
    if (scp && /[:]/.test(scp[1] as string)) out = `${scp[2] as string}:${scp[3] as string}`;
  }
  out = out.replace(/([?&#;](?:access_token|token|key|secret|password|passwd|auth|apikey|api_key)=)[^&#\s]*/gi, "$1[hidden]");
  out = out.replace(/\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|xox[abp]-[A-Za-z0-9-]{10,})\b/g, "[hidden]");
  return { url: out, changed: out !== text };
}
