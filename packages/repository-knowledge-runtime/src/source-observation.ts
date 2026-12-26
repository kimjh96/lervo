import type { ProjectStorage } from "@lervo/project-storage";

import {
  captureConvergenceSources,
  captureConvergenceSourcesWithChangedPaths,
  type ConvergenceSourceCapture,
} from "./source-capture.js";

/**
 * How convergence observes repository sources within one worker cycle.
 *
 * - `exact` always captures the repository. It fences effects and settlement, and blocks the event
 *   loop until the capture ends, so no other work of this process runs during the capture. Where a
 *   write follows only after more awaits, the write itself guards that interval (ADR-0976).
 * - `evidence` always captures the repository too, and awaits it (ADR-0976). It binds verification
 *   evidence, which no write follows until settlement fences again.
 * - `current` guards decisions. It may answer with an earlier capture only when validation proves
 *   the repository unchanged. A wrong answer costs wasted work, never an effect: the next exact
 *   fence still refuses with `source_bytes_changed`. So it awaits its capture, and a slow Git
 *   holds up only the repository that asked (ADR-0976).
 * - `noteChange` reports this process's own effect, so the next `current` captures again.
 */
export interface ConvergenceSourceObservation {
  exact(policyHash: string): ConvergenceSourceCapture;
  evidence(policyHash: string): Promise<ConvergenceSourceCapture>;
  current(policyHash: string): Promise<ConvergenceSourceCapture>;
  noteChange(): void;
}

/** Every observation is a complete capture: the behaviour of a context without a session. */
export function exactConvergenceSourceObservation(root: string): ConvergenceSourceObservation {
  const awaited = async (policyHash: string) =>
    (await captureConvergenceSourcesWithChangedPaths(root, policyHash)).capture;
  return {
    exact: (policyHash) => captureConvergenceSources(root, policyHash),
    evidence: awaited,
    current: awaited,
    noteChange: () => {},
  };
}

export function convergenceSourceObservation(context: {
  storage: Pick<ProjectStorage, "paths">;
  sourceObservation?: ConvergenceSourceObservation;
}): ConvergenceSourceObservation {
  return (
    context.sourceObservation ??
    exactConvergenceSourceObservation(context.storage.paths.repositoryRoot)
  );
}
