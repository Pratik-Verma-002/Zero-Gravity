import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defaultConfig, type Config, type ExecutionSettings } from "../../src/config/schema";
import { ApprovedCommand } from "../../src/execution/command-approval";
import { CommandEngine, type PlatformFacts } from "../../src/execution/command-engine";
import type { CommandResult } from "../../src/execution/command-result";
import type { PreparedCommand } from "../../src/execution/command-validator";
import { ExecutionError } from "../../src/execution/errors/execution-errors";
import { PathValidator } from "../../src/filesystem/path-validator";
import type { Tmp } from "./fs-fixtures";

export interface EngineOptions {
  exec?: Partial<ExecutionSettings>;
  mode?: Config["approvalMode"];
  os?: PlatformFacts["os"];
  env?: Record<string, string | undefined>;
  customEnvVar?: string | null;
}

/**
 * The host the tests really run on. zg treats Windows differently (PATH is split on ";", programs resolve through PATHEXT), so a
 * fixture that always claimed "linux" made every test that starts a program fail on Windows runners.
 */
export const HOST_WINDOWS = process.platform === "win32";
export const hostOs: "windows" | "linux" = HOST_WINDOWS ? "windows" : "linux";
/** The few variables a program needs to start on Windows (Git and Node both need SystemRoot). Empty elsewhere. */
export function hostBaseEnv(): Record<string, string | undefined> {
  if (!HOST_WINDOWS) return {};
  const e = process.env;
  return { PATHEXT: e["PATHEXT"], SystemRoot: e["SystemRoot"], ComSpec: e["ComSpec"], USERPROFILE: e["USERPROFILE"], TEMP: e["TEMP"], TMP: e["TMP"] };
}

export interface Rig {
  engine: CommandEngine;
  settings: ExecutionSettings;
  env: Record<string, string | undefined>;
  mode: { value: Config["approvalMode"] };
}

export async function execRig(t: Tmp, o: EngineOptions = {}): Promise<Rig> {
  const settings: ExecutionSettings = { ...defaultConfig().execution, ...o.exec };
  const env: Record<string, string | undefined> = { PATH: process.env["PATH"], HOME: process.env["HOME"], ...hostBaseEnv(), ...o.env };
  const mode = { value: o.mode ?? "ask" };
  const engine = new CommandEngine({
    validator: await PathValidator.create(t.root),
    settings: () => settings,
    approvalMode: () => mode.value,
    platform: { os: o.os ?? hostOs, isTermux: false },
    env,
    customEnvVar: () => o.customEnvVar ?? null,
  });
  return { engine, settings, env, mode };
}

/** Writes a Node script into the workspace and returns the command line that runs it. */
export function script(t: Tmp, name: string, body: string): string {
  writeFileSync(path.join(t.root, name), body);
  return `node ${name}`;
}

export function approve(p: PreparedCommand, confirmed = false): ApprovedCommand {
  return ApprovedCommand.grant(p.id, confirmed);
}

export async function runTyped(r: Rig, line: string, confirmed = false): Promise<CommandResult> {
  const p = await r.engine.prepareTyped(line);
  return r.engine.execute(p, approve(p, confirmed));
}

/** The error code of a rejected promise (the test shim has no rejects.toBeInstanceOf). */
export async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "no-error";
  } catch (e) {
    return e instanceof ExecutionError ? e.code : `other:${(e as Error).message}`;
  }
}

export function makeExecutable(file: string, body = "#!/bin/sh\necho tool\n"): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
  chmodSync(file, 0o755);
}

export function link(target: string, at: string): void {
  symlinkSync(target, at);
}
