import {
  MAXIMUM_PUSHED_HEADS,
  sameAgent,
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkLedgerEvent,
  type WorkPushedHead,
  type WorkRecord,
} from "./work-record.js";
import type { WorkDraft } from "./work-record-draft.js";

/**
 * ADR-0789: the heads an agent's checkout pushed, read as the landing of a record that has no
 * result commit. ADR-0737 section 4 closes a result, or calls its agent, when the result's commit
 * lands; a record whose agent merged without naming a commit never did. Lervo's pre-push hook names
 * each pushed head, the turn's end keeps it with the record the turn was for, and once Git says the
 * default branch holds one, the record's holder is called once. How the merge happened, through
 * `gh pr merge`, the web interface, `gh api`, or an auto-merge, does not matter. This reads only the
 * ledger; the work room reads the hook's marker and Git.
 */

/**
 * The record a turn's pushes are for: the record the turn was for, or the record it reviews when
 * that is a review, as long as it is open, worked by the agent, and has no result commit.
 */
export function pushTarget(
  ledger: WorkLedger,
  itemId: string | null,
  agent: WorkAgent,
): WorkRecord | null {
  const turn = itemId === null ? undefined : ledger.records.get(itemId);
  const record = turn?.reviews == null ? turn : ledger.records.get(turn.reviews);
  if (record === undefined || record.state !== "open" || record.reviews !== null) return null;
  if (!sameAgent(record.worker, agent)) return null;
  return (record.result?.commit ?? null) === null ? record : null;
}

function sameHead(first: WorkPushedHead, second: WorkPushedHead): boolean {
  return first.commit === second.commit && first.ref === second.ref;
}

/**
 * The events that keep a turn's pushed heads with its record, newest last. Each head is kept once,
 * at its latest push, so a branch pushed back to an earlier head names that head as the newest; a
 * turn whose heads are already the record's newest adds nothing. Of a turn that pushed more heads
 * than a record keeps, only the newest are read, as the record would keep, so a claim read again
 * names the same heads. No commit a landing cleared, the one it named, an earlier head of the same
 * pull request, or one the bound dropped, is kept again under any ref, so a claim read again never
 * calls that landing twice (ADR-0795).
 */
export function pushedHeadEvents(
  ledger: WorkLedger,
  input: {
    readonly agent: WorkAgent;
    readonly itemId: string | null;
    readonly heads: readonly WorkPushedHead[];
  },
): WorkLedgerEvent[] {
  const record = pushTarget(ledger, input.itemId, input.agent);
  if (record === null) return [];
  const pushed = ledger.pushed.get(record.itemId);
  const cleared = new Set(pushed?.cleared ?? []);
  const { heads } = input;
  // Bounded before the cleared are dropped, so a claim read again never reaches past what it kept.
  const latest = heads
    .filter((head, index) => !heads.slice(index + 1).some((later) => sameHead(later, head)))
    .slice(-MAXIMUM_PUSHED_HEADS)
    .filter((head) => !cleared.has(head.commit));
  if (latest.length === 0) return [];
  const known = pushed?.heads ?? [];
  const newest = known.slice(-latest.length);
  if (newest.length === latest.length && newest.every((kept, at) => sameHead(kept, latest[at]!)))
    return [];
  return latest.map((head) => ({
    type: "plan.work.pushed",
    payload: {
      itemId: record.itemId,
      commit: head.commit,
      ref: head.ref,
      landedRevision: null,
    },
  }));
}

/** Whether a record's pushed heads can still call it: open, its worker's move, no result commit. */
function callable(record: WorkRecord | undefined): record is WorkRecord {
  return (
    record !== undefined &&
    record.state === "open" &&
    record.stopped === null &&
    (record.result?.commit ?? null) === null &&
    record.with.kind === "agent" &&
    sameParty(record.with, record.worker)
  );
}

/** The pushed heads of open records that a look asks Git about. */
export function pushedLandingCommits(ledger: WorkLedger): string[] {
  return [...ledger.pushed].flatMap(([itemId, { heads }]) =>
    callable(ledger.records.get(itemId)) ? heads.map(({ commit }) => commit) : [],
  );
}

/**
 * Calls the worker of each record whose pushed head the default branch holds, once: the call and a
 * `plan.work.pushed` that names the landed head with the call's revision, which clears the heads.
 * Returns the records it called.
 */
export function pushesLanded(draft: WorkDraft, onMain: ReadonlySet<string>, now: string): string[] {
  const called: string[] = [];
  for (const [itemId, { heads }] of draft.ledger.pushed) {
    const record = draft.ledger.records.get(itemId);
    const head = heads.findLast(({ commit }) => onMain.has(commit));
    if (!callable(record) || head === undefined) continue;
    const { revision } = draft.change(itemId, "ready", {}, true);
    draft.add({
      type: "plan.work.pushed",
      payload: { itemId, ...head, landedRevision: revision, occurredAt: now },
    });
    called.push(itemId);
  }
  return called;
}

/** The pushed head whose landing this revision of the record calls for, or null. */
export function landedPushOf(ledger: WorkLedger, record: WorkRecord): WorkPushedHead | null {
  const landed = ledger.pushed.get(record.itemId)?.landed ?? null;
  return landed !== null && landed.revision === record.revision
    ? { commit: landed.commit, ref: landed.ref }
    : null;
}
