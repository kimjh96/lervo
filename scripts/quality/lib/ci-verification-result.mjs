/**
 * The run's verification status: `passed`, `failed`, or `superseded`. A `main` push run whose gate
 * found a newer `main` head is cancelled before its tests (ADR-0741, decision 1), and its receipt
 * says `superseded`: no verdict, which no reader may count as a pass or a failure.
 */
export function aggregateCiVerification({
  coverage,
  plan,
  quality,
  build,
  tests,
  distribution,
  distributionRequired,
  superseded = false,
}) {
  if (superseded) return "superseded";
  if (!["full", "documentation_only"].includes(coverage)) return "failed";
  if (plan !== "success" || quality !== "success") return "failed";
  const expected = coverage === "full" ? "success" : "skipped";
  if ([build, tests].some((result) => result !== expected)) return "failed";
  if (distribution !== (distributionRequired ? "success" : "skipped")) return "failed";
  return "passed";
}
