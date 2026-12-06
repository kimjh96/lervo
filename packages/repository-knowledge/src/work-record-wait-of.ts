// ADR-0737: what an open record waits for, derived from the ledger and from what Git says, never
// declared. Rule 2, the calls, and the owner's list read this one answer.
import {
  sameParty,
  type RecordWait,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "./work-record.js";
import { unapprovedBy } from "./work-record-approval.js";
import { waitsForOwnerAnswer } from "./work-record-asker.js";
import type { WorkDraft } from "./work-record-draft.js";
import { childrenOf, waitingFor } from "./work-record-links.js";
import { openReviews } from "./work-record-shown.js";
import { heldWait } from "./work-record-waits.js";

/**
 * The commits Git says the default branch holds, as the CLI read them for this judgement, or null
 * when it read none. With none, no record has the `landing` wait, and rule 2 judges as before.
 */
export type OnMain = ReadonlySet<string> | null;

/** What the record waits for now, or null when it waits for nothing and rule 2 may judge it. */
export function recordWait(
  ledger: WorkLedger,
  record: WorkRecord,
  onMain: OnMain = null,
): RecordWait | null {
  const own = ownWait(ledger, record, onMain);
  if (own !== null) return own;
  // A result under it that no approval covers, while no review is open, is still work under it:
  // `waitingFor` counts a result as ended, so rule 2 sent the parent up (pli_06d53379). Only that
  // wait: its holder ends it by opening a review, and the owner's list shows it after a day. Other
  // waits of a result are ended by changes that call its holder, so rule 2 judges as before.
  const under = childrenOf(ledger, record.itemId).filter(
    (item) => item.state === "open" && item.result !== null,
  );
  return under.some((item) => ownWait(ledger, item, onMain) === "approval") ? "record" : null;
}

/** The record's wait from its own state alone. */
function ownWait(ledger: WorkLedger, record: WorkRecord, onMain: OnMain): RecordWait | null {
  if (record.state !== "open") return null;
  if (waitsForOwnerAnswer(record) || record.stopped !== null) return "owner";
  if (waitingFor(ledger, record).length > 0) return "record";
  const { result } = record;
  if (result !== null && openReviews(ledger, record.itemId).length > 0) return "review";
  if (heldWait(ledger, record.itemId)?.on != null) return "handed";
  if (result === null) return null;
  // No review is open, so nobody approves this result unless its holder opens a new review.
  if (unapprovedBy(ledger, record, result.commit).length > 0) return "approval";
  if (result.commit !== null && onMain !== null && !onMain.has(result.commit)) return "landing";
  return null;
}

/**
 * Whether the agent holding the record was already shown it as it is now: at this revision, with
 * the wait it has now (ADR-0737). A change of either makes it unseen, so its holder is called.
 */
export function seenAsIs(
  ledger: WorkLedger,
  record: WorkRecord,
  holder: WorkAgent,
  onMain: OnMain,
): boolean {
  const last = ledger.shown.get(record.itemId);
  return (
    last !== undefined &&
    last.revision === record.revision &&
    sameParty({ kind: "agent", agentId: last.agentId, workspaceId: last.workspaceId }, holder) &&
    last.wait === recordWait(ledger, record, onMain)
  );
}

/**
 * Notes what a turn of the holder was shown: each open record it holds, at its revision and wait.
 * Only a pair that differs from the last one noted is written, so the events are bounded by the
 * records' changes, and a later turn shown nothing does not make them unseen again.
 */
export function noteShown(
  draft: WorkDraft,
  shown: readonly { readonly itemId: string; readonly revision: number }[],
  holder: WorkAgent,
  onMain: OnMain,
): void {
  for (const { itemId, revision } of shown) {
    const record = draft.ledger.records.get(itemId);
    if (record?.state !== "open" || record.revision !== revision) continue;
    if (!sameParty(record.with, holder)) continue;
    if (seenAsIs(draft.ledger, record, holder, onMain)) continue;
    const wait = recordWait(draft.ledger, record, onMain);
    const { agentId, workspaceId } = holder;
    draft.add({
      type: "plan.work.shown",
      payload: { itemId, revision, agentId, workspaceId, wait },
    });
  }
}
