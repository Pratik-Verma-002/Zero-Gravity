import os from "node:os";
import { defaultConfig, type Config } from "../config/schema";
import { findProjectRoot } from "../filesystem/project-scanner";
import { openSecurity } from "../security/factory";
import type { ReportEnv } from "../security/report";
import type { CliContext } from "./context";

export interface SecEnv {
  report: ReportEnv;
  config: Config;
}

/** Opens the security engine for the current folder (with or without a project). */
export async function openSecEnv(ctx: CliContext, cwd = process.cwd()): Promise<SecEnv> {
  let config: Config = defaultConfig();
  try {
    config = (await ctx.manager.load()).config;
  } catch {
    /* a broken config must not hide the security status; defaults (balanced) apply */
  }
  const found = config.filesystem.projectRoot ? { root: cwd, detected: true } : await findProjectRoot(cwd, os.homedir());
  const projectRoot = found.detected || config.filesystem.projectRoot ? found.root : null;
  const o = await openSecurity({ configDir: ctx.configDir, projectRoot, settings: () => config.security });
  return { config, report: { engine: o.engine, projectRoot, projectPolicyProblem: o.projectPolicyProblem, projectPolicyFile: o.projectPolicyFile, platform: ctx.platform.os, configDir: ctx.configDir, env: ctx.env } };
}
