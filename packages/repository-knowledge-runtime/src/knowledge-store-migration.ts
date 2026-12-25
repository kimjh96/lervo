// The knowledge store migration of one repository (ADR-0687 "Migration and rollback",
// migration.md): plan, apply, verify, and restore. Each step composes the planning, import, record,
// Git, and forge modules; none waits for an owner (ADR-0561). Apply backs up every file byte for
// byte first and is idempotent; restore is the way back.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeAuthority,
  knowledgeStoreMigrationCycle,
  type KnowledgeStoreMigrationBlocker,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import { importKnowledgeToHostStore, planKnowledgeStoreMove } from "./knowledge-store-host-move.js";
import { openPublicationPullRequests } from "./knowledge-store-migration-base.js";
import { commitKnowledgeCleanupLocally } from "./knowledge-store-migration-cleanup-local.js";
import {
  closeImportedPublicationPullRequests,
  openKnowledgeCleanupPullRequest,
} from "./knowledge-store-migration-cleanup-pull.js";
import {
  clock,
  recordOf,
  remoteOf,
  requireWritable,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import type { KnowledgeStoreMigrationPullRequest } from "./knowledge-store-migration-forge.js";
import {
  recordKnowledgeStoreMigrationPhase,
  storeKnowledgeStoreMigrationPlan,
} from "./knowledge-store-migration-records.js";
import {
  verifyKnowledgeStoreMigration,
  type KnowledgeStoreMigrationVerifyResult,
} from "./knowledge-store-migration-verify.js";
import { readKnowledgeStore } from "./knowledge-store.js";

export interface KnowledgeStoreMigrationPlanResult {
  plan: KnowledgeStoreMigrationPlan;
  blockers: KnowledgeStoreMigrationBlocker[];
  /** Whether `knowledge.migration.recorded` (`planned`) was recorded; never with a blocker. */
  recorded: boolean;
  /** For a local plan: knowledge files only the remote holds, which the plan does not move. */
  remoteOnly: string[];
}

/** Plans the move and, with `record` and no blocker, records `phase: planned`. */
export async function planKnowledgeStoreMigration(
  context: KnowledgeStoreMigrationContext,
  options: { record: boolean },
): Promise<KnowledgeStoreMigrationPlanResult> {
  const { plan, blockers, remoteOnly } = await planKnowledgeStoreMove(context);
  if (!options.record || blockers.length > 0)
    return { plan, blockers, recorded: false, remoteOnly };
  requireWritable(context.storage);
  const planDigest = await storeKnowledgeStoreMigrationPlan(context.storage, plan);
  recordKnowledgeStoreMigrationPhase(
    context.storage,
    recordOf(plan, planDigest),
    { phase: "planned", storeVersion: readKnowledgeStore(context.storage).version },
    clock(context),
  );
  return { plan, blockers, recorded: true, remoteOnly };
}

export interface KnowledgeStoreMigrationApplyResult {
  planId: string;
  storeVersion: number;
  /** `false` when an earlier apply of this plan already imported it. */
  imported: boolean;
  closedPublicationPullRequests: number[];
  /** Imported publication pull requests whose head moved since the plan; never closed. */
  publicationPullRequestsLeftOpen: number[];
  /** Null for a local plan, whose cleanup is `cleanupCommit` instead. */
  cleanupPullRequest: KnowledgeStoreMigrationPullRequest | null;
  /** A local plan's cleanup commit on the checkout's base branch. */
  cleanupCommit: string | null;
  /** User-owned documents whose links to moved files wait in a proposal for the owner. */
  linkProposals: string[];
  verification: KnowledgeStoreMigrationVerifyResult;
}

/**
 * Applies the plan: the host's move (knowledge-store-host-move.ts), then the forge steps. Run
 * again after an interruption, it skips what is done and finishes the rest. `planId` names the
 * plan Sena posted; apply refuses when planning again gives another plan.
 */
export async function applyKnowledgeStoreMigration(
  context: KnowledgeStoreMigrationContext,
  options: { planId?: string } = {},
): Promise<KnowledgeStoreMigrationApplyResult> {
  const { storage } = context;
  const { plan, imported } = await importKnowledgeToHostStore(context, options);
  const publication = await closeImportedPublicationPullRequests({
    plan,
    forge: context.forge,
    open:
      plan.publicationPullRequests.length === 0
        ? []
        : await openPublicationPullRequests({
            repositoryRoot: context.repositoryRoot,
            remote: remoteOf(context),
            forge: context.forge,
          }),
  });
  const cycle = knowledgeStoreMigrationCycle(
    readKnowledgeStore(storage).migrations.get(plan.planId),
  );
  // pli_b0304b57: a plan read from the checkout's own base, which its remote lacks, pushes nothing.
  // Its cleanup deletes files at once, unlike a pull request nobody merged yet, so it is verified
  // first and a failed check commits nothing.
  if (plan.baseSource === "local") {
    const verification = await verifyKnowledgeStoreMigration(context, { planId: plan.planId });
    const failed = verification.checks.some((check) => check.result === "failed");
    const local = failed ? null : await commitKnowledgeCleanupLocally(context, plan, cycle);
    return {
      planId: plan.planId,
      storeVersion: readKnowledgeStore(storage).version,
      imported,
      closedPublicationPullRequests: publication.closed,
      publicationPullRequestsLeftOpen: publication.leftOpen,
      cleanupPullRequest: null,
      cleanupCommit: local?.commit ?? null,
      linkProposals: local?.linkProposals ?? [],
      verification,
    };
  }
  const cleanupPullRequest = await openKnowledgeCleanupPullRequest({
    repositoryRoot: context.repositoryRoot,
    remote: remoteOf(context),
    plan,
    cycle,
    forge: context.forge,
  });
  const verification = await verifyKnowledgeStoreMigration(context, { planId: plan.planId });
  return {
    planId: plan.planId,
    storeVersion: readKnowledgeStore(storage).version,
    imported,
    closedPublicationPullRequests: publication.closed,
    publicationPullRequestsLeftOpen: publication.leftOpen,
    cleanupPullRequest,
    cleanupCommit: null,
    linkProposals: [],
    verification,
  };
}

/** The repository's authority, its applied plan, and every phase recorded, for status output. */
export function knowledgeStoreMigrationStatus(storage: KnowledgeStoreStorage) {
  const ledger = readKnowledgeStore(storage);
  const repositoryId = storage.manifest.projectId;
  return {
    authority: knowledgeAuthority(ledger, repositoryId),
    storeVersion: ledger.version,
    appliedPlanId: ledger.appliedPlans.get(repositoryId) ?? null,
    plans: [...ledger.migrations.values()].filter((record) => record.repositoryId === repositoryId),
  };
}
