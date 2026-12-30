import { documentFreshnessCurrentHash } from "./document-freshness-unresolved.js";
import {
  documentFreshnessUncheckedNotice,
  documentUnlinkedBacklogNotice,
} from "./document-freshness-notice.js";
import {
  MAXIMUM_SUSPECT_DOCUMENTS,
  documentFreshnessSuspicionSetId,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import {
  MAXIMUM_CHECKED_COMMITS,
  updateDocumentFreshnessSuspicionSets,
} from "./document-freshness-suspicion-store.js";
import {
  recordDocumentFreshnessUncheckedChange,
  type DocumentFreshnessUncheckedChange,
} from "./document-freshness-unchecked-store.js";
import { clearMissesOfCheckedCommits } from "./document-freshness-commit-misses.js";
import type { DocumentFreshnessSuspicion } from "./document-freshness-suspicion.js";
import { takeUnlinkedForTurnEnd } from "./document-unlinked-backlog.js";
import { keptOfUnlinkedNotice, withoutLinkedDocuments } from "./document-unlinked-turn-end.js";
import {
  failureOf,
  lookUpTurnEnd,
  TURN_END_SUBJECT,
  type DocumentFreshnessTurnChange,
  type TurnEndInput,
  type TurnEndLookup,
  type TurnEndStep,
} from "./document-freshness-turn-end-lookup.js";
import { canonicalJson, sha256 } from "./integrity.js";
import { stopPastDeadline, WorkDeadlineExceededError } from "./work-deadline.js";

export type { DocumentFreshnessTurnChange } from "./document-freshness-turn-end-lookup.js";

export type DocumentFreshnessTurnEnd =
  | {
      status: "checked";
      /** The suspicions still open: not updated in the turn and not confirmed at these bytes. */
      suspicions: DocumentFreshnessSuspicion[];
      /** The notice for actionable suspicions, with any summary-set change; null when none. */
      blockReason: string | null;
      /** Documents the turn moved into or out of the summary set, or null. */
      summaryNotice: string | null;
      suspicionSetId: string | null;
      /** Why the turn could not be asked about older unlinked documents (ADR-1108), or null. */
      backlogFailure: string | null;
    }
  | {
      status: "unchecked";
      reasonCode: DocumentFreshnessUncheckedChange["reasonCode"];
      notice: string;
    };

/** `sha256` of a turn's revisions and authored paths, the `changeDigest` of its sets. */
export function documentFreshnessTurnChangeDigest(change: DocumentFreshnessTurnChange): string {
  return sha256(
    canonicalJson({
      base: change.baseRevision,
      head: change.headRevision,
      authored: [...change.authoredPaths].sort(),
    }),
  );
}

/**
 * ADR-0716 section 4: the turn end looks up the suspicions the paths the turn authored raise,
 * after refreshing the web. A document the turn updated, or one confirmed during the turn at its
 * current bytes, is settled. With `record`, the turn end records one set with every commit the
 * turn created, even when it finds nothing, so the resident never checks them again, and settles
 * the open entries this checkout left earlier for the documents the turn updated. Without it (the declaration
 * check), nothing is written. A web it cannot refresh is unchecked, never passed, and so is a step
 * that fails: it comes back as a result, so a caller with a second checkout keeps that one's.
 */
export async function checkDocumentFreshnessAtTurnEnd(
  input: TurnEndInput,
): Promise<DocumentFreshnessTurnEnd> {
  const stateRoot = input.stateRoot ?? input.root;
  const { change } = input;
  const changeDigest = documentFreshnessTurnChangeDigest(change);
  // Only a recording check is bounded: the declaration check writes nothing and waits for its answer.
  const deadlineAt = input.record ? input.deadlineAt : undefined;
  let step: TurnEndStep = "before_check";
  const enter = (next: TurnEndStep) => {
    // Past the bound the step that ran over stays named; the next one never starts.
    stopPastDeadline(deadlineAt);
    step = next;
  };
  const unchecked = async (
    reasonCode: DocumentFreshnessUncheckedChange["reasonCode"],
    failure: string,
  ) => {
    if (input.record)
      await recordDocumentFreshnessUncheckedChange(stateRoot, {
        enforcementPoint: "turn_end",
        changeDigest,
        reasonCode,
        occurredAt: input.now.toISOString(),
        baseRevision: change.baseRevision,
        failedStep: step,
        failure,
        checkoutDigest: input.checkoutDigest,
      }).catch(() => undefined);
    return {
      status: "unchecked" as const,
      reasonCode,
      notice: documentFreshnessUncheckedNotice(TURN_END_SUBJECT, reasonCode),
    };
  };
  let found: TurnEndLookup;
  try {
    found = await lookUpTurnEnd(input, deadlineAt, enter);
    // Nothing is recorded past the bound: the caller stopped waiting, and the turn never saw it.
    // A lookup that failed keeps the step it failed at.
    if (!("reasonCode" in found)) enter("record");
  } catch (error) {
    return unchecked(
      error instanceof WorkDeadlineExceededError ? "deadline_exceeded" : "check_failed",
      failureOf(error),
    );
  }
  if ("reasonCode" in found) return unchecked(found.reasonCode, found.failure);
  const { suspicions, blockReason, summary, authored, unlinked, linkedSince } = found;
  if (!input.record)
    return {
      status: "checked",
      suspicions,
      blockReason,
      summaryNotice: summary,
      suspicionSetId: null,
      backlogFailure: null,
    };
  const occurredAt = input.now.toISOString();
  const set: DocumentFreshnessSuspicionSetV1 = {
    schemaVersion: 1,
    // A turn that moved ends in two checkouts at once, where the same change has the same digest.
    suspicionSetId: documentFreshnessSuspicionSetId({
      changeDigest,
      occurredAt,
      point: "turn_end",
      checkout: input.checkoutDigest,
    }),
    enforcementPoint: "turn_end",
    changeDigest,
    baseRevision: change.baseRevision,
    headRevision: change.headRevision,
    workId: input.workId,
    occurredAt,
    documents: suspicions.slice(0, MAXIMUM_SUSPECT_DOCUMENTS).map((suspicion) => ({
      ...suspicion,
      suspectedHash: documentFreshnessCurrentHash(input.root, suspicion.documentPath),
      settlement: null,
    })),
    truncatedCount: Math.max(0, suspicions.length - MAXIMUM_SUSPECT_DOCUMENTS),
    sessionDigest: input.sessionDigest,
    checkoutDigest: input.checkoutDigest,
    checkedCommits: change.createdCommits.slice(0, MAXIMUM_CHECKED_COMMITS),
    // A block already carried the summary change; otherwise the next turn's delta does.
    ...(blockReason === null && summary !== null ? { summaryNotice: summary } : {}),
    ...keptOfUnlinkedNotice(unlinked),
  };
  try {
    await updateDocumentFreshnessSuspicionSets(stateRoot, input.now, (current) => [
      ...withoutLinkedDocuments(
        settleUpdatedEntries(current, input.checkoutDigest, authored, occurredAt),
        input.checkoutDigest,
        linkedSince,
      ),
      set,
    ]);
  } catch (error) {
    const result = await unchecked("store_unavailable", failureOf(error));
    return { ...result, notice: [blockReason, result.notice].filter(Boolean).join("\n") };
  }
  await clearMissesOfCheckedCommits(stateRoot, {
    starts: input.change.commitStarts,
    checked: new Set(set.checkedCommits),
    checkoutDigest: input.checkoutDigest,
    turnStartedAt: input.turnStartedAt,
    now: input.now,
  });
  const backlog = await askAboutBacklog(input, unlinked);
  return {
    status: "checked",
    suspicions,
    blockReason: [blockReason, backlog.notice].filter(Boolean).join("\n") || null,
    summaryNotice: summary,
    suspicionSetId: set.suspicionSetId,
    backlogFailure: backlog.failure,
  };
}

/**
 * ADR-1108: what the turn is asked about documents that were unlinked before it, if anything. It
 * comes after the turn's own findings are recorded, so a failure here costs none of them: nothing was
 * marked as asked, and the caller says what failed.
 */
async function askAboutBacklog(
  input: TurnEndInput,
  named: readonly string[],
): Promise<{ notice: string | null; failure: string | null }> {
  try {
    stopPastDeadline(input.deadlineAt);
    const { root, stateRoot = root, now } = input;
    const taken = await takeUnlinkedForTurnEnd({ root, stateRoot, named, now });
    return { notice: documentUnlinkedBacklogNotice(taken), failure: null };
  } catch (error) {
    return { notice: null, failure: failureOf(error) };
  }
}

/**
 * The open entries this checkout's commit gate and earlier turn ends left for documents this turn
 * updated, settled as `updated`.
 */
function settleUpdatedEntries(
  sets: DocumentFreshnessSuspicionSetV1[],
  checkoutDigest: string,
  authored: ReadonlySet<string>,
  occurredAt: string,
): DocumentFreshnessSuspicionSetV1[] {
  return sets.map((set) =>
    set.enforcementPoint === "resident" || set.checkoutDigest !== checkoutDigest
      ? set
      : {
          ...set,
          documents: set.documents.map((document) =>
            document.settlement === null && authored.has(document.documentPath)
              ? {
                  ...document,
                  settlement: { settlement: "updated", documentHash: null, occurredAt },
                }
              : document,
          ),
        },
  );
}
