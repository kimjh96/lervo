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
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "./work-record.js";

/**
 * pli_98646d07: a question for the owner is a record of its own, under the record it asks about.
 * Work that waits for the answer is assigned `--after` it, and the answer ends it, so that work
 * starts by itself. Nothing is read from text.
 */

/** When a question record is finished, unless the asker says otherwise. */
export const OWNER_ANSWERS = "The owner answers.";

/**
 * Asks the owner. The worker of the record asks with a question record; an agent above that was
 * asked passes the question on, on the same record, as {@link askWork} does.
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
  // The same question asked again is the one still open.
  const same = [...ledger.records.values()].find(
    (item) =>
      ledger.questions.has(item.itemId) &&
      item.state === "open" &&
      item.parentId === itemId &&
      item.title === title,
  );
  if (same !== undefined) return { ok: true, itemId: same.itemId, events: [] };
  const draft = new WorkDraft(ledger, by);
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
