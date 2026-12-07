import { sameAgent, type WorkAgent, type WorkLedger, type WorkRecord } from "./work-record.js";

/**
 * ADR-0748: the records a turn that merged a pull request leaves without the commit ADR-0737
 * section 4 needs. A result closes when its commit lands, or calls its agent then, only when it
 * names that commit; workers merged their pull requests and gave none, so their records stayed
 * open (pli_4a504f6d, pli_502e7fa1, pli_f04ac257, pli_7e2254ad). This reads only the ledger; the
 * turn's merge and the IDs it named come from the provider's transcript, read by the caller.
 */

/** A record ID as a turn writes it: whole, or cut to at least eight hex digits. */
const NAMED_ID = /pli_[a-f0-9]{8,24}/gu;

/** The record IDs, whole or cut, that the texts name, each once. */
export function recordIdsNamedIn(texts: readonly string[]): string[] {
  return [...new Set(texts.flatMap((text) => text.match(NAMED_ID) ?? []))];
}

/**
 * The open records the agent holds with no result commit that the turn is for or names: the
 * record of the last call its session took, and each record a named ID, whole or cut, belongs to.
 * A review is never one: its result is a verdict, not the work a merge lands.
 */
export function mergedWithoutResult(
  ledger: WorkLedger,
  input: {
    readonly agent: WorkAgent;
    /** The record of the last call the turn's session took (`ledger.sessions`), if any. */
    readonly turnItemId: string | null;
    readonly named: readonly string[];
  },
): WorkRecord[] {
  return [...ledger.records.values()].filter(
    (record) =>
      record.state === "open" &&
      record.reviews === null &&
      sameAgent(record.with, input.agent) &&
      (record.result?.commit ?? null) === null &&
      (record.itemId === input.turnItemId ||
        input.named.some((named) => record.itemId.startsWith(named))),
  );
}
