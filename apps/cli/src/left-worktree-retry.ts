// Closing again what a close left (ADR-0703): a conversation that closed while a worktree of it
// stayed, because something in it could not be told apart from an only copy, is closed again once
// each time the resident core starts. The same close runs, by the same rules, so what may be the
// only copy still stays. It runs only when every worktree it left would go now, so a conversation
// that is closed is never listed as open meanwhile.
import { access } from "node:fs/promises";

import {
  conversationCleanupReportPath,
  readConversationCleanupReport,
} from "./conversation-cleanup-report.js";
import { type WorktreeState, worktreeState } from "./conversation-worktree-state.js";

export interface LeftWorktreeRetry {
  readonly reportPath: string;
  /** The worktree check of a close again, which also carries out old build output. */
  state(worktree: string): Promise<WorktreeState>;
  /**
   * Closes the finished conversation again, as `workspace.retire` with `finished: true` and
   * `again: true` does: a refusal leaves the report as it was.
   */
  close(workspaceId: string): Promise<unknown>;
}

export interface LeftWorktreeRetryOutcome {
  /** Conversations closed again, every left worktree of them checking as one that goes. */
  readonly closedAgain: readonly string[];
  /** Conversations a close was tried for and refused. */
  readonly refused: readonly string[];
}

const present = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** The conversations that closed with worktrees left, each with those still on disk. */
async function leftWorktrees(reportPath: string): Promise<Map<string, string[]>> {
  const reading = await readConversationCleanupReport(reportPath).catch(() => null);
  const left = new Map<string, string[]>();
  if (reading?.status !== "read") return left;
  for (const entry of reading.report.kept)
    if (entry.closed && (await present(entry.path)))
      left.set(entry.workspaceId, [...(left.get(entry.workspaceId) ?? []), entry.path]);
  return left;
}

export async function retryLeftWorktrees(
  retry: LeftWorktreeRetry,
): Promise<LeftWorktreeRetryOutcome> {
  const closedAgain: string[] = [];
  const refused: string[] = [];
  for (const [workspaceId, paths] of await leftWorktrees(retry.reportPath)) {
    const states = await Promise.all(paths.map((path) => retry.state(path)));
    if (!states.every((state) => state.kind === "remove")) continue;
    const closed = await retry.close(workspaceId).then(
      () => true,
      () => false,
    );
    (closed ? closedAgain : refused).push(workspaceId);
  }
  return { closedAgain, refused };
}

/** The retry with this host's report and worktree check. */
export function hostLeftWorktreeRetry(
  close: LeftWorktreeRetry["close"],
  environment: NodeJS.ProcessEnv = process.env,
): LeftWorktreeRetry {
  return {
    reportPath: conversationCleanupReportPath(environment),
    state: (worktree) => worktreeState(worktree, { buildOutput: true }),
    close,
  };
}
