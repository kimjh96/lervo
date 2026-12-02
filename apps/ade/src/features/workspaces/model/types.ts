import type {
  RepositorySummary,
  SessionStatusMessage,
  WorkspaceSummary,
} from "@lervo/session-host-contract";

/** A repository the host registered, as `repository.list` returns it. */
export type Repository = RepositorySummary;

/**
 * A workspace with a hosted launch on this host, as `workspace.list` returns it. A workspace from
 * an older core has no `conversationModes`.
 */
export type Workspace = WorkspaceSummary;

/** A session's live status, as the session host reports it. */
export type SessionStatus = SessionStatusMessage["status"];

/**
 * What a session's turn does between its items, as the session host reports it with the status:
 * only while the session works, or compacts outside a turn, and only from a core that observes it.
 */
export type SessionActivity = NonNullable<SessionStatusMessage["activity"]>;

/**
 * The work a session's provider left running, as the session host reports it with the status:
 * every task of the provider's last report, and whether output was lost since.
 */
export type SessionBackground = NonNullable<SessionStatusMessage["background"]>;
