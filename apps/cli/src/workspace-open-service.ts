// `lervo workspace open` as a service, for the CLI and the resident process alike: the launch that
// continues a workspace's hosted session, a resume where the provider holds the session.

import {
  hasTranscriptReader,
  type HostedConversationMode,
  type HostedLaunch,
} from "@lervo/adapter-contract";
import { readNewestConversationWorkspace } from "@lervo/agent-workforce";

import { agentLaunchModel } from "./agent-launch-model.js";
import { refreshClaimHandler, reportClaimHandlerSkip } from "./claim-handler-settings.js";
import { CommandFailure } from "./command-error-output.js";
import { newSessionStart, reportContextNotCarried } from "./hosted-context-carry.js";
import {
  launchArgumentDigest,
  listedTime,
  type HostedLaunchRecord,
} from "./hosted-launch-records.js";
import { launchPreparedEvent, type HostedSessionEventOutcome } from "./hosted-session-events.js";
import { sessionNames } from "./hosted-session-environment.js";
import { launchContinues, planSessionLaunch } from "./hosted-session-rotation.js";
import { prepareLaunchWithSessionPrompt } from "./hosted-session-prompt.js";
import {
  hostedSessionHooks,
  settingsFileDigest,
  writeLaunchSettings,
} from "./hosted-session-settings.js";
import { hostedTerminalHooks, writtenTerminalHooks } from "./hosted-terminal-hooks.js";
import {
  hostedTranscriptRemovalsPath,
  transcriptRemovalJournal,
} from "./hosted-transcript-removals.js";
import { pendingStart, pendingStartsPath } from "./room-starts.js";
import { runningSessions } from "./running-sessions.js";
import { processNamesSession } from "./session-processes.js";
import { locateWorkspaceSession, recordEvents, recordLaunch } from "./workspace-launch-service.js";

export interface WorkspaceOpenResult {
  schemaVersion: 1;
  status: "opened";
  workspaceId: string;
  sessionId: string;
  provider: string;
  resumed: boolean;
  /** Whether the provider's transcript of this session can be read for the native conversation. */
  transcript: boolean;
  launch: HostedLaunch;
  /** Whether the repository took the `launch_prepared` event (`hosted_events_inactive` otherwise). */
  hostedEvents: HostedSessionEventOutcome | "unavailable";
  /**
   * The workspace's earlier session, which this session, new or not run yet, continues because its
   * provider record reached the bound (ADR-0821). The session host keeps that session's conversation as this
   * one's.
   */
  continues?: string;
}

/**
 * Whether the first turn `agentId` starts the workspace's session from still waits (Lervo ADE
 * rooms, "How an agent starts a conversation").
 */
async function startWaits(workspaceId: string, agentId: string | undefined): Promise<boolean> {
  if (agentId === undefined) return false;
  return (await pendingStart(pendingStartsPath(), workspaceId, agentId)) !== null;
}

/**
 * Prepares the launch that continues a workspace's hosted session: a resume where the provider
 * supports one, otherwise a new session in the same worktree. `claimedSessionDigests` names the
 * sessions other session hosts claim, as the session host that opens it sends them.
 */
export async function openWorkspace(
  workspaceId: string,
  requestedMode?: HostedConversationMode,
  carried = false,
  claimedSessionDigests: readonly string[] = [],
): Promise<WorkspaceOpenResult> {
  const { previous, workingDirectory, adapter, repositoryRoot } =
    await locateWorkspaceSession(workspaceId);
  const mode = requestedMode ?? previous.conversationMode;
  // The session keeps its ID wherever the provider resumes, and resumes only when the provider
  // holds a record of it under the bound. One that never ran has no context to continue: while the
  // first turn its lead starts from still waits, opening starts nothing, since that turn starts
  // it; otherwise it starts under its ID and waits for the owner's first message. One whose record
  // reached the bound starts under a new ID that continues it and waits the same way (ADR-0821),
  // when `carried` says the session host carries the conversation there; a terminal start does not.
  // The session host opens only a session it does not run itself. One another session host claims
  // resumes under its ID, so the session host refuses it and nothing takes its place.
  const plan = await planSessionLaunch({
    adapter,
    session: {
      sessionId: previous.sessionId,
      workingDirectory,
      continues: previous.continues,
      workspaceId: previous.workspaceId,
      agentId: previous.agentId,
    },
    mode,
    runs: runningSessions({ claimedSessionDigests }).anywhere,
    processNames: processNamesSession,
    carried,
    repositoryRoot,
    noteRemoval: transcriptRemovalJournal(hostedTranscriptRemovalsPath(), () => new Date()),
  });
  const resume = plan.continuation === "resume";
  if (plan.continuation === "start" && (await startWaits(workspaceId, previous.agentId)))
    throw new CommandFailure(
      "workspace_not_started",
      "The workspace's session has not run yet; the first turn its lead starts from starts it.",
    );
  const { sessionId } = plan;
  reportContextNotCarried(sessionId, plan.context);
  // Before the hooks are read, so the session finds the handler its worktree ends up with.
  reportClaimHandlerSkip(
    workingDirectory,
    await refreshClaimHandler(workingDirectory, adapter.provider),
  );
  const sessionHooks = hostedSessionHooks(adapter, sessionId);
  // A conversation that claims keeps claiming when it reopens, even if its worktree lost the
  // handler the start wrote.
  const terminal =
    sessionHooks === undefined
      ? undefined
      : await hostedTerminalHooks(adapter, workingDirectory, {
          claims: (await readNewestConversationWorkspace(repositoryRoot, workspaceId)) !== null,
        });
  const hooks =
    sessionHooks === undefined || terminal === undefined
      ? sessionHooks
      : { ...sessionHooks, terminal };
  // The reopened session is the same agent's (Lervo ADE agents, "Participants and sessions"), on
  // the model and effort the agent has now.
  const chosen = await agentLaunchModel(repositoryRoot, previous.agentId, adapter);
  // ADR-0728: a reopen builds the session block again, so a resume carries the current rules.
  const { launch, writeSessionPrompt } = await prepareLaunchWithSessionPrompt(
    {
      adapter,
      repositoryRoot,
      agentId: previous.agentId,
      room: { projectId: previous.projectId, readOnly: previous.access === "read" },
    },
    {
      sessionId,
      mode,
      workingDirectory,
      ...chosen,
      start: resume
        ? { kind: "resume" }
        : plan.continuation === null
          ? { kind: "new", instruction: "Continue." }
          : newSessionStart(plan),
      ...(hooks === undefined ? {} : { hooks }),
      // The conversation keeps answering questions with choices while it runs natively.
      ...(previous.questions === true && mode === "native" ? { questions: true } : {}),
    },
    sessionNames(previous.agentId, workspaceId, { provider: adapter.provider, sessionId }),
  );
  // `lervo workspace open` names no running session, so the processes say whether it runs. When they
  // cannot be read, the file stays: a start from it is due for another at once, a wrong file never.
  const runs = () => processNamesSession(sessionId).catch(() => true);
  if (launch.settingsFile !== null) await writeLaunchSettings(launch.settingsFile, runs);
  await writeSessionPrompt();
  const written =
    terminal === undefined ? undefined : writtenTerminalHooks(terminal, launch.settingsFile);
  // What continues a session, or what it continues, is that session's own and never copied.
  const {
    terminalHooks: _previousTerminal,
    continues: _continues,
    context: _context,
    continuedBy: _continuedBy,
    ...kept
  } = previous;
  const record: HostedLaunchRecord = {
    ...kept,
    ...(written === undefined ? {} : { terminalHooks: written }),
    sessionId,
    ...(plan.continues === undefined ? {} : { continues: plan.continues }),
    ...(plan.context === undefined ? {} : { context: plan.context }),
    conversationMode: mode,
    argumentDigest: launchArgumentDigest(launch),
    settingsDigest: launch.settingsFile === null ? null : settingsFileDigest(launch.settingsFile),
    preparedAt: new Date().toISOString(),
    // Opening is no activity: the conversation keeps its place in the list.
    listedAt: listedTime(previous),
  };
  await recordLaunch(record, repositoryRoot);
  const hostedEvents = await recordEvents(repositoryRoot, [launchPreparedEvent(record)]);
  return {
    schemaVersion: 1,
    status: "opened",
    workspaceId: previous.workspaceId,
    sessionId,
    provider: adapter.provider,
    resumed: resume,
    transcript: resume && hasTranscriptReader(adapter),
    launch,
    hostedEvents,
    ...launchContinues(plan, carried),
  };
}
