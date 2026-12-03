import { refuseWork, type WorkMove } from "./work-record-draft.js";
import { sameParty, type WorkAgent, type WorkLedger, type WorkRecord } from "./work-record.js";
import { withAncestors } from "./work-record-links.js";

/**
 * ADR-0700: where new work goes. It goes under a record only when it is a step of the caller's own
 * work there; otherwise it is a record of its own. The record a turn is for never decides it.
 */
export interface WorkParentInput {
  readonly by: WorkAgent;
  /** The record the caller names as the one this work is a step of. */
  readonly parentId?: string | null;
  readonly reviews?: string | null;
  readonly after: readonly string[];
}

/** The nearest record in the chain that the caller works on itself. */
function ownIn(chain: readonly WorkRecord[], by: WorkAgent): WorkRecord | undefined {
  return chain.find(({ worker }) => sameParty(worker, by));
}

/**
 * The record new work goes under, null for a record of its own, or why it cannot go where it was
 * named. A named record must be the caller's, or lie under one of the caller's. A review goes under
 * the caller's record at or above the work it reviews, and work that waits for other work under
 * the caller's record above that work. Anything else stands on its own.
 */
export function parentOfNewWork(
  ledger: WorkLedger,
  input: WorkParentInput,
): WorkRecord | null | WorkMove {
  if (input.parentId != null) {
    const named = ledger.records.get(input.parentId);
    if (named === undefined) return refuseWork("work_unknown", input.parentId);
    return (
      ownIn(withAncestors(ledger, named), input.by) ??
      refuseWork("work_parent_not_yours", named.itemId)
    );
  }
  const reviewed = input.reviews == null ? undefined : ledger.records.get(input.reviews);
  if (reviewed !== undefined) {
    const own = ownIn(withAncestors(ledger, reviewed), input.by);
    if (own !== undefined) return own;
  }
  for (const itemId of input.after) {
    const first = ledger.records.get(itemId);
    const own =
      first === undefined ? undefined : ownIn(withAncestors(ledger, first).slice(1), input.by);
    if (own !== undefined) return own;
  }
  return null;
}
