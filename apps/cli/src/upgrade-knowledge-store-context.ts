// What the knowledge-store step shares between the move Lervo makes by itself and the cleanup an
// agent asks for: the stage an upgrade plan carries, and the open store and forge of one repository.
import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  ghKnowledgeStoreMigrationForge,
  type KnowledgeStoreMigrationContext,
} from "@lervo/repository-knowledge-runtime";

import { resolveCommandRoots } from "./terminal-roots.js";
import type { UpgradeStageBlocker } from "./upgrade-stage-inspection.js";
import type { StageDisposition } from "./upgrade-stage-policy.js";

export interface KnowledgeStoreStage {
  disposition: StageDisposition;
  reason: string;
  /** Whether this run was also asked for the repository's cleanup (`--knowledge-store`). */
  requested: boolean;
  authority: "repository" | "store" | null;
  /**
   * The plan an asked-for apply would run, or the plan the store authority came from. Null for a
   * move Lervo makes by itself, which plans again when it applies.
   */
  planId: string | null;
  blockers: UpgradeStageBlocker[];
}

/** What tests stand in for: the forge, and the rollout gate. The CLI passes none. */
export type KnowledgeStoreStageOptions = Partial<
  Pick<
    KnowledgeStoreMigrationContext,
    "forge" | "now" | "convergenceProposalsStored" | "restoreReady" | "proposalOfferingReady"
  >
>;

export async function withKnowledgeStoreContext<T>(
  repositoryRoot: string,
  options: KnowledgeStoreStageOptions,
  use: (context: KnowledgeStoreMigrationContext) => Promise<T>,
): Promise<T> {
  const roots = await resolveCommandRoots(repositoryRoot);
  const storage = await openKnowledgeStoreStorage(roots.evidenceRoot);
  try {
    return await use({
      repositoryRoot: roots.executionRoot,
      evidenceRoot: roots.evidenceRoot,
      storage,
      forge: ghKnowledgeStoreMigrationForge(roots.executionRoot),
      ...options,
    });
  } finally {
    await storage.close();
  }
}
