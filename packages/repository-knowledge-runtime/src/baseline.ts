import {
  repositoryPathMatchesPatterns,
  canonicalJson,
  sha256,
  scanCompleteConfiguredRepositoryKnowledge,
  inspectConfiguredDocumentNormalization,
  inspectRepositoryKnowledgeCurrency,
  canonicalizationCandidateHeld,
  listCanonicalizationCandidates,
  type KnowledgeConvergenceBaseline,
} from "@lervo/repository-knowledge";
import type { ArtifactStore, OutboxStore } from "@lervo/storage-contract";

import { loadConvergenceDelegation } from "./delegation.js";
import {
  captureConvergenceSourcesWithChangedPaths,
  convergenceSourcePath,
} from "./source-capture.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { convergenceRepositoryDigest } from "./source-fingerprint.js";
import { historicalObligations } from "./historical-obligations.js";
import { settledCanonicalDispositions } from "./canonical-disposition-ledger.js";
import { loadHistoricalAcceptanceByAuthority } from "./historical-acceptance.js";
import { repositoryObservationRetention } from "./repository-observation-retention.js";
import {
  abandonProviderCallOnUpgrade,
  type UpgradePreemptionSource,
} from "./upgrade-preemption.js";

function repositoryFence(root: string): string {
  try {
    return convergenceRepositoryDigest(root);
  } catch (error) {
    if (error instanceof KnowledgeConvergenceRuntimeError) throw error;
    throw new KnowledgeConvergenceRuntimeError("knowledge_job_source_unavailable", {
      cause: error,
    });
  }
}

/**
 * The expensive repository half of discovery: complete scan, byte capture, normalization and
 * currency inspection. It reads only repository bytes, so it is reused while the repository fence
 * and the latest knowledge materialization are unchanged.
 */
async function observeConvergenceRepository(
  root: string,
  signal: AbortSignal,
  openingFence?: string,
) {
  // A caller's fence, observed synchronously right before this call, is that same opening.
  const fence = openingFence ?? repositoryFence(root);
  const { manifest, policy, scan } = await scanCompleteConfiguredRepositoryKnowledge(root, {
    signal,
  });
  signal.throwIfAborted();
  const delegation = await loadConvergenceDelegation(root);
  const policyHash = sha256(
    canonicalJson({ contract: "background-knowledge-convergence-v1", policy }),
  );
  // The obligations are the closing changed paths that the capture's snapshot hash binds.
  const { capture: after, changedPaths: afterChanged } = captureConvergenceSourcesWithChangedPaths(
    root,
    policyHash,
  );
  signal.throwIfAborted();
  const [normalization, currency, candidates] = await Promise.all([
    inspectConfiguredDocumentNormalization({ repositoryRoot: root, preparedScan: scan }),
    inspectRepositoryKnowledgeCurrency(root, { preparedScan: scan }),
    listCanonicalizationCandidates(root),
  ]);
  // One complete byte capture; the cheap repository fence proves nothing moved around it.
  if (repositoryFence(root) !== fence)
    throw new KnowledgeConvergenceRuntimeError("source_bytes_changed");
  // ADR-0715: a resident keeps this observation across cycles, so it keeps only what discovery
  // reads from the scan, each source's classification and reason, never the scanned contents.
  const sourceRecords = new Map(
    scan.sources.map((source) => [
      source.path,
      { classification: source.classification, reason: source.reason },
    ]),
  );
  return {
    fence,
    manifest,
    policy,
    sourceRecords,
    delegation,
    policyHash,
    after,
    afterChanged,
    normalization,
    currency,
    candidates,
  };
}

/**
 * A candidate the background reviewer still has to resolve. ADR-0561: one it deferred twice is
 * held as Lervo debt, shown in attention with its age, and no longer an obligation.
 */
function openCandidate(candidate: ConvergenceRepositoryObservation["candidates"][number]): boolean {
  return (
    ["candidate", "pending", "stale"].includes(candidate.observedState) &&
    !(candidate.observedState === "pending" && canonicalizationCandidateHeld(candidate))
  );
}

type ConvergenceRepositoryObservation = Awaited<ReturnType<typeof observeConvergenceRepository>>;

export async function discoverConvergenceBaseline(
  root: string,
  events: OutboxStore,
  artifacts: ArtifactStore,
  observed?: ConvergenceRepositoryObservation,
): Promise<KnowledgeConvergenceBaseline> {
  const {
    manifest,
    policy,
    sourceRecords,
    delegation,
    policyHash,
    after,
    afterChanged,
    normalization,
    currency,
    candidates,
  } = observed ?? (await observeConvergenceRepository(root, new AbortController().signal));
  const acceptance = await loadHistoricalAcceptanceByAuthority(root, manifest.projectId);
  const historical = await historicalObligations(events, artifacts, acceptance?.accepted);
  const historicalEvents = historical.events;
  const obligationPaths = new Set(
    [
      ...afterChanged,
      ...historical.paths,
      ...normalization.pendingDocuments,
      ...candidates
        .filter(openCandidate)
        .flatMap((candidate) => candidate.sourceBindings.map((binding) => binding.path)),
    ].filter(convergenceSourcePath),
  );
  const obligationSources = after.sources.filter(
    (source) => source.kind === "text" && obligationPaths.has(source.path),
  );
  // Exact bytes produced or settled by reviewed Lervo effects never return to provider review.
  const reviewedRewrites = new Map(
    normalization.records
      .filter((record) => record.status === "current" && record.recordId !== null)
      .flatMap((record) => record.reviewedRewritePaths.map((path) => [path, record.recordId!])),
  );
  const ledger = new Map(
    (
      await settledCanonicalDispositions({
        repositoryRoot: root,
        events,
        artifacts,
        projectId: manifest.projectId,
        policyHash,
        sources: obligationSources,
      })
    ).map((item) => [item.path, item.eventId]),
  );
  const settledAssessments = obligationSources.flatMap(({ path, contentHash }) => {
    const reference = ledger.get(path) ?? reviewedRewrites.get(path);
    return reference === undefined ? [] : [{ path, contentHash, reference }];
  });
  const settled = new Set(settledAssessments.map((item) => item.path));
  const assessmentPaths = [...obligationPaths].filter((path) => !settled.has(path)).sort();
  const canonicalization = candidates.filter(openCandidate).length;
  const debtCounts = {
    canonicalization,
    normalization: normalization.pendingDocuments.length,
    lifecycle: currency.reasons.length,
    historical: historicalEvents.length,
  };
  return {
    schemaVersion: 1,
    projectId: manifest.projectId,
    sourceSnapshotId: after.snapshotId,
    sourceSnapshotHash: after.snapshotHash,
    sourceCommit: after.head,
    policyHash,
    debtDigest: sha256(
      canonicalJson({
        debtCounts,
        normalizationPaths: normalization.pendingDocuments,
        candidates: candidates.map((candidate) => [
          candidate.candidateId,
          candidate.contentHash,
          candidate.observedState,
        ]),
        historicalEvents,
        assessmentPaths,
        settledAssessments,
        historyAcceptanceHash: acceptance?.contentHash ?? null,
      }),
    ),
    delegationHash: delegation?.contentHash ?? null,
    debtCounts,
    sources: after.sources,
    assessmentPaths,
    settledAssessments,
    historyAcceptanceHash: acceptance?.contentHash ?? null,
    sourceDispositions: after.sources.map((source) => {
      const record = sourceRecords.get(source.path);
      const kind =
        record?.classification === "secret_candidate" || record?.classification === "sensitive"
          ? "sensitive_local"
          : repositoryPathMatchesPatterns(source.path, policy.exclude)
            ? "policy_excluded"
            : source.kind === "opaque"
              ? "opaque_verification"
              : "semantic_source";
      return {
        path: source.path,
        contentHash: source.contentHash,
        kind,
        reason: kind === "semantic_source" ? "ordinary_source" : (record?.reason ?? kind),
      };
    }),
    normalizationPaths: normalization.pendingDocuments,
    historicalEvents,
  };
}

const DISCOVERY_ATTEMPTS = 3;

/**
 * A commit or edit landing during the complete capture invalidates only that capture. Retrying a
 * bounded number of times keeps a busy repository from failing every cycle before any stage runs.
 */
async function observeStableConvergenceRepository(
  root: string,
  openingFence: string | undefined,
  signal: AbortSignal,
): Promise<ConvergenceRepositoryObservation> {
  for (let attempt = 1; ; attempt++) {
    signal.throwIfAborted();
    try {
      // A retry follows a changed repository, so it observes its own opening fence.
      return await observeConvergenceRepository(
        root,
        signal,
        attempt === 1 ? openingFence : undefined,
      );
    } catch (error) {
      if (
        attempt >= DISCOVERY_ATTEMPTS ||
        (error as { code?: unknown } | null)?.code !== "source_bytes_changed"
      )
        throw error;
    }
  }
}

/** The latest knowledge materialization, read incrementally from the canonical event store. */
function materializationCursor(events: OutboxStore) {
  let afterSeq = 0;
  let latest = "";
  return (): string => {
    for (;;) {
      const page = events.list({
        afterSeq,
        limit: 1_000,
        types: ["knowledge.materialization.applied"],
      });
      if (page.length === 0) return latest;
      afterSeq = page.at(-1)!.seq;
      latest = page.at(-1)!.eventHash;
    }
  };
}

/**
 * ADR-0825: the repository observation only reads, so an upgrade waiting for the host abandons it
 * as it abandons a background provider call (ADR-0587). The abandoned observation is neither kept
 * nor returned; the upgrade preemption error reaches the cycle, which yields to the upgrade.
 */
async function observeUnlessUpgradeWaits(
  root: string,
  openingFence: string | undefined,
  preemption: UpgradePreemptionSource,
): Promise<ConvergenceRepositoryObservation> {
  const controller = new AbortController();
  const stop = abandonProviderCallOnUpgrade(preemption, (reason) => controller.abort(reason));
  try {
    return await observeStableConvergenceRepository(root, openingFence, controller.signal);
  } catch (error) {
    // A read that failed because it was abandoned reports the abandonment, not its own symptom.
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    await stop();
  }
}

/** ADR-0715: the resident's current repository observation, kept across its cycles. */
const retainedObservations = repositoryObservationRetention<ConvergenceRepositoryObservation>();

/**
 * Cycle-scoped discovery. ADR-0486: the expensive repository observation is reused while the
 * repository fence and the latest knowledge materialization are unchanged. A materialization can
 * rewrite ignored generated state the fence cannot see, so it always invalidates the observation.
 * Stage and assignment events only refresh the cheap event half, which previously repeated the
 * complete scan and currency inspection after every stage and kept a resident near one core.
 *
 * ADR-0715: the observation outlives the cycle. A resident woken by events that change no
 * repository byte, such as a team's turns, reuses it in its next cycle instead of scanning and
 * inspecting the unchanged repository again, for at most the retention bound.
 *
 * ADR-0825: a resident cycle passes its upgrade preemption source, so a waiting upgrade abandons a
 * repository observation in flight instead of waiting for it to finish.
 */
export function cycleScopedConvergenceDiscovery(
  root: string,
  events: OutboxStore,
  artifacts: ArtifactStore,
  now: () => number = Date.now,
  preemption: UpgradePreemptionSource = {},
): () => Promise<KnowledgeConvergenceBaseline> {
  let last: { key: string; baseline: KnowledgeConvergenceBaseline } | null = null;
  const materialization = materializationCursor(events);
  return async () => {
    let repositoryKey: string | null;
    let digest: string | undefined;
    try {
      digest = convergenceRepositoryDigest(root);
      repositoryKey = `${digest}:${materialization()}`;
    } catch {
      repositoryKey = null;
      digest = undefined;
    }
    const key =
      repositoryKey === null ? null : `${repositoryKey}:${events.latest()?.eventHash ?? ""}`;
    if (key !== null && last?.key === key) return last.baseline;
    let observation =
      repositoryKey === null ? null : retainedObservations.read(root, repositoryKey, now());
    if (observation === null) {
      observation = await observeUnlessUpgradeWaits(root, digest, preemption);
      if (repositoryKey === null) retainedObservations.forget(root);
      else retainedObservations.keep(root, repositoryKey, observation, now());
    }
    const baseline = await discoverConvergenceBaseline(root, events, artifacts, observation);
    last = key === null ? null : { key, baseline };
    return baseline;
  };
}
