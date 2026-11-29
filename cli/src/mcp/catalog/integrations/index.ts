import type { CatalogEntry } from "../types";
import { CLOUD } from "./cloud";
import { DATA } from "./data";
import { DEV } from "./dev";
import { PRODUCTIVITY } from "./productivity";
import { SOURCE_CONTROL } from "./source-control";

export const BUILT_IN_ENTRIES: readonly CatalogEntry[] = [...SOURCE_CONTROL, ...CLOUD, ...DATA, ...DEV, ...PRODUCTIVITY];
