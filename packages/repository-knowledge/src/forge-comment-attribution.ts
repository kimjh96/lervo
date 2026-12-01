/**
 * Which agent wrote each review and comment a `review_commented` wait reads (ADR-0696 part 2).
 * Every agent posts through one forge account, so the forge cannot tell them apart. Only what the
 * forge poll read is a comment; a hook record never is one, because a command that exits 0 may
 * have posted nothing. A hook record only names the author of a polled comment the shared account
 * wrote while that record's command ran, from its start (`PreToolUse`) to its end (`PostToolUse`).
 * A comment of the shared account no hook record names may be a holder's own, so it is
 * unattributed: it never ends a wait. A comment of another account is anyone's.
 */
import type { ForgeObservation, ForgeObservationLog } from "./forge-observations.js";

/** How far the forge's clock may differ from the host's. */
const CLOCK_SKEW_MS = 10_000;
/**
 * How long a hook record whose command never reported its end stays open. A shell call cannot
 * run longer than the provider lets it; past this, the record names nothing more.
 */
export const OPEN_HOOK_RECORD_MS = 15 * 60_000;
/**
 * A hook record with no start, written only at the command's end by a provider or an older hook
 * without `PreToolUse`, covers this long before its end.
 */
export const ENDED_HOOK_RECORD_MS = 120_000;

export interface ReviewPullRequest {
  readonly repository: string;
  readonly number: number;
}

/** A review or comment as a wait reads it (`ObservedReviewComment` in the wait function). */
export interface AttributedReviewComment {
  readonly at: string;
  /** The agent whose session wrote it; null when another account, or no agent's session, did. */
  readonly authorAgentId: string | null;
  /**
   * The shared account wrote it and no hook record names its session: it may be a holder's own,
   * so it neither ends a wait nor counts as anyone's.
   */
  readonly unattributed?: true;
}

/** The time a hook record's command ran, before any allowance for the clock skew. */
function interval(record: ForgeObservation): { from: number; to: number } {
  const start = Date.parse(record.occurredAt);
  // A record written only at the end has its end as `occurredAt`, and no tool call to close.
  if (record.toolUseId === undefined && record.endedAt === undefined)
    return { from: start - ENDED_HOOK_RECORD_MS, to: start };
  const to =
    record.endedAt === undefined ? start + OPEN_HOOK_RECORD_MS : Date.parse(record.endedAt);
  return { from: start, to };
}

/** How far `atMs` lies outside a record's interval; 0 inside it. */
function distance(record: ForgeObservation, atMs: number): number {
  const { from, to } = interval(record);
  return atMs < from ? from - atMs : atMs > to ? atMs - to : 0;
}

/**
 * The reviews and comments on `pullRequest` the poll read, each attributed. A comment of the
 * shared account takes the agent of the hook record whose command was running when the forge
 * made it, or the nearest within the clock skew, the latest started first, each record used once. With none, it is unattributed. A
 * comment of another account is anyone's.
 */
export function reviewCommentsOn(
  log: ForgeObservationLog,
  pullRequest: ReviewPullRequest,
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
    const createdMs = Date.parse(at);
    // The command running when the forge made it, else the nearest within the clock skew.
    let match: number | null = null;
    for (const index of unused) {
      const gap = distance(hooks[index]!, createdMs);
      if (gap > CLOCK_SKEW_MS) continue;
      const best = match === null ? null : distance(hooks[match]!, createdMs);
      const later = (index_: number) => Date.parse(hooks[index_]!.occurredAt);
      if (best === null || gap < best || (gap === best && later(index) > later(match!)))
        match = index;
    }
    if (match === null) comments.push({ at, authorAgentId: null, unattributed: true });
    else {
      unused.delete(match);
      comments.push({ at, authorAgentId: hooks[match]!.agentId });
    }
  }
  return comments;
}
