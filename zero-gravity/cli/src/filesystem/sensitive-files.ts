/**
 * Files that are never read, searched or written by the agent, and never listed with content.
 * This list is code, not configuration: ordinary settings cannot switch it off.
 */
const SENSITIVE_DIRS = new Set([".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".config/gcloud"]);
const PROTECTED_DIRS = new Set([".git", "node_modules"]);

const EXACT = new Set([".npmrc", ".yarnrc.yml", ".netrc", "_netrc", ".pypirc", ".git-credentials", ".htpasswd", ".dockercfg", "terraform.tfstate", "terraform.tfstate.backup", ".pgpass", ".my.cnf", "kubeconfig"]);
const EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks", ".ppk", ".asc", ".gpg", ".tfvars", ".kdbx"];
const ENV_SAFE_SUFFIX = new Set(["example", "sample", "template", "dist", "defaults"]);

/** Reason a path is sensitive, or null. `rel` uses "/" separators; matching is case-insensitive. */
export function sensitiveReason(rel: string): string | null {
  const parts = rel.toLowerCase().split("/").filter(Boolean);
  const dirs = parts.slice(0, -1);
  const name = parts[parts.length - 1] ?? "";
  for (const d of dirs) if (SENSITIVE_DIRS.has(d)) return `inside the protected directory ${d}`;
  if (SENSITIVE_DIRS.has(name)) return `the protected directory ${name}`;
  if (name === ".env" || name.startsWith(".env.")) {
    const suffix = name.slice(5);
    return ENV_SAFE_SUFFIX.has(suffix) ? null : "an environment file (may hold secrets)";
  }
  if (name.endsWith(".env") && name !== ".env") return "an environment file (may hold secrets)";
  if (EXACT.has(name)) return "a credentials or secret configuration file";
  if (EXTENSIONS.some((e) => name.endsWith(e))) return "a key, certificate or secret store";
  if (/^id_(rsa|dsa|ecdsa|ed25519)(\.|$|-)/.test(name)) return "a private key";
  if (/^(\.?credentials|\.?secrets?)([._-]|$)/.test(name)) return "a credentials or secrets file";
  if (/^service[-_]?account.*\.json$/.test(name)) return "a service-account key";
  return null;
}

/** Directories that may be listed but never written into. */
export function protectedDirReason(rel: string): string | null {
  for (const part of rel.toLowerCase().split("/")) if (PROTECTED_DIRS.has(part)) return `inside ${part}, which zg never modifies`;
  return null;
}
