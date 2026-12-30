import { lstat, mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";

import { sha256 } from "./integrity.js";
import { createKnowledgeMigrationPlan } from "./compiler.js";
import { createGuardedFileSwap } from "./guarded-file-swap.js";
import { withSavesFound } from "./planned-write-undo.js";
import type {
  KnowledgeMigrationOperation,
  KnowledgeMaterializationReceipt,
  KnowledgeMigrationPlan,
  RepositoryKnowledgeScanOptions,
} from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";
import {
  createStructuralWriteFolder,
  discardUnfinishedStructuralWrites,
  recordStructuralWrite,
} from "./unfinished-structural-writes.js";

function targetPath(root: string, path: string): string {
  const target = resolve(root, path);
  const fromRoot = relative(root, target);
  if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`)) {
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      `Output path escapes the repository: ${path}`,
    );
  }
  return target;
}

async function assertSafeParent(root: string, target: string): Promise<void> {
  const relativeParent = relative(root, dirname(target));
  let cursor = root;
  for (const part of relativeParent.split(sep).filter(Boolean)) {
    cursor = resolve(cursor, part);
    try {
      const stats = await lstat(cursor);
      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        throw new RepositoryKnowledgeError(
          "knowledge_source_unsafe",
          `${cursor} is not a safe output directory.`,
        );
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
}

async function pruneEmptyParents(root: string, start: string): Promise<void> {
  let parent = start;
  while (parent !== root && relative(root, parent) !== ".lervo") {
    try {
      await rmdir(parent);
    } catch (error) {
      if (["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? ""))
        return;
      throw error;
    }
    parent = dirname(parent);
  }
}

async function currentHash(path: string): Promise<string | null> {
  try {
    const stats = await lstat(path);
    if (!stats.isFile() || stats.isSymbolicLink()) {
      throw new RepositoryKnowledgeError("knowledge_plan_stale", `${path} is not a regular file.`);
    }
    return sha256(await readFile(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function preflight(root: string, operation: KnowledgeMigrationOperation): Promise<void> {
  if (operation.action === "conflict") {
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      `${operation.path}: ${operation.reason ?? "The operation conflicts with existing user bytes."}`,
    );
  }
  const target = targetPath(root, operation.path);
  await assertSafeParent(root, target);
  const hash = await currentHash(target);
  if (operation.action === "delete") {
    if (hash !== operation.expectedCurrentHash) {
      throw new RepositoryKnowledgeError(
        "knowledge_plan_stale",
        `${operation.path} changed after the plan was created.`,
      );
    }
    return;
  }
  if (operation.action === "create" && hash !== null) {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      `${operation.path} was created after the plan was created.`,
    );
  }
  if (
    (operation.action === "update" || operation.action === "unchanged") &&
    hash !== operation.expectedCurrentHash
  ) {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      `${operation.path} changed after the plan was created.`,
    );
  }
  if (operation.action === "unchanged" && hash !== operation.desiredHash) {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      `${operation.path} has an invalid unchanged disposition.`,
    );
  }
  if (operation.content !== undefined && sha256(operation.content) !== operation.desiredHash) {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      `${operation.path} has an invalid planned content hash.`,
    );
  }
}

/** The hash of the file an operation found when it was planned, or null for no file. */
function originalHash(operation: KnowledgeMigrationOperation): string | null {
  return operation.action === "create" ? null : (operation.expectedCurrentHash ?? null);
}

export async function applyKnowledgeMigrationPlan(
  plan: KnowledgeMigrationPlan,
  now: Date,
  recordApplied: (receipt: KnowledgeMaterializationReceipt) => void | Promise<void>,
  options: RepositoryKnowledgeScanOptions & {
    /** `DurableApplyInput.onWritesKept`, for this transaction of its own. */
    onWritesKept?: () => void;
  } = {},
): Promise<KnowledgeMaterializationReceipt> {
  if (plan.schemaVersion !== 1 || plan.status !== "ready") {
    throw new RepositoryKnowledgeError(
      "knowledge_reconciliation_conflict",
      "The repository knowledge plan is not applicable.",
    );
  }
  const root = resolve(plan.repositoryRoot);
  const currentPlan = await createKnowledgeMigrationPlan({
    repositoryRoot: root,
    mode: plan.mode,
    repairMode: plan.repairMode,
    reconciliationMode: plan.reconciliation.strategy,
    supplementalSources: options.supplementalSources,
  });
  if (currentPlan.planId !== plan.planId) {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      "The source, policy, compiler output, or target changed after planning. Create a new read-only plan.",
    );
  }
  for (const operation of plan.operations) await preflight(root, operation);

  const changed = plan.operations.filter(
    (operation) =>
      operation.action === "create" ||
      operation.action === "update" ||
      operation.action === "delete",
  );
  const staging = await createStructuralWriteFolder(root);
  const files = createGuardedFileSwap(resolve(staging, "aside"));
  /** Deletes what the write set aside. The folder stays when it still holds someone's save. */
  const finish = async (failure: "knowledge_finalization_failed" | "knowledge_rollback_failed") => {
    const kept = await files.discardTaken();
    if (kept.length > 0)
      throw new RepositoryKnowledgeError(
        failure,
        `Two saves reached one file while Lervo was writing it. The file holds the newer one, and the other is kept: ${kept
          .map(({ path, keptAt }) => `${path} at ${relative(root, keptAt)}`)
          .join(", ")}.`,
      );
    await rm(staging, { recursive: true, force: true });
    await pruneEmptyParents(root, dirname(staging));
    for (const operation of changed)
      await pruneEmptyParents(root, dirname(targetPath(root, operation.path)));
  };
  const receipt: KnowledgeMaterializationReceipt = {
    schemaVersion: 1,
    type: "knowledge.materialization.applied",
    planId: plan.planId,
    projectId: plan.projectId,
    sourceSnapshotId: plan.sourceSnapshotId,
    appliedAt: now.toISOString(),
    created: plan.operations
      .filter((operation) => operation.action === "create")
      .map((operation) => operation.path),
    updated: plan.operations
      .filter((operation) => operation.action === "update")
      .map((operation) => operation.path),
    unchanged: plan.operations
      .filter((operation) => operation.action === "unchanged")
      .map((operation) => operation.path),
    deleted: plan.operations
      .filter((operation) => operation.action === "delete")
      .map((operation) => operation.path),
  };
  try {
    for (const operation of changed) {
      if (operation.action === "delete") continue;
      if (operation.content === undefined) {
        throw new RepositoryKnowledgeError(
          "knowledge_plan_stale",
          `${operation.path} has no content to apply.`,
        );
      }
      const staged = resolve(staging, "new", operation.path);
      await mkdir(dirname(staged), { recursive: true });
      await writeFile(staged, operation.content, { encoding: "utf8", flag: "wx" });
    }
    await recordStructuralWrite(staging, plan.operations);
    for (const operation of changed) {
      const target = targetPath(root, operation.path);
      await assertSafeParent(root, target);
      await files.swap({
        path: operation.path,
        target,
        expectedHash: originalHash(operation),
        next:
          operation.action === "delete"
            ? null
            : { staged: resolve(staging, "new", operation.path), hash: operation.desiredHash },
      });
    }
    await files.assertTakenUnchanged();
    await recordApplied(receipt);
  } catch (error) {
    try {
      await files.undo();
    } catch (undoError) {
      options.onWritesKept?.();
      throw undoError;
    }
    await finish("knowledge_rollback_failed");
    const originals = new Map(
      changed.map((operation) => [operation.path, originalHash(operation)]),
    );
    const cause =
      error instanceof RepositoryKnowledgeError
        ? error
        : new RepositoryKnowledgeError(
            "knowledge_apply_failed",
            error instanceof Error ? error.message : String(error),
            undefined,
            { cause: error },
          );
    throw await withSavesFound(cause, root, originals);
  }
  // Recorded: a failed clean-up leaves every write in place.
  try {
    await finish("knowledge_finalization_failed");
    await discardUnfinishedStructuralWrites(root);
  } catch (error) {
    options.onWritesKept?.();
    throw error;
  }
  return receipt;
}
