import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import path from "node:path";
import type { OsFamily } from "../platform/detect";

/**
 * Saving API keys with the operating system, with no native modules:
 *  - macOS: the login Keychain, through the `security` tool.
 *  - Linux: the Secret Service (GNOME Keyring, KWallet), through `secret-tool`, when it is installed and a session is running.
 *  - Windows: DPAPI through PowerShell (the key is encrypted for your Windows account; only the encrypted text is stored in a file).
 *  - Termux and everything else: no store; keys come from environment variables.
 * Keys are always passed on standard input, never as command-line arguments, so they do not show up in a process list.
 */
export type KeyStoreId = "macos-keychain" | "secret-service" | "windows-dpapi";

export interface KeyStore {
  readonly id: KeyStoreId;
  /** Words for messages: "the macOS Keychain". */
  readonly label: string;
  get(account: string): Promise<string | null>;
  set(account: string, key: string): Promise<void>;
  remove(account: string): Promise<void>;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** True when the program could not be started (not installed). */
  missing: boolean;
}

/** Runs a program with `input` on stdin. Injected so tests can pretend to be the OS tools. */
export type Runner = (command: string, args: readonly string[], input?: string) => Promise<RunResult>;

export const SERVICE = "zero-gravity";

/** Characters an API key may contain to be stored. Quotes, spaces and backslashes are refused instead of escaped. */
const STORABLE = /^(?!-)[A-Za-z0-9._~+/=:@-]{6,512}$/;

export function isStorableKey(key: string): boolean {
  return STORABLE.test(key);
}

const ACCOUNT = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function assertAccount(account: string): void {
  if (!ACCOUNT.test(account)) throw new Error("invalid account name");
}

function assertKey(key: string): void {
  if (!isStorableKey(key)) throw new Error("the key contains characters that cannot be stored safely (spaces, quotes or backslashes?)");
}

/** The real runner: no shell, a trimmed environment, a time limit, output capped. */
export const systemRunner: Runner = (command, args, input) =>
  new Promise((resolve) => {
    const keep = ["PATH", "HOME", "USER", "LOGNAME", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "XDG_SESSION_TYPE", "SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TMPDIR", "TEMP", "TMP", "LANG"];
    const env: Record<string, string> = {};
    for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k]!;
    let child;
    try {
      child = spawn(command, [...args], { env, stdio: ["pipe", "pipe", "pipe"], shell: false, windowsHide: true });
    } catch {
      resolve({ code: null, stdout: "", stderr: "", missing: true });
      return;
    }
    let stdout = "";
    let stderr = "";
    let done = false;
    const finish = (r: RunResult): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ code: null, stdout: "", stderr: "timed out", missing: false });
    }, 15_000);
    child.stdout.on("data", (d: Buffer) => {
      if (stdout.length < 100_000) stdout += d.toString();
    });
    child.stderr.on("data", (d: Buffer) => {
      if (stderr.length < 10_000) stderr += d.toString();
    });
    child.on("error", (e: NodeJS.ErrnoException) => finish({ code: null, stdout: "", stderr: e.code ?? "", missing: e.code === "ENOENT" }));
    child.on("close", (code) => finish({ code, stdout, stderr, missing: false }));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? "");
  });

// ---- macOS ----

function macStore(run: Runner): KeyStore {
  return {
    id: "macos-keychain",
    label: "the macOS Keychain",
    async get(account) {
      assertAccount(account);
      const r = await run("security", ["find-generic-password", "-s", SERVICE, "-a", account, "-w"]);
      if (r.code === 0) return r.stdout.replace(/\r?\n$/, "") || null;
      return null;
    },
    async set(account, key) {
      assertAccount(account);
      assertKey(key);
      // `security -i` reads commands from stdin, so the key never appears in the argument list.
      const r = await run("security", ["-i"], `add-generic-password -U -s ${SERVICE} -a ${account} -w ${key}\n`);
      if (r.code !== 0) throw new Error("the macOS Keychain refused the key");
    },
    async remove(account) {
      assertAccount(account);
      await run("security", ["delete-generic-password", "-s", SERVICE, "-a", account]);
    },
  };
}

// ---- Linux ----

function linuxStore(run: Runner): KeyStore {
  return {
    id: "secret-service",
    label: "the system keyring (Secret Service)",
    async get(account) {
      assertAccount(account);
      const r = await run("secret-tool", ["lookup", "service", SERVICE, "account", account]);
      return r.code === 0 && r.stdout.trim() !== "" ? r.stdout.replace(/\r?\n$/, "") : null;
    },
    async set(account, key) {
      assertAccount(account);
      assertKey(key);
      const r = await run("secret-tool", ["store", "--label", `Zero Gravity (${account})`, "service", SERVICE, "account", account], key);
      if (r.code !== 0) throw new Error("the system keyring refused the key");
    },
    async remove(account) {
      assertAccount(account);
      await run("secret-tool", ["clear", "service", SERVICE, "account", account]);
    },
  };
}

// ---- Windows (DPAPI) ----

const PS = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand"];

function encodePs(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

const PS_PROTECT = "$k=[Console]::In.ReadToEnd().Trim(); ConvertTo-SecureString $k -AsPlainText -Force | ConvertFrom-SecureString";
const PS_UNPROTECT =
  "$e=[Console]::In.ReadToEnd().Trim(); $s=ConvertTo-SecureString $e; $b=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($s); try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }";

function windowsStore(run: Runner, dir: string): KeyStore {
  const file = (account: string): string => path.join(dir, "credentials", `${account}.dpapi`);
  return {
    id: "windows-dpapi",
    label: "Windows data protection (DPAPI)",
    async get(account) {
      assertAccount(account);
      let enc: string;
      try {
        enc = await readFile(file(account), "utf8");
      } catch {
        return null;
      }
      const r = await run("powershell.exe", [...PS, encodePs(PS_UNPROTECT)], enc);
      return r.code === 0 && r.stdout.trim() !== "" ? r.stdout.replace(/\r?\n$/, "") : null;
    },
    async set(account, key) {
      assertAccount(account);
      assertKey(key);
      const r = await run("powershell.exe", [...PS, encodePs(PS_PROTECT)], key);
      if (r.code !== 0 || r.stdout.trim() === "") throw new Error("Windows could not protect the key");
      await mkdir(path.dirname(file(account)), { recursive: true });
      await writeFile(file(account), r.stdout.trim(), { mode: 0o600 });
      await chmod(file(account), 0o600).catch(() => undefined);
    },
    async remove(account) {
      assertAccount(account);
      await rm(file(account), { force: true });
    },
  };
}

export interface DetectInput {
  os: OsFamily;
  isTermux: boolean;
  /** zg's data folder (used by the Windows store). */
  dataDir: string;
  run?: Runner;
}

/**
 * The store for this computer, or null when there is none (Termux, headless Linux, unknown systems).
 * Linux is probed: `secret-tool` must exist and talk to a running keyring.
 */
export async function detectKeyStore(input: DetectInput): Promise<KeyStore | null> {
  const run = input.run ?? systemRunner;
  if (input.isTermux || input.os === "android") return null;
  if (input.os === "macos") {
    const r = await run("security", ["help"]);
    return r.missing ? null : macStore(run);
  }
  if (input.os === "linux") {
    const r = await run("secret-tool", ["lookup", "service", SERVICE, "account", "zg-probe"]);
    // Exit 1 with no message means "no such item": the tool and the keyring work.
    if (r.missing || r.code === null) return null;
    if (r.code !== 0 && r.stderr.trim() !== "") return null;
    return linuxStore(run);
  }
  if (input.os === "windows") {
    const r = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.Major"]);
    return r.missing || r.code !== 0 ? null : windowsStore(run, input.dataDir);
  }
  return null;
}

// ---- which providers have a saved key (names only; never a key) ----

export interface CredentialIndex {
  version: 1;
  store: KeyStoreId;
  providers: string[];
}

const INDEX_FILE = "credentials-index.json";

export async function readIndex(dataDir: string): Promise<CredentialIndex | null> {
  try {
    const parsed = JSON.parse(await readFile(path.join(dataDir, INDEX_FILE), "utf8")) as Partial<CredentialIndex>;
    if (parsed.version !== 1 || !Array.isArray(parsed.providers) || typeof parsed.store !== "string") return null;
    return { version: 1, store: parsed.store, providers: parsed.providers.filter((p): p is string => typeof p === "string" && ACCOUNT.test(p)) };
  } catch {
    return null;
  }
}

export async function writeIndex(dataDir: string, index: CredentialIndex): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, INDEX_FILE);
  await writeFile(file, `${JSON.stringify(index, null, 2)}\n`, { mode: 0o600 });
  await chmod(file, 0o600).catch(() => undefined);
}

/** Save a key and remember that this provider has one. */
export async function saveKey(store: KeyStore, dataDir: string, provider: string, key: string): Promise<void> {
  await store.set(provider, key);
  const index = (await readIndex(dataDir)) ?? { version: 1 as const, store: store.id, providers: [] };
  const providers = index.store === store.id ? index.providers : [];
  if (!providers.includes(provider)) providers.push(provider);
  await writeIndex(dataDir, { version: 1, store: store.id, providers });
}

export async function removeKey(store: KeyStore, dataDir: string, provider: string): Promise<void> {
  await store.remove(provider);
  const index = await readIndex(dataDir);
  if (index) await writeIndex(dataDir, { ...index, providers: index.providers.filter((p) => p !== provider) });
}
