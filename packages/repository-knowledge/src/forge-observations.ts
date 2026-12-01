/**
 * What Lervo saw happen on the forge, for event resume (ADR-0696 part 2): the `PostToolUse` hook
 * of a Lervo session's own `gh` or `git push` call (`hook`), and a review or comment the forge
 * poll found (`poll`). Records hold an anchor, an event, an agent, and a time; never command text
 * or a comment's body. They are a rebuildable cache that covers the time before event resume
 * records `agent.commitment.resumed`, such as a review posted in the turn that captured its wait.
 *
 * Every agent posts through one forge account, so the forge cannot tell agents apart. A polled
 * comment that account wrote is attributed when a wait is evaluated, never when the poll first saw
 * it (`pli_bbba56e7`): the hook record made right after it names the agent.
 */
import type { ObservedForgeEvent, ObservedForgeEventName } from "./forge-command-events.js";

export type ForgeObservationAnchor =
  | { readonly kind: "pull_request"; readonly repository: string; readonly number: number }
  | { readonly kind: "tag"; readonly name: string };

export interface ForgeObservation {
  readonly anchor: ForgeObservationAnchor;
  readonly event: ObservedForgeEventName;
  /**
   * The agent whose session made it, from the session's launch record; null for a hook record of a
   * session without one, and for every poll record.
   */
  readonly agentId: string | null;
  readonly source: "hook" | "poll";
  readonly occurredAt: string;
  /** For a poll record: the review's or comment's forge ID, so a later poll adds it once. */
  readonly forgeId?: string;
  /** For a poll record: whether the forge account Lervo's sessions post as wrote it. */
  readonly ownAccount?: boolean;
}

/** A review or comment on a pull request with the agent that wrote it, as a wait reads it. */
export interface AttributedComment {
  readonly pullRequest: { readonly repository: string; readonly number: number };
  readonly at: string;
  /** Null when no Lervo agent's session is known to have written it. */
  readonly authorAgentId: string | null;
  /**
   * Where the author came from: `hook` when a session's hook named it, which a null author leaves
   * unattributed; `poll` when only the forge saw it, which a null author makes anyone's.
   */
  readonly source: "hook" | "poll";
}

/**
 * How long after a comment's creation its session's hook may record it. `gh` returns once the
 * forge has the comment, and the hook runs right after; a slow hook stays well inside this.
 */
export const HOOK_RECORD_WINDOW_MS = 120_000;
/** How far the forge's clock may run ahead of the host's. */
const CLOCK_SKEW_MS = 10_000;
/** Observations kept: the newest 512, none older than 7 days. */
export const FORGE_OBSERVATION_LIMIT = 512;
export const FORGE_OBSERVATION_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/u;
const TAG_NAME = /^[\w.-]{1,128}$/u;
const FORGE_ID = /^[\w=-]{1,128}$/u;
const EVENTS: readonly ObservedForgeEventName[] = [
  "pr_merged",
  "pr_closed",
  "review_commented",
  "tag_published",
];

/** The hook's records of a command's events whose pull request or tag is known exactly. */
export function hookObservations(events: readonly ObservedForgeEvent[]): ForgeObservation[] {
  return events.flatMap((event) =>
    event.target.kind === "pull_request_of_branch"
      ? []
      : [
          {
            anchor: event.target,
            event: event.event,
            agentId: event.agentId,
            source: "hook" as const,
            occurredAt: event.occurredAt,
          },
        ],
  );
}

/** A stored observation, or null when it is not one. */
export function parseForgeObservation(value: unknown): ForgeObservation | null {
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const anchor = record.anchor as Record<string, unknown> | null | undefined;
  const validAnchor =
    anchor?.kind === "pull_request"
      ? typeof anchor.repository === "string" &&
        REPOSITORY.test(anchor.repository) &&
        Number.isSafeInteger(anchor.number) &&
        (anchor.number as number) > 0
      : anchor?.kind === "tag" && typeof anchor.name === "string" && TAG_NAME.test(anchor.name);
  const valid =
    validAnchor &&
    EVENTS.includes(record.event as ObservedForgeEventName) &&
    (record.agentId === null ||
      (typeof record.agentId === "string" && AGENT_ID.test(record.agentId))) &&
    (record.source === "hook" || record.source === "poll") &&
    typeof record.occurredAt === "string" &&
    Number.isFinite(Date.parse(record.occurredAt)) &&
    (record.forgeId === undefined ||
      (typeof record.forgeId === "string" && FORGE_ID.test(record.forgeId))) &&
    (record.ownAccount === undefined || typeof record.ownAccount === "boolean");
  if (!valid || anchor == null) return null;
  const parsed: ForgeObservation = {
    anchor:
      anchor.kind === "pull_request"
        ? {
            kind: "pull_request",
            repository: anchor.repository as string,
            number: anchor.number as number,
          }
        : { kind: "tag", name: anchor.name as string },
    event: record.event as ObservedForgeEventName,
    agentId: record.agentId as string | null,
    source: record.source as "hook" | "poll",
    occurredAt: record.occurredAt as string,
    ...(record.forgeId === undefined ? {} : { forgeId: record.forgeId as string }),
    ...(record.ownAccount === undefined ? {} : { ownAccount: record.ownAccount as boolean }),
  };
  return parsed;
}

/**
 * The records to keep after `added` joins `kept`: a poll record once per forge ID, none older than
 * 7 days, and the newest 512, oldest dropped first.
 */
export function retainForgeObservations(
  kept: readonly ForgeObservation[],
  added: readonly ForgeObservation[],
  now: Date,
): ForgeObservation[] {
  const polled = new Set(
    kept.flatMap((record) => (record.forgeId === undefined ? [] : [record.forgeId])),
  );
  const fresh = added.filter((record) => {
    if (record.forgeId === undefined) return true;
    if (polled.has(record.forgeId)) return false;
    polled.add(record.forgeId);
    return true;
  });
  const oldest = now.getTime() - FORGE_OBSERVATION_AGE_MS;
  return [...kept, ...fresh]
    .filter((record) => Date.parse(record.occurredAt) >= oldest)
    .sort((left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt))
    .slice(-FORGE_OBSERVATION_LIMIT);
}

/**
 * The reviews and comments a wait reads, each with its author agent; none is filtered by who wrote
 * it. A poll record the forge account wrote takes the agent of the hook record made within the
 * window after it, the nearest first, each hook record used once. One with no such record yet,
 * still inside the window, is left for the next evaluation; past the window, no session recorded
 * it, and it is anyone's. A hook record no poll record matched still counts: its session made it.
 */
export function attributedComments(
  observations: readonly ForgeObservation[],
  now: Date,
): AttributedComment[] {
  const comments = observations.filter(
    (record) => record.event === "review_commented" && record.anchor.kind === "pull_request",
  );
  const hooks = comments.filter((record) => record.source === "hook");
  const unused = new Set(hooks.keys());
  const attributed: AttributedComment[] = [];
  const polled = comments
    .filter((record) => record.source === "poll")
    .sort((left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt));
  for (const record of polled) {
    const pullRequest = pullRequestOf(record);
    const at = record.occurredAt;
    if (record.ownAccount !== true) {
      attributed.push({ pullRequest, at, authorAgentId: null, source: "poll" });
      continue;
    }
    const createdMs = Date.parse(at);
    let match: number | null = null;
    for (const index of unused) {
      const hook = hooks[index]!;
      if (!samePullRequest(pullRequestOf(hook), pullRequest)) continue;
      const after = Date.parse(hook.occurredAt) - createdMs;
      if (after < -CLOCK_SKEW_MS || after > HOOK_RECORD_WINDOW_MS) continue;
      const best = match === null ? null : Date.parse(hooks[match]!.occurredAt) - createdMs;
      if (best === null || Math.abs(after) < Math.abs(best)) match = index;
    }
    if (match !== null) {
      unused.delete(match);
      attributed.push({ pullRequest, at, authorAgentId: hooks[match]!.agentId, source: "hook" });
    } else if (now.getTime() - createdMs > HOOK_RECORD_WINDOW_MS)
      attributed.push({ pullRequest, at, authorAgentId: null, source: "poll" });
  }
  for (const index of unused) {
    const hook = hooks[index]!;
    attributed.push({
      pullRequest: pullRequestOf(hook),
      at: hook.occurredAt,
      authorAgentId: hook.agentId,
      source: "hook",
    });
  }
  return attributed.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
}

/**
 * The reviews and comments on one pull request, as a `review_commented` wait reads them: every
 * one, attributed, with where its author came from.
 */
export function reviewCommentsOn(
  observations: readonly ForgeObservation[],
  pullRequest: { readonly repository: string; readonly number: number },
  now: Date,
): { at: string; authorAgentId: string | null; source: "hook" | "poll" }[] {
  return attributedComments(observations, now)
    .filter((comment) => samePullRequest(comment.pullRequest, pullRequest))
    .map(({ at, authorAgentId, source }) => ({ at, authorAgentId, source }));
}

function pullRequestOf(record: ForgeObservation): AttributedComment["pullRequest"] {
  const anchor = record.anchor as Extract<ForgeObservationAnchor, { kind: "pull_request" }>;
  return { repository: anchor.repository, number: anchor.number };
}

function samePullRequest(
  left: AttributedComment["pullRequest"],
  right: AttributedComment["pullRequest"],
): boolean {
  return (
    left.number === right.number && left.repository.toLowerCase() === right.repository.toLowerCase()
  );
}
