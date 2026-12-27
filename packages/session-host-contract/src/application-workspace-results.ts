// The results of the core link's workspace, repository, and provider commands (Lervo ADE core
// link, "Application commands"): what a core answers about conversations, the repositories they
// start in, and the providers that run them.
import type { FromSchema } from "json-schema-to-ts";

import { projectMarkOrNullSchema } from "./application-project-results.js";
import { MAXIMUM_ROOM_AGENTS, roomSessionSchema } from "./application-room-results.js";
import { identifierSchema } from "./primitives.js";
import { conversationModeSchema } from "./session.js";

/** A provider's identifier, such as `claude`. The interface shows its display name instead. */
export const providerIdSchema = { type: "string", pattern: "^[a-z][a-z0-9-]{0,31}$" } as const;

const nameSchema = { type: "string", minLength: 1, maxLength: 256 } as const;
const rootSchema = { type: "string", minLength: 1, maxLength: 4096 } as const;
const timestampSchema = { type: "string", minLength: 1, maxLength: 64 } as const;

/**
 * How many conversations above a sub-conversation `workspace.list` names: its parent, the
 * parent's parent, and so on (ADR-0666).
 */
export const MAXIMUM_CONVERSATION_ANCESTORS = 16;

/** The conversation modes a provider offers, the native conversation first when it has one. */
export const conversationModesSchema = {
  type: "array",
  minItems: 1,
  maxItems: 2,
  uniqueItems: true,
  items: conversationModeSchema,
} as const;

export const workspaceSummarySchema = {
  title: "WorkspaceSummary",
  type: "object",
  required: [
    "workspaceId",
    "projectId",
    "repositoryName",
    "branch",
    "title",
    "provider",
    "conversationMode",
    "sessionId",
    "preparedAt",
  ],
  properties: {
    workspaceId: identifierSchema,
    projectId: identifierSchema,
    repositoryName: nameSchema,
    branch: nameSchema,
    /**
     * The title the owner gave the conversation, or else its workstream title, which its agent
     * keeps current; null when it has neither, as when the worktree's state is unreadable.
     */
    title: { oneOf: [{ type: "string", maxLength: 1024 }, { type: "null" }] },
    provider: providerIdSchema,
    conversationMode: conversationModeSchema,
    /** The modes the workspace's provider offers. An older core omits it. */
    conversationModes: conversationModesSchema,
    sessionId: identifierSchema,
    preparedAt: timestampSchema,
    /** The agent whose session this is, when the conversation started with agents. */
    agentId: identifierSchema,
    /** Every agent of the conversation, the writing one first, then those who joined. */
    participants: {
      type: "array",
      minItems: 1,
      maxItems: MAXIMUM_ROOM_AGENTS,
      items: identifierSchema,
    },
    /** Each participant's session, the lead's first (Lervo ADE rooms). An older core omits it. */
    sessions: { type: "array", maxItems: MAXIMUM_ROOM_AGENTS, items: roomSessionSchema },
    /**
     * The conversation's latest activity, which the list orders by: when it began or an agent
     * last joined it. An older core omits it.
     */
    activeAt: timestampSchema,
    /** When the owner pinned the conversation; absent when it is not pinned or the core is older. */
    pinnedAt: timestampSchema,
    /**
     * The conversation this one is a sub-conversation of (ADR-0666): an agent started it from
     * there, and the list nests it there. Absent for a top-level conversation.
     */
    parentWorkspaceId: identifierSchema,
    /**
     * The conversations above a sub-conversation, nearest first: its parent, then the one the
     * parent came from, as far as the host's launch records still name them, closed ones included,
     * so the list can nest a sub-conversation whose parent was closed under the nearest one still
     * listed (ADR-0666). Absent for a top-level conversation, or from an older core.
     */
    ancestorWorkspaceIds: {
      type: "array",
      minItems: 1,
      maxItems: MAXIMUM_CONVERSATION_ANCESTORS,
      items: identifierSchema,
    },
    /**
     * When the lead declared a sub-conversation's work done (ADR-0666); the interface closes it once
     * none of its sessions works. Absent until then.
     */
    doneAt: timestampSchema,
  },
} as const;

/**
 * The most names `commands` may hold while session hosts through 0.27.24 are in use: they refuse
 * the whole workspace list past it, so the conversations would not show.
 */
export const ADVERTISED_NAMES_FIRST_BOUND = 64;

const advertisedNameSchema = {
  type: "string",
  pattern: "^[a-z]+(\\.[a-z_]+)+$",
  maxLength: 64,
} as const;

/**
 * `workspace.list`: the workspaces with a hosted launch on this host, the pinned ones first, the
 * latest pinned on top, then latest activity first: when a conversation began or an agent joined
 * it. Reopening a conversation does not move it.
 */
export const workspaceListResultSchema = {
  title: "WorkspaceListResult",
  type: "object",
  required: ["workspaces"],
  properties: {
    workspaces: { type: "array", maxItems: 1000, items: workspaceSummarySchema },
    /**
     * The application commands this core answers, and the core-link requests it advertises, such
     * as `session.exited`. An older core omits it and answers only the base commands. Session hosts
     * through 0.27.24 refuse a list of more than {@link ADVERTISED_NAMES_FIRST_BOUND}, so names
     * added since are in `laterCommands`.
     */
    commands: {
      type: "array",
      maxItems: 128,
      uniqueItems: true,
      items: advertisedNameSchema,
    },
    /**
     * The names added since `commands` was full. A session host that reads them hands the interface
     * one list, in `commands`; an older one ignores them. They have no bound: one would refuse the
     * whole workspace list again on the day a core passed it.
     */
    laterCommands: { type: "array", uniqueItems: true, items: advertisedNameSchema },
  },
} as const;

/**
 * One registered repository. `displayName` and `mark` come from its profile; `root` is this
 * host's folder for it, local operational data the interface uses only to show it in Finder.
 * `knowledgeEmptyHost` is true when the repository keeps its Lervo knowledge in the store and this
 * host's store has none of it yet (ADR-0687, "A fresh host"). Older cores omit all four.
 */
export const repositorySummarySchema = {
  title: "RepositorySummary",
  type: "object",
  required: ["projectId", "name"],
  properties: {
    projectId: identifierSchema,
    name: nameSchema,
    displayName: nameSchema,
    mark: projectMarkOrNullSchema,
    root: rootSchema,
    knowledgeEmptyHost: { type: "boolean" },
  },
} as const;

/** `repository.list`: the host's registered repositories, by name. */
export const repositoryListResultSchema = {
  title: "RepositoryListResult",
  type: "object",
  required: ["repositories"],
  properties: {
    repositories: { type: "array", maxItems: 1000, items: repositorySummarySchema },
  },
} as const;

/**
 * Where a started workspace branched from (Lervo ADE sessions, "The workspace's base"), so the
 * interface can tell the user after the fact. ADR-0704: a start replays no knowledge commits, so
 * the CLI sends 0 for `replayed`, `skipped`, and `carried`; they stay for ADEs released before it.
 */
export const workspaceStartBaseSchema = {
  title: "WorkspaceStartBase",
  type: "object",
  required: ["source", "upstream", "notice", "replayed", "skipped", "carried"],
  properties: {
    source: { enum: ["upstream", "local"] },
    upstream: { anyOf: [nameSchema, { type: "null" }] },
    // Open, so a newer CLI's notice never fails an older ADE's start. The CLI documents the known
    // ones: base_unresolved, no_upstream, and fetch_failed. A CLI released before ADR-0704 may
    // still send knowledge_state_unreadable or replay_incomplete, which the ADE keeps texts for.
    notice: { anyOf: [{ type: "string", pattern: "^[a-z_]{1,64}$" }, { type: "null" }] },
    replayed: { type: "integer", minimum: 0, maximum: 100_000 },
    skipped: { type: "integer", minimum: 0, maximum: 100_000 },
    carried: { type: "integer", minimum: 0, maximum: 100_000 },
  },
} as const;

/**
 * Whether a started conversation claims its paths (Lervo ADE coordination): `active`, `inactive`,
 * or `unavailable`, each but the first with a code. Open, like the base's notice, so a newer
 * CLI's status or code never fails an older ADE's start. The CLI documents the known codes:
 * coordination_inactive, hook_runtime_stale, and coordination_unavailable. A core from before
 * the Hub was removed (ADR-0694) may still answer hub_coordinated_unsupported.
 */
export const workspaceStartCoordinationSchema = {
  title: "WorkspaceStartCoordination",
  type: "object",
  required: ["status"],
  properties: {
    status: { type: "string", pattern: "^[a-z_]{1,64}$" },
    code: { type: "string", pattern: "^[a-z_]{1,64}$" },
    cause: { type: "string", pattern: "^[a-z0-9_]{1,64}$" },
  },
} as const;

/** `workspace.start`: the created workspace. The session host starts its session separately. */
export const workspaceStartResultSchema = {
  title: "WorkspaceStartResult",
  type: "object",
  required: ["workspaceId", "sessionId", "provider"],
  properties: {
    workspaceId: identifierSchema,
    workstreamId: identifierSchema,
    projectId: identifierSchema,
    branch: nameSchema,
    sessionId: identifierSchema,
    provider: providerIdSchema,
    base: workspaceStartBaseSchema,
    coordination: workspaceStartCoordinationSchema,
  },
} as const;

/**
 * `workspace.restore`: the new workspace that holds a retired workspace's kept changes again, as
 * `workspace.start` answers, and `restoredFrom`, the retired workspace's ID. The session host
 * starts its new session separately; the retired session never resumes.
 */
export const workspaceRestoreResultSchema = {
  title: "WorkspaceRestoreResult",
  type: "object",
  required: ["workspaceId", "sessionId", "provider", "restoredFrom"],
  properties: {
    ...workspaceStartResultSchema.properties,
    restoredFrom: identifierSchema,
  },
} as const;

/** The most characters of a title the owner gives a conversation. */
export const MAXIMUM_OWNER_TITLE_CHARACTERS = 256;

/** `workspace.rename`: the title the owner gave the conversation, which its agent never changes. */
export const workspaceRenameResultSchema = {
  title: "WorkspaceRenameResult",
  type: "object",
  required: ["workspaceId", "title"],
  properties: {
    workspaceId: identifierSchema,
    title: { type: "string", minLength: 1, maxLength: MAXIMUM_OWNER_TITLE_CHARACTERS },
  },
} as const;

/** `workspace.pin`: when the owner pinned the conversation, or null once it is unpinned. */
export const workspacePinResultSchema = {
  title: "WorkspacePinResult",
  type: "object",
  required: ["workspaceId", "pinnedAt"],
  properties: {
    workspaceId: identifierSchema,
    pinnedAt: { anyOf: [timestampSchema, { type: "null" }] },
  },
} as const;

/** What a provider's hosted-session adapter supports (the adapter contract's capabilities). */
export const providerCapabilitiesSchema = {
  title: "ProviderCapabilities",
  type: "object",
  required: [
    "nativeConversation",
    "sessionIdBinding",
    "hooks",
    "mcp",
    "systemPromptFile",
    "resume",
  ],
  properties: {
    nativeConversation: { type: "boolean" },
    sessionIdBinding: { type: "boolean" },
    hooks: { type: "boolean" },
    mcp: { type: "boolean" },
    systemPromptFile: { type: "boolean" },
    /** Absent from a core before rooms (Lervo ADE rooms). */
    readAccess: { type: "boolean" },
    resume: { type: "boolean" },
  },
} as const;

export const providerSummarySchema = {
  title: "ProviderSummary",
  type: "object",
  required: [
    "provider",
    "displayName",
    "capabilities",
    "conversationModes",
    "preferredMode",
    "installed",
  ],
  properties: {
    provider: providerIdSchema,
    /** The provider's product name, such as "Claude Code". The interface shows it untranslated. */
    displayName: { type: "string", minLength: 1, maxLength: 64 },
    capabilities: providerCapabilitiesSchema,
    conversationModes: conversationModesSchema,
    preferredMode: conversationModeSchema,
    /** Whether the provider's CLI is installed where the core looks for it. */
    installed: { type: "boolean" },
    /** Whether someone is signed in to it; null when the core cannot tell. Older cores omit it. */
    signedIn: { anyOf: [{ type: "boolean" }, { type: "null" }] },
  },
} as const;

/** `provider.list`: every admitted hosted provider, and the one the core starts by default. */
export const providerListResultSchema = {
  title: "ProviderListResult",
  type: "object",
  required: ["providers", "defaultProvider"],
  properties: {
    providers: { type: "array", minItems: 1, maxItems: 64, items: providerSummarySchema },
    defaultProvider: providerIdSchema,
  },
} as const;

/** Folders a removal leaves, each with the workspace whose branch it is of. */
const leftWorktreesSchema = {
  type: "array",
  items: {
    type: "object",
    required: ["workspaceId", "path"],
    properties: {
      workspaceId: identifierSchema,
      path: { type: "string", maxLength: 4096 },
    },
  },
} as const;

/**
 * `workspace.retire`: what retiring a workspace removed. The core removes a clean worktree, and
 * the branch only when its commits are already on the default branch; it keeps everything else.
 */
export const workspaceRetireResultSchema = {
  title: "WorkspaceRetireResult",
  type: "object",
  required: ["workspaceId", "worktree", "branch"],
  properties: {
    workspaceId: identifierSchema,
    /** `absent` when it was already gone, `kept` when its conversation closed and it was left. */
    worktree: { type: "string", enum: ["removed", "absent", "kept"] },
    /** `kept` when the branch holds commits the default branch lacks, or a folder has it checked out. */
    branch: { type: "string", enum: ["deleted", "kept", "absent"] },
    /**
     * The copy of the changes a workspace removed with them had: its ref, such as
     * `refs/lervo/retired-changes/wsp_…`, and the Git command that brings them back. Absent when
     * it had none.
     */
    keptChanges: {
      type: "object",
      required: ["ref", "restore"],
      properties: {
        ref: { type: "string", maxLength: 128 },
        restore: { type: "string", maxLength: 4096 },
      },
    },
    /**
     * Folders that have the branch of the conversation or of a member checked out, or bear its
     * name, but stand where Lervo makes no worktree. Lervo never removes them. Absent when there
     * is none.
     */
    leftWorktrees: leftWorktreesSchema,
  },
} as const;

/**
 * `workspace.left`: the folders `workspace.retire` names as `leftWorktrees`, read again without
 * changing anything. A failed or unanswered removal names none, so the interface asks here, also
 * once the workspace has left the list (ADR-0884). Empty when there is none.
 */
export const workspaceLeftResultSchema = {
  title: "WorkspaceLeftResult",
  type: "object",
  required: ["workspaceId", "leftWorktrees"],
  properties: { workspaceId: identifierSchema, leftWorktrees: leftWorktreesSchema },
} as const;

export type WorkspaceSummary = FromSchema<typeof workspaceSummarySchema>;
export type WorkspaceListResult = FromSchema<typeof workspaceListResultSchema>;
export type RepositorySummary = FromSchema<typeof repositorySummarySchema>;
export type RepositoryListResult = FromSchema<typeof repositoryListResultSchema>;
export type WorkspaceStartResult = FromSchema<typeof workspaceStartResultSchema>;
export type WorkspaceRestoreResult = FromSchema<typeof workspaceRestoreResultSchema>;
export type ProviderCapabilities = FromSchema<typeof providerCapabilitiesSchema>;
export type ProviderSummary = FromSchema<typeof providerSummarySchema>;
export type ProviderListResult = FromSchema<typeof providerListResultSchema>;
export type WorkspaceRetireResult = FromSchema<typeof workspaceRetireResultSchema>;
export type WorkspaceLeftResult = FromSchema<typeof workspaceLeftResultSchema>;
export type WorkspaceRenameResult = FromSchema<typeof workspaceRenameResultSchema>;
export type WorkspacePinResult = FromSchema<typeof workspacePinResultSchema>;
