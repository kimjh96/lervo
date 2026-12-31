// The usage record of one normalization generation call (ADR-0459). The compiler makes these calls
// itself, apart from `reviewKnowledgeJson`, so each is recorded where it is admitted.
import {
  canonicalJson,
  sha256,
  type DocumentNormalizationCompilerObservation,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { recordKnowledgeWorkerMeasurement } from "./knowledge-worker-measurement.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import type { ConvergenceAssignmentAuthority } from "./workforce.js";

const NORMALIZATION_GENERATION = "normalization_generation";

/**
 * Runs one admitted call and records what it spent, once: the provider's counters, or that they are
 * unknown when the call failed or reported none. The record is no effect of the batch: the tokens
 * are spent whatever becomes of the answer, so it is written also where the source has moved on.
 */
export async function measuredNormalizationCall(input: {
  context: ConvergenceRuntimeContext;
  state: KnowledgeConvergenceInput;
  authority: ConvergenceAssignmentAuthority;
  /** Names one admission, and an admission holds one call. */
  admissionObservationHash: string;
  call: () => Promise<DocumentNormalizationCompilerObservation>;
}): Promise<DocumentNormalizationCompilerObservation> {
  const record = (usage: DocumentNormalizationCompilerObservation["usage"]) =>
    recordKnowledgeWorkerMeasurement({
      context: input.context,
      agentId: input.authority.agent.agentId,
      task: NORMALIZATION_GENERATION,
      snapshotHash: input.state.snapshotHash,
      callHash: sha256(canonicalJson([NORMALIZATION_GENERATION, input.admissionObservationHash])),
      admissionObservationHash: input.admissionObservationHash,
      usage: usage ?? null,
      // The call reads only the documents it rewrites, which the batch's receipt names.
      contextDocuments: [],
      occurredAt: new Date().toISOString(),
    });
  let observed: DocumentNormalizationCompilerObservation;
  try {
    observed = await input.call();
  } catch (error) {
    await record(null).catch((unrecorded: unknown) => {
      throw new KnowledgeConvergenceRuntimeError("measurement_unavailable", {
        cause: new AggregateError([error, unrecorded]),
      });
    });
    throw error;
  }
  await record(observed.usage);
  return observed;
}

/** Whether the call was answered or failed as it did, and only its record is missing. */
export function normalizationCallUnmeasured(error: unknown): boolean {
  return (
    error instanceof KnowledgeConvergenceRuntimeError && error.code === "measurement_unavailable"
  );
}
