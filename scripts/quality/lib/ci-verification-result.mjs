/**
 * The run's verification status: `passed`, `failed`, or `superseded`. A `main` push run whose gate
 * found a newer `main` head is cancelled before its tests (ADR-0741, decision 1), and its receipt
 * says `superseded`: no verdict, which no reader may count as a pass or a failure. A plan, lint, or
 * build failure is judged first, so a superseded run still fails on what it did check. The ADE jobs pass
 * whenever the plan asks for them and are skipped otherwise (ADR-0800); the required check then
 * carries the ADE verdict, which a path-filtered workflow `main` did not require never did.
 */
export function aggregateCiVerification({
  coverage,
  plan,
  quality,
  build,
  tests,
  distribution,
  distributionRequired,
  ade,
  adeBrowser,
  adeRequired,
  superseded = false,
}) {
  if (!["full", "documentation_only"].includes(coverage)) return "failed";
  if (plan !== "success" || quality !== "success") return "failed";
  const expected = coverage === "full" ? "success" : "skipped";
  // The build decides that a run is superseded, so its own failure after that is still a failure.
  if (superseded) return build === expected ? "superseded" : "failed";
  if ([build, tests].some((result) => result !== expected)) return "failed";
  if (distribution !== (distributionRequired ? "success" : "skipped")) return "failed";
  if (typeof adeRequired !== "boolean") return "failed";
  const adeExpected = adeRequired ? "success" : "skipped";
  if ([ade, adeBrowser].some((result) => result !== adeExpected)) return "failed";
  return "passed";
}
