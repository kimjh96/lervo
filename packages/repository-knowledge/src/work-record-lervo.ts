/**
 * Work Lervo itself opens for an agent, when one of its checks finds something only an agent can
 * fix, such as memory that keeps growing (ADR-0726 decision 4). The owner is its requester, as for
 * the owner's own messages: no agent asked for it, and its result goes up to the owner. Opening the
 * same item again changes nothing, so a check that runs again never opens it twice.
 */
import { FRESH, refuseWork, WorkDraft, type WorkMove } from "./work-record-draft.js";
import { partyGone } from "./work-record-links.js";
import { OWNER, type WorkAgent, type WorkLedger } from "./work-record.js";

export function lervoOpensWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly worker: WorkAgent;
    readonly title: string;
    readonly doneWhen: string;
    readonly now: string;
  },
): WorkMove {
  if (ledger.records.has(input.itemId)) return { ok: true, itemId: input.itemId, events: [] };
  if (partyGone(ledger, input.worker)) return refuseWork("work_worker_gone", null);
  const draft = new WorkDraft(ledger, OWNER);
  draft.create({
    ...FRESH,
    itemId: input.itemId,
    title: input.title,
    doneWhen: input.doneWhen,
    requester: OWNER,
    worker: input.worker,
    with: input.worker,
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
