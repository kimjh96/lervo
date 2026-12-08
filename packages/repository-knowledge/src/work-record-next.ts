/**
 * pli_a0cabb24: an agent names its next steps as records. A step stated only in words leaves
 * nothing to bring the agent back, so at a move, or at the end of a turn that made none, the agent
 * names the records that will: work it holds, or work it gave out whose result comes back to it.
 * No word of its message is read; only the records it names are checked.
 */
import { refuseWork, type WorkMove } from "./work-record-draft.js";
import { reachedInTurn } from "./work-record-names.js";
import {
  foldWorkLedger,
  sameAgent,
  type WorkAgent,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkParty,
  type WorkWait,
} from "./work-record.js";

/** At most this many next steps are named at once. */
export const MAXIMUM_NEXT_STEPS = 16;

/**
 * Whether `itemId` is open and brings `agent` back: it holds it; it works on it with no result yet,
 * so a question it asked comes back to it with the answer (pli_eea252a8); or its result comes back
 * to it as the requester.
 */
export function bringsBack(ledger: WorkLedger, itemId: string, agent: WorkAgent): boolean {
  const record = ledger.records.get(itemId);
  if (record?.state !== "open") return false;
  return (
    sameAgent(record.with, agent) ||
    (sameAgent(record.worker, agent) && record.result === null) ||
    sameAgent(record.requester, agent)
  );
}

export interface NamedNext {
  readonly agent: WorkAgent;
  /** The records named; empty for "none". */
  readonly next: readonly string[];
  /** The record the turn was for, when it is known. */
  readonly itemId: string | null;
  readonly providerSessionDigest: string | null;
}

/** The event that records the named next steps, or the refusal naming the first that fails. */
export function nameNext(ledger: WorkLedger, input: NamedNext): WorkMove {
  const next = [...new Set(input.next)];
  if (next.length > MAXIMUM_NEXT_STEPS) return refuseWork("work_next_too_many", null);
  for (const itemId of next) {
    if (!ledger.records.has(itemId)) return refuseWork("work_unknown", itemId);
    if (!bringsBack(ledger, itemId, input.agent)) return refuseWork("work_next_not_yours", itemId);
  }
  const event: WorkLedgerEvent = {
    type: "plan.work.next",
    payload: {
      agentId: input.agent.agentId,
      workspaceId: input.agent.workspaceId,
      next,
      itemId: input.itemId,
      providerSessionDigest: input.providerSessionDigest,
    },
  };
  return { ok: true, itemId: input.itemId ?? next[0] ?? "", events: [event] };
}

/**
 * Adds the named next steps to a move, judged on the records as the move leaves them, so a record
 * the move itself creates can be named; at the command line, `assign --next new` names it. A
 * refused step refuses the whole move.
 */
export function withNextSteps(move: WorkMove, ledger: WorkLedger, input: NamedNext): WorkMove {
  if (!move.ok) return move;
  const named = nameNext(foldWorkLedger(move.events, ledger), input);
  return named.ok ? { ...move, events: [...move.events, ...named.events] } : named;
}

const handedSince = (wait: WorkWait, since: string, agent: WorkAgent): boolean =>
  wait.on !== null && wait.ended === null && wait.since >= since && sameAgent(wait.agent, agent);

/**
 * The records a turn named as its next steps, for a surface: those the session named since `since`
 * (empty for `none`), else the records of waits the agent handed Lervo since then that still hold;
 * null when it named none.
 */
export function nextStepsOfTurn(
  ledger: WorkLedger,
  providerSessionDigest: string,
  since: string,
  agent: WorkAgent,
): readonly string[] | null {
  const named = ledger.nextNamed.get(providerSessionDigest);
  if (named !== undefined && named.at >= since) return named.next;
  const waits = [...ledger.waits.entries()]
    .filter(([, wait]) => handedSince(wait, since, agent))
    .map(([itemId]) => itemId);
  return waits.length === 0 ? null : waits.slice(0, MAXIMUM_NEXT_STEPS);
}

/**
 * A named step as a conversation shows it: the record, the agent that gave it, the agent that
 * holds it, each null when not an agent, and its title.
 */
export interface ShownNextStep {
  readonly itemId: string;
  readonly requesterId: string | null;
  readonly holderId: string | null;
  readonly title: string;
}

const agentIdOf = (party: WorkParty): string | null =>
  party.kind === "agent" ? party.agentId : null;

/**
 * The named steps as the ledger holds them now, in the order named, so a surface can draw them
 * whole when the turn ends instead of reading each one after it shows. A record the ledger does not
 * know is left out.
 */
export function shownNextSteps(ledger: WorkLedger, next: readonly string[]): ShownNextStep[] {
  return next.flatMap((itemId) => {
    const record = ledger.records.get(itemId);
    if (record === undefined) return [];
    return [
      {
        itemId,
        requesterId: agentIdOf(record.requester),
        holderId: agentIdOf(record.with),
        title: record.title,
      },
    ];
  });
}

/** A named step whose record another agent holds, and the agent that holds it. IDs only. */
export interface UnreachedStep {
  readonly itemId: string;
  readonly agentId: string;
}

/**
 * The records the session named since `since` that another agent holds while no change of the
 * turn reached that agent (pli_42fc216b). Whatever the turn's words ask of that agent, nothing new
 * went to it: a record named as it stood is only its earlier work. A record the turn assigned,
 * asked of, handed, or returned to that agent backs every step it holds. Waits are the agent's own
 * and are never listed.
 */
export function unreachedNextSteps(
  ledger: WorkLedger,
  providerSessionDigest: string,
  since: string,
  agent: WorkAgent,
): UnreachedStep[] {
  const named = ledger.nextNamed.get(providerSessionDigest);
  if (named === undefined || named.at < since) return [];
  const reached = reachedInTurn(ledger, agent, since);
  return named.next.flatMap((itemId) => {
    const holder = ledger.records.get(itemId);
    if (holder?.state !== "open" || holder.with.kind !== "agent") return [];
    if (sameAgent(holder.with, agent) || reached.has(holder.with.agentId)) return [];
    return [{ itemId, agentId: holder.with.agentId }];
  });
}

/**
 * Whether the session named its next steps since `since`, in this ledger. A wait the agent handed
 * Lervo since then that still holds names one too: it brings the agent back by itself (ADR-0730).
 */
export function namedNextSince(
  ledger: WorkLedger,
  providerSessionDigest: string,
  since: string,
  agent?: WorkAgent,
): boolean {
  const named = ledger.nextNamed.get(providerSessionDigest);
  if (named !== undefined && named.at >= since) return true;
  return (
    agent !== undefined &&
    [...ledger.waits.values()].some((wait) => handedSince(wait, since, agent))
  );
}
