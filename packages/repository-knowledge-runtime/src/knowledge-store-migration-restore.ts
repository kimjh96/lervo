// The way back from a knowledge store migration (migration.md "Rollback"). When the cleanup pull
// request has not merged and no owner rule changed in the store since apply, restore closes the
// cleanup and records the restore at once. Otherwise it opens one pull request that reverts the
// merged cleanup and writes back every owner rule the store changed since apply, and records the
// restore only once that pull request merges. Store history is never rewritten.
import { lstat, mkdir, readFile, readlink, symlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeItemHashAt,
  knowledgeStoreMigrationAppliedVersion,
  knowledgeStoreMigrationCycle,
  sha256,
  type KnowledgeStoreLedger,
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
import {
  fetchBaseRevision,
  pushCleanupBranch,
  readBlobs,
  treeEntries,
  type KnowledgeCleanupChanges,
} from "./knowledge-store-migration-git.js";
import {
  readKnowledgeStoreMigrationBackup,
  readKnowledgeStoreMigrationPlan,
  recordKnowledgeStoreMigrationPhase,
  type KnowledgeStoreMigrationBackupFile,
} from "./knowledge-store-migration-records.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";

const SYMLINK_MODE = "120000";
const RULE_DIRECTORY = "docs/instructions/generated";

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
    }
  | {
      state: "restore_opened" | "restore_pending";
      planId: string;
      pullRequest: KnowledgeStoreMigrationPullRequest;
      /** Owner rules the store changed since apply, which the pull request writes back. */
      carriedRuleIds: string[];
    };

/** An owner rule the store changed after apply: its new text, or `null` when it was removed. */
interface CarriedRule {
  ruleId: string;
  contentHash: string | null;
}

/** Owner rules whose text in the store differs from what this cycle's apply left. */
function rulesChangedSinceApply(
  ledger: KnowledgeStoreLedger,
  appliedVersion: number,
): CarriedRule[] {
  const ruleIds = new Set(
    ledger.versions
      .slice(appliedVersion)
      .flatMap((version) => version.itemChanges)
      .filter((change) => change.kind === "owner_rule")
      .map((change) => change.itemId),
  );
  return [...ruleIds]
    .sort()
    .map((ruleId) => ({ ruleId, contentHash: ledger.items.get(ruleId)?.contentHash ?? null }))
    .filter(
      (rule) => rule.contentHash !== knowledgeItemHashAt(ledger, rule.ruleId, appliedVersion),
    );
}

/**
 * The backed-up files, or on a host without the backup, such as one that imported the store,
 * the same bytes from the store's CAS and the plan's base revision.
 */
async function backedUpFiles(
  context: KnowledgeStoreMigrationContext,
  plan: KnowledgeStoreMigrationPlan,
): Promise<BackupFile[]> {
  try {
    return await readKnowledgeStoreMigrationBackup({
      projectId: context.storage.manifest.projectId,
      planId: plan.planId,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const items = await Promise.all(
    plan.items.map(async (item) => ({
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

/** What the restore pull request writes: the backup after a merged cleanup, and changed rules. */
async function restoreChanges(
  storage: KnowledgeStoreStorage,
  plan: KnowledgeStoreMigrationPlan,
  files: readonly BackupFile[] | null,
  carried: readonly CarriedRule[],
): Promise<KnowledgeCleanupChanges> {
  const write = new Map<string, { bytes: Uint8Array; mode: string }>();
  for (const file of files ?? []) write.set(file.path, { bytes: file.bytes, mode: file.mode });
  const planned = new Set(plan.items.map((item) => item.path));
  const remove: string[] = [];
  for (const rule of carried) {
    const path = `${RULE_DIRECTORY}/${rule.ruleId}.md`;
    if (rule.contentHash !== null)
      write.set(path, {
        bytes: await readKnowledgeContent(storage, rule.contentHash),
        mode: "100644",
      });
    else if (planned.has(path)) {
      write.delete(path);
      remove.push(path);
    }
  }
  return { remove, write };
}

/**
 * Restores a repository to `repository` authority. Run again after the restore pull request
 * merges, it records the restore; run on a plan already restored, it changes nothing.
 */
export async function restoreKnowledgeStoreMigration(
  context: KnowledgeStoreMigrationContext,
  options: { planId: string },
): Promise<KnowledgeStoreMigrationRestoreResult> {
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
      return restored(options.planId, { restoredFiles: [], keptFiles: [] }, null);
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_not_applied",
      `Plan ${options.planId} is not the plan this repository's store authority came from.`,
    );
  }
  const cycle = knowledgeStoreMigrationCycle(record);
  const carried = rulesChangedSinceApply(ledger, knowledgeStoreMigrationAppliedVersion(record)!);
  const finish = async (checkout: { restoredFiles: string[]; keptFiles: string[] }) => {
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
    return restored(options.planId, checkout, publication);
  };
  const cleanup = await context.forge.pullRequest(knowledgeCleanupBranch(options.planId, cycle));
  const closeCleanup = async () => {
    if (cleanup?.state === "open")
      await context.forge.closePullRequest(
        cleanup.number,
        `Lervo is restoring this repository's knowledge to the repository (plan ${options.planId}).`,
      );
  };
  if (cleanup?.state !== "merged" && carried.length === 0) {
    await closeCleanup();
    return finish(
      await restoreMissingFiles(context.repositoryRoot, await backedUpFiles(context, plan)),
    );
  }
  const branch = knowledgeRestoreBranch(options.planId, cycle);
  const opened = await context.forge.pullRequest(branch);
  if (opened?.state === "merged") return finish({ restoredFiles: [], keptFiles: [] });
  const carriedRuleIds = carried.map((rule) => rule.ruleId);
  if (opened?.state === "open")
    return {
      state: "restore_pending",
      planId: options.planId,
      pullRequest: opened,
      carriedRuleIds,
    };
  if (cleanup?.state === "merged" && cleanup.mergeCommit === null)
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_not_applied",
      `The cleanup pull request #${cleanup.number} merged without a merge commit Lervo can revert.`,
    );
  await closeCleanup();
  const merged = cleanup?.state === "merged";
  const remote = remoteOf(context);
  await pushCleanupBranch({
    repositoryRoot: context.repositoryRoot,
    remote,
    baseRevision: await fetchBaseRevision(context.repositoryRoot, remote, plan.baseBranch),
    branch,
    ...(merged ? { revert: cleanup.mergeCommit! } : {}),
    message: [
      "chore: restore Lervo knowledge to the repository",
      "",
      `Restores the files plan ${options.planId} moved to the Lervo store, byte for byte,`,
      "and writes back each owner rule the store changed since the move.",
    ].join("\n"),
    changes: await restoreChanges(
      storage,
      plan,
      merged ? await backedUpFiles(context, plan) : null,
      carried,
    ),
  });
  const pullRequest = await context.forge.createPullRequest({
    headBranch: branch,
    baseBranch: plan.baseBranch,
    title: "chore: restore Lervo knowledge to the repository",
    body: [
      "## Summary",
      "",
      `Returns this repository's knowledge from the Lervo store (plan \`${options.planId}\`).${merged ? " It reverts the merged cleanup and writes every moved file back byte for byte from its backup." : ""}${carriedRuleIds.length === 0 ? "" : ` It writes back ${carriedRuleIds.length} owner rule(s) stated or changed in the store since the move: ${carriedRuleIds.join(", ")}.`}`,
      "",
      `The store authority stays \`store\` until this merges; then \`lervo knowledge store restore --plan ${options.planId}\` records the restore and returns the repository to \`repository\` authority.`,
    ].join("\n"),
  });
  return { state: "restore_opened", planId: options.planId, pullRequest, carriedRuleIds };
}

function restored(
  planId: string,
  checkout: { restoredFiles: string[]; keptFiles: string[] },
  publication: { reopened: number[]; notReopened: number[] } | null,
): KnowledgeStoreMigrationRestoreResult {
  return {
    state: "restored",
    planId,
    ...checkout,
    reopenedPublicationPullRequests: publication?.reopened ?? [],
    notReopenedPublicationPullRequests: publication?.notReopened ?? [],
  };
}
