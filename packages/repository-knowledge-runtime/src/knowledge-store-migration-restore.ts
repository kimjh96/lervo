// The way back from a knowledge store migration (migration.md "Rollback"). Before the cleanup pull
// request merges, restore closes it and puts the backed-up files back in the checkout. After it
// merged, restore opens a pull request that reverts it, and records `restored` only once that
// revert reaches the base branch. Store history is never rewritten.
import { lstat, mkdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";

import {
  knowledgeCleanupBranch,
  knowledgeRestoreBranch,
} from "./knowledge-store-migration-cleanup-pull.js";
import {
  clock,
  KnowledgeStoreMigrationError,
  remoteOf,
  requireWritable,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import type { KnowledgeStoreMigrationPullRequest } from "./knowledge-store-migration-forge.js";
import { fetchBaseRevision, pushCleanupBranch } from "./knowledge-store-migration-git.js";
import {
  readKnowledgeStoreMigrationBackup,
  readKnowledgeStoreMigrationPlan,
  recordKnowledgeStoreMigrationPhase,
  type KnowledgeStoreMigrationBackupFile,
} from "./knowledge-store-migration-records.js";
import { readKnowledgeStore } from "./knowledge-store.js";

export type KnowledgeStoreMigrationRestoreResult =
  | { state: "restored"; planId: string; restoredFiles: string[] }
  | {
      state: "revert_opened" | "revert_pending";
      planId: string;
      pullRequest: KnowledgeStoreMigrationPullRequest;
    };

const SYMLINK_MODE = "120000";

async function currentHash(path: string, link: boolean): Promise<string | null> {
  try {
    const bytes = link ? new TextEncoder().encode(await readlink(path)) : await readFile(path);
    return sha256(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

/** Writes each backed-up file into the checkout where it is missing or differs. */
async function restoreCheckoutFiles(
  repositoryRoot: string,
  files: readonly (KnowledgeStoreMigrationBackupFile & { bytes: Uint8Array })[],
): Promise<string[]> {
  const restored: string[] = [];
  for (const file of files) {
    const target = resolve(repositoryRoot, file.path);
    const link = file.mode === SYMLINK_MODE;
    if ((await currentHash(target, link)) === file.contentHash) continue;
    await mkdir(dirname(target), { recursive: true });
    if (
      await lstat(target).then(
        () => true,
        () => false,
      )
    )
      await rm(target, { force: true });
    if (link) await symlink(new TextDecoder("utf8").decode(file.bytes), target);
    else await writeFile(target, file.bytes);
    restored.push(file.path);
  }
  return restored;
}

/**
 * Restores a repository to `repository` authority. Run again after the revert pull request
 * merges, it records the restore; run on a plan already restored, it changes nothing.
 */
export async function restoreKnowledgeStoreMigration(
  context: KnowledgeStoreMigrationContext,
  options: { planId: string },
): Promise<KnowledgeStoreMigrationRestoreResult> {
  const { storage } = context;
  requireWritable(storage);
  const repositoryId = storage.manifest.projectId;
  const ledger = readKnowledgeStore(storage);
  const record = ledger.migrations.get(options.planId);
  if (record === undefined)
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_plan_unknown",
      `This store has no plan ${options.planId}.`,
    );
  if (ledger.appliedPlans.get(repositoryId) !== options.planId) {
    if (record.phases.some((phase) => phase.phase === "restored"))
      return { state: "restored", planId: options.planId, restoredFiles: [] };
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_not_applied",
      `Plan ${options.planId} is not the plan this repository's store authority came from.`,
    );
  }
  const files = await readKnowledgeStoreMigrationBackup({
    projectId: repositoryId,
    planId: options.planId,
  });
  // `restoredFromVersion` names the store version the repository leaves; the store itself keeps
  // every version, so a later apply starts from the same history.
  const recordRestored = () =>
    recordKnowledgeStoreMigrationPhase(
      storage,
      record,
      { phase: "restored", storeVersion: ledger.version, restoredFromVersion: ledger.version },
      clock(context),
    );
  const cleanup = await context.forge.pullRequest(knowledgeCleanupBranch(options.planId));
  if (cleanup === null || cleanup.state !== "merged") {
    if (cleanup?.state === "open")
      await context.forge.closePullRequest(
        cleanup.number,
        `Lervo restored this repository's knowledge to the repository (plan ${options.planId}); the moved files never left the base branch.`,
      );
    const restoredFiles = await restoreCheckoutFiles(context.repositoryRoot, files);
    recordRestored();
    return { state: "restored", planId: options.planId, restoredFiles };
  }
  const revertBranch = knowledgeRestoreBranch(options.planId);
  const revert = await context.forge.pullRequest(revertBranch);
  if (revert?.state === "merged") {
    recordRestored();
    return { state: "restored", planId: options.planId, restoredFiles: [] };
  }
  if (revert?.state === "open")
    return { state: "revert_pending", planId: options.planId, pullRequest: revert };
  if (cleanup.mergeCommit === null)
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_not_applied",
      `The cleanup pull request #${cleanup.number} merged without a merge commit Lervo can revert.`,
    );
  const plan = await readKnowledgeStoreMigrationPlan(storage, record);
  const remote = remoteOf(context);
  await pushCleanupBranch({
    repositoryRoot: context.repositoryRoot,
    remote,
    baseRevision: await fetchBaseRevision(context.repositoryRoot, remote, plan.baseBranch),
    branch: revertBranch,
    revert: cleanup.mergeCommit,
    message: [
      "chore: restore Lervo knowledge to the repository",
      "",
      `Reverts the cleanup of plan ${options.planId} with the backed-up bytes of every moved file.`,
    ].join("\n"),
    // The revert brings the files back; the backup written over them makes them byte for byte.
    changes: {
      remove: [],
      write: new Map(files.map((file) => [file.path, { bytes: file.bytes, mode: file.mode }])),
    },
  });
  const pullRequest = await context.forge.createPullRequest({
    headBranch: revertBranch,
    baseBranch: plan.baseBranch,
    title: "chore: restore Lervo knowledge to the repository",
    body: [
      "## Summary",
      "",
      `Reverts the knowledge store cleanup of plan \`${options.planId}\`, restoring every moved file byte for byte from its backup. The store authority stays \`store\` until this merges; then \`lervo knowledge store restore --plan ${options.planId}\` records the restore and returns the repository to \`repository\` authority.`,
    ].join("\n"),
  });
  return { state: "revert_opened", planId: options.planId, pullRequest };
}
