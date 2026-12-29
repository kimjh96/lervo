import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { documentFreshnessLineHash } from "./document-freshness-commit-check.js";
import { confirmedPathStates } from "./document-freshness-answers.js";
import { documentFreshnessCheckoutDigest } from "./document-freshness-kind.js";
import {
  openDocumentFreshnessSuspicions,
  documentFreshnessSuspicionSetId,
  type DocumentFreshnessSuspicionSettlement,
  type DocumentFreshnessSuspicionSetV1,
  type OpenDocumentFreshnessSuspicion,
} from "./document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionStore,
  recordDocumentFreshnessSuspicionSet,
  settleDocumentFreshnessSuspicion,
} from "./document-freshness-suspicion-store.js";
import { type DocumentFreshnessUncheckedChange } from "./document-freshness-unchecked-store.js";
import type { DocumentFreshnessSuspicion } from "./document-freshness-suspicion.js";
import {
  checkDocumentFreshnessAtTurnEnd,
  documentFreshnessTurnChangeDigest,
  type DocumentFreshnessTurnChange,
} from "./document-freshness-turn-end.js";
import { sha256 } from "./integrity.js";

export type DocumentFreshnessConfirmation =
  | {
      status: "confirmed";
      suspicionSetId: string;
      documentHash: string;
      /**
       * Whether the confirmation holds what the paths behind it held. When they were `unreadable`,
       * it settles this suspicion and answers no later question about them.
       */
      confirmedPaths: "recorded" | "unreadable";
    }
  | { status: "not_suspect" }
  /** The recorded suspicions could not be read, so whether the document is suspect is unknown. */
  | { status: "suspicions_unreadable" }
  | { status: "document_missing" }
  /** The calling turn's own change could not be checked, so its suspicions are not known. */
  | { status: "turn_unchecked"; reasonCode: DocumentFreshnessUncheckedChange["reasonCode"] };

/** The session's open turn, whose suspicions no `Stop` has recorded yet. */
export interface DocumentFreshnessConfirmationTurn {
  change: DocumentFreshnessTurnChange;
  /** When the turn was prepared, as the declaration and the turn end read it. */
  turnStartedAt: Date;
  checkoutDigest: string;
}

/** The open suspicions an agent can settle, one per document; null when they could not be read. */
export async function listOpenDocumentFreshnessSuspicions(
  root: string,
): Promise<OpenDocumentFreshnessSuspicion[] | null> {
  const store = await readDocumentFreshnessSuspicionStore(root);
  return store.unreadable === null ? openDocumentFreshnessSuspicions(store.sets) : null;
}

/**
 * ADR-0716 section 4: records the agent's statement that a suspect document still holds, bound to
 * its session and the document hash, with the text hash of each line naming a reason's target so
 * pointer edges can learn from it. A confirmation is unverified; nothing checks it.
 *
 * A recorded open suspicion is settled where it is. Without one, a suspicion the calling turn's own
 * change raises, which the declaration refuses on but only `Stop` records, is recorded already
 * confirmed, so the declaration and the turn end read the same confirmation.
 */
export async function confirmDocumentFreshnessSuspicion(input: {
  /** The checkout whose document is confirmed. */
  root: string;
  /** Where suspicion state lives; defaults to `root`. */
  stateRoot?: string;
  documentPath: string;
  /** `sha256` of the provider session, or null for a person's or an unmanaged confirmation. */
  sessionDigest: string | null;
  /** The calling session's open turn, when there is one. */
  turn?: DocumentFreshnessConfirmationTurn;
  now: Date;
}): Promise<DocumentFreshnessConfirmation> {
  const stateRoot = input.stateRoot ?? input.root;
  const checkoutDigest = documentFreshnessCheckoutDigest(input.root);
  const store = await readDocumentFreshnessSuspicionStore(stateRoot);
  const open = openDocumentFreshnessSuspicions(store.sets, checkoutDigest).find(
    (item) => item.document.documentPath === input.documentPath,
  );
  if (open === undefined) {
    const confirmed = await confirmTurnSuspicion(input, stateRoot);
    return confirmed.status === "not_suspect" && store.unreadable !== null
      ? { status: "suspicions_unreadable" }
      : confirmed;
  }
  const confirmation = await confirmationOf(input, open.document);
  if (confirmation === null) return { status: "document_missing" };
  const settled = await settleDocumentFreshnessSuspicion(
    stateRoot,
    input.now,
    input.documentPath,
    confirmation,
    checkoutDigest,
  );
  return settled === null ? { status: "not_suspect" } : confirmedAs(settled, confirmation);
}

type RecordedConfirmation = DocumentFreshnessSuspicionSettlement & { documentHash: string };

function confirmedAs(
  suspicionSetId: string,
  { documentHash, confirmedPaths }: RecordedConfirmation,
): DocumentFreshnessConfirmation {
  return {
    ...{ status: "confirmed", suspicionSetId, documentHash },
    confirmedPaths: confirmedPaths == null ? "unreadable" : "recorded",
  };
}

/** The confirmation of a document's current bytes, or null when it cannot be read. */
async function confirmationOf(
  input: { root: string; documentPath: string; sessionDigest: string | null; now: Date },
  suspicion: DocumentFreshnessSuspicion,
): Promise<RecordedConfirmation | null> {
  let bytes: Buffer;
  try {
    bytes = await readFile(resolve(input.root, input.documentPath));
  } catch {
    return null;
  }
  const content = bytes.toString("utf8");
  const lines = suspicion.reasons.flatMap((reason) => {
    const lineHash = reason.line > 0 ? documentFreshnessLineHash(content, reason.line) : null;
    return lineHash === null ? [] : [{ target: reason.target, lineHash }];
  });
  // The statement stands without them, and both the record and the caller say they are missing.
  const confirmedPaths = await confirmedPathStates(input.root, suspicion).catch(() => null);
  return {
    settlement: "confirmed",
    documentHash: sha256(bytes),
    occurredAt: input.now.toISOString(),
    ...(input.sessionDigest === null ? {} : { sessionDigest: input.sessionDigest }),
    lines,
    confirmedPaths,
  };
}

/**
 * Records the turn's unrecorded suspicion of the document as one confirmed entry. The set carries
 * no session digest and no checked commits: it is no turn end, so the second `Stop` and the next
 * turn's delta never read it as the session's, and the resident still checks the turn's commits.
 */
async function confirmTurnSuspicion(
  input: Parameters<typeof confirmDocumentFreshnessSuspicion>[0],
  stateRoot: string,
): Promise<DocumentFreshnessConfirmation> {
  if (input.turn === undefined) return { status: "not_suspect" };
  const { change, turnStartedAt, checkoutDigest } = input.turn;
  const checked = await checkDocumentFreshnessAtTurnEnd({
    root: input.root,
    stateRoot,
    change,
    turnStartedAt,
    sessionDigest: input.sessionDigest ?? "",
    checkoutDigest,
    workId: null,
    now: input.now,
    record: false,
  });
  if (checked.status === "unchecked")
    return { status: "turn_unchecked", reasonCode: checked.reasonCode };
  const suspicion = checked.suspicions.find((item) => item.documentPath === input.documentPath);
  if (suspicion === undefined) return { status: "not_suspect" };
  const confirmation = await confirmationOf(input, suspicion);
  if (confirmation === null) return { status: "document_missing" };
  const changeDigest = documentFreshnessTurnChangeDigest(change);
  const occurredAt = confirmation.occurredAt;
  const set: DocumentFreshnessSuspicionSetV1 = {
    schemaVersion: 1,
    suspicionSetId: documentFreshnessSuspicionSetId({
      changeDigest,
      occurredAt,
      point: "turn_end",
      confirmed: input.documentPath,
    }),
    enforcementPoint: "turn_end",
    changeDigest,
    baseRevision: change.baseRevision,
    headRevision: change.headRevision,
    workId: null,
    occurredAt,
    documents: [
      { ...suspicion, suspectedHash: confirmation.documentHash, settlement: confirmation },
    ],
    truncatedCount: 0,
    checkoutDigest,
  };
  await recordDocumentFreshnessSuspicionSet(stateRoot, input.now, set);
  return confirmedAs(set.suspicionSetId, confirmation);
}
