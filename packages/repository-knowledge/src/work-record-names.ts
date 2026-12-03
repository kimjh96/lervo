import type { WorkMove } from "./work-record-draft.js";
import {
  foldWorkLedger,
  partyKey,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkParty,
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

/**
 * The parties of a record: who asked for it, who works on it, whose move it is, who was asked on
 * it, and who handed it on. A change to it calls one of them with the last words of the one who
 * made the change, so a name of one party in another's words reaches it.
 */
function partiesOf(record: WorkRecord): WorkParty[] {
  return [record.requester, record.worker, record.with, ...record.askedOf, ...record.handedBy];
}

/** Whether the sender and the named agent are both parties of one open record. */
function backs(record: WorkRecord, sender: WorkAgent, agentId: string): boolean {
  if (record.state !== "open") return false;
  const parties = partiesOf(record);
  return (
    parties.some((party) => sameParty(party, sender)) &&
    parties.some((party) => party.kind === "agent" && party.agentId === agentId)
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

/** The agents' conversations that keep names for their next turn, so removing one drops them. */
export function unbackedParties(ledger: WorkLedger): WorkAgent[] {
  return [...ledger.unbacked.keys()].map((key) => {
    // The key is `partyKey` of an agent: its ID and its conversation.
    const [agentId, workspaceId] = key.split("\0") as [string, string];
    return { kind: "agent", agentId, workspaceId };
  });
}

/** Adds the names to the move a turn's end makes, judged on the records as that move leaves them. */
export function withNamedNobody(move: WorkMove, ledger: WorkLedger, input: NamedInTurn): WorkMove {
  if (!move.ok) return move;
  const after = foldWorkLedger(move.events, ledger);
  return { ...move, events: [...move.events, ...namedNobody(after, input)] };
}
