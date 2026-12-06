import { GitError, explainGitFailure } from "./git-errors";
import type { GitRunner } from "./git-runner";
import { safeText, sanitizeRemoteUrl } from "./git-text";
import type { RemoteInfo } from "./git-types";

export function parseRemotes(stdout: string): RemoteInfo[] {
  const map = new Map<string, RemoteInfo>();
  for (const line of stdout.split("\n")) {
    const m = /^(\S+)\t(.*) \((fetch|push)\)$/.exec(line);
    if (!m) continue;
    const name = safeText(m[1] as string);
    const { url, changed } = sanitizeRemoteUrl(m[2] as string);
    const shown = safeText(url);
    const info = map.get(name) ?? { name, fetchUrl: null, pushUrl: null, sanitized: false };
    if (m[3] === "fetch") info.fetchUrl = shown;
    else info.pushUrl = shown;
    info.sanitized = info.sanitized || changed;
    map.set(name, info);
  }
  return [...map.values()];
}

/** Configured remotes with credentials removed. Nothing is fetched, pushed or changed. */
export async function readRemotes(runner: GitRunner): Promise<RemoteInfo[]> {
  const r = await runner.read(["remote", "-v"], { purpose: "List configured remotes", maxBytes: 100_000 });
  if (!r.ok) {
    const e = explainGitFailure(r.stderr, "Git could not list remotes.");
    throw new GitError("failed", e.message, e.hint);
  }
  return parseRemotes(r.stdout);
}
