import type { DocumentFreshnessSettlementObservation } from "./document-freshness-pointer-edges.js";
import type { DocumentFreshnessPathState } from "./document-freshness-path-state.js";
import {
  documentFreshnessSuspicionActionable,
  type DocumentFreshnessSuspicion,
} from "./document-freshness-suspicion.js";
import { stableId } from "./integrity.js";

/**
 * ADR-0716 section 7 suspicion sets: what one enforcement point found for one change, and how each
 * document was settled. They are private, rebuildable state; payloads never hold document or diff
 * text. `unresolved` means the agent left the suspicion and `confirmed` is the agent's unverified
 * statement.
 */
export type DocumentFreshnessEnforcementPoint = "commit_gate" | "turn_end" | "resident";
export type DocumentFreshnessSettlement =
  "updated" | "confirmed" | "unresolved" | "queued" | "superseded";

export interface DocumentFreshnessSuspicionSettlement {
  settlement: DocumentFreshnessSettlement;
  /** `sha256` of the document when it was settled, or null when it no longer exists. */
  documentHash: string | null;
  occurredAt: string;
  /** `sha256` of the provider session that confirmed it; absent for other settlements. */
  sessionDigest?: string;
  /** For a confirmation, the text hash of each line that names a reason's target. */
  lines?: { target: string; lineHash: string }[];
  /**
   * Additive (ADR-1064): for a confirmation, what each path behind the reasons held in the
   * confirming checkout. Null when that could not be read, and absent in a confirmation an older
   * version recorded; either answers no later question.
   */
  confirmedPaths?: DocumentFreshnessPathState[] | null;
}

export interface DocumentFreshnessSuspectDocument extends DocumentFreshnessSuspicion {
  settlement: DocumentFreshnessSuspicionSettlement | null;
  /**
   * Additive (turn end): `sha256` of the document when the set recorded it, or null when it could
   * not be read, so a later `Stop` or turn tells an update from an entry left open.
   */
  suspectedHash?: string | null;
}

export interface DocumentFreshnessSuspicionSetV1 {
  schemaVersion: 1;
  /** `kfsus_` plus 24 lowercase hex characters. */
  suspicionSetId: string;
  enforcementPoint: DocumentFreshnessEnforcementPoint;
  /** `sha256` of the change's paths and revisions. */
  changeDigest: string;
  /** The revision before the change, for the evidence diff; null when unknown. */
  baseRevision: string | null;
  /** The revision the change produced; null for uncommitted turn changes. */
  headRevision: string | null;
  workId: string | null;
  occurredAt: string;
  /** At most `MAXIMUM_SUSPECT_DOCUMENTS`; `truncatedCount` counts the rest. */
  documents: DocumentFreshnessSuspectDocument[];
  truncatedCount: number;
  /** Additive: `sha256` of the provider session whose turn end or commit recorded the set. */
  sessionDigest?: string;
  /** Additive: `sha256` of the checkout the change was made in, so worktrees stay apart. */
  checkoutDigest?: string;
  /**
   * Additive (turn end): every commit the turn created and this check covered, even when it found
   * nothing, so the resident never checks them again.
   */
  checkedCommits?: string[];
  /**
   * Additive (turn end): the summary-set change a turn end reported without blocking, naming paths
   * and area counts only, so the session's next turn is told it.
   */
  summaryNotice?: string;
  /**
   * Additive (turn end, ADR-1088): the canonical documents a turn was told that no other document
   * links. One leaves the list when a later look in this checkout finds it linked.
   */
  unlinkedDocuments?: string[];
  /**
   * Additive (turn end, ADR-1088): those no turn was told of by name yet: what only the second
   * `Stop` found, and what a notice only counted. Once a line names one, it joins
   * `unlinkedDocuments`.
   */
  unlinkedUntoldDocuments?: string[];
  /** Additive (turn end, ADR-1088): when the session's next turn was told of them. */
  unlinkedToldAt?: string;
}

/** One queued suspicion the freshness stage may send to a provider. */
export interface QueuedDocumentFreshnessSuspicion {
  suspicionSetId: string;
  /** When the set was recorded; a later verified no-change assessment answers it. */
  occurredAt: string;
  baseRevision: string | null;
  headRevision: string | null;
  document: DocumentFreshnessSuspectDocument;
}

const SUSPICION_SET_ID_PREFIX = "kfsus";
export const DOCUMENT_FRESHNESS_SUSPICION_SET_ID = new RegExp(
  `^${SUSPICION_SET_ID_PREFIX}_[a-f0-9]{24}$`,
  "u",
);
/** The ID of the set these facts name: the same facts give the same set. */
export const documentFreshnessSuspicionSetId = (
  identity: Readonly<Record<string, unknown>>,
): string => stableId(SUSPICION_SET_ID_PREFIX, identity);
export const MAXIMUM_SUSPECT_DOCUMENTS = 64;
export const MAXIMUM_SUSPICION_REASONS = 256;
/** A reason names at most two paths: its target and what it was reached through. */
export const MAXIMUM_CONFIRMED_PATHS = 2 * MAXIMUM_SUSPICION_REASONS;
/** An unresolved suspicion stays with its open work this long before it enters the queue. */
export const DOCUMENT_FRESHNESS_UNRESOLVED_GRACE_MILLISECONDS = 24 * 60 * 60 * 1000;

/**
 * Whether the queue holds the entry at `now`: queued by the resident, or left `unresolved` (or
 * unsettled at a turn end) past the grace period. From then on it is the freshness stage's, so the
 * session's next-turn delta must leave it out too.
 */
export function documentFreshnessEntryQueued(
  set: DocumentFreshnessSuspicionSetV1,
  document: DocumentFreshnessSuspectDocument,
  now: Date,
): boolean {
  const settlement = document.settlement;
  const pastGrace = (since: string) =>
    now.getTime() - Date.parse(since) >= DOCUMENT_FRESHNESS_UNRESOLVED_GRACE_MILLISECONDS;
  // A turn end's entry no second `Stop` settled, as when the session ended, is left unresolved
  // like one that `Stop` settled, and enters the queue after the same grace.
  if (settlement === null) return set.enforcementPoint === "turn_end" && pastGrace(set.occurredAt);
  if (settlement.settlement === "queued") return true;
  return settlement.settlement === "unresolved" && pastGrace(settlement.occurredAt);
}

/**
 * Whether an entry decides its document for the queue. An entry with only informational reasons
 * (`target_amended`) makes no claim that the document needs action, so it must not hide an older
 * actionable suspicion, and neither must one whose reasons are all answered. A commit gate leaves
 * its entries open for the turn end to settle; when no turn end does, as when a turn never reaches
 * `Stop`, such an entry must not hide one either.
 */
export function documentFreshnessEntryDecides(
  set: DocumentFreshnessSuspicionSetV1,
  document: DocumentFreshnessSuspectDocument,
): boolean {
  if (!documentFreshnessSuspicionActionable(document)) return false;
  return document.settlement !== null || set.enforcementPoint !== "commit_gate";
}

/**
 * Whether every reason of an entry is answered (ADR-1064). It then settles nothing else about its
 * document: neither what an older set left open nor what a turn raised (ADR-1137).
 */
export const documentFreshnessEntryAnswered = (
  document: Pick<DocumentFreshnessSuspectDocument, "reasons">,
): boolean =>
  document.reasons.length > 0 &&
  document.reasons.every((reason) => reason.answeredAt !== undefined);

/**
 * One entry per document from the newest set that decides it. `entryOf` returns undefined when the
 * set does not decide the document and null when it leaves nothing to act on. A turn that moved to
 * another worktree records one set per checkout at one time; neither is newer, so a document
 * settled in one never hides the other's entry. Of two such entries `checkoutDigest`'s comes first.
 */
function newestPerDocument<Entry>(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  entryOf: (
    set: DocumentFreshnessSuspicionSetV1,
    document: DocumentFreshnessSuspectDocument,
  ) => Entry | null | undefined,
  checkoutDigest?: string,
): Entry[] {
  const own = (set: DocumentFreshnessSuspicionSetV1) =>
    checkoutDigest !== undefined && set.checkoutDigest === checkoutDigest ? 0 : 1;
  const newestFirst = [...sets].sort((left, right) =>
    left.occurredAt === right.occurredAt
      ? own(left) - own(right)
      : left.occurredAt < right.occurredAt
        ? 1
        : -1,
  );
  const decided = new Map<string, { occurredAt: string; entry: Entry | null }>();
  for (const set of newestFirst)
    for (const document of set.documents) {
      const newest = decided.get(document.documentPath);
      if (newest !== undefined && (newest.entry !== null || newest.occurredAt !== set.occurredAt))
        continue;
      const entry = entryOf(set, document);
      if (entry !== undefined)
        decided.set(document.documentPath, { occurredAt: set.occurredAt, entry });
    }
  return [...decided.values()].flatMap(({ entry }) => (entry === null ? [] : [entry]));
}

/**
 * ADR-0716 section 5: the suspicions the freshness stage reads: those queued at once (commits no
 * turn end checked) and those a turn left unresolved after their work's grace period. A document
 * has every one that waits, newest first (ADR-1125): a later one about something else answers
 * nothing. A later update, confirmation, or open turn keeps the older ones away from the provider;
 * sets of one time, one for each checkout of a turn, do not hide each other's.
 */
export function queuedDocumentFreshnessSuspicions(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  now: Date,
): QueuedDocumentFreshnessSuspicion[] {
  const queued: QueuedDocumentFreshnessSuspicion[] = [];
  const closedAt = new Map<string, string>();
  const newestFirst = [...sets].sort((left, right) =>
    left.occurredAt === right.occurredAt ? 0 : left.occurredAt < right.occurredAt ? 1 : -1,
  );
  for (const set of newestFirst)
    for (const document of set.documents) {
      if (!documentFreshnessEntryDecides(set, document)) continue;
      if ((closedAt.get(document.documentPath) ?? set.occurredAt) !== set.occurredAt) continue;
      if (!documentFreshnessEntryQueued(set, document, now)) {
        closedAt.set(document.documentPath, set.occurredAt);
        continue;
      }
      queued.push({
        suspicionSetId: set.suspicionSetId,
        occurredAt: set.occurredAt,
        baseRevision: set.baseRevision,
        headRevision: set.headRevision,
        document: {
          ...document,
          reasons: document.reasons.filter((reason) => reason.answeredAt === undefined),
        },
      });
    }
  return queued.sort((left, right) =>
    left.document.documentPath === right.document.documentPath
      ? 0
      : left.document.documentPath < right.document.documentPath
        ? -1
        : 1,
  );
}

/** One open suspicion an agent can settle, with the set it belongs to. */
export interface OpenDocumentFreshnessSuspicion {
  suspicionSetId: string;
  enforcementPoint: DocumentFreshnessEnforcementPoint;
  occurredAt: string;
  document: DocumentFreshnessSuspectDocument;
}

/**
 * The suspicions still open, one per document, newest first by path: the newest set naming the
 * document left it unsettled, `unresolved`, or `queued`. `lervo knowledge freshness suspects`
 * lists them and `confirm` settles them, its own checkout's first when `checkoutDigest` names it.
 */
export function openDocumentFreshnessSuspicions(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
  checkoutDigest?: string,
): OpenDocumentFreshnessSuspicion[] {
  const open = newestPerDocument(
    sets,
    (set, document) => {
      if (documentFreshnessEntryAnswered(document)) return undefined;
      const settlement = document.settlement?.settlement ?? null;
      if (settlement !== null && settlement !== "unresolved" && settlement !== "queued")
        return null;
      return {
        suspicionSetId: set.suspicionSetId,
        enforcementPoint: set.enforcementPoint,
        occurredAt: set.occurredAt,
        document,
      };
    },
    checkoutDigest,
  );
  return open.sort((left, right) =>
    left.document.documentPath < right.document.documentPath ? -1 : 1,
  );
}

/** The confirmations and updates pointer edges learn from, oldest first. */
export function documentFreshnessSettlementHistory(
  sets: readonly DocumentFreshnessSuspicionSetV1[],
): DocumentFreshnessSettlementObservation[] {
  const history: DocumentFreshnessSettlementObservation[] = [];
  for (const set of sets)
    for (const document of set.documents) {
      const settlement = document.settlement;
      if (settlement === null) continue;
      if (settlement.settlement === "confirmed")
        for (const line of settlement.lines ?? [])
          history.push({
            documentPath: document.documentPath,
            target: line.target,
            lineHash: line.lineHash,
            settlement: "confirmed",
            occurredAt: settlement.occurredAt,
          });
      else if (settlement.settlement === "updated")
        for (const reason of document.reasons)
          history.push({
            documentPath: document.documentPath,
            target: reason.target,
            lineHash: "",
            settlement: "updated",
            occurredAt: settlement.occurredAt,
          });
    }
  return history.sort((left, right) => (left.occurredAt < right.occurredAt ? -1 : 1));
}
