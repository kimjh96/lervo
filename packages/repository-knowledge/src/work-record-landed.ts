// ADR-0737, section 4: what a look does once Git says a result's approved commit is on the default
// branch. A result the owner holds closes; one an agent holds calls that agent once, which judges
// the record's done-when itself. The core reads Git; this decides from what it read.
import { LERVO, sameParty, type WorkLedger } from "./work-record.js";
import { unapprovedBy, type WorkLanded } from "./work-record-approval.js";
import { callWaiting, WorkDraft, type WorkMove } from "./work-record-draft.js";

/** The commits of open results that a look asks Git about, each once. */
export function landingCommits(ledger: WorkLedger): string[] {
  const commits = new Set<string>();
  for (const record of ledger.records.values())
    if (record.state === "open" && record.result?.commit != null) commits.add(record.result.commit);
  return [...commits];
}

/**
 * Closes each result the owner holds whose commit Git says the default branch holds and whose
 * reviews approve it, with cause `landed`, and calls the agent that holds such a result once, when
 * its holder was last shown it waiting for that landing. A result the owner stopped stays: only the
 * owner's word ends it. `landed` is what merge commits given as results land, for approvals.
 * Lervo makes these changes from what Git says, so they are by Lervo, never by the owner
 * (pli_28645ebe).
 */
export function resultsLanded(
  ledger: WorkLedger,
  onMain: ReadonlySet<string>,
  landed?: WorkLanded,
): Extract<WorkMove, { readonly ok: true }> {
  const draft = new WorkDraft(ledger, LERVO);
  const ended: string[] = [];
  for (const record of ledger.records.values()) {
    const commit = record.result?.commit;
    if (record.state !== "open" || commit == null || !onMain.has(commit)) continue;
    if (record.stopped !== null) continue;
    if (unapprovedBy(draft.ledger, record, commit, landed).length > 0) continue;
    if (record.with.kind === "owner") {
      const closed = draft.change(record.itemId, "landed", { state: "done" });
      if (record.worker.kind === "agent")
        callWaiting(draft, closed, { itemId: null, agent: record.worker });
      ended.push(record.itemId);
      continue;
    }
    const last = draft.ledger.shown.get(record.itemId);
    const waited =
      last?.wait === "landing" &&
      last.revision === record.revision &&
      sameParty(
        { kind: "agent", agentId: last.agentId, workspaceId: last.workspaceId },
        record.with,
      );
    if (!waited) continue;
    draft.change(record.itemId, "ready", {}, true);
    ended.push(record.itemId);
  }
  return { ok: true, itemId: ended[0] ?? "", events: draft.events };
}
