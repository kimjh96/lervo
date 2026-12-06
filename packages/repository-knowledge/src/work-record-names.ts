import type { WorkMove } from "./work-record-draft.js";
import {
  foldWorkLedger,
  partyKey,
  type WorkAgent,
  type WorkLedger,
  type WorkLedgerEvent,
} from "./work-record.js";

/**
 * ADR-0700, decided by the product owner on 2026-12-02: a name without an assignment asks nothing
 * and adds no line to the room; the sender's next turn says it called nobody. The owner's
 * rule_5a63f674 adds that a name shows the hand-over it goes with. This decides which names a
 * turn's last words back with a record, and which they leave unbacked. A name is backed only when a
 * change the sender made in that turn reached the named agent: a record assigned, asked of,
 * returned, or handed to it, or a result given to it (pli_98605844). A record that only links the
 * two, such as the requester above the sender's work, backs nothing. It reads no text: the caller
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
   * When the turn started, when it is known. A change written before it is an earlier turn's, also
   * one from history that no turn end cleared.
   */
  readonly since?: string | null;
}

/**
 * The agents the sender's changes reached in this turn, each with the record of the newest change
 * that still reaches it: the record is open and with that agent. Work handed out and then dropped,
 * closed, or handed on in the same turn calls nobody it names, and an older record given to the
 * same agent still backs its name.
 */
function reachedBy(ledger: WorkLedger, input: NamedInTurn): Map<string, string> {
  const reaching = new Map<string, string>();
  const since = input.since ?? null;
  for (const { agentId, itemId, at } of [
    ...(ledger.reached.get(partyKey(input.agent)) ?? []),
  ].reverse()) {
    if (reaching.has(agentId) || (since !== null && at < since)) continue;
    const record = ledger.records.get(itemId);
    if (record?.state === "open" && record.with.kind === "agent" && record.with.agentId === agentId)
      reaching.set(agentId, itemId);
  }
  return reaching;
}

/**
 * The agents the sender's changes reached since `since`, each with its record: what a turn gave
 * each agent, read the same way for its names and for its next steps (pli_42fc216b).
 */
export function reachedInTurn(
  ledger: WorkLedger,
  agent: WorkAgent,
  since: string,
): ReadonlyMap<string, string> {
  return reachedBy(ledger, { agent, named: [], itemId: null, providerSessionDigest: null, since });
}

/** The names the turn said, once each, without the sender. */
function othersNamed({ agent, named }: NamedInTurn): string[] {
  return [...new Set(named)].filter((agentId) => agentId !== agent.agentId);
}

/**
 * The event that lists the sender's backed names with their records, so a surface can show each
 * name as the hand-over it goes with. Nothing is written when no name is backed.
 */
export function namedBacked(ledger: WorkLedger, input: NamedInTurn): WorkLedgerEvent[] {
  const reached = reachedBy(ledger, input);
  const backed: BackedName[] = [];
  for (const agentId of othersNamed(input)) {
    const itemId = reached.get(agentId);
    if (itemId !== undefined) backed.push({ agentId, itemId });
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
 * The names the turn said that no change of it reached, once each, without the sender, at most
 * {@link MAXIMUM_UNBACKED_NAMES}. A turn's `Stop` asks this before the turn ends (pli_e3e1ed02).
 */
export function unbackedNames(ledger: WorkLedger, input: NamedInTurn): string[] {
  const reached = reachedBy(ledger, input);
  return othersNamed(input)
    .filter((agentId) => !reached.has(agentId))
    .slice(0, MAXIMUM_UNBACKED_NAMES);
}

/**
 * The event that keeps the sender's unbacked names for its next turn and ends what this turn
 * reached. Every turn end of the sender replaces what an earlier one kept, so an empty list clears
 * it; nothing is written when there is nothing to keep or clear.
 */
export function namedNobody(ledger: WorkLedger, input: NamedInTurn): WorkLedgerEvent[] {
  const { agent } = input;
  const named = unbackedNames(ledger, input);
  const key = partyKey(agent);
  if (named.length === 0 && !ledger.unbacked.has(key) && !ledger.reached.has(key)) return [];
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

/**
 * The agents' conversations that keep names or reached agents until their next turn ends, so
 * removing one drops them.
 */
export function unbackedParties(ledger: WorkLedger): WorkAgent[] {
  const keys = new Set([...ledger.unbacked.keys(), ...ledger.reached.keys()]);
  return [...keys].map((key) => {
    // The key is `partyKey` of an agent: its ID and its conversation.
    const [agentId, workspaceId] = key.split("\0") as [string, string];
    return { kind: "agent", agentId, workspaceId };
  });
}

/**
 * Adds the names to the move a turn's end makes, backed and unbacked, judged on the records as that
 * move leaves them.
 */
export function withTurnNames(move: WorkMove, ledger: WorkLedger, input: NamedInTurn): WorkMove {
  if (!move.ok) return move;
  const after = foldWorkLedger(move.events, ledger);
  return {
    ...move,
    events: [...move.events, ...namedBacked(after, input), ...namedNobody(after, input)],
  };
}

/**
 * A held end judged after its names were saved when it arrived (pli_5258517c). Its own move may call
 * an agent, such as one step up after a second turn that brought nothing, and a change made while it
 * waited, such as one its watcher made, may have reached another: each such agent leaves the names
 * kept as calling nobody, since it was called after all. When the end's own names were saved, a
 * kept name it backs now goes into `plan.work.backed`, so its line can be sent again
 * (pli_9b55c606); otherwise the kept names are an earlier turn's, and back nothing of this one.
 * What the end reached is cleared, since the turn's names were judged already and a later turn's
 * must not count it.
 */
export function withHeldEnd(
  move: WorkMove,
  ledger: WorkLedger,
  input: Omit<NamedInTurn, "named" | "since">,
  namesSaved = true,
): WorkMove {
  if (!move.ok) return move;
  const { agent } = input;
  const key = partyKey(agent);
  const after = foldWorkLedger(move.events, ledger);
  const reached = after.reached.get(key);
  if (reached === undefined) return move;
  const called = new Set(reached.map(({ agentId }) => agentId));
  const kept = ledger.unbacked.get(key) ?? [];
  const named = kept.filter((agentId) => !called.has(agentId));
  const payload = {
    agentId: agent.agentId,
    workspaceId: agent.workspaceId,
    named,
    itemId: input.itemId,
    providerSessionDigest: input.providerSessionDigest,
  };
  const backed = namesSaved ? namedBacked(after, { ...input, named: kept, since: null }) : [];
  return {
    ...move,
    events: [...move.events, ...backed, { type: "plan.work.unbacked", payload }],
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
