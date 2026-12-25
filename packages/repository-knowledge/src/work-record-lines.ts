import { sameParty, type WorkAgent, type WorkLedger, type WorkRecord } from "./work-record.js";
import { openRecords } from "./work-record-links.js";

/**
 * ADR-0700: what an agent's turn in a conversation is shown. Its own moves, and for a turn the
 * owner's message started, what waits for the owner that the agent may take up again.
 */
export interface AgentWork {
  readonly mine: readonly WorkRecord[];
  readonly waitingForOwner: readonly WorkRecord[];
}

export function workOf(ledger: WorkLedger, agent: WorkAgent): AgentWork {
  const open = openRecords(ledger);
  return {
    mine: open.filter((item) => sameParty(item.with, agent)),
    waitingForOwner: open.filter(
      (item) =>
        item.with.kind === "owner" &&
        ((item.stopped !== null && sameParty(item.stopped, agent)) ||
          sameParty(item.result === null ? item.worker : item.requester, agent)),
    ),
  };
}
