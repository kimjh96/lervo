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
 * The observation log as the host keeps it: its records, oldest first, and what its bound did.
 */
export interface ForgeObservationLog {
  readonly observations: readonly ForgeObservation[];
  /**
   * The newest `occurredAt` of a hook record the bound ever dropped, or null. A polled comment of
   * the shared forge account no later than this may be one whose hook record is gone.
   */
  readonly hookEvictedThrough: string | null;
  /**
   * The oldest `since` of an open `review_commented` wait, which event resume keeps current, or
   * null. A hook record after it outlives the 7-day bound while the log is under 512 records.
   */
  readonly keepHooksAfter: string | null;
}

export const EMPTY_FORGE_OBSERVATION_LOG: ForgeObservationLog = {
  observations: [],
  hookEvictedThrough: null,
  keepHooksAfter: null,
};

/**
 * The log after `added` joins it: a poll record once per forge ID, nothing older than 7 days
 * except a hook record after `keepHooksAfter`, and the newest 512, oldest dropped first. Each
 * hook record dropped moves `hookEvictedThrough` forward.
 */
export function retainForgeObservations(
  log: ForgeObservationLog,
  added: readonly ForgeObservation[],
  now: Date,
): ForgeObservationLog {
  const polled = new Set(
    log.observations.flatMap((record) => (record.forgeId === undefined ? [] : [record.forgeId])),
  );
  const fresh = added.filter((record) => {
    if (record.forgeId === undefined) return true;
    if (polled.has(record.forgeId)) return false;
    polled.add(record.forgeId);
    return true;
  });
  const oldest = now.getTime() - FORGE_OBSERVATION_AGE_MS;
  const keepAfter = log.keepHooksAfter === null ? null : Date.parse(log.keepHooksAfter);
  const kept = (record: ForgeObservation) =>
    Date.parse(record.occurredAt) >= oldest ||
    (record.source === "hook" && keepAfter !== null && Date.parse(record.occurredAt) > keepAfter);
  const all = [...log.observations, ...fresh].sort(
    (left, right) => Date.parse(left.occurredAt) - Date.parse(right.occurredAt),
  );
  const observations = all.filter(kept).slice(-FORGE_OBSERVATION_LIMIT);
  const retained = new Set(observations);
  const dropped = all.filter((record) => !retained.has(record));
  let hookEvictedThrough = log.hookEvictedThrough;
  for (const record of dropped)
    if (
      record.source === "hook" &&
      (hookEvictedThrough === null ||
        Date.parse(record.occurredAt) > Date.parse(hookEvictedThrough))
    )
      hookEvictedThrough = record.occurredAt;
  return { observations, hookEvictedThrough, keepHooksAfter: log.keepHooksAfter };
}
