// ADR-0771 decision 3: a reviewer lifts its own problem on a review that closed with it, by
// approving a commit the project's main branch holds.
import {
  callWaiting,
  refuseWork,
  stoppedAgent,
  WorkDraft,
  type WorkMove,
} from "./work-record-draft.js";
import type { WorkAgent, WorkLedger, WorkResult } from "./work-record.js";

/**
 * The approval a reviewer gives after its review closed with its problem, or null when the record
 * is not a closed review, so `finishWork` refuses it as it always did. A reviewer's problem holds
 * the reviewed work until that reviewer approves, whatever became of the review (ADR-0700), and a
 * closed review took no new verdict, so once the fix landed nothing could lift it (pli_7385e04c).
 *
 * Only the reviewer whose last word on the review is a problem approves there, only a commit main
 * holds, and only while the reviewed work is open. The ledger keeps the review closed and adds the
 * verdict; whoever waits for the reviewed work is called as when an open review approves.
 */
export function liftOwnProblem(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    readonly turnItemId: string | null;
    readonly result: WorkResult;
    readonly now: string;
    /** Git says the project's main branch holds `result.commit`. */
    readonly onMain?: boolean;
  },
): WorkMove | null {
  const review = ledger.records.get(input.itemId);
  if (review === undefined || review.reviews === null || review.state !== "done") return null;
  if (stoppedAgent(ledger, input.by)) return refuseWork("work_you_are_stopped", review.itemId);
  const last = review.verdicts.findLast(({ by }) => by.agentId === input.by.agentId);
  const reviewed = ledger.records.get(review.reviews);
  const { verdict, commit } = input.result;
  if (last?.verdict !== "problem" || verdict !== "approve" || reviewed?.state !== "open")
    return refuseWork("work_ended", review.itemId);
  if (commit === null || input.onMain !== true)
    return refuseWork("work_lift_off_main", review.itemId);
  const draft = new WorkDraft(ledger, input.by);
  const said = { by: input.by, verdict, commit, at: input.now };
  const lifted = draft.change(review.itemId, "done", { verdicts: [...review.verdicts, said] });
  callWaiting(draft, lifted, { itemId: input.turnItemId, agent: input.by });
  return draft.move(review.itemId);
}
