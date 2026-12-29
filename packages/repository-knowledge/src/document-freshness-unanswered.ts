import { documentFreshnessAnswers } from "./document-freshness-answers.js";
import {
  queuedDocumentFreshnessSuspicions,
  type DocumentFreshnessSuspectDocument,
  type DocumentFreshnessSuspicionSetV1,
  type QueuedDocumentFreshnessSuspicion,
} from "./document-freshness-suspicion-queue.js";
import { updateDocumentFreshnessSuspicionSets } from "./document-freshness-suspicion-store.js";
import { canonicalJson } from "./integrity.js";

/**
 * ADR-1064: what the cycle made of the agents' confirmations. `read`: the queue left out what they
 * answer. `agent_store_unreadable`: the store the agents' gates write could not be read, so its
 * answers are missing. `own_answers_unreadable` (ADR-1117): the answers the stage settled itself
 * could not be read. `undecided`: Git could not say what the confirmed paths hold, so every
 * question stays asked. `not_kept`: the answers hold for this cycle and could not be written, so
 * the next cycle decides them again.
 */
export type DocumentFreshnessAnswerReading =
  "read" | "agent_store_unreadable" | "own_answers_unreadable" | "undecided" | "not_kept";

/**
 * Writes what the cycle found answered into the store that asks: a confirmation leaves its store
 * after a few days, and the question it answered would come back. Only the answered entries are
 * replaced, and only while they are still what was read.
 */
async function keepAnswers(
  root: string,
  now: Date,
  before: readonly DocumentFreshnessSuspicionSetV1[],
  after: readonly DocumentFreshnessSuspicionSetV1[],
): Promise<void> {
  const entry = (setId: string, document: DocumentFreshnessSuspectDocument) =>
    canonicalJson([setId, document]);
  const answered = new Map(
    after.flatMap((set, index) =>
      set.documents.flatMap((document, position) => {
        const asked = before[index]!.documents[position]!;
        return asked === document ? [] : [[entry(set.suspicionSetId, asked), document] as const];
      }),
    ),
  );
  if (answered.size === 0) return;
  await updateDocumentFreshnessSuspicionSets(root, now, (sets) =>
    sets.map((set) => ({
      ...set,
      documents: set.documents.map(
        (document) => answered.get(entry(set.suspicionSetId, document)) ?? document,
      ),
    })),
  );
}

/** The queued suspicions the agents did not answer, one per document, and how that was decided. */
export async function unansweredSuspicions(input: {
  root: string;
  head: string;
  now: Date;
  own: readonly DocumentFreshnessSuspicionSetV1[];
  /** The sets of the agents' store when it is another one, or null when it could not be read. */
  agents: readonly DocumentFreshnessSuspicionSetV1[] | null;
}): Promise<{
  queued: QueuedDocumentFreshnessSuspicion[];
  answers: DocumentFreshnessAnswerReading;
}> {
  const { root, head, now, own, agents } = input;
  let answers: DocumentFreshnessAnswerReading = agents === null ? "agent_store_unreadable" : "read";
  let sets = own;
  try {
    const mark = await documentFreshnessAnswers({
      ...{ root, head, now },
      asked: own,
      answered: [...own, ...(agents ?? [])],
    });
    sets = mark(own);
    await keepAnswers(root, now, own, sets).catch(() => {
      answers = "not_kept";
    });
  } catch {
    answers = "undecided";
  }
  return { queued: queuedDocumentFreshnessSuspicions(sets, now), answers };
}
