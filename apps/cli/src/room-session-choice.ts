// Which of an agent's sessions in a conversation a join continues (Lervo ADE rooms, "Joining").
import { agentSessionRecords } from "./hosted-launch-conversations.js";
import { readContinuedSessions, type HostedLaunchRecord } from "./hosted-launch-records.js";
import type { RunningSessions } from "./running-sessions.js";
import { lastWorkedWithContinued } from "./session-lineage.js";

/** What the room knows that a join's choice of session needs. */
export interface RoomJoinKnowledge {
  /**
   * Of an agent's sessions in a conversation, the one that works now or worked last, as the
   * resident core knows it, or null when it knows none of them.
   */
  readonly working: (
    workspaceId: string,
    agentId: string,
    sessionIds: readonly string[],
  ) => Promise<string | null>;
}

/**
 * The agent's session in the conversation that the join continues instead of the one its newest
 * record names, so a turn reaches the session that works and no second session starts beside it
 * (Lervo ADE rooms, "Joining"):
 * 1. a session the session host says runs (`runningSessionIds`). Of several, the one that works
 *    now or worked last, else the one prepared last;
 * 2. else one another session host claims (`claimedSessionDigests`), chosen the same way. The
 *    session host then refuses to start it, and nothing starts in its place;
 * 3. else, of the agent's several sessions, the one that worked last, as the core knows it.
 * Only the agent's own sessions in this conversation count, by its launch records. Undefined
 * when none names one, and the newest record decides as before.
 */
export async function chosenRecord(
  path: string,
  workspaceId: string,
  agentId: string,
  running: RunningSessions,
  room: RoomJoinKnowledge | undefined,
): Promise<{ record: HostedLaunchRecord; runs: boolean } | undefined> {
  const records = await agentSessionRecords(path, workspaceId, agentId);
  const continued = await readContinuedSessions(path);
  const worked = async (among: readonly HostedLaunchRecord[]) => {
    const sessionId = await lastWorkedWithContinued(
      among.map((record) => record.sessionId),
      continued,
      async (sessionIds) => (await room?.working(workspaceId, agentId, sessionIds)) ?? null,
    );
    return among.find((record) => record.sessionId === sessionId);
  };
  for (const runs of [running.here, running.elsewhere]) {
    const among = records.filter((record) => runs(record.sessionId));
    const record = among.length === 1 ? among[0] : ((await worked(among)) ?? among.at(-1));
    if (record !== undefined) return { record, runs: true };
  }
  const last = records.length > 1 ? await worked(records) : undefined;
  return last === undefined ? undefined : { record: last, runs: false };
}
