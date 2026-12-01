import {
  agentMemoryHandedTo,
  anchorKey,
  canonicalJson,
  type AgentMemoryEntry,
  type AgentMemoryWait,
  type AgentMemoryWaitEvent,
  type AnchorState,
  type PullRequestCiSummary,
  type PullRequestNow,
} from "@lervo/repository-knowledge";

/**
 * Whether a commitment's wait ended (ADR-0696, "When a wait ends"): the one place Lervo decides it,
 * for the `Stop` gate and for event resume alike. This module holds the function and every type
 * its input names, so both read one contract.
 */
export type { PullRequestCiSummary };

/** An `agent.commitment.resumed` record, as the wait reads it (ADR-0696, "Events"). */
export interface ResumedCommitmentRecord {
  readonly itemId: string;
  readonly event: AgentMemoryWaitEvent;
  /** For `room_answered`: the agent that answered; null otherwise. */
  readonly fromAgentId: string | null;
  readonly occurredAt: string;
}

/**
 * A review or comment observed on the wait's pull request. Event resume passes every one it saw,
 * never filtered by author: the function itself excludes the holders' own.
 */
export interface ObservedReviewComment {
  readonly at: string;
  /** The agent whose session made it, as its `PostToolUse` hook saw; null when seen only by polling. */
  readonly authorAgentId: string | null;
  /**
   * Seen by polling as the forge account Lervo's sessions share, with no hook record of a session
   * that was posting then: it may be a holder's own, so it neither ends the wait nor counts as
   * anyone's.
   */
  readonly unattributed?: true;
  /**
   * Polled as the shared account's while no agent's session was posting or calling the forge
   * unread: someone else's, such as the owner's web review, and it ends the wait. A holder whose
   * provider records none of its own calls, Codex today, could still have made it, so with such a
   * holder in the chain it leaves the wait unchecked instead.
   */
  readonly sharedAccount?: true;
}

/**
 * One version of an item on the commitment's subject, of the holder or any other agent: every
 * agent's current version, and the earlier ones the store keeps, oldest first. A giver's hand-off
 * `decision` (`Handed to <agent ID>.`) and its `recordedAt`, the hand-off time, are among them.
 */
export interface CommitmentHistoryVersion {
  readonly itemId: string;
  readonly version: number;
  readonly entry: AgentMemoryEntry;
  /** Whether this is the item's current version. */
  readonly current: boolean;
}

export type CommitmentWaitOutcome =
  | { readonly outcome: "ended" }
  | { readonly outcome: "waiting" }
  | { readonly outcome: "unchecked"; readonly reason: string };

export interface CommitmentWaitInput {
  /** The waiting commitment's item. */
  readonly itemId: string;
  readonly wait: AgentMemoryWait;
  /** The anchor check's answers, keyed by `anchorKey`; a pull request's may carry its CI. */
  readonly anchorStates: ReadonlyMap<string, AnchorState>;
  /** For `room_answered`: the records event resume wrote. */
  readonly resumed: readonly ResumedCommitmentRecord[];
  /**
   * For `review_commented`: every review and comment observed on the wait's pull request; null
   * when the forge observations could not be read.
   */
  readonly comments: readonly ObservedReviewComment[] | null;
  readonly history: readonly CommitmentHistoryVersion[];
  /** False when an item on the subject has more versions than `history` holds. */
  readonly historyComplete: boolean;
  /**
   * Agents whose sessions run through a provider that cannot record their own forge calls, such
   * as one without a `PostToolUse` source; none when absent.
   */
  readonly unrecordedAgents?: ReadonlySet<string>;
  readonly now: Date;
}

/** How long a head may have no checks before a `ci_completed` wait is unchecked. */
export const NO_CHECKS_MS = 10 * 60_000;

const ENDED = { outcome: "ended" } as const;
const WAITING = { outcome: "waiting" } as const;
const unchecked = (reason: string) => ({ outcome: "unchecked", reason }) as const;

/** The holder of the commitment's item: the agent whose current version it is. */
function holderOf(input: CommitmentWaitInput): string | null {
  return input.history.find((version) => version.itemId === input.itemId)?.entry.agentId ?? null;
}

/**
 * Two agents hold one commitment when their current commitments share the subject and an
 * identical wait, `since` included, which only `hand` copies: its second write failed.
 */
function heldTwice(input: CommitmentWaitInput, holder: string | null): boolean {
  const same = canonicalJson(input.wait);
  return input.history.some(
    (version) =>
      version.current &&
      version.itemId !== input.itemId &&
      version.entry.agentId !== holder &&
      version.entry.kind === "commitment" &&
      canonicalJson(version.entry.waitsOn ?? null) === same,
  );
}

interface HolderPeriod {
  readonly agentId: string;
  /** From the hand-off to this holder; the first holder's period has no start. */
  readonly start: number;
  /** To its hand-off onward; the current holder's period has no end. */
  readonly end: number;
}

/**
 * The periods each holder held the commitment, walking back from the current holder through the
 * givers' hand-off decisions. Each hand-off version is visited once, so a commitment that returns
 * to an earlier holder (A to B to A) ends the walk with both of A's periods.
 */
function holderPeriods(input: CommitmentWaitInput, holder: string): HolderPeriod[] {
  const handOffs = input.history
    .map((version) => ({
      version,
      receiver: agentMemoryHandedTo(version.entry),
      at: Date.parse(version.entry.recordedAt),
    }))
    .filter((handOff) => handOff.receiver !== null);
  const visited = new Set<CommitmentHistoryVersion>();
  const periods: HolderPeriod[] = [];
  let current = holder;
  let end = Infinity;
  for (;;) {
    const handOff = handOffs
      .filter(
        (candidate) =>
          candidate.receiver === current && candidate.at <= end && !visited.has(candidate.version),
      )
      .sort((left, right) => right.at - left.at)[0];
    if (handOff === undefined) {
      periods.push({ agentId: current, start: -Infinity, end });
      return periods;
    }
    visited.add(handOff.version);
    periods.push({ agentId: current, start: handOff.at, end });
    current = handOff.version.entry.agentId;
    end = handOff.at;
  }
}

/**
 * A review or comment ends the wait when it came strictly after `since` and no holder made it
 * while it held the commitment. One seen only by polling has no author, and ends it.
 */
function reviewOutcome(input: CommitmentWaitInput, holder: string | null): CommitmentWaitOutcome {
  // Event resume's record outlives the observation file's bound, so a wait it ended stays ended.
  if (resumedSince(input)) return ENDED;
  if (input.comments === null) return unchecked("observations_unreadable");
  const since = Date.parse(input.wait.since);
  const all = input.comments.filter((comment) => Date.parse(comment.at) > since);
  const unrecorded = input.unrecordedAgents ?? new Set<string>();
  // A shared-account comment no agent could have made is someone else's, unless a holder's
  // sessions record none of their calls: then it may be that holder's own.
  const shared = (comment: ObservedReviewComment) =>
    comment.sharedAccount === true && unrecorded.size > 0;
  const after = all.filter((comment) => comment.unattributed !== true);
  if (after.some((comment) => comment.authorAgentId === null && !shared(comment))) return ENDED;
  // A comment that may be a holder's own never ends the wait.
  let undecided = after.length !== all.length;
  const needsChain = after.filter((comment) => comment.authorAgentId !== null || shared(comment));
  if (needsChain.length === 0) return undecided ? unchecked("observation_unattributed") : WAITING;
  // A chain cut at the history bound may hide an earlier holder's period: never an end.
  if (!input.historyComplete) return unchecked("handoff_chain_unreadable");
  const periods = holder === null ? [] : holderPeriods(input, holder);
  if (needsChain.some(shared)) {
    if (!periods.some((period) => unrecorded.has(period.agentId))) return ENDED;
    undecided = true;
  }
  const own = (comment: ObservedReviewComment, at: number) =>
    periods.some(
      (period) => period.agentId === comment.authorAgentId && period.start <= at && at < period.end,
    );
  const attributed = needsChain.filter((comment) => comment.authorAgentId !== null);
  if (attributed.some((comment) => !own(comment, Date.parse(comment.at)))) return ENDED;
  return undecided ? unchecked("observation_unattributed") : WAITING;
}

/** A state wait's outcome from the anchor check's answer for the wait's anchor. */
function stateOutcome(input: CommitmentWaitInput): CommitmentWaitOutcome {
  const { wait } = input;
  const state = wait.anchor === null ? undefined : input.anchorStates.get(anchorKey(wait.anchor));
  // A tag that names nothing yet is left out of the check: it is not published.
  if (state === undefined)
    return wait.event === "tag_published" ? WAITING : unchecked("not_checked");
  if (state.verdict === "unverified") return unchecked(state.reason);
  const now = state.now;
  if (wait.event === "tag_published")
    return now.kind === "tag" && now.commit !== null ? ENDED : WAITING;
  if (now.kind !== "pull_request") return WAITING;
  if (wait.event === "pr_merged") return now.pullRequest.state === "merged" ? ENDED : WAITING;
  if (wait.event === "pr_closed") return now.pullRequest.state === "closed" ? ENDED : WAITING;
  return ciOutcome(input, now.pullRequest);
}

/**
 * `ci_completed` is a state of one head: the anchor's `commit`, else the current head. Checks that
 * finished before `since` end it; a run on another commit never does, and is unchecked with
 * `checks_other_commit`. A head with no checks waits, and is unchecked with `no_checks` once 10
 * minutes passed since the wait began. A commit the forge does not know, as after a force-push,
 * is `commit_unknown`; a merged or closed pull request, whose checks are not read, is
 * `pull_request_ended`. An open one whose checks were not read yet waits.
 */
function ciOutcome(input: CommitmentWaitInput, pullRequest: PullRequestNow): CommitmentWaitOutcome {
  const ci = pullRequest.ci;
  // A merged or closed pull request's checks are not read: named at the turn's end, never a stall.
  if (ci === undefined)
    return pullRequest.state === "open" ? WAITING : unchecked("pull_request_ended");
  if (ci === null) return unchecked("commit_unknown");
  const anchor = input.wait.anchor;
  const commit = (anchor?.kind === "pull_request" ? anchor.commit : undefined) ?? pullRequest.head;
  // Another commit's result never ends the wait.
  if (!ci.headSha.toLowerCase().startsWith(commit.toLowerCase()))
    return unchecked("checks_other_commit");
  if (ci.checkCount === 0)
    return input.now.getTime() - Date.parse(input.wait.since) >= NO_CHECKS_MS
      ? unchecked("no_checks")
      : WAITING;
  return ci.allCompleted ? ENDED : WAITING;
}

/** Whether event resume recorded the awaited event for this item after the wait began. */
function resumedSince(input: CommitmentWaitInput): boolean {
  const since = Date.parse(input.wait.since);
  return input.resumed.some(
    (record) =>
      record.itemId === input.itemId &&
      record.event === input.wait.event &&
      Date.parse(record.occurredAt) > since &&
      record.fromAgentId === input.wait.fromAgentId,
  );
}

/**
 * Whether a commitment's wait ended, still waits, or could not be checked (ADR-0696):
 *
 * - a wait two agents hold after an unfinished hand-off is unchecked, `handoff_incomplete`;
 * - `pr_merged`, `pr_closed`, `tag_published`, and `ci_completed` are states, from the anchor
 *   check, so a state that held before the wait began still ends it;
 * - `review_commented` ends on an observed review or comment after `since` that no holder made
 *   while it held the commitment, or on a matching `agent.commitment.resumed` record, which
 *   event resume writes only once this function said `ended`;
 * - `room_answered` ends on a matching `agent.commitment.resumed` record from the awaited agent.
 *
 * A wait the function cannot decide yet waits: it neither blocks a turn nor passes it unchecked.
 */
export function commitmentWaitOutcome(input: CommitmentWaitInput): CommitmentWaitOutcome {
  const holder = holderOf(input);
  if (heldTwice(input, holder)) return unchecked("handoff_incomplete");
  switch (input.wait.event) {
    case "pr_merged":
    case "pr_closed":
    case "tag_published":
    case "ci_completed":
      return stateOutcome(input);
    case "review_commented":
      return reviewOutcome(input, holder);
    case "room_answered":
      return resumedSince(input) ? ENDED : WAITING;
  }
}
