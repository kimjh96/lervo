// What a conversation generation's recorded changed paths hold (Lervo ADE coordination,
// "Reconciliation" and "Conflicts"): whether a record still holds its paths now, and which
// unsealed changes of other conversations stand as holders of a claim.
import { lstat } from "node:fs/promises";

import { inspectRepositoryCoordinationHome } from "@lervo/project-storage";

import type { ChangedPathHolder } from "./assignment-path-conflict.js";
import { listAssignments } from "./assignment-state.js";
import {
  CHANGED_PATHS_HOLD_AFTER_LEASE_MS,
  changesFolder,
  heldUncommittedPaths,
  readRecord,
  recordIds,
  UNSEALED,
  type ConversationChangedPaths,
} from "./conversation-changed-paths.js";
import {
  overlappingEntries,
  reviewedEntries,
  type HeldChangeCandidate,
  type HeldChangeReview,
} from "./conversation-held-change-review.js";
import { isConversationWorkspace } from "./conversation-workspace.js";
import { PathScopeIndex } from "./path-scope-index.js";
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

/** Who reads the records: the claimant, whose own generations and idle ones never hold. */
interface HoldingRecordsInput {
  repositoryRoot: string;
  /** The workforce directory the claim already resolved; reading it prepares nothing. */
  workforceDirectory: string;
  /** The claimant's conversation, whose own generations never hold against it. */
  claimantConversationId: string | null;
  /** The claimant's agent, whose idle generations never hold against it; null for none. */
  claimantAgentId: string | null;
  /** Every assignment, as the claim read them. */
  assignments: readonly WorkforceAssignment[];
  now: Date;
}

/**
 * Each other conversation's generation whose recorded changes hold now, with the entries they
 * hold. It reads only the generations that have a changes file, so a repository where no
 * conversation ever reconciled pays one directory read. A record or file it cannot use holds
 * nothing, and neither does an idle generation of the claimant's own agent.
 */
async function holdingRecords(input: HoldingRecordsInput): Promise<
  {
    workspace: AgentWorkspace;
    record: ConversationChangedPaths;
    held: string[];
  }[]
> {
  const folder = changesFolder(input.workforceDirectory);
  const found: { workspace: AgentWorkspace; record: ConversationChangedPaths; held: string[] }[] =
    [];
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
    found.push({ workspace, record, held: heldUncommittedPaths(record).paths });
  }
  return found;
}

/**
 * Other conversations' uncommitted changed paths as holders of a claim, read at its moment: a
 * committed change holds nothing, even before it merges (ADR-0679). A review of a record's own
 * version, made by looking at the holder's worktree before the lock, drops the entries that
 * worktree no longer changes and names what it saw for the rest.
 */
export async function readUnsealedChangedPathHolders(
  input: HoldingRecordsInput & {
    /** What the holders' worktrees showed for the entries this claim meets. */
    heldChangeReviews?: readonly HeldChangeReview[];
  },
): Promise<ChangedPathHolder[]> {
  const holders: ChangedPathHolder[] = [];
  for (const { workspace, record, held } of await holdingRecords(input))
    for (const entry of reviewedEntries(held, record, input.heldChangeReviews))
      holders.push({
        path: entry.path,
        holderAgentId: workspace.agentId,
        holderWorkspaceId: workspace.conversationId!,
        holderAssignmentId: workspace.assignmentId,
        code: "path_changed_unsealed",
        ...(entry.seen === undefined ? {} : { seen: entry.seen }),
      });
  return holders;
}

/**
 * The records whose held entries overlap `paths`, with the holder's worktree to look at, read
 * without the scheduler lock. A claim reviews them before it takes the lock, so no Git runs under
 * it; a record rewritten since carries another `recordedAt`, and its review then applies to nothing.
 */
export async function readHeldChangeCandidates(
  input: Omit<HoldingRecordsInput, "workforceDirectory" | "assignments"> & {
    paths: readonly string[];
  },
): Promise<HeldChangeCandidate[]> {
  if (input.paths.length === 0) return [];
  const home = await inspectRepositoryCoordinationHome(input.repositoryRoot).catch(() => null);
  if (home === null) return [];
  const claimed = PathScopeIndex.of(input.paths);
  const candidates: HeldChangeCandidate[] = [];
  const records = await holdingRecords({
    ...input,
    workforceDirectory: home.workforce,
    assignments: await listAssignments(input.repositoryRoot, { readOnly: true }),
  });
  for (const { workspace, record, held } of records) {
    const paths = overlappingEntries(held, claimed);
    if (paths.length === 0 || workspace.ownerWorkspacePath === undefined) continue;
    candidates.push({
      workspaceId: record.workspaceId,
      recordedAt: record.recordedAt,
      worktree: workspace.ownerWorkspacePath,
      integrationTargetDigest: workspace.integrationTargetDigest,
      paths,
    });
  }
  return candidates;
}
