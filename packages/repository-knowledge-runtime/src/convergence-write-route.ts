// Convergence as an authority-aware writer (ADR-0687). Canonicalization and normalization write
// repository documents and their records while the repository holds its knowledge. Once the store
// holds it, they run in the checkout's convergence view instead, and harvest stores their verified
// results as store items and document proposals; Lervo never writes the checkout's bytes on its
// own. A checkout whose event writer cannot write those results, or a store that cannot be read,
// waits and says why; convergence results are rebuildable, so nothing is lost while it waits.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  processKnowledgeConvergence,
  type KnowledgeConvergenceHost,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";

import {
  retireKnowledgeStoreView,
  runConvergenceInKnowledgeStoreView,
} from "./knowledge-store-view-convergence.js";
import {
  KNOWLEDGE_WRITER_UPGRADE_PENDING,
  readKnowledgeOwnerWriteRoute,
  type KnowledgeOwnerWriteRoute,
} from "./knowledge-write-route.js";
import { inspectConvergenceDebt } from "./status.js";

/** The store could not be read, so where convergence may write is unknown; it does not guess. */
export const KNOWLEDGE_STORE_UNREADABLE = "knowledge_store_unreadable";

/**
 * What convergence reports while it may not run: nothing outstanding stays as it is; otherwise it
 * waits, with the reason. `null` is a store that could not be read.
 */
export function convergenceWaitingStatus(
  status: KnowledgeConvergenceStatus,
  route: KnowledgeOwnerWriteRoute | null,
): KnowledgeConvergenceStatus {
  if (status.state === "idle" || status.state === "current") return status;
  return {
    ...status,
    state: "waiting_authority",
    reason: route === null ? KNOWLEDGE_STORE_UNREADABLE : KNOWLEDGE_WRITER_UPGRADE_PENDING,
  };
}

/**
 * Runs convergence where the route says: in the checkout under repository authority, in its view
 * under store authority. `run` receives the project storage of the root it runs in.
 */
export async function runConvergenceByWriteRoute(
  storage: ProjectStorage,
  run: (storage: ProjectStorage) => Promise<KnowledgeConvergenceStatus>,
): Promise<KnowledgeConvergenceStatus> {
  const route = await readKnowledgeOwnerWriteRoute(storage.paths.repositoryRoot).catch(() => null);
  if (route?.route === "repository") {
    // A view left from store authority, such as after a restore, is rebuildable and unused now.
    await retireKnowledgeStoreView(storage.paths.repositoryRoot).catch(() => false);
    return run(storage);
  }
  if (route?.route === "store") {
    const turn = await runConvergenceInKnowledgeStoreView(storage, run);
    if (turn !== null) return turn.status;
  }
  return convergenceWaitingStatus((await inspectConvergenceDebt(storage)).status, route);
}

/**
 * One convergence turn of the worker over `storage`. `host` builds the runtime host for the root
 * the turn runs in, the checkout or its view.
 */
export function processConvergenceByWriteRoute(
  input: Omit<
    Parameters<typeof processKnowledgeConvergence>[0],
    "events" | "artifacts" | "host"
  > & {
    storage: ProjectStorage;
    host: (storage: ProjectStorage) => KnowledgeConvergenceHost;
  },
): Promise<KnowledgeConvergenceStatus> {
  const { storage, host, ...options } = input;
  return runConvergenceByWriteRoute(storage, (runStorage) =>
    processKnowledgeConvergence({
      ...options,
      host: host(runStorage),
      events: runStorage.events,
      artifacts: runStorage.artifacts,
    }),
  );
}
