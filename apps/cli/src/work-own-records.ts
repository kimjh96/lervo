// The work records of one agent in one conversation, as that agent sees them (ADR-0700). Nobody
// else's work is shown to it.
import {
  heldWait,
  openReviews,
  sameParty,
  waitingFor,
  workOf,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

export interface OwnWork {
  /** Its move now. */
  readonly move: readonly WorkRecord[];
  /** Its own work, which waits for other work or for another's answer. */
  readonly waits: readonly WorkRecord[];
  /** What waits for the owner that it may take up again when the owner answers. */
  readonly forOwner: readonly WorkRecord[];
  /** Work it gave to others, who have the move. */
  readonly given: readonly WorkRecord[];
  /** By record: the pull request whose checks it waits on (pli_7a000996). Numbers only. */
  readonly checks: Readonly<Record<string, number>>;
}

function waits(ledger: WorkLedger, record: WorkRecord): boolean {
  if (heldWait(ledger, record.itemId) !== null) return true;
  if (record.urgent) return false;
  return record.result === null
    ? sameParty(record.with, record.worker) && waitingFor(ledger, record).length > 0
    : openReviews(ledger, record.itemId).length > 0;
}

/** The agent's open records, oldest first. */
export function ownWork(ledger: WorkLedger, agent: WorkAgent): OwnWork {
  const { mine, waitingForOwner } = workOf(ledger, agent);
  const move = mine.filter((record) => !waits(ledger, record));
  const open = [...ledger.records.values()].filter(({ state }) => state === "open");
  const oldest = (records: readonly WorkRecord[]) =>
    [...records].sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.itemId.localeCompare(right.itemId),
    );
  const withOther = open.filter(
    (record) =>
      record.with.kind === "agent" &&
      sameParty(record.worker, agent) &&
      !sameParty(record.with, agent),
  );
  const checks: Record<string, number> = {};
  for (const { itemId } of mine) {
    const wait = heldWait(ledger, itemId);
    if (wait !== null) checks[itemId] = wait.pullRequest;
  }
  return {
    checks,
    move: oldest(move),
    waits: oldest([...mine.filter((record) => !move.includes(record)), ...withOther]),
    forOwner: oldest(waitingForOwner),
    given: oldest(
      open.filter(
        (record) =>
          sameParty(record.requester, agent) &&
          !sameParty(record.worker, agent) &&
          !sameParty(record.with, agent) &&
          !waitingForOwner.includes(record),
      ),
    ),
  };
}

/** What the agent does with a record that is its move. */
export function moveHint(record: WorkRecord): string {
  if (record.result !== null) return "a result to take or send back";
  if (record.question) return "a question to answer";
  return sameParty(record.with, record.worker) ? "yours to do" : "stopped, yours to decide";
}

/** What a waiting record of this agent waits for. */
export function waitHint(
  record: WorkRecord,
  agent: WorkAgent,
  own: Pick<OwnWork, "checks">,
): string {
  const pullRequest = own.checks[record.itemId];
  if (pullRequest !== undefined) return `waiting for PR #${pullRequest} checks`;
  if (record.with.kind === "agent" && !sameParty(record.with, agent))
    return `with ${record.with.agentId}`;
  return record.result === null ? "waits for work under it" : "its result is under review";
}

/** Why a record waits for the owner. */
export function ownerHint(record: WorkRecord): string {
  if (record.stopped !== null) return "the owner stopped it";
  if (record.question) return "it asks the owner";
  return record.result === null ? "it stopped" : "its result is with the owner";
}
