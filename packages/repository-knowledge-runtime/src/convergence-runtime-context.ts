// The convergence context of one root (ADR-0687): the checkout's, or under store authority its
// convergence view's. Both share the worker's provider, signal, and quantum; only the checkout's
// context carries the session's source observation, because it observes the checkout's files.
import type { ProjectStorage } from "@lervo/project-storage";

import {
  assertConvergenceSourceCurrent,
  assertConvergenceSourceExact,
} from "./convergence-source-fence.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";

/**
 * The convergence context for `storage`: the checkout's, or under store authority its convergence
 * view's. The view has its own files and no session observation, and shares the checkout's events
 * and provider quantum.
 */
export function convergenceRuntimeContext(
  shared: Omit<ConvergenceRuntimeContext, "assertSourceExact" | "assertSourceCurrent">,
  storage: ProjectStorage,
): ConvergenceRuntimeContext {
  const { storage: checkout, sourceObservation, ...rest } = shared;
  const built: ConvergenceRuntimeContext = {
    ...rest,
    storage,
    ...(storage === checkout && sourceObservation !== undefined ? { sourceObservation } : {}),
    assertSourceExact: (state) => assertConvergenceSourceExact(built, state),
    assertSourceCurrent: (state) => assertConvergenceSourceCurrent(built, state),
  };
  return built;
}
