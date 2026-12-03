// Who holds a branch (Lervo ADE coordination, "Branch claims"): another live conversation whose
// worktree has the branch checked out, or has a checked-out branch whose upstream is it. One Git
// call reads every worktree's checked-out branch and its upstream from the shared refs.
import { realpath } from "node:fs/promises";

import {
  isConversationWorkspace,
  listWorkspaces,
  newestConversationWorkspace,
  type AgentWorkspace,
} from "@lervo/agent-workforce";

import { closedConversations } from "./closed-conversations.js";
import { runGit } from "./workspace-base-git.js";

/** A conversation whose worktree holds a branch, and how. */
export interface BranchHolder {
  readonly conversationId: string;
  /** The conversation's lead, from its newest generation's record. */
  readonly agentId: string;
  readonly worktree: string;
  /** The branch checked out in that worktree. */
  readonly localBranch: string;
  /** `checked_out`: the local branch is the claimed one; `upstream`: it tracks the claimed one. */
  readonly via: "checked_out" | "upstream";
}

/**
 * A conversation's states that hold nothing: retired, or on the way to removal. A conversation
 * whose newest generation is sealed or waits for integration is still live.
 */
const RELEASED_STATES = new Set(["removed", "removing", "recovery_required", "cleanup_eligible"]);

const HEADS = "refs/heads/";

/** The live conversations' worktrees by real path, other than `claimantConversationId`'s. */
export async function liveConversationWorktrees(
  workspaces: readonly AgentWorkspace[],
  claimantConversationId: string | null,
): Promise<Map<string, AgentWorkspace>> {
  const conversations = new Set(
    workspaces.filter(isConversationWorkspace).map((workspace) => workspace.conversationId!),
  );
  const isClosed = await closedConversations();
  const live = new Map<string, AgentWorkspace>();
  for (const conversationId of conversations) {
    if (conversationId === claimantConversationId) continue;
    const newest = newestConversationWorkspace(workspaces, conversationId);
    if (newest === null || RELEASED_STATES.has(newest.state) || (await isClosed(newest))) continue;
    const path = newest.ownerWorkspacePath;
    if (path === undefined) continue;
    live.set(await realpath(path).catch(() => path), newest);
  }
  return live;
}

/** Each local branch checked out in some worktree, with that worktree and its upstream. */
async function checkedOutBranches(repositoryRoot: string) {
  const output = await runGit(repositoryRoot, [
    "for-each-ref",
    "--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(worktreepath)",
    HEADS,
  ]);
  return output
    .split("\n")
    .map((line) => line.split("\0"))
    .filter(([, , , worktree]) => worktree !== undefined && worktree !== "")
    .map(([ref = "", upstreamRemote = "", upstreamRef = "", worktree = ""]) => ({
      branch: ref.slice(HEADS.length),
      upstreamRemote,
      upstreamBranch: upstreamRef.startsWith(HEADS) ? upstreamRef.slice(HEADS.length) : "",
      worktree,
    }));
}

/**
 * The other live conversations that hold `branch` on `remote`: a worktree that has it checked out
 * under the same name, or has checked out a branch whose upstream is it. A null remote matches an
 * upstream on any remote. The claimant's own conversation, in any of its generations, holds
 * nothing against itself; the same agent leading another conversation does. Retired, removed, and
 * closed conversations hold nothing, a closed one whose worktree was left included. This is the one holder check: the claim hook calls it before a push
 * or a detach, and a Git `pre-push` hook may call it with the refs Git hands it.
 */
export async function findBranchHolders(input: {
  readonly repositoryRoot: string;
  readonly claimantConversationId: string | null;
  readonly remote: string | null;
  readonly branch: string;
  /** The repository's workspace records, when the caller has read them already. */
  readonly workspaces?: readonly AgentWorkspace[];
}): Promise<BranchHolder[]> {
  const workspaces = input.workspaces ?? (await listWorkspaces(input.repositoryRoot));
  const live = await liveConversationWorktrees(workspaces, input.claimantConversationId);
  if (live.size === 0) return [];
  const holders: BranchHolder[] = [];
  for (const checkedOut of await checkedOutBranches(input.repositoryRoot)) {
    const workspace = live.get(
      await realpath(checkedOut.worktree).catch(() => checkedOut.worktree),
    );
    if (workspace === undefined) continue;
    const tracks =
      checkedOut.upstreamBranch === input.branch &&
      (input.remote === null || checkedOut.upstreamRemote === input.remote);
    const via = checkedOut.branch === input.branch ? "checked_out" : tracks ? "upstream" : null;
    if (via === null) continue;
    holders.push({
      conversationId: workspace.conversationId!,
      agentId: workspace.agentId,
      worktree: checkedOut.worktree,
      localBranch: checkedOut.branch,
      via,
    });
  }
  return holders;
}
