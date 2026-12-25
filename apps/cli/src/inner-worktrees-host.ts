// This host's worktrees inside agents' places, and how one goes (ADR-0962): by the looks and the
// record a finished conversation's worktree goes by, while the place, its conversation, and every
// branch stay as they are.
import { access } from "node:fs/promises";
import { resolve } from "node:path";

import { hostAgentPlaces } from "./agent-places.js";
import { errorCode } from "./command-error-output.js";
import { worktreeState } from "./conversation-worktree-state.js";
import { tipMergedIntoDefault } from "./hosted-branch-merged.js";
import { hostedWorkspaceRetireEffects } from "./hosted-workspace-retire-effects.js";
import {
  closeInnerWorktrees,
  type InnerWorktree,
  type InnerWorktreeLimits,
  type InnerWorktreeOutcome,
  type InnerWorktreePort,
} from "./inner-worktrees.js";
import { processDirectories, worksIn } from "./process-directories.js";
import { runGit } from "./workspace-base-git.js";
import { gitDirectoryOf, lookAtWorktree } from "./worktree-use.js";

/** Whether someone locked the worktree, which says it is to stay. */
const locked = async (worktree: string) =>
  access(resolve(await gitDirectoryOf(worktree), "locked")).then(
    () => true,
    () => false,
  );

function innerWorktreePort(): InnerWorktreePort {
  const { closing, removeWorktree } = hostedWorkspaceRetireEffects();
  return {
    async worktrees() {
      const { places, unread } = await hostAgentPlaces();
      const worktrees: InnerWorktree[] = [];
      let unowned = 0;
      for (const { repositoryRoot, worktree: place, worktrees: all, owner } of places) {
        const inside = all.filter((path) => path !== place);
        if (owner === null) unowned += inside.length;
        else
          for (const worktree of inside.toSorted((left, right) => right.length - left.length))
            worktrees.push({ repositoryRoot, worktree, place, owner });
      }
      return { worktrees, unowned, unread };
    },
    async processes() {
      const directories = await processDirectories();
      return (worktree) => worksIn(directories, worktree);
    },
    landed: async ({ repositoryRoot, worktree }) =>
      tipMergedIntoDefault(repositoryRoot, await runGit(worktree, ["rev-parse", "HEAD"])),
    usedAt: async (worktree) => (await lookAtWorktree(worktree)).usedAt,
    async removal(worktree) {
      if (await locked(worktree)) return "locked";
      const state = await worktreeState(worktree);
      return state.kind === "remove" ? state : state.reason;
    },
    async remove({ repositoryRoot: root, worktree, place, owner }, { carry, commits }) {
      const title = await closing.title(owner, place);
      try {
        const recorded = await closing.closing(owner, {
          root,
          title,
          worktree,
          carry,
          commits,
          insidePlace: true,
        });
        try {
          await removeWorktree(root, worktree, false);
          return null;
        } catch {
          await recorded.undo();
          return "not_removed";
        }
      } catch (error) {
        return errorCode(error);
      }
    },
    now: () => Date.now(),
  };
}

/** One pass over this host. */
export function closeHostInnerWorktrees(
  limits?: InnerWorktreeLimits,
): Promise<InnerWorktreeOutcome> {
  return closeInnerWorktrees(innerWorktreePort(), limits);
}
