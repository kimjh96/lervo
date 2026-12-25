import type { ProjectStorage } from "@lervo/project-storage";

import {
  captureConvergenceSources,
  captureConvergenceSourcesWithChangedPaths,
  type ConvergenceSourceCapture,
} from "./source-capture.js";

/**
 * How convergence observes repository sources within one worker cycle.
 *
 * - `exact` always captures the repository. It fences effects and settlement, with no unrelated
 *   await between it and the guarded write. It blocks the event loop until the capture ends:
 *   an await would let other work run between its first read and that write (ADR-0974).
 * - `evidence` always captures the repository too, and awaits it (ADR-0974). It binds verification
 *   evidence, which no write follows until settlement fences again.
 * - `current` guards decisions. It may answer with an earlier capture only when validation proves
 *   the repository unchanged. A wrong answer costs wasted work, never an effect: the next exact
 *   fence still refuses with `source_bytes_changed`. So it awaits its capture, and a slow Git
 *   holds up only the repository that asked (ADR-0974).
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
