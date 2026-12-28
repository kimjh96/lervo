import { documentFreshnessAnswers } from "./document-freshness-answers.js";
import { landedTurnEndSets } from "./document-freshness-landed-turns.js";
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
 * answers and open entries are missing. `undecided`: Git could not say what the confirmed paths
 * hold or which turns landed, so every question of the own store stays asked. `not_kept`: the
 * answers hold for this cycle and could not be written, so the next cycle decides them again.
 */
export type DocumentFreshnessAnswerReading =
  "read" | "agent_store_unreadable" | "undecided" | "not_kept";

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
  /** The agents' store when it is another one, with null sets when it could not be read. */
  agentStore: { root: string; sets: readonly DocumentFreshnessSuspicionSetV1[] | null } | null;
}): Promise<{
  queued: QueuedDocumentFreshnessSuspicion[];
  answers: DocumentFreshnessAnswerReading;
}> {
  const { root, head, now, own } = input;
  const agents = input.agentStore?.sets ?? [];
  const keep = async (
    store: string,
    before: readonly DocumentFreshnessSuspicionSetV1[],
    after: readonly DocumentFreshnessSuspicionSetV1[],
  ) => {
    await keepAnswers(store, now, before, after).catch(() => {
      answers = "not_kept";
    });
  };
  let answers: DocumentFreshnessAnswerReading =
    input.agentStore !== null && input.agentStore.sets === null ? "agent_store_unreadable" : "read";
  let sets = own;
  let landed: readonly DocumentFreshnessSuspicionSetV1[] = [];
  try {
    landed = await landedTurnEndSets({ root, head, now, sets: agents });
    const mark = await documentFreshnessAnswers({
      ...{ root, head, now },
      asked: [...own, ...landed],
      answered: [...own, ...agents],
    });
    const asked = landed;
    landed = mark(asked);
    sets = mark(own);
    await keep(root, own, sets);
    if (input.agentStore !== null) await keep(input.agentStore.root, asked, landed);
  } catch {
    answers = "undecided";
  }
  // Read apart, so a document an agent settled for one target hides no question about another.
  const newest = new Map<string, QueuedDocumentFreshnessSuspicion>();
  for (const item of [
    ...queuedDocumentFreshnessSuspicions(sets, now),
    ...queuedDocumentFreshnessSuspicions(landed, now),
  ]) {
    const known = newest.get(item.document.documentPath);
    if (known === undefined || known.occurredAt < item.occurredAt)
      newest.set(item.document.documentPath, item);
  }
  return { queued: [...newest.values()], answers };
}
