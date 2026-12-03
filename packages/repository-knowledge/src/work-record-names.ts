import type { WorkMove } from "./work-record-draft.js";
import {
  foldWorkLedger,
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkRecord,
} from "./work-record.js";

/**
 * ADR-0700, decided by the product owner on 2026-12-02: a name without an assignment asks nothing
 * and adds no line to the room; the sender's next turn says it called nobody. This decides which
 * names a turn's last words leave unbacked. It reads no text: the caller passes agent IDs.
 */

/** A team is small; a turn that names more is cut here, so one event stays small. */
export const MAXIMUM_UNBACKED_NAMES = 16;

export interface NamedInTurn {
  /** The sender, in the conversation it wrote in. */
  readonly agent: WorkAgent;
  /** The agents its last words named, in the order they were first named. */
  readonly named: readonly string[];
  /** The record the turn was for, when it is known. */
  readonly itemId: string | null;
  /** sha256 of the provider session the turn ran in, when it is known. */
  readonly providerSessionDigest: string | null;
}

/** Whether an open record links the sender and the named agent, one asking the other. */
function backs(record: WorkRecord, sender: WorkAgent, agentId: string): boolean {
  if (record.state !== "open") return false;
  const { requester, worker } = record;
  return (
    (sameParty(requester, sender) && worker.agentId === agentId) ||
    (sameParty(worker, sender) && requester.kind === "agent" && requester.agentId === agentId)
  );
}

/**
 * The event that keeps the sender's unbacked names for its next turn. Every turn end of the sender
 * replaces what an earlier one kept, so an empty list clears it; nothing is written when there is
 * nothing to keep or clear.
 */
export function namedNobody(ledger: WorkLedger, input: NamedInTurn): WorkLedgerEvent[] {
  const { agent } = input;
  const records = [...ledger.records.values()];
  const named = [...new Set(input.named)]
    .filter((agentId) => agentId !== agent.agentId)
    .filter((agentId) => !records.some((record) => backs(record, agent, agentId)))
    .slice(0, MAXIMUM_UNBACKED_NAMES);
  if (named.length === 0 && !ledger.unbacked.has(partyKey(agent))) return [];
  return [
    {
      type: "plan.work.unbacked",
      payload: {
        agentId: agent.agentId,
        workspaceId: agent.workspaceId,
        named,
        itemId: input.itemId,
        providerSessionDigest: input.providerSessionDigest,
      },
    },
  ];
}

/** Adds the names to the move a turn's end makes, judged on the records as that move leaves them. */
export function withNamedNobody(move: WorkMove, ledger: WorkLedger, input: NamedInTurn): WorkMove {
  if (!move.ok) return move;
  const after = foldWorkLedger(move.events, ledger);
  return { ...move, events: [...move.events, ...namedNobody(after, input)] };
}
