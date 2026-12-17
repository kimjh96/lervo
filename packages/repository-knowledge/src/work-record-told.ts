// ADR-0700: a call that comes while a turn of its agent runs is told at that turn's next tool call,
// not held until the turn ends. The core offers the call's own text to the running session; the
// session's hook takes it once; the turn's end records what was taken as called, and judges those
// records with the turn's own. What a turn never took stays undelivered and is called after it.
import type { WorkLedger, WorkLedgerEvent } from "./work-record.js";

/** A call a running turn took at a tool call, as the turn's end reads it. */
export interface WorkToldCall {
  readonly itemId: string;
  /** The revision the call delivered. */
  readonly revision: number;
  /** When the session's hook took it. */
  readonly toldAt: string;
  /** The results the call's text showed, at the revision it showed them. */
  readonly shown: readonly { readonly itemId: string; readonly revision: number }[];
}

/**
 * Whether an offered call is still to be told: no later call was given for its record, and the
 * record did not change since it was offered, when a newer offer stands for it.
 */
export function stillToTell(
  ledger: WorkLedger,
  call: Pick<WorkToldCall, "itemId" | "revision">,
): boolean {
  const record = ledger.records.get(call.itemId);
  if (record?.state !== "open" || record.revision !== call.revision) return false;
  return (ledger.called.get(call.itemId) ?? 0) < call.revision;
}

/**
 * The `plan.work.called` events for the calls a turn took, each once, written before its end is
 * judged. None names the session: its turn was for another record, and stays so.
 */
export function toldCallEvents(
  ledger: WorkLedger,
  told: readonly WorkToldCall[],
): WorkLedgerEvent[] {
  const events: WorkLedgerEvent[] = [];
  const seen = new Set<string>();
  for (const { itemId, revision, toldAt } of told) {
    const key = `${itemId}@${revision}`;
    if (seen.has(key) || revision <= (ledger.called.get(itemId) ?? 0)) continue;
    seen.add(key);
    events.push({
      type: "plan.work.called",
      payload: { itemId, revision, providerSessionDigest: null, toldAt },
    });
  }
  return events;
}
