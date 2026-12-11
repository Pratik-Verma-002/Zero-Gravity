import { getProvider } from "../providers/registry";
import { readIndex } from "../providers/keystore";
import type { CliContext } from "./context";

/**
 * Before a command runs: add keys saved with `zg auth set` to the environment that providers read.
 * A key from a real environment variable always wins. When nothing was saved, this reads one small file and stops.
 */
export async function hydrateCredentials(ctx: CliContext): Promise<void> {
  const index = await readIndex(ctx.configDir);
  if (!index || index.providers.length === 0) return;
  const store = await ctx.keyStore();
  if (!store || store.id !== index.store) return;
  let config;
  try {
    config = (await ctx.manager.load()).config;
  } catch {
    return; // a broken config is reported by the command itself
  }
  const merged: Record<string, string | undefined> = { ...ctx.env };
  const saved = new Set<string>();
  for (const provider of index.providers) {
    const name = getProvider(provider)?.credentialSpec(config).envVars[0];
    if (!name || (merged[name] ?? "").trim() !== "") continue;
    try {
      const key = await store.get(provider);
      if (key) {
        merged[name] = key;
        saved.add(name);
      }
    } catch {
      /* a locked or missing keyring means no saved key this time; `zg auth status` explains */
    }
  }
  ctx.credentialEnv = merged;
  ctx.savedKeyVars = saved;
}
