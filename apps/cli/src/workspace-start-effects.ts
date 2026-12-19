// The real effects of `lervo workspace start` and `open`: Git and the workstream service.
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { conversationWorkspaceRecordId } from "@lervo/agent-workforce";
import {
  openProjectStorage,
  repositoryCoordinateDigest,
  resolveRepositoryCoordinationHome,
} from "@lervo/project-storage";
import {
  applyWorkstreamStartPlan,
  createWorkstreamStartPlan,
  WorkstreamBindingsBusyError,
} from "@lervo/repository-knowledge";
import type { WorkspaceOwnershipMarker } from "@lervo/workspace-host";
import { GitWorkspaceHostAdapter } from "@lervo/workspace-host-git";

import { CommandFailure } from "./command-error-output.js";
import { bindCheckedOutBranch } from "./workstream-branch-selection.js";
import { workstreamSnapshotRecorder } from "./workstream-recording.js";
import { keepCheckoutLervoLocal } from "./workspace-local-lervo.js";
import { observeRepositoryHead } from "./workstream-repository-head.js";
import { defaultBranchOf } from "./workspace-base.js";
import type { WorkspacePlacement } from "./workspace-start.js";
import { resolveCommandRoots } from "./terminal-roots.js";

const execute = promisify(execFile);

function hex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

async function git(root: string, arguments_: string[]): Promise<string> {
  const { stdout } = await execute("git", ["-C", root, ...arguments_], { encoding: "utf8" });
  return stdout.trim();
}

/**
 * The tip of the repository's default branch, resolved as the workspace's base resolves it, or the
 * checked-out commit when the repository names none.
 */
export async function defaultBranchCommit(root: string): Promise<string> {
  const resolved = await defaultBranchOf(root).catch(() => null);
  return git(root, ["rev-parse", "--verify", `${resolved?.ref ?? "HEAD"}^{commit}`]);
}

/**
 * The ownership marker of the conversation's first generation. It names the generation's own
 * workspace record, derived from the conversation's workspace ID, so every reader that rebuilds a
 * marker from a record finds it; a later generation replaces it by compare-and-swap. The adapter
 * names itself, and the path digest is of the worktree's real path, as the record's is.
 */
function ownership(
  placement: WorkspacePlacement,
  repositoryInstanceId: string,
  host: { kind: "git"; version: string },
  realWorkspacePath: string,
) {
  const marker: WorkspaceOwnershipMarker = {
    schemaVersion: 1,
    workspaceId: conversationWorkspaceRecordId(placement.workspaceId, 1),
    generation: 1,
    repositoryInstanceId,
    adapterKind: host.kind,
    adapterVersion: host.version,
    creationPlanId: `wpl_${hex(12)}`,
    pathDigest: repositoryCoordinateDigest(realWorkspacePath),
  };
  return {
    repositoryRoot: placement.repositoryRoot,
    workspacePath: placement.workspacePath,
    baseCommit: placement.baseCommit,
    marker,
  };
}

/** The Git effects of the workspace stage and their reversal. */
export function gitWorkspaceEffects() {
  const host = new GitWorkspaceHostAdapter();
  let owned: ReturnType<typeof ownership> | null = null;
  return {
    /** The marker the workspace stage wrote, for the coordination stage to bind; null before. */
    provisionedMarker(): WorkspaceOwnershipMarker | null {
      return owned?.marker ?? null;
    },
    async provisionWorkspace(placement: WorkspacePlacement): Promise<void> {
      const home = await resolveRepositoryCoordinationHome(placement.repositoryRoot);
      const parent = dirname(placement.workspacePath);
      await mkdir(parent, { recursive: true });
      // The worktree does not exist yet; its real path is its parent's real path and its leaf.
      const real = resolve(await realpath(parent), basename(placement.workspacePath));
      owned = ownership(placement, home.repositoryInstanceId, host, real);
      await host.provisionBranch({
        ...owned,
        branch: placement.branch,
        idempotencyKey: `idk_${hex(12)}`,
      });
      await keepCheckoutLervoLocal(placement.repositoryRoot, placement.workspacePath);
    },
    async removeWorkspace(placement: WorkspacePlacement): Promise<void> {
      // Right after creation the checkout holds only Lervo's own state, so discarding is safe.
      if (owned !== null)
        await host.removeDiscardingChanges({ ...owned, idempotencyKey: `idk_${hex(12)}` });
      await host.removeBranch({
        repositoryRoot: placement.repositoryRoot,
        branch: placement.branch,
        expectedCommit: placement.baseCommit,
      });
    },
  };
}

/**
 * Starts the workstream of the new worktree, as `lervo workstream start --apply-now` would run
 * there: its events go to the registered repository the worktree records into, bound to the
 * worktree's branch, and the worktree keeps its own current projection.
 */
export async function startWorkstreamIn(input: {
  root: string;
  title: string;
  objective: string;
}): Promise<string> {
  const roots = await resolveCommandRoots(input.root);
  const storage = await openProjectStorage(roots.evidenceRoot);
  try {
    const now = new Date();
    const plan = await createWorkstreamStartPlan({
      repositoryRoot: input.root,
      projectId: storage.manifest.projectId,
      draft: {
        schemaVersion: 1,
        title: input.title,
        objective: input.objective,
        status: "active",
        blockers: [],
        nextActions: [],
        notes: [],
        references: [],
        pendingApprovals: [],
        pendingDecisions: [],
      },
      bookkeeping: {
        recordedAt: now.toISOString(),
        repositoryHead: await observeRepositoryHead(input.root, now),
      },
    });
    if (plan.status !== "ready")
      throw new CommandFailure("workstream_start_blocked", "The workstream could not start.", {
        blockers: plan.blockers.map((blocker) => blocker.code),
      });
    const actor = { kind: "user" as const, provider: null };
    const receipt = await applyWorkstreamStartPlan({
      plan,
      now,
      actor: actor.kind,
      recordApplied: workstreamSnapshotRecorder({ storage, actor, operation: "start" }),
    });
    // A busy lock must not fail a start whose workstream is recorded: the worktree's first
    // selection binds the projection this start left, which no other binding names.
    await bindCheckedOutBranch(input.root, receipt.workstreamId, roots.evidenceRoot).catch(
      (error: unknown) => {
        if (!(error instanceof WorkstreamBindingsBusyError)) throw error;
      },
    );
    return receipt.workstreamId;
  } finally {
    await storage.close();
  }
}

/** A repository's worktrees: each checked-out branch's, and every worktree's path. */
export interface WorktreeListing {
  readonly byBranch: Map<string, string>;
  /** Every worktree, whatever it has checked out, a branch or a detached commit. */
  readonly paths: Set<string>;
}

/** The repository's worktrees, from one `git worktree list`. */
export async function listWorktrees(root: string): Promise<WorktreeListing> {
  const byBranch = new Map<string, string>();
  const paths = new Set<string>();
  try {
    const listing = await git(root, ["worktree", "list", "--porcelain"]);
    let path: string | null = null;
    for (const line of listing.split("\n")) {
      if (line.startsWith("worktree ")) {
        path = resolve(line.slice("worktree ".length));
        paths.add(path);
      }
      const branch = line.startsWith("branch refs/heads/")
        ? line.slice("branch refs/heads/".length)
        : null;
      if (branch !== null && path !== null) byBranch.set(branch, path);
    }
  } catch {
    // A repository Git cannot read lists no worktrees.
  }
  return { byBranch, paths };
}

/** Each checked-out branch's worktree, from one `git worktree list`. */
export async function worktreesByBranch(root: string): Promise<Map<string, string>> {
  return (await listWorktrees(root)).byBranch;
}

/** The worktree that has `branch` checked out, or null. */
export async function worktreeOfBranch(root: string, branch: string): Promise<string | null> {
  return (await worktreesByBranch(root)).get(branch) ?? null;
}
