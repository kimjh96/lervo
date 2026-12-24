// Leaving a hook's delivery for the observer (delivery, "Observing injection and use"): whatever
// happens to the file that waits, the hook gives and records its delivery (ADR-0900). A file that
// could not be written leaves the delivery without an observation, so the failure is kept beside
// the observer's own until a later delivery is kept.
import { lstat } from "node:fs/promises";

import {
  keepKnowledgeObserverStep,
  knowledgeObserverFailureCode,
} from "./knowledge-observer-failures.js";
import {
  keepPendingKnowledgeObservation,
  type KnowledgeObservationTarget,
  type PendingKnowledgeObservation,
} from "./terminal-knowledge-pending-observations.js";

/**
 * How long the transcript is before a hook answers: only what follows can show the answer. A
 * session's first hook comes before the provider creates the file, which then starts at 0.
 */
export const transcriptLengthBefore = (transcriptPath: string): Promise<number> =>
  lstat(transcriptPath).then(
    (stats) => stats.size,
    () => 0,
  );

/**
 * Leaves `pending` for the observer and never throws. When the failure cannot be kept either, the
 * delivery's own record stands without an observation, which reads as not observed.
 */
export async function leaveForObservation(
  evidenceRoot: string,
  target: KnowledgeObservationTarget,
  pending: PendingKnowledgeObservation,
  now: Date,
): Promise<void> {
  try {
    const kept = await keepPendingKnowledgeObservation(evidenceRoot, target, pending);
    if (kept) await keepKnowledgeObserverStep(evidenceRoot, "delivery", null, now);
  } catch (error) {
    await keepKnowledgeObserverStep(
      evidenceRoot,
      "delivery",
      knowledgeObserverFailureCode(error),
      now,
    ).catch(() => undefined);
  }
}
