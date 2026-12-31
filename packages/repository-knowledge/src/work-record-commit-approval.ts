// Whether one commit is approved, whatever record that was said on (pli_ecc4bea1). What lands a
// commit asks this before any result names it; whether a result closes is decided in
// work-record-approval.ts, by the same standing approvals.
import { inOneOrder } from "@lervo/name-order-contract";

import type { WorkAgent, WorkLedger } from "./work-record.js";
import { partyGone, reviewsOf } from "./work-record-links.js";
import { ofOwnWork, type Said, saidOf, saidOn, standingApprovals } from "./work-record-verdicts.js";

/** One verdict that decides whether the commit is approved. */
export interface CommitVerdict {
  /** The record it was said on. */
  readonly itemId: string;
  readonly by: WorkAgent;
  readonly at: string;
  /** The commit it named; null when it named none. */
  readonly commit: string | null;
}

export interface CommitApproval {
  /** Whether a reviewer's approval stands and no reviewer's problem does. */
  readonly approved: boolean;
  /**
   * The agents the records say made the commit, whose own approval never counts; null when no
   * record says, so nothing here can tell an approval of one's own commit.
   */
  readonly makers: readonly string[] | null;
  /**
   * The works that brought the commit, whose reviews were read for problems; empty when no record
   * names one, so a problem said about an earlier commit of its work is not seen here.
   */
  readonly works: readonly string[];
  /** Every standing approval of the commit, oldest first. */
  readonly approvals: readonly CommitVerdict[];
  /** The last problem of each reviewer whose problem stands, oldest first. */
  readonly problems: readonly CommitVerdict[];
}

const shown = ({ review, verdict: { by, at, commit } }: Said): CommitVerdict => ({
  itemId: review.itemId,
  by,
  at,
  commit,
});

const oldestFirst = (left: Said, right: Said) => inOneOrder(left.verdict.at, right.verdict.at);

/** What the records say brought the commit: the works, and the agents that made it. */
interface Origin {
  readonly works: readonly string[];
  readonly makers: ReadonlySet<string>;
}

/**
 * The works that brought the commit are those its verdicts review, those whose result names it, and
 * a record with a verdict on it that is itself reviewed. Their workers made it, and so did the
 * agent whose checkout pushed it. A push says only who: it is noted on the record of the turn it
 * was made in, which may be another work's: read as one, it would have held 3 of the 200 pull
 * requests merged up to 2026-12-28 for a problem about another pull request.
 *
 * It looks at each record once, since no index keeps results by commit and one command asks: 3 ms
 * for the 7,328 records of 2026-12-28.
 */
function originOf(ledger: WorkLedger, commit: string, named: readonly Said[]): Origin {
  const works = new Set<string>();
  const makers = new Set<string>();
  for (const { review } of named) {
    if (review.reviews !== null) works.add(review.reviews);
    else if (reviewsOf(ledger, review.itemId).length > 0) works.add(review.itemId);
  }
  // The result of a review names the commit it judged, not one its worker made.
  for (const { itemId, reviews, result } of ledger.records.values())
    if (reviews === null && result?.commit === commit && result.verdict === null) works.add(itemId);
  for (const itemId of works) {
    const worker = ledger.records.get(itemId)?.worker;
    if (worker !== undefined) makers.add(worker.agentId);
  }
  for (const [itemId, { heads, dropped, landed, cleared }] of ledger.pushed) {
    const commits = [...heads.map((head) => head.commit), landed?.commit, ...dropped, ...cleared];
    const worker = commits.includes(commit) ? ledger.records.get(itemId)?.worker : undefined;
    if (worker !== undefined) makers.add(worker.agentId);
  }
  return { works: [...works], makers };
}

/** Whether the agent gave itself the record it approved on: nobody asked it to judge the commit. */
const selfGiven = ({ review: { reviews, requester, worker } }: Said): boolean =>
  reviews === null && requester.kind === "agent" && requester.agentId === worker.agentId;

/** The agent's last problem that is its last word on the commit or on one of the works. */
function lastProblem(sources: readonly (readonly Said[])[], agentId: string): Said | undefined {
  return sources
    .flatMap((said) => {
      const theirs = said.filter(({ verdict }) => verdict.by.agentId === agentId);
      return [...theirs].sort(oldestFirst).at(-1) ?? [];
    })
    .filter(({ verdict }) => verdict.verdict === "problem")
    .sort(oldestFirst)
    .at(-1);
}

/**
 * Whether the commit is approved. A reviewer's problem stands when it is that reviewer's last word
 * on the commit, or on a review of a work that brought it, and no later approval of the commit by
 * the same reviewer answers it, as the closing gate judges it. As there, a word on one's own work
 * says nothing, and another reviewer's approval answers for one that is gone. Who made the commit
 * cannot approve it, but a problem it found in reviewing another's work stands: a reviewer that
 * pushed the head, or noted it on a result, counts as a maker too. When no record says
 * who made it, an approval its agent gave itself to say does not count, and the rest do. A review
 * still open holds nothing: it names no commit, so it may be of a later one.
 */
export function commitApproval(ledger: WorkLedger, commit: string): CommitApproval {
  const named = saidOf(ledger, [commit]);
  const { works, makers } = originOf(ledger, commit, named);
  const sources = [named, ...works.map((itemId) => saidOn(ledger, itemId))].map((said) =>
    said.filter((one) => !ofOwnWork(ledger, one)),
  );
  const reviewers = new Set(sources.flat().map(({ verdict }) => verdict.by.agentId));
  const approvals: Said[] = [];
  const problems: Said[] = [];
  for (const agentId of reviewers) {
    const standing = makers.has(agentId)
      ? []
      : standingApprovals(ledger, works, agentId, [commit]).filter(
          (said) => makers.size > 0 || !selfGiven(said),
        );
    approvals.push(...standing);
    const problem = standing.length > 0 ? undefined : lastProblem(sources, agentId);
    if (problem !== undefined) problems.push(problem);
  }
  const holding = problems.filter(
    ({ verdict }) => approvals.length === 0 || !partyGone(ledger, verdict.by),
  );
  return {
    approved: approvals.length > 0 && holding.length === 0,
    makers: makers.size === 0 ? null : [...makers].sort(),
    works,
    approvals: approvals.sort(oldestFirst).map(shown),
    problems: holding.sort(oldestFirst).map(shown),
  };
}
