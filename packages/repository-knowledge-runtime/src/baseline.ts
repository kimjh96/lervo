import {
  compileRepositoryPathPatterns,
  canonicalJson,
  sha256,
  scanConfiguredKeepingFiles,
  inspectConfiguredDocumentNormalization,
  inspectRepositoryKnowledgeCurrency,
  canonicalizationCandidateHeld,
  showPersonHeldPublicationPages,
  withProcessCostScope,
  listCanonicalizationCandidates,
  type DocumentDerivations,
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
import { repositoryDerivationRetention } from "./repository-derivation-retention.js";
import { repositoryObservationRetention } from "./repository-observation-retention.js";
import { observeUnlessUpgradeWaits, type UpgradePreemptionSource } from "./upgrade-preemption.js";

/** The repository digest, in the scope every reading of it is counted under. */
function repositoryDigest(root: string): Promise<string> {
  return withProcessCostScope("fence", () => convergenceRepositoryDigest(root));
}

async function repositoryFence(root: string): Promise<string> {
  try {
    return await repositoryDigest(root);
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
  derivations?: DocumentDerivations,
) {
  // A caller's fence, observed right before this call, is that same opening. A change that lands
  // while the fence itself is read differs from the closing fence, so it is captured again.
  const fence = openingFence ?? (await repositoryFence(root));
  // ADR-1188: what each unchanged file came to is taken from the last scan and kept for the next.
  const { manifest, policy, ...keptReadings } = await withProcessCostScope("scan", () =>
    scanConfiguredKeepingFiles(root, { signal }),
  );
  const { scan, documentFacts } = keptReadings;
  signal.throwIfAborted();
  const delegation = await loadConvergenceDelegation(root);
  const policyHash = sha256(
    canonicalJson({ contract: "background-knowledge-convergence-v1", policy }),
  );
  // The obligations are the closing changed paths that the capture's snapshot hash binds.
  const { capture: after, changedPaths: afterChanged } =
    await captureConvergenceSourcesWithChangedPaths(root, policyHash);
  signal.throwIfAborted();
  // Currency reads the same normalization inspection, so it waits for the one made here.
  const inspected = withProcessCostScope("normalization", () =>
    inspectConfiguredDocumentNormalization({
      repositoryRoot: root,
      preparedScan: scan,
      documentFacts,
    }),
  );
  const [normalization, currency, candidates] = await Promise.all([
    inspected,
    inspected.then((preparedNormalization) =>
      withProcessCostScope("currency", () =>
        inspectRepositoryKnowledgeCurrency(root, {
          keptReadings,
          preparedNormalization,
          ...(derivations === undefined ? {} : { derivations }),
        }),
      ),
    ),
    withProcessCostScope("candidates", () => listCanonicalizationCandidates(root)),
  ]);
  // One complete byte capture; the cheap repository fence proves nothing moved around it.
  if ((await repositoryFence(root)) !== fence)
    throw new KnowledgeConvergenceRuntimeError("source_bytes_changed");
  // Only a finished observation asked for every document, so only it tells what may be dropped.
  derivations?.settle();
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
  const historical = await withProcessCostScope("history", () =>
    historicalObligations(events, artifacts, acceptance?.accepted),
  );
  const historicalEvents = historical.events;
  // ADR-0871: a document that only waits for normalization has no observed change to assess; its
  // own reviewed normalization stages take it, so it never holds them behind canonical review.
  const obligationPaths = new Set(
    [
      ...afterChanged,
      ...historical.paths,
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
      await withProcessCostScope("dispositions", () =>
        settledCanonicalDispositions({
          repositoryRoot: root,
          events,
          artifacts,
          projectId: manifest.projectId,
          policyHash,
          sources: obligationSources,
        }),
      )
    ).map((item) => [item.path, item.eventId]),
  );
  const settledAssessments = obligationSources.flatMap(({ path, contentHash }) => {
    const reference = ledger.get(path) ?? reviewedRewrites.get(path);
    return reference === undefined ? [] : [{ path, contentHash, reference }];
  });
  const settled = new Set(settledAssessments.map((item) => item.path));
  const assessmentPaths = [...obligationPaths].filter((path) => !settled.has(path)).sort();
  const excluded = compileRepositoryPathPatterns(policy.exclude);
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
          : excluded(source.path)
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
        retainedDerivations.of(root),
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

/** ADR-0715: the resident's current repository observation, kept across its cycles. */
const retainedObservations = repositoryObservationRetention<ConvergenceRepositoryObservation>();

/** ADR-1045: what each document came to, so an edit derives only the documents it changed. */
const retainedDerivations = repositoryDerivationRetention();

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
    // ADR-0927: before the fence and any plan, which a page a person replaced would block.
    await withProcessCostScope("publication_pages", () => showPersonHeldPublicationPages(root));
    let repositoryKey: string | null;
    let digest: string | undefined;
    try {
      digest = await repositoryDigest(root);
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
      observation = await observeUnlessUpgradeWaits(preemption, (upgrade) =>
        observeStableConvergenceRepository(root, digest, upgrade),
      );
      if (repositoryKey === null) retainedObservations.forget(root);
      else retainedObservations.keep(root, repositoryKey, observation, now());
    }
    const baseline = await discoverConvergenceBaseline(root, events, artifacts, observation);
    last = key === null ? null : { key, baseline };
    return baseline;
  };
}
