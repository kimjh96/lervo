import {
  OWNER,
  partiesAbove,
  partyKey,
  sameParty,
  waitingFor,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
} from "./work-record.js";
import { callWaiting, moveUp, WorkDraft, type WorkMove } from "./work-record-draft.js";

/** ADR-0700: what the owner's message, a turn's end, and a party that is gone do to records. */
export type WorkTurnEnding =
  | { readonly kind: "normal" | "failed" | "interrupted" | "cut_off" }
  /** The owner pressed stop. */
  | { readonly kind: "stopped" }
  /** The provider's usage limit; `until` is the reset time it named, if it named one. */
  | { readonly kind: "limited"; readonly until: string | null };

export interface WorkTurnEnd {
  readonly agent: WorkAgent;
  /** The record the turn was for. */
  readonly itemId: string;
  /** The results the turn was shown, at the revision it was shown. */
  readonly shown: readonly { readonly itemId: string; readonly revision: number }[];
  readonly ending: WorkTurnEnding;
  /** The agent made a commit of its own that changes files, not a merge. */
  readonly changedFiles: boolean;
}

/** The owner's message starts a record, or joins the one open in that conversation (rule 1). */
export function ownerWrote(
  ledger: WorkLedger,
  input: {
    readonly agent: WorkAgent;
    readonly itemId: string;
    readonly title: string;
    /**
     * The message starts a turn of its own. One that reaches a turn running for another record does
     * not: that turn's end judges the other record, so this one's call is still to come.
     */
    readonly startsTurn: boolean;
    readonly now: string;
  },
): WorkMove {
  const draft = new WorkDraft(ledger);
  const { agentId, workspaceId } = input.agent;
  if (ledger.holds.has(partyKey(input.agent)))
    draft.add({
      type: "plan.work.held",
      payload: { agentId, workspaceId, reason: null, until: null },
    });
  const asNew = { again: false, asked: false, handed: false, sentBack: null, question: false };
  const records = [...ledger.records.values()].filter(
    (item) => item.state === "open" && sameParty(item.worker, input.agent),
  );
  const root = records.find((item) => item.requester.kind === "owner");
  if (root === undefined)
    draft.create({
      ...asNew,
      itemId: input.itemId,
      title: input.title,
      doneWhen: "The owner's message is answered and what it asks for is done.",
      requester: OWNER,
      worker: input.agent,
      with: input.agent,
      parentId: null,
      after: [],
      state: "open",
      result: null,
      problem: false,
      createdAt: input.now,
    });
  else draft.change(root.itemId, "added", { ...asNew, with: input.agent }, true);
  for (const item of records)
    if (item !== root && item.with.kind === "owner")
      draft.change(item.itemId, "answered", { ...asNew, with: input.agent }, true);
  const itemId = root?.itemId ?? input.itemId;
  if (input.startsTurn) {
    const { revision } = draft.ledger.records.get(itemId)!;
    draft.add({ type: "plan.work.called", payload: { itemId, revision } });
  }
  return draft.move(itemId);
}

/** Closes the results a normally ended turn was shown and did not send back. */
function accept(draft: WorkDraft, end: WorkTurnEnd): void {
  const own = { itemId: end.itemId, revision: draft.ledger.called.get(end.itemId) ?? 0 };
  for (const { itemId, revision } of [...end.shown, own]) {
    const item = draft.ledger.records.get(itemId);
    if (item?.state !== "open" || item.result === null || item.revision !== revision) continue;
    if (!sameParty(item.with, end.agent)) continue;
    callWaiting(draft, draft.change(itemId, "closed", { state: "done" }), end);
  }
}

function hold(draft: WorkDraft, end: WorkTurnEnd): boolean {
  const { ending, agent } = end;
  if (ending.kind !== "stopped" && ending.kind !== "limited") return false;
  draft.add({
    type: "plan.work.held",
    payload: {
      agentId: agent.agentId,
      workspaceId: agent.workspaceId,
      reason: ending.kind,
      until: ending.kind === "limited" ? ending.until : null,
    },
  });
  const record = draft.ledger.records.get(end.itemId);
  if (record?.state === "open" && sameParty(record.with, agent))
    draft.change(record.itemId, ending.kind, {}, true);
  return true;
}

/** A turn ended: results it accepted close, and work it did not move follows rule 2. */
export function endWorkTurn(ledger: WorkLedger, end: WorkTurnEnd): WorkMove {
  const draft = new WorkDraft(ledger);
  if (hold(draft, end)) return draft.move(end.itemId);
  const normal = end.ending.kind === "normal";
  if (normal) accept(draft, end);
  let record = draft.ledger.records.get(end.itemId);
  if (record?.state !== "open" || !sameParty(record.with, end.agent)) return draft.move(end.itemId);
  const byWorker = sameParty(record.worker, end.agent);
  const brought = end.changedFiles && byWorker;
  if (record.problem) record = draft.change(record.itemId, "ready", { problem: false });
  if (brought && (record.again || record.asked || record.handed))
    record = draft.change(record.itemId, "ready", { again: false, asked: false, handed: false });
  if (byWorker && waitingFor(draft.ledger, record).length > 0) return draft.move(end.itemId);
  // Something came in while the turn ran, and its call is still to be delivered.
  if (record.callRevision > (draft.ledger.called.get(record.itemId) ?? 0))
    return draft.move(end.itemId);
  if (!record.again && (byWorker || !normal))
    draft.change(record.itemId, "again", { again: !brought }, true);
  else moveUp(draft, record, end.agent);
  return draft.move(end.itemId);
}

/** A conversation was removed or an agent retired: its records move in the same write. */
export function partyGone(
  ledger: WorkLedger,
  input: { readonly party: WorkAgent; readonly lead: WorkAgent },
): WorkMove {
  const draft = new WorkDraft(ledger);
  const heir: WorkParty = sameParty(input.party, input.lead) ? OWNER : input.lead;
  const records = [...ledger.records.values()].filter((item) => item.state === "open");
  for (const item of records) {
    if (!sameParty(item.requester, input.party)) continue;
    const held = sameParty(item.with, input.party);
    draft.change(
      item.itemId,
      "gone",
      { requester: heir, with: held ? heir : item.with },
      held && heir.kind === "agent",
    );
  }
  for (const { itemId } of records) {
    const item = draft.ledger.records.get(itemId)!;
    if (!sameParty(item.with, input.party)) continue;
    const to =
      partiesAbove(draft.ledger, item).find((party) => !sameParty(party, input.party)) ?? OWNER;
    draft.change(itemId, "gone", { with: to, again: false, question: false }, to.kind === "agent");
  }
  return draft.move(input.party.workspaceId);
}
