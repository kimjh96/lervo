import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  DOCUMENT_FRESHNESS_SUSPICION_ROOT,
  MAXIMUM_SUSPICION_FILE_BYTES,
  withSuspicionStoreLock,
  writeSuspicionFile,
} from "./document-freshness-suspicion-files.js";
import {
  openDocumentFreshnessSuspicions,
  type DocumentFreshnessSuspicionSetV1,
  type DocumentFreshnessSuspicionSettlement,
} from "./document-freshness-suspicion-queue.js";
import {
  validDocumentFreshnessSuspicionSet,
  validDocumentFreshnessTime,
} from "./document-freshness-suspicion-validation.js";

const SETS_PATH = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/sets.json`;
/** Bounded retention: at most this many sets, and fully settled sets only for this long. */
const MAXIMUM_SUSPICION_SETS = 512;
const SETTLED_RETENTION_MILLISECONDS = 30 * 24 * 60 * 60 * 1000;
export { MAXIMUM_CHECKED_COMMITS } from "./document-freshness-suspicion-validation.js";
/**
 * The stored sets and what retention had to drop to stay bounded. An unreadable store holds none,
 * and invalid sets prove nothing.
 */
export interface DocumentFreshnessSuspicionStore {
  sets: DocumentFreshnessSuspicionSetV1[];
  /** Sets dropped for capacity since the store began; expired settled sets are not counted. */
  droppedSetCount: number;
  lastDroppedAt: string | null;
}

export async function readDocumentFreshnessSuspicionStore(
  root: string,
): Promise<DocumentFreshnessSuspicionStore> {
  const empty = { sets: [], droppedSetCount: 0, lastDroppedAt: null };
  try {
    const path = resolve(root, SETS_PATH);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAXIMUM_SUSPICION_FILE_BYTES)
      return empty;
    const value = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    if (value.schemaVersion !== 1 || !Array.isArray(value.sets)) return empty;
    return {
      sets: value.sets.filter(validDocumentFreshnessSuspicionSet),
      droppedSetCount: Number.isSafeInteger(value.droppedSetCount)
        ? (value.droppedSetCount as number)
        : 0,
      lastDroppedAt: validDocumentFreshnessTime(value.lastDroppedAt) ? value.lastDroppedAt : null,
    };
  } catch {
    return empty;
  }
}

export async function readDocumentFreshnessSuspicionSets(
  root: string,
): Promise<DocumentFreshnessSuspicionSetV1[]> {
  return (await readDocumentFreshnessSuspicionStore(root)).sets;
}

function fullySettled(set: DocumentFreshnessSuspicionSetV1): boolean {
  return set.documents.every(
    (document) =>
      document.settlement !== null &&
      document.settlement.settlement !== "unresolved" &&
      document.settlement.settlement !== "queued",
  );
}

/**
 * Newest first: settled sets expire after their retention, and the store keeps at most
 * `MAXIMUM_SUSPICION_SETS`. Past the bound, the oldest settled sets go before any open one, and
 * every set dropped for capacity is counted, never lost silently.
 */
export function retainDocumentFreshnessSuspicionSets(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  now: Date,
): { kept: DocumentFreshnessSuspicionSetV1[]; dropped: number } {
  const live = [...sets]
    .sort((left, right) => (left.occurredAt < right.occurredAt ? 1 : -1))
    .filter(
      (set) =>
        !fullySettled(set) ||
        now.getTime() - Date.parse(set.occurredAt) <= SETTLED_RETENTION_MILLISECONDS,
    );
  if (live.length <= MAXIMUM_SUSPICION_SETS) return { kept: live, dropped: 0 };
  const open = live.filter((set) => !fullySettled(set));
  const settled = live.filter(fullySettled);
  const keptOpen = open.slice(0, MAXIMUM_SUSPICION_SETS);
  const keptSettled = settled.slice(0, MAXIMUM_SUSPICION_SETS - keptOpen.length);
  const kept = [...keptOpen, ...keptSettled].sort((left, right) =>
    left.occurredAt < right.occurredAt ? 1 : -1,
  );
  return { kept, dropped: live.length - kept.length };
}

/**
 * Replaces the stored sets with `update(current)`, bounded by retention, under the store lock.
 * Returns the kept sets and how many this write dropped for capacity.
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
    const { kept, dropped } = retainDocumentFreshnessSuspicionSets(
      (await update(store.sets)).filter(validDocumentFreshnessSuspicionSet),
      now,
    );
    await writeSuspicionFile(root, SETS_PATH, {
      schemaVersion: 1,
      sets: kept,
      droppedSetCount: store.droppedSetCount + dropped,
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
