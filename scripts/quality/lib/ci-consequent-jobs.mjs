// The jobs of Code quality whose failure says nothing of its own about the tested tree.

/** The required check, which sums up the others. */
const AGGREGATE_JOB = "CI verification (lervo-ci-v1)";
/**
 * The jobs that only observe or report. Each can fail before its first own step, when GitHub does not
 * give a checkout or a package, and then still has no part in the verdict (ADR-1211).
 */
export const REPORTING_JOBS = new Set([
  "Test reuse shadow",
  "Keep the proofs of this run",
  "Choose tests by their proofs",
  "Compare failed tests with their proofs",
]);
/** Every job whose failure follows from another's or only observes. */
export const CONSEQUENT_JOBS = new Set([AGGREGATE_JOB, ...REPORTING_JOBS]);
