import { unapprovedBy } from "./work-record-approval.js";
import {
  callWaiting,
  FRESH,
  moveUp,
  refuseWork,
  WorkDraft,
  type WorkMove,
} from "./work-record-draft.js";
import {
  childrenOf,
  inParties,
  OWNER,
  partiesAbove,
  partyGone,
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
    /** The record this work reviews; its verdict holds for that record and no other. */
    readonly reviews?: string | null;
    readonly now: string;
  },
): WorkMove {
  if (partyGone(ledger, input.to)) return refuseWork("work_worker_gone", null);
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
  // Who stands above is known only from the record a turn is for.
  if (parent === undefined) return refuseWork("work_no_turn", null);
  // Work under a record that has its result would run where nobody waits for it.
  if (workEnded(parent)) return refuseWork("work_ended", parent.itemId);
  const toSelf = sameParty(input.by, input.to);
  if (!toSelf && above(ledger, parent).some((party) => sameAgent(party, input.to)))
    return refuseWork("work_upward", parent.itemId);
  const reviewed = input.reviews == null ? null : open(ledger, input.reviews);
  if (reviewed !== null) {
    if (refused(reviewed)) return reviewed;
    if (sameAgent(reviewed.worker, input.to)) return refuseWork("work_own_review", reviewed.itemId);
  }
  // A review is waited for where the work it reviews was assigned, too.
  const waits = [parent.itemId, ...(reviewed?.parentId == null ? [] : [reviewed.parentId])];
  for (const itemId of input.after) {
    if (!ledger.records.has(itemId)) return refuseWork("work_unknown", itemId);
    for (const from of waits) {
      const circle = workCircle(ledger, from, itemId);
      if (circle !== null) return refuseWork("work_circle", itemId, circle);
    }
  }
  const draft = new WorkDraft(ledger, input.by);
  draft.create({
    itemId: input.itemId,
    title: input.title,
    doneWhen: input.doneWhen,
    requester: input.by,
    worker: input.to,
    with: input.to,
    parentId: parent.itemId,
    after: input.after,
    state: "open",
    result: null,
    ...FRESH,
    question: false,
    urgent: false,
    stopped: null,
    reviews: input.reviews ?? null,
    verdicts: [],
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
  if (partyGone(ledger, input.to)) return refuseWork("work_worker_gone", record.itemId);
  if (sameParty(record.worker, input.to)) return refuseWork("work_same_worker", record.itemId);
  if (record.stopped !== null) return refuseWork("work_stopped", record.itemId);
  const reviewed = record.reviews === null ? undefined : ledger.records.get(record.reviews);
  if (reviewed !== undefined && sameAgent(reviewed.worker, input.to))
    return refuseWork("work_own_review", record.itemId);
  const byWorker = sameParty(record.worker, input.by);
  const byAbove = partiesAbove(ledger, record).some((party) => sameParty(party, input.by));
  if (!byAbove && !(byWorker && sameParty(record.with, input.by)))
    return refuseWork("work_not_yours", record.itemId);
  if (above(ledger, record).some((party) => sameAgent(party, input.to)))
    return refuseWork("work_upward", record.itemId);
  const draft = new WorkDraft(ledger, input.by);
  const before = input.changedFiles === true ? [] : record.handedBy;
  if (byWorker ? before.length > 0 : inParties(before, input.by)) {
    moveUp(draft, record, record.with);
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
      handedBy: [...before, input.by],
    },
    true,
  );
  return draft.move(record.itemId);
}

export function finishWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    readonly turnItemId: string | null;
    readonly result: WorkResult;
    readonly now: string;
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
  const results = childrenOf(ledger, record.itemId).filter(
    (item) => item.state === "open" && sameParty(item.with, input.by),
  );
  const unapproved = results.filter(
    (item) => unapprovedBy(ledger, item, item.result?.commit ?? null).length > 0,
  );
  if (unapproved.length > 0)
    return refuseWork(
      "work_not_approved",
      record.itemId,
      unapproved.map(({ itemId }) => itemId),
    );
  const closes = record.requester.kind === "owner" || sameParty(record.requester, record.worker);
  const reviews = closes ? unapprovedBy(ledger, record, input.result.commit) : [];
  if (reviews.length > 0) return refuseWork("work_not_approved", record.itemId, reviews);
  const draft = new WorkDraft(ledger, input.by);
  for (const { itemId } of results) draft.change(itemId, "closed", { state: "done" });
  const turn = { itemId: input.turnItemId, agent: input.by };
  const { verdict, commit } = input.result;
  const said = verdict === null ? [] : [{ by: input.by, verdict, commit, at: input.now }];
  const fields = {
    result: input.result,
    verdicts: [...record.verdicts, ...said],
    again: false,
    urgent: false,
    question: false,
  };
  if (closes) {
    const ended = draft.change(record.itemId, "closed", { ...fields, state: "done" });
    callWaiting(draft, ended, turn);
    return draft.move(record.itemId);
  }
  const reported = draft.change(record.itemId, "done", { ...fields, with: record.requester });
  callWaiting(draft, reported, turn, input.result.verdict === "problem");
  return draft.move(record.itemId);
}

function notAskedFrom(
  parties: readonly WorkParty[],
  before: readonly WorkParty[],
  asked: WorkParty,
): WorkParty | undefined {
  const from = parties.findIndex((party) => sameParty(party, asked));
  return parties.find((party, at) => at >= from && !inParties(before, party));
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
  // Asking again with nothing new goes to the first above who was not asked yet.
  const before = input.changedFiles === true ? [] : record.askedOf;
  const to = before.length === 0 ? asked : (notAskedFrom(parties, before, asked) ?? OWNER);
  const draft = new WorkDraft(ledger, input.by);
  draft.change(
    record.itemId,
    "asked",
    { with: to, question: true, askedOf: [...before, to], again: false },
    to.kind === "agent",
  );
  return draft.move(record.itemId);
}

/**
 * Gives a record that waits for the owner back, in the turn the owner's message started: to the
 * agent whose move it was when the owner stopped it, and otherwise to its worker or, with a result,
 * its requester. The worker may take its own work up again as well.
 */
function ownerAnswered(
  ledger: WorkLedger,
  record: WorkRecord,
  input: { readonly by: WorkAgent; readonly turnItemId?: string | null },
): WorkMove | null {
  const turn = input.turnItemId == null ? undefined : ledger.records.get(input.turnItemId);
  const ownerTurn =
    turn?.requester.kind === "owner" &&
    sameParty(turn.worker, input.by) &&
    turn.state === "open" &&
    turn.itemId !== record.itemId;
  if (!ownerTurn) return null;
  const draft = new WorkDraft(ledger, input.by);
  if (record.stopped !== null && sameParty(record.stopped, input.by)) {
    draft.change(record.itemId, "answered", { with: input.by, stopped: null }, true);
    return draft.move(record.itemId);
  }
  const to = record.result === null ? record.worker : record.requester;
  if (!sameParty(to, input.by)) return null;
  draft.change(
    record.itemId,
    "answered",
    { ...FRESH, with: to, question: false, stopped: null },
    true,
  );
  return draft.move(record.itemId);
}

/** Answers a question, or sends a result or stopped work back to its worker. */
export function returnWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    /** The record the turn is for. */
    readonly turnItemId?: string | null;
    /** A commit that is new since the record was last sent back. */
    readonly commit?: string | null;
  },
): WorkMove {
  const record = open(ledger, input.itemId);
  if (refused(record)) return record;
  if (record.with.kind === "owner") {
    const answered = ownerAnswered(ledger, record, input);
    if (answered !== null) return answered;
  }
  const fromOwner =
    record.with.kind === "owner" &&
    record.stopped === null &&
    inParties(partiesAbove(ledger, record), input.by);
  if (sameParty(record.worker, input.by) || !(fromOwner || sameParty(record.with, input.by)))
    return refuseWork("work_not_yours", record.itemId);
  if (partyGone(ledger, record.worker)) return refuseWork("work_worker_gone", record.itemId);
  const draft = new WorkDraft(ledger, input.by);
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
  const isNew = record.sentBack === null || (commit !== null && commit !== record.sentBack.commit);
  const before = isNew ? [] : record.sentBack!.by;
  if (inParties(before, input.by)) moveUp(draft, record, record.with);
  else
    draft.change(
      record.itemId,
      "returned",
      {
        with: record.worker,
        result: null,
        again: false,
        sentBack: { commit: commit ?? record.sentBack?.commit ?? null, by: [...before, input.by] },
      },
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
  const draft = new WorkDraft(ledger, input.by);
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
