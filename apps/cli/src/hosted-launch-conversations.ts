// Queries over the kept launch records that answer who takes part in a conversation: the
// conversations an agent leads or started, each agent's sessions in a conversation, its member
// workspaces, and its sub-conversations. The records themselves, their storage, and the
// predicates on one record stay in hosted-launch-records.ts.
import {
  conversationOf,
  isConversationLead,
  leadsItsWorkspace,
  readHostedLaunchRecords,
  type HostedLaunchRecord,
} from "./hosted-launch-records.js";

/**
 * The conversations `agentId` leads, by workspace ID, newest first: those whose launch records name
 * it with write access. A joined agent's read-access records and a member's workspace in another
 * agent's conversation (ADR-0661) are not its own conversations.
 */
export async function conversationsLedBy(path: string, agentId: string): Promise<string[]> {
  const led = (await readHostedLaunchRecords(path)).filter(
    (record) => record.agentId === agentId && leadsItsWorkspace(record),
  );
  return [...new Set(led.map((record) => record.workspaceId).reverse())];
}

/** The kept records of conversations `agentId` started (Lervo ADE rooms, slice 2). */
export async function conversationsStartedBy(
  path: string,
  agentId: string,
): Promise<HostedLaunchRecord[]> {
  return (await readHostedLaunchRecords(path)).filter((record) => record.startedBy === agentId);
}

/**
 * The newest record of each agent's session in the conversation `workspaceId`: its lead's, then
 * each member's, in the order the agents joined. A member's record names its own workspace and
 * the conversation as `room` (ADR-0661). A conversation started without agents has none.
 */
export async function roomSessionRecords(
  path: string,
  workspaceId: string,
): Promise<HostedLaunchRecord[]> {
  const newest = new Map<string, HostedLaunchRecord>();
  for (const record of await readHostedLaunchRecords(path))
    if (conversationOf(record) === workspaceId && record.agentId !== undefined) {
      // A re-inserted key keeps its first place, so an agent stays where it joined.
      newest.set(record.agentId, record);
    }
  return [...newest.values()].sort(
    (a, b) =>
      Number(!isConversationLead(a, workspaceId)) - Number(!isConversationLead(b, workspaceId)),
  );
}

/**
 * Every session each agent has in the conversation `workspaceId`, oldest first by the session's
 * newest record, so an agent's last session is the one {@link roomSessionRecords} names. An agent
 * gains a second session when it joins again, such as after its member worktree was removed.
 */
export async function roomSessionsByAgent(
  path: string,
  workspaceId: string,
): Promise<Map<string, string[]>> {
  const sessions = new Map<string, string[]>();
  for (const record of await readHostedLaunchRecords(path)) {
    if (conversationOf(record) !== workspaceId || record.agentId === undefined) continue;
    const others = (sessions.get(record.agentId) ?? []).filter((id) => id !== record.sessionId);
    sessions.set(record.agentId, [...others, record.sessionId]);
  }
  return sessions;
}

/**
 * The newest record of each session `agentId` has in the conversation `workspaceId`, oldest
 * first, so the last is the one {@link roomSessionRecords} names.
 */
export async function agentSessionRecords(
  path: string,
  workspaceId: string,
  agentId: string,
): Promise<HostedLaunchRecord[]> {
  const newest = new Map<string, HostedLaunchRecord>();
  for (const record of await readHostedLaunchRecords(path))
    if (conversationOf(record) === workspaceId && record.agentId === agentId) {
      // A session prepared again moves to the end.
      newest.delete(record.sessionId);
      newest.set(record.sessionId, record);
    }
  return [...newest.values()];
}

/** The member workspaces of the conversation `workspaceId`, by their own workspace IDs. */
export async function memberWorkspacesOf(path: string, workspaceId: string): Promise<string[]> {
  return [
    ...new Set(
      (await readHostedLaunchRecords(path))
        .filter((record) => record.room === workspaceId)
        .map((record) => record.workspaceId),
    ),
  ];
}

/** Whether the host dropped a member's last record, so `memberWorkspacesOf` may not name them all. */
export async function membersForgotten(path: string, workspaceId: string): Promise<boolean> {
  return (await readHostedLaunchRecords(path)).some(
    (record) => conversationOf(record) === workspaceId && record.membersForgotten === true,
  );
}

/** Every session the kept records name for `workspaceId`, oldest first. */
export async function hostedSessionsOfWorkspace(
  path: string,
  workspaceId: string,
): Promise<string[]> {
  return [
    ...new Set(
      (await readHostedLaunchRecords(path))
        .filter((record) => record.workspaceId === workspaceId)
        .map((record) => record.sessionId),
    ),
  ];
}

/**
 * The newest lead record of each sub-conversation of `workspaceId` (ADR-0666), newest first: the
 * conversations its agents started from it.
 */
export async function subConversationsOf(
  path: string,
  workspaceId: string,
): Promise<HostedLaunchRecord[]> {
  const newest = new Map<string, HostedLaunchRecord>();
  for (const record of await readHostedLaunchRecords(path))
    if (record.parent === workspaceId && leadsItsWorkspace(record))
      newest.set(record.workspaceId, record);
  return [...newest.values()].reverse();
}

/**
 * The nearest open conversation above a sub-conversation (ADR-0666), passing the ones that were
 * removed. Null when there is none, or when the host no longer keeps the record that says so.
 */
export function openConversationAbove(
  records: readonly HostedLaunchRecord[],
  { workspaceId, parent }: Pick<HostedLaunchRecord, "workspaceId" | "parent">,
): string | null {
  const seen = new Set([workspaceId]);
  for (let above = parent; above !== undefined && !seen.has(above);) {
    seen.add(above);
    const id = above;
    const lead = records.findLast((record) => isConversationLead(record, id));
    if (lead === undefined) return null;
    if (lead.retiredAt === undefined) return id;
    above = lead.parent;
  }
  return null;
}
