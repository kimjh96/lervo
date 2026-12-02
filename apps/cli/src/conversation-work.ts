// What the work records say of a conversation (ADR-0700): whether its work is finished, and where
// its records go when it or an agent of it is removed. The rules of a move are the ledger's own.
import { openProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  foldWorkLedger,
  partyKey,
  retireParty,
  type WorkAgent,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkMove,
  type WorkParty,
  type WorkRecord,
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
 * does, asked for, or decides. One that never had a record is not known to be finished.
 */
export function conversationWorkFinished(ledger: WorkLedger, workspaceId: string): boolean {
  let worked = false;
  for (const record of ledger.records.values()) {
    if (inConversation(record.worker, workspaceId)) worked = true;
    if (record.state !== "open") continue;
    if (partiesOf(record).some((party) => inConversation(party, workspaceId))) return false;
  }
  return worked;
}

/** Everyone in the conversation that a record names. */
export function conversationParties(ledger: WorkLedger, workspaceId: string): WorkAgent[] {
  const found = new Map<string, WorkAgent>();
  for (const record of ledger.records.values())
    for (const party of partiesOf(record))
      if (party?.kind === "agent" && party.workspaceId === workspaceId)
        found.set(partyKey(party), party);
  return [...found.values()];
}

/** Every conversation's side of one agent that a record names. */
export function agentParties(ledger: WorkLedger, agentId: string): WorkAgent[] {
  const found = new Map<string, WorkAgent>();
  for (const record of ledger.records.values())
    for (const party of partiesOf(record))
      if (party?.kind === "agent" && party.agentId === agentId) found.set(partyKey(party), party);
  return [...found.values()];
}

/**
 * Removes several parties in one move. Who leads goes first, so nothing is left to a lead that is
 * removed in the same move: its records, and everyone's whose requester is gone, go to the owner.
 */
export function retireParties(
  ledger: WorkLedger,
  parties: readonly { readonly party: WorkAgent; readonly lead: WorkAgent }[],
): WorkMove {
  const ordered = [...parties].sort(
    (left, right) =>
      Number(partyKey(left.party) !== partyKey(left.lead)) -
      Number(partyKey(right.party) !== partyKey(right.lead)),
  );
  const events: WorkLedgerEvent[] = [];
  let current = ledger;
  for (const input of ordered) {
    const move = retireParty(current, input);
    if (!move.ok) return move;
    events.push(...move.events);
    current = foldWorkLedger(move.events, current);
  }
  return { ok: true, itemId: ordered[0]?.party.workspaceId ?? "", events };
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
