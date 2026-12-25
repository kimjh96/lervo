import type { ParkedConvergenceSource } from "./convergence-parking.js";

export interface CanonicalCoverage {
  path: string;
  contentHash: string;
  disposition: string;
}

/** Whether canonical review settled the exact bytes of every expected source that is not parked. */
export function canonicalCoverageComplete(
  coverage: readonly CanonicalCoverage[],
  expectedSources: readonly { path: string; contentHash: string }[],
  parked: readonly ParkedConvergenceSource[],
): boolean {
  const parkedCanonical = new Set(
    parked.filter((item) => item.stage === "canonical").map((item) => item.path),
  );
  const coveredSources = expectedSources.filter((source) => !parkedCanonical.has(source.path));
  return (
    coverage.length === coveredSources.length &&
    new Set(coverage.map((item) => item.path)).size === coveredSources.length &&
    coveredSources.every((source) =>
      coverage.some(
        (item) =>
          item.path === source.path &&
          item.contentHash === source.contentHash &&
          ["no_change", "covered", "candidate"].includes(item.disposition),
      ),
    )
  );
}
