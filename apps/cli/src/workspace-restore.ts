// `workspace.restore` and `lervo workspace restore`: opens a new workspace that holds a retired
// workspace's kept changes again (Lervo ADE sessions, "Restoring a removed workspace"). The new
// workspace has its own path, branch, workstream, and session; its branch starts at the retired
// workspace's last commit, and the kept tree comes back as uncommitted changes. The retired
// session never resumes, and the kept ref stays until its lifetime prunes it.
import { CommandFailure } from "./command-error-output.js";
import type { HostedLaunchRecord } from "./hosted-launch-records.js";
import { type RetiredChanges, RetiredChangesNotRestored } from "./retired-workspace-changes.js";
import type { WorkspaceStartOptions } from "./workspace-launch-service.js";
import type { WorkspaceStartResult } from "./workspace-start.js";

export interface WorkspaceRestoreResult extends WorkspaceStartResult {
  /** The retired workspace whose kept changes the new workspace holds. */
  restoredFrom: string;
}

/** What restoring reads and starts, so tests can run it without Git or a provider. */
export interface WorkspaceRestorePorts {
  latestLaunch(workspaceId: string): Promise<HostedLaunchRecord | null>;
  repositoryRoot(projectId: string): Promise<string | null>;
  /** The workspace's worktree while it is still open, found as retiring finds it, or null. */
  openWorktree(root: string, launch: HostedLaunchRecord): Promise<string | null>;
  readKeptChanges(root: string, workspaceId: string): Promise<RetiredChanges>;
  /** The title the owner gave the retired conversation, or null. */
  ownerTitle(workspaceId: string): Promise<string | null>;
  start(options: WorkspaceStartOptions): Promise<WorkspaceStartResult>;
}

/** `lervo/<words>-<6 hex>` without its prefix and suffix, as words, or null for another form. */
function titleOfBranch(branch: string): string | null {
  const match = /^lervo\/([a-z0-9]+(?:-[a-z0-9]+)*)-[a-f0-9]{6}$/u.exec(branch);
  return match === null || match[1] === "work" ? null : match[1]!.replaceAll("-", " ");
}

/** The first turn of the restored session, which names what it holds and where it came from. */
export function restoredInstruction(workspaceId: string, title: string, branch: string): string {
  return [
    `This conversation restores "${title}", a removed workspace (${workspaceId}, branch ${branch}).`,
    "The uncommitted changes it had when it was removed are back in this worktree, still uncommitted, on a new branch that starts at its last commit.",
    "Review them with `git status` and `git diff`, then continue that work.",
  ].join("\n");
}

/** The start's failure in restore's terms: Git's, at the step that failed. */
function restoreFailure(error: unknown, workspaceId: string): unknown {
  if (!(error instanceof CommandFailure) || error.code !== "workspace_start_failed") return error;
  if (error.details.stage !== "workspace") return error;
  const step = error.details.cause === RetiredChangesNotRestored.code ? "changes" : "workspace";
  return new CommandFailure(
    "git_failed",
    step === "changes"
      ? "Lervo could not put the kept changes back in the new worktree, so it removed the new workspace. The kept changes are unchanged."
      : "Lervo could not create the new worktree and branch. The kept changes are unchanged.",
    { workspaceId, stage: step, rolledBack: error.details.rolledBack },
  );
}

export async function restoreRetiredWorkspace(
  workspaceId: string,
  ports: WorkspaceRestorePorts,
): Promise<WorkspaceRestoreResult> {
  const launch = await ports.latestLaunch(workspaceId);
  const root = launch === null ? null : await ports.repositoryRoot(launch.projectId);
  if (launch === null || root === null)
    throw new CommandFailure(
      "workspace_not_found",
      "No hosted workspace with that ID was prepared in a registered repository on this host.",
      { workspaceId },
    );
  if ((await ports.openWorktree(root, launch)) !== null)
    throw new CommandFailure(
      "workspace_not_retired",
      "The workspace is still open, so there is nothing to restore. Open it instead.",
      { workspaceId },
    );
  const kept = await ports.readKeptChanges(root, workspaceId);
  if (kept.status === "missing")
    throw new CommandFailure(
      "retired_changes_missing",
      "Lervo keeps no changes of this workspace: it had none when it was removed, or they passed their 14 days or the newest 10.",
      { workspaceId },
    );
  if (kept.status === "unreadable")
    throw new CommandFailure(
      "retired_changes_unreadable",
      "The kept changes of this workspace cannot be read: the ref is not a commit, or the workspace's last commit is gone.",
      { workspaceId },
    );
  const title =
    (await ports.ownerTitle(workspaceId)) ?? titleOfBranch(launch.branch) ?? "Restored work";
  const started = await ports
    .start({
      instruction: restoredInstruction(workspaceId, title, launch.branch),
      repository: launch.projectId,
      provider: launch.provider,
      mode: launch.conversationMode,
      title,
      ...(launch.participants === undefined
        ? launch.agentId === undefined
          ? {}
          : { participants: [launch.agentId] }
        : { participants: launch.participants }),
      ...(launch.questions === true ? { questions: true } : {}),
      restore: { commit: kept.commit, parent: kept.parent },
    })
    .catch((error: unknown) => {
      throw restoreFailure(error, workspaceId);
    });
  return { ...started, restoredFrom: workspaceId };
}
