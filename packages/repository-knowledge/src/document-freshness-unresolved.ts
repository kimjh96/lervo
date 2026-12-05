import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  DOCUMENT_FRESHNESS_UNRESOLVED_GRACE_MILLISECONDS,
  documentFreshnessEntryQueued,
  openDocumentFreshnessSuspicions,
  type DocumentFreshnessSuspectDocument,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionSets,
  updateDocumentFreshnessSuspicionSets,
} from "./document-freshness-suspicion-store.js";
import {
  documentFreshnessSuspicionActionable,
  type DocumentFreshnessSuspicionEvidence,
} from "./document-freshness-suspicion.js";
import { sha256 } from "./integrity.js";

/**
 * ADR-0716 sections 4 and 6: what a turn leaves open. The second `Stop` settles the turn's open
 * entries, and the session's next turn is told which of them are still suspect and how the turn
 * end found the summary set changed.
 */

/** At most this many still-suspect documents reach a turn; the rest are counted. */
export const MAXIMUM_STILL_SUSPECT_LINES = 3;

/** `sha256` of a document's bytes in the checkout, or null when it cannot be read. */
export function documentFreshnessCurrentHash(root: string, path: string): string | null {
  try {
    return sha256(readFileSync(resolve(root, path)));
  } catch {
    return null;
  }
}

/** True when the document's bytes moved since the turn end recorded it as suspect. */
function changedSinceSuspected(root: string, document: DocumentFreshnessSuspectDocument): boolean {
  return (
    document.suspectedHash !== undefined &&
    document.suspectedHash !== documentFreshnessCurrentHash(root, document.documentPath)
  );
}

/**
 * ADR-0716 section 4: the second `Stop` lets the turn end. Each open entry of the session's newest
 * turn-end set becomes `updated` when the agent changed the document after the first `Stop`, else
 * `unresolved`, bound to its work, waiting for that work's next turn for 24 hours before the queue
 * takes it. Returns how many became `unresolved`.
 */
export async function settleDocumentFreshnessTurnEndUnresolved(input: {
  stateRoot: string;
  /** The checkout whose bytes tell an update; without it every open entry becomes unresolved. */
  root?: string;
  sessionDigest: string;
  workId: string | null;
  now: Date;
}): Promise<number> {
  let unresolved = 0;
  const occurredAt = input.now.toISOString();
  const settle = (document: DocumentFreshnessSuspectDocument): DocumentFreshnessSuspectDocument => {
    if (document.settlement !== null || !documentFreshnessSuspicionActionable(document))
      return document;
    if (input.root !== undefined && changedSinceSuspected(input.root, document))
      return {
        ...document,
        settlement: {
          settlement: "updated",
          documentHash: documentFreshnessCurrentHash(input.root, document.documentPath),
          occurredAt,
        },
      };
    unresolved += 1;
    return {
      ...document,
      settlement: { settlement: "unresolved", documentHash: null, occurredAt },
    };
  };
  await updateDocumentFreshnessSuspicionSets(input.stateRoot, input.now, (sets) => {
    const newest = sets
      .filter(
        (set) => set.enforcementPoint === "turn_end" && set.sessionDigest === input.sessionDigest,
      )
      .sort((left, right) => (left.occurredAt < right.occurredAt ? 1 : -1))[0];
    if (newest === undefined) return sets;
    return sets.map((set) =>
      set.suspicionSetId !== newest.suspicionSetId
        ? set
        : { ...set, workId: set.workId ?? input.workId, documents: set.documents.map(settle) },
    );
  });
  return unresolved;
}

/** The short reason a still-suspect line gives: what the document names that changed. */
function stillSuspectReason(reason: DocumentFreshnessSuspicionEvidence): string {
  const target = reason.target.slice(reason.target.indexOf(":") + 1);
  switch (reason.reason) {
    case "linked_document_suspect":
    case "linked_summary_changed":
      return `links ${target}`;
    case "superseded_in_part":
      return `superseded in part by ${target}`;
    case "amended":
      return `amended by ${target}`;
    default:
      return `names ${target}`;
  }
}

/**
 * The summary-set change the session's newest turn end reported without blocking, while that set
 * is the session's newest and younger than the grace period; a later turn end with a change
 * records a newer set and so ends it.
 */
function summaryChangeLine(
  ofSession: readonly DocumentFreshnessSuspicionSetV1[],
  now: Date,
): string | null {
  const newest = [...ofSession].sort((left, right) =>
    left.occurredAt < right.occurredAt ? 1 : -1,
  )[0];
  if (newest?.summaryNotice === undefined) return null;
  const age = now.getTime() - Date.parse(newest.occurredAt);
  return age < DOCUMENT_FRESHNESS_UNRESOLVED_GRACE_MILLISECONDS ? newest.summaryNotice : null;
}

/**
 * ADR-0716 section 6: the next turn's delta after a turn end. For a turn that ended with open
 * suspicions it lists the session's `unresolved` turn-end entries no later set decided and whose
 * document has not changed since, such as "README.md is still suspect (links
 * docs/architecture/system.md)"; once the queue takes an entry, it is the freshness stage's, and
 * its line drops. A summary-set change the turn end reported without blocking comes first.
 */
export async function documentFreshnessTurnDelta(input: {
  stateRoot: string;
  root: string;
  sessionDigest: string;
  now: Date;
}): Promise<string[]> {
  const sets = await readDocumentFreshnessSuspicionSets(input.stateRoot);
  const sessionSets = sets.filter(
    (set) => set.enforcementPoint === "turn_end" && set.sessionDigest === input.sessionDigest,
  );
  const ofSession = new Map(sessionSets.map((set) => [set.suspicionSetId, set]));
  const still = openDocumentFreshnessSuspicions(sets).filter((open) => {
    const set = ofSession.get(open.suspicionSetId);
    return (
      set !== undefined &&
      open.document.settlement?.settlement === "unresolved" &&
      // Past the grace period the queue holds it, by the same rule the queue reads.
      !documentFreshnessEntryQueued(set, open.document, input.now) &&
      !changedSinceSuspected(input.root, open.document)
    );
  });
  const summary = summaryChangeLine(sessionSets, input.now);
  const lines = summary === null ? [] : [summary];
  for (const { document } of still.slice(0, MAXIMUM_STILL_SUSPECT_LINES)) {
    const reason =
      document.reasons.find((item) => item.reason !== "target_amended") ?? document.reasons[0]!;
    lines.push(
      `Lervo: ${document.documentPath} is still suspect (${stillSuspectReason(reason)}); update it in this work or run lervo knowledge freshness confirm ${document.documentPath}.`,
    );
  }
  const more = still.length - MAXIMUM_STILL_SUSPECT_LINES;
  if (more > 0)
    lines.push(
      `Lervo: ${more} more document${more === 1 ? " is" : "s are"} still suspect; see lervo knowledge freshness suspects.`,
    );
  return lines;
}
