// The hosted workspaces of a project whose worktree path holds something the repository does not
// list as a worktree (Lervo ADE rooms, "A session's worktree"). Their turns and joins fail with
// `workspace_worktree_foreign`, and a failure alone shows only in the conversation it stopped.
// The operating attention report names each one, with the path and what clears it.
import type { WorkspaceWorktreeForeignAttentionItemV1 } from "@lervo/application-contract";
import { inOneOrder } from "@lervo/name-order-contract";

import {
  hostedLaunchRecordsPath,
  projectWorkspaceBranches,
  readHostedLaunchFile,
} from "./hosted-launch-records.js";
import { workspacePathFor } from "./workspace-start.js";
import { listWorktrees } from "./workspace-start-effects.js";
import { absentWorktree, worktreeIn } from "./workspace-worktree.js";

/** Workspaces one report names; the rest are counted nowhere and show once these are cleared. */
const MAXIMUM_FOREIGN_WORKTREES = 16;

export interface ForeignWorktree {
  readonly workspaceId: string;
  /** An absolute path on this host. */
  readonly path: string;
}

/**
 * The project's workspaces whose worktree is foreign, by workspace ID, at most 16. Records or a
 * repository that cannot be read list none: the failing request still names the code.
 */
export async function readForeignWorktrees(
  repositoryRoot: string,
  projectId: string,
): Promise<readonly ForeignWorktree[]> {
  return foreignWorktrees(repositoryRoot, projectId).then(
    ({ foreign }) => foreign,
    () => [],
  );
}

export interface ForeignWorktreeReading {
  readonly foreign: readonly ForeignWorktree[];
  /** The records do not read as a whole, so a workspace they no longer name may be foreign too. */
  readonly partial: boolean;
}

/**
 * The same workspaces, telling records that do not read from records that name none. Rejects when
 * the repository's worktrees cannot be read.
 */
export async function foreignWorktrees(
  repositoryRoot: string,
  projectId: string,
): Promise<ForeignWorktreeReading> {
  const path = hostedLaunchRecordsPath();
  const partial = (await readHostedLaunchFile(path)).status === "unreadable";
  const branches = await projectWorkspaceBranches(path, projectId);
  if (branches.size === 0) return { foreign: [], partial };
  const listing = await listWorktrees(repositoryRoot);
  const foreign: ForeignWorktree[] = [];
  for (const [workspaceId, branch] of [...branches].sort(([a], [b]) => inOneOrder(a, b))) {
    if (foreign.length >= MAXIMUM_FOREIGN_WORKTREES) break;
    if ((await worktreeIn(listing, repositoryRoot, branch)) !== null) continue;
    if ((await absentWorktree(repositoryRoot, { branch })) === "foreign")
      foreign.push({ workspaceId, path: workspacePathFor(repositoryRoot, branch) });
  }
  return { foreign, partial };
}

/** One owner item per workspace: Lervo neither removes the directory nor works around it. */
export function foreignWorktreeAttentionItems(
  foreign: readonly ForeignWorktree[] | null | undefined,
): WorkspaceWorktreeForeignAttentionItemV1[] {
  return (foreign ?? []).map(({ workspaceId, path }) => ({
    schemaVersion: 1,
    kind: "workspace_worktree_foreign",
    itemId: `workspace_worktree_foreign_${workspaceId}`,
    state: "action_required",
    path,
    workspaceId,
    actionOwner: "user",
    requiresUserAction: true,
    blocking: false,
    instruction:
      `${path} exists, but the project's repository does not list it as a worktree, so turns ` +
      `and mentions for ${workspaceId} fail with workspace_worktree_foreign and Lervo prepares ` +
      `nothing in its place. Save what the directory holds, then restore it as a worktree of ` +
      `the repository or move it away; the next turn or mention then goes through.`,
  }));
}
