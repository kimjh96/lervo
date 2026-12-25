// Whether the processes in a hosted workspace's worktree have left it, before retiring removes it.
import { CommandFailure } from "./command-error-output.js";

/**
 * How long retiring waits for processes to leave a worktree before it refuses. A session the ADE
 * just stopped reports its end while its hooks and child processes are still finishing, so the
 * first check would refuse work that is about to leave.
 */
const LEAVE_WAIT_MS = 5000;
const LEAVE_POLL_MS = 250;

interface WorktreeUse {
  /** Whether a process works in the worktree. */
  inUse(worktree: string): Promise<boolean>;
}

/** Whether no process works in the worktree, waiting up to `waitMs` for the last ones to leave. */
async function leftOrIdle(use: WorktreeUse, worktree: string, waitMs: number): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  while (await use.inUse(worktree)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.min(LEAVE_POLL_MS, waitMs)));
  }
  return true;
}

/** Refuses with `workspace_in_use` when a process still works in the worktree after the wait. */
export async function assertLeft(
  use: WorktreeUse,
  worktree: string,
  workspaceId: string,
  waitMs: number = LEAVE_WAIT_MS,
): Promise<void> {
  if (await leftOrIdle(use, worktree, waitMs)) return;
  throw new CommandFailure(
    "workspace_in_use",
    "A process still runs in the workspace. Stop its session, leave the directory, and retry.",
    { workspaceId, path: worktree },
  );
}
