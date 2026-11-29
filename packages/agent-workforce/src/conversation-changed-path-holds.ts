// What a conversation generation's recorded changed paths hold (Lervo ADE coordination,
// "Reconciliation" and "Conflicts"): whether a record still holds its paths now, and which
// unsealed changes of other conversations stand as holders of a claim.
import { lstat } from "node:fs/promises";

import type { ChangedPathHolder } from "./assignment-path-conflict.js";
import {
  CHANGED_PATHS_HOLD_AFTER_LEASE_MS,
  changesFolder,
  heldUncommittedPaths,
  readRecord,
  recordIds,
  UNSEALED,
  type ConversationChangedPaths,
} from "./conversation-changed-paths.js";
import { isConversationWorkspace } from "./conversation-workspace.js";
import type { WorkforceAssignment } from "./types.js";
import { readWorkspace } from "./workspace-store.js";
import type { AgentWorkspace } from "./workspace-types.js";

async function directoryExists(path: string | undefined): Promise<boolean> {
  if (path === undefined) return false;
  const info = await lstat(path).catch(() => null);
  return info !== null && info.isDirectory();
}

/**
 * Whether a generation's recorded changes hold now: the record still speaks for the same open
 * generation and base, its worktree still exists, and its lease expired less than a day ago.
 */
async function holds(
  workspace: AgentWorkspace,
  record: ConversationChangedPaths,
  assignment: WorkforceAssignment | undefined,
  now: Date,
): Promise<boolean> {
  const lease = assignment?.lease ?? null;
  return (
    UNSEALED.has(workspace.state) &&
    record.generation === workspace.generation &&
    record.baseCommit === workspace.baseCommit &&
    lease !== null &&
    Date.parse(lease.expiresAt) > now.getTime() - CHANGED_PATHS_HOLD_AFTER_LEASE_MS &&
    (await directoryExists(workspace.ownerWorkspacePath))
  );
}

/**
 * Whether a generation of the claimant's own agent sits idle, its lease expired: that agent
 * continuing its own parked work elsewhere, such as rebasing the pull request it opened there, is
 * no conflict. A same-agent generation whose lease is live still holds, since the agent may write
 * in both at once.
 */
function idleOwnGeneration(
  workspace: AgentWorkspace,
  assignment: WorkforceAssignment | undefined,
  claimantAgentId: string | null,
  now: Date,
): boolean {
  const lease = assignment?.lease ?? null;
  return (
    claimantAgentId !== null &&
    workspace.agentId === claimantAgentId &&
    (lease === null || Date.parse(lease.expiresAt) <= now.getTime())
  );
}

/**
 * Other conversations' uncommitted changed paths as holders of a claim, read at its moment: a
 * committed change holds nothing, even before it merges (ADR-0679). It reads
 * only the generations that have a changes file, so a repository where no conversation ever
 * reconciled pays one directory read. A record or file it cannot use holds nothing, and neither
 * does an idle generation of the claimant's own agent.
 */
export async function readUnsealedChangedPathHolders(input: {
  repositoryRoot: string;
  /** The workforce directory the claim already resolved; reading it prepares nothing. */
  workforceDirectory: string;
  /** The claimant's conversation, whose own generations never hold against it. */
  claimantConversationId: string | null;
  /** The claimant's agent, whose idle generations never hold against it; null for none. */
  claimantAgentId: string | null;
  /** Every assignment, as the claim read them under the scheduler lock. */
  assignments: readonly WorkforceAssignment[];
  now: Date;
}): Promise<ChangedPathHolder[]> {
  const folder = changesFolder(input.workforceDirectory);
  const holders: ChangedPathHolder[] = [];
  for (const workspaceId of await recordIds(folder)) {
    const workspace = (await readWorkspace(input.repositoryRoot, workspaceId).catch(() => null))
      ?.workspace;
    if (
      workspace === undefined ||
      !isConversationWorkspace(workspace) ||
      workspace.conversationId === input.claimantConversationId
    )
      continue;
    const record = await readRecord(folder, workspaceId);
    const assignment = input.assignments.find(
      (item) => item.assignmentId === workspace.assignmentId,
    );
    if (
      record === null ||
      idleOwnGeneration(workspace, assignment, input.claimantAgentId, input.now) ||
      !(await holds(workspace, record, assignment, input.now))
    )
      continue;
    for (const path of heldUncommittedPaths(record).paths)
      holders.push({
        path,
        holderAgentId: workspace.agentId,
        holderWorkspaceId: workspace.conversationId!,
        holderAssignmentId: workspace.assignmentId,
        code: "path_changed_unsealed",
      });
  }
  return holders;
}
