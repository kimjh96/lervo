// What the work records say of a conversation (ADR-0700): whether its work is finished, and where
// its records go when it or an agent of it is removed. The rules of a move are the ledger's own.
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  continueParty,
  foldWorkLedger,
  openRecords,
  partyGone,
  partyKey,
  restsWithOwner,
  retireParty,
  type WorkAgent,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkMove,
  type WorkParty,
  type WorkRecord,
  unbackedParties,
  workedIn,
} from "@lervo/repository-knowledge";
import {
  moveWork,
  readWorkLedger,
  WorkRecordsInactiveError,
} from "@lervo/repository-knowledge-runtime";

const inConversation = (party: WorkParty | null, workspaceId: string): boolean =>
  party?.kind === "agent" && party.workspaceId === workspaceId;

const partiesOf = (record: WorkRecord): (WorkParty | null)[] => [
  record.worker,
  record.requester,
  record.with,
  record.stopped,
];

/**
 * Whether the conversation's work is finished: it had work, and none is open that anyone in it
 * does, asked for, or decides. One that never had a record is not known to be finished. A record
 * only the owner can move does not keep it (pli_8a906bf8): such records kept finished conversations
 * idle for days. When it closes, the record moves to its requester or the owner's list, still open.
 * A record the owner stopped keeps it, since only the owner's word ends a stop.
 *
 * A question that waits for the owner's answer, and work that waits only for such records, need an
 * agent the answer can reach. With a conversation `above` they go on there with the same agent
 * (ADR-0879), so they do not keep this one; without one, they do.
 */
export function conversationWorkFinished(
  ledger: WorkLedger,
  workspaceId: string,
  above: string | null,
): boolean {
  // Every move asks this of each sub-conversation, so it reads the open records and the records
  // worked in the conversation, never every record made (ADR-0826).
  for (const record of openRecords(ledger)) {
    if (!partiesOf(record).some((party) => inConversation(party, workspaceId))) continue;
    // A question waits for the owner's answer while it has no result (`waitsForOwnerAnswer`).
    const asks = record.question && record.result === null;
    if (record.with.kind === "owner" && record.stopped === null && !asks) continue;
    if (above !== null && goesOnAbove(ledger, record, { workspaceId, above })) continue;
    return false;
  }
  return workedIn(ledger, workspaceId).length > 0;
}

/** Whether the record waits only for the owner, and each agent of it here can go on above. */
function goesOnAbove(
  ledger: WorkLedger,
  record: WorkRecord,
  { workspaceId, above }: { readonly workspaceId: string; readonly above: string },
): boolean {
  return (
    restsWithOwner(ledger, record) &&
    partiesOf(record).every(
      (party) =>
        party?.kind !== "agent" ||
        party.workspaceId !== workspaceId ||
        !partyGone(ledger, { ...party, workspaceId: above }),
    )
  );
}

/** The open records that name anyone in the conversation, whoever must move them. */
export function conversationOpenWork(ledger: WorkLedger, workspaceId: string): WorkRecord[] {
  return openRecords(ledger).filter((record) =>
    partiesOf(record).some((party) => inConversation(party, workspaceId)),
  );
}

/** Whether an open record names anyone in the conversation, whoever must move it. */
export function conversationHoldsWork(ledger: WorkLedger, workspaceId: string): boolean {
  return conversationOpenWork(ledger, workspaceId).length > 0;
}

/**
 * Whether the conversation closed already and its work went on above (ADR-0879): no open record
 * names it, and an agent that worked in it is gone there. A worktree it left is then still a
 * finished conversation's, although no record may name it as its worker's any more. The agents are
 * given, so this never reads every hold there is.
 */
export function conversationWorkWentOn(
  ledger: WorkLedger,
  workspaceId: string,
  agentIds: readonly string[],
): boolean {
  return (
    !conversationHoldsWork(ledger, workspaceId) &&
    agentIds.some((agentId) => partyGone(ledger, { kind: "agent", agentId, workspaceId }))
  );
}

/** Every agent's side of a conversation that a record names or that keeps names that called nobody. */
function partiesWhere(ledger: WorkLedger, keep: (party: WorkAgent) => boolean): WorkAgent[] {
  const found = new Map<string, WorkAgent>();
  const named = [...ledger.records.values()].flatMap(partiesOf);
  for (const party of [...named, ...unbackedParties(ledger)])
    if (party?.kind === "agent" && keep(party)) found.set(partyKey(party), party);
  return [...found.values()];
}

/** Everyone in the conversation that the records name. */
export function conversationParties(ledger: WorkLedger, workspaceId: string): WorkAgent[] {
  return partiesWhere(ledger, (party) => party.workspaceId === workspaceId);
}

/** Every conversation's side of one agent that the records name. */
export function agentParties(ledger: WorkLedger, agentId: string): WorkAgent[] {
  return partiesWhere(ledger, (party) => party.agentId === agentId);
}

/**
 * Removes several parties in one move. Each is judged as the ones before it left the ledger, so
 * what a removed party would have inherited goes on from it in the same move. With a conversation
 * `above`, each party's work goes on with the same agent there (ADR-0879), unless it is gone there.
 */
export function retireParties(
  ledger: WorkLedger,
  parties: readonly { readonly party: WorkAgent; readonly lead: WorkAgent }[],
  above: string | null = null,
): WorkMove {
  const events: WorkLedgerEvent[] = [];
  let current = ledger;
  for (const input of parties) {
    const to = above === null ? null : { ...input.party, workspaceId: above };
    const move =
      to === null || partyGone(current, to)
        ? retireParty(current, input)
        : continueParty(current, { party: input.party, to });
    if (!move.ok) return move;
    events.push(...move.events);
    current = foldWorkLedger(move.events, current);
  }
  return { ok: true, itemId: parties[0]?.party.workspaceId ?? "", events };
}

async function withStorage<T>(root: string, use: (storage: ProjectStorage) => T): Promise<T> {
  const storage = await openProjectStorage(root);
  try {
    return use(storage);
  } finally {
    await storage.close();
  }
}

/** The work records of a repository; what does not read throws, and never counts as none. */
export const readWork = (root: string): Promise<WorkLedger> => withStorage(root, readWorkLedger);

/** Writes `decide` as one move. A repository whose records are not on has none to move. */
export async function moveWorkOf(
  root: string,
  decide: (ledger: WorkLedger) => WorkMove,
  now: Date,
): Promise<void> {
  await withStorage(root, (storage) => {
    try {
      moveWork(storage, decide, { now: now.toISOString() });
    } catch (error) {
      if (!(error instanceof WorkRecordsInactiveError)) throw error;
    }
  });
}
