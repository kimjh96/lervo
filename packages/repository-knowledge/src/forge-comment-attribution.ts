/**
 * Which agent wrote each review and comment a `review_commented` wait reads (ADR-0696 part 2).
 * Every agent posts through one forge account, so the forge cannot tell them apart. A polled
 * comment that account wrote is attributed when a wait is evaluated, never when the poll first saw
 * it (`pli_bbba56e7`): the hook record made right after it names the agent. Every comment is
 * passed on; none is filtered by who wrote it.
 */
import type { ForgeObservation, ForgeObservationLog } from "./forge-observations.js";

/**
 * How long after a comment's creation its session's hook may record it. `gh` returns once the
 * forge has the comment, and the hook runs right after; a slow hook stays well inside this.
 */
export const HOOK_RECORD_WINDOW_MS = 120_000;
/** How far the forge's clock may run ahead of the host's. */
const CLOCK_SKEW_MS = 10_000;

export interface ReviewPullRequest {
  readonly repository: string;
  readonly number: number;
}

/** A review or comment as a wait reads it (`ObservedReviewComment` in the wait function). */
export interface AttributedReviewComment {
  readonly at: string;
  /** The agent whose session wrote it; null when no Lervo agent's session did. */
  readonly authorAgentId: string | null;
  /**
   * Polled as the shared account's, no later than the newest hook record the log dropped, with no
   * hook record left: it may be a holder's own, so it neither ends a wait nor counts as anyone's.
   */
  readonly unattributed?: true;
  /**
   * Polled as the shared account's, past the window, with no hook record: anyone's, unless a
   * holder's sessions run through a provider that records none of its own forge calls.
   */
  readonly sharedAccount?: true;
}

/**
 * The reviews and comments on `pullRequest`, each attributed. A poll record the shared account
 * wrote takes the agent of the hook record made within 2 minutes after it, nearest first, each
 * hook record used once. With none: no later than the log's eviction watermark, it is
 * unattributed; still inside the window, it waits for the next evaluation; otherwise no session
 * that records its calls made it, and it is marked `sharedAccount`. A poll record of another account is anyone's, and a hook record
 * no poll record matched counts as its session's.
 */
export function reviewCommentsOn(
  log: ForgeObservationLog,
  pullRequest: ReviewPullRequest,
  now: Date,
): AttributedReviewComment[] {
  const on = log.observations.filter(
    (record) =>
      record.event === "review_commented" &&
      record.anchor.kind === "pull_request" &&
      record.anchor.number === pullRequest.number &&
      record.anchor.repository.toLowerCase() === pullRequest.repository.toLowerCase(),
  );
  const hooks = on.filter((record) => record.source === "hook");
  const unused = new Set(hooks.keys());
  const evictedMs = log.hookEvictedThrough === null ? null : Date.parse(log.hookEvictedThrough);
  const comments: AttributedReviewComment[] = [];
  const polled = on
    .filter((record) => record.source === "poll")
    .sort((left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt));
  for (const record of polled) {
    const at = record.occurredAt;
    if (record.ownAccount !== true) {
      comments.push({ at, authorAgentId: null });
      continue;
    }
    const match = nearestHook(hooks, unused, Date.parse(at));
    const createdMs = Date.parse(at);
    if (match !== null) {
      unused.delete(match);
      comments.push({ at, authorAgentId: hooks[match]!.agentId });
    } else if (evictedMs !== null && createdMs <= evictedMs)
      comments.push({ at, authorAgentId: null, unattributed: true });
    else if (now.getTime() - createdMs > HOOK_RECORD_WINDOW_MS)
      comments.push({ at, authorAgentId: null, sharedAccount: true });
  }
  for (const index of unused) {
    const hook = hooks[index]!;
    comments.push({ at: hook.occurredAt, authorAgentId: hook.agentId });
  }
  return comments.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
}

/** The unused hook record made within the window after `createdMs`, nearest first. */
function nearestHook(
  hooks: readonly ForgeObservation[],
  unused: ReadonlySet<number>,
  createdMs: number,
): number | null {
  let match: number | null = null;
  let best = Infinity;
  for (const index of unused) {
    const after = Date.parse(hooks[index]!.occurredAt) - createdMs;
    if (after < -CLOCK_SKEW_MS || after > HOOK_RECORD_WINDOW_MS) continue;
    if (Math.abs(after) < best) {
      best = Math.abs(after);
      match = index;
    }
  }
  return match;
}
