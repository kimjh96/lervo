import type { ContinuityOwnerHostObservation } from "./continuity-findings.js";
import type { ConvergenceOwnerHost } from "./convergence-owner-host.js";
import type { ConvergenceOwnerHostDerivationResult } from "./convergence-owner-host-derivation.js";

/** Pure: the owner-host outcome the state records and findings read. */
export function ownerHostObservation(
  derivation: ConvergenceOwnerHostDerivationResult | null,
  host: ConvergenceOwnerHost | null,
): ContinuityOwnerHostObservation {
  const state: ContinuityOwnerHostObservation["state"] =
    host === null || derivation === null || derivation.derivation.status === "invalid"
      ? "invalid"
      : derivation.derivation.status === "operator"
        ? "operator"
        : host.config.coordination.mode;
  return {
    state,
    // ADR-0694: no Hub coordinates are probed, so no Hub cause is recorded.
    hubFailureCode: null,
    // ADR-0694: a standalone owner publishes as a Hub owner did.
    publication:
      host === null
        ? "not_applicable"
        : host.config.publication === undefined
          ? "unavailable"
          : "configured",
  };
}
