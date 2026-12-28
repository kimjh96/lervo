import { constants } from "node:fs";
import { chmod, lstat, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { validateDocumentLayoutPermit, type DocumentLayoutPermit } from "@lervo/documents";
import { syncDirectory } from "@lervo/filesystem-durability";

import { evaluateCurrentRepositoryDocumentLayout } from "./document-layout-enforcement.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { withKnowledgeSourceWrite } from "./knowledge-source-gate.js";
import {
  beforePath,
  JOURNAL_NAME,
  nextPath,
  readJournal,
  safeTarget,
  transactionRoot,
  type JournalOperation,
  type KnowledgeMaterializationJournal,
} from "./materialization-journal.js";
import {
  assertOriginalsUnchanged,
  publish,
  returnLateSaves,
  takeOriginal,
  undoOperations,
} from "./materialization-originals.js";
import { materializationOwnerAlive } from "./materialization-owner.js";
import { pathsWithNewerSaves, withNewerSaves } from "./planned-write-undo.js";
import { ensureSafeParent, pruneEmptyParents } from "./safe-parent-directories.js";
import { createPreparingFolder, disposeTransaction } from "./transaction-disposal.js";
import type { KnowledgeFileOperation } from "./types.js";
import { RepositoryKnowledgeError } from "./types.js";

export interface DurableKnowledgeBinaryFileOperation {
  path: string;
  action: "create" | "update";
  ownership: "lervo_generated";
  mediaType: "application/octet-stream";
  content: Uint8Array;
  expectedCurrentHash?: string;
  desiredHash: string;
}

export type KnowledgeMaterializationCheckpoint =
  "staged" | `original_moved:${number}` | `published:${number}` | "event_recorded" | "committed";

export interface DurableKnowledgeDeleteOperation {
  path: string;
  action: "delete";
  expectedCurrentHash: string;
}

export interface DurableKnowledgeMoveOperation {
  path: string;
  destinationPath: string;
  action: "move";
  expectedCurrentHash: string;
}

export interface DurableKnowledgeMoveUpdateOperation {
  path: string;
  destinationPath: string;
  action: "move_update";
  ownership: "user";
  mediaType: "text/markdown";
  expectedCurrentHash: string;
  desiredHash: string;
  content: string;
}

export interface DurableKnowledgeUserFileOperation {
  path: string;
  action: "create" | "update";
  ownership: "user";
  mediaType:
    | "text/markdown"
    | "text/plain"
    | "application/json"
    | "application/yaml"
    | "text/javascript"
    | "text/typescript";
  content: string;
  expectedCurrentHash?: string;
  desiredHash: string;
}

async function writeDurableExclusive(path: string, content: string | Uint8Array): Promise<void> {
  let handle;
  try {
    handle = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle?.close();
  }
}

async function replaceJournal(
  root: string,
  journal: KnowledgeMaterializationJournal,
): Promise<void> {
  const next = resolve(root, ".journal.next");
  await rm(next, { force: true });
  await writeDurableExclusive(next, `${canonicalJson(journal)}\n`);
  await rename(next, resolve(root, JOURNAL_NAME));
  await syncDirectory(root);
}

async function hashAt(path: string): Promise<string | null> {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink())
      throw new RepositoryKnowledgeError(
        "knowledge_recovery_invalid",
        "The knowledge transaction target is not a safe regular file.",
      );
    return sha256(await readFile(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function assertBindings(
  root: string,
  operations: JournalOperation[],
  side: "before" | "after",
): Promise<void> {
  for (const operation of operations) {
    if (operation.action === "move" || operation.action === "move_update") {
      const destination = safeTarget(root, operation.destinationPath!);
      const sourceExpected = side === "before" ? operation.beforeHash : null;
      const destinationExpected = side === "before" ? null : operation.afterHash;
      if (
        (await hashAt(safeTarget(root, operation.path))) !== sourceExpected ||
        (await hashAt(destination)) !== destinationExpected
      ) {
        throw new RepositoryKnowledgeError(
          "knowledge_plan_stale",
          `Knowledge move target bytes differ from the ${side} transaction binding at ${operation.path}.`,
        );
      }
      continue;
    }
    const expected = side === "before" ? operation.beforeHash : operation.afterHash;
    if ((await hashAt(safeTarget(root, operation.path))) !== expected)
      throw new RepositoryKnowledgeError(
        "knowledge_plan_stale",
        `Knowledge materialization target bytes differ from the ${side} transaction binding at ${operation.path}.`,
      );
  }
}

/** Ends the transaction, and names every save that had no free place to go back to. */
async function finishTransaction(
  root: string,
  transaction: string,
  journal: KnowledgeMaterializationJournal,
  result: "committed" | "rolled_back",
): Promise<void> {
  const settle = result === "committed" ? returnLateSaves : undoOperations;
  const kept = await settle(root, transaction, journal);
  await disposeTransaction(transaction);
  if (kept.length === 0) return;
  throw new RepositoryKnowledgeError(
    result === "committed" ? "knowledge_finalization_failed" : "knowledge_rollback_failed",
    `Two saves reached one file while Lervo was writing it. The file holds the newer one, and the other is kept: ${kept
      .map(({ path, keptAt }) => `${path} at ${keptAt}`)
      .join(", ")}.`,
  );
}

type RecoveryInput = {
  repositoryRoot: string;
  eventRecorded: (planId: string) => boolean;
};

type RecoveryResult = {
  schemaVersion: 1;
  planId: string;
  disposition: "rolled_back" | "committed_cleanup";
};

export function recoverKnowledgeMaterialization(input: RecoveryInput): Promise<RecoveryResult> {
  const snapshot = { ...input };
  return withKnowledgeSourceWrite(snapshot.repositoryRoot, () =>
    recoverMaterializationUnderGate(snapshot),
  );
}

async function recoverMaterializationUnderGate(input: RecoveryInput): Promise<RecoveryResult> {
  const root = resolve(input.repositoryRoot);
  const journal = await readJournal(root);
  if (materializationOwnerAlive(journal.ownerPid))
    throw new RepositoryKnowledgeError(
      "knowledge_recovery_busy",
      "The knowledge materialization owner process is still running.",
    );
  const transaction = transactionRoot(root);
  const committed = journal.phase === "committed" || input.eventRecorded(journal.planId);
  await finishTransaction(root, transaction, journal, committed ? "committed" : "rolled_back");
  return {
    schemaVersion: 1,
    planId: journal.planId,
    disposition: committed ? "committed_cleanup" : "rolled_back",
  };
}

type DurableApplyInput<T> = {
  repositoryRoot: string;
  projectId: string;
  planId: string;
  operations: Array<
    | KnowledgeFileOperation
    | DurableKnowledgeBinaryFileOperation
    | DurableKnowledgeDeleteOperation
    | DurableKnowledgeMoveOperation
    | DurableKnowledgeMoveUpdateOperation
    | DurableKnowledgeUserFileOperation
  >;
  documentLayoutPermit?: DocumentLayoutPermit | null;
  receipt: T;
  recordApplied: (receipt: T) => void | Promise<void>;
  /**
   * Called before an apply fails with its writes still in place: it was interrupted, its event was
   * already recorded, or its own rollback failed. Every other failure wrote nothing or put the
   * files back, so what a path holds afterwards is not this apply's, even with the planned bytes.
   */
  onWritesKept?: () => void;
  failureInjector?: (
    checkpoint: KnowledgeMaterializationCheckpoint,
  ) => "interrupt" | void | Promise<"interrupt" | void>;
};

export function applyDurableKnowledgeOperations<T>(input: DurableApplyInput<T>): Promise<T> {
  const snapshot: DurableApplyInput<T> = {
    ...input,
    operations: input.operations.map((operation) =>
      "mediaType" in operation && operation.mediaType === "application/octet-stream"
        ? { ...operation, content: Uint8Array.from(operation.content) }
        : { ...operation },
    ),
  };
  if (snapshot.documentLayoutPermit != null)
    snapshot.documentLayoutPermit = { ...snapshot.documentLayoutPermit };
  return withKnowledgeSourceWrite(snapshot.repositoryRoot, () =>
    applyOperationsUnderGate(snapshot),
  );
}

/** What a failed apply says, by whether its writes were taken back. */
const FAILED_APPLY_TEXT = {
  rolledBack:
    "Knowledge materialization could not be applied and was rolled back to the original state.",
  stays: "The failed knowledge materialization could not be rolled back.",
} as const;

/** Codes a caller's own check may throw; such an error passes through as it is. */
const KNOWLEDGE_CODE = /^knowledge_[a-z0-9_]+$/u;
const SOURCE_BYTES_CHANGED = "source_bytes_changed";

/** What each path of a transaction held before it: a hash, or null for no file. */
function originalsOf(operations: readonly JournalOperation[]): Map<string, string | null> {
  const originals = new Map<string, string | null>();
  for (const { destinationPath } of operations)
    if (destinationPath !== undefined) originals.set(destinationPath, null);
  // Second, because one move may end where another began.
  for (const { path, beforeHash } of operations) originals.set(path, beforeHash);
  return originals;
}

/**
 * Takes an unfinished apply's writes back and throws its cause, or the failure to take them back.
 * The cause names each path that holds a save made meanwhile, because no undo around it will.
 */
async function rollBackFailedApply(
  root: string,
  transaction: string,
  journal: KnowledgeMaterializationJournal,
  error: unknown,
  onWritesKept: (() => void) | undefined,
): Promise<never> {
  try {
    await finishTransaction(root, transaction, journal, "rolled_back");
  } catch (rollbackError) {
    onWritesKept?.();
    throw rollbackError instanceof RepositoryKnowledgeError
      ? rollbackError
      : new RepositoryKnowledgeError("knowledge_rollback_failed", FAILED_APPLY_TEXT.stays);
  }
  const domainCode = (error as { code?: unknown } | null)?.code;
  const cause =
    error instanceof RepositoryKnowledgeError ||
    (typeof domainCode === "string" &&
      (KNOWLEDGE_CODE.test(domainCode) || domainCode === SOURCE_BYTES_CHANGED))
      ? error
      : new RepositoryKnowledgeError(
          "knowledge_apply_failed",
          FAILED_APPLY_TEXT.rolledBack,
          undefined,
          { cause: error },
        );
  throw withNewerSaves(cause, await pathsWithNewerSaves(root, originalsOf(journal.operations)));
}

async function applyOperationsUnderGate<T>(input: DurableApplyInput<T>): Promise<T> {
  const root = resolve(input.repositoryRoot);
  const transaction = transactionRoot(root);
  const changed = input.operations.filter(
    (
      operation,
    ): operation is
      | ((KnowledgeFileOperation | DurableKnowledgeUserFileOperation) & {
          action: "create" | "update";
          content: string;
        })
      | DurableKnowledgeBinaryFileOperation
      | DurableKnowledgeDeleteOperation
      | DurableKnowledgeMoveOperation
      | DurableKnowledgeMoveUpdateOperation =>
      operation.action === "delete" ||
      operation.action === "move" ||
      operation.action === "move_update" ||
      ((operation.action === "create" || operation.action === "update") &&
        operation.content !== undefined),
  );
  if (changed.length > 20_000) {
    throw new RepositoryKnowledgeError(
      "knowledge_source_limit_exceeded",
      "The knowledge materialization transaction exceeds the bounded operation limit.",
    );
  }
  if (
    input.operations.some(
      (operation) =>
        (operation.action === "create" || operation.action === "update") &&
        operation.content === undefined,
    )
  ) {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      "The knowledge materialization operation has no content.",
    );
  }
  if (
    changed.some(
      (operation) =>
        operation.action !== "delete" &&
        operation.action !== "move" &&
        sha256(operation.content) !== operation.desiredHash,
    )
  ) {
    throw new RepositoryKnowledgeError(
      "knowledge_plan_stale",
      "The knowledge materialization operation content hash is invalid.",
    );
  }
  const hasDocumentMutation = changed.some(
    (operation) =>
      /\.mdx?$/iu.test(operation.path) ||
      ("destinationPath" in operation && /\.mdx?$/iu.test(operation.destinationPath)),
  );
  if (hasDocumentMutation && input.documentLayoutPermit == null)
    throw new RepositoryKnowledgeError(
      "document_layout_permit_required",
      "Repository document mutation requires a current projected-layout permit.",
    );
  if (hasDocumentMutation) {
    const evaluation = await evaluateCurrentRepositoryDocumentLayout({
      repositoryRoot: root,
      operations: changed,
    });
    if (
      !validateDocumentLayoutPermit({
        permit: input.documentLayoutPermit!,
        evaluation,
      })
    )
      throw new RepositoryKnowledgeError(
        "document_layout_permit_invalid",
        "The repository document layout permit differs from current bytes, policy, roles, operations, or capacity.",
      );
  }
  if (changed.length === 0) {
    await input.recordApplied(input.receipt);
    return input.receipt;
  }
  const bindings: JournalOperation[] = changed.map((operation) =>
    operation.action === "delete"
      ? {
          path: operation.path,
          action: "delete",
          beforeHash: operation.expectedCurrentHash,
          afterHash: null,
        }
      : operation.action === "move" || operation.action === "move_update"
        ? {
            path: operation.path,
            destinationPath: operation.destinationPath,
            action: operation.action,
            beforeHash: operation.expectedCurrentHash,
            afterHash:
              operation.action === "move_update"
                ? operation.desiredHash
                : operation.expectedCurrentHash,
          }
        : {
            path: operation.path,
            action: operation.action,
            beforeHash: operation.expectedCurrentHash ?? null,
            afterHash: operation.desiredHash,
          },
  );
  await assertBindings(root, bindings, "before");
  const journal: KnowledgeMaterializationJournal = {
    schemaVersion: 1,
    transactionType: "knowledge_materialization",
    planId: input.planId,
    projectId: input.projectId,
    ownerPid: process.pid,
    phase: "preparing",
    publishedCount: 0,
    activeIndex: null,
    operations: bindings,
  };
  const transactionParent = dirname(transaction);
  await ensureSafeParent(root, transaction);
  let preparing: string | undefined;
  try {
    preparing = await createPreparingFolder(transactionParent);
    await chmod(preparing, 0o700);
    await replaceJournal(preparing, journal);
    for (let index = 0; index < changed.length; index += 1) {
      const operation = changed[index]!;
      if (operation.action !== "delete" && operation.action !== "move")
        await writeDurableExclusive(nextPath(preparing, index), operation.content);
    }
    journal.phase = "staged";
    await replaceJournal(preparing, journal);
    await syncDirectory(preparing);
    try {
      await lstat(transaction);
      throw new RepositoryKnowledgeError(
        "knowledge_recovery_required",
        "The previous knowledge materialization transaction must be recovered first.",
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await rename(preparing, transaction);
    preparing = undefined;
    await syncDirectory(transactionParent);
  } catch (error) {
    if (preparing !== undefined) await rm(preparing, { recursive: true, force: true });
    if (error instanceof RepositoryKnowledgeError) throw error;
    if (["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) {
      throw new RepositoryKnowledgeError(
        "knowledge_recovery_required",
        "The previous knowledge materialization transaction must be recovered first.",
        undefined,
        { cause: error },
      );
    }
    throw new RepositoryKnowledgeError(
      "knowledge_apply_failed",
      "The knowledge materialization transaction could not be started.",
      undefined,
      { cause: error },
    );
  }
  let interrupted = false;
  let eventRecorded = false;
  const checkpoint = async (name: KnowledgeMaterializationCheckpoint): Promise<void> => {
    if ((await input.failureInjector?.(name)) === "interrupt") {
      interrupted = true;
      throw new Error("simulated interruption");
    }
  };
  try {
    await checkpoint("staged");
    await assertBindings(root, bindings, "before");
    for (let index = 0; index < changed.length; index += 1) {
      const operation = changed[index]!;
      const target = safeTarget(root, operation.path);
      await ensureSafeParent(root, target);
      const destination =
        operation.action === "move" || operation.action === "move_update"
          ? safeTarget(root, operation.destinationPath)
          : undefined;
      if (destination !== undefined) await ensureSafeParent(root, destination);
      journal.phase = "publishing";
      journal.activeIndex = index;
      await replaceJournal(transaction, journal);
      if (operation.action !== "create") {
        await takeOriginal(transaction, index, target, operation.path);
        if (operation.action === "delete") await pruneEmptyParents(root, dirname(target));
        await checkpoint(`original_moved:${index}`);
      }
      if (operation.action !== "delete") {
        const staged = operation.action === "move" ? beforePath : nextPath;
        await publish(staged(transaction, index), destination ?? target, operation.path);
        if (operation.action === "move") await pruneEmptyParents(root, dirname(target));
      }
      journal.publishedCount = index + 1;
      journal.activeIndex = null;
      await replaceJournal(transaction, journal);
      await checkpoint(`published:${index}`);
    }
    await assertBindings(root, bindings, "after");
    await assertOriginalsUnchanged(transaction, bindings);
    journal.phase = "event_recording";
    await replaceJournal(transaction, journal);
    await input.recordApplied(input.receipt);
    eventRecorded = true;
    await checkpoint("event_recorded");
    journal.phase = "committed";
    await replaceJournal(transaction, journal);
    await checkpoint("committed");
    await finishTransaction(root, transaction, journal, "committed");
    return input.receipt;
  } catch (error) {
    if (interrupted) {
      input.onWritesKept?.();
      throw new RepositoryKnowledgeError(
        "knowledge_recovery_required",
        "Interrupted knowledge materialization requires explicit recovery.",
        undefined,
        { cause: error },
      );
    }
    if (eventRecorded || journal.phase === "committed") {
      input.onWritesKept?.();
      if (error instanceof RepositoryKnowledgeError) throw error;
      throw new RepositoryKnowledgeError(
        "knowledge_finalization_failed",
        "Transaction cleanup did not complete after the materialization event.",
        undefined,
        { cause: error },
      );
    }
    return await rollBackFailedApply(root, transaction, journal, error, input.onWritesKept);
  }
}
