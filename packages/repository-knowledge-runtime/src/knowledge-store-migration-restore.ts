// The way back from a knowledge store migration (migration.md "Rollback"). When the cleanup pull
// request has not merged and no owner rule changed in the store since apply, restore closes the
// cleanup and records the restore at once. Otherwise it opens one pull request that reverts the
// merged cleanup and writes back every owner rule and learned skill the store changed since apply,
// and records the restore only once that pull request merges. Only paths on the plan's base branch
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
import {
  knowledgeChangedSinceApply,
  type KnowledgeRestoreCarry,
  type KnowledgeRestoreNotCarried,
} from "./knowledge-store-migration-restore-carry.js";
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
      state: "restore_opened" | "restore_pending";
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

/**
 * What the restore pull request writes: the base branch's backed-up files after a merged cleanup,
 * then what the store changed since apply over them.
 */
function restoreChanges(
  files: readonly BackupFile[] | null,
  carry: KnowledgeRestoreCarry,
): KnowledgeCleanupChanges {
  const write = new Map<string, { bytes: Uint8Array; mode: string }>();
  for (const file of files ?? []) write.set(file.path, { bytes: file.bytes, mode: file.mode });
  for (const [path, file] of carry.write) write.set(path, file);
  for (const path of carry.remove) write.delete(path);
  return { remove: carry.remove, write };
}

function carriesAnything(carry: KnowledgeRestoreCarry): boolean {
  return carry.write.size > 0 || carry.remove.length > 0;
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
    const publication = await reopenImportedPublicationPullRequests({ plan, forge: context.forge });
    // `restoredFromVersion` names the store version the repository leaves; the store keeps every
    // version, so a later apply starts from the same history.
    recordKnowledgeStoreMigrationPhase(
      storage,
      record,
      { phase: "restored", storeVersion: ledger.version, restoredFromVersion: ledger.version },
      clock(context),
    );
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
  if (cleanup?.state !== "merged" && !carriesAnything(carry)) {
    await closeCleanup();
    return finish(
      await restoreMissingFiles(context.repositoryRoot, await backedUpFiles(context, plan)),
    );
  }
  const branch = knowledgeRestoreBranch(options.planId, cycle);
  const opened = await context.forge.pullRequest(branch);
  if (opened?.state === "merged") return finish({ restoredFiles: [], keptFiles: [] });
  const carried = {
    carriedRuleIds: carry.ruleIds,
    carriedSkills: carry.skills,
    notCarriedItems: carry.notCarried,
  };
  if (opened?.state === "open")
    return { state: "restore_pending", planId: options.planId, pullRequest: opened, ...carried };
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
      "and writes back each owner rule and learned skill the store changed since the move,",
      "with the lifecycle the store delivers each rule under.",
    ].join("\n"),
    changes: restoreChanges(merged ? await backedUpFiles(context, plan) : null, carry),
  });
  const pullRequest = await context.forge.createPullRequest({
    headBranch: branch,
    baseBranch: plan.baseBranch,
    title: "chore: restore Lervo knowledge to the repository",
    body: restorePullRequestBody(options.planId, merged, carry),
  });
  return { state: "restore_opened", planId: options.planId, pullRequest, ...carried };
}

function restorePullRequestBody(
  planId: string,
  merged: boolean,
  carry: KnowledgeRestoreCarry,
): string {
  const notCarried = new Map<string, number>();
  for (const item of carry.notCarried)
    notCarried.set(item.reason, (notCarried.get(item.reason) ?? 0) + 1);
  return [
    "## Summary",
    "",
    `Returns this repository's knowledge from the Lervo store (plan \`${planId}\`).${merged ? " It reverts the merged cleanup and writes every file moved from the base branch back byte for byte from its backup." : ""}`,
    ...(carry.ruleIds.length === 0
      ? []
      : [
          "",
          `It writes back ${carry.ruleIds.length} owner rule(s) whose text or lifecycle changed in the store since the move, with the state and weight the store delivers each under in its frontmatter: ${carry.ruleIds.join(", ")}.`,
        ]),
    ...(carry.skills.length === 0
      ? []
      : [
          "",
          `It writes back ${carry.skills.length} learned skill(s) the store changed since the move: ${carry.skills.join(", ")}.`,
        ]),
    ...(notCarried.size === 0
      ? []
      : [
          "",
          "The store changed these since the move and keeps them in its history; this pull request does not write them:",
          "",
          ...[...notCarried].sort().map(([reason, count]) => `- \`${reason}\`: ${count}`),
          ...(notCarried.has("in_publication_pull_request")
            ? [
                "",
                "An item counted as `in_publication_pull_request` was removed in the store, but the publication pull request it came from still holds it. Restore reopens that pull request, and merging it brings the item back.",
              ]
            : []),
        ]),
    "",
    `The store authority stays \`store\` until this merges; then \`lervo knowledge store restore --plan ${planId}\` records the restore and returns the repository to \`repository\` authority.`,
  ].join("\n");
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
