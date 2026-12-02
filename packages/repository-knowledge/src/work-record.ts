import { PLAN_ITEM_ID } from "./plan-ledger.js";

/**
 * ADR-0700: one record for one piece of work. A change to a record calls an agent; text never does.
 * This module holds the record, its fold, and the reads every move needs. It decides nothing.
 */
export interface WorkAgent {
  readonly kind: "agent";
  readonly agentId: string;
  /** The conversation that does the work, so two conversations of one agent never both do it. */
  readonly workspaceId: string;
}
export type WorkParty = WorkAgent | { readonly kind: "owner" };
export const OWNER: WorkParty = Object.freeze({ kind: "owner" });

export type WorkVerdict = "approve" | "problem";

export interface WorkResult {
  readonly commit: string | null;
  readonly branch: string | null;
  readonly verdict: WorkVerdict | null;
  /** Finds the final message in its transcript; the record holds no text. */
  readonly messageDigest: string | null;
}

/** `aside` ends the work but leaves the plan item open, with no worker. */
export type WorkState = "open" | "done" | "cancelled" | "aside";

export interface WorkRecord {
  readonly itemId: string;
  /** One more than the change before it; a change from an older copy never applies. */
  readonly revision: number;
  readonly title: string;
  readonly doneWhen: string;
  readonly requester: WorkParty;
  readonly worker: WorkAgent;
  /** Whose move it is. */
  readonly with: WorkParty;
  /** The record the requester was working on when it assigned this one. */
  readonly parentId: string | null;
  /** Records that must end first, beside the work assigned under this one. */
  readonly after: readonly string[];
  readonly state: WorkState;
  readonly result: WorkResult | null;
  /** The worker was given the record once more and has brought nothing new since. */
  readonly again: boolean;
  /** The worker asked, or handed the record over, and nothing new came since. */
  readonly asked: boolean;
  readonly handed: boolean;
  /** The record was sent back, with the commit that was new then, if any. */
  readonly sentBack: { readonly commit: string | null } | null;
  /** A question waits for its answer. */
  readonly question: boolean;
  /** Work under it found a problem: its worker is called although other work is still open. */
  readonly problem: boolean;
  /** The latest revision that calls whoever has the move. */
  readonly callRevision: number;
  readonly createdAt: string;
}

export type WorkCause =
  | "assigned"
  | "added"
  | "done"
  | "asked"
  | "answered"
  | "returned"
  | "again"
  | "up"
  | "ready"
  | "problem"
  | "stopped"
  | "limited"
  | "dropped"
  | "handed"
  | "gone"
  | "closed";

export interface WorkChange {
  readonly record: WorkRecord;
  readonly cause: WorkCause;
}

/** Why an agent's conversation starts nothing: the owner stopped it, or a usage limit is reached. */
export interface WorkHold {
  readonly agentId: string;
  readonly workspaceId: string;
  readonly reason: "stopped" | "limited";
  /** The reset time the provider named, for `limited` only; null when it named none. */
  readonly until: string | null;
}

export type WorkLedgerEvent =
  | { readonly type: "plan.work.changed"; readonly payload: WorkChange }
  | {
      readonly type: "plan.work.called";
      readonly payload: { readonly itemId: string; readonly revision: number };
    }
  | {
      readonly type: "plan.work.held";
      readonly payload: {
        readonly agentId: string;
        readonly workspaceId: string;
        readonly reason: WorkHold["reason"] | null;
        readonly until: string | null;
      };
    };

export interface WorkLedger {
  readonly records: ReadonlyMap<string, WorkRecord>;
  /** The latest revision of each record that reached its session. */
  readonly called: ReadonlyMap<string, number>;
  readonly holds: ReadonlyMap<string, WorkHold>;
}

export const EMPTY_WORK_LEDGER: WorkLedger = Object.freeze({
  records: new Map(),
  called: new Map(),
  holds: new Map(),
});

export function partyKey(party: WorkParty): string {
  return party.kind === "owner" ? "owner" : `${party.agentId}\0${party.workspaceId}`;
}

export function sameParty(left: WorkParty, right: WorkParty): boolean {
  return partyKey(left) === partyKey(right);
}

export function sameAgent(left: WorkParty, right: WorkParty): boolean {
  return left.kind === "agent" && right.kind === "agent" && left.agentId === right.agentId;
}

/**
 * Applies events in order. A change that is not exactly the next revision of its record was made
 * from an old copy and never applies, and nothing changes a record that has ended.
 */
export function foldWorkLedger(
  events: Iterable<WorkLedgerEvent>,
  base: WorkLedger = EMPTY_WORK_LEDGER,
): WorkLedger {
  const records = new Map(base.records);
  const called = new Map(base.called);
  const holds = new Map(base.holds);
  for (const event of events) {
    if (event.type === "plan.work.held") {
      const { agentId, workspaceId, reason, until } = event.payload;
      const key = partyKey({ kind: "agent", agentId, workspaceId });
      if (reason === null) holds.delete(key);
      else holds.set(key, { agentId, workspaceId, reason, until });
      continue;
    }
    if (event.type === "plan.work.called") {
      const { itemId, revision } = event.payload;
      if (revision > (called.get(itemId) ?? 0)) called.set(itemId, revision);
      continue;
    }
    const { record } = event.payload;
    const current = records.get(record.itemId);
    if (!PLAN_ITEM_ID.test(record.itemId) || record.revision !== (current?.revision ?? 0) + 1)
      continue;
    if (current !== undefined && current.state !== "open") continue;
    records.set(record.itemId, record);
  }
  return { records, called, holds };
}

/** Whether the work waits no longer: it ended, or its result waits for its requester. */
export function workEnded(record: WorkRecord | undefined): boolean {
  return record === undefined || record.state !== "open" || record.result !== null;
}

/** The records assigned while this one was worked on. */
export function childrenOf(ledger: WorkLedger, itemId: string): WorkRecord[] {
  return [...ledger.records.values()].filter((item) => item.parentId === itemId);
}

/** What the record still waits for: the work under it, and what must end first. */
export function waitingFor(ledger: WorkLedger, record: WorkRecord): WorkRecord[] {
  const first = record.after
    .map((itemId) => ledger.records.get(itemId))
    .filter((item): item is WorkRecord => item !== undefined);
  return [...new Set([...childrenOf(ledger, record.itemId), ...first])].filter(
    (item) => !workEnded(item),
  );
}

/** The record and those above it, nearest first; a broken or circular chain ends. */
export function withAncestors(ledger: WorkLedger, record: WorkRecord): WorkRecord[] {
  const chain: WorkRecord[] = [];
  const seen = new Set<string>();
  for (let next: WorkRecord | undefined = record; next !== undefined;) {
    if (seen.has(next.itemId)) break;
    seen.add(next.itemId);
    chain.push(next);
    next = next.parentId === null ? undefined : ledger.records.get(next.parentId);
  }
  return chain;
}

/** Who stands above the worker of a record, nearest first, and the owner last. */
export function partiesAbove(ledger: WorkLedger, record: WorkRecord): WorkParty[] {
  const above: WorkParty[] = [];
  for (const item of withAncestors(ledger, record)) {
    if (sameParty(item.requester, record.worker)) continue;
    if (!above.some((party) => sameParty(party, item.requester))) above.push(item.requester);
  }
  if (!above.some((party) => party.kind === "owner")) above.push(OWNER);
  return above;
}

/** Whether waiting for `target` would make `from` wait for itself; the circle, or null. */
export function workCircle(
  ledger: WorkLedger,
  from: string,
  target: string,
): readonly string[] | null {
  const path: string[] = [];
  const seen = new Set<string>();
  const visit = (itemId: string): boolean => {
    path.push(itemId);
    if (itemId === from) return true;
    const item = ledger.records.get(itemId);
    if (item !== undefined && !seen.has(itemId)) {
      seen.add(itemId);
      for (const next of waitingFor(ledger, item)) if (visit(next.itemId)) return true;
    }
    path.pop();
    return false;
  };
  return visit(target) ? [from, ...path] : null;
}
