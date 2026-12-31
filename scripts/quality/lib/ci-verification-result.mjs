import { LANDED_COVERAGE } from "./ci-change-classification.mjs";

/**
 * The run's verification status: `passed` or `failed`. The ADE jobs pass
 * whenever the plan asks for them and are skipped otherwise (ADR-0800); the required check then
 * carries the ADE verdict, which a path-filtered workflow `main` did not require never did. A push
 * that takes a landing's pass runs only the quality job (ADR-1187).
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
}) {
  if (!["full", "documentation_only", LANDED_COVERAGE].includes(coverage)) return "failed";
  if (plan !== "success" || quality !== "success") return "failed";
  const expected = coverage === "full" ? "success" : "skipped";
  if ([build, tests].some((result) => result !== expected)) return "failed";
  if (distribution !== (distributionRequired ? "success" : "skipped")) return "failed";
  if (typeof adeRequired !== "boolean") return "failed";
  const adeExpected = adeRequired ? "success" : "skipped";
  if ([ade, adeBrowser].some((result) => result !== adeExpected)) return "failed";
  return "passed";
}
