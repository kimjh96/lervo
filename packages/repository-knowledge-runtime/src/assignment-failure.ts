import {
  completeAssignment,
  reopenAssignment,
  type WorkforceAssignment,
} from "@lervo/agent-workforce";
import { canonicalJson, putConvergenceInput } from "@lervo/repository-knowledge";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  convergenceEvaluationContract,
  settledUnderEarlierContract,
} from "./evaluation-contract.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { recordConvergenceWorkforceEvent } from "./workforce-event.js";
import type { KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { operatingContractHash } from "@lervo/work-controller";
import { reviewContextFailureDetail } from "./review-context.js";
import { readConvergenceAssignmentResult } from "./convergence-stage-artifact.js";

/**
 * A failed convergence assignment is reopened at most this many attempts under one evaluation
 * logic. ADR-0519: a failure that earlier logic judged gets one more attempt under new logic.
 */
export const CONVERGENCE_ASSIGNMENT_ATTEMPT_LIMIT = 16;

/** Failure bookkeeping returns only the exact lease; it grants no source-write authority. */
export async function failConvergenceAssignment(input: {
  storage: ProjectStorage;
  assignment: WorkforceAssignment;
  error: unknown;
  state: KnowledgeConvergenceInput;
  assertLease(): void;
}): Promise<void> {
  const { assignment, storage } = input;
  input.assertLease();
  const raw = (input.error as { code?: unknown } | null)?.code;
  const code =
    typeof raw === "string" && /^[a-z][a-z0-9_]{1,99}$/u.test(raw)
      ? raw
      : "knowledge_job_transient_failure";
  const cause = input.error instanceof Error ? input.error.cause : undefined;
  const causeCode = cause instanceof Error ? (cause as Error & { code?: unknown }).code : undefined;
  const proof = await storage.artifacts.put(
    canonicalJson({
      schemaVersion: 1,
      kind: "convergence_assignment_failure",
      evaluationContract: convergenceEvaluationContract(),
      assignmentId: assignment.assignmentId,
      assignmentHash: operatingContractHash(assignment),
      // ADR-0667: a referenced obligation names the failed state by digest instead of a copy.
      ...(input.state.baselineArtifactHash === undefined
        ? { input: input.state }
        : {
            inputReference: (await putConvergenceInput(storage.artifacts, input.state)).contentHash,
          }),
      inputArtifactHash: assignment.convergence!.inputArtifactHash,
      leaseId: assignment.lease!.leaseId,
      leaseGeneration: assignment.lease!.generation,
      code,
      ...reviewContextFailureDetail(input.error),
      evidenceHash: /^sha256:[a-f0-9]{64}$/u.test(
        String((input.error as { dependencyHash?: unknown } | null)?.dependencyHash),
      )
        ? (input.error as { dependencyHash: string }).dependencyHash
        : null,
      returnedAt: new Date().toISOString(),
      message: input.error instanceof Error ? input.error.message.slice(0, 8192) : null,
      privateCause:
        cause instanceof Error
          ? {
              name: cause.name.slice(0, 100),
              code: typeof causeCode === "string" ? causeCode.slice(0, 100) : null,
              message: cause.message.slice(0, 8192),
            }
          : null,
    }),
  );
  input.assertLease();
  await completeAssignment({
    repositoryRoot: storage.paths.repositoryRoot,
    assignmentId: assignment.assignmentId,
    agentId: assignment.lease!.agentId,
    leaseId: assignment.lease!.leaseId,
    verificationStatus: "failed",
    failureCode: code,
    resultArtifacts: [
      { artifactId: `art_${proof.contentHash.slice(7, 39)}`, contentHash: proof.contentHash },
    ],
    recordEvent: (event) => recordConvergenceWorkforceEvent(storage, event),
  });
  if (input.error instanceof Error)
    Object.assign(input.error, { dependencyHash: proof.contentHash });
}

/** The owner calls this only after source, delegation and any stopped dependency are current. */
export async function retryConvergenceAssignment(
  storage: ProjectStorage,
  assignment: WorkforceAssignment,
): Promise<WorkforceAssignment> {
  if (assignment.status !== "failed" || assignment.convergence == null || assignment.lease !== null)
    throw new KnowledgeConvergenceRuntimeError("knowledge_effect_uncertain");
  const artifact = assignment.resultArtifacts[0];
  if (!artifact) throw new KnowledgeConvergenceRuntimeError("knowledge_effect_uncertain");
  // ADR-0586: a pruned failure proof cannot show what the failed attempt did.
  const proof = await readConvergenceAssignmentResult(storage.artifacts, artifact.contentHash);
  if (proof.state !== "available")
    throw new KnowledgeConvergenceRuntimeError("knowledge_effect_uncertain");
  if (
    (assignment.recovery?.attemptNumber ?? 1) >= CONVERGENCE_ASSIGNMENT_ATTEMPT_LIMIT &&
    !settledUnderEarlierContract((proof.value ?? {}) as { evaluationContract?: unknown })
  )
    throw new KnowledgeConvergenceRuntimeError("knowledge_retry_exhausted");
  let afterSeq = 0;
  let terminal: ReturnType<typeof storage.events.get> = null;
  for (;;) {
    const page = storage.events.list({ afterSeq, limit: 512 });
    if (!page.length) break;
    for (const event of page)
      if (
        event.type === "assignment.completed" &&
        event.payload.assignmentId === assignment.assignmentId &&
        event.payload.status === "failed" &&
        event.occurredAt === assignment.updatedAt &&
        Array.isArray(event.payload.artifactHashes) &&
        event.payload.artifactHashes.includes(artifact.contentHash)
      )
        terminal = event;
    afterSeq = page.at(-1)!.seq;
  }
  if (!terminal) throw new KnowledgeConvergenceRuntimeError("knowledge_effect_uncertain");
  return reopenAssignment({
    repositoryRoot: storage.paths.repositoryRoot,
    assignmentId: assignment.assignmentId,
    now: new Date(),
    recovery: {
      kind: "retry",
      predecessorAssignmentHash: operatingContractHash(assignment),
      responsibilityHash: operatingContractHash(assignment.convergence),
      sourceRunId: terminal.runId,
      terminalEventId: terminal.eventId,
      reviewEventId: null,
      predecessorLeaseGeneration: assignment.lastLeaseGeneration!,
      attemptNumber: (assignment.recovery?.attemptNumber ?? 1) + 1,
    },
    recordEvent: (event) => recordConvergenceWorkforceEvent(storage, event),
  });
}
