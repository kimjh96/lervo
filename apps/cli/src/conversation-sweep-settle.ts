// What a sweep does with a conversation it marked `retiring` but did not finish (ADR-0695): a
// removal that failed, or a sweep that died. A whole worktree gets its mark cleared, so the
// conversation is judged again; a gone or half-removed one is removed to the end, reported, and
// marked `retired`, so its mark never blocks the conversation forever.
import type {
  FailedRemoval,
  RemovedConversation,
  RetiringMark,
  SweepCandidate,
  SweepEffects,
} from "./conversation-sweep-effects.js";

/** The error code of a removal that failed, such as `workspace_in_use`. */
export function failureCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code !== "" ? code : "remove_failed";
}

/**
 * Leaves a conversation whose removal did not happen as the next sweep can take it: a whole
 * worktree loses its `retiring` mark and the workstream copy made for it; any other keeps both,
 * since only the mark brings it back.
 */
export async function undoMark(
  effects: SweepEffects,
  candidate: SweepCandidate,
  mark: RetiringMark,
): Promise<void> {
  if ((await effects.worktreeState(mark.path)) === "whole")
    await clearMark(effects, candidate, mark);
}

async function clearMark(effects: SweepEffects, candidate: SweepCandidate, mark: RetiringMark) {
  await effects.clearRetiring(candidate);
  if (mark.workstreamCopy !== null) await effects.dropWorkstreamCopy(mark.workstreamCopy);
}

/** What settling the marks a dead sweep left behind removed, and what failed. */
export interface Settled {
  removed: RemovedConversation[];
  failed: FailedRemoval[];
}

/**
 * Settles every stale `retiring` mark before the sweep judges anything. A removal it finishes
 * reports no bytes: the sweep that measured them died before its report.
 */
export async function settleStaleMarks(
  effects: SweepEffects,
  onRemoved: ((removed: RemovedConversation) => Promise<void>) | undefined,
): Promise<Settled> {
  const settled: Settled = { removed: [], failed: [] };
  for (const { candidate, mark } of await effects.staleRetiring()) {
    if ((await effects.worktreeState(mark.path)) === "whole") {
      await clearMark(effects, candidate, mark);
      continue;
    }
    let branchDeleted: boolean;
    try {
      ({ branchDeleted } = await effects.remove(candidate));
    } catch (error) {
      settled.failed.push({
        workspaceId: candidate.workspaceId,
        path: mark.path,
        code: failureCode(error),
      });
      continue;
    }
    const removed: RemovedConversation = {
      workspaceId: candidate.workspaceId,
      projectId: candidate.projectId,
      title: candidate.title,
      repositoryRoot: candidate.repositoryRoot,
      path: mark.path,
      branch: mark.branch,
      head: mark.head,
      branchDeleted,
      bytes: 0,
      workstreamCopy: mark.workstreamCopy,
    };
    settled.removed.push(removed);
    await onRemoved?.(removed);
    await effects.markRetired(candidate);
  }
  return settled;
}
