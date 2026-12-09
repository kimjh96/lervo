// Branch claims (Lervo ADE coordination, "Branch claims"): a push to a branch, or a detached
// switch onto one, is refused while another live conversation's worktree has the branch checked
// out or tracks it, and a push is refused when it would drop commits its worktree never had. The
// base branch is no branch claim. Each refusal names the conversation and its agent.
import type { HostedBranchTarget } from "@lervo/adapter-contract";
import { listWorkspaces, type AgentWorkspace } from "@lervo/agent-workforce";

import { resolveBranchTarget, type ClaimedBranch } from "./branch-claim-target.js";
import {
  branchHeldMessage,
  droppedCommitsMessage,
  unresolvedBranchMessage,
} from "./branch-claim-message.js";
import { droppedByPush, worktreeThatMade } from "./branch-dropped-commits.js";
import { findBranchHolders, liveConversationWorktrees } from "./branch-holders.js";
import type { ClaimDecision, ClaimHolder } from "./claim-contract.js";
import { describeHolder } from "./claim-holder.js";
import {
  conversationOf,
  hostedLaunchRecordsPath,
  latestHostedLaunch,
} from "./hosted-launch-records.js";
import { sessionLabel } from "./session-label.js";
import { defaultBranchOf } from "./workspace-base.js";

/** The claimant a branch claim judges for: its conversation, lead, and repository. */
export interface BranchClaimant {
  readonly repositoryRoot: string;
  readonly conversationId: string;
  readonly agentId: string;
}

/** The base branch's names: the repository's default, or `main` and `master` when it has none. */
export async function baseBranches(repositoryRoot: string): Promise<ReadonlySet<string>> {
  const base = await defaultBranchOf(repositoryRoot).catch(() => null);
  return new Set(base === null ? ["main", "master"] : [base.branch]);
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
 * workspace itself and no session.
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

/** What a branch claim reads once per request, on first need. */
class BranchClaimReads {
  private workspaceList: Promise<AgentWorkspace[]> | undefined;
  private bases: Promise<ReadonlySet<string>> | undefined;

  constructor(readonly claimant: BranchClaimant) {}

  workspaces(): Promise<AgentWorkspace[]> {
    return (this.workspaceList ??= listWorkspaces(this.claimant.repositoryRoot));
  }

  baseBranches(): Promise<ReadonlySet<string>> {
    return (this.bases ??= baseBranches(this.claimant.repositoryRoot));
  }

  async holder(agentId: string, workspaceId: string, worktree: string): Promise<ClaimHolder> {
    const writer = await workspaceWriter(workspaceId);
    return {
      ...(await describeHolder({
        repositoryRoot: this.claimant.repositoryRoot,
        agentId,
        workspaceId: writer.conversationId,
        workspaces: await this.workspaces(),
      })),
      kind: "branch",
      worktree,
      session: writer.session,
    };
  }
}

/** A refusal of `claimed` with `code` and `message`, naming the branch and no path. */
function branchDenial(
  target: HostedBranchTarget,
  claimed: Pick<ClaimedBranch, "remote" | "branch"> | null,
  code: string,
  holder: ClaimHolder | null,
  message: string,
): ClaimDecision {
  return {
    decision: "deny",
    code,
    paths: [],
    holder,
    message,
    branch: { target, remote: claimed?.remote ?? null, name: claimed?.branch ?? null },
  };
}

/** Whose holding of `claimed` refuses it, or null when no other conversation holds it. */
async function heldDenial(
  reads: BranchClaimReads,
  target: HostedBranchTarget,
  claimed: ClaimedBranch,
): Promise<ClaimDecision | null> {
  const [held] = await findBranchHolders({
    repositoryRoot: reads.claimant.repositoryRoot,
    claimantConversationId: reads.claimant.conversationId,
    remote: claimed.remote,
    branch: claimed.branch,
    workspaces: await reads.workspaces(),
  });
  if (held === undefined) return null;
  const holder = await reads.holder(held.agentId, held.conversationId, held.worktree);
  return branchDenial(
    target,
    claimed,
    "branch_held",
    holder,
    branchHeldMessage({
      operation: claimed.operation,
      remote: claimed.remote,
      branch: claimed.branch,
      holder,
      localBranch: held.localBranch,
      claimantAgentId: reads.claimant.agentId,
    }),
  );
}

/** The refusal of a push that would drop commits its worktree never had, or null. */
async function droppedDenial(
  reads: BranchClaimReads,
  target: HostedBranchTarget,
  claimed: ClaimedBranch,
): Promise<ClaimDecision | null> {
  if (claimed.operation !== "push" || claimed.remote === null) return null;
  const commits = await droppedByPush(claimed);
  if (commits.length === 0) return null;
  const live = await liveConversationWorktrees(
    await reads.workspaces(),
    reads.claimant.conversationId,
  );
  const madeIn = await worktreeThatMade(commits, [...live.keys()]);
  const maker = madeIn === null ? undefined : live.get(madeIn);
  const madeBy =
    maker === undefined ? null : await reads.holder(maker.agentId, maker.conversationId!, madeIn!);
  return branchDenial(
    target,
    claimed,
    "branch_commits_dropped",
    madeBy,
    droppedCommitsMessage({
      remote: claimed.remote,
      branch: claimed.branch,
      commits,
      madeBy,
      claimantAgentId: reads.claimant.agentId,
    }),
  );
}

/**
 * The refusal of the first of `targets` that another conversation holds, that would drop commits,
 * or that Lervo cannot read; null when every target is free, so the call's paths decide. A target
 * Git would reject itself, such as a push from a detached head with no refspec, claims nothing.
 */
export async function decideBranchClaim(
  claimant: BranchClaimant,
  targets: readonly HostedBranchTarget[],
  signal?: AbortSignal,
): Promise<ClaimDecision | null> {
  const reads = new BranchClaimReads(claimant);
  for (const target of targets) {
    const resolution = await resolveBranchTarget(target, signal);
    if (resolution.kind === "unresolved")
      return branchDenial(
        target,
        null,
        "branch_unresolved",
        null,
        unresolvedBranchMessage(resolution.operand),
      );
    if (resolution.kind === "none") continue;
    const { claimed } = resolution;
    if ((await reads.baseBranches()).has(claimed.branch)) continue;
    signal?.throwIfAborted();
    const denial =
      (await heldDenial(reads, target, claimed)) ?? (await droppedDenial(reads, target, claimed));
    if (denial !== null) return denial;
  }
  return null;
}
