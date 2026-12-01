// The way back from a knowledge store migration (migration.md "Rollback"). When the cleanup pull
// request has not merged and no owner rule changed in the store since apply, restore closes the
// cleanup and records the restore at once. Otherwise it goes through a restore pull request
// (knowledge-store-migration-restore-pull.ts) and records the restore only once the base branch
// holds everything the store changed since apply. Only paths on the plan's base branch
// are written: an item that lived only in a publication pull request goes back with that pull
// request when restore reopens it. Store history is never rewritten.
import { lstat, mkdir, readFile, readlink, symlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  knowledgeStoreMigrationAppliedVersion,
  knowledgeStoreMigrationCycle,
  sha256,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import { withRepositoryKnowledgeWorkerLock } from "@lervo/repository-knowledge-compiler";
import { retireKnowledgeStoreView } from "./knowledge-store-view-convergence.js";
import {
  knowledgeCleanupBranch,
  knowledgeRestoreBranch,
  reopenImportedPublicationPullRequests,
} from "./knowledge-store-migration-cleanup-pull.js";
import {
  clock,
  KnowledgeStoreMigrationError,
  remoteOf,
  requireWritable,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import type { KnowledgeStoreMigrationPullRequest } from "./knowledge-store-migration-forge.js";
import { fetchBaseRevision, readBlobs, treeEntries } from "./knowledge-store-migration-git.js";
import {
  readKnowledgeStoreMigrationBackup,
  readKnowledgeStoreMigrationPlan,
  recordKnowledgeStoreMigrationPhase,
  type KnowledgeStoreMigrationBackupFile,
} from "./knowledge-store-migration-records.js";
import {
  knowledgeChangedSinceApply,
  type KnowledgeRestoreNotCarried,
} from "./knowledge-store-migration-restore-carry.js";
import {
  advanceKnowledgeRestorePullRequests,
  carriesAnything,
} from "./knowledge-store-migration-restore-pull.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";

const SYMLINK_MODE = "120000";

type BackupFile = KnowledgeStoreMigrationBackupFile & { bytes: Uint8Array };

export type KnowledgeStoreMigrationRestoreResult =
  | {
      state: "restored";
      planId: string;
      /** Files put back in the checkout because they were missing. */
      restoredFiles: string[];
      /** Files the checkout holds with other bytes; left as they are. */
      keptFiles: string[];
      reopenedPublicationPullRequests: number[];
      /** Publication pull requests GitHub would not reopen, such as one whose head moved. */
      notReopenedPublicationPullRequests: number[];
      /**
       * Files only those pull requests held; never written to the checkout. Their bytes stay in
       * the store's history and in the closed pull request.
       */
      notReopenedPublicationFiles: string[];
      /** Items the store changed since apply that the repository does not get back, and why. */
      notCarriedItems: KnowledgeRestoreNotCarried[];
    }
  | {
      /**
       * `restore_declined`: someone closed the follow-up pull request unmerged. Restore stops there
       * until it is reopened or the base branch matches the store.
       */
      state: "restore_opened" | "restore_pending" | "restore_declined";
      planId: string;
      pullRequest: KnowledgeStoreMigrationPullRequest;
      /** Owner rules whose text or lifecycle the store changed since apply; the pull request writes each. */
      carriedRuleIds: string[];
      /** Learned skills the store wrote or removed since apply; the pull request writes each. */
      carriedSkills: string[];
      notCarriedItems: KnowledgeRestoreNotCarried[];
    };

/**
 * The paths the plan read from its base branch: base-tree items, and every companion, which
 * planning takes only from the base tree, even for an item a publication pull request added or
 * changed. Such an item's own path is not one; that pull request carries it.
 */
function baseTreePaths(plan: KnowledgeStoreMigrationPlan): Set<string> {
  return new Set(
    plan.items.flatMap((item) => [
      ...(item.from.source === "base_tree" ? [item.path] : []),
      ...item.companions,
    ]),
  );
}

/**
 * The backed-up files of the plan's base branch, or on a host without the backup, such as one
 * that imported the store, the same bytes from the store's CAS and the plan's base revision.
 */
async function backedUpFiles(
  context: KnowledgeStoreMigrationContext,
  plan: KnowledgeStoreMigrationPlan,
): Promise<BackupFile[]> {
  const onBase = baseTreePaths(plan);
  try {
    const backup = await readKnowledgeStoreMigrationBackup({
      projectId: context.storage.manifest.projectId,
      planId: plan.planId,
    });
    return backup.filter((file) => onBase.has(file.path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const items = await Promise.all(
    plan.items
      .filter((item) => onBase.has(item.path))
      .map(async (item) => ({
        path: item.path,
        contentHash: item.contentHash,
        mode: "100644",
        bytes: await readKnowledgeContent(context.storage, item.contentHash),
      })),
  );
  const companions = plan.items.flatMap((item) => item.companions);
  if (companions.length === 0) return items;
  await fetchBaseRevision(context.repositoryRoot, remoteOf(context), plan.baseBranch);
  const entries = await treeEntries(context.repositoryRoot, plan.baseRevision, companions);
  const blobs = await readBlobs(
    context.repositoryRoot,
    entries.map((entry) => entry.blob),
  );
  return [
    ...items,
    ...entries.map((entry) => {
      const bytes = new Uint8Array(blobs.get(entry.blob)!);
      return { path: entry.path, contentHash: sha256(bytes), mode: entry.mode, bytes };
    }),
  ];
}

async function currentHash(path: string, link: boolean): Promise<string | null> {
  try {
    const bytes = link ? new TextEncoder().encode(await readlink(path)) : await readFile(path);
    return sha256(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

/**
 * Puts each backed-up file back where the checkout lacks it. A file the checkout holds with
 * other bytes may be someone's work in progress, so it is kept and reported, never overwritten.
 */
async function restoreMissingFiles(repositoryRoot: string, files: readonly BackupFile[]) {
  const restoredFiles: string[] = [];
  const keptFiles: string[] = [];
  for (const file of files) {
    const target = resolve(repositoryRoot, file.path);
    const link = file.mode === SYMLINK_MODE;
    const current = await currentHash(target, link);
    if (current === file.contentHash) continue;
    if (
      current !== null ||
      (await lstat(target).then(
        () => true,
        () => false,
      ))
    ) {
      keptFiles.push(file.path);
      continue;
    }
    await mkdir(dirname(target), { recursive: true });
    if (link) await symlink(new TextDecoder("utf8").decode(file.bytes), target);
    else await writeFile(target, file.bytes);
    restoredFiles.push(file.path);
  }
  return { restoredFiles, keptFiles };
}

/** The files of the publication pull requests restore could not reopen; nothing else holds them. */
function publicationFilesOf(plan: KnowledgeStoreMigrationPlan, pullRequests: readonly number[]) {
  return plan.items
    .filter(
      (item) =>
        item.from.source === "publication_pull_request" &&
        pullRequests.includes(item.from.pullRequest),
    )
    .map((item) => item.path);
}

const RESTORE_ATTEMPTS = 3;

/**
 * Restores a repository to `repository` authority. Run again after the restore pull request
 * merges, it records the restore once the base branch holds everything the store changed since
 * apply; run on a plan already restored, it changes nothing. A store that moves while restore
 * compares is compared again, so nothing stated meanwhile is left only in the store.
 */
export async function restoreKnowledgeStoreMigration(
  context: KnowledgeStoreMigrationContext,
  options: { planId: string },
): Promise<KnowledgeStoreMigrationRestoreResult> {
  for (let attempt = 1; ; attempt += 1) {
    const result = await restoreOnce(context, options);
    if (result !== "store_moved") return result;
    if (attempt >= RESTORE_ATTEMPTS)
      throw new KnowledgeStoreMigrationError(
        "knowledge_store_migration_restore_raced",
        `The store changed during each of ${RESTORE_ATTEMPTS} restore attempts of plan ${options.planId}; the restore was not recorded. Run it again.`,
      );
  }
}

async function restoreOnce(
  context: KnowledgeStoreMigrationContext,
  options: { planId: string },
): Promise<KnowledgeStoreMigrationRestoreResult | "store_moved"> {
  const { storage } = context;
  requireWritable(storage);
  const ledger = readKnowledgeStore(storage);
  const record = ledger.migrations.get(options.planId);
  if (record === undefined)
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_plan_unknown",
      `This store has no plan ${options.planId}.`,
    );
  const plan = await readKnowledgeStoreMigrationPlan(storage, record);
  if (ledger.appliedPlans.get(storage.manifest.projectId) !== options.planId) {
    if (record.phases.at(-1)?.phase === "restored")
      return restored(plan, { restoredFiles: [], keptFiles: [] }, null, []);
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_not_applied",
      `Plan ${options.planId} is not the plan this repository's store authority came from.`,
    );
  }
  const cycle = knowledgeStoreMigrationCycle(record);
  const carry = await knowledgeChangedSinceApply(
    storage,
    ledger,
    plan,
    knowledgeStoreMigrationAppliedVersion(record)!,
  );
  const finish = async (checkout: { restoredFiles: string[]; keptFiles: string[] }) => {
    // A version written after the comparison could hold a rule no reader would see again.
    if (readKnowledgeStore(storage).version !== ledger.version) return "store_moved" as const;
    const publication = await reopenImportedPublicationPullRequests({ plan, forge: context.forge });
    // `restoredFromVersion` names the store version the repository leaves; the store keeps every
    // version, so a later apply starts from the same history.
    recordKnowledgeStoreMigrationPhase(
      storage,
      record,
      { phase: "restored", storeVersion: ledger.version, restoredFromVersion: ledger.version },
      clock(context),
    );
    // The convergence view served store authority only. Under the worker lock no turn uses it;
    // a busy lock leaves it for the worker, which retires it on its next repository turn.
    await withRepositoryKnowledgeWorkerLock(context.repositoryRoot, () =>
      retireKnowledgeStoreView(context.repositoryRoot),
    ).catch(() => undefined);
    return restored(plan, checkout, publication, carry.notCarried);
  };
  const cleanup = await context.forge.pullRequest(knowledgeCleanupBranch(options.planId, cycle));
  const closeCleanup = async () => {
    if (cleanup?.state === "open")
      await context.forge.closePullRequest(
        cleanup.number,
        `Lervo is restoring this repository's knowledge to the repository (plan ${options.planId}).`,
      );
  };
  // Once a restore pull request is open or merged, its branch or the base may hold what the store
  // has since taken back, so only the pull requests' comparison can say the restore is done.
  const restorePull = await context.forge.pullRequest(
    knowledgeRestoreBranch(options.planId, cycle),
  );
  const restoreUnderway = restorePull?.state === "open" || restorePull?.state === "merged";
  if (cleanup?.state !== "merged" && !restoreUnderway && !carriesAnything(carry)) {
    await closeCleanup();
    return finish(
      await restoreMissingFiles(context.repositoryRoot, await backedUpFiles(context, plan)),
    );
  }
  if (cleanup?.state === "merged" && cleanup.mergeCommit === null)
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_not_applied",
      `The cleanup pull request #${cleanup.number} merged without a merge commit Lervo can revert.`,
    );
  const pulls = await advanceKnowledgeRestorePullRequests({
    context,
    plan,
    cycle,
    carry,
    revert: cleanup?.state === "merged" ? cleanup.mergeCommit : null,
    backedUpFiles: () => backedUpFiles(context, plan),
    beforeFirstPush: closeCleanup,
  });
  if (pulls === "base_holds_carry") return finish({ restoredFiles: [], keptFiles: [] });
  return {
    state: pulls.state,
    planId: options.planId,
    pullRequest: pulls.pullRequest,
    carriedRuleIds: carry.ruleIds,
    carriedSkills: carry.skills,
    notCarriedItems: carry.notCarried,
  };
}

function restored(
  plan: KnowledgeStoreMigrationPlan,
  checkout: { restoredFiles: string[]; keptFiles: string[] },
  publication: { reopened: number[]; notReopened: number[] } | null,
  notCarriedItems: KnowledgeRestoreNotCarried[],
): KnowledgeStoreMigrationRestoreResult {
  const notReopened = publication?.notReopened ?? [];
  return {
    state: "restored",
    planId: plan.planId,
    ...checkout,
    reopenedPublicationPullRequests: publication?.reopened ?? [],
    notReopenedPublicationPullRequests: notReopened,
    notReopenedPublicationFiles: publicationFilesOf(plan, notReopened),
    notCarriedItems,
  };
}
