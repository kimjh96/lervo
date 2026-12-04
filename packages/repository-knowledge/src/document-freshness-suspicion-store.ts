import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  DOCUMENT_FRESHNESS_SUSPICION_SET_ID,
  MAXIMUM_SUSPECT_DOCUMENTS,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import { canonicalJson } from "./integrity.js";

/** ADR-0716 section 7: private, rebuildable suspicion state. */
const DOCUMENT_FRESHNESS_SUSPICION_ROOT = ".lervo/state/knowledge/freshness-suspicions";
const SETS_PATH = `${DOCUMENT_FRESHNESS_SUSPICION_ROOT}/sets.json`;
const MAXIMUM_BYTES = 8 * 1024 * 1024;
/** Bounded retention: at most this many sets, and fully settled sets only for this long. */
const MAXIMUM_SUSPICION_SETS = 512;
const SETTLED_RETENTION_MILLISECONDS = 30 * 24 * 60 * 60 * 1000;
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
    validTime(item.occurredAt)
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

/** Every valid stored set; an unreadable store holds none, and invalid sets prove nothing. */
export async function readDocumentFreshnessSuspicionSets(
  root: string,
): Promise<DocumentFreshnessSuspicionSetV1[]> {
  try {
    const path = resolve(root, SETS_PATH);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAXIMUM_BYTES) return [];
    const value = JSON.parse(await readFile(path, "utf8")) as {
      schemaVersion?: unknown;
      sets?: unknown;
    };
    if (value.schemaVersion !== 1 || !Array.isArray(value.sets)) return [];
    return value.sets.filter(validDocumentFreshnessSuspicionSet);
  } catch {
    return [];
  }
}

function fullySettled(set: DocumentFreshnessSuspicionSetV1): boolean {
  return set.documents.every(
    (document) =>
      document.settlement !== null &&
      document.settlement.settlement !== "unresolved" &&
      document.settlement.settlement !== "queued",
  );
}

/** Newest first: sets still open are kept, settled sets expire, and the store stays bounded. */
export function retainDocumentFreshnessSuspicionSets(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  now: Date,
): DocumentFreshnessSuspicionSetV1[] {
  return [...sets]
    .sort((left, right) => (left.occurredAt < right.occurredAt ? 1 : -1))
    .filter(
      (set) =>
        !fullySettled(set) ||
        now.getTime() - Date.parse(set.occurredAt) <= SETTLED_RETENTION_MILLISECONDS,
    )
    .slice(0, MAXIMUM_SUSPICION_SETS);
}

/**
 * Replaces the stored sets with `update(current)`, bounded by retention. Writers are the commit
 * gate, the turn end, and the resident; the store is rebuildable, so a lost race loses a
 * projection, never a canonical fact.
 */
export async function updateDocumentFreshnessSuspicionSets(
  root: string,
  now: Date,
  update: (sets: DocumentFreshnessSuspicionSetV1[]) => DocumentFreshnessSuspicionSetV1[],
): Promise<DocumentFreshnessSuspicionSetV1[]> {
  const sets = retainDocumentFreshnessSuspicionSets(
    update(await readDocumentFreshnessSuspicionSets(root)).filter(
      validDocumentFreshnessSuspicionSet,
    ),
    now,
  );
  const bytes = canonicalJson({ schemaVersion: 1, sets });
  if (Buffer.byteLength(bytes) > MAXIMUM_BYTES)
    throw Object.assign(new Error("Freshness suspicion capacity exceeded."), {
      code: "freshness_suspicion_capacity",
    });
  const path = resolve(root, SETS_PATH);
  const temporary = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return sets;
}
