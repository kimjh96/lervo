import {
  callWaiting,
  FRESH,
  openWork,
  refused,
  refuseWork,
  stoppedAgent,
  WorkDraft,
  type WorkMove,
} from "./work-record-draft.js";
import { askWork } from "./work-record-moves.js";
import {
  OWNER,
  sameAgent,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "./work-record.js";
import { childrenOf } from "./work-record-links.js";

/**
 * pli_98646d07: a question for the owner is a record of its own, under the record it asks about.
 * Work that waits for the answer is assigned `--after` it, and the answer ends it, so that work
 * starts by itself. Nothing is read from text.
 */

/** When a question record is finished, unless the asker says otherwise. */
export const OWNER_ANSWERS = "The owner answers.";

/** The open question record of this title under a record: what asking the owner it again finds. */
export function openQuestionOf(
  ledger: WorkLedger,
  itemId: string,
  title: string,
): WorkRecord | undefined {
  return childrenOf(ledger, itemId).find(
    (item) => ledger.questions.has(item.itemId) && item.state === "open" && item.title === title,
  );
}

/**
 * Asks the owner. The worker of the record asks with a question record; an agent above that was
 * asked passes the question on, on the same record, as {@link askWork} does. A question asked again
 * is the one still open: it is written again only when it says something new, so its words are kept
 * at a revision of their own.
 */
export function askOwner(
  ledger: WorkLedger,
  input: {
    /** The record asked about. */
    readonly itemId: string;
    /** The ID the question record gets. */
    readonly questionId: string;
    readonly by: WorkAgent;
    readonly title: string | null;
    readonly doneWhen: string | null;
    readonly now: string;
    readonly changedFiles?: boolean;
    /** The ask gives words the open question of this title does not have; records hold no words. */
    readonly newWords?: boolean;
  },
): WorkMove {
  const { itemId, by, changedFiles } = input;
  const record = openWork(ledger, itemId);
  if (refused(record)) return record;
  if (!sameParty(record.worker, by))
    return askWork(ledger, { itemId, by, to: OWNER, ...(changedFiles ? { changedFiles } : {}) });
  if (stoppedAgent(ledger, by)) return refuseWork("work_you_are_stopped", itemId);
  if (!sameParty(record.with, by) || record.result !== null)
    return refuseWork("work_not_yours", itemId);
  const title = input.title ?? record.title;
  const same = openQuestionOf(ledger, itemId, title);
  const draft = new WorkDraft(ledger, by);
  if (same !== undefined) {
    const doneWhen = input.doneWhen ?? same.doneWhen;
    if (input.newWords === true || doneWhen !== same.doneWhen)
      draft.change(same.itemId, "asked", { doneWhen });
    return draft.move(same.itemId);
  }
  draft.create(
    {
      itemId: input.questionId,
      title,
      doneWhen: input.doneWhen ?? OWNER_ANSWERS,
      requester: by,
      worker: by,
      with: OWNER,
      parentId: itemId,
      after: [],
      state: "open",
      result: null,
      ...FRESH,
      askedOf: [OWNER],
      question: true,
      urgent: false,
      stopped: null,
      reviews: null,
      verdicts: [],
      createdAt: input.now,
    },
    undefined,
    "asked",
  );
  return draft.move(input.questionId);
}

/**
 * The answer ends a question record. In the same write, work after it becomes ready, and the
 * record it asks about goes on once nothing else under it is open.
 */
export function answerQuestion(
  ledger: WorkLedger,
  record: WorkRecord,
  input: { readonly by: WorkAgent; readonly turnItemId?: string | null },
): WorkMove {
  const draft = new WorkDraft(ledger, input.by);
  const ended = draft.change(record.itemId, "answered", {
    state: "done",
    with: record.worker,
    question: false,
    stopped: null,
  });
  callWaiting(draft, ended, { itemId: input.turnItemId ?? null, agent: input.by });
  return draft.move(record.itemId);
}

/**
 * pli_28b7e9eb: whether a change `by` makes to a question the record's worker asked answers it.
 * Another agent answers. So does another conversation of the asking agent that the question was
 * asked of, as when one conversation of an agent gave work to another and that one asked back
 * (pli_3334b856). Any other session of the asking agent acts as the asker, which takes the
 * question back or takes up the owner's answer (askingSession, pli_293d7c2c), and answers nothing.
 */
export function answersQuestion(record: WorkRecord, by: WorkParty): boolean {
  if (sameParty(record.worker, by)) return false;
  return !sameAgent(record.worker, by) || record.askedOf.some((asked) => sameParty(asked, by));
}

/**
 * pli_d1c21572: the agent whose answer is this record's last change, when that answer is to a
 * question the record's worker asked: a question record another agent ended, or a record asked of
 * another agent, or of another conversation of the asker, and sent back to its worker. Null for
 * the asker's own change, such as taking a question back or taking up the owner's answer, and
 * once another change follows.
 */
export function answeredBy(ledger: WorkLedger, record: WorkRecord): WorkParty | null {
  if (ledger.causes.get(record.itemId) !== "answered") return null;
  const by = ledger.causedBy.get(record.itemId);
  if (by === undefined || !answersQuestion(record, by)) return null;
  // An owner's answer taken up gives the record to whoever took it, not back to its worker.
  return sameParty(record.with, record.worker) ? by : null;
}

/** A record's question that another agent ended in the same write as the record's last change. */
export interface QuestionClosed {
  readonly itemId: string;
  readonly questionId: string;
  readonly how: "answered" | "dropped";
  readonly by: WorkParty;
}

/**
 * pli_d1c21572: an answer, or a drop, ends a question and makes the record it asks about its asker's
 * move in one write, while the answerer's words reach the asker only with the call that waits for
 * both turns to end. A turn of the asker that runs in between reads the record as its move. This
 * names the question that write ended, so each reading of the record carries the answer with it.
 */
export function questionClosed(ledger: WorkLedger, record: WorkRecord): QuestionClosed | null {
  const by = answeredBy(ledger, record);
  if (by !== null) return { itemId: record.itemId, questionId: record.itemId, how: "answered", by };
  const last = ledger.causedBy.get(record.itemId);
  if (last === undefined || sameAgent(last, record.worker)) return null;
  // The store stamps every change of one write with one time: the question's end and this
  // record's last change are one write when they share it. Readers compare no clocks for order.
  const at = ledger.changedAt.get(record.itemId);
  for (const question of childrenOf(ledger, record.itemId)) {
    const questionId = question.itemId;
    if (!ledger.questions.has(questionId) || ledger.changedAt.get(questionId) !== at) continue;
    if (answeredBy(ledger, question) !== null)
      return { itemId: record.itemId, questionId, how: "answered", by: last };
    if (question.state === "cancelled" && ledger.causes.get(questionId) === "dropped")
      return { itemId: record.itemId, questionId, how: "dropped", by: last };
  }
  return null;
}

/**
 * The questions the record waited for that ended and that no call of it has told: those asked about
 * it, those it came after, and the record itself while its last change is an answer to it. In the
 * order they ended, each once. The store's order says what a call told, never a clock.
 */
export function untoldQuestions(ledger: WorkLedger, record: WorkRecord): WorkRecord[] {
  const told = ledger.calledPlace.get(record.itemId)?.place ?? 0;
  const endedPlace = (itemId: string): number => ledger.changedOrder.get(itemId) ?? 0;
  const waited = [
    ...childrenOf(ledger, record.itemId),
    ...record.after.flatMap((itemId) => ledger.records.get(itemId) ?? []),
  ].filter(
    ({ itemId, state }) =>
      state !== "open" && ledger.questions.has(itemId) && endedPlace(itemId) > told,
  );
  const own = answeredBy(ledger, record) === null ? [] : [record];
  return [...new Map([...waited, ...own].map((item) => [item.itemId, item])).values()].sort(
    (left, right) => endedPlace(left.itemId) - endedPlace(right.itemId),
  );
}

/**
 * pli_293d7c2c: the worker that asked takes back a question the owner has not answered. A question
 * record ends as an answer ends it; a question asked on the record itself gives the move back to
 * the session that does the work. Both are `answered`: nothing in the records is new.
 */
export function withdrawQuestion(
  ledger: WorkLedger,
  record: WorkRecord,
  input: { readonly by: WorkAgent; readonly turnItemId?: string | null },
): WorkMove {
  if (ledger.questions.has(record.itemId)) return answerQuestion(ledger, record, input);
  const draft = new WorkDraft(ledger, input.by);
  draft.change(
    record.itemId,
    "answered",
    { with: record.worker, question: false, again: false },
    true,
  );
  return draft.move(record.itemId);
}
