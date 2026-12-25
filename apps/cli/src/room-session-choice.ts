// Which of an agent's sessions in a conversation a join continues (Lervo ADE rooms, "Joining").
import { agentSessionRecords } from "./hosted-launch-conversations.js";
import { readContinuedSessions, type HostedLaunchRecord } from "./hosted-launch-records.js";
import { lastWorkedWithContinued } from "./session-lineage.js";

/** The most sessions `runningSessionIds` names; a longer list is ignored. */
export const MAXIMUM_RUNNING_SESSIONS = 256;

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
 * The sessions the session host says run, from `runningSessionIds`: every session it runs,
 * whatever conversation each belongs to. Anything but an array of at most
 * {@link MAXIMUM_RUNNING_SESSIONS} strings is ignored, and the join goes on as without it. The
 * list is used for this one answer: nothing stores it and no event carries it.
 */
function runningSessions(arguments_: Record<string, unknown>): ReadonlySet<string> {
  const listed = arguments_.runningSessionIds;
  if (!Array.isArray(listed) || listed.length > MAXIMUM_RUNNING_SESSIONS) return new Set();
  return new Set(listed.filter((item): item is string => typeof item === "string"));
}

/**
 * The agent's session in the conversation that the join continues instead of the one its newest
 * record names, so a turn reaches the session that works and no second session starts beside it
 * (Lervo ADE rooms, "Joining"):
 * 1. a session the session host says runs (`runningSessionIds`). Of several, the one that works
 *    now or worked last, else the one prepared last;
 * 2. else, of the agent's several sessions, the one that worked last, as the core knows it.
 * Only the agent's own sessions in this conversation count, by its launch records. Undefined
 * when neither names one, and the newest record decides as before.
 */
export async function chosenRecord(
  path: string,
  workspaceId: string,
  agentId: string,
  arguments_: Record<string, unknown>,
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
  const listed = runningSessions(arguments_);
  const running = records.filter((record) => listed.has(record.sessionId));
  const runs = running.length === 1 ? running[0] : ((await worked(running)) ?? running.at(-1));
  if (runs !== undefined) return { record: runs, runs: true };
  const last = records.length > 1 ? await worked(records) : undefined;
  return last === undefined ? undefined : { record: last, runs: false };
}
