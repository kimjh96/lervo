// Who holds a refused path, as the refusal's message and the claim log name it (Lervo ADE
// coordination, "The claim contract"): the agent, its role, and the conversation it works in.
import {
  listAgents,
  newestConversationWorkspace,
  type AgentWorkspace,
  type AssignmentPathRefusal,
} from "@lervo/agent-workforce";

import type { ClaimHolder } from "./claim-contract.js";
import {
  conversationOf,
  hostedLaunchRecordsPath,
  latestHostedLaunch,
} from "./hosted-launch-records.js";
import { roleCatalog } from "./role-catalog.js";
import { sessionLabel } from "./session-label.js";
import { workstreamTitle } from "./workstream-title.js";

/** The longest name or title a refusal carries into the agent's message. */
const MAXIMUM_LABEL_CHARACTERS = 80;

/** `value` on one line without control characters, at most 80 characters. */
function label(value: string): string {
  const line = value
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return line.length <= MAXIMUM_LABEL_CHARACTERS
    ? line
    : `${line.slice(0, MAXIMUM_LABEL_CHARACTERS - 1).trimEnd()}…`;
}

const HOLDER_KINDS: Readonly<Record<string, ClaimHolder["kind"]>> = {
  path_leased: "lease",
  path_changed_unsealed: "changed",
  path_awaiting_integration: "sealed_change",
};

/** The title of a conversation: its newest generation's worktree's workstream title. */
async function conversationTitle(
  workspaces: readonly AgentWorkspace[],
  conversationId: string | null,
): Promise<string | null> {
  if (conversationId === null) return null;
  const newest = newestConversationWorkspace(workspaces, conversationId);
  if (newest?.ownerWorkspacePath === undefined) return null;
  const title = await workstreamTitle(newest.ownerWorkspacePath);
  return title === null || label(title) === "" ? null : label(title);
}

/** Who writes in a holder's workspace, as a refusal names it. */
export interface WorkspaceWriter {
  /**
   * The conversation the writing session takes part in, which work records address: a member's
   * seat in a room names the room. The workspace itself when no launch record names one.
   */
  readonly conversationId: string;
  /** The writing session's Lervo session label, or null when no launch record names one. */
  readonly session: string | null;
}

/**
 * The session that writes in the workspace `workspaceId`, its lead or a member in its own
 * workspace, from its newest launch record; a record that is missing or unreadable names the
 * workspace itself and no session. The workforce knows a member's seat only as its own workspace,
 * so every holder a claim names takes its conversation from here.
 */
export async function workspaceWriter(workspaceId: string): Promise<WorkspaceWriter> {
  const record = await latestHostedLaunch(hostedLaunchRecordsPath(), workspaceId).catch(() => null);
  return record === null
    ? { conversationId: workspaceId, session: null }
    : {
        conversationId: conversationOf(record),
        session: sessionLabel(record.provider, record.sessionId),
      };
}

/**
 * The conversation a refusal's holder works in, as every holder a path refusal records names it,
 * whether the message names that holder or not; null for a refusal without a holder workspace.
 */
export async function holderConversationId(refusal: AssignmentPathRefusal): Promise<string | null> {
  return refusal.holderWorkspaceId === null
    ? null
    : (await workspaceWriter(refusal.holderWorkspaceId)).conversationId;
}

/**
 * The holder a refusal names, or null for a refusal without one, such as a path outside the
 * lead's responsibility. A holder whose agent record is gone keeps its agent ID as its name. The
 * holder's conversation is the one its workspace's writer takes part in; its worktree stays the
 * workspace's own.
 */
export async function resolveClaimHolder(input: {
  readonly repositoryRoot: string;
  readonly refusal: AssignmentPathRefusal;
  readonly workspaces: readonly AgentWorkspace[];
}): Promise<ClaimHolder | null> {
  const { refusal } = input;
  const kind = HOLDER_KINDS[refusal.code];
  if (kind === undefined || refusal.holderAgentId === null) return null;
  const changed = kind === "changed" ? changedAt(refusal, input.workspaces) : {};
  return {
    ...(await describeHolder({
      repositoryRoot: input.repositoryRoot,
      agentId: refusal.holderAgentId,
      workspaceId: await holderConversationId(refusal),
      workspaces: input.workspaces,
    })),
    kind,
    ...changed,
  };
}

/**
 * The agent `agentId` and the conversation `workspaceId` as a holder names them: the display name,
 * role, origin, and the conversation's title. An agent whose record is gone keeps its ID as its
 * name, and its origin is `unknown`.
 */
export async function describeHolder(input: {
  readonly repositoryRoot: string;
  readonly agentId: string;
  readonly workspaceId: string | null;
  readonly workspaces: readonly AgentWorkspace[];
}): Promise<Omit<ClaimHolder, "kind">> {
  const [agents, roles, title] = await Promise.all([
    listAgents(input.repositoryRoot, { readOnly: true }).catch(() => null),
    roleCatalog(input.repositoryRoot).catch(() => ({ names: new Map<string, string>() })),
    conversationTitle(input.workspaces, input.workspaceId),
  ]);
  const agent = agents?.find((item) => item.agentId === input.agentId);
  return {
    agentId: input.agentId,
    displayName: agent === undefined ? input.agentId : label(agent.displayName),
    roleName: agent === undefined ? "" : label(roles.names.get(agent.roleId) ?? agent.roleId),
    origin: agent === undefined ? "unknown" : agent.origin === "lervo" ? "lervo" : "team",
    workspaceId: input.workspaceId,
    conversationTitle: title,
  };
}

/** Where a changed path's holder works, and what Lervo saw there when it looked. */
function changedAt(
  refusal: AssignmentPathRefusal,
  workspaces: readonly AgentWorkspace[],
): Pick<ClaimHolder, "worktree" | "seen"> {
  const worktree =
    refusal.seen?.worktree ??
    (refusal.holderWorkspaceId === null
      ? undefined
      : newestConversationWorkspace(workspaces, refusal.holderWorkspaceId)?.ownerWorkspacePath);
  return {
    worktree: worktree ?? null,
    seen:
      refusal.seen === undefined ? null : { file: refusal.seen.file, change: refusal.seen.change },
  };
}
