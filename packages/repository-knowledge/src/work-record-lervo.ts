import { callWaiting, FRESH, refuseWork, WorkDraft, type WorkMove } from "./work-record-draft.js";
import { partyGone } from "./work-record-links.js";
import { LERVO, type WorkAgent, type WorkLedger, type WorkRecord } from "./work-record.js";

/**
 * ADR-0726 decision 4 (as amended): work one of Lervo's own checks opens and closes, with Lervo as
 * requester. Lervo is never a worker; the check names the agent that does the work. One open record
 * stands for one finding: the check names it by its title, so the same finding found again, in any
 * week and for any worker, is the record already open.
 */
export function lervoOpenRecord(ledger: WorkLedger, title: string): WorkRecord | undefined {
  return [...ledger.records.values()].find(
    (record) =>
      record.state === "open" && record.requester.kind === "lervo" && record.title === title,
  );
}

/**
 * Opens the work a check found, or keeps the record already open for it. An open record whose
 * worker is gone has nobody to fix it, so it goes to the agent the check names now. A worker that
 * gave its result to Lervo before `since`, while the check still finds the same thing, did not fix
 * it: the record goes back to that worker, as a requester sends back a result that falls short.
 */
export function lervoAsks(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly to: WorkAgent;
    readonly title: string;
    readonly doneWhen: string;
    readonly now: string;
    /** The start of the span the check judged, as an ISO time. */
    readonly since: string;
  },
): WorkMove {
  const open = lervoOpenRecord(ledger, input.title);
  if (open !== undefined && !partyGone(ledger, open.worker)) {
    if (open.with.kind !== "lervo" || (ledger.changedAt.get(open.itemId) ?? "") >= input.since)
      return { ok: true, itemId: open.itemId, events: [] };
    const draft = new WorkDraft(ledger, LERVO);
    draft.change(
      open.itemId,
      "returned",
      {
        with: open.worker,
        result: null,
        again: false,
        sentBack: { commit: open.result?.commit ?? null, by: [LERVO] },
      },
      true,
    );
    return draft.move(open.itemId);
  }
  if (partyGone(ledger, input.to)) return refuseWork("work_worker_gone", open?.itemId ?? null);
  if (open !== undefined) {
    const draft = new WorkDraft(ledger, LERVO);
    draft.change(open.itemId, "handed", { worker: input.to, with: input.to }, true);
    return draft.move(open.itemId);
  }
  if (ledger.records.has(input.itemId)) return refuseWork("work_ended", input.itemId);
  const draft = new WorkDraft(ledger, LERVO);
  draft.create({
    ...FRESH,
    itemId: input.itemId,
    title: input.title,
    doneWhen: input.doneWhen,
    requester: LERVO,
    worker: input.to,
    with: input.to,
    parentId: null,
    after: [],
    state: "open",
    result: null,
    question: false,
    urgent: false,
    stopped: null,
    reviews: null,
    verdicts: [],
    createdAt: input.now,
  });
  return draft.move(input.itemId);
}

/**
 * Closes the open record of a finding its check no longer makes, whether its worker still has it
 * or has given its result to Lervo. With none open, nothing changes.
 */
export function lervoCloses(ledger: WorkLedger, title: string): WorkMove {
  const open = lervoOpenRecord(ledger, title);
  if (open === undefined) return { ok: true, itemId: "", events: [] };
  const draft = new WorkDraft(ledger, LERVO);
  const closed = draft.change(open.itemId, "closed", {
    state: "done",
    again: false,
    urgent: false,
    question: false,
  });
  callWaiting(draft, closed, { itemId: null, agent: open.worker });
  return draft.move(open.itemId);
}
