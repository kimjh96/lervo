import { askingSession, asksOwnQuestion } from "./work-record-asker.js";
import {
  callWaiting,
  openWork,
  refused,
  refuseWork,
  stoppedAgent,
  WorkDraft,
  type WorkMove,
} from "./work-record-draft.js";
import { delegateHolds } from "./work-record-for-owner.js";
import { childrenOf, partiesAbove } from "./work-record-links.js";
import { sameParty, type WorkAgent, type WorkLedger, type WorkRecord } from "./work-record.js";

/** ADR-0700: dropping a record, or putting it aside, with what is under it. */

/**
 * Cancels the record and what is under it, or puts it aside as a plan item with no worker. The
 * owner's delegate drops what the owner holds, its own work for the owner included (ADR-0765).
 */
export function dropWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    readonly aside: boolean;
    readonly turnItemId?: string | null;
    /** The caller is the owner's delegate (ADR-0765). */
    readonly ownerDelegate?: boolean;
  },
): WorkMove {
  const record = openWork(ledger, input.itemId);
  if (refused(record)) return record;
  if (stoppedAgent(ledger, input.by)) return refuseWork("work_you_are_stopped", record.itemId);
  const as = askingSession(record, input.by);
  if (stoppedAgent(ledger, as)) return refuseWork("work_you_are_stopped", record.itemId);
  const mayDrop =
    delegateHolds(record, input.ownerDelegate) ||
    partiesAbove(ledger, record).some((party) => sameParty(party, as));
  const own =
    (sameParty(record.worker, as) && sameParty(record.requester, as)) ||
    asksOwnQuestion(ledger, record, as);
  if (!mayDrop && !own) return refuseWork("work_not_yours", record.itemId);
  const draft = new WorkDraft(ledger, input.by);
  const end = (item: WorkRecord): void => {
    for (const child of childrenOf(draft.ledger, item.itemId))
      if (child.state === "open") end(child);
    const ended = draft.change(item.itemId, "dropped", {
      state: input.aside ? "aside" : "cancelled",
    });
    callWaiting(draft, ended, { itemId: input.turnItemId ?? null, agent: input.by });
  };
  end(record);
  return draft.move(record.itemId);
}
