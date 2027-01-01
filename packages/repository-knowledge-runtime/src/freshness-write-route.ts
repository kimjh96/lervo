// Where a freshness cycle runs (ADR-0687): in the checkout's convergence view, so freshness reads
// the committed bytes with every pending proposal applied and its edits become proposals through
// harvest. A repository whose knowledge has not moved to the store (ADR-0708), a store that cannot
// be read, or a checkout whose writer cannot store results runs no cycle and spends no model call.
import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import { documentWriteMayLand } from "./freshness-convergence-gate.js";
import { runDocumentFreshnessCycle, type DocumentFreshnessCycleResult } from "./freshness-stage.js";
import { syncedKnowledgeStoreView } from "./knowledge-store-view-convergence.js";
import { readKnowledgeOwnerWriteRoute } from "./knowledge-write-route.js";

type FreshnessCycleInput = Parameters<typeof runDocumentFreshnessCycle>[0];

/**
 * The reserved cycle that runs beside convergence work. It also applies what it verified, unless a
 * stage is in flight or what convergence last left is unknown; then it only prepares.
 */
export function runReservedFreshnessCycle(input: {
  context: FreshnessCycleInput["context"];
  maximumCandidates: number;
  turn: NonNullable<FreshnessCycleInput["turn"]>;
  convergence: Pick<KnowledgeConvergenceStatus, "state"> | null;
}): Promise<DocumentFreshnessCycleResult> {
  const { convergence, ...cycle } = input;
  const applies = convergence !== null && documentWriteMayLand(convergence);
  return runDocumentFreshnessCycleByWriteRoute({
    ...cycle,
    effects: applies ? "apply" : "prepare",
  });
}

export async function runDocumentFreshnessCycleByWriteRoute(
  input: FreshnessCycleInput,
): Promise<DocumentFreshnessCycleResult> {
  const { context } = input;
  const route = await readKnowledgeOwnerWriteRoute(context.storage.paths.repositoryRoot).catch(
    () => null,
  );
  if (route?.route === "view") return runDocumentFreshnessCycle(input);
  if (route?.route !== "store") return { status: "unavailable" };
  const view = await syncedKnowledgeStoreView(context.storage);
  return view === null
    ? { status: "yielded" }
    : runDocumentFreshnessCycle({ ...input, context: { ...context, storage: view.storage } });
}
