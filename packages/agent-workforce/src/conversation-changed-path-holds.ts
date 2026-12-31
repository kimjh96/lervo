// What a conversation generation's recorded changed paths hold (Lervo ADE coordination,
// "Reconciliation" and "Conflicts"): whether a record still holds its paths now, and which
// unsealed changes of other conversations stand as holders of a claim.
import { lstat } from "node:fs/promises";

import { inspectRepositoryCoordinationHome } from "@lervo/project-storage";

import type { ChangedPathHolder } from "./assignment-path-conflict.js";
import { readAssignment } from "./assignment-state.js";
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
import { AgentWorkforceError, type WorkforceAssignment } from "./types.js";
import { readTogetherThenAlone } from "./usable-record.js";
import { readUsableWorkspaces } from "./workspace-store.js";
import type { AgentWorkspace } from "./workspace-types.js";

/** Whether a worktree may still stand: true also when nobody could look. */
async function mayExist(path: string | undefined): Promise<boolean> {
  if (path === undefined) return false;
  try {
    return (await lstat(path)).isDirectory();
  } catch (error) {
    // Only a path known to be gone frees what its generation holds.
    return !["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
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
    (await mayExist(workspace.ownerWorkspacePath))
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

/** An assignment on its own, or undefined when the repository has none of that ID. */
async function storedAssignment(
  repositoryRoot: string,
  assignmentId: string,
): Promise<WorkforceAssignment | undefined> {
  try {
    return await readAssignment(repositoryRoot, assignmentId);
  } catch (error) {
    if (error instanceof AgentWorkforceError && error.code === "assignment_not_found")
      return undefined;
    throw error;
  }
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
  /** The named workspaces, by ID; one that is gone, removed or invalid may be left out. */
  workspacesOf: (workspaceIds: readonly string[]) => Promise<ReadonlyMap<string, AgentWorkspace>>;
  /** The assignment a workspace record names, or undefined when there is none. */
  assignmentOf: (assignmentId: string) => Promise<WorkforceAssignment | undefined>;
  /** Whether a record's held entries matter to the reader; the others cost only their own file. */
  concerns: (held: readonly string[]) => boolean;
  now: Date;
}

interface HoldingRecord {
  workspace: AgentWorkspace;
  record: ConversationChangedPaths;
  held: string[];
}

/**
 * Each other conversation's generation whose recorded changes hold now, with the entries they
 * hold. It reads the changes files first, and then only the workspaces and assignments of the
 * records that hold an entry the reader is concerned with: a claim that meets no record pays for
 * the changes files alone, however many generations and assignments the repository ever had. A
 * record or file it read and cannot use holds nothing, and neither does an idle generation of the
 * claimant's own agent. One it could not read is read again on its own, and then fails the reader.
 */
async function holdingRecords(input: HoldingRecordsInput): Promise<HoldingRecord[]> {
  const folder = changesFolder(input.workforceDirectory);
  const records = await readTogetherThenAlone(await recordIds(folder), (workspaceId) =>
    readRecord(folder, workspaceId),
  );
  const concerned = records.flatMap((record) => {
    if (record === null) return [];
    const held = heldUncommittedPaths(record).paths;
    return input.concerns(held) ? [{ record, held }] : [];
  });
  if (concerned.length === 0) return [];
  const workspaces = await input.workspacesOf(concerned.map(({ record }) => record.workspaceId));
  const found = await Promise.all(
    concerned.map(async ({ record, held }): Promise<HoldingRecord | null> => {
      const workspace = workspaces.get(record.workspaceId);
      if (
        workspace === undefined ||
        !isConversationWorkspace(workspace) ||
        workspace.conversationId === input.claimantConversationId
      )
        return null;
      const assignment = await input.assignmentOf(workspace.assignmentId);
      return idleOwnGeneration(workspace, assignment, input.claimantAgentId, input.now) ||
        !(await holds(workspace, record, assignment, input.now))
        ? null
        : { workspace, record, held };
    }),
  );
  return found.filter((item) => item !== null);
}

/**
 * Other conversations' uncommitted changed paths as holders of a claim, read at its moment: a
 * committed change holds nothing, even before it merges (ADR-0679). A review of a record's own
 * version, made by looking at the holder's worktree before the lock, drops the entries that
 * worktree no longer changes and names what it saw for the rest.
 */
export async function readUnsealedChangedPathHolders(
  input: Omit<HoldingRecordsInput, "workspacesOf" | "assignmentOf" | "concerns"> & {
    /** The workspaces the claim already reads, so it reads none twice; absent, only those needed. */
    liveWorkspaces?: Promise<readonly AgentWorkspace[]>;
    /** Every assignment, as the claim read them. */
    assignments: readonly WorkforceAssignment[];
    /** What the holders' worktrees showed for the entries this claim meets. */
    heldChangeReviews?: readonly HeldChangeReview[];
  },
): Promise<ChangedPathHolder[]> {
  const holders: ChangedPathHolder[] = [];
  const { liveWorkspaces } = input;
  const records = await holdingRecords({
    ...input,
    workspacesOf:
      liveWorkspaces === undefined
        ? (workspaceIds) => readUsableWorkspaces(input.repositoryRoot, workspaceIds)
        : async () =>
            new Map((await liveWorkspaces).map((workspace) => [workspace.workspaceId, workspace])),
    assignmentOf: async (assignmentId) =>
      input.assignments.find((item) => item.assignmentId === assignmentId),
    concerns: (held) => held.length !== 0,
  });
  for (const { workspace, record, held } of records)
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
  input: Omit<
    HoldingRecordsInput,
    "workforceDirectory" | "workspacesOf" | "assignmentOf" | "concerns"
  > & {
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
    workspacesOf: (workspaceIds) => readUsableWorkspaces(input.repositoryRoot, workspaceIds),
    assignmentOf: async (assignmentId) => storedAssignment(input.repositoryRoot, assignmentId),
    concerns: (held) => overlappingEntries(held, claimed).length !== 0,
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
