// The usage record of one provider call of a knowledge stage (ADR-0459): a review call, or a
// generation call the normalization compiler makes itself. Both are recorded where the call ends.
import { canonicalJson, sha256, type KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import type { ProviderJsonUsage } from "@lervo/repository-knowledge-compiler";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { recordKnowledgeWorkerMeasurement } from "./knowledge-worker-measurement.js";
import type { SemanticReviewContextDocument } from "./review-context.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import type { ConvergenceAssignmentAuthority } from "./workforce.js";

/** A call that failed, and whose record could not be stored either. */
export class UnrecordedKnowledgeCallError extends KnowledgeConvergenceRuntimeError {
  constructor(
    /** What the provider call itself failed with. */
    readonly callFailure: unknown,
    unrecorded: unknown,
  ) {
    super("measurement_unavailable", { cause: new AggregateError([callFailure, unrecorded]) });
    this.name = "UnrecordedKnowledgeCallError";
  }
}

/**
 * Runs one admitted call and records what it spent, once: the provider's counters, or that they are
 * unknown when the call failed or reported none. The record is no effect of the stage: the tokens
 * are spent whatever becomes of the answer, so it is written also where the source has moved on.
 */
export async function measuredKnowledgeCall<T extends { usage?: ProviderJsonUsage | null }>(input: {
  context: ConvergenceRuntimeContext;
  state: KnowledgeConvergenceInput;
  authority: ConvergenceAssignmentAuthority;
  task: string;
  /** Names one admission, and an admission holds one call. */
  admissionObservationHash: string;
  /** The canonical context Lervo loaded for this call. */
  contextDocuments: readonly SemanticReviewContextDocument[];
  call: () => Promise<T>;
}): Promise<T> {
  const record = (usage: ProviderJsonUsage | null) =>
    recordKnowledgeWorkerMeasurement({
      context: input.context,
      agentId: input.authority.agent.agentId,
      task: input.task,
      snapshotHash: input.state.snapshotHash,
      callHash: sha256(canonicalJson([input.task, input.admissionObservationHash])),
      admissionObservationHash: input.admissionObservationHash,
      usage,
      contextDocuments: input.contextDocuments,
      occurredAt: new Date().toISOString(),
    });
  let observed: T;
  try {
    observed = await input.call();
  } catch (error) {
    await record(null).catch((unrecorded: unknown) => {
      throw new UnrecordedKnowledgeCallError(error, unrecorded);
    });
    throw error;
  }
  await record(observed.usage ?? null);
  return observed;
}

/** Whether the call was answered or failed as it did, and only its record is missing. */
export function knowledgeCallUnmeasured(error: unknown): boolean {
  return (
    error instanceof KnowledgeConvergenceRuntimeError && error.code === "measurement_unavailable"
  );
}
