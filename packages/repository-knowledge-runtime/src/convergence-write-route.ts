// Convergence as an authority-aware writer (ADR-0687, rollout step 4 and its follow-up).
// Canonicalization and normalization write repository documents and their records while the
// repository holds its knowledge. Once the store holds it, Lervo never writes repository bytes on
// its own: convergence runs with the store, which keeps its results as proposals and records. A
// checkout whose event writer cannot write the store writes nothing and waits, and so does one
// whose store cannot be read; their results are rebuildable, so nothing is lost while they wait.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  processKnowledgeConvergence,
  type KnowledgeConvergenceHost,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";

import {
  convergenceKnowledgeStoreAt,
  type ConvergenceKnowledgeStore,
} from "./convergence-store-results.js";
import {
  KNOWLEDGE_WRITER_UPGRADE_PENDING,
  readKnowledgeOwnerWriteRoute,
  type KnowledgeOwnerWriteRoute,
} from "./knowledge-write-route.js";
import { withPendingKnowledgeProposals } from "./knowledge-proposal-debt.js";
import { inspectConvergenceDebt } from "./status.js";

/** The store could not be read, so where convergence may write is unknown; it does not guess. */
export const KNOWLEDGE_STORE_UNREADABLE = "knowledge_store_unreadable";

/**
 * What convergence reports while it may not write: nothing outstanding stays as it is; otherwise it
 * waits, with the reason the route gives. `null` is a store that could not be read.
 */
export function convergenceWaitingStatus(
  status: KnowledgeConvergenceStatus,
  route: Extract<KnowledgeOwnerWriteRoute, { route: "held" }> | null,
): KnowledgeConvergenceStatus {
  if (status.state === "idle" || status.state === "current") return status;
  return {
    ...status,
    state: "waiting_authority",
    reason: route === null ? KNOWLEDGE_STORE_UNREADABLE : KNOWLEDGE_WRITER_UPGRADE_PENDING,
  };
}

/**
 * Runs convergence where the route says: over the repository (`undefined`), or with the store once
 * it holds the knowledge. A held route or an unreadable store reports why it waits instead.
 */
export async function runConvergenceByWriteRoute(
  storage: ProjectStorage,
  run: (
    knowledgeStore: ConvergenceKnowledgeStore | undefined,
  ) => Promise<KnowledgeConvergenceStatus>,
): Promise<KnowledgeConvergenceStatus> {
  const root = storage.paths.repositoryRoot;
  const route = await readKnowledgeOwnerWriteRoute(root).catch(() => null);
  if (route?.route === "repository") return run(undefined);
  if (route?.route === "store")
    return withPendingKnowledgeProposals(await run(convergenceKnowledgeStoreAt(root)), root);
  return convergenceWaitingStatus((await inspectConvergenceDebt(storage)).status, route);
}

/** One convergence turn of the worker over `storage`, with a host built for the route. */
export function processConvergenceByWriteRoute(
  input: Omit<
    Parameters<typeof processKnowledgeConvergence>[0],
    "events" | "artifacts" | "host"
  > & {
    storage: ProjectStorage;
    host: (knowledgeStore: ConvergenceKnowledgeStore | undefined) => KnowledgeConvergenceHost;
  },
): Promise<KnowledgeConvergenceStatus> {
  const { storage, host, ...options } = input;
  return runConvergenceByWriteRoute(storage, (knowledgeStore) =>
    processKnowledgeConvergence({
      ...options,
      host: host(knowledgeStore),
      events: storage.events,
      artifacts: storage.artifacts,
    }),
  );
}
