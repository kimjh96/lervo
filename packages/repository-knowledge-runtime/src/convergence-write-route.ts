// Convergence as an authority-aware writer (ADR-0687, rollout step 4). Canonicalization and
// normalization write repository documents and their records. Once the store holds the project's
// knowledge, Lervo never writes repository bytes on its own, and a checkout whose event writer
// cannot write the store writes nothing either. Both wait instead, and say why; their results are
// rebuildable, so nothing is lost while they wait.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  processKnowledgeConvergence,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";

import {
  KNOWLEDGE_WRITER_UPGRADE_PENDING,
  readKnowledgeOwnerWriteRoute,
  type KnowledgeOwnerWriteRoute,
} from "./knowledge-write-route.js";
import { inspectConvergenceDebt } from "./status.js";

/** Convergence under the store's authority: its results become store proposals in a later step. */
export const KNOWLEDGE_STORE_CONVERGENCE_WAITING = "knowledge_store_convergence_pending";
/** The store could not be read, so where convergence may write is unknown; it does not guess. */
export const KNOWLEDGE_STORE_UNREADABLE = "knowledge_store_unreadable";

/**
 * What convergence reports while it may not write: nothing outstanding stays as it is; otherwise it
 * waits, with the reason the route gives. `null` is a store that could not be read.
 */
export function convergenceWaitingStatus(
  status: KnowledgeConvergenceStatus,
  route: KnowledgeOwnerWriteRoute | null,
): KnowledgeConvergenceStatus {
  if (status.state === "idle" || status.state === "current") return status;
  return {
    ...status,
    state: "waiting_authority",
    reason:
      route === null
        ? KNOWLEDGE_STORE_UNREADABLE
        : route.route === "held"
          ? KNOWLEDGE_WRITER_UPGRADE_PENDING
          : KNOWLEDGE_STORE_CONVERGENCE_WAITING,
  };
}

/** Runs convergence while the repository holds its knowledge; otherwise reports why it waits. */
export async function runConvergenceByWriteRoute(
  storage: ProjectStorage,
  run: () => Promise<KnowledgeConvergenceStatus>,
): Promise<KnowledgeConvergenceStatus> {
  const route = await readKnowledgeOwnerWriteRoute(storage.paths.repositoryRoot).catch(() => null);
  if (route?.route === "repository") return run();
  return convergenceWaitingStatus((await inspectConvergenceDebt(storage)).status, route);
}

/**
 * One convergence turn of the worker over `storage`: canonicalization and normalization run only
 * while the repository holds its knowledge.
 */
export function processConvergenceByWriteRoute(
  input: Omit<Parameters<typeof processKnowledgeConvergence>[0], "events" | "artifacts"> & {
    storage: ProjectStorage;
  },
): Promise<KnowledgeConvergenceStatus> {
  const { storage, ...options } = input;
  return runConvergenceByWriteRoute(storage, () =>
    processKnowledgeConvergence({
      ...options,
      events: storage.events,
      artifacts: storage.artifacts,
    }),
  );
}
