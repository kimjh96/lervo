import { askingSession, finishingSession, mayGiveResult, wentUp } from "./work-record-asker.js";
import { workCircle } from "./work-record-circle.js";
import { notApproved, unapprovedWords, type WorkLanded } from "./work-record-approval.js";
import { delegateHolds, repeatedMove } from "./work-record-for-owner.js";
import { liftOwnProblem } from "./work-record-lift.js";
import { parentOfNewWork } from "./work-record-parent.js";
import {
  callWaiting,
  FRESH,
  moveUp,
  openWork,
  refused,
  refuseWork,
  stoppedAgent,
  WorkDraft,
  type WorkMove,
} from "./work-record-draft.js";
import {
  OWNER,
  sameAgent,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkParty,
  type WorkRecord,
  type WorkResult,
} from "./work-record.js";
import {
  workEnded,
  childrenOf,
  waitingFor,
  partyGone,
  inParties,
  partiesAbove,
  partiesWaitingAbove,
  oneStepUp,
  receiverAbove,
  openRecords,
} from "./work-record-links.js";

/** ADR-0700: what an agent does to a record with `lervo work`, decided from one copy of the ledger. */
export function assignWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    readonly to: WorkAgent;
    /** The caller's record this work is a step of; without it, see {@link parentOfNewWork}. */
    readonly parentId?: string | null;
    readonly title: string;
    readonly doneWhen: string;
    readonly after: readonly string[];
    /** The record this work reviews; its verdict holds for that record and no other. */
    readonly reviews?: string | null;
    /** The owner's message the work comes from, as the caller names it; unknown without one. */
    readonly origin?: string | null;
    readonly now: string;
  },
): WorkMove {
  if (stoppedAgent(ledger, input.by)) return refuseWork("work_you_are_stopped", null);
  if (partyGone(ledger, input.to)) return refuseWork("work_worker_gone", null);
  // Work goes under a record only as a step of the caller's own work there, never because the
  // caller's turn is for that record; otherwise it is a record of its own.
  const parent = parentOfNewWork(ledger, input);
  if (parent !== null && refused(parent)) return parent;
  const same = openRecords(ledger).find(
    (item) =>
      sameParty(item.requester, input.by) &&
      sameParty(item.worker, input.to) &&
      item.title === input.title &&
      item.doneWhen === input.doneWhen,
  );
  // The same request again is the record already open. Under another parent it is not: a retry
  // that names the parent must not pass on a record that still has the old one.
  if (same !== undefined) {
    if (same.parentId !== (parent?.itemId ?? null))
      return refuseWork("work_open_elsewhere", same.itemId, [same.itemId]);
    // Nor may a retry that names the owner's message pass on a record that names another.
    return (same.origin ?? null) === (input.origin ?? null)
      ? { ok: true, itemId: same.itemId, events: [] }
      : refuseWork("work_open_other_origin", same.itemId, [same.itemId]);
  }
  // Under work someone dropped, nothing goes on. Work an agent gives out after finishing its own
  // still goes under that record, so nobody above it is given work; its result, shown with no
  // open record, comes back to the agent by itself.
  if (
    parent !== null &&
    workEnded(parent) &&
    (parent.result === null || !sameParty(parent.worker, input.by))
  )
    return refuseWork("work_ended", parent.itemId);
  if (parent !== null && !sameParty(input.by, input.to) && receiverAbove(ledger, parent, input))
    return refuseWork("work_upward", parent.itemId);
  const reviewed = input.reviews == null ? null : openWork(ledger, input.reviews);
  if (reviewed !== null) {
    if (refused(reviewed)) return reviewed;
    if (sameAgent(reviewed.worker, input.to)) return refuseWork("work_own_review", reviewed.itemId);
  }
  // A review is waited for where the work it reviews was assigned, too.
  const waits = [
    ...(parent === null ? [] : [parent.itemId]),
    ...(reviewed?.parentId == null ? [] : [reviewed.parentId]),
  ];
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
    // ADR-0993: only what the caller named; a record near the work may come from another message.
    ...(input.origin == null ? {} : { origin: input.origin }),
    parentId: parent?.itemId ?? null,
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
    /** The caller is the owner's delegate (ADR-0765). */
    readonly ownerDelegate?: boolean;
  },
): WorkMove {
  const record = openWork(ledger, input.itemId);
  if (refused(record)) return record;
  if (stoppedAgent(ledger, input.by)) return refuseWork("work_you_are_stopped", record.itemId);
  if (partyGone(ledger, input.to)) return refuseWork("work_worker_gone", record.itemId);
  if (sameParty(record.worker, input.to)) return refuseWork("work_same_worker", record.itemId);
  if (record.stopped !== null)
    return refuseWork(
      partyGone(ledger, record.stopped) ? "work_stopped_gone" : "work_stopped",
      record.itemId,
    );
  const reviewed = record.reviews === null ? undefined : ledger.records.get(record.reviews);
  if (reviewed !== undefined && sameAgent(reviewed.worker, input.to))
    return refuseWork("work_own_review", record.itemId);
  const byWorker = sameParty(record.worker, input.by);
  // ADR-0771: the delegate hands what the owner holds on for the owner, as an agent above does.
  const byAbove =
    (delegateHolds(record, input.ownerDelegate) && !sameAgent(record.worker, input.by)) ||
    partiesAbove(ledger, record).some((party) => sameParty(party, input.by));
  if (!byAbove && !(byWorker && sameParty(record.with, input.by)))
    return refuseWork("work_not_yours", record.itemId);
  if (receiverAbove(ledger, record, input)) return refuseWork("work_upward", record.itemId);
  const draft = new WorkDraft(ledger, input.by);
  const before = input.changedFiles === true ? [] : record.handedBy;
  const repeat = byWorker ? before.length > 0 : inParties(before, input.by);
  const move = repeat ? repeatedMove(record, input.ownerDelegate) : "on";
  if (move === "refused") return refuseWork("work_with_owner", record.itemId);
  if (move === "up") {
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
      handedBy: inParties(before, input.by) ? before : [...before, input.by],
    },
    true,
  );
  return draft.move(record.itemId);
}

/**
 * A result held by its requester, or by whoever rule 2 sent it up to, which that holder may accept.
 * Lervo offers it to the holder as a result to take, so taking it is never refused as not its move
 * (pli_78fbc400). The CLI asks it too, so a refusal names the merges of the commit this rule judges
 * (pli_9b0f6c60). A result the owner holds is taken by an agent above for the owner, as such an
 * agent already sends one back for the owner; the owner is never left to close it (pli_dbac1f34).
 * The owner's delegate takes it too, though no record links it (ADR-0765). A worker never takes its
 * own result, the delegate included.
 */
export function heldResult(
  ledger: WorkLedger,
  record: WorkRecord,
  by: WorkAgent,
  ownerDelegate?: boolean,
): boolean {
  if (record.result === null || sameParty(record.worker, by)) return false;
  // The delegate's own result stays its own in every session of it (ADR-0765).
  if (delegateHolds(record, ownerDelegate)) return !sameAgent(record.worker, by);
  const forOwner = record.with.kind === "owner" && record.stopped === null;
  if (!forOwner && !sameParty(record.with, by)) return false;
  return sameParty(record.requester, by) || inParties(partiesAbove(ledger, record), by);
}

/**
 * The requester accepts the result it holds now, as the end of its turn would: `lervo work done`
 * on it. Without this a requester could only leave it, and one that ran `done` and then `return`
 * sent back a result it meant to take. Reviews must approve the commit first, as at a turn's end.
 *
 * ADR-0771: a result that names no commit is taken on the commit a review approved, once the
 * project's main branch holds it. A worker that gave its result before its review approved a fix
 * left none to match, so no approval ever covered it and nobody could take it (pli_86a2d925).
 */
function acceptResult(
  ledger: WorkLedger,
  record: WorkRecord,
  input: {
    readonly by: WorkAgent;
    readonly turnItemId: string | null;
    readonly result: WorkResult;
    readonly landed?: WorkLanded;
    readonly onMain?: boolean;
  },
): WorkMove {
  const given = record.result!;
  const named = input.result.commit;
  // Taking says nothing more: a `--problem` meant to send it back, or a commit beside the one the
  // result names, is refused rather than read as acceptance; `lervo work return` sends it back.
  if (input.result.verdict !== null || (named !== null && given.commit !== null))
    return refuseWork("work_take_has_no_verdict", record.itemId);
  if (named !== null && input.onMain !== true)
    return refuseWork("work_take_off_main", record.itemId);
  const holding = unapprovedWords(ledger, record, given.commit ?? named, input.landed);
  if (holding.length > 0) return notApproved(record, holding);
  const draft = new WorkDraft(ledger, input.by);
  const taken =
    named === null ? {} : { result: { ...given, commit: named, branch: input.result.branch } };
  const closed = draft.change(record.itemId, "closed", { ...taken, state: "done" });
  callWaiting(draft, closed, { itemId: input.turnItemId, agent: input.by }, "taken");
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
    /** What the merge commits of this result and the results under it landed, as Git says. */
    readonly landed?: WorkLanded;
    /** The caller is the owner's delegate (ADR-0765). */
    readonly ownerDelegate?: boolean;
    /** Git says the project's main branch holds `result.commit` (ADR-0771 decisions 1 and 3). */
    readonly onMain?: boolean;
  },
): WorkMove {
  const lifted = liftOwnProblem(ledger, input);
  if (lifted !== null) return lifted;
  const record = openWork(ledger, input.itemId);
  if (refused(record)) return record;
  if (stoppedAgent(ledger, input.by)) return refuseWork("work_you_are_stopped", record.itemId);
  if (heldResult(ledger, record, input.by, input.ownerDelegate))
    return acceptResult(ledger, record, input);
  // pli_293d7c2c: a worker that asked the owner may end the work without the answer.
  // pli_77e9d35f: an agent gives the result of its own work from any of its sessions.
  const as = finishingSession(record, askingSession(record, input.by));
  if (stoppedAgent(ledger, as)) return refuseWork("work_you_are_stopped", record.itemId);
  // pli_bd589fe0: a worker may still finish work that rule 2 sent up.
  if (!mayGiveResult(record, as)) return refuseWork("work_not_yours", record.itemId);
  // A review says nothing by ending: only its verdict does.
  if (record.reviews !== null && input.result.verdict === null)
    return refuseWork("work_verdict_needed", record.itemId);
  const waits = waitingFor(ledger, record);
  if (waits.length > 0)
    return refuseWork(
      "work_waits",
      record.itemId,
      waits.map(({ itemId }) => itemId),
    );
  const results = childrenOf(ledger, record.itemId).filter(
    (item) => item.state === "open" && sameParty(item.with, as),
  );
  const unapproved = results
    .map((item) => ({
      item,
      holding: unapprovedWords(ledger, item, item.result?.commit ?? null, input.landed),
    }))
    .filter(({ holding }) => holding.length > 0);
  // Each waits for its own reviews; none of them is a review of this record.
  if (unapproved.length > 0)
    return refuseWork(
      "work_result_unapproved",
      record.itemId,
      unapproved.map(({ item }) => item.itemId),
      unapproved.flatMap(({ holding }) => holding),
    );
  const closes = record.requester.kind === "owner" || sameParty(record.requester, record.worker);
  // The result is judged before it is recorded, so it is the next one.
  const next = (ledger.resultsGiven.get(record.itemId) ?? 0) + 1;
  const holding = closes
    ? unapprovedWords(ledger, record, input.result.commit, input.landed, next)
    : [];
  if (holding.length > 0) return notApproved(record, holding);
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
  // Whoever decides on work that went up may be in its turn for it: the call keeps rule 2 from
  // reading that turn's end, which never saw the result, as one that brought nothing.
  const news = { ...fields, with: record.requester };
  const reported = draft.change(record.itemId, "done", news, wentUp(record));
  callWaiting(draft, reported, turn, input.result.verdict === "problem" ? "problem" : "ended");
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

/**
 * Asks an agent above, or the owner, on the same record. With nobody named, it asks one step up:
 * the next above who still waits for the record, never past a closed one (pli_3ca9b3ba).
 */
export function askWork(
  ledger: WorkLedger,
  input: {
    readonly itemId: string;
    readonly by: WorkAgent;
    readonly to?: WorkParty;
    readonly changedFiles?: boolean;
  },
): WorkMove {
  const record = openWork(ledger, input.itemId);
  if (refused(record)) return record;
  if (stoppedAgent(ledger, input.by)) return refuseWork("work_you_are_stopped", record.itemId);
  if (!sameParty(record.with, input.by) || record.result !== null)
    return refuseWork("work_not_yours", record.itemId);
  // Only who still waits for the record is asked: above a closed record nobody does.
  const parties = partiesWaitingAbove(ledger, record);
  const named = input.to ?? oneStepUp(ledger, record, input.by);
  const asked = parties.find((party) => sameParty(party, named) || sameAgent(party, named));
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
