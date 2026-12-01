/**
 * Which agent wrote each review and comment a `review_commented` wait reads (ADR-0696 part 2).
 * Every agent posts through one forge account, so the forge cannot tell them apart. Only what the
 * forge poll read is a comment; a hook record never is one, because a command that exits 0 may
 * have posted nothing. A hook record only names the author of a polled comment the shared account
 * wrote while that record's command ran, from its start (`PreToolUse`) to its end (`PostToolUse`).
 * A comment of the shared account that several agents' records name, or a session without an
 * agent's, or that came while an agent's execution window was open, may be a holder's own, so it
 * is unattributed: it never ends a wait. One no agent could have made is someone else's. A comment
 * of another account is anyone's.
 */
import {
  FORGE_CALL_WINDOW,
  OPEN_HOOK_RECORD_MS,
  type ForgeObservation,
  type ForgeObservationLog,
} from "./forge-observations.js";

/** How far the forge's clock may differ from the host's. */
const CLOCK_SKEW_MS = 10_000;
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
  /**
   * The shared account wrote it, and no agent's session was posting or calling the forge unread
   * then: someone else's, such as the owner's web review. A holder whose provider records none of
   * its own calls could still have written it (`ObservedReviewComment.sharedAccount`).
   */
  readonly sharedAccount?: true;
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
 * The one author a comment made at `atMs` can be from: the unused hook records whose command was
 * running then, or else those nearest within the clock skew, must all name the same agent, or all
 * a session with no agent, such as the owner's own terminal; the latest started of them is used.
 * Null when there is none. `ambiguous` when they name different authors: two commands that
 * overlap on one pull request cannot tell whose comment is whose, so none of their records is used.
 */
function soleAuthor(
  hooks: readonly ForgeObservation[],
  unused: ReadonlySet<number>,
  atMs: number,
): { agentId: string | null; record: number } | "ambiguous" | null {
  let best = Infinity;
  for (const index of unused) best = Math.min(best, distance(hooks[index]!, atMs));
  if (best > CLOCK_SKEW_MS) return null;
  const candidates = [...unused].filter((index) => distance(hooks[index]!, atMs) === best);
  const agents = new Set(candidates.map((index) => hooks[index]!.agentId));
  const [agentId] = agents;
  // Several agents, or an agent beside a session with none, cannot tell whose comment it is.
  if (agents.size !== 1 || agentId === undefined) return "ambiguous";
  const record = candidates.reduce((latest, index) =>
    Date.parse(hooks[index]!.occurredAt) > Date.parse(hooks[latest]!.occurredAt) ? index : latest,
  );
  return { agentId, record };
}

/**
 * The reviews and comments on `pullRequest` the poll read, each attributed. A comment of the
 * shared account takes the one agent whose hook records on the pull request were running when the
 * forge made it, or were nearest within the clock skew, each record used once. When those records
 * name several agents, or a session with none, it is unattributed. When there are none, it is
 * unattributed while any agent's execution window was open then, since one of that agent's calls
 * Lervo could not read may have made it; otherwise it is `sharedAccount`, someone else's, such as
 * the owner's own review on the web. A comment of another account is anyone's.
 */
export function reviewCommentsOn(
  log: ForgeObservationLog,
  pullRequest: ReviewPullRequest,
): AttributedReviewComment[] {
  const on = log.observations.filter(
    (record) =>
      record.event === "review_commented" &&
      record.anchor?.kind === "pull_request" &&
      record.anchor.number === pullRequest.number &&
      record.anchor.repository.toLowerCase() === pullRequest.repository.toLowerCase(),
  );
  // An agent's forge call Lervo could not read names no pull request: it covers every one.
  const windows = log.observations.filter(
    (record) => record.event === FORGE_CALL_WINDOW && record.agentId !== null,
  );
  const evictedMs = log.hookEvictedThrough === null ? null : Date.parse(log.hookEvictedThrough);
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
    const atMs = Date.parse(at);
    const author = soleAuthor(hooks, unused, atMs);
    if (author === "ambiguous") {
      comments.push({ at, authorAgentId: null, unattributed: true });
      continue;
    }
    if (author !== null && author.agentId !== null) {
      unused.delete(author.record);
      comments.push({ at, authorAgentId: author.agentId });
      continue;
    }
    // Only a session with no agent posted then, such as the owner's own terminal: its comment is
    // someone else's, as one no record names, unless an agent's unread call was running too.
    if (author !== null) unused.delete(author.record);
    if (
      windows.some((window) => distance(window, atMs) <= CLOCK_SKEW_MS) ||
      // A record the bound dropped, or a replaced file lost, may have named it.
      (evictedMs !== null && atMs <= evictedMs + CLOCK_SKEW_MS)
    )
      comments.push({ at, authorAgentId: null, unattributed: true });
    else comments.push({ at, authorAgentId: null, sharedAccount: true });
  }
  return comments;
}
