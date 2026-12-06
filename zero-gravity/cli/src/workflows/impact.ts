import type { CodeIntel } from "../intelligence/code-intel";

export interface ImpactReport {
  target: string;
  dependents: { path: string; depth: number }[];
  tests: string[];
  summary: string;
}

/** Which files could be affected by changing `rel`, from the import graph (direct and indirect importers). */
export async function impactOf(intel: CodeIntel, rel: string): Promise<ImpactReport> {
  const dependents = await intel.impact(rel);
  const tests = dependents.filter((d) => /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.|_test\.|(^|\/)test_/.test(d.path)).map((d) => d.path);
  return { target: rel, dependents, tests, summary: `${dependents.length} file(s) depend on ${rel} (${tests.length} of them tests). Import-based only: calls through dynamic loading are not seen.` };
}
