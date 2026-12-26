import { admittedBackgroundContext } from "./background-provider.js";
import {
  captureConvergenceSettlementAuthority,
  assertConvergenceSettlementAuthority,
} from "./settlement-fence.js";
import { assertCanonicalReviewContextCurrent } from "@lervo/repository-context";
import {
  sha256,
  canonicalJson,
  assertNoKnowledgeMaterializationTransaction,
  reevaluatedConvergenceFailure,
  settledConvergenceFailureState,
  type KnowledgeConvergenceHost,
  type KnowledgeConvergenceInput,
  type KnowledgeConvergenceStageResult,
} from "@lervo/repository-knowledge";
import { cycleScopedConvergenceDiscovery } from "./baseline.js";
import { admissionWaitHolds } from "./stage-admission-wait.js";

/** Provider resolution waits on these; they never prove the provider unusable. */
const RESOLUTION_WAITS = new Set([
  "provider_not_admitted",
  "knowledge_capacity_unavailable",
  "knowledge_foreground_yield",
]);
import { convergencePathConflictHolds } from "./convergence-path-hold.js";
import type { ConvergenceSourceCapture } from "./source-capture.js";
import {
  convergenceSourceObservation,
  type ConvergenceSourceObservation,
} from "./source-observation.js";
import { assertConvergenceDelegation, loadConvergenceDelegation } from "./delegation.js";
import { assessCanonicalBaseline } from "./canonical-assessment.js";
import { carriedConvergenceProgress } from "./convergence-progress-carry.js";
import { reviewCanonicalBaseline } from "./canonical-review.js";
import { integrateCanonicalBaseline } from "./canonical-integration-stage.js";
import { giveTurnToCarriedNormalization } from "./normalization-batch-carry.js";
import { generateNormalizationBatch } from "./normalization-generation.js";
import { normalizationBatchPaths, normalizationTurn } from "./normalization-failed-turn.js";
import { reviewNormalizationBatch } from "./normalization-review-stage.js";
import { applyNormalizationBatch } from "./normalization-apply-stage.js";
import { prepareConvergenceLifecycle } from "./lifecycle-prefix.js";
import { verifyConvergenceLifecycle } from "./lifecycle-final.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { reviewContextFailureDetail } from "./review-context.js";
import type { ConvergenceRuntimeContext } from "./stage-context.js";
import { resolveIntegrationTarget } from "./integration-target-sync.js";
import { inspectIntegrationTargetAbsorption } from "./integration-target-absorption.js";
import { regenerateStaleReview, staleReviewContext } from "./review-context-regeneration.js";
import { inspectRetainedCanonicalIntegration } from "./canonical-integration-recovery.js";
import { releasedIntegrationStall } from "./integration-stall-release.js";
import { readConvergenceAssignmentResult } from "./convergence-stage-artifact.js";
import { LINT_FAILED, lintFailureHolds, noteLintFailureWatch } from "./stage-lint-failure.js";
import type { CanonicalBatch } from "./canonical-review.js";
import { materializationTransactionState } from "./materialization-transaction.js";
import {
  convergenceEvaluationContract,
  settledUnderEarlierContract,
} from "./evaluation-contract.js";
import {
  commitSettledOutputsAtBoundary,
  settledOutputBoundary,
} from "./settled-output-boundary.js";

/** Effect fence: a complete capture taken now. */
export function assertConvergenceSourceExact(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
): void {
  assertObservedSource(context, state, (sources) => sources.exact(state.baseline.policyHash));
}

/** Decision check: a validated observation may answer; the next exact fence guards the effect. */
export function assertConvergenceSourceCurrent(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
): void {
  assertObservedSource(context, state, (sources) => sources.current(state.baseline.policyHash));
}

function assertObservedSource(
  context: ConvergenceRuntimeContext,
  state: KnowledgeConvergenceInput,
  observe: (sources: ConvergenceSourceObservation) => ConvergenceSourceCapture,
): void {
  if (context.signal.aborted) throw new KnowledgeConvergenceRuntimeError("knowledge_cancelled");
  const observed = observe(convergenceSourceObservation(context));
  if (observed.snapshotHash !== state.snapshotHash)
    throw new KnowledgeConvergenceRuntimeError("source_bytes_changed");
  const bindings = [
    ...((
      state.stageData.candidateReview as
        { context?: { path: string; contentHash: string }[] } | undefined
    )?.context ?? []),
    ...((
      state.stageData.normalizationReview as
        { context?: { path: string; contentHash: string }[] } | undefined
    )?.context ?? []),
    ...((
      state.stageData.canonicalBatch as
        { context?: { path: string; contentHash: string }[] } | undefined
    )?.context ?? []),
  ];
  assertCanonicalReviewContextCurrent(context.storage.paths.repositoryRoot, bindings);
}

/** ADR-0825: the host's upgrade preemption also abandons a discovery's repository read. */
function hostConvergenceDiscovery(context: ConvergenceRuntimeContext) {
  const { paths, events, artifacts } = context.storage;
  return cycleScopedConvergenceDiscovery(
    paths.repositoryRoot,
    events,
    artifacts,
    Date.now,
    context,
  );
}

/** Whether a settled stall's recorded dependency still holds, so the owner keeps it parked. */
async function convergenceDependencyCurrent(
  context: ConvergenceRuntimeContext,
  discover: KnowledgeConvergenceHost["discover"],
  hash: string,
): Promise<boolean> {
  const root = context.storage.paths.repositoryRoot;
  const bytes = await context.storage.artifacts.get(`lervo-cas://sha256/${hash.slice(7)}`);
  if (sha256(bytes) !== hash)
    throw new KnowledgeConvergenceRuntimeError("knowledge_job_source_invalid");
  const dependency = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)) as {
    code?: string;
    snapshotHash?: string;
    delegationHash?: string | null;
    kind?: string;
    targetRef?: string;
    targetCommit?: string;
    evidenceHash?: string;
    reevaluateAt?: string;
    evaluationContract?: string;
    obligationId?: string;
    stage?: string;
  };
  const baseline = await discover();
  if (
    dependency.snapshotHash !== undefined &&
    dependency.snapshotHash !== baseline.sourceSnapshotHash
  )
    return false;
  if (
    dependency.delegationHash !== undefined &&
    dependency.delegationHash !== baseline.delegationHash
  )
    return false;
  // ADR-0485: a stall settled by earlier evaluation logic is reevaluated once by this logic.
  // Uncertain effects keep their own inspection; requeueing them could repeat a write.
  if (
    settledUnderEarlierContract(dependency) &&
    settledConvergenceFailureState(dependency.code ?? "") !== "recovery_required"
  )
    return false;
  if (dependency.kind === "canonical_target_preimage") {
    const authority = await loadConvergenceDelegation(root);
    if (!authority || authority.delegation.integrationTarget.ref !== dependency.targetRef)
      return false;
    const target = await resolveIntegrationTarget(root, authority.delegation.integrationTarget.ref);
    if (target !== dependency.targetCommit) return false;
    // ADR-0482: a squash merge that absorbed the ref lets integration preflight move it.
    const head = await resolveIntegrationTarget(root, "HEAD");
    return (
      head === null ||
      (await inspectIntegrationTargetAbsorption(root, target, head).catch(() => null)) === null
    );
  }
  // The attention clears once the delegated ref exists, whoever created it.
  if (dependency.code === "knowledge_integration_target_unavailable") {
    const authority = await loadConvergenceDelegation(root);
    return (
      authority !== null &&
      (await resolveIntegrationTarget(root, authority.delegation.integrationTarget.ref)) === null
    );
  }
  if (dependency.code === "knowledge_authority_unavailable") {
    const authority = await loadConvergenceDelegation(root);
    return (
      authority === null ||
      authority.delegation.state !== "active" ||
      Date.parse(authority.delegation.expiresAt) <= Date.now()
    );
  }
  if (dependency.code === "provider_not_admitted") {
    try {
      await admittedBackgroundContext(context);
      return false;
    } catch (error) {
      if (RESOLUTION_WAITS.has((error as { code: string }).code)) return true;
      throw error;
    }
  }
  if (dependency.code === "knowledge_cancelled") return context.signal.aborted;
  if (
    ["knowledge_effect_uncertain", "host_effect_uncertain"].includes(dependency.code ?? "") &&
    dependency.evidenceHash
  ) {
    // ADR-0586: a pruned failure proof leaves nothing to inspect; the stall stays in place.
    const read = await readConvergenceAssignmentResult(
      context.storage.artifacts,
      dependency.evidenceHash,
    );
    if (read.state === "invalid")
      throw new KnowledgeConvergenceRuntimeError("knowledge_effect_uncertain");
    const proof = (read.state === "available" ? (read.value ?? {}) : {}) as {
      kind?: string;
      input?: KnowledgeConvergenceInput;
      assignmentId?: unknown;
      returnedAt?: unknown;
    };
    const batch = proof.input?.stageData.canonicalBatch as CanonicalBatch | undefined;
    if (
      proof.kind === "convergence_assignment_failure" &&
      proof.input &&
      batch?.assessment.drafts.length &&
      (await inspectRetainedCanonicalIntegration(context, proof.input, batch.assessment.drafts))
    )
      return false;
    // An earlier lease's unfinished attempt on the target blocks every new generation.
    if (
      proof.kind === "convergence_assignment_failure" &&
      (await releasedIntegrationStall(root, proof))
    )
      return false;
  }
  const admissionWait = await admissionWaitHolds(context, dependency.code);
  if (admissionWait !== undefined) return admissionWait;
  if (
    [
      "knowledge_recovery_required",
      "knowledge_recovery_busy",
      "knowledge_recovery_invalid",
    ].includes(dependency.code ?? "")
  ) {
    try {
      await assertNoKnowledgeMaterializationTransaction({ repositoryRoot: root });
      return false;
    } catch {
      return true;
    }
  }
  if (dependency.code === LINT_FAILED) return lintFailureHolds(root, dependency as never);
  // An untyped or unfinished host failure may have been external: it holds until reevaluation.
  if (reevaluatedConvergenceFailure(dependency.code ?? ""))
    return Date.parse(dependency.reevaluateAt ?? "") > Date.now();
  // Semantic refusals and unknown provider resets remain content-bound until explicit reviewed change.
  // A claim refusal waits only while a holder overlaps the stage's paths.
  if (dependency.code === "assignment_path_conflict")
    return convergencePathConflictHolds(root, dependency);
  return true;
}

export function createConvergenceRuntimeHost(
  context: ConvergenceRuntimeContext,
): KnowledgeConvergenceHost {
  const root = context.storage.paths.repositoryRoot;
  const exact = (state: KnowledgeConvergenceInput) => assertConvergenceSourceExact(context, state);
  const current = (state: KnowledgeConvergenceInput) =>
    assertConvergenceSourceCurrent(context, state);
  // The owner calls `assertCurrent` right after `prepareStage` verified the same state. A
  // verification survives only while nothing but promise continuations has run; any I/O turn
  // clears it first, so no effect or wait can fall between the reused capture and its use.
  let prepared: KnowledgeConvergenceInput | null = null;
  const sourceUnlessJustPrepared = (state: KnowledgeConvergenceInput) => {
    const reuse = prepared === state;
    prepared = null;
    if (!reuse) current(state);
  };
  const discover = hostConvergenceDiscovery(context);
  return {
    discover,
    carriedStageData: (predecessor, baseline) =>
      carriedConvergenceProgress(root, predecessor, baseline),
    evaluationContract: convergenceEvaluationContract(),
    // Settlement guards the durable claim inside the event lock, so it alone stays exact here.
    assertSettlement: (state) => {
      exact(state);
      assertConvergenceSettlementAuthority(context, state);
    },
    assertCurrent: async (state) => {
      sourceUnlessJustPrepared(state);
      if (state.baseline.delegationHash !== null && state.receipts.length > 0)
        await assertConvergenceDelegation({
          repositoryRoot: root,
          projectId: state.baseline.projectId,
          expectedHash: state.baseline.delegationHash,
          provider: context.provider,
        });
      await captureConvergenceSettlementAuthority(context, state);
      current(state);
    },
    // ADR-0490: the owner's pre-stage currency check would reject a stale review context before
    // `runStage` could regenerate it, so a stale review is regenerated here first.
    prepareStage: async (stage, state) => {
      try {
        current(state);
        prepared = state;
        setImmediate(() => {
          if (prepared === state) prepared = null;
        });
        return null;
      } catch (error) {
        return staleReviewContext(error) ? regenerateStaleReview(context, state, stage) : null;
      }
    },
    dependencyCurrent: (hash) => convergenceDependencyCurrent(context, discover, hash),
    runStage: async (stage, state, assertLease): Promise<KnowledgeConvergenceStageResult> => {
      const stageContext = [
        "assessment",
        "canonical_review",
        "normalization_generation",
        "normalization_review",
      ].includes(stage)
        ? await admittedBackgroundContext(context)
        : context;
      await assertConvergenceDelegation({
        repositoryRoot: root,
        projectId: state.baseline.projectId,
        expectedHash: state.baseline.delegationHash,
        provider: stageContext.provider,
      });
      assertLease();
      try {
        current(state);
      } catch (error) {
        const regenerated = staleReviewContext(error)
          ? await regenerateStaleReview(context, state, stage)
          : null;
        if (regenerated === null) throw error;
        return regenerated;
      }
      const transaction = await materializationTransactionState(root);
      // A live owner settles on its own, so the stage retries instead of recording recovery.
      if (transaction === "busy")
        throw new KnowledgeConvergenceRuntimeError("knowledge_materialization_busy");
      if (transaction === "recovery_required")
        throw new KnowledgeConvergenceRuntimeError("knowledge_recovery_required");
      try {
        if (settledOutputBoundary(stage)) {
          const committed = await commitSettledOutputsAtBoundary(context, state, stage);
          if (committed !== null) return committed;
        }
        const turn = { context: stageContext, state, assertLease };
        switch (stage) {
          case "assessment":
            return (
              (await prepareConvergenceLifecycle(stageContext, state, assertLease)) ??
              (await giveTurnToCarriedNormalization(stageContext, state)) ??
              (await assessCanonicalBaseline(stageContext, state, assertLease))
            );
          case "canonical_review":
            return await reviewCanonicalBaseline(stageContext, state, assertLease);
          case "canonical_integration":
            return await integrateCanonicalBaseline(stageContext, state, assertLease);
          case "normalization_generation":
            return await normalizationTurn({
              ...{ ...turn, stage, paths: [] },
              run: () => generateNormalizationBatch(stageContext, state, assertLease),
            });
          case "normalization_review":
            return await normalizationTurn({
              ...{ ...turn, stage, paths: normalizationBatchPaths(state) },
              run: () => reviewNormalizationBatch(stageContext, state, assertLease),
            });
          case "normalization_apply":
            return await applyNormalizationBatch(stageContext, state, assertLease);
          case "lifecycle_verification":
            return await verifyConvergenceLifecycle(stageContext, state, assertLease);
        }
      } catch (error) {
        const failure = await noteLintFailureWatch(root, error);
        if (!(failure as { dependencyHash?: string }).dependencyHash) {
          const proof = await context.storage.artifacts.put(
            canonicalJson({
              schemaVersion: 1,
              kind: "private_stage_failure",
              obligationId: state.obligationId,
              stage,
              snapshotHash: state.snapshotHash,
              code: (failure as { code?: string }).code ?? null,
              name: failure.name,
              ...reviewContextFailureDetail(failure),
              message: failure.message.slice(0, 8192),
              stack: failure.stack?.slice(0, 16384) ?? null,
            }),
          );
          Object.assign(failure, { dependencyHash: proof.contentHash });
        }
        throw failure;
      }
    },
  };
}
