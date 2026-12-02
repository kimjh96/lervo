// Where a freshness cycle runs (ADR-0687): in the checkout while the repository holds its
// knowledge, and in the checkout's convergence view once the store holds it, so freshness reads
// the committed bytes with every pending proposal applied and its edits become proposals through
// harvest. A checkout whose writer cannot store results runs no cycle, and spends no model call,
// until it upgrades.
import { runDocumentFreshnessCycle, type DocumentFreshnessCycleResult } from "./freshness-stage.js";
import { syncedKnowledgeStoreView } from "./knowledge-store-view-convergence.js";
import { readKnowledgeOwnerWriteRoute } from "./knowledge-write-route.js";

type FreshnessCycleInput = Parameters<typeof runDocumentFreshnessCycle>[0];

export async function runDocumentFreshnessCycleByWriteRoute(
  input: FreshnessCycleInput,
): Promise<DocumentFreshnessCycleResult> {
  const { context } = input;
  const route = await readKnowledgeOwnerWriteRoute(context.storage.paths.repositoryRoot).catch(
    () => null,
  );
  if (route?.route !== "store") return runDocumentFreshnessCycle(input);
  const view = await syncedKnowledgeStoreView(context.storage);
  return view === null
    ? { status: "yielded" }
    : runDocumentFreshnessCycle({ ...input, context: { ...context, storage: view.storage } });
}
