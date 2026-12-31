// ADR-0700: a call that comes while a turn of its agent runs is told at that turn's next tool call,
// not held until the turn ends. The core offers the call's own text to the running session; the
// session's hook takes it once; the turn's end records what was taken as called, and judges those
// records with the turn's own. What a turn never took stays undelivered and is called after it.
import { MESSAGE_RECORD_LINK } from "./work-ledger-kept.js";
import { shownResults } from "./work-record-shown.js";
import { sameParty, type WorkAgent, type WorkLedger, type WorkLedgerEvent } from "./work-record.js";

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
 * Whether the record's call shows a result that came after its last delivered call, its own or one
 * that rides on it, so the turn that call started was not shown it. The turn's own line tells what
 * others did to the record, never such a result, so its call is offered to the turn like that of any
 * other record (pli_7c7f2b7e).
 */
export function bringsNewResult(ledger: WorkLedger, itemId: string): boolean {
  const record = ledger.records.get(itemId);
  if (record === undefined) return false;
  const told = ledger.calledPlace.get(itemId)?.place ?? 0;
  return [record, ...shownResults(ledger, record)].some(
    ({ itemId: resultId, result }) =>
      result !== null && (ledger.changedOrder.get(resultId) ?? 0) > told,
  );
}

/**
 * The `plan.work.called` events for the calls a turn took, each once, written before its end is
 * judged. None names the session: its turn stays for the record and the call that started it.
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

/**
 * ADR-1085: the calls that the owner's messages a turn answered had made, each record once, at its
 * newest answered message. A message that joined a turn for other work calls its record after that
 * turn (rule 1), so an agent that read and answered it was given the same words again. A record that
 * left the agent has none. Neither has one with another message that is still to be told: `called`
 * holds one revision for each record, so it cannot say that one message was told and another was not.
 */
export function answeredMessageCalls(
  ledger: WorkLedger,
  agent: WorkAgent,
  messageIds: readonly string[],
): { readonly itemId: string; readonly revision: number }[] {
  const newest = new Map<string, number>();
  for (const id of messageIds) {
    const made = ledger.messages.get(id);
    const record = made === undefined ? undefined : ledger.records.get(made.itemId);
    if (made === undefined || record?.state !== "open" || !sameParty(record.with, agent)) continue;
    if (made.revision <= (ledger.called.get(made.itemId) ?? 0)) continue;
    newest.set(made.itemId, Math.max(made.revision, newest.get(made.itemId) ?? 0));
  }
  const untold = (itemId: string) =>
    ledger.messages
      .linked(MESSAGE_RECORD_LINK, itemId)
      .some(
        ([id, { revision }]) =>
          !messageIds.includes(id) && revision > (ledger.called.get(itemId) ?? 0),
      );
  return [...newest]
    .filter(([itemId]) => !untold(itemId))
    .map(([itemId, revision]) => ({ itemId, revision }));
}
