// The real effects of retiring a hosted workspace: the launch records, the repository registry,
// Git, the process table, and the session settings files.
import { execFile } from "node:child_process";
import { realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";

import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { CommandFailure } from "./command-error-output.js";
import { conversationClosingEffects } from "./conversation-closing.js";
import { conversationRetirementEffects } from "./conversation-retirement-effects.js";
import {
  hostedLaunchRecordsPath,
  latestHostedLaunch,
  markHostedWorkspaceRetired,
} from "./hosted-launch-records.js";
import {
  hostedSessionsOfWorkspace,
  memberWorkspacesOf,
  membersForgotten,
} from "./hosted-launch-conversations.js";
import { hostedSessionSettingsDirectory } from "./hosted-session-settings.js";
import type { WorkspaceRetireEffects } from "./hosted-workspace-retire.js";
import { branchMergedIntoDefault } from "./hosted-branch-merged.js";
import { madeWorktreeOf, worktreesElsewhere } from "./made-worktrees.js";
import { processDirectories, worksIn } from "./process-directories.js";
import { keepRetiredChanges } from "./retired-workspace-changes.js";
import { worktreeOfBranch } from "./workspace-start-effects.js";

const execute = promisify(execFile);

async function git(root: string, arguments_: string[]): Promise<string> {
  const { stdout } = await execute("git", ["-C", root, ...arguments_], { encoding: "utf8" });
  return stdout.trim();
}

async function succeeds(run: Promise<unknown>): Promise<boolean> {
  return run.then(
    () => true,
    () => false,
  );
}

export function hostedWorkspaceRetireEffects(): WorkspaceRetireEffects {
  const records = hostedLaunchRecordsPath();
  return {
    latestLaunch: (workspaceId) => latestHostedLaunch(records, workspaceId),
    membersOf: (workspaceId) => memberWorkspacesOf(records, workspaceId),
    membersForgotten: (workspaceId) => membersForgotten(records, workspaceId),
    sessionsOf: (workspaceId) => hostedSessionsOfWorkspace(records, workspaceId),
    async repositoryRoot(projectId) {
      const registrations = await listRegisteredRepositories(defaultRepositoryRegistryPath());
      return registrations.find((entry) => entry.projectId === projectId)?.repositoryRoot ?? null;
    },
    worktreeOf: madeWorktreeOf,
    worktreesElsewhere,
    async inUse(worktree) {
      const target = await realpath(worktree).catch(() => resolve(worktree));
      return worksIn(await processDirectories(), target);
    },
    async hasChanges(worktree) {
      return (await git(worktree, ["status", "--porcelain", "--untracked-files=normal"])) !== "";
    },
    keepChanges: (root, worktree, workspaceId) => keepRetiredChanges(root, worktree, workspaceId),
    async removeWorktree(root, worktree, force) {
      // Without --force, Git itself refuses a worktree that changed after the check above; with
      // it, only after the changes were kept.
      await git(root, ["worktree", "remove", ...(force ? ["--force"] : []), worktree]).catch(() => {
        throw new CommandFailure(
          "workspace_has_changes",
          "Git refused to remove the workspace, which changed or is locked. Check it and retry.",
        );
      });
    },
    branchExists: (root, branch) =>
      succeeds(git(root, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])),
    branchCheckedOut: async (root, branch) => (await worktreeOfBranch(root, branch)) !== null,
    branchMerged: (root, branch) => branchMergedIntoDefault(root, branch).catch(() => false),
    async deleteBranch(root, branch) {
      await git(root, ["branch", "-D", branch]);
    },
    conversation: conversationRetirementEffects(),
    closing: conversationClosingEffects(),
    async removeSessionSettings(sessionIds) {
      const directory = hostedSessionSettingsDirectory();
      await Promise.all(
        sessionIds.map((sessionId) => rm(resolve(directory, `${sessionId}.json`), { force: true })),
      );
    },
    markRetired: (workspaceId) =>
      markHostedWorkspaceRetired(records, workspaceId, new Date().toISOString()),
  };
}
