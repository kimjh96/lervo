// The jobs of Code quality whose failure says nothing of its own about the tested tree.
import { REQUIRED_CHECK } from "./ci-main-moved.mjs";

/**
 * The jobs that only observe or report. Each can fail before its first own step, when GitHub does not
 * give a checkout or a package, and then still has no part in the verdict (ADR-0565).
 */
export const REPORTING_JOBS = new Set(["Test reuse shadow"]);
/** Every job whose failure follows from another's or only observes: the required check sums up the others. */
export const CONSEQUENT_JOBS = new Set([REQUIRED_CHECK, ...REPORTING_JOBS]);
