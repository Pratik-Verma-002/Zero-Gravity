export type Verification = "verified" | "partial" | "simulated" | "untested";

export interface PlatformEntry {
  name: string;
  verification: Verification;
  note: string;
}

export const verificationLabel: Record<Verification, string> = {
  verified: "Verified in CI",
  partial: "Partially verified",
  simulated: "Simulated tests only",
  untested: "Not yet tested",
};

/**
 * Mirrors docs/COMPATIBILITY.md. Update an entry only after the CLI has actually been run on that platform.
 * "simulated" means detection logic is unit-tested with fake environments.
 */
export const platforms: PlatformEntry[] = [
  {
    name: "Ubuntu (x64)",
    verification: "verified",
    note: "Full test suite, build and a global install of the packed tarball pass on GitHub Actions (Node 22 and 24).",
  },
  {
    name: "Linux ARM64",
    verification: "verified",
    note: "Same test suite and install check pass on a native Ubuntu ARM64 runner. Also ran on an Android phone through a proot Ubuntu.",
  },
  {
    name: "macOS (Apple Silicon)",
    verification: "verified",
    note: "Test suite, build and install check pass on a GitHub Actions macOS runner.",
  },
  {
    name: "Windows 10/11 (PowerShell, CMD)",
    verification: "partial",
    note: "Tests and a tarball install pass on Windows Server in CI (run through bash). PowerShell and CMD were not run, and language servers installed as .cmd shims are refused by design.",
  },
  {
    name: "Android (Termux)",
    verification: "untested",
    note: "Detection is unit-tested with fake environments. No run in Termux itself yet.",
  },
  {
    name: "macOS (Intel)",
    verification: "untested",
    note: "No Intel runner is used.",
  },
  {
    name: "Debian, other Linux, Alpine",
    verification: "untested",
    note: "Uses portable Node.js APIs only; not run on these distributions.",
  },
];
