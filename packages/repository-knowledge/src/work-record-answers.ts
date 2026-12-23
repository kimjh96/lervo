import {
  FRESH,
  moveUp,
  openWork,
  refused,
  refuseWork,
  stoppedAgent,
  WorkDraft,
  type WorkMove,
} from "./work-record-draft.js";
import {
  sameAgent,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
} from "./work-record.js";
import { childrenOf, partyGone, inParties, partiesAbove } from "./work-record-links.js";
import { askingSession, asksOwnQuestion, waitsForOwnerAnswer } from "./work-record-asker.js";
import { delegateHolds, repeatedMove } from "./work-record-for-owner.js";
import { answerQuestion, withdrawQuestion } from "./work-record-questions.js";

/** ADR-0700: answering a question, sending work back, and taking up what waited for the owner. */

/**
 * Gives a record that waits for the owner back, in the turn the owner's message started: to the
 * agent whose move it was when the owner stopped it, and otherwise to its worker or, with a result,
 * its requester. The worker may take its own work up again as well.
 */
function ownerAnswered(
  ledger: WorkLedger,
  record: WorkRecord,
  input: { readonly by: WorkAgent; readonly turnItemId?: string | null },
): WorkMove | null {
  const turn = input.turnItemId == null ? undefined : ledger.records.get(input.turnItemId);
  const ownerTurn =
    turn?.requester.kind === "owner" &&
    sameParty(turn.worker, input.by) &&
    turn.state === "open" &&
    turn.itemId !== record.itemId;
  if (!ownerTurn) return null;
  const draft = new WorkDraft(ledger, input.by);
  if (record.stopped !== null && sameParty(record.stopped, input.by)) {
    draft.change(record.itemId, "answered", { with: input.by, stopped: null }, true);
    // The results of what was given away under it come along.
    for (const child of childrenOf(ledger, record.itemId))
      if (child.result !== null && child.stopped !== null && sameParty(child.stopped, input.by))
        draft.change(child.itemId, "answered", { with: input.by, stopped: null });
    return draft.move(record.itemId);
  }
  const to = record.result === null ? record.worker : record.requester;
  if (!sameParty(to, input.by)) return null;
  if (ledger.questions.has(record.itemId)) return answerQuestion(ledger, record, input);
  draft.change(
    record.itemId,
    "answered",
    { ...FRESH, with: to, question: false, stopped: null },
    true,
  );
  return draft.move(record.itemId);
}

/**
 * How often one party may send back results that name no commit before the next one goes one step
 * up (ADR-0905). Of 669 records sent back until 2026-12-23, 652 were sent back at most three times.
 */
export const SEND_BACKS_WITHOUT_A_COMMIT = 3;

/**
 * Whether a send-back by `by` brings the work no further, so rule 2 applies. Sending back takes the
 * result off the record, so a result on it was given since: work that changes no code brings what is
 * new that way. Nothing tells whether such a result is better than the last, so it counts only up to
 * a bound. A result that names a commit is judged by its commit, and no result at all brings nothing.
 */
function sentBackEnough(record: WorkRecord, before: readonly WorkParty[], by: WorkAgent): boolean {
  const times = before.filter((party) => sameParty(party, by)).length;
  const answeredWithoutCommit = record.result !== null && record.result.commit === null;
  return times >= (answeredWithoutCommit ? SEND_BACKS_WITHOUT_A_COMMIT : 1);
}

/** Answers a question, or sends a result or stopped work back to its worker. */
export function returnWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    /** The record the turn is for. */
    readonly turnItemId?: string | null;
    /** A commit that is new since the record was last sent back. */
    readonly commit?: string | null;
    /** The caller is the owner's delegate (ADR-0765). */
    readonly ownerDelegate?: boolean;
  },
): WorkMove {
  const record = openWork(ledger, input.itemId);
  if (refused(record)) return record;
  if (stoppedAgent(ledger, input.by)) return refuseWork("work_you_are_stopped", record.itemId);
  if (record.with.kind === "owner") {
    const answered = ownerAnswered(ledger, record, input);
    if (answered !== null) return answered;
  }
  const as = askingSession(record, input.by);
  if (stoppedAgent(ledger, as)) return refuseWork("work_you_are_stopped", record.itemId);
  // An agent above, or the owner's delegate, answers or sends back for the owner (ADR-0765).
  const fromOwner =
    (delegateHolds(record, input.ownerDelegate) && !sameAgent(record.worker, as)) ||
    (record.with.kind === "owner" &&
      record.stopped === null &&
      inParties(partiesAbove(ledger, record), as));
  const withdraws = waitsForOwnerAnswer(record) && sameParty(record.worker, as);
  if (!withdraws && (sameParty(record.worker, as) || !(fromOwner || sameParty(record.with, as))))
    return refuseWork("work_not_yours", record.itemId);
  if (partyGone(ledger, record.worker) && !asksOwnQuestion(ledger, record, as))
    return refuseWork("work_worker_gone", record.itemId);
  if (withdraws) return withdrawQuestion(ledger, record, input);
  // An agent above answers for the owner: the question record ends as the owner's answer ends it.
  if (ledger.questions.has(record.itemId)) return answerQuestion(ledger, record, input);
  const draft = new WorkDraft(ledger, input.by);
  if (record.question) {
    draft.change(
      record.itemId,
      "answered",
      { with: record.worker, question: false, again: false },
      true,
    );
    return draft.move(record.itemId);
  }
  const commit = input.commit ?? null;
  const isNew = record.sentBack === null || (commit !== null && commit !== record.sentBack.commit);
  const before = isNew ? [] : record.sentBack!.by;
  const repeat = sentBackEnough(record, before, input.by);
  const move = repeat ? repeatedMove(record, input.ownerDelegate) : "on";
  if (move === "refused") return refuseWork("work_with_owner", record.itemId);
  if (move === "up") moveUp(draft, record, record.with);
  else
    draft.change(
      record.itemId,
      "returned",
      {
        with: record.worker,
        result: null,
        again: false,
        sentBack: {
          commit: commit ?? record.sentBack?.commit ?? null,
          by: repeat ? before : [...before, input.by],
        },
      },
      true,
    );
  return draft.move(record.itemId);
}
