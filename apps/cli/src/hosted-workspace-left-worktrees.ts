// `workspace.left`: names the folders a removal left because Lervo does not make worktrees there
// (ADR-0884). It reads Git again and changes nothing, so it answers alike before a removal, after
// one that stopped or whose answer was lost, and once the workspace has left the list.
import type { WorkspaceLeftResult } from "@lervo/session-host-contract";

import type { HostedPlace } from "./hosted-launch-records.js";
import { locateHostedWorkspace, type WorkspaceLocation } from "./hosted-workspace-location.js";

/** What naming the left folders reads. */
export interface LeftWorktreeReads extends WorkspaceLocation {
  /** The member workspaces of the conversation, by their own workspace IDs (ADR-0661). */
  membersOf(workspaceId: string): Promise<string[]>;
  /** Folders made for the branch, or with it checked out, that stand where Lervo makes none. */
  worktreesElsewhere(root: string, branch: string): Promise<string[]>;
}

/** The folders left for one workspace, without its members'. */
export async function leftWorktreesOfPlace(
  reads: Pick<LeftWorktreeReads, "worktreesElsewhere">,
  root: string,
  { workspaceId, branch }: Pick<HostedPlace, "workspaceId" | "branch">,
): Promise<WorkspaceLeftResult["leftWorktrees"]> {
  return (await reads.worktreesElsewhere(root, branch)).map((path) => ({ workspaceId, path }));
}

/**
 * The folders left for a conversation and its members, members first as the removal names them.
 * Fails with `workspace_not_found` once no launch record names the workspace, since what was left
 * is then unknown.
 */
export async function readLeftWorktrees(
  workspaceId: string,
  reads: LeftWorktreeReads,
): Promise<WorkspaceLeftResult> {
  const members = (await reads.membersOf(workspaceId)).filter((member) => member !== workspaceId);
  const leftWorktrees: WorkspaceLeftResult["leftWorktrees"] = [];
  for (const id of [...members, workspaceId]) {
    const { launch, root } = await locateHostedWorkspace(id, reads);
    leftWorktrees.push(...(await leftWorktreesOfPlace(reads, root, launch)));
  }
  return { workspaceId, leftWorktrees };
}
