// The work records of one agent in one conversation, as that agent sees them (ADR-0700): what is
// its move, what it waits for, and what it gave away. Nobody else's work is shown to it.
import {
  openReviews,
  sameParty,
  waitingFor,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

export interface OwnWork {
  /** Its move now. */
  readonly move: readonly WorkRecord[];
  /** Its own work, which waits for other work or for another's answer. */
  readonly waits: readonly WorkRecord[];
  /** Work it gave to others, who have the move. */
  readonly given: readonly WorkRecord[];
}

function waits(ledger: WorkLedger, record: WorkRecord): boolean {
  if (record.urgent) return false;
  return record.result === null
    ? sameParty(record.with, record.worker) && waitingFor(ledger, record).length > 0
    : openReviews(ledger, record.itemId).length > 0;
}

/** The agent's open records, oldest first. */
export function ownWork(ledger: WorkLedger, agent: WorkAgent): OwnWork {
  const open = [...ledger.records.values()]
    .filter(({ state }) => state === "open")
    .sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.itemId.localeCompare(right.itemId),
    );
  const withAgent = open.filter((record) => sameParty(record.with, agent));
  const move = withAgent.filter((record) => !waits(ledger, record));
  const own = open.filter((record) => sameParty(record.worker, agent));
  return {
    move,
    waits: [...new Set([...withAgent, ...own])].filter((record) => !move.includes(record)),
    given: open.filter(
      (record) =>
        sameParty(record.requester, agent) &&
        !sameParty(record.worker, agent) &&
        !sameParty(record.with, agent),
    ),
  };
}

/** What the agent does with a record that is its move. */
export function moveHint(record: WorkRecord): string {
  if (record.result !== null) return "a result to take or send back";
  if (record.question) return "a question to answer";
  return sameParty(record.with, record.worker) ? "yours to do" : "stopped, yours to decide";
}
