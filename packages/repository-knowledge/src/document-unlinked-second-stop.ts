// ADR-1088: the second look at the documents a turn leaves unlinked. A turn its first `Stop` held
// goes on writing, often to link what it was asked about, and may leave another document alone.
import { documentFreshnessTurnChangeDigest } from "./document-freshness-turn-end.js";
import {
  failureOf,
  lookUpUnlinked,
  webOfTurn,
  type TurnEndInput,
  type TurnEndStep,
} from "./document-freshness-turn-end-lookup.js";
import {
  documentFreshnessSuspicionSetId,
  type DocumentFreshnessSuspicionSetV1,
} from "./document-freshness-suspicion-queue.js";
import {
  readDocumentFreshnessSuspicionSets,
  updateDocumentFreshnessSuspicionSets,
} from "./document-freshness-suspicion-store.js";
import { recordDocumentFreshnessUncheckedChange } from "./document-freshness-unchecked-store.js";
import { newestTurnEnd } from "./document-freshness-unresolved.js";
import { keptUntoldDocuments, withoutLinkedDocuments } from "./document-unlinked-turn-end.js";
import { stopPastDeadline, WorkDeadlineExceededError } from "./work-deadline.js";

type SecondStop = Omit<TurnEndInput, "record" | "workId">;

/**
 * Adds what the turn left unlinked since its first `Stop` to what that one named in the checkout,
 * and takes out what is linked now. It names nothing to the turn, which ends: the session's next
 * turn is told, and until one is, the documents stay ones that nobody was asked about. A look that fails is recorded as unchecked, never as a turn that left nothing.
 */
export async function recordUnlinkedAtSecondStop(input: SecondStop): Promise<void> {
  const stateRoot = input.stateRoot ?? input.root;
  let step: TurnEndStep = "before_check";
  const enter = (next: TurnEndStep) => {
    stopPastDeadline(input.deadlineAt);
    step = next;
  };
  const unchecked = (
    reasonCode: "relation_web_stale" | "deadline_exceeded" | "check_failed" | "store_unavailable",
    failure: string,
  ) =>
    recordDocumentFreshnessUncheckedChange(stateRoot, {
      enforcementPoint: "turn_end",
      changeDigest: documentFreshnessTurnChangeDigest(input.change),
      reasonCode,
      occurredAt: input.now.toISOString(),
      baseRevision: input.change.baseRevision,
      failedStep: step,
      failure,
      checkoutDigest: input.checkoutDigest,
    });
  let found: Awaited<ReturnType<typeof lookUpUnlinked>>;
  try {
    enter("relation_web");
    const turn = await webOfTurn({ ...input, record: true }, input.deadlineAt);
    if ("failure" in turn) return await unchecked("relation_web_stale", turn.failure);
    enter("suspicion_sets");
    const sets = await readDocumentFreshnessSuspicionSets(stateRoot);
    enter("links");
    found = await lookUpUnlinked(input, turn, sets);
    enter("record");
  } catch (error) {
    const late = error instanceof WorkDeadlineExceededError;
    return unchecked(late ? "deadline_exceeded" : "check_failed", failureOf(error));
  }
  const { unlinked, linkedSince } = found;
  if (unlinked.length === 0 && linkedSince.size === 0) return;
  try {
    await updateDocumentFreshnessSuspicionSets(stateRoot, input.now, (current) =>
      withNames(
        withoutLinkedDocuments(current, input.checkoutDigest, linkedSince),
        input,
        unlinked,
      ),
    );
  } catch (error) {
    await unchecked("store_unavailable", failureOf(error));
  }
}

/** `sets` with `unlinked` in the set the turn's first `Stop` recorded for the checkout, or a new one. */
function withNames(
  sets: DocumentFreshnessSuspicionSetV1[],
  input: SecondStop,
  unlinked: readonly string[],
): DocumentFreshnessSuspicionSetV1[] {
  if (unlinked.length === 0) return sets;
  const ended = newestTurnEnd(sets, input.sessionDigest).filter(
    ({ occurredAt }) => Date.parse(occurredAt) >= input.turnStartedAt.getTime(),
  );
  const own = ended.find(({ checkoutDigest }) => checkoutDigest === input.checkoutDigest);
  if (own !== undefined)
    return sets.map((set) =>
      set === own
        ? {
            ...set,
            ...keptUntoldDocuments([
              ...new Set([...(set.unlinkedUntoldDocuments ?? []), ...unlinked]),
            ]),
          }
        : set,
    );
  // The first `Stop` found no change here. The sets of one turn end share their time, by which the
  // next turn finds them; this one names no checked commit, so the resident still checks those.
  const occurredAt = ended[0]?.occurredAt ?? input.now.toISOString();
  const { change, checkoutDigest } = input;
  const changeDigest = documentFreshnessTurnChangeDigest(change);
  return [
    ...sets,
    {
      schemaVersion: 1,
      suspicionSetId: documentFreshnessSuspicionSetId({
        changeDigest,
        occurredAt,
        point: "second_stop",
        checkout: checkoutDigest,
      }),
      enforcementPoint: "turn_end",
      changeDigest,
      baseRevision: change.baseRevision,
      headRevision: change.headRevision,
      workId: null,
      occurredAt,
      documents: [],
      truncatedCount: 0,
      sessionDigest: input.sessionDigest,
      checkoutDigest,
      ...keptUntoldDocuments(unlinked),
    },
  ];
}
