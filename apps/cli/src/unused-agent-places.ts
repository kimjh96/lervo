// Which worktrees Lervo made for agents no session works in any more, though no conversation closed
// (ADR-0869). An agent works in one place of a conversation, the one its newest launch record names.
// It got a second one whenever its first read as gone, and the first stayed; and a launch record
// past the host's bound took with it the only thing that found its worktree again.
import type { ConversationCheckout } from "@lervo/agent-workforce";

import {
  conversationOf,
  leadsItsWorkspace,
  type HostedLaunchRecord,
} from "./hosted-launch-records.js";
import type { UnusedPlace } from "./hosted-workspace-retire.js";

/** How long nothing may have been prepared in a place before it counts as left. */
export const UNUSED_PLACE_REST_MS = 24 * 60 * 60 * 1000;

/** What is known of one project's places. Every path is a real path. */
export interface PlacesReading {
  readonly projectId: string;
  /** The host's launch records, oldest first. */
  readonly records: readonly HostedLaunchRecord[];
  /** When the records began without the ones before; null when none are known to be missing. */
  readonly recordsSince: string | null;
  /** The workspaces and conversations whose launch records left only because the bound was full. */
  readonly evicted: ReadonlySet<string>;
  readonly checkouts: readonly ConversationCheckout[];
  /** The worktree of each launch record's branch, while Git registers it. */
  readonly worktreeOf: ReadonlyMap<string, string>;
  /** The registered worktrees at a path Lervo derives, each with the branch it was made for. */
  readonly made: ReadonlyMap<string, string>;
  /** Whether an open record of work names anyone in the conversation. */
  holdsWork(conversationId: string): boolean;
  readonly now: Date;
}

export interface UnusedPlaces {
  readonly unused: readonly UnusedPlace[];
  /**
   * Worktrees at a path of Lervo's that nothing says whose they were, or whose launch record may
   * have been lost, so nothing closes them.
   */
  readonly unowned: readonly string[];
}

const rested = (since: string, now: Date) =>
  now.getTime() - Date.parse(since) >= UNUSED_PLACE_REST_MS;

/** Whether a conversation began while the records were kept, so a missing one is really gone. */
const recordedFrom = (since: string | null, startedAt: string) =>
  since === null || Date.parse(startedAt) >= Date.parse(since);

const agentKey = (record: HostedLaunchRecord) =>
  JSON.stringify([conversationOf(record), record.agentId]);

/** Members' places in open conversations whose agent works in a newer place of the same one. */
function superseded({ projectId, records, worktreeOf, made, now }: PlacesReading): UnusedPlace[] {
  const own = records.filter((record) => record.projectId === projectId);
  const open = new Map<string, boolean>();
  const newest = new Map<string, HostedLaunchRecord>();
  const places = new Map<string, HostedLaunchRecord>();
  for (const record of own) {
    if (leadsItsWorkspace(record)) open.set(record.workspaceId, record.retiredAt === undefined);
    // One that only reads works in the lead's worktree, not in a place of its own.
    if (record.access !== undefined) continue;
    newest.set(agentKey(record), record);
    if (record.room !== undefined && record.agentId !== undefined)
      places.set(record.workspaceId, record);
  }
  const current = [...newest.values()].filter((record) => record.retiredAt === undefined);
  const worksIn = new Set(current.map(({ branch }) => worktreeOf.get(branch)));
  return [...places.values()].flatMap((record) => {
    const worktree = worktreeOf.get(record.branch);
    const latest = newest.get(agentKey(record));
    if (worktree === undefined || worksIn.has(worktree) || latest === undefined) return [];
    // Someone may have the branch checked out in a folder of their own, once Lervo's is gone.
    if (made.get(worktree) !== record.branch) return [];
    // Without a place of its own to go on in, the agent comes back to this one.
    if (latest.retiredAt !== undefined || !worktreeOf.has(latest.branch)) return [];
    const { workspaceId, branch, room, preparedAt } = record;
    if (room === undefined || open.get(room) !== true || !rested(preparedAt, now)) return [];
    return [{ place: { workspaceId, projectId, branch, room }, worktree }];
  });
}

/** Lervo's worktrees no launch record names, so no session can be opened in them again. */
function unrecorded(reading: PlacesReading): UnusedPlaces {
  const { projectId, records, evicted, checkouts, worktreeOf, made, now } = reading;
  const recorded = new Set(worktreeOf.values());
  const named = new Set(
    records.flatMap(({ workspaceId, room, parent }) => [workspaceId, room, parent]),
  );
  const unused: UnusedPlace[] = [];
  const unowned: string[] = [];
  for (const [worktree, branch] of made) {
    if (recorded.has(worktree)) continue;
    const own = checkouts.filter(({ path }) => path === worktree);
    const [workspaceId, ...others] = new Set(own.map(({ conversationId }) => conversationId));
    if (workspaceId === undefined || others.length > 0) {
      unowned.push(worktree);
      continue;
    }
    // A conversation something still names is not over, whatever became of its own record.
    if (named.has(workspaceId) || evicted.has(workspaceId) || reading.holdsWork(workspaceId))
      continue;
    if (!own.every(({ startedAt }) => recordedFrom(reading.recordsSince, startedAt))) {
      unowned.push(worktree);
      continue;
    }
    if (own.every(({ updatedAt }) => rested(updatedAt, now)))
      unused.push({ place: { workspaceId, projectId, branch }, worktree });
  }
  return { unused, unowned };
}

export function unusedPlaces(reading: PlacesReading): UnusedPlaces {
  const { unused, unowned } = unrecorded(reading);
  return { unused: [...superseded(reading), ...unused], unowned };
}
