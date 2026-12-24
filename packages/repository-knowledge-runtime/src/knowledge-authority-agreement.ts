// Authority precedence (migration.md): the store-side authority decides what readers and writers
// use; `knowledge.authority` in the repository policy is for readers without a store. Lint reports
// their disagreement: as pending while the cleanup or a restore's revert is open, and as a
// mismatch otherwise. A host with no store for the project, such as CI, has nothing to compare.
import { lstat } from "node:fs/promises";

import { loadProjectManifest } from "@lervo/project";
import { knowledgeStoreDirectory } from "@lervo/project-storage";
import {
  knowledgeAuthority,
  knowledgeStoreMigrationCycle,
  loadRepositoryKnowledgeAuthority,
  type KnowledgeLintIssue,
} from "@lervo/repository-knowledge";

import { knowledgeCleanupBranch } from "./knowledge-store-migration-cleanup-pull.js";
import { readKnowledgeStore } from "./knowledge-store.js";
import { knowledgeStoreViewOf } from "./knowledge-store-view-location.js";
import { withKnowledgeStoreAt } from "./knowledge-write-route.js";

const POLICY = ".lervo/knowledge/policy.yaml";

function age(since: string, now: Date): string {
  const hours = Math.max(0, Math.floor((now.getTime() - Date.parse(since)) / 3_600_000));
  return hours < 48 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

/** The disagreement between the policy and this host's store, or none. */
export async function lintKnowledgeAuthorityAgreement(
  repositoryRoot: string,
  now: Date = new Date(),
): Promise<KnowledgeLintIssue[]> {
  // A convergence view reads as the repository at `repository` authority on purpose; its policy
  // differs from the store only in the view's own base commit, which is never harvested.
  if ((await knowledgeStoreViewOf(repositoryRoot)) !== null) return [];
  const { projectId } = await loadProjectManifest(repositoryRoot);
  const hasStore = await lstat(knowledgeStoreDirectory(projectId)).then(
    () => true,
    () => false,
  );
  if (!hasStore) return [];
  const policy = await loadRepositoryKnowledgeAuthority(repositoryRoot);
  return withKnowledgeStoreAt(repositoryRoot, async (storage) => {
    const ledger = readKnowledgeStore(storage);
    const store = knowledgeAuthority(ledger, projectId);
    if (store === policy) return [];
    const records = [...ledger.migrations.values()].filter(
      (record) => record.repositoryId === projectId,
    );
    if (store === "store") {
      const planId = ledger.appliedPlans.get(projectId)!;
      const applied = ledger.migrations
        .get(planId)
        ?.phases.find((phase) => phase.phase === "applied");
      return [
        {
          code: "knowledge_authority_pending",
          severity: "warning",
          path: POLICY,
          message: `This repository's knowledge moved to the store under plan ${planId}${applied === undefined ? "" : ` ${age(applied.occurredAt, now)} ago`}, and the cleanup that removes the moved files (${knowledgeCleanupBranch(planId, knowledgeStoreMigrationCycle(ledger.migrations.get(planId)))}) has not reached this checkout. Readers use the store meanwhile; lervo upgrade --apply --knowledge-store makes the cleanup.`,
        },
      ];
    }
    if (records.length === 0)
      return [
        {
          code: "knowledge_store_empty_host",
          severity: "warning",
          path: POLICY,
          message:
            "This repository's knowledge is in the Lervo store, and this host's store holds none of it. Import the store from another host (`lervo knowledge store import --from <bundle>`).",
        },
      ];
    return [
      {
        code: "knowledge_authority_mismatch",
        severity: "error",
        path: POLICY,
        message:
          "The policy says `knowledge.authority: store`, but this host's store returned the repository to `repository` authority. Bring this checkout up to date with its base branch, or apply the store again.",
      },
    ];
  });
}
