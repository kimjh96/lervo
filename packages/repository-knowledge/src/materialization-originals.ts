import { mkdtemp } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { syncDirectory } from "@lervo/filesystem-durability";

import { fileHash, moveAside, placeIfFree } from "./file-placement.js";
import {
  beforePath,
  safeTarget,
  takenPath,
  type JournalOperation,
  type KnowledgeMaterializationJournal,
} from "./materialization-journal.js";
import { ensureSafeParent, pruneEmptyParents } from "./safe-parent-directories.js";
import { RepositoryKnowledgeError } from "./types.js";

/** A save that found no free place, and the file that holds it now. */
interface KeptSave {
  path: string;
  keptAt: string;
}

function changed(path: string): RepositoryKnowledgeError {
  return new RepositoryKnowledgeError(
    "knowledge_plan_stale",
    `${path} changed while Lervo was writing it.`,
  );
}

async function syncParents(...paths: string[]): Promise<void> {
  for (const folder of new Set(paths.map((path) => dirname(path)))) await syncDirectory(folder);
}

/** Sets the file at a target aside, whatever it holds by now. Its bytes are compared later. */
export async function takeOriginal(
  transaction: string,
  index: number,
  target: string,
  path: string,
): Promise<void> {
  const aside = beforePath(transaction, index);
  if (!(await moveAside(target, aside))) throw changed(path);
  await syncParents(target, aside);
}

/** Puts one output in place, and never over a file that someone saved there meanwhile. */
export async function publish(staged: string, target: string, path: string): Promise<void> {
  if (!(await placeIfFree(staged, target))) throw changed(path);
  await syncParents(target, staged);
}

/** Compares every file set aside with the bytes the plan was made for, before the write is recorded. */
export async function assertOriginalsUnchanged(
  transaction: string,
  operations: JournalOperation[],
): Promise<void> {
  for (const [index, operation] of operations.entries()) {
    // A created file had no original, and a moved one is its own output.
    if (operation.action === "create" || operation.action === "move") continue;
    if ((await fileHash(beforePath(transaction, index))) !== operation.beforeHash)
      throw changed(operation.path);
  }
}

/** Keeps a save outside the transaction, whose folder goes away. */
async function keepBeside(transaction: string, file: string, path: string): Promise<KeptSave> {
  const folder = await mkdtemp(resolve(dirname(transaction), "kept-save-"));
  const keptAt = resolve(folder, basename(path));
  await placeIfFree(file, keptAt);
  await syncParents(keptAt, folder, file);
  return { path, keptAt };
}

/**
 * Puts a file back at the first free place. When none is free, the file there is newer: the bytes
 * the plan knew are then left to go with the transaction, and a save is kept beside it.
 */
async function putBack(
  root: string,
  transaction: string,
  item: { file: string; path: string; knownHash: string | null },
  places: string[],
): Promise<KeptSave | null> {
  for (const place of places) {
    await ensureSafeParent(root, place);
    if (await placeIfFree(item.file, place)) {
      await syncParents(place, item.file);
      return null;
    }
    const held = await fileHash(item.file);
    if (held === item.knownHash || held === (await fileHash(place))) return null;
  }
  return keepBeside(transaction, item.file, item.path);
}

/** Takes an output back, and returns it at once when it turns out to hold a save. */
async function takeOutput(
  root: string,
  transaction: string,
  index: number,
  operation: JournalOperation,
  output: string,
): Promise<KeptSave | null> {
  const taken = takenPath(transaction, index);
  // A recovery that was itself cut off may have taken it already.
  if ((await fileHash(taken)) === null) {
    if ((await fileHash(output)) !== operation.afterHash) return null;
    if (!(await moveAside(output, taken))) return null;
    await syncParents(output, taken);
  }
  if ((await fileHash(taken)) === operation.afterHash) return null;
  const item = { file: taken, path: operation.path, knownHash: operation.afterHash };
  return putBack(root, transaction, item, [output]);
}

function originalMissing(path: string): RepositoryKnowledgeError {
  return new RepositoryKnowledgeError(
    "knowledge_rollback_failed",
    `The original of ${path} is not where the transaction set it aside, so it cannot be restored.`,
  );
}

/** A moved file is its own original: it goes back with whatever it holds. */
async function undoMove(
  root: string,
  transaction: string,
  index: number,
  operation: JournalOperation,
  wasPublished: boolean,
): Promise<KeptSave | null> {
  const source = safeTarget(root, operation.path);
  const destination = safeTarget(root, operation.destinationPath!);
  const taken = takenPath(transaction, index);
  if ((await fileHash(taken)) === null) {
    const isOurs = (await fileHash(destination)) === operation.afterHash;
    if (isOurs || (await fileHash(source)) === null)
      if (await moveAside(destination, taken)) await syncParents(destination, taken);
  }
  if ((await fileHash(taken)) === null) {
    if (wasPublished && (await fileHash(source)) === null) throw originalMissing(operation.path);
    return null;
  }
  const item = { file: taken, path: operation.path, knownHash: operation.beforeHash };
  return putBack(root, transaction, item, [source, destination]);
}

async function undoOperation(
  root: string,
  transaction: string,
  index: number,
  operation: JournalOperation,
  wasPublished: boolean,
): Promise<(KeptSave | null)[]> {
  const source = safeTarget(root, operation.path);
  const output =
    operation.destinationPath === undefined ? source : safeTarget(root, operation.destinationPath);
  const original = beforePath(transaction, index);
  if (operation.action === "create")
    return [await takeOutput(root, transaction, index, operation, output)];
  if ((await fileHash(original)) === null) {
    if (operation.action === "move")
      return [await undoMove(root, transaction, index, operation, wasPublished)];
    const hasOutput =
      operation.afterHash !== null && (await fileHash(output)) === operation.afterHash;
    if (hasOutput || (wasPublished && (await fileHash(source)) === null))
      throw originalMissing(operation.path);
    return [];
  }
  const kept =
    operation.afterHash === null
      ? null
      : await takeOutput(root, transaction, index, operation, output);
  const item = { file: original, path: operation.path, knownHash: operation.beforeHash };
  return [kept, await putBack(root, transaction, item, [source])];
}

/** Restores what the transaction changed, except where a save is newer. Answers the saves kept. */
export async function undoOperations(
  root: string,
  transaction: string,
  journal: KnowledgeMaterializationJournal,
): Promise<KeptSave[]> {
  const kept: (KeptSave | null)[] = [];
  for (let index = journal.operations.length - 1; index >= 0; index -= 1) {
    const wasPublished = index < journal.publishedCount;
    // An operation that never began left its files alone, so whatever they hold is not Lervo's.
    if (!wasPublished && index !== journal.activeIndex) continue;
    const operation = journal.operations[index]!;
    kept.push(...(await undoOperation(root, transaction, index, operation, wasPublished)));
    const output = safeTarget(root, operation.destinationPath ?? operation.path);
    await pruneEmptyParents(root, dirname(output));
  }
  return kept.filter((item) => item !== null);
}

/**
 * After a recorded write: an editor that had a file open writes to the one set aside, so a file
 * that changed there goes back to its place before the transaction is deleted.
 */
export async function returnLateSaves(
  root: string,
  transaction: string,
  journal: KnowledgeMaterializationJournal,
): Promise<KeptSave[]> {
  const kept: (KeptSave | null)[] = [];
  for (const [index, operation] of journal.operations.entries()) {
    if (operation.action === "create" || operation.action === "move") continue;
    const original = beforePath(transaction, index);
    const held = await fileHash(original);
    if (held === null || held === operation.beforeHash) continue;
    const source = safeTarget(root, operation.path);
    if (operation.action === "update")
      kept.push(await takeOutput(root, transaction, index, operation, source));
    const item = { file: original, path: operation.path, knownHash: operation.beforeHash };
    kept.push(await putBack(root, transaction, item, [source]));
  }
  return kept.filter((item) => item !== null);
}
