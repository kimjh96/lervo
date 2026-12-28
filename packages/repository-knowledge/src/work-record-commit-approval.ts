// Whether one commit is approved, whatever record that was said on (pli_ecc4bea1). What lands a
// commit asks this before any result names it; whether a result closes is decided in
// work-record-approval.ts, by the same standing approvals.
import type { WorkAgent, WorkLedger } from "./work-record.js";
import { partyGone } from "./work-record-links.js";
import { type Said, saidOf, saidOn, standingApprovals } from "./work-record-verdicts.js";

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

const oldestFirst = (left: Said, right: Said) => left.verdict.at.localeCompare(right.verdict.at);

/** Each agent's last verdict among these. */
function lastWords(said: readonly Said[]): Said[] {
  const last = new Map<string, Said>();
  for (const one of [...said].sort(oldestFirst)) last.set(one.verdict.by.agentId, one);
  return [...last.values()];
}

const isProblem = ({ verdict }: Said): boolean => verdict.verdict === "problem";

/**
 * Whether the commit is approved. The works judged are those its verdicts review. A reviewer's
 * problem stands when it is that reviewer's last word on the commit, or on a review of such a work,
 * and no later approval of the commit by the same reviewer answers it, as the closing gate judges
 * it. As there, the word of a worker on its own work says nothing, and another reviewer's approval
 * answers for one that is gone. A review still open holds nothing: it names no commit, so it may be
 * of a later one.
 */
export function commitApproval(ledger: WorkLedger, commit: string): CommitApproval {
  const named = saidOf(ledger, [commit]);
  const works = [...new Set(named.map(({ review }) => review.reviews))];
  const approvals = new Set<Said["verdict"]>();
  const problems = new Map<string, Said>();
  for (const work of works) {
    const worker = work === null ? undefined : ledger.records.get(work)?.worker;
    const onCommit = named.filter(({ review }) => review.reviews === work);
    const onWork = work === null ? [] : saidOn(ledger, work);
    const reviewers = new Set([...onCommit, ...onWork].map(({ verdict }) => verdict.by.agentId));
    for (const agentId of reviewers) {
      if (worker?.kind === "agent" && worker.agentId === agentId) continue;
      const standing = standingApprovals(ledger, work, agentId, [commit]);
      for (const { verdict } of standing) approvals.add(verdict);
      if (standing.length > 0) continue;
      const theirs = ({ verdict }: Said) => verdict.by.agentId === agentId;
      const held = [...lastWords(onCommit.filter(theirs)), ...lastWords(onWork.filter(theirs))];
      const problem = held.filter(isProblem).sort(oldestFirst).at(-1);
      if (problem !== undefined) problems.set(agentId, problem);
    }
  }
  const standing = named.filter(({ verdict }) => approvals.has(verdict)).sort(oldestFirst);
  const holding = [...problems.values()]
    .filter(({ verdict }) => standing.length === 0 || !partyGone(ledger, verdict.by))
    .sort(oldestFirst);
  return {
    approved: standing.length > 0 && holding.length === 0,
    approvals: standing.map(shown),
    problems: holding.map(shown),
  };
}
