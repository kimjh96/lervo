import {
  addToCount,
  DOCUMENT_FRESHNESS_SUSPICION_ROOT,
  keepDamagedSuspicionFile,
  readSuspicionFile,
  storedCount,
  type SuspicionFileUnreadable,
  withSuspicionStoreLock,
  writeSuspicionFile,
} from "./document-freshness-suspicion-files.js";
import {
  openDocumentFreshnessSuspicions,
  type DocumentFreshnessSuspicionSetV1,
  type DocumentFreshnessSuspicionSettlement,
} from "./document-freshness-suspicion-queue.js";
import { retainDocumentFreshnessSuspicionSets } from "./document-freshness-suspicion-retention.js";
import {
  validDocumentFreshnessSuspicionSet,
  validDocumentFreshnessTime,
} from "./document-freshness-suspicion-validation.js";

const SETS_PATH = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/sets.json`;
export { MAXIMUM_CHECKED_COMMITS } from "./document-freshness-suspicion-validation.js";
/**
 * The stored sets and what the store lost. Only a store that does not exist yet reads as zero; an
 * unknown count is null.
 */
export interface DocumentFreshnessSuspicionStore {
  sets: DocumentFreshnessSuspicionSetV1[];
  /**
   * Why `sets` is empty although a store exists: Lervo could not read it now (`read_failed`), or
   * it holds no store (`content_invalid`). Null when `sets` is what the store holds.
   */
  unreadable: SuspicionFileUnreadable | null;
  /**
   * Sets dropped since the store began, for capacity or because they could not be read; expired
   * answered sets are not counted.
   */
  droppedSetCount: number | null;
  /**
   * Suspicions that were open in the dropped sets, so nothing asks about them any more. Null when
   * sets were dropped and what they held is unknown.
   */
  droppedOpenSuspicionCount: number | null;
  lastDroppedAt: string | null;
}

export async function readDocumentFreshnessSuspicionStore(
  root: string,
): Promise<DocumentFreshnessSuspicionStore> {
  const unknown = (unreadable: SuspicionFileUnreadable) => ({
    sets: [],
    unreadable,
    droppedSetCount: null,
    droppedOpenSuspicionCount: null,
    lastDroppedAt: null,
  });
  const file = await readSuspicionFile(root, SETS_PATH);
  if (file.status === "absent")
    return {
      sets: [],
      unreadable: null,
      droppedSetCount: 0,
      droppedOpenSuspicionCount: 0,
      lastDroppedAt: null,
    };
  if (file.status === "unreadable") return unknown(file.reason);
  const value = file.value as Record<string, unknown> | null;
  if (value?.schemaVersion !== 1 || !Array.isArray(value.sets)) return unknown("content_invalid");
  const sets = value.sets.filter(validDocumentFreshnessSuspicionSet);
  const unread = value.sets.length - sets.length;
  const droppedSetCount = addToCount(storedCount(value.droppedSetCount), unread);
  // A set this version cannot read may hold open suspicions, and an older version did not count.
  const openUnknown =
    unread > 0 || (value.droppedOpenSuspicionCount === undefined && droppedSetCount !== 0);
  return {
    sets,
    unreadable: null,
    droppedSetCount,
    droppedOpenSuspicionCount: openUnknown ? null : storedCount(value.droppedOpenSuspicionCount),
    lastDroppedAt: validDocumentFreshnessTime(value.lastDroppedAt) ? value.lastDroppedAt : null,
  };
}

/** The stored sets, none when the store is unreadable: for callers to whom a set only adds. */
export async function readDocumentFreshnessSuspicionSets(
  root: string,
): Promise<DocumentFreshnessSuspicionSetV1[]> {
  return (await readDocumentFreshnessSuspicionStore(root)).sets;
}

/**
 * Replaces the stored sets with `update(current)`, bounded by retention, under the store lock.
 * Returns the kept sets and how many this write dropped for capacity. A store that could not be
 * read now may be whole, so it is kept and the update fails; a damaged one is kept beside the new
 * store, whose drop counts stay unknown.
 */
export async function updateDocumentFreshnessSuspicionSets(
  root: string,
  now: Date,
  update: (
    sets: DocumentFreshnessSuspicionSetV1[],
  ) => DocumentFreshnessSuspicionSetV1[] | Promise<DocumentFreshnessSuspicionSetV1[]>,
): Promise<{ sets: DocumentFreshnessSuspicionSetV1[]; dropped: number }> {
  return withSuspicionStoreLock(root, async () => {
    const store = await readDocumentFreshnessSuspicionStore(root);
    if (store.unreadable === "read_failed")
      throw Object.assign(new Error("The suspicion sets could not be read."), {
        code: "freshness_suspicions_unreadable",
      });
    const { kept, dropped, droppedOpenSuspicions } = retainDocumentFreshnessSuspicionSets(
      (await update(store.sets)).filter(validDocumentFreshnessSuspicionSet),
      now,
    );
    if (store.unreadable !== null) await keepDamagedSuspicionFile(root, SETS_PATH);
    await writeSuspicionFile(root, SETS_PATH, {
      schemaVersion: 1,
      sets: kept,
      droppedSetCount: addToCount(store.droppedSetCount, dropped),
      droppedOpenSuspicionCount: addToCount(store.droppedOpenSuspicionCount, droppedOpenSuspicions),
      lastDroppedAt: dropped > 0 ? now.toISOString() : store.lastDroppedAt,
    });
    return { sets: kept, dropped };
  });
}

/** Adds one suspicion set. */
export async function recordDocumentFreshnessSuspicionSet(
  root: string,
  now: Date,
  set: DocumentFreshnessSuspicionSetV1,
): Promise<void> {
  await updateDocumentFreshnessSuspicionSets(root, now, (sets) => [
    ...sets.filter((item) => item.suspicionSetId !== set.suspicionSetId),
    set,
  ]);
}

/**
 * Settles the open suspicion of one document: the entry in the newest set naming it, when that
 * entry is unsettled, `unresolved`, or `queued`. When one turn end recorded the document in two
 * checkouts, `checkoutDigest`'s entry is the one settled. Returns the settled set's identifier, or null when
 * the document has no open suspicion.
 */
export async function settleDocumentFreshnessSuspicion(
  root: string,
  now: Date,
  documentPath: string,
  settlement: DocumentFreshnessSuspicionSettlement,
  checkoutDigest?: string,
): Promise<string | null> {
  let settled: string | null = null;
  await updateDocumentFreshnessSuspicionSets(root, now, (sets) => {
    const open = openDocumentFreshnessSuspicions(sets, checkoutDigest).find(
      (item) => item.document.documentPath === documentPath,
    );
    if (open === undefined) return sets;
    settled = open.suspicionSetId;
    return sets.map((set) =>
      set.suspicionSetId !== open.suspicionSetId
        ? set
        : {
            ...set,
            documents: set.documents.map((document) =>
              document.documentPath === documentPath ? { ...document, settlement } : document,
            ),
          },
    );
  });
  return settled;
}
