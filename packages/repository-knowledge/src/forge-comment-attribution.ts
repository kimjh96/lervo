/**
 * Which agent wrote each review and comment a `review_commented` wait reads (ADR-0695 part 2,
 * "When a wait ends"). Every agent posts through one forge account, so the forge cannot tell them
 * apart; the `PostToolUse` hook that saw a session's own `gh` call names the agent. A comment is
 * attributed when the wait is evaluated, never when polling first saw it (`pli_bbba56e7`): a poll
 * can see a comment before the hook that made it has recorded it, and that comment must not end
 * its own agent's wait. Every comment is passed on; none is filtered by who wrote it.
 */
import type { ObservedForgeEvent } from "./forge-command-events.js";

export interface ForgePullRequest {
  readonly repository: string;
  readonly number: number;
}

/** A review or a comment on a pull request, as polling the forge reads it. */
export interface ForgeComment {
  readonly pullRequest: ForgePullRequest;
  readonly createdAt: string;
  /** Whether the forge account Lervo's sessions post as wrote it (GitHub's `viewerDidAuthor`). */
  readonly viewerDidAuthor: boolean;
}

/** A review or comment with the agent that wrote it, or null when no session of an agent did. */
export interface AttributedComment {
  readonly pullRequest: ForgePullRequest;
  readonly at: string;
  readonly authorAgentId: string | null;
}

/**
 * How long after a comment's creation its session's hook may record it. `gh` returns once the
 * forge has the comment, and the hook runs right after; a slow hook stays well inside this.
 */
export const HOOK_RECORD_WINDOW_MS = 120_000;
/** How far the forge's clock may run ahead of the host's. */
const CLOCK_SKEW_MS = 10_000;

export interface CommentAttributionInput {
  /** What polling read, or null when no poll ran: then the hook's records are every comment. */
  readonly polled: readonly ForgeComment[] | null;
  /** The hook's `review_commented` records whose pull request is known by number. */
  readonly observed: readonly ObservedForgeEvent[];
  readonly now: Date;
}

/**
 * The reviews and comments a wait reads, each with its author agent. A comment the forge account
 * wrote takes the agent of the hook record made within the window after it, the nearest first,
 * each record used once. One with no such record yet, still inside the window, is left for the
 * next evaluation; past the window, no session recorded it, and its author is null. A hook record
 * no poll matched still counts: its session made that comment.
 */
export function attributedComments(input: CommentAttributionInput): AttributedComment[] {
  const records = input.observed.flatMap((event) =>
    event.event === "review_commented" && event.target.kind === "pull_request"
      ? [
          {
            pullRequest: { repository: event.target.repository, number: event.target.number },
            at: event.occurredAt,
            atMs: Date.parse(event.occurredAt),
            authorAgentId: event.agentId,
          },
        ]
      : [],
  );
  if (input.polled === null)
    return records.map(({ pullRequest, at, authorAgentId }) => ({
      pullRequest,
      at,
      authorAgentId,
    }));
  const unused = new Set(records.keys());
  const attributed: AttributedComment[] = [];
  const nowMs = input.now.getTime();
  const polled = [...input.polled].sort(
    (left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt),
  );
  for (const comment of polled) {
    const pullRequest = comment.pullRequest;
    const at = comment.createdAt;
    if (!comment.viewerDidAuthor) {
      attributed.push({ pullRequest, at, authorAgentId: null });
      continue;
    }
    const createdMs = Date.parse(at);
    let match: number | null = null;
    for (const index of unused) {
      const record = records[index]!;
      if (!samePullRequest(record.pullRequest, pullRequest)) continue;
      const after = record.atMs - createdMs;
      if (after < -CLOCK_SKEW_MS || after > HOOK_RECORD_WINDOW_MS) continue;
      if (match === null || Math.abs(after) < Math.abs(records[match]!.atMs - createdMs))
        match = index;
    }
    if (match !== null) {
      unused.delete(match);
      attributed.push({ pullRequest, at, authorAgentId: records[match]!.authorAgentId });
    } else if (nowMs - createdMs > HOOK_RECORD_WINDOW_MS)
      attributed.push({ pullRequest, at, authorAgentId: null });
  }
  for (const index of unused) {
    const { pullRequest, at, authorAgentId } = records[index]!;
    attributed.push({ pullRequest, at, authorAgentId });
  }
  return attributed.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
}

function samePullRequest(left: ForgePullRequest, right: ForgePullRequest): boolean {
  return (
    left.number === right.number && left.repository.toLowerCase() === right.repository.toLowerCase()
  );
}
