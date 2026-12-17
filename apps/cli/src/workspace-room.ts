// An agent joining a conversation, and where the owner's turn goes (Lervo ADE rooms).
import { randomUUID } from "node:crypto";

import type { HostedLaunch } from "@lervo/adapter-contract";
import { MAXIMUM_ROOM_AGENTS } from "@lervo/session-host-contract";

import { CommandFailure } from "./command-error-output.js";
import {
  agentSessionRecords,
  isConversationLead,
  launchArgumentDigest,
  listedTime,
  roomSessionRecords,
  type HostedLaunchRecord,
} from "./hosted-launch-records.js";
import { launchPreparedEvent, type HostedSessionEventOutcome } from "./hosted-session-events.js";
import { planSessionLaunch } from "./hosted-session-rotation.js";
import {
  hostedSessionHooks,
  settingsFileDigest,
  writeHostedSessionSettings,
} from "./hosted-session-settings.js";
import { hostedTerminalHooks, writtenTerminalHooks } from "./hosted-terminal-hooks.js";
import { mentionedAgents } from "./room-mentions.js";
import { dropPendingStart, pendingStart, pendingStartsPath } from "./room-starts.js";
import {
  locateWorkspaceSession,
  recordEvents,
  recordLaunch,
  startWorkspaceFromInstruction,
} from "./workspace-launch-service.js";
import { teamAgents } from "./workspace-participants.js";
import {
  absentWorktree,
  foreignWorktreeFailure,
  unstartableWorktreePath,
  worktreeOfRecord,
  type AbsentWorktree,
} from "./workspace-worktree.js";
import { workstreamTitle } from "./workstream-title.js";
import { prepareLaunchWithSessionPrompt } from "./hosted-session-prompt.js";
import { agentLaunchModel } from "./agent-launch-model.js";

const AGENT_ID = /^agt_[a-f0-9]{24}$/u;

export interface RoomJoinResult {
  schemaVersion: 1;
  status: "joined";
  workspaceId: string;
  sessionId: string;
  agentId: string;
  provider: string;
  resumed: boolean;
  transcript: boolean;
  launch: HostedLaunch;
  hostedEvents: HostedSessionEventOutcome | "unavailable";
  /**
   * The conversation's own session: its lead, opening from the first turn of a conversation that
   * started for it, or resuming to receive a turn, such as work a teammate sent (ADR-0657).
   */
  lead?: true;
  /**
   * The agent's earlier session, which this new session continues because its provider record
   * reached the bound (ADR-0821). The session host keeps that session's conversation as this
   * one's.
   */
  continues?: string;
  /**
   * The session's worktree could not be found, and why. Only a join that answers a session the
   * session host says runs carries it: the launch then cannot start, and the running process is
   * kept.
   */
  worktree?: AbsentWorktree;
}

function stringArgument(arguments_: Record<string, unknown>, name: string): string {
  const value = arguments_[name];
  if (typeof value !== "string" || value.length === 0 || value.length > 65_536)
    throw new CommandFailure("room_request_invalid", `${name} must be a non-empty string.`);
  return value;
}

/**
 * The turn a new session of the agent starts from. A join without one only resumes, as the ADE's
 * reopening of a conversation's members does, so an agent with nothing to resume here refuses
 * with `room_resume_unavailable`: a turn that mentions it starts it again.
 */
function instructionArgument(arguments_: Record<string, unknown>): string {
  if (arguments_.instruction === undefined)
    throw new CommandFailure(
      "room_resume_unavailable",
      "The agent has no session here to resume; a turn that mentions it starts it again.",
    );
  return stringArgument(arguments_, "instruction");
}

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
async function chosenRecord(
  path: string,
  workspaceId: string,
  agentId: string,
  arguments_: Record<string, unknown>,
  room: RoomJoinKnowledge | undefined,
): Promise<{ record: HostedLaunchRecord; runs: boolean } | undefined> {
  const records = await agentSessionRecords(path, workspaceId, agentId);
  const worked = async (among: readonly HostedLaunchRecord[]) => {
    const sessionIds = among.map((record) => record.sessionId);
    const sessionId = (await room?.working(workspaceId, agentId, sessionIds)) ?? null;
    return among.find((record) => record.sessionId === sessionId);
  };
  const listed = runningSessions(arguments_);
  const running = records.filter((record) => listed.has(record.sessionId));
  const runs = running.length === 1 ? running[0] : ((await worked(running)) ?? running.at(-1));
  if (runs !== undefined) return { record: runs, runs: true };
  const last = records.length > 1 ? await worked(records) : undefined;
  return last === undefined ? undefined : { record: last, runs: false };
}

/**
 * Prepares an agent's session in a conversation (Lervo ADE rooms, "The core link and the session
 * host"). An agent with a session there continues it. Any other active team agent joins as a
 * member: Lervo prepares its own member workspace, where its new session writes, starting from
 * `instruction` (ADR-0661). Without `instruction`, the join only resumes.
 */
export async function joinWorkspaceRoom(
  arguments_: Record<string, unknown>,
  room?: RoomJoinKnowledge,
): Promise<RoomJoinResult> {
  const workspaceId = stringArgument(arguments_, "workspaceId");
  const agentId = stringArgument(arguments_, "agentId");
  if (!AGENT_ID.test(agentId))
    throw new CommandFailure("room_request_invalid", "agentId must be an agent ID.");
  const located = await locateWorkspaceSession(workspaceId);
  if (located.previous.conversationMode !== "native")
    throw new CommandFailure(
      "room_mode_unsupported",
      "Agents join only a conversation in the native mode.",
    );
  const sessions = await roomSessionRecords(located.path, workspaceId);
  const newest = sessions.find((record) => record.agentId === agentId);
  // Only a provider that resumes can continue a session it is told of: for any other, a join
  // starts a new session, so the list and what the core knows are ignored.
  const chosen = located.adapter.capabilities.resume
    ? await chosenRecord(located.path, workspaceId, agentId, arguments_, room)
    : undefined;
  const runs = chosen?.runs === true;
  const worktreeOf = (record: HostedLaunchRecord) =>
    record.room === undefined
      ? Promise.resolve(located.workingDirectory)
      : worktreeOfRecord(located.repositoryRoot, record);
  // A session the session host says runs is the answer, whatever else is true. One that only
  // worked last gives way to the newest record when its worktree is gone.
  const kept = chosen !== undefined && (runs || (await worktreeOf(chosen.record)) !== null);
  const own = kept ? chosen.record : newest;
  if (own === undefined) {
    if (!(await teamAgents(located.repositoryRoot)).some((agent) => agent.agentId === agentId))
      throw new CommandFailure(
        "mention_target_inactive",
        `${agentId} is not an active agent of the project's team.`,
      );
    if (sessions.length >= MAXIMUM_ROOM_AGENTS)
      throw new CommandFailure(
        "room_full",
        `A conversation holds at most ${MAXIMUM_ROOM_AGENTS} agents.`,
      );
    return joinAsMember(workspaceId, agentId, located, instructionArgument(arguments_));
  }
  // A member that joined before members worked in their own workspaces read only. It joins again
  // as a member with the turn it receives, so it can do the work asked of it here (ADR-0664),
  // but never while its session runs: the turn then goes to the running session.
  const instruction = arguments_.instruction;
  if (!runs && own.access === "read" && typeof instruction === "string" && instruction.length > 0)
    return joinAsMember(workspaceId, agentId, located, instructionArgument(arguments_));
  const worktree = await worktreeOf(own);
  if (worktree !== null)
    return continueSession(arguments_, own, { ...located, workingDirectory: worktree }, runs);
  // A member whose worktree is gone is prepared again, unless its session runs: the session
  // host keeps the running process and ignores the launch, and the answer says why.
  const absent = await absentWorktree(located.repositoryRoot, own);
  if (!runs) {
    // A directory the repository does not list may hold the member's work: nothing is prepared
    // beside it, and the failure says what stands there.
    if (absent === "foreign") throw foreignWorktreeFailure(located.repositoryRoot, own);
    return joinAsMember(workspaceId, agentId, located, instructionArgument(arguments_));
  }
  // The launch must start nothing: not in a directory that may hold the member's work, and not
  // at a path where one could be made meanwhile. It names a path where no directory can be.
  const workingDirectory = unstartableWorktreePath();
  const joined = await continueSession(arguments_, own, { ...located, workingDirectory }, runs);
  return { ...joined, worktree: absent };
}

type LocatedConversation = Awaited<ReturnType<typeof locateWorkspaceSession>>;

/**
 * Starts `agentId`'s member workspace of the conversation (ADR-0661): its own worktree, branch,
 * and coordination, from the fetched upstream tip, with a new session that writes there.
 */
async function joinAsMember(
  workspaceId: string,
  agentId: string,
  conversation: LocatedConversation,
  instruction: string,
): Promise<RoomJoinResult> {
  const { previous, workingDirectory, repositoryRoot } = conversation;
  const member = (await teamAgents(repositoryRoot)).find((agent) => agent.agentId === agentId);
  const topic = (await workstreamTitle(workingDirectory)) ?? previous.branch;
  const started = await startWorkspaceFromInstruction({
    repository: previous.projectId,
    provider: previous.provider,
    mode: "native",
    instruction,
    participants: [agentId],
    title: `${member?.displayName ?? agentId}: ${topic}`,
    room: workspaceId,
    ...(previous.questions === true ? { questions: true } : {}),
  });
  return {
    schemaVersion: 1,
    status: "joined",
    workspaceId,
    sessionId: started.sessionId,
    agentId,
    provider: started.provider,
    resumed: false,
    transcript: false,
    launch: started.launch,
    hostedEvents: started.hostedEvents,
  };
}

/**
 * Prepares the launch that continues `own`, an agent's session in the conversation, in
 * `conversation.workingDirectory`: the lead's worktree for the lead and a joined agent that reads,
 * or a member's own worktree.
 */
async function continueSession(
  arguments_: Record<string, unknown>,
  own: HostedLaunchRecord,
  conversation: LocatedConversation,
  runs = false,
): Promise<RoomJoinResult> {
  const { previous, workingDirectory, adapter, repositoryRoot } = conversation;
  const workspaceId = previous.workspaceId;
  const agentId = own.agentId!;
  const leads = isConversationLead(own, workspaceId);
  // The lead of a conversation it started opens its prepared session from the delivered turn.
  const starting = leads ? await pendingStart(pendingStartsPath(), workspaceId, agentId) : null;
  // A session that keeps its ID resumes when it runs, or when the provider holds a record of it
  // under the bound: one that never ran starts under its ID, and one whose record reached the
  // bound starts under a new ID that continues it (ADR-0821).
  const plan =
    starting === null
      ? await planSessionLaunch({
          adapter,
          session: { sessionId: own.sessionId, workingDirectory, continues: own.continues },
          runs,
          repositoryRoot,
        })
      : { continuation: "start" as const, continues: own.continues };
  const resume = plan.continuation === "resume";
  const rotates = plan.continuation === "rotate";
  const keeps = resume || plan.continuation === "start";
  const sessionId = keeps ? own.sessionId : randomUUID();
  const start = resume
    ? ({ kind: "resume" } as const)
    : ({ kind: "new", instruction: instructionArgument(arguments_) } as const);
  const sessionHooks = hostedSessionHooks(adapter, sessionId);
  const terminal =
    sessionHooks === undefined ? undefined : await hostedTerminalHooks(adapter, workingDirectory);
  const hooks =
    sessionHooks === undefined || terminal === undefined
      ? sessionHooks
      : { ...sessionHooks, terminal };
  const chosen = await agentLaunchModel(repositoryRoot, agentId, adapter);
  const reads = own.access === "read";
  // ADR-0728: each participant's launch builds its own session block from its own instructions.
  const { launch, writeSessionPrompt } = await prepareLaunchWithSessionPrompt(
    { adapter, repositoryRoot, agentId },
    {
      sessionId,
      mode: "native",
      workingDirectory,
      ...chosen,
      start,
      ...(hooks === undefined ? {} : { hooks }),
      ...(reads ? { access: "read" as const } : {}),
      // Every session of the conversation asks as its lead does.
      ...(previous.questions === true ? { questions: true } : {}),
    },
    { agentId, conversationId: workspaceId, session: { provider: adapter.provider, sessionId } },
  );
  if (launch.settingsFile !== null) await writeHostedSessionSettings(launch.settingsFile);
  await writeSessionPrompt();
  const written =
    terminal === undefined ? undefined : writtenTerminalHooks(terminal, launch.settingsFile);
  const preparedAt = new Date().toISOString();
  // A member's record keeps its own workspace; the lead's, and a reader's, the conversation's.
  // Only the lead's record names the participants the conversation started with.
  // What a record continues is its own session's, never copied from another record.
  const {
    terminalHooks: _terminal,
    participants,
    startedBy,
    continues: _continues,
    ...kept
  } = own.room === undefined ? previous : own;
  const record: HostedLaunchRecord = {
    ...kept,
    ...(leads && participants !== undefined ? { participants } : {}),
    ...(leads && startedBy !== undefined ? { startedBy } : {}),
    ...(written === undefined ? {} : { terminalHooks: written }),
    sessionId,
    agentId,
    ...(reads ? { access: "read" as const } : {}),
    ...(plan.continues === undefined ? {} : { continues: plan.continues }),
    conversationMode: "native",
    argumentDigest: launchArgumentDigest(launch),
    settingsDigest: launch.settingsFile === null ? null : settingsFileDigest(launch.settingsFile),
    preparedAt,
    // Resuming a session, as opening the conversation does, keeps the conversation's place in
    // the list, and so does the session that continues it; a new session of a joined agent is
    // activity.
    listedAt: resume || rotates ? listedTime(own) : preparedAt,
  };
  await recordLaunch(record, repositoryRoot);
  if (starting !== null) await dropPendingStart(pendingStartsPath(), workspaceId, agentId);
  const hostedEvents = await recordEvents(repositoryRoot, [launchPreparedEvent(record)]);
  return {
    schemaVersion: 1,
    status: "joined",
    workspaceId,
    sessionId,
    agentId,
    provider: adapter.provider,
    resumed: resume,
    // The transcript the core reads is the lead's session's, so another agent's session keeps
    // its history in its own conversation index instead.
    transcript: false,
    launch,
    hostedEvents,
    // The lead's own session opens as the conversation's, whether it starts, resumes, or
    // continues its session here.
    ...(leads && (starting !== null || resume || rotates) ? { lead: true as const } : {}),
    ...(rotates ? { continues: own.sessionId } : {}),
  };
}

/**
 * The agents an owner's turn goes to (Lervo ADE rooms, "Routing"): those it mentions, in order,
 * or else the lead. A conversation whose lead has no agent answers none, and the turn goes to its
 * session as before.
 */
export async function routeRoomTurn(
  arguments_: Record<string, unknown>,
): Promise<{ agents: string[] }> {
  const workspaceId = stringArgument(arguments_, "workspaceId");
  const text = stringArgument(arguments_, "text");
  const { previous, repositoryRoot } = await locateWorkspaceSession(workspaceId);
  const mentioned = mentionedAgents(text, await teamAgents(repositoryRoot));
  if (mentioned.length > 0) return { agents: mentioned.slice(0, MAXIMUM_ROOM_AGENTS) };
  return { agents: previous.agentId === undefined ? [] : [previous.agentId] };
}
