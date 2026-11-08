import path from "node:path";
import { CONFIG_FILE_NAME } from "../platform/paths";
import { atomicWriteFile, ensureDir, readTextFileIfExists } from "../utils/fs";
import { ZgError } from "../utils/errors";
import { redactSecrets } from "../utils/redact";
import { ConfigSchema, defaultConfig, type Config } from "./schema";

export interface LoadedConfig {
  config: Config;
  /** False when no config file exists yet (defaults are returned). */
  exists: boolean;
  file: string;
}

export class ConfigManager {
  readonly dir: string;
  readonly file: string;

  /** `dir` must already be resolved (see platform/paths.ts). */
  constructor(dir: string) {
    this.dir = dir;
    this.file = path.join(dir, CONFIG_FILE_NAME);
  }

  async load(): Promise<LoadedConfig> {
    const text = await readTextFileIfExists(this.file);
    if (text === null) return { config: defaultConfig(), exists: false, file: this.file };

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new ZgError(`config file is not valid JSON: ${this.file}`, {
        hint: "fix it by hand, or run `zg init --force` to reset it to defaults.",
      });
    }

    const result = ConfigSchema.safeParse(json);
    if (!result.success) {
      const detail = result.error.issues
        .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
        .join("; ");
      throw new ZgError(`config file failed validation: ${redactSecrets(detail)}`, {
        hint: `edit ${this.file}, or run \`zg init --force\` to reset it.`,
      });
    }
    return { config: result.data, exists: true, file: this.file };
  }

  async save(config: Config): Promise<void> {
    const valid = ConfigSchema.parse(config);
    await ensureDir(this.dir);
    await atomicWriteFile(this.file, `${JSON.stringify(valid, null, 2)}\n`);
  }

  /** Create the config file with defaults. Returns false if it already existed and force is off. */
  async init(force = false): Promise<boolean> {
    const { exists } = force ? { exists: false } : await this.loadForInit();
    if (exists) return false;
    await this.save(defaultConfig());
    return true;
  }

  private async loadForInit(): Promise<{ exists: boolean }> {
    const text = await readTextFileIfExists(this.file);
    return { exists: text !== null };
  }
}
