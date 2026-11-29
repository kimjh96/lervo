// The real effects of restoring a retired workspace: the launch records, the repository registry,
// Git, the owner's conversation titles, and the workspace start.
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { conversationRetirementEffects } from "./conversation-retirement-effects.js";
import {
  hostedConversationProfilesPath,
  ownerConversationTitle,
} from "./hosted-conversation-profiles.js";
import { hostedLaunchRecordsPath, latestHostedLaunch } from "./hosted-launch-records.js";
import { readRetiredChanges } from "./retired-workspace-changes.js";
import { startWorkspaceFromInstruction } from "./workspace-launch-service.js";
import type { WorkspaceRestorePorts } from "./workspace-restore.js";
import { worktreeOfBranch } from "./workspace-start-effects.js";

export function workspaceRestoreEffects(): WorkspaceRestorePorts {
  const conversation = conversationRetirementEffects();
  return {
    latestLaunch: (workspaceId) => latestHostedLaunch(hostedLaunchRecordsPath(), workspaceId),
    async repositoryRoot(projectId) {
      const registrations = await listRegisteredRepositories(defaultRepositoryRegistryPath());
      return registrations.find((entry) => entry.projectId === projectId)?.repositoryRoot ?? null;
    },
    // A conversation's worktree is found by its record's path when its branch moved, as retiring
    // finds it.
    openWorktree: async (root, launch) =>
      (await worktreeOfBranch(root, launch.branch)) ??
      (await conversation.worktreeOf(root, launch.workspaceId)),
    readKeptChanges: readRetiredChanges,
    ownerTitle: (workspaceId) =>
      ownerConversationTitle(hostedConversationProfilesPath(), workspaceId),
    start: startWorkspaceFromInstruction,
  };
}
