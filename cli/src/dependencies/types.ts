export interface Dep {
  name: string;
  /** The requirement written in the manifest (a range such as ^1.2.0), not a resolved version. */
  spec: string;
  group: "runtime" | "dev" | "peer" | "optional" | "build";
  ecosystem: string;
  manifest: string;
}

export interface Locked {
  name: string;
  version: string;
  ecosystem: string;
}

export interface DependencyReport {
  manifests: string[];
  lockfiles: string[];
  packageManagers: string[];
  direct: Dep[];
  /** Transitive packages are only known where a lockfile lists them in a readable form. */
  transitive: { count: number | null; source: string | null };
  duplicates: { name: string; versions: string[] }[];
  unused: { name: string; manifest: string; evidence: string }[];
  conflicts: string[];
  missingLock: string[];
  scripts: { manifest: string; name: string; command: string }[];
  suggestions: string[];
  /** Things zg cannot know offline. Always shown. */
  limits: string[];
}
