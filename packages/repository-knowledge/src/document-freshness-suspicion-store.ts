import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { withSqliteFileLock } from "@lervo/sqlite-connection";

import {
  DOCUMENT_FRESHNESS_SUSPICION_SET_ID,
  MAXIMUM_SUSPECT_DOCUMENTS,
  openDocumentFreshnessSuspicions,
  type DocumentFreshnessEnforcementPoint,
  type DocumentFreshnessSuspicionSetV1,
  type DocumentFreshnessSuspicionSettlement,
} from "./document-freshness-suspicion-queue.js";
import { canonicalJson } from "./integrity.js";

/** ADR-0716 section 7: private, rebuildable suspicion state. */
const DOCUMENT_FRESHNESS_SUSPICION_ROOT = ".lervo/state/knowledge/freshness-suspicions";
const SETS_PATH = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/sets.json`;
const MAXIMUM_BYTES = 8 * 1024 * 1024;
/** Bounded retention: at most this many sets, and fully settled sets only for this long. */
const MAXIMUM_SUSPICION_SETS = 512;
const SETTLED_RETENTION_MILLISECONDS = 30 * 24 * 60 * 60 * 1000;
/** Short, because the commit gate has 500 ms in all. */
const STORE_LOCK_WAIT_MS = 200;
const enforcementPoints = new Set(["commit_gate", "turn_end", "resident"]);
const settlements = new Set(["updated", "confirmed", "unresolved", "queued", "superseded"]);

function relativePath(path: unknown): path is string {
  return (
    typeof path === "string" &&
    path.length > 0 &&
    path.length <= 1024 &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    !path.split("/").some((part) => part === ".." || part === "." || part === "")
  );
}

function validTime(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validSettlement(value: unknown): boolean {
  if (value === null) return true;
  const item = value as Record<string, unknown> | undefined;
  return (
    typeof item === "object" &&
    settlements.has(item.settlement as string) &&
    (item.documentHash === null || typeof item.documentHash === "string") &&
    validTime(item.occurredAt) &&
    (item.sessionDigest === undefined || typeof item.sessionDigest === "string") &&
    (item.lines === undefined ||
      (Array.isArray(item.lines) &&
        item.lines.length <= 256 &&
        item.lines.every(
          (line: Record<string, unknown>) =>
            typeof line?.target === "string" && typeof line.lineHash === "string",
        )))
  );
}

function validDocument(value: unknown): boolean {
  const item = value as Record<string, unknown> | null;
  return (
    typeof item === "object" &&
    item !== null &&
    relativePath(item.documentPath) &&
    typeof item.summary === "boolean" &&
    Array.isArray(item.reasons) &&
    item.reasons.length <= 256 &&
    item.reasons.every(
      (reason: Record<string, unknown>) =>
        typeof reason?.reason === "string" &&
        typeof reason.target === "string" &&
        Number.isSafeInteger(reason.line) &&
        (reason.via === null || typeof reason.via === "string"),
    ) &&
    validSettlement(item.settlement)
  );
}

function validDocumentFreshnessSuspicionSet(
  value: unknown,
): value is DocumentFreshnessSuspicionSetV1 {
  const set = value as Record<string, unknown> | null;
  return (
    typeof set === "object" &&
    set !== null &&
    set.schemaVersion === 1 &&
    typeof set.suspicionSetId === "string" &&
    DOCUMENT_FRESHNESS_SUSPICION_SET_ID.test(set.suspicionSetId) &&
    enforcementPoints.has(set.enforcementPoint as string) &&
    typeof set.changeDigest === "string" &&
    (set.baseRevision === null || typeof set.baseRevision === "string") &&
    (set.headRevision === null || typeof set.headRevision === "string") &&
    (set.workId === null || typeof set.workId === "string") &&
    validTime(set.occurredAt) &&
    Array.isArray(set.documents) &&
    set.documents.length <= MAXIMUM_SUSPECT_DOCUMENTS &&
    set.documents.every(validDocument) &&
    Number.isSafeInteger(set.truncatedCount)
  );
}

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
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAXIMUM_BYTES) return empty;
    const value = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    if (value.schemaVersion !== 1 || !Array.isArray(value.sets)) return empty;
    return {
      sets: value.sets.filter(validDocumentFreshnessSuspicionSet),
      droppedSetCount: Number.isSafeInteger(value.droppedSetCount)
        ? (value.droppedSetCount as number)
        : 0,
      lastDroppedAt: validTime(value.lastDroppedAt) ? value.lastDroppedAt : null,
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
    await writeBounded(root, SETS_PATH, {
      schemaVersion: 1,
      sets: kept,
      droppedSetCount: store.droppedSetCount + dropped,
      lastDroppedAt: dropped > 0 ? now.toISOString() : store.lastDroppedAt,
    });
    return { sets: kept, dropped };
  });
}

/**
 * Every read, change, and write of the store holds one lock, so the commit gate, the turn end,
 * `confirm`, and the resident never lose each other's sets. A wait that runs out throws, and the
 * caller reports the check as unchecked (`store_unavailable`).
 */
async function withSuspicionStoreLock<T>(root: string, update: () => Promise<T>): Promise<T> {
  await mkdir(resolve(root, DOCUMENT_FRESHNESS_SUSPICION_ROOT), { recursive: true, mode: 0o700 });
  return withSqliteFileLock(
    resolve(root, `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/store.lock`),
    update,
    {
      waitMs: STORE_LOCK_WAIT_MS,
    },
  );
}

async function writeBounded(root: string, relative: string, value: unknown): Promise<void> {
  const bytes = canonicalJson(value);
  if (Buffer.byteLength(bytes) > MAXIMUM_BYTES)
    throw Object.assign(new Error("Freshness suspicion capacity exceeded."), {
      code: "freshness_suspicion_capacity",
    });
  const path = resolve(root, relative);
  const temporary = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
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
 * entry is unsettled, `unresolved`, or `queued`. Returns the settled set's identifier, or null when
 * the document has no open suspicion.
 */
export async function settleDocumentFreshnessSuspicion(
  root: string,
  now: Date,
  documentPath: string,
  settlement: DocumentFreshnessSuspicionSettlement,
): Promise<string | null> {
  let settled: string | null = null;
  await updateDocumentFreshnessSuspicionSets(root, now, (sets) => {
    const open = openDocumentFreshnessSuspicions(sets).find(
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

/**
 * ADR-0716 section 6: a change a gate could not check (`document.freshness.gate.unchecked`, kept in
 * private state until the event joins the next schema). The turn end, else the resident, checks it.
 */
export interface DocumentFreshnessUncheckedChange {
  enforcementPoint: DocumentFreshnessEnforcementPoint;
  changeDigest: string;
  /**
   * ADR-0716 section 7's codes, plus `staged_paths_unavailable`: Git could not list the paths a
   * commit changes, so the commit gate checked nothing.
   */
  reasonCode:
    | "relation_web_missing"
    | "relation_web_stale"
    | "deadline_exceeded"
    | "store_unavailable"
    | "staged_paths_unavailable";
  occurredAt: string;
  /**
   * The revision the unchecked range starts at, for the resident: one record per start, which a
   * later check that covers the range clears.
   */
  baseRevision?: string;
  /** Which step failed, such as `policy` or `git_range`, so the reason says what to look at. */
  failedStep?: string;
}

const UNCHECKED_PATH = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/unchecked.json`;
const MAXIMUM_UNCHECKED_CHANGES = 256;
const reasonCodes = new Set([
  "relation_web_missing",
  "relation_web_stale",
  "deadline_exceeded",
  "store_unavailable",
  "staged_paths_unavailable",
]);

function validUncheckedChange(item: unknown): item is DocumentFreshnessUncheckedChange {
  const change = item as Record<string, unknown> | null;
  return (
    typeof change === "object" &&
    change !== null &&
    enforcementPoints.has(change.enforcementPoint as string) &&
    typeof change.changeDigest === "string" &&
    reasonCodes.has(change.reasonCode as string) &&
    validTime(change.occurredAt) &&
    ["baseRevision", "failedStep"].every(
      (key) => change[key] === undefined || typeof change[key] === "string",
    )
  );
}

/**
 * The kept unchecked changes and what the bound had to drop. A dropped record is a change no
 * check covered, so it is counted and reported beside the kept ones, never lost silently.
 */
export interface DocumentFreshnessUncheckedStore {
  changes: DocumentFreshnessUncheckedChange[];
  /** Records dropped for capacity since the store began; records a check cleared are not counted. */
  droppedCount: number;
  lastDroppedAt: string | null;
}

export async function readDocumentFreshnessUncheckedStore(
  root: string,
): Promise<DocumentFreshnessUncheckedStore> {
  const empty = { changes: [], droppedCount: 0, lastDroppedAt: null };
  try {
    const path = resolve(root, UNCHECKED_PATH);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAXIMUM_BYTES) return empty;
    const value = JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>;
    if (!Array.isArray(value.changes)) return empty;
    return {
      changes: value.changes.filter(validUncheckedChange),
      droppedCount: Number.isSafeInteger(value.droppedCount) ? (value.droppedCount as number) : 0,
      lastDroppedAt: validTime(value.lastDroppedAt) ? value.lastDroppedAt : null,
    };
  } catch {
    return empty;
  }
}

export async function readDocumentFreshnessUncheckedChanges(
  root: string,
): Promise<DocumentFreshnessUncheckedChange[]> {
  return (await readDocumentFreshnessUncheckedStore(root)).changes;
}

function uncheckedKey(change: DocumentFreshnessUncheckedChange): string {
  return `${change.enforcementPoint}\u0000${change.baseRevision ?? change.changeDigest}`;
}

/**
 * Replaces the unchecked changes with `update(current)` under the store lock. Past
 * `MAXIMUM_UNCHECKED_CHANGES` the oldest go, and each one dropped is counted in `droppedCount`.
 */
async function updateUncheckedChanges(
  root: string,
  now: Date,
  update: (changes: DocumentFreshnessUncheckedChange[]) => DocumentFreshnessUncheckedChange[],
): Promise<void> {
  await withSuspicionStoreLock(root, async () => {
    const store = await readDocumentFreshnessUncheckedStore(root);
    const updated = update(store.changes);
    const changes = updated.slice(-MAXIMUM_UNCHECKED_CHANGES);
    const dropped = updated.length - changes.length;
    await writeBounded(root, UNCHECKED_PATH, {
      schemaVersion: 1,
      changes,
      droppedCount: store.droppedCount + dropped,
      lastDroppedAt: dropped > 0 ? now.toISOString() : store.lastDroppedAt,
    });
  });
}

/**
 * Records one unchecked change. A record for the same change, or for the same resident start,
 * is replaced, so a check that keeps failing stays one record; the newest
 * `MAXIMUM_UNCHECKED_CHANGES` are kept, and the older ones are counted as dropped.
 */
export async function recordDocumentFreshnessUncheckedChange(
  root: string,
  change: DocumentFreshnessUncheckedChange,
): Promise<void> {
  await updateUncheckedChanges(root, new Date(change.occurredAt), (changes) => [
    ...changes.filter((item) => uncheckedKey(item) !== uncheckedKey(change)),
    change,
  ]);
}

/** Removes the unchecked changes a later check covered. */
export async function clearDocumentFreshnessUncheckedChanges(
  root: string,
  covered: (change: DocumentFreshnessUncheckedChange) => boolean,
): Promise<void> {
  // Removing records never passes the bound, so the time of a drop is never needed here.
  await updateUncheckedChanges(root, new Date(), (changes) =>
    changes.filter((item) => !covered(item)),
  );
}
