/**
 * Paths an AI-generated plan may not target. Project paths are only ever relative; secrets and VCS
 * internals are off limits regardless of what the plan, the model or a project file says.
 */
const PROTECTED_SEGMENTS = new Set([".git", ".ssh", ".gnupg", ".aws", ".kube", ".docker", "node_modules"]);
const PROTECTED_NAMES = [/^\.env(\..*)?$/i, /^\.npmrc$/i, /^\.pypirc$/i, /^\.netrc$/i, /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, /^credentials(\..*)?$/i, /^secrets?(\..*)?$/i, /\.(pem|key|p12|pfx|keystore|kdbx)$/i];

export type PathProblem = "empty" | "absolute" | "traversal" | "protected" | "control-characters" | "drive-or-url";

/** Returns why a plan target is unacceptable, or null if it is a plain project-relative path. */
export function checkTargetPath(raw: string): PathProblem | null {
  if (raw.trim() === "") return "empty";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return "control-characters";
  if (/^[A-Za-z]:/.test(raw) || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return "drive-or-url";
  if (raw.startsWith("/") || raw.startsWith("\\") || raw.startsWith("~")) return "absolute";
  const parts = raw.split(/[\\/]+/).filter((p) => p !== "" && p !== ".");
  if (parts.includes("..")) return "traversal";
  for (const part of parts) {
    if (PROTECTED_SEGMENTS.has(part.toLowerCase())) return "protected";
    if (PROTECTED_NAMES.some((re) => re.test(part))) return "protected";
  }
  return null;
}

export function isSafeTarget(raw: string): boolean {
  return checkTargetPath(raw) === null;
}
