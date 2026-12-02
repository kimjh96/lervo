import type { CapturedWakePorts } from "./captured-wake.js";
import type { EventResumePorts } from "./event-resume.js";
import type { CommitmentNotice } from "./commitment-notices.js";
import type {
  HostedDecodedContent,
  HostedStreamDecoder,
  HostedTranscriptItem,
  HostedTurnUsage,
} from "@lervo/adapter-contract";
import type { ResourceAccountingDescriptor } from "@lervo/schemas";

import type { HostedProviderSummary } from "./hosted-session-adapters.js";
import type { HostedTurnUsageOutcome } from "./hosted-turn-usage-events.js";
import type { RepositorySummary, WorkspaceSummary } from "./workspace-list-service.js";
import type { WorkspaceStartResult } from "./workspace-start.js";
import type { WorkspaceRestoreResult } from "./workspace-restore.js";
import type { WorkspaceOpenResult } from "./workspace-launch-service.js";
import type { RoomJoinKnowledge, RoomJoinResult } from "./workspace-room.js";
import type { RoomContext } from "./room-router.js";
import type { RoomAnswersResult } from "@lervo/session-host-contract";

import type { ConversationNote } from "./conversation-notes.js";
import type { ListChange, ListChangeWatch } from "./core-link-list-changes.js";
import type { RoomEvent } from "./room-events.js";
import type { DeliveredTurnEnd } from "./room-recovery.js";
import type { DeliveredTurn } from "./room-routing-state.js";
import type { RoutingFile } from "./room-routing-store.js";
import type { PendingSend } from "./room-sends.js";
import type { PendingStart } from "./room-starts.js";
import type { ConversationTitle } from "./room-conversation-title.js";
import type { ReadHeldMessage } from "./room-held-text.js";
import type { ProgressEvidence } from "./room-progress-evidence.js";
import type { TurnCheckRetryPorts } from "./turn-check-retry.js";

/** What the core link asks of the Lervo core. Failures are thrown with a stable `code`. */
export interface CoreLinkHandlers {
  startWorkspace(arguments_: Record<string, unknown>): Promise<WorkspaceStartResult>;
  listWorkspaces(): Promise<{ workspaces: WorkspaceSummary[] }>;
  listRepositories(): Promise<{ repositories: RepositorySummary[] }>;
  listProviders(): Promise<{ providers: HostedProviderSummary[]; defaultProvider: string }>;
  openWorkspace(workspaceId: string, mode?: "native" | "cli"): Promise<WorkspaceOpenResult>;
  createDecoder(provider: string): HostedStreamDecoder;
  readTranscript(
    workspaceId: string,
    offset: number,
    limit: number,
  ): Promise<{ items: HostedTranscriptItem[]; complete: boolean }>;
  /** Retires a hosted workspace without discarding work. */
  retireWorkspace(workspaceId: string, options: { discardChanges: boolean }): Promise<object>;
  /**
   * Opens a new workspace with a retired workspace's kept changes (Lervo ADE sessions, "Restoring
   * a removed workspace").
   */
  restoreWorkspace?(workspaceId: string): Promise<WorkspaceRestoreResult>;
  /** Renames or pins a conversation for the owner (Lervo ADE sessions, "Renaming and pinning"). */
  runWorkspaceCommand?(
    command: string,
    workspaceId: string,
    arguments_: Record<string, unknown>,
  ): Promise<object>;
  /** Answers a project command (Lervo ADE projects, "Core link"). */
  runProjectCommand?(command: string, arguments_: Record<string, unknown>): Promise<object>;
  /** Answers an agent command (Lervo ADE agents, "Core link"). */
  runAgentCommand?(command: string, arguments_: Record<string, unknown>): Promise<object>;
  /** Prepares an agent's session in a conversation (Lervo ADE rooms). */
  joinRoom?(arguments_: Record<string, unknown>, room?: RoomJoinKnowledge): Promise<RoomJoinResult>;
  /** What the core knows of a session's conversation, for routing its mentions. */
  loadRoomContext?(sessionId: string): Promise<RoomContext | null>;
  /** The file that keeps a room's routing state across a restart (Lervo ADE rooms). */
  roomRouting?: RoutingFile;
  /** What a session's own transcript says of a turn delivered to it, or null when it cannot. */
  readDeliveredTurn?(turn: DeliveredTurn): Promise<DeliveredTurnEnd | null>;
  /** A message the exchange held, read back from its sender's transcript after a restart. */
  readHeldMessage?: ReadHeldMessage;
  /** Names the conversations a waited batch's messages came from. */
  conversationTitle?: ConversationTitle;
  /** The evidence of progress a conversation's loop detection reads (Lervo ADE rooms, "Bounds"). */
  progressEvidence?: ProgressEvidence;
  /** Checks again after a turn that ended unchecked, and resumes its agent (#819). */
  turnChecks?: Omit<TurnCheckRetryPorts, "deliver">;
  /** The conversations an agent started that have not opened (Lervo ADE rooms, slice 2). */
  pendingStarts?(agentId: string): Promise<readonly PendingStart[]>;
  /** The work an agent sent to teammates' conversations, not yet delivered (ADR-0657). */
  pendingSends?(agentId: string): Promise<readonly PendingSend[]>;
  /** Drops a send once its delivery went out. */
  settleSend?(sendId: string): Promise<void>;
  /** Notes the owner's turn in a conversation for the send backstop (ADR-0670). */
  noteOwnerTurn?(workspaceId: string): Promise<void>;
  /** Takes the `Stop` gate's notices of an agent's session in a conversation (ADR-0696). */
  takeCommitmentNotices?(
    agentId: string,
    workspaceId: string | null,
  ): Promise<readonly CommitmentNotice[]>;
  /** Event resume's ports but delivery, which the room link gives (ADR-0696 part 2). */
  eventResume?: Omit<EventResumePorts, "deliver"> & { readonly launches: string };
  /** The captured-commitment wake's ports but delivery and turn state, from the room link. */
  capturedWake?: Omit<CapturedWakePorts, "deliver" | "running"> & { readonly launches: string };
  /** Keeps a room's records in its repository (schema 15); it never throws. */
  recordRoomEvents?(repositoryRoot: string, events: readonly RoomEvent[]): Promise<unknown>;
  /** Writes an agent's note after a turn a mention delivered (schema 16); it never throws. */
  writeConversationNote?(note: ConversationNote): Promise<unknown>;
  /** The agents an owner's turn goes to (Lervo ADE rooms, "Routing"). */
  routeRoom?(arguments_: Record<string, unknown>): Promise<{ agents: string[] }>;
  /** What a conversation's lead answered in other conversations (Lervo ADE rooms). */
  roomAnswers?(arguments_: Record<string, unknown>): Promise<RoomAnswersResult>;
  /** What the core recorded about turns of a workspace's hosted session. */
  summarizeTurns?(arguments_: Record<string, unknown>): Promise<object>;
  /**
   * Watches what the interface's lists read and reports each list that changes outside the link,
   * until stopped (`changes.watch`).
   */
  watchListChanges?(report: (change: ListChange) => void): ListChangeWatch;
  /** Records a hosted session's process exit unless its own hook recorded the end. */
  recordSessionExit(sessionId: string, exitCode: number | null): Promise<{ status: string }>;
  /**
   * What the core adds to a decoded or transcript item before the session host receives it, such
   * as the Lervo command a shell call ran.
   */
  annotate?(content: HostedDecodedContent): HostedDecodedContent;
  /** Records the usage a hosted session's decoder reported for its finished turns. */
  recordTurnUsage(
    sessionId: string,
    accounting: ResourceAccountingDescriptor,
    usage: readonly HostedTurnUsage[],
  ): Promise<HostedTurnUsageOutcome>;
}
