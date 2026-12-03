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
 * and adds no line to the room; the sender's next turn says it called nobody. The owner's
 * rule_5a63f674 adds that a name shows the hand-over it goes with. This decides which names a
 * turn's last words back with a record, and which they leave unbacked. It reads no text: the caller
 * passes agent IDs.
 */

/** A team is small; a turn that names more is cut here, so one event stays small. */
export const MAXIMUM_UNBACKED_NAMES = 16;
/** The same bound for backed names; the ADE's notice holds as many. */
export const MAXIMUM_BACKED_NAMES = 16;

/** A name the turn's last words said, and the record that backs it. IDs only. */
export interface BackedName {
  readonly agentId: string;
  readonly itemId: string;
}

export interface NamedInTurn {
  /** The sender, in the conversation it wrote in. */
  readonly agent: WorkAgent;
  /** The agents its last words named, in the order they were first named. */
  readonly named: readonly string[];
  /** The record the turn was for, when it is known. */
  readonly itemId: string | null;
  /** sha256 of the provider session the turn ran in, when it is known. */
  readonly providerSessionDigest: string | null;
  /**
   * When the turn started, as the store writes times; null when this process did not see it start.
   * A record that ended after it was open in the turn, so the hand-over it closed still backs a name.
   */
  readonly since: string | null;
}

/**
 * The records as the turn's end found them and as its own move leaves them. A record either one
 * holds open was open in the turn.
 */
interface Judged {
  readonly ledger: WorkLedger;
  readonly before: WorkLedger;
}

/**
 * The parties of a record: who asked for it, who works on it, whose move it is, who was asked on
 * it, and who handed it on. A change to it calls one of them with the last words of the one who
 * made the change, so a name of one party in another's words reaches it.
 */
function partiesOf(record: WorkRecord): WorkParty[] {
  return [record.requester, record.worker, record.with, ...record.askedOf, ...record.handedBy];
}

/**
 * Whether the record was open at some point in the turn: it is open now, the turn's own end closed
 * it, or it ended after the turn started. An approval, a result accepted at the end, and a lead's
 * `done` that closes the results under it are hand-overs too (rule_5a63f674).
 */
function openInTurn({ ledger, before }: Judged, record: WorkRecord, since: string | null): boolean {
  if (record.state === "open" || before.records.get(record.itemId)?.state === "open") return true;
  return since !== null && (ledger.changedAt.get(record.itemId) ?? record.createdAt) >= since;
}

/** Whether the sender and the named agent are both parties of one record open in the turn. */
function backs(judged: Judged, record: WorkRecord, input: NamedInTurn, agentId: string): boolean {
  if (!openInTurn(judged, record, input.since)) return false;
  const parties = partiesOf(record);
  return (
    parties.some((party) => sameParty(party, input.agent)) &&
    parties.some((party) => party.kind === "agent" && party.agentId === agentId)
  );
}

/**
 * Of the records open in the turn that link the sender and the named agent, the one that changed
 * last: the hand-over the name goes with. A record the turn itself changed is the newest one.
 */
function backing(judged: Judged, input: NamedInTurn, agentId: string): WorkRecord | undefined {
  const { ledger } = judged;
  const changed = (record: WorkRecord) => ledger.changedAt.get(record.itemId) ?? record.createdAt;
  let latest: WorkRecord | undefined;
  for (const record of ledger.records.values())
    // On the same time, the record made later wins.
    if (
      backs(judged, record, input, agentId) &&
      (latest === undefined || changed(record) >= changed(latest))
    )
      latest = record;
  return latest;
}

/** The names the turn said, once each, without the sender. */
function othersNamed({ agent, named }: NamedInTurn): string[] {
  return [...new Set(named)].filter((agentId) => agentId !== agent.agentId);
}

/**
 * The event that lists the sender's backed names with their records, so a surface can show each
 * name as the hand-over it goes with. Nothing is written when no name is backed.
 */
export function namedBacked(
  ledger: WorkLedger,
  input: NamedInTurn,
  before: WorkLedger = ledger,
): WorkLedgerEvent[] {
  const backed: BackedName[] = [];
  for (const agentId of othersNamed(input)) {
    const record = backing({ ledger, before }, input, agentId);
    if (record !== undefined) backed.push({ agentId, itemId: record.itemId });
  }
  if (backed.length === 0) return [];
  return [
    {
      type: "plan.work.backed",
      payload: {
        agentId: input.agent.agentId,
        workspaceId: input.agent.workspaceId,
        backed: backed.slice(0, MAXIMUM_BACKED_NAMES),
        itemId: input.itemId,
        providerSessionDigest: input.providerSessionDigest,
      },
    },
  ];
}

/**
 * The event that keeps the sender's unbacked names for its next turn. Every turn end of the sender
 * replaces what an earlier one kept, so an empty list clears it; nothing is written when there is
 * nothing to keep or clear.
 */
export function namedNobody(
  ledger: WorkLedger,
  input: NamedInTurn,
  before: WorkLedger = ledger,
): WorkLedgerEvent[] {
  const { agent } = input;
  const named = othersNamed(input)
    .filter((agentId) => backing({ ledger, before }, input, agentId) === undefined)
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

/**
 * Adds the names to the move a turn's end makes, backed and unbacked, judged on the records as that
 * move leaves them, with what the move closed still counted as open in the turn. One check decides
 * both, so no name is backed and unbacked at once.
 */
export function withTurnNames(move: WorkMove, ledger: WorkLedger, input: NamedInTurn): WorkMove {
  if (!move.ok) return move;
  const after = foldWorkLedger(move.events, ledger);
  return {
    ...move,
    events: [
      ...move.events,
      ...namedBacked(after, input, ledger),
      ...namedNobody(after, input, ledger),
    ],
  };
}

/**
 * What a saved turn's end says of its names: the backed ones with their records, or null when the
 * turn named no other agent, or its names were not judged.
 */
export function turnNames(events: readonly WorkLedgerEvent[]): BackedName[] | null {
  let named = false;
  let backed: BackedName[] = [];
  for (const event of events)
    if (event.type === "plan.work.backed") {
      named = true;
      backed = [...event.payload.backed];
    } else if (event.type === "plan.work.unbacked" && event.payload.named.length > 0) named = true;
  return named ? backed : null;
}
