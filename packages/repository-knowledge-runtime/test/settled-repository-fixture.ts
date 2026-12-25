import { rm } from "node:fs/promises";
import { posix, resolve } from "node:path";

import {
  applyKnowledgeInstructionBridgePlan,
  applyRepositoryLayoutMigrationPlan,
  createKnowledgeInstructionBridgePlan,
  createRepositoryLayoutMigrationPlan,
} from "@lervo/repository-knowledge";

/**
 * Applies the reviewed plans, the routes and the bridge. The bridge also writes the pages, so they
 * are taken away again: writing them is all that is left to do.
 */
export async function settleReviewedPlans(root: string, publicationRoot: string): Promise<void> {
  const routes = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
  await applyRepositoryLayoutMigrationPlan({
    plan: routes,
    itemBindings: routes.userUpdates.map(({ operationId, approvalHash }) => ({
      operationId,
      approvalHash,
    })),
    now: new Date(),
    recordApplied: () => undefined,
  });
  const bridge = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: root,
    provider: "claude",
  });
  await applyKnowledgeInstructionBridgePlan({
    plan: bridge,
    approvedOperationId: bridge.operationId,
    approvedHash: bridge.approvalHash,
    now: new Date(),
    recordApplied: () => undefined,
  });
  const pages = bridge.operations.filter(
    ({ path, ownership }) =>
      ownership === "lervo_generated" && path.startsWith(posix.join(publicationRoot, "/")),
  );
  for (const { path } of pages) await rm(resolve(root, path));
}
