// ADR-0737, section 4: what a look does once Git says a result's approved commit is on the default
// branch. A result the owner holds closes; one an agent holds calls that agent once, which judges
// the record's done-when itself. One its reviews do not approve gives each reviewer whose word holds
// it a review of what landed (pli_78809554). The core reads Git; this decides from what it read.
import { LERVO, sameParty, type WorkLedger, type WorkRecord } from "./work-record.js";
import { unapprovedWords, type WorkLanded } from "./work-record-approval.js";
import { callWaiting, WorkDraft, type WorkMove } from "./work-record-draft.js";
import {
  type LandedFollows,
  type LandedRange,
  rangesToAsk,
  reviewWhatLanded,
} from "./work-record-landed-review.js";
import { pushedLandingCommits, pushesLanded } from "./work-record-pushed.js";
import { openRecords } from "./work-record-links.js";

/** The commits of open results, and the heads pushed for open records, that a look asks Git about. */
export function landingCommits(ledger: WorkLedger): string[] {
  const commits = new Set<string>();
  for (const record of openRecords(ledger))
    if (record.result?.commit != null) commits.add(record.result.commit);
  for (const commit of pushedLandingCommits(ledger)) commits.add(commit);
  return [...commits];
}

/** What one look read besides the default branch, and when it looked. */
export interface LandingLook {
  /** What merge commits given as results land, for approvals. */
  readonly landed?: WorkLanded;
  /** Which landed heads have the commit a reviewer approved in their history, of {@link landedRanges}. */
  readonly follows?: LandedFollows;
  /** The time a review this look starts is created at. */
  readonly now: string;
}

const NOTHING_LANDED: WorkLanded = new Map();
const NOTHING_ASKED: LandedFollows = new Map();

/** The commit of a result the look judges: given, on the default branch, and not stopped. */
function landedCommit(record: WorkRecord, onMain: ReadonlySet<string>): string | null {
  const commit = record.result?.commit;
  return commit != null && onMain.has(commit) && record.stopped === null ? commit : null;
}

/** The ranges the reviews this look starts would name; none once each review is started. */
export function landedRanges(
  ledger: WorkLedger,
  onMain: ReadonlySet<string>,
  landed: WorkLanded = NOTHING_LANDED,
): LandedRange[] {
  return openRecords(ledger).flatMap((record) => {
    const commit = landedCommit(record, onMain);
    if (commit === null) return [];
    const holding = unapprovedWords(ledger, record, commit, landed);
    return rangesToAsk(ledger, record, commit, holding, landed);
  });
}

/**
 * Closes each result the owner holds whose commit Git says the default branch holds and whose
 * reviews approve it, with cause `landed`, and calls the agent that holds such a result once, when
 * its holder was last shown it waiting for that landing. One whose reviews do not approve it gives
 * each reviewer whose word holds it a review of what landed, once. A result the owner stopped
 * stays: only the owner's word ends it. Lervo makes these changes from what Git says, so they are
 * by Lervo, never by the owner (pli_28645ebe).
 */
export function resultsLanded(
  ledger: WorkLedger,
  onMain: ReadonlySet<string>,
  look: LandingLook,
): Extract<WorkMove, { readonly ok: true }> {
  const landed = look.landed ?? NOTHING_LANDED;
  const asked = { landed, follows: look.follows ?? NOTHING_ASKED, now: look.now };
  const draft = new WorkDraft(ledger, LERVO);
  const ended: string[] = [];
  for (const record of openRecords(ledger)) {
    const commit = landedCommit(record, onMain);
    if (commit === null) continue;
    const holding = unapprovedWords(draft.ledger, record, commit, landed);
    if (holding.length > 0) {
      ended.push(...reviewWhatLanded(draft, record, commit, holding, asked));
      continue;
    }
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
  // ADR-0789: a record with no result commit is called once when a head pushed for it lands.
  ended.push(...pushesLanded(draft, onMain, look.now));
  return { ok: true, itemId: ended[0] ?? "", events: draft.events };
}
