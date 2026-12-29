// ADR-0716 section 7: the shape a stored suspicion set must have to count. The store reads private
// state another writer may have left, so a set that fails these checks proves nothing.
import {
  DOCUMENT_FRESHNESS_SUSPICION_SET_ID,
  MAXIMUM_CONFIRMED_PATHS,
  MAXIMUM_SUSPECT_DOCUMENTS,
  MAXIMUM_SUSPICION_REASONS,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";

/** Commits one turn end may record as checked; a turn that made more records them unchecked. */
export const MAXIMUM_CHECKED_COMMITS = 256;
export const documentFreshnessEnforcementPoints = new Set(["commit_gate", "turn_end", "resident"]);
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

export function validDocumentFreshnessTime(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validSettlement(value: unknown): boolean {
  if (value === null) return true;
  const item = value as Record<string, unknown> | undefined;
  return (
    typeof item === "object" &&
    settlements.has(item.settlement as string) &&
    (item.documentHash === null || typeof item.documentHash === "string") &&
    validDocumentFreshnessTime(item.occurredAt) &&
    (item.sessionDigest === undefined || typeof item.sessionDigest === "string") &&
    (item.lines === undefined ||
      (Array.isArray(item.lines) &&
        item.lines.length <= MAXIMUM_SUSPICION_REASONS &&
        item.lines.every(
          (line: Record<string, unknown>) =>
            typeof line?.target === "string" && typeof line.lineHash === "string",
        ))) &&
    (item.confirmedPaths === undefined ||
      item.confirmedPaths === null ||
      (Array.isArray(item.confirmedPaths) &&
        item.confirmedPaths.length <= MAXIMUM_CONFIRMED_PATHS &&
        item.confirmedPaths.every(
          (held: Record<string, unknown>) =>
            relativePath(held?.path) &&
            typeof held.state === "string" &&
            /^sha256:[a-f0-9]{64}$/u.test(held.state),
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
    item.reasons.length <= MAXIMUM_SUSPICION_REASONS &&
    item.reasons.every(
      (reason: Record<string, unknown>) =>
        typeof reason?.reason === "string" &&
        typeof reason.target === "string" &&
        Number.isSafeInteger(reason.line) &&
        (reason.via === null || typeof reason.via === "string") &&
        (reason.answeredAt === undefined || validDocumentFreshnessTime(reason.answeredAt)),
    ) &&
    (item.suspectedHash === undefined ||
      item.suspectedHash === null ||
      typeof item.suspectedHash === "string") &&
    validSettlement(item.settlement)
  );
}

export function validDocumentFreshnessSuspicionSet(
  value: unknown,
): value is DocumentFreshnessSuspicionSetV1 {
  const set = value as Record<string, unknown> | null;
  return (
    typeof set === "object" &&
    set !== null &&
    set.schemaVersion === 1 &&
    typeof set.suspicionSetId === "string" &&
    DOCUMENT_FRESHNESS_SUSPICION_SET_ID.test(set.suspicionSetId) &&
    documentFreshnessEnforcementPoints.has(set.enforcementPoint as string) &&
    typeof set.changeDigest === "string" &&
    (set.baseRevision === null || typeof set.baseRevision === "string") &&
    (set.headRevision === null || typeof set.headRevision === "string") &&
    (set.workId === null || typeof set.workId === "string") &&
    validDocumentFreshnessTime(set.occurredAt) &&
    Array.isArray(set.documents) &&
    set.documents.length <= MAXIMUM_SUSPECT_DOCUMENTS &&
    set.documents.every(validDocument) &&
    Number.isSafeInteger(set.truncatedCount) &&
    (set.sessionDigest === undefined || typeof set.sessionDigest === "string") &&
    (set.checkoutDigest === undefined || typeof set.checkoutDigest === "string") &&
    (set.checkedCommits === undefined ||
      (Array.isArray(set.checkedCommits) &&
        set.checkedCommits.length <= MAXIMUM_CHECKED_COMMITS &&
        set.checkedCommits.every(
          (commit: unknown) => typeof commit === "string" && /^[a-f0-9]{40,64}$/u.test(commit),
        ))) &&
    (set.summaryNotice === undefined ||
      (typeof set.summaryNotice === "string" && set.summaryNotice.length <= 4096)) &&
    [set.unlinkedDocuments, set.unlinkedUntoldDocuments].every(
      (paths) =>
        paths === undefined ||
        (Array.isArray(paths) &&
          paths.length <= MAXIMUM_SUSPECT_DOCUMENTS &&
          paths.every(relativePath)),
    ) &&
    (set.unlinkedToldAt === undefined || validDocumentFreshnessTime(set.unlinkedToldAt))
  );
}
