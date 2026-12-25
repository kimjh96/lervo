// The host half of the knowledge store move (ADR-0935): plan, backup, import, and `store` authority.
// It writes this host's store and nothing in the repository, its remote, or its forge, so Lervo
// runs it by itself. The cleanup that removes the moved files is `applyKnowledgeStoreMigration`'s.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256, type KnowledgeStoreMigrationPlan } from "@lervo/repository-knowledge";

import { folderOutsideGit, migrationBaseBranch } from "./knowledge-store-migration-base.js";
import {
  clock,
  KnowledgeStoreMigrationError,
  recordOf,
  remoteOf,
  requireWritable,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import { knowledgeStoreMigrationGate } from "./knowledge-store-migration-gate.js";
import { readBlobs, treeEntries } from "./knowledge-store-migration-git.js";
import { knowledgeStoreIdentityKey } from "./knowledge-store-identity.js";
import { importKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-import.js";
import { collectKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-planning.js";
import {
  readKnowledgeStoreMigrationPlan,
  recordKnowledgeStoreMigrationPhase,
  storeKnowledgeStoreMigrationPlan,
  writeKnowledgeStoreMigrationBackup,
} from "./knowledge-store-migration-records.js";
import {
  verifyKnowledgeStoreMigration,
  type KnowledgeStoreMigrationVerifyResult,
} from "./knowledge-store-migration-verify.js";
import { knowledgeStoreEmptyHost } from "./knowledge-store-reads.js";
import { readKnowledgeStore } from "./knowledge-store.js";

/** Plans the move from what the base branch, the checkout, and the store hold now. */
export async function planKnowledgeStoreMove(context: KnowledgeStoreMigrationContext) {
  const remote = remoteOf(context);
  return collectKnowledgeStoreMigrationPlan({
    repositoryRoot: context.repositoryRoot,
    evidenceRoot: context.evidenceRoot,
    storage: context.storage,
    forge: context.forge,
    identity: await knowledgeStoreIdentityKey(context.storage.manifest.projectId),
    remote,
    baseBranch: context.baseBranch ?? (await migrationBaseBranch(context.repositoryRoot, remote)),
  });
}

/** Every planned file's bytes, and each companion's, from the plan's revisions. */
async function backupFiles(
  repositoryRoot: string,
  plan: KnowledgeStoreMigrationPlan,
  contents: ReadonlyMap<string, Uint8Array>,
) {
  const companions = plan.items.flatMap((item) => item.companions);
  const entries =
    companions.length === 0 ? [] : await treeEntries(repositoryRoot, plan.baseRevision, companions);
  const blobs = await readBlobs(
    repositoryRoot,
    entries.map((entry) => entry.blob),
  );
  return [
    ...plan.items.map((item) => ({
      path: item.path,
      contentHash: item.contentHash,
      mode: "100644",
      bytes: contents.get(item.contentHash)!,
    })),
    ...entries.map((entry) => {
      const bytes = new Uint8Array(blobs.get(entry.blob)!);
      return { path: entry.path, contentHash: sha256(bytes), mode: entry.mode, bytes };
    }),
  ];
}

/** Plans and imports, or finds the plan an earlier run imported; `planId` must still be the plan. */
export async function importKnowledgeToHostStore(
  context: KnowledgeStoreMigrationContext,
  options: { planId?: string } = {},
): Promise<{ plan: KnowledgeStoreMigrationPlan; imported: boolean }> {
  const { storage } = context;
  requireWritable(storage);
  const gate = knowledgeStoreMigrationGate(storage, context);
  if (gate !== null) throw new KnowledgeStoreMigrationError(gate.code, gate.message);
  const repositoryId = storage.manifest.projectId;
  const ledger = readKnowledgeStore(storage);
  const appliedPlanId = ledger.appliedPlans.get(repositoryId);
  if (appliedPlanId !== undefined) {
    if (options.planId !== undefined && appliedPlanId !== options.planId)
      throw new KnowledgeStoreMigrationError(
        "knowledge_store_migration_other_plan_applied",
        `This repository's knowledge already moved under plan ${appliedPlanId}.`,
      );
    const record = ledger.migrations.get(appliedPlanId)!;
    return { plan: await readKnowledgeStoreMigrationPlan(storage, record), imported: false };
  }
  const { plan, blockers, contents } = await planKnowledgeStoreMove(context);
  if (blockers.length > 0)
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_blocked",
      `The plan has ${blockers.length} blocker(s); nothing was changed.`,
      blockers,
    );
  if (options.planId !== undefined && plan.planId !== options.planId)
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_plan_stale",
      `Planning again gives ${plan.planId}, not ${options.planId}: the base branch, a publication pull request, an uncommitted Lervo record, the capture queue, or the store changed. Post the new plan and apply it.`,
    );
  const planDigest = await storeKnowledgeStoreMigrationPlan(storage, plan);
  const record = recordOf(plan, planDigest);
  recordKnowledgeStoreMigrationPhase(
    storage,
    record,
    { phase: "planned", storeVersion: readKnowledgeStore(storage).version },
    clock(context),
  );
  await writeKnowledgeStoreMigrationBackup({
    projectId: repositoryId,
    planId: plan.planId,
    files: await backupFiles(context.repositoryRoot, plan, contents),
  });
  const storeVersion = await importKnowledgeStoreMigrationPlan(storage, {
    plan,
    planDigest,
    contents,
    now: clock(context),
  });
  recordKnowledgeStoreMigrationPhase(
    storage,
    record,
    { phase: "applied", storeVersion },
    clock(context),
  );
  return { plan, imported: true };
}

export interface KnowledgeHostMoveResult {
  planId: string;
  storeVersion: number;
  /** `false` when an earlier run already imported the plan. */
  imported: boolean;
  movedItemCount: number;
  verification: KnowledgeStoreMigrationVerifyResult;
}

/** Moves the repository's knowledge to this host's store and verifies it there. */
export async function moveKnowledgeToHostStore(
  context: KnowledgeStoreMigrationContext,
): Promise<KnowledgeHostMoveResult> {
  const { plan, imported } = await importKnowledgeToHostStore(context);
  const verification = await verifyKnowledgeStoreMigration(context, { planId: plan.planId });
  return {
    planId: plan.planId,
    storeVersion: readKnowledgeStore(context.storage).version,
    imported,
    movedItemCount: plan.items.length,
    verification,
  };
}

/** Why Lervo leaves a repository's knowledge where it is until the owner decides. */
export type AutomaticKnowledgeMoveHold =
  "knowledge_store_restored" | "knowledge_store_empty_host" | "knowledge_store_outside_git";

/**
 * A repository whose knowledge once moved and came back stays where its owner put it. One whose
 * policy says `store` while this host's store never held it needs its backup, not an empty store.
 * A folder outside Git has no base branch to move from; making it a repository is its owner's act.
 */
export async function automaticKnowledgeMoveHold(
  storage: KnowledgeStoreStorage,
  root: string,
): Promise<AutomaticKnowledgeMoveHold | null> {
  const repositoryId = storage.manifest.projectId;
  const moved = [...readKnowledgeStore(storage).migrations.values()].some(
    (record) =>
      record.repositoryId === repositoryId &&
      record.phases.some((phase) => phase.phase === "restored"),
  );
  if (moved) return "knowledge_store_restored";
  if (await knowledgeStoreEmptyHost(storage, root)) return "knowledge_store_empty_host";
  return (await folderOutsideGit(root)) ? "knowledge_store_outside_git" : null;
}
