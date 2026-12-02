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

/**
 * A forge call a session made that Lervo could not read exactly, such as a `curl` to the API or a
 * `gh` subcommand it does not know: an execution window with no pull request, from a hook only.
 */
export const FORGE_CALL_WINDOW = "forge_call";

export interface ForgeObservation {
  /** The pull request or tag; null for an execution window (`forge_call`). */
  readonly anchor: ForgeObservationAnchor | null;
  readonly event: ObservedForgeEventName | typeof FORGE_CALL_WINDOW;
  /**
   * The agent whose session made it, from the session's launch record; null for a hook record of a
   * session without one, and for every poll record.
   */
  readonly agentId: string | null;
  readonly source: "hook" | "poll";
  /**
   * For a poll record, when the forge made the review or comment. For a hook record, when its
   * command started: the `PreToolUse` hook records it before the command runs.
   */
  readonly occurredAt: string;
  /** For a hook record: when its command ended, from `PostToolUse`; absent while it runs. */
  readonly endedAt?: string;
  /** For a hook record: the provider's tool call, so its end closes the record its start opened. */
  readonly toolUseId?: string;
  /** For a poll record: the review's or comment's forge ID, so a later poll adds it once. */
  readonly forgeId?: string;
  /** For a poll record: whether the forge account Lervo's sessions post as wrote it. */
  readonly ownAccount?: boolean;
  /**
   * For a window: its session's launch record did not read, so it may be any agent's. It names no
   * agent, yet hides comments as an agent's window does.
   */
  readonly sessionUnknown?: true;
}

/** Observations kept: the newest 512, none older than 7 days. */
export const FORGE_OBSERVATION_LIMIT = 512;
export const FORGE_OBSERVATION_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const AGENT_ID = /^agt_[a-f0-9]{24}$/u;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/u;
const TAG_NAME = /^[\w.-]{1,128}$/u;
const FORGE_ID = /^[\w=-]{1,128}$/u;
const TOOL_USE_ID = /^[\w.:-]{1,512}$/u;
const EVENTS: readonly ObservedForgeEventName[] = [
  "pr_merged",
  "pr_closed",
  "review_commented",
  "tag_published",
];

/**
 * The hook's records of a command's events whose pull request or tag is known exactly: at the
 * command's start, open, with its tool call to close them at its end; or, when the provider gives
 * no start, at its end only.
 */
export function hookObservations(
  events: readonly ObservedForgeEvent[],
  toolUseId: string | null = null,
): ForgeObservation[] {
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
            ...(toolUseId === null ? {} : { toolUseId }),
          },
        ],
  );
}

/**
 * The execution window of a forge call Lervo could not read exactly: at its start, open, with its
 * tool call to close it; or, when the provider gives no start, at its end only.
 */
export function forgeCallWindow(
  agentId: string | null,
  occurredAt: string,
  toolUseId: string | null = null,
): ForgeObservation {
  return {
    anchor: null,
    event: FORGE_CALL_WINDOW,
    agentId,
    source: "hook",
    occurredAt,
    ...(toolUseId === null ? {} : { toolUseId }),
  };
}

/**
 * The execution window of a forge call by a session whose launch record does not read: it could
 * be any agent's, so it hides the shared account's comments as an agent's window does.
 */
export function unknownSessionWindow(
  occurredAt: string,
  toolUseId: string | null = null,
): ForgeObservation {
  return { ...forgeCallWindow(null, occurredAt, toolUseId), sessionUnknown: true };
}

/**
 * What an observation handler leaves before it records a forge call, and clears once the record is
 * written (`pli_c0efda37`). A handler that failed, timed out, or could not take the file's lock
 * leaves it behind: the call may have posted, and no record says whose it was.
 */
export interface ForgeObservationMarker {
  /** When the handler ran: the call's start (`start`) or its end (`end`). */
  readonly occurredAt: string;
  readonly phase: "start" | "end";
}

/** A marker from the file, or null when it is not one. */
export function parseForgeObservationMarker(value: unknown): ForgeObservationMarker | null {
  if (value === null || typeof value !== "object") return null;
  const marker = value as Record<string, unknown>;
  if (typeof marker.occurredAt !== "string" || !Number.isFinite(Date.parse(marker.occurredAt)))
    return null;
  if (marker.phase !== "start" && marker.phase !== "end") return null;
  return { occurredAt: marker.occurredAt, phase: marker.phase };
}

/**
 * A marker left behind, as the window of an unknown session over the time its call could have
 * posted: the 15 minutes after a start, as an open record covers, or the 2 minutes before an end,
 * as a record written only at the end covers. It hides the shared account's comments then.
 */
export function forgeObservationMarkerWindow(marker: ForgeObservationMarker): ForgeObservation {
  const window = unknownSessionWindow(marker.occurredAt);
  if (marker.phase === "end") return window;
  const endedAt = new Date(Date.parse(marker.occurredAt) + OPEN_HOOK_RECORD_MS).toISOString();
  return { ...window, endedAt };
}

/** The records with the open hook records of `toolUseId` closed at `endedAt`. */
export function closeHookObservations(
  observations: readonly ForgeObservation[],
  toolUseId: string,
  endedAt: string,
): ForgeObservation[] {
  return observations.map((record) =>
    record.source === "hook" && record.toolUseId === toolUseId && record.endedAt === undefined
      ? { ...record, endedAt }
      : record,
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
  // A window names no pull request, and only a session's hook records one.
  const window =
    record.event === FORGE_CALL_WINDOW && record.anchor === null && record.source === "hook";
  const valid =
    (window || (validAnchor && EVENTS.includes(record.event as ObservedForgeEventName))) &&
    (record.agentId === null ||
      (typeof record.agentId === "string" && AGENT_ID.test(record.agentId))) &&
    (record.source === "hook" || record.source === "poll") &&
    typeof record.occurredAt === "string" &&
    Number.isFinite(Date.parse(record.occurredAt)) &&
    (record.forgeId === undefined ||
      (typeof record.forgeId === "string" && FORGE_ID.test(record.forgeId))) &&
    (record.ownAccount === undefined || typeof record.ownAccount === "boolean") &&
    (record.sessionUnknown === undefined ||
      (record.sessionUnknown === true && window && record.agentId === null)) &&
    (record.endedAt === undefined ||
      (typeof record.endedAt === "string" && Number.isFinite(Date.parse(record.endedAt)))) &&
    (record.toolUseId === undefined ||
      (typeof record.toolUseId === "string" && TOOL_USE_ID.test(record.toolUseId)));
  if (!valid) return null;
  const parsed: ForgeObservation = {
    anchor:
      anchor == null
        ? null
        : anchor.kind === "pull_request"
          ? {
              kind: "pull_request",
              repository: anchor.repository as string,
              number: anchor.number as number,
            }
          : { kind: "tag", name: anchor.name as string },
    event: record.event as ForgeObservation["event"],
    agentId: record.agentId as string | null,
    source: record.source as "hook" | "poll",
    occurredAt: record.occurredAt as string,
    ...(record.forgeId === undefined ? {} : { forgeId: record.forgeId as string }),
    ...(record.ownAccount === undefined ? {} : { ownAccount: record.ownAccount as boolean }),
    ...(record.endedAt === undefined ? {} : { endedAt: record.endedAt as string }),
    ...(record.toolUseId === undefined ? {} : { toolUseId: record.toolUseId as string }),
    ...(record.sessionUnknown === true ? { sessionUnknown: true as const } : {}),
  };
  return parsed;
}

/**
 * The observation log as the host keeps it: its records, oldest first, and what its bound did.
 */
export interface ForgeObservationLog {
  readonly observations: readonly ForgeObservation[];
  /**
   * When the newest hook record or window the bound ever dropped ended, or null. A polled comment
   * of the shared account no later than this may be one whose record is gone, so it is never taken
   * as someone else's.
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
 * How long a hook record whose command never reported its end stays open. A shell call cannot run
 * longer than the provider lets it; past this, the record names nothing more.
 */
export const OPEN_HOOK_RECORD_MS = 15 * 60_000;

/** When a hook record's command ended, or the latest it could have while it stayed open. */
export function hookRecordEnd(record: ForgeObservation): number {
  if (record.endedAt !== undefined) return Date.parse(record.endedAt);
  const start = Date.parse(record.occurredAt);
  return record.toolUseId === undefined ? start : start + OPEN_HOOK_RECORD_MS;
}

/**
 * The log after `added` joins it: a poll record once per forge ID, nothing older than 7 days
 * except a hook record after `keepHooksAfter`, and the newest 512, oldest dropped first. Each
 * hook record or window dropped moves `hookEvictedThrough` to its end.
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
  let evicted = log.hookEvictedThrough === null ? null : Date.parse(log.hookEvictedThrough);
  for (const record of all)
    if (record.source === "hook" && !retained.has(record))
      evicted = Math.max(evicted ?? -Infinity, hookRecordEnd(record));
  return {
    observations,
    hookEvictedThrough: evicted === null ? null : new Date(evicted).toISOString(),
    keepHooksAfter: log.keepHooksAfter,
  };
}
