import { writerEventSchemaVersion } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  assertNoKnowledgeMaterializationTransaction,
  inspectKnowledgeConvergenceStatus,
  replayKnowledgeConvergence,
  type KnowledgeConvergenceReplay,
  type KnowledgeConvergenceStatus,
  uncountedConvergenceStatus,
} from "@lervo/repository-knowledge";
import { discoverConvergenceBaseline } from "./baseline.js";
import { readConvergenceOwnerFence } from "./convergence-owner-fence.js";
import { inspectKnowledgeResidentHealth } from "./resident-health.js";
import { materializationTransactionState } from "./materialization-transaction.js";
import {
  convergenceMaterializationBusyStatus,
  convergenceRecoveryStatus,
} from "./recovery-status.js";
import { withNormalizationBacklog } from "./normalization-backlog.js";
import { withNormalizationScopeGap } from "./normalization-scope-gap.js";
import { withParkedSourcesStatus } from "./convergence-parking.js";
import { withVerificationChangesStatus } from "./verification-source-changes.js";
import { withStopCauseStatus } from "./stage-failure-cause.js";
import { readMaintenanceObservation } from "./maintenance-observation.js";
import { knowledgeStoreViewInspectionStorage } from "./knowledge-store-view-inspection.js";

/**
 * The status the canonical queue and its evidence hold, with the debt a repository scan counted.
 * It reads no repository file, so it can be taken again between scans.
 */
export function convergenceQueueStatus(
  storage: ProjectStorage,
  counted: Pick<KnowledgeConvergenceStatus, "debtCounts" | "lastCountedDebt">,
  replay: KnowledgeConvergenceReplay,
  now = new Date(),
): Promise<KnowledgeConvergenceStatus> {
  const status = inspectKnowledgeConvergenceStatus({
    events: storage.events,
    baseline: counted,
    writableEventSchemaVersion: writerEventSchemaVersion(storage.writableEventSchemaVersion),
    rows: replay(),
    now,
  });
  return withNormalizationScopeGap(storage, status, replay)
    .then((next) => withParkedSourcesStatus(storage, next, replay))
    .then((next) => withVerificationChangesStatus(storage, next, replay))
    .then((next) => withStopCauseStatus(storage, next, replay))
    .then((next) => withNormalizationBacklog(storage, next));
}

/**
 * Read-only debt detection: currency, normalization, and candidate inspection without a baseline
 * event, provider call, document write, or commit. Non-owner hosts run only this.
 */
export async function inspectConvergenceDebt(
  checkoutStorage: ProjectStorage,
): Promise<{ status: KnowledgeConvergenceStatus; baselineCurrent: boolean }> {
  // Under store authority convergence runs in the checkout's view; its debt is read there too.
  const storage = await knowledgeStoreViewInspectionStorage(checkoutStorage);
  try {
    await assertNoKnowledgeMaterializationTransaction({
      repositoryRoot: storage.paths.repositoryRoot,
    });
  } catch (error) {
    if ((error as { code?: string }).code !== "knowledge_recovery_required") throw error;
    // Only a journal whose owner is gone needs recovery. One whose owner still runs, or one that
    // settled since the check above, is a write in progress, not an interrupted one (#836).
    const interrupted =
      (await materializationTransactionState(storage.paths.repositoryRoot)) === "recovery_required";
    return {
      status: interrupted
        ? convergenceRecoveryStatus(storage)
        : convergenceMaterializationBusyStatus(storage),
      baselineCurrent: false,
    };
  }
  const baseline = await discoverConvergenceBaseline(
    storage.paths.repositoryRoot,
    storage.events,
    storage.artifacts,
  );
  const rows = replayKnowledgeConvergence(storage.events);
  const status = await convergenceQueueStatus(storage, baseline, () => rows);
  return {
    status,
    baselineCurrent:
      status.lastVerifiedCurrency?.snapshotHash === baseline.sourceSnapshotHash &&
      Object.values(baseline.debtCounts).every((count) => count === 0),
  };
}

export async function inspectAutonomousKnowledgeStatus(storage: ProjectStorage) {
  const root = storage.paths.repositoryRoot;
  const { status, baselineCurrent } = await inspectConvergenceDebt(storage);
  return {
    ...status,
    worker: await inspectKnowledgeResidentHealth(root),
    owner: (await readConvergenceOwnerFence(root))?.verdict ?? null,
    baselineCurrent,
  };
}

/** How long an observation still describes what it looked at. */
const OBSERVATION_VALID_MILLISECONDS = 900_000;

/** Metadata only. Cached verification is historical and cannot authorize an effect. */
export async function readAutonomousKnowledgeStatus(
  storage: Pick<ProjectStorage, "paths" | "manifest">,
  now = new Date(),
) {
  const root = storage.paths.repositoryRoot;
  const [observation, worker, fence] = await Promise.all([
    readMaintenanceObservation(root, storage.manifest.projectId),
    inspectKnowledgeResidentHealth(root, now).catch(() => ({
      status: "degraded" as const,
      state: null,
      heartbeatAt: null,
      reason: "maintenance_health_unavailable",
    })),
    readConvergenceOwnerFence(root),
  ]);
  const owner = fence?.verdict ?? null;
  const sameOwner =
    observation !== null &&
    observation.ownerGeneration === (owner?.holder?.generation ?? null) &&
    observation.ownerHostHash === (owner?.hostHash ?? null);
  // A host that does not own convergence never retries its own old obligation, so its local
  // observation describes that leftover, not the owner's live state: report it as stale.
  const ownedElsewhere = owner?.reason === "convergence_owner_elsewhere";
  const age =
    observation === null ? null : Math.max(0, now.getTime() - Date.parse(observation.observedAt));
  const observedNow = sameOwner && !ownedElsewhere && age! <= OBSERVATION_VALID_MILLISECONDS;
  // ADR-1213: what an older observation counted is the last count, not what waits now.
  const counted =
    observation === null || observedNow
      ? observation?.status
      : uncountedConvergenceStatus(null, observation);
  const status = counted ?? {
    transport: "ready" as const,
    state: "attention_required" as const,
    debtCounts: null,
    outstanding: null,
    oldestAgeMilliseconds: null,
    activeStage: null,
    reason: "maintenance_observation_unavailable",
    lastVerifiedCurrency: null,
  };
  return {
    schemaVersion: 2,
    kind: "knowledge_maintenance.status",
    ...status,
    worker,
    owner,
    baselineCurrent: false,
    observation: {
      schemaVersion: 1,
      coverage: observation === null ? "unknown" : observedNow ? "observed" : "stale",
      observedAt: observation?.observedAt ?? null,
      ageMilliseconds: age,
      verifiedAt: observation?.verifiedAt ?? null,
      source:
        observation === null ? "unknown" : owner?.role === "owner" && sameOwner ? "owner" : "local",
      ownerGeneration: observation?.ownerGeneration ?? null,
      reason:
        observation === null
          ? "maintenance_observation_unavailable"
          : ownedElsewhere
            ? "maintenance_owner_elsewhere"
            : !sameOwner
              ? "maintenance_owner_changed"
              : "maintenance_currency_unverified",
    },
  };
}
