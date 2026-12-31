import {
  addToCount,
  DOCUMENT_FRESHNESS_SUSPICION_ROOT,
  readSuspicionFile,
  storedCount,
  type SuspicionFileUnreadable,
  withSuspicionStoreLock,
  writeSuspicionFile,
} from "./document-freshness-suspicion-files.js";
import type { DocumentFreshnessEnforcementPoint } from "./document-freshness-suspicion-queue.js";
import {
  documentFreshnessEnforcementPoints,
  validDocumentFreshnessTime,
} from "./document-freshness-suspicion-validation.js";

/**
 * ADR-0716 section 6: a change a gate could not check (`document.freshness.gate.unchecked`, kept in
 * private state until the event joins the next schema). The turn end, else the resident, checks it.
 */
export interface DocumentFreshnessUncheckedChange {
  enforcementPoint: DocumentFreshnessEnforcementPoint;
  changeDigest: string;
  /**
   * ADR-0716 section 7's codes, plus five: Git failed to list the paths a commit changes
   * (`staged_paths_unavailable`) or ran into its limit (`staged_paths_timed_out`), could not read
   * what a turn changed (`turn_change_unavailable`), or found a change in a checkout the turn
   * reached that no editing tool of the turn named (`turn_authorship_unknown`), so nothing was
   * checked; `check_failed` is any other failure of the check, at `failedStep`.
   */
  reasonCode:
    | "relation_web_missing"
    | "relation_web_stale"
    | "deadline_exceeded"
    | "store_unavailable"
    | "staged_paths_unavailable"
    | "staged_paths_timed_out"
    | "turn_change_unavailable"
    | "turn_authorship_unknown"
    | "check_failed";
  occurredAt: string;
  /**
   * Where the unchecked change starts. For the resident, its range: one record per start, which a
   * later check that covers the range clears. For the commit gate, the commit HEAD was on, by which
   * the turn end knows whether it checked the commit made from there; absent when the gate could
   * not know it, as before a command that may switch branches.
   */
  baseRevision?: string;
  /** Which step failed, such as `policy` or `git_range`, so the reason says what to look at. */
  failedStep?: string;
  /**
   * What the failed step said, for whoever looks into it: at most `MAXIMUM_FAILURE_LENGTH`
   * characters and no document text. Absent when nothing said why, and in older records.
   */
  failure?: string;
  /**
   * The checkout the change is in. Only a turn end there can have checked a commit made there, and
   * a turn that moved can miss one check in each of its checkouts.
   */
  checkoutDigest?: string;
}

const UNCHECKED_PATH = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/unchecked.json`;
const MAXIMUM_UNCHECKED_CHANGES = 256;
const MAXIMUM_FAILURE_LENGTH = 500;
const reasonCodes = new Set([
  "relation_web_missing",
  "relation_web_stale",
  "deadline_exceeded",
  "store_unavailable",
  "staged_paths_unavailable",
  "staged_paths_timed_out",
  "turn_change_unavailable",
  "turn_authorship_unknown",
  "check_failed",
]);

function validUncheckedChange(item: unknown): item is DocumentFreshnessUncheckedChange {
  const change = item as Record<string, unknown> | null;
  return (
    typeof change === "object" &&
    change !== null &&
    documentFreshnessEnforcementPoints.has(change.enforcementPoint as string) &&
    typeof change.changeDigest === "string" &&
    reasonCodes.has(change.reasonCode as string) &&
    validDocumentFreshnessTime(change.occurredAt) &&
    ["baseRevision", "failedStep", "failure", "checkoutDigest"].every(
      (key) => change[key] === undefined || typeof change[key] === "string",
    )
  );
}

/**
 * The kept unchecked changes and what was dropped. A dropped record is a change no check covered,
 * so it is counted and reported beside the kept ones, never lost silently. A count is null when it
 * is unknown; only a store that does not exist yet reads as zero.
 */
export interface DocumentFreshnessUncheckedStore {
  changes: DocumentFreshnessUncheckedChange[];
  /**
   * Why `changes` is empty although a store exists: Lervo could not read it now (`read_failed`),
   * or it holds no store (`content_invalid`). Null when `changes` is what the store holds.
   */
  unreadable: SuspicionFileUnreadable | null;
  /**
   * Records dropped since the store began, for capacity or because they could not be read;
   * records a check cleared are not counted.
   */
  droppedCount: number | null;
  /**
   * How many of the dropped are ranges of the resident no later check covered. Only a check from
   * the covered HEAD of a view covers them, and it makes this zero. Null when some were dropped
   * and whose they were is unknown.
   */
  droppedResidentCount: number | null;
  lastDroppedAt: string | null;
  /**
   * Records a later check covered and removed since the store began, so how many checks missed
   * stays known: kept, dropped, and covered.
   */
  coveredCount: number | null;
}

const ABSENT: DocumentFreshnessUncheckedStore = {
  changes: [],
  unreadable: null,
  droppedCount: 0,
  droppedResidentCount: 0,
  lastDroppedAt: null,
  coveredCount: 0,
};

function unknownStore(unreadable: SuspicionFileUnreadable): DocumentFreshnessUncheckedStore {
  return {
    ...ABSENT,
    unreadable,
    droppedCount: null,
    droppedResidentCount: null,
    coveredCount: null,
  };
}

function parseUncheckedStore(content: unknown): DocumentFreshnessUncheckedStore {
  const value = content as Record<string, unknown> | null;
  if (!Array.isArray(value?.changes)) return unknownStore("content_invalid");
  const changes = value.changes.filter(validUncheckedChange);
  // A record this version cannot read is still a change nobody checked, by a check it cannot name.
  const unread = value.changes.length - changes.length;
  const droppedCount = addToCount(storedCount(value.droppedCount), unread);
  const ownerUnknown =
    unread > 0 || (value.droppedResidentCount === undefined && droppedCount !== 0);
  return {
    changes,
    unreadable: null,
    droppedCount,
    droppedResidentCount: ownerUnknown ? null : storedCount(value.droppedResidentCount),
    coveredCount: storedCount(value.coveredCount),
    lastDroppedAt: validDocumentFreshnessTime(value.lastDroppedAt) ? value.lastDroppedAt : null,
  };
}

export async function readDocumentFreshnessUncheckedStore(
  root: string,
): Promise<DocumentFreshnessUncheckedStore> {
  const file = await readSuspicionFile(root, UNCHECKED_PATH);
  if (file.status === "absent") return ABSENT;
  return file.status === "read" ? parseUncheckedStore(file.value) : unknownStore(file.reason);
}

export async function readDocumentFreshnessUncheckedChanges(
  root: string,
): Promise<DocumentFreshnessUncheckedChange[]> {
  return (await readDocumentFreshnessUncheckedStore(root)).changes;
}

/**
 * A resident range is known by its start. Turns of two checkouts can start at one revision, and a
 * turn that moved can make one change in both, so each is known by its change and its checkout. A
 * commit's change names only its paths, which commits of two branches
 * or checkouts can share, so it is known by where it was made too, or by its time when it names no
 * start: two such misses may be two commits.
 */
function uncheckedKey(change: DocumentFreshnessUncheckedChange): string {
  const { enforcementPoint, changeDigest, baseRevision, checkoutDigest, occurredAt } = change;
  const known =
    enforcementPoint === "resident"
      ? [baseRevision ?? changeDigest]
      : enforcementPoint === "commit_gate"
        ? [changeDigest, checkoutDigest ?? "", baseRevision ?? occurredAt]
        : [changeDigest, checkoutDigest ?? ""];
  return [enforcementPoint, ...known].join("\u0000");
}

function residentRange(change: DocumentFreshnessUncheckedChange): boolean {
  return change.enforcementPoint === "resident";
}

/**
 * The changes the bound keeps, in their order. The oldest misses of a gate go first, because the
 * resident still checks those changes; a dropped range of the resident needs a check of everything
 * since the covered HEAD, so it goes only when nothing else is left to drop.
 */
function withinUncheckedBound(
  changes: DocumentFreshnessUncheckedChange[],
): DocumentFreshnessUncheckedChange[] {
  const excess = changes.length - MAXIMUM_UNCHECKED_CHANGES;
  if (excess <= 0) return changes;
  const dropped = new Set(
    [...changes.filter((change) => !residentRange(change)), ...changes.filter(residentRange)].slice(
      0,
      excess,
    ),
  );
  return changes.filter((change) => !dropped.has(change));
}

/**
 * Replaces the unchecked changes with `update(current)` under the store lock. Each one the bound
 * drops is counted in `droppedCount`, a range of the resident in `droppedResidentCount` too. A
 * store that could not be read now may be whole, so it is kept and the update fails; one that holds
 * no store is replaced, and its counts stay unknown.
 */
async function updateUncheckedChanges(
  root: string,
  now: Date,
  update: (store: DocumentFreshnessUncheckedStore) => {
    changes: DocumentFreshnessUncheckedChange[];
    covered: number;
    /** Whether a check covered the ranges dropped before this update. */
    droppedCovered?: boolean;
  },
): Promise<void> {
  await withSuspicionStoreLock(root, async () => {
    const store = await readDocumentFreshnessUncheckedStore(root);
    if (store.unreadable === "read_failed")
      throw Object.assign(new Error("The unchecked changes could not be read."), {
        code: "freshness_unchecked_unreadable",
      });
    const { changes: updated, covered, droppedCovered = false } = update(store);
    const changes = withinUncheckedBound(updated);
    const dropped = updated.length - changes.length;
    const droppedResident =
      updated.filter(residentRange).length - changes.filter(residentRange).length;
    await writeSuspicionFile(root, UNCHECKED_PATH, {
      schemaVersion: 1,
      changes,
      droppedCount: addToCount(store.droppedCount, dropped),
      droppedResidentCount: addToCount(
        droppedCovered ? 0 : store.droppedResidentCount,
        droppedResident,
      ),
      coveredCount: addToCount(store.coveredCount, covered),
      lastDroppedAt: dropped > 0 ? now.toISOString() : store.lastDroppedAt,
    });
  });
}

/**
 * Records one unchecked change. A record for the same change, or for the same resident start,
 * is replaced, so a check that keeps failing stays one record. A commit's miss that names no start
 * is the exception: every attempt adds one, since two such misses may be two commits. At most
 * `MAXIMUM_UNCHECKED_CHANGES` are kept, and the others are counted as dropped.
 */
export async function recordDocumentFreshnessUncheckedChange(
  root: string,
  change: DocumentFreshnessUncheckedChange,
): Promise<void> {
  const { failure } = change;
  const kept =
    failure === undefined
      ? change
      : { ...change, failure: failure.slice(0, MAXIMUM_FAILURE_LENGTH) };
  await updateUncheckedChanges(root, new Date(change.occurredAt), ({ changes }) => ({
    changes: [...changes.filter((item) => uncheckedKey(item) !== uncheckedKey(change)), kept],
    covered: 0,
  }));
}

/** Removes the unchecked changes a later check covered, and counts them. */
export async function clearDocumentFreshnessUncheckedChanges(
  root: string,
  covered: (change: DocumentFreshnessUncheckedChange) => boolean,
): Promise<void> {
  // Removing records never passes the bound, so the time of a drop is never needed here.
  await updateUncheckedChanges(root, new Date(), ({ changes }) => {
    const kept = changes.filter((item) => !covered(item));
    return { changes: kept, covered: changes.length - kept.length };
  });
}

/**
 * Removes the resident's ranges one successful check covered: those that name one of `starts`, and
 * with `lost` every range that store held, the dropped ones included. `lost` is the store the check
 * began from, so a range recorded or dropped while it ran stays.
 */
export async function clearDocumentFreshnessResidentRanges(
  root: string,
  covered: { starts: ReadonlySet<string>; lost: DocumentFreshnessUncheckedStore | null },
): Promise<void> {
  const { starts, lost } = covered;
  const known = new Set(lost?.changes.map(uncheckedRecord));
  await updateUncheckedChanges(root, new Date(), (store) => {
    const kept = store.changes.filter(
      (change) =>
        !residentRange(change) ||
        (!known.has(uncheckedRecord(change)) &&
          (change.baseRevision === undefined || !starts.has(change.baseRevision))),
    );
    return {
      changes: kept,
      covered: store.changes.length - kept.length,
      droppedCovered: lost !== null && sameDrops(lost, store),
    };
  });
}

/** One record as written: a range recorded again since has another time. */
function uncheckedRecord(change: DocumentFreshnessUncheckedChange): string {
  return `${uncheckedKey(change)}\u0000${change.occurredAt}`;
}

/** Whether nothing was dropped between two readings of the store. */
function sameDrops(
  before: DocumentFreshnessUncheckedStore,
  after: DocumentFreshnessUncheckedStore,
): boolean {
  return (
    before.unreadable === after.unreadable &&
    before.droppedCount === after.droppedCount &&
    before.droppedResidentCount === after.droppedResidentCount &&
    before.lastDroppedAt === after.lastDroppedAt
  );
}
