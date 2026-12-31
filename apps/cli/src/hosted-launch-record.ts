// One launch record: its shape, and which session of a conversation it is.
import type { HostedConversationMode } from "@lervo/adapter-contract";

import type { ContextCarry } from "./hosted-context-carry.js";
import type { HostedWorkspaceBase } from "./workspace-base.js";

/**
 * What Lervo prepared for one hosted launch (Lervo ADE sessions, "Launch descriptor record").
 * It holds identifiers and digests only: no instruction text, environment values, credentials, or
 * absolute paths. The project and branch locate the workspace's worktree again.
 */
export interface HostedLaunchRecord {
  schemaVersion: 1;
  workspaceId: string;
  sessionId: string;
  provider: string;
  projectId: string;
  branch: string;
  conversationMode: HostedConversationMode;
  argumentDigest: string;
  settingsDigest: string | null;
  mcpConfigDigest: string | null;
  preparedAt: string;
  /** The project's work-record change count at launch, when it could be read (pli_e0cb9916). */
  workChanges?: number;
  /**
   * The conversation's latest activity the conversation list orders by: when it began, or when an
   * agent joined it. Reopening a conversation, or resuming a joined agent's session, keeps the
   * time it had, so opening a conversation never moves it in the list. Records without it count
   * their `preparedAt`.
   */
  listedAt?: string;
  /** Where the workspace started; records from before Lervo 0.47.7 have none. */
  base?: HostedWorkspaceBase;
  /**
   * The Lervo terminal hooks the launch added for events the worktree's project settings lack,
   * and whether they run the host launcher or, on an older install, the CLI (ADR-0632, S2a).
   * `handlers` names Lervo's other handlers it added, such as `PostToolBatch --every-reply`
   * (ADR-1099); records from before it may hold `everyReply` for one of them. Absent when the
   * project runs them all.
   */
  terminalHooks?: {
    events: string[];
    via: "launcher" | "cli";
    handlers?: string[];
    everyReply?: true;
  };
  /**
   * The agent whose session this is, and every agent the conversation started with (Lervo ADE
   * agents, "Participants and sessions"). Absent for a conversation started without agents.
   */
  agentId?: string;
  participants?: string[];
  /**
   * The team agent that started the conversation (Lervo ADE rooms, slice 2): its lead, or the
   * teammate that handed it to the lead (ADR-0657).
   */
  startedBy?: string;
  /**
   * `read` for an agent that joined the conversation (Lervo ADE rooms, "Participants and their
   * sessions"). Absent for the lead, whose session writes.
   */
  access?: "read";
  /**
   * The conversation a member workspace belongs to (ADR-0661): a member's session writes in its
   * own workspace, which this record names by `workspaceId` and `branch`, and takes part in the
   * conversation named here. Absent for a conversation's own records.
   */
  room?: string;
  /**
   * The conversation this one is a sub-conversation of (ADR-0666): the conversation whose agent
   * started it. Its reports to that agent go there. Absent for a top-level conversation.
   */
  parent?: string;
  /**
   * Whether the conversation's session host answers the agents' questions with choices (Lervo ADE
   * sessions, "Questions"), so its native sessions ask through the provider's stream.
   */
  questions?: true;
  /**
   * When `lervo workspace retire` removed the record's workspace. A retired workspace's records
   * leave first once the host keeps more than its bound; an open one's newest stay.
   */
  retiredAt?: string;
  /**
   * The members this conversation's records name may not be all: the host dropped the last record
   * of a member's workspace to stay within its bound (ADR-0884, `retainRecords`), or the record was
   * taken back from a file that did not read, which may have held others (`restoredRecords`).
   */
  membersForgotten?: true;
  /**
   * The session this one continues (ADR-0821): the agent's earlier session, whose provider record
   * reached `HOSTED_TRANSCRIPT_BOUND_BYTES` while it rested. Lervo removes that record once this
   * session is resumed after resting, and then drops the field.
   */
  continues?: string;
  /**
   * Whether the launch that starts this session gave it the context of the one it continues, or the
   * code of why not (ADR-1168). Absent on a launch that resumes it.
   */
  context?: ContextCarry;
  /**
   * The session that continues this record's session (ADR-0821), in the same workspace. Every write
   * marks each record of a session that a record `continues`, so the mark outlives the `continues`
   * a later launch drops. A read that chooses or identifies a session leaves the record out.
   */
  continuedBy?: string;
}

export function isHostedLaunchRecord(value: unknown): value is HostedLaunchRecord {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    record.schemaVersion === 1 &&
    ["workspaceId", "sessionId", "provider", "projectId", "branch", "preparedAt"].every(
      (key) => typeof record[key] === "string",
    ) &&
    (record.conversationMode === "native" || record.conversationMode === "cli") &&
    (record.listedAt === undefined || typeof record.listedAt === "string") &&
    (record.workChanges === undefined || Number.isSafeInteger(record.workChanges)) &&
    (record.access === undefined || record.access === "read") &&
    (record.room === undefined || typeof record.room === "string") &&
    (record.parent === undefined || typeof record.parent === "string") &&
    (record.questions === undefined || record.questions === true) &&
    (record.retiredAt === undefined || typeof record.retiredAt === "string") &&
    (record.membersForgotten === undefined || record.membersForgotten === true) &&
    (record.continues === undefined || typeof record.continues === "string") &&
    (record.context === undefined || typeof record.context === "string") &&
    (record.continuedBy === undefined || typeof record.continuedBy === "string")
  );
}

/**
 * Whether a record is its workspace's own writer: a conversation's lead, or a member in its member
 * workspace. A joined agent that reads in the lead's worktree is neither.
 */
export function leadsItsWorkspace(record: HostedLaunchRecord): boolean {
  return record.access === undefined && record.room === undefined;
}

/** Whether `record` is the lead's session of the conversation `workspaceId`. */
export function isConversationLead(record: HostedLaunchRecord, workspaceId: string): boolean {
  return record.workspaceId === workspaceId && leadsItsWorkspace(record);
}

/** The conversation a session takes part in: its member workspace's conversation, or its own. */
export function conversationOf(record: HostedLaunchRecord): string {
  return record.room ?? record.workspaceId;
}
