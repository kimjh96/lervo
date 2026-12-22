// What the work records say of a conversation (ADR-0700): whether its work is finished, and where
// its records go when it or an agent of it is removed. The rules of a move are the ledger's own.
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  foldWorkLedger,
  openRecords,
  partyKey,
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
 * A record the owner stopped keeps it, since only the owner's word ends a stop, and so does a question
 * that waits for the owner's answer: once the conversation is gone, no answer reaches its agent.
 */
export function conversationWorkFinished(ledger: WorkLedger, workspaceId: string): boolean {
  // Every move asks this of each sub-conversation, so it reads the open records and the records
  // worked in the conversation, never every record made (ADR-0826).
  for (const record of openRecords(ledger)) {
    if (!partiesOf(record).some((party) => inConversation(party, workspaceId))) continue;
    // A question waits for the owner's answer while it has no result (`waitsForOwnerAnswer`).
    const asks = record.question && record.result === null;
    if (record.with.kind === "owner" && record.stopped === null && !asks) continue;
    return false;
  }
  return workedIn(ledger, workspaceId).length > 0;
}

/** Whether an open record names anyone in the conversation, whoever must move it. */
export function conversationHoldsWork(ledger: WorkLedger, workspaceId: string): boolean {
  for (const record of openRecords(ledger))
    if (partiesOf(record).some((party) => inConversation(party, workspaceId))) return true;
  return false;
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
 * what a removed party would have inherited goes on from it in the same move.
 */
export function retireParties(
  ledger: WorkLedger,
  parties: readonly { readonly party: WorkAgent; readonly lead: WorkAgent }[],
): WorkMove {
  const events: WorkLedgerEvent[] = [];
  let current = ledger;
  for (const input of parties) {
    const move = retireParty(current, input);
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
