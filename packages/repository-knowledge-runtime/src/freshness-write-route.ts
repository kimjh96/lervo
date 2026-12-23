// Where a freshness cycle runs (ADR-0687): in the checkout while the repository holds its
// knowledge, and in the checkout's convergence view once the store holds it, so freshness reads
// the committed bytes with every pending proposal applied and its edits become proposals through
// harvest. A checkout whose writer cannot store results runs no cycle, and spends no model call,
// until it upgrades.
import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import { documentWriteMayLand } from "./freshness-convergence-gate.js";
import { runDocumentFreshnessCycle, type DocumentFreshnessCycleResult } from "./freshness-stage.js";
import { syncedKnowledgeStoreView } from "./knowledge-store-view-convergence.js";
import { readKnowledgeOwnerWriteRoute } from "./knowledge-write-route.js";

type FreshnessCycleInput = Parameters<typeof runDocumentFreshnessCycle>[0];

/**
 * The reserved cycle that runs beside convergence work. Where an apply is a commit it only prepares.
 * In the store view it also applies what it verified, unless a stage is in flight or what
 * convergence last left is unknown.
 */
export function runReservedFreshnessCycle(input: {
  context: FreshnessCycleInput["context"];
  maximumCandidates: number;
  convergence: Pick<KnowledgeConvergenceStatus, "state"> | null;
}): Promise<DocumentFreshnessCycleResult> {
  const { convergence, ...cycle } = input;
  const applies = convergence !== null && documentWriteMayLand("store", convergence);
  return runDocumentFreshnessCycleByWriteRoute(
    { ...cycle, effects: "prepare" },
    { ...cycle, effects: applies ? "apply" : "prepare" },
  );
}

export async function runDocumentFreshnessCycleByWriteRoute(
  input: FreshnessCycleInput,
  viewInput: FreshnessCycleInput = input,
): Promise<DocumentFreshnessCycleResult> {
  const { context } = input;
  const route = await readKnowledgeOwnerWriteRoute(context.storage.paths.repositoryRoot).catch(
    () => null,
  );
  if (route?.route !== "store") return runDocumentFreshnessCycle(input);
  const view = await syncedKnowledgeStoreView(context.storage);
  return view === null
    ? { status: "yielded" }
    : runDocumentFreshnessCycle({ ...viewInput, context: { ...context, storage: view.storage } });
}
