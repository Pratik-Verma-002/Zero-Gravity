import { lstat, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describeExtensionError } from "../errors";
import type { Scope } from "../types";
import { AGENT_EXTENSIONS, parseAgentDefinition } from "./agent-validator";
import type { AgentRecord, BrokenAgent } from "./agent-types";

const MAX_BYTES = 64 * 1024;

/** Read agent definition files (`<id>.yaml`, `.yml` or `.json`) from one folder. A missing folder is normal. */
export async function loadAgentDir(dir: string, scope: Scope): Promise<{ records: AgentRecord[]; broken: BrokenAgent[] }> {
  const records: AgentRecord[] = [];
  const broken: BrokenAgent[] = [];
  let names: string[];
  try {
    names = (await readdir(dir)).sort();
  } catch {
    return { records, broken };
  }
  for (const name of names) {
    const ext = path.extname(name);
    if (!(AGENT_EXTENSIONS as readonly string[]).includes(ext)) continue;
    const file = path.join(dir, name);
    try {
      const st = await lstat(file);
      if (st.isSymbolicLink() || !st.isFile()) throw new Error("it is not a regular file");
      if (st.size > MAX_BYTES) throw new Error("it is larger than 64 KB");
      const def = parseAgentDefinition(await readFile(file, "utf8"), name);
      if (path.basename(name, ext) !== def.id) throw new Error(`the file name must be "${def.id}${ext}" (it matches the id)`);
      records.push({ id: def.id, scope, file, def });
    } catch (err) {
      broken.push({ scope, file, id: path.basename(name, ext), message: describeExtensionError(err) });
    }
  }
  return { records, broken };
}
