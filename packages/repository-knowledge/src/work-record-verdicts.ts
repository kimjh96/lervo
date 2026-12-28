// Which verdicts were said: on a work's reviews, and of a commit wherever it was said. Whether they
// let a result close is decided in work-record-approval.ts.
import type { WorkLedger, WorkRecord } from "./work-record.js";
import { reviewsOf } from "./work-record-links.js";

/** One verdict, the record it was said on, and its place among that record's verdicts. */
export interface Said {
  readonly review: WorkRecord;
  readonly index: number;
  readonly verdict: WorkRecord["verdicts"][number];
}

/** A dropped record's approval says nothing; its problem still does. */
const counts = ({ review, verdict }: Said): boolean =>
  verdict.verdict !== "approve" || (review.state !== "cancelled" && review.state !== "aside");

/** Every verdict that counts on the record's reviews, oldest first. */
export function saidOn(ledger: WorkLedger, itemId: string): Said[] {
  return reviewsOf(ledger, itemId)
    .flatMap((review) => review.verdicts.map((verdict, index) => ({ review, index, verdict })))
    .filter(counts)
    .sort((left, right) => left.verdict.at.localeCompare(right.verdict.at));
}

/** Every verdict that counts and names one of these commits, on whatever record it was said. */
export function saidOf(ledger: WorkLedger, commits: readonly string[]): Said[] {
  return [...new Set(commits)]
    .flatMap((commit) => ledger.verdictsNaming.get(commit) ?? [])
    .flatMap(({ itemId, index }) => {
      const review = ledger.records.get(itemId);
      const verdict = review?.verdicts[index];
      return review === undefined || verdict === undefined ? [] : [{ review, index, verdict }];
    })
    .filter(counts);
}

/** Whether the verdict is its own reviewer's work: nobody approves its own. */
function ofOwnWork(ledger: WorkLedger, { review, verdict }: Said): boolean {
  const work = review.reviews === null ? undefined : ledger.records.get(review.reviews);
  return work?.worker.kind === "agent" && work.worker.agentId === verdict.by.agentId;
}

/**
 * The agent's approvals of these commits that stand, on whatever record they were said (ADR-1026).
 * An approval of another commit takes one back no more than it gives it; a problem the agent says
 * at the same time or later does, on a review of this work or of one of these commits. `itemId` is
 * the work judged; null for an approval said on a record that reviews none.
 */
export function standingApprovals(
  ledger: WorkLedger,
  itemId: string | null,
  agentId: string,
  commits: readonly string[],
): Said[] {
  const theirs = ({ verdict }: Said) => verdict.by.agentId === agentId;
  const named = saidOf(ledger, commits).filter(theirs);
  const onWork = itemId === null ? [] : saidOn(ledger, itemId).filter(theirs);
  const problemAt = [...named, ...onWork]
    .flatMap(({ verdict }) => (verdict.verdict === "problem" ? [verdict.at] : []))
    .reduce((last, at) => (at > last ? at : last), "");
  return named
    .filter((said) => said.verdict.verdict === "approve" && said.verdict.at > problemAt)
    .filter((said) => !ofOwnWork(ledger, said));
}

/** The last of the agent's {@link standingApprovals}, or null when none stands. */
export function standingApproval(
  ledger: WorkLedger,
  itemId: string,
  agentId: string,
  commits: readonly string[],
): Said | null {
  return standingApprovals(ledger, itemId, agentId, commits).reduce<Said | null>(
    (last, said) => (last === null || said.verdict.at > last.verdict.at ? said : last),
    null,
  );
}
