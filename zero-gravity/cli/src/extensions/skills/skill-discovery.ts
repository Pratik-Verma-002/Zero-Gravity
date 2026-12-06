import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { ID_PATTERN } from "../types";

export interface Candidate {
  /** Folder name (should equal the manifest name). */
  folder: string;
  dir: string;
}

/** List sub-folders of a skills root. A missing root is normal (nothing installed there). Symbolic links are skipped. */
export async function discoverFolders(root: string): Promise<{ candidates: Candidate[]; skipped: { folder: string; reason: string }[] }> {
  const candidates: Candidate[] = [];
  const skipped: { folder: string; reason: string }[] = [];
  let names: string[];
  try {
    names = (await readdir(root)).sort();
  } catch {
    return { candidates, skipped };
  }
  for (const name of names) {
    if (name.startsWith(".")) continue;
    const dir = path.join(root, name);
    try {
      const st = await lstat(dir);
      if (st.isSymbolicLink()) {
        skipped.push({ folder: name, reason: "is a symbolic link" });
        continue;
      }
      if (!st.isDirectory()) continue;
    } catch {
      continue;
    }
    if (!ID_PATTERN.test(name)) {
      skipped.push({ folder: name, reason: "the folder name is not a valid id (use lowercase letters, digits and dashes)" });
      continue;
    }
    candidates.push({ folder: name, dir });
  }
  return { candidates, skipped };
}
