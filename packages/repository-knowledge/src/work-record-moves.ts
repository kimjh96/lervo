import {
  callWaiting,
  moveUp,
  oneStepUp,
  refuseWork,
  WorkDraft,
  type WorkMove,
} from "./work-record-draft.js";
import {
  childrenOf,
  partiesAbove,
  sameAgent,
  sameParty,
  waitingFor,
  withAncestors,
  workCircle,
  workEnded,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
  type WorkResult,
} from "./work-record.js";

/** ADR-0700: what an agent does to a record with `lervo work`, decided from one copy of the ledger. */
function open(ledger: WorkLedger, itemId: string): WorkRecord | WorkMove {
  const record = ledger.records.get(itemId);
  if (record === undefined) return refuseWork("work_unknown", itemId);
  return record.state === "open" ? record : refuseWork("work_ended", itemId);
}

const refused = (value: WorkRecord | WorkMove): value is WorkMove => "ok" in value;

/** The agents no new work under `record` may be given to: everyone who asked for what is above. */
function above(ledger: WorkLedger, record: WorkRecord | undefined): WorkParty[] {
  if (record === undefined) return [];
  return withAncestors(ledger, record).flatMap((item, depth) =>
    depth === 0 ? [item.requester] : [item.requester, item.worker],
  );
}

export function assignWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    readonly to: WorkAgent;
    /** The record the assigning turn is for; null outside a turn. */
    readonly turnItemId: string | null;
    readonly title: string;
    readonly doneWhen: string;
    readonly after: readonly string[];
    readonly now: string;
  },
): WorkMove {
  const same = [...ledger.records.values()].find(
    (item) =>
      item.state === "open" &&
      sameParty(item.requester, input.by) &&
      sameParty(item.worker, input.to) &&
      item.title === input.title &&
      item.doneWhen === input.doneWhen,
  );
  if (same !== undefined) return { ok: true, itemId: same.itemId, events: [] };
  const turn = input.turnItemId === null ? undefined : ledger.records.get(input.turnItemId);
  // Whoever decides on another's record assigns under its own, where its results come back.
  const parent =
    turn && withAncestors(ledger, turn).find(({ worker }) => sameParty(worker, input.by));
  // Work under a record that has its result would run where nobody waits for it.
  if (parent !== undefined && workEnded(parent)) return refuseWork("work_ended", parent.itemId);
  const toSelf = sameParty(input.by, input.to);
  if (!toSelf && above(ledger, parent).some((party) => sameAgent(party, input.to)))
    return refuseWork("work_upward", parent!.itemId);
  for (const itemId of input.after) {
    if (!ledger.records.has(itemId)) return refuseWork("work_unknown", itemId);
    const circle = parent === undefined ? null : workCircle(ledger, parent.itemId, itemId);
    if (circle !== null) return refuseWork("work_circle", itemId, circle);
  }
  const draft = new WorkDraft(ledger);
  draft.create({
    itemId: input.itemId,
    title: input.title,
    doneWhen: input.doneWhen,
    requester: input.by,
    worker: input.to,
    with: input.to,
    parentId: parent?.itemId ?? null,
    after: input.after,
    state: "open",
    result: null,
    again: false,
    asked: false,
    handed: false,
    sentBack: null,
    question: false,
    problem: false,
    createdAt: input.now,
  });
  return draft.move(input.itemId);
}

/** Hands the record to another worker. With nothing new since the last hand-over it goes up. */
export function handWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    readonly to: WorkAgent;
    readonly changedFiles?: boolean;
  },
): WorkMove {
  const record = open(ledger, input.itemId);
  if (refused(record)) return record;
  const byWorker = sameParty(record.worker, input.by);
  const byAbove = partiesAbove(ledger, record).some((party) => sameParty(party, input.by));
  if (!byAbove && !(byWorker && sameParty(record.with, input.by)))
    return refuseWork("work_not_yours", record.itemId);
  if (above(ledger, record).some((party) => sameAgent(party, input.to)))
    return refuseWork("work_upward", record.itemId);
  const draft = new WorkDraft(ledger);
  if (byWorker && record.handed && input.changedFiles !== true) {
    moveUp(draft, record, record.worker);
    return draft.move(record.itemId);
  }
  for (const child of childrenOf(ledger, record.itemId)) {
    if (child.state !== "open" || !sameParty(child.requester, record.worker)) continue;
    // Work the old worker gave to itself stays its work; what waits for its decision goes along.
    const decides = sameParty(child.with, record.worker) && !sameParty(child.worker, record.worker);
    draft.change(
      child.itemId,
      "handed",
      { requester: input.to, with: decides ? input.to : child.with },
      decides && child.result === null,
    );
  }
  draft.change(
    record.itemId,
    "handed",
    {
      worker: input.to,
      with: input.to,
      again: false,
      question: false,
      result: null,
      handed: byWorker,
    },
    true,
  );
  return draft.move(record.itemId);
}

/** Every reviewer's latest verdict on a commit must approve exactly this one. */
function notApproved(ledger: WorkLedger, record: WorkRecord, commit: string | null): string[] {
  const latest = new Map<string, WorkRecord>();
  for (const child of childrenOf(ledger, record.itemId))
    if (child.result?.verdict && child.result.commit !== null && child.state !== "cancelled")
      latest.set(child.worker.agentId, child);
  return [...latest.values()]
    .filter(({ result }) => result!.verdict !== "approve" || result!.commit !== commit)
    .map(({ itemId }) => itemId);
}

export function finishWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    readonly turnItemId: string | null;
    readonly result: WorkResult;
  },
): WorkMove {
  const record = open(ledger, input.itemId);
  if (refused(record)) return record;
  if (!sameParty(record.worker, input.by) || !sameParty(record.with, input.by))
    return refuseWork("work_not_yours", record.itemId);
  const waits = waitingFor(ledger, record);
  if (waits.length > 0)
    return refuseWork(
      "work_waits",
      record.itemId,
      waits.map(({ itemId }) => itemId),
    );
  const unapproved = notApproved(ledger, record, input.result.commit);
  if (unapproved.length > 0) return refuseWork("work_not_approved", record.itemId, unapproved);
  const draft = new WorkDraft(ledger);
  for (const child of childrenOf(ledger, record.itemId))
    if (child.state === "open" && sameParty(child.with, input.by))
      draft.change(child.itemId, "closed", { state: "done" });
  const turn = { itemId: input.turnItemId, agent: input.by };
  const fields = { result: input.result, again: false, problem: false, question: false };
  if (record.requester.kind === "owner" || sameParty(record.requester, record.worker)) {
    const ended = draft.change(record.itemId, "closed", { ...fields, state: "done" });
    callWaiting(draft, ended, turn);
    return draft.move(record.itemId);
  }
  const reported = draft.change(record.itemId, "done", { ...fields, with: record.requester });
  callWaiting(draft, reported, turn, input.result.verdict === "problem");
  return draft.move(record.itemId);
}

/** Asks an agent above, or the owner, on the same record. */
export function askWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    readonly to: WorkParty;
    readonly changedFiles?: boolean;
  },
): WorkMove {
  const record = open(ledger, input.itemId);
  if (refused(record)) return record;
  if (!sameParty(record.with, input.by) || record.result !== null)
    return refuseWork("work_not_yours", record.itemId);
  const parties = partiesAbove(ledger, record);
  const asked = parties.find((party) => sameParty(party, input.to) || sameAgent(party, input.to));
  const from = parties.findIndex((party) => sameParty(party, input.by));
  if (asked === undefined || parties.indexOf(asked) <= from)
    return refuseWork("work_not_above", record.itemId);
  const repeated = record.asked && input.changedFiles !== true;
  const to = repeated ? oneStepUp(ledger, record, asked) : asked;
  const draft = new WorkDraft(ledger);
  draft.change(
    record.itemId,
    "asked",
    { with: to, question: true, asked: true, again: false },
    to.kind === "agent",
  );
  return draft.move(record.itemId);
}

/** Answers a question, or sends a result or stopped work back to its worker. */
export function returnWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    /** A commit that is new since the record was last sent back. */
    readonly commit?: string | null;
  },
): WorkMove {
  const record = open(ledger, input.itemId);
  if (refused(record)) return record;
  const fromOwner =
    record.with.kind === "owner" &&
    partiesAbove(ledger, record).some((party) => sameParty(party, input.by));
  if (sameParty(record.worker, input.by) || !(fromOwner || sameParty(record.with, input.by)))
    return refuseWork("work_not_yours", record.itemId);
  const draft = new WorkDraft(ledger);
  if (record.question) {
    draft.change(
      record.itemId,
      "answered",
      { with: record.worker, question: false, again: false },
      true,
    );
    return draft.move(record.itemId);
  }
  const commit = input.commit ?? null;
  const nothingNew =
    record.sentBack !== null && (commit === null || commit === record.sentBack.commit);
  if (nothingNew) moveUp(draft, record, record.with);
  else
    draft.change(
      record.itemId,
      "returned",
      { with: record.worker, result: null, again: false, sentBack: { commit } },
      true,
    );
  return draft.move(record.itemId);
}

/** Cancels the record and what is under it, or puts it aside as a plan item with no worker. */
export function dropWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    readonly aside: boolean;
    readonly turnItemId?: string | null;
  },
): WorkMove {
  const record = open(ledger, input.itemId);
  if (refused(record)) return record;
  const mayDrop = partiesAbove(ledger, record).some((party) => sameParty(party, input.by));
  const own = sameParty(record.worker, input.by) && sameParty(record.requester, input.by);
  if (!mayDrop && !own) return refuseWork("work_not_yours", record.itemId);
  const draft = new WorkDraft(ledger);
  const end = (item: WorkRecord): void => {
    for (const child of childrenOf(draft.ledger, item.itemId))
      if (child.state === "open") end(child);
    const ended = draft.change(item.itemId, "dropped", {
      state: input.aside ? "aside" : "cancelled",
    });
    callWaiting(draft, ended, { itemId: input.turnItemId ?? null, agent: input.by });
  };
  end(record);
  return draft.move(record.itemId);
}
