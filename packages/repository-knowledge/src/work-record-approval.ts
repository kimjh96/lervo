import { partyGone, type WorkLedger, type WorkRecord } from "./work-record.js";

/**
 * ADR-0700: whether what a record brings is approved. A result may always be given; it closes only
 * once every reviewer's last word approves exactly its commit. A reviewer's problem stays until that
 * reviewer approves, whatever became of the review record.
 */
interface Word {
  readonly agentId: string;
  readonly gone: boolean;
  readonly approves: boolean;
  readonly at: string;
  readonly itemId: string;
}

function words(ledger: WorkLedger, record: WorkRecord, commit: string | null): Word[] {
  const latest = new Map<string, Word>();
  for (const review of ledger.records.values()) {
    if (review.reviews !== record.itemId) continue;
    const dropped = review.state === "cancelled" || review.state === "aside";
    for (const { by, verdict, commit: judged, at } of review.verdicts) {
      if (dropped && verdict === "approve") continue;
      if (at < (latest.get(by.agentId)?.at ?? "")) continue;
      latest.set(by.agentId, {
        agentId: by.agentId,
        gone: partyGone(ledger, by),
        approves: verdict === "approve" && judged === commit,
        at,
        itemId: review.itemId,
      });
    }
  }
  return [...latest.values()];
}

/** The reviews that keep this record from closing with this commit; none when it may close. */
export function unapprovedBy(
  ledger: WorkLedger,
  record: WorkRecord,
  commit: string | null,
): string[] {
  const pending = [...ledger.records.values()].filter(
    (item) => item.reviews === record.itemId && item.state === "open" && item.result === null,
  );
  if (pending.length > 0) return pending.map(({ itemId }) => itemId);
  const all = words(ledger, record, commit);
  // Nobody approves its own work, and another may speak for a reviewer that is gone.
  const own = (word: Word) => word.agentId === record.worker.agentId;
  const approved = all.some((word) => word.approves && !own(word));
  return all
    .filter((word) => (own(word) || word.gone ? !approved : !word.approves))
    .map(({ itemId }) => itemId);
}
