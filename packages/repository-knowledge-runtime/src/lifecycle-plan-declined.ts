// Whether agents already declined what a lifecycle plan would write (ADR-1213). The knowledge view
// starts from the committed bytes, so a deterministic plan comes back after every commit; applied
// again, it costs a stage and proposes nothing, because harvest keeps a declined proposal out.
import { knowledgeStoreCreated, openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import { isInstructionBridgeRecordPath } from "@lervo/repository-knowledge";

import {
  documentProposalDeclined,
  documentProposalItemId,
} from "./knowledge-store-document-proposal.js";
import { knowledgeStoreViewOf } from "./knowledge-store-view-location.js";
import type { LifecycleOperations } from "./lifecycle-plan-scope.js";

/**
 * The paths of a plan whose every change was declined for the bytes the view holds now, or none
 * when something is still to be proposed. A bridge record follows its entrypoint and decides
 * nothing of its own (ADR-0912).
 */
export async function declinedPlanPaths(
  root: string,
  plan: LifecycleOperations,
): Promise<string[]> {
  const view = await knowledgeStoreViewOf(root);
  // Without a store nothing was proposed, so nothing was declined.
  if (view === null || !(await knowledgeStoreCreated(view.checkoutRoot))) return [];
  const changes = plan.operations.filter(
    ({ path, action }) => action !== "unchanged" && !isInstructionBridgeRecordPath(path),
  );
  // Only an update names both the bytes it starts from and the ones it leaves at the same path.
  if (changes.some(({ action }) => action !== "update")) return [];
  const storage = await openReadOnlyKnowledgeStoreStorage(view.checkoutRoot);
  try {
    return changes.every(
      ({ path, expectedCurrentHash, desiredHash }) =>
        expectedCurrentHash !== undefined &&
        desiredHash !== undefined &&
        documentProposalDeclined(
          storage,
          documentProposalItemId(path, expectedCurrentHash),
          desiredHash,
        ),
    )
      ? changes.map(({ path }) => path)
      : [];
  } finally {
    await storage.close();
  }
}
