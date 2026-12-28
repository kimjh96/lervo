import type {
  HostedDecodedContent,
  HostedStreamDecoder,
  HostedTurnUsage,
} from "@lervo/adapter-contract";
import type { ResourceAccountingDescriptor } from "@lervo/schemas";

import type { OutgrownCommand } from "./outgrown-commands.js";
import type { OwnerWords } from "./owner-words.js";
import type { NoticeShown, WorkLink, WorkNotice } from "./work-link.js";
import type { NoticeKeeping } from "./work-notices-kept.js";
import type { HostedProviderSummary } from "./hosted-session-adapters.js";
import type { HostedTurnUsageOutcome } from "./hosted-turn-usage-events.js";
import type { RepositorySummary, WorkspaceSummary } from "./workspace-list-service.js";
import type { WorkspaceStartResult } from "./workspace-start.js";
import type { WorkspaceRestoreResult } from "./workspace-restore.js";
import type { WorkspaceOpenResult } from "./workspace-open-service.js";
import type { TranscriptPage, TranscriptRead } from "./workspace-transcript-service.js";
import type { RoomJoinKnowledge } from "./room-session-choice.js";
import type { RoomJoinResult } from "./workspace-room.js";
import type { RoomContext } from "./room-delivery.js";
import type { RelationOf } from "./room-crossed-relation.js";
import type {
  RoomAnswersResult,
  AttentionReadResult,
  WorkReadResult,
  WorkspaceLeftResult,
} from "@lervo/session-host-contract";

import type { ListChange, ListChangeWatch } from "./core-link-list-changes.js";
import type { TurnCheckRetryPorts } from "./turn-check-retry.js";

/** What the core link asks of the Lervo core. Failures are thrown with a stable `code`. */
export interface CoreLinkHandlers {
  startWorkspace(arguments_: Record<string, unknown>): Promise<WorkspaceStartResult>;
  listWorkspaces(): Promise<{ workspaces: WorkspaceSummary[] }>;
  listRepositories(): Promise<{ repositories: RepositorySummary[] }>;
  listProviders(): Promise<{ providers: HostedProviderSummary[]; defaultProvider: string }>;
  /**
   * `carried`: the session host carries the conversation to a session that continues another.
   * `claimedSessionDigests`: the sessions other session hosts claim, which count as running.
   */
  openWorkspace(
    workspaceId: string,
    mode: "native" | "cli" | undefined,
    carried: boolean,
    claimedSessionDigests: readonly string[] | undefined,
  ): Promise<WorkspaceOpenResult>;
  createDecoder(provider: string): HostedStreamDecoder;
  /** Whether the session's provider runs on settings a launch writes otherwise now (ADR-1076). */
  settingsOutdated?(provider: string, sessionId: string): Promise<boolean>;
  /** A page of the transcript of the workspace's session, or of `read.sessionId`, one it ran before. */
  readTranscript(workspaceId: string, read: TranscriptRead): Promise<TranscriptPage>;
  /** Retires a hosted workspace without discarding work. */
  retireWorkspace(
    workspaceId: string,
    options: { discardChanges: boolean; finished: boolean },
  ): Promise<object>;
  /** Names the folders a removal of the workspace leaves, and changes nothing (ADR-0884). */
  leftWorktrees?(workspaceId: string): Promise<WorkspaceLeftResult>;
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
  /** What the core knows of a session's conversation, for showing who is in it. */
  loadRoomContext?(sessionId: string): Promise<RoomContext | null>;
  /** Checks again after a turn that ended unchecked, and resumes its agent (#819). */
  turnChecks?: Omit<TurnCheckRetryPorts, "deliver">;
  /**
   * Holds the lines that say something was not saved until a link takes them, across cores
   * (pli_baf3597a); absent, they wait in memory alone.
   */
  readonly keptNotices?: NoticeKeeping;
  /** The records of work and the turns they start; absent, the core starts none. */
  workLink?(notice: (sessionId: string, code: WorkNotice, shown?: NoticeShown) => void): WorkLink;
  /** Holds what the owner said in the app, by its number, until its agent got it. */
  keepOwnerWords?(words: OwnerWords): Promise<void>;
  /** The app said whether the message's agent got it: only then are its words a rule candidate. */
  settleOwnerWords?(message: {
    readonly messageId: string;
    readonly outcome: "written" | "returned" | "unknown";
  }): Promise<void>;
  /** The agents an owner's turn goes to (Lervo ADE rooms, "Routing"). */
  routeRoom?(arguments_: Record<string, unknown>): Promise<{ agents: string[] }>;
  /** What a conversation's lead answered in other conversations (Lervo ADE rooms). */
  roomAnswers?(arguments_: Record<string, unknown>): Promise<RoomAnswersResult>;
  /** The work a backed `@Name` went with (`work.read`). */
  readWork?(arguments_: Record<string, unknown>): Promise<WorkReadResult>;
  /** What only a person can solve in one project (`attention.read`). */
  readAttention?(arguments_: Record<string, unknown>): Promise<AttentionReadResult>;
  /**
   * Watches what the interface's lists read and reports each list that changes outside the link,
   * until stopped (`changes.watch`).
   */
  watchListChanges?(report: (change: ListChange) => void): ListChangeWatch;
  /** Records a hosted session's process exit unless its own hook recorded the end. */
  recordSessionExit(sessionId: string, exitCode: number | null): Promise<{ status: string }>;
  /** Keeps, for its agent, a command the session host ended because of its memory (ADR-0956). */
  recordOutgrownCommand(
    sessionId: string,
    command: Omit<OutgrownCommand, "reportedAt">,
  ): Promise<{ status: string }>;
  /**
   * What the core adds to a decoded or transcript item before the session host receives it, such
   * as the Lervo command a shell call ran.
   */
  annotate?(content: HostedDecodedContent): HostedDecodedContent;
  /**
   * How each conversation a delivered turn may cross from relates to `workspaceId`'s, as the
   * sub-conversation links say when a transcript is read back (ADR-0763); none without it.
   */
  crossedRelations?(workspaceId: string): Promise<RelationOf>;
  /** Writes one line to the core's error log, which the session host keeps (`core-stderr.log`). */
  report?(line: string): void;
  /** Records the usage a hosted session's decoder reported for its finished turns. */
  recordTurnUsage(
    sessionId: string,
    accounting: ResourceAccountingDescriptor,
    usage: readonly HostedTurnUsage[],
  ): Promise<HostedTurnUsageOutcome>;
}
