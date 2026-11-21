export type Verification = "verified" | "simulated" | "untested";

export interface PlatformEntry {
  name: string;
  verification: Verification;
  note: string;
}

export const verificationLabel: Record<Verification, string> = {
  verified: "Tested on a real system",
  simulated: "Simulated tests only",
  untested: "Not yet tested",
};

/**
 * Update an entry only after the CLI has actually been run on that platform.
 * "simulated" means detection logic is unit-tested with fake environments.
 */
export const platforms: PlatformEntry[] = [
  {
    name: "Ubuntu (x64)",
    verification: "verified",
    note: "CLI commands, the interactive chat (in a real pseudo-terminal) and the test suite run on Ubuntu 24.04 x64.",
  },
  {
    name: "Debian",
    verification: "untested",
    note: "Expected to behave like Ubuntu, but not run on Debian yet.",
  },
  {
    name: "Other Linux",
    verification: "untested",
    note: "Uses portable Node.js APIs only; not run on other distributions yet.",
  },
  {
    name: "Linux ARM64",
    verification: "untested",
    note: "Architecture detection is unit-tested; not run on real ARM64 hardware yet.",
  },
  {
    name: "Android (Termux)",
    verification: "simulated",
    note: "Detection is unit-tested with fake environments. The chat uses plain line input, not full-screen mode, but has not run on a device yet.",
  },
  {
    name: "Windows 10/11 (PowerShell, CMD)",
    verification: "simulated",
    note: "Path and shell logic is unit-tested with fake environments. CI will run on Windows once the repo is on GitHub.",
  },
  {
    name: "macOS (Intel, Apple Silicon)",
    verification: "simulated",
    note: "Path and architecture logic is unit-tested with fake environments. CI will run on macOS once the repo is on GitHub.",
  },
];
