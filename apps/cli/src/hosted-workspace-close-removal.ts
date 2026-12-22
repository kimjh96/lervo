// How a worktree goes when a finished conversation, or a place its agent left, closes (ADR-0700,
// ADR-0869): it is recorded before it goes, and one that holds what Lervo cannot keep is left and
// listed with the reason.
import type { ConversationKeptReasonV1 } from "@lervo/application-contract";

import { CommandFailure, errorCode } from "./command-error-output.js";
import type { WorktreeState } from "./conversation-worktree-state.js";
import type { ConversationRetirementEffects } from "./conversation-retirement-effects.js";
import type { HostedPlace } from "./hosted-launch-records.js";
import type { OwnerRemovalEffects } from "./hosted-workspace-owner-removal.js";

/** What closing one worktree reads and changes. */
type CloseRemovalEffects = Pick<OwnerRemovalEffects, "closing" | "removeWorktree"> & {
  readonly conversation: Pick<ConversationRetirementEffects, "holds">;
};

/** The finished conversation being closed, or the one place of an open one its agent left. */
export interface Closing {
  readonly launch: HostedPlace;
  readonly title: string;
  /** Whether it is only a place its agent left, and no conversation closes. */
  readonly agentLeft?: true;
  /** Refuses unless it may still close, asked before anything goes and before each worktree does. */
  assertDone(): Promise<void>;
}

/** Refuses to close a conversation whose worktree still holds work that goes on. */
export function assertNotOpen(
  { launch }: Closing,
  worktree: string,
  state: WorktreeState,
): asserts state is Exclude<WorktreeState, { kind: "open" }> {
  if (state.kind !== "open") return;
  throw new CommandFailure(
    "conversation_kept",
    "Work in the finished conversation's worktree still goes on, or could not be looked at, so it stays open.",
    { workspaceId: launch.workspaceId, reason: state.reason, path: worktree },
  );
}

const OPEN_BECAUSE: Readonly<Record<string, ConversationKeptReasonV1>> = {
  workspace_has_changes: "uncommitted_changes",
  workspace_in_use: "in_use",
  workspace_use_unverifiable: "not_checked",
  workspace_integration_pending: "waits_for_integration",
};

export function keptBecause(error: unknown): ConversationKeptReasonV1 {
  const details = error instanceof CommandFailure ? error.details : {};
  const reason = details.reason as ConversationKeptReasonV1 | undefined;
  return reason ?? OPEN_BECAUSE[errorCode(error)] ?? "not_removed";
}

/** Why a conversation stays open, for the owner's list, whatever stopped the close. */
export async function explain(
  effects: CloseRemovalEffects,
  { launch, title }: Closing,
  own: string | null,
  error: unknown,
): Promise<void> {
  const code = errorCode(error);
  if (code === "work_not_handed_on") return;
  if (code === "conversation_not_finished") return effects.closing.notOpen(launch);
  const details = error instanceof CommandFailure ? error.details : {};
  await effects.closing.kept(launch, {
    path: typeof details.path === "string" ? details.path : (own ?? launch.branch),
    title,
    closed: false,
    reason: keptBecause(error),
  });
}

/** Why a worktree is left although nothing in it is uncommitted, so nothing keeps its files claimed. */
const NOTHING_UNCOMMITTED: ReadonlySet<ConversationKeptReasonV1> = new Set([
  "reflog_only_commits",
  "worktree_refs",
  "ignored_files",
]);

/**
 * A worktree of a closing conversation, looked at once more: removed, recorded before it goes, or
 * left and listed, because it holds what the close cannot keep. One that is left holds no file any
 * more when nothing in it is uncommitted, so no other agent waits for a conversation that is closed.
 */
export async function removeOrLeave(
  effects: CloseRemovalEffects,
  root: string,
  closing: Closing,
  { workspaceId, worktree }: { workspaceId: string; worktree: string },
): Promise<"removed" | "kept"> {
  const { title, launch, agentLeft } = closing;
  const leave = async (reason: ConversationKeptReasonV1) => {
    const left = { path: worktree, title, closed: true, reason };
    await effects.closing.kept(launch, agentLeft === true ? { ...left, agentLeft } : left);
    return "kept" as const;
  };
  // Work or a file may have come in since the first look.
  await closing.assertDone();
  const endHolds = await effects.conversation.holds(root, workspaceId);
  const state = await effects.closing.state(worktree);
  assertNotOpen(closing, worktree, state);
  if (state.kind === "leave") {
    if (NOTHING_UNCOMMITTED.has(state.reason)) await endHolds();
    return leave(state.reason);
  }
  try {
    const { carry, commits } = state;
    const recorded = await effects.closing.closing(launch, {
      root,
      title,
      worktree,
      carry,
      commits,
    });
    try {
      await effects.removeWorktree(root, worktree, false);
      return "removed";
    } catch {
      await recorded.undo();
      return leave("not_removed");
    }
  } catch (error) {
    if (errorCode(error) === "worktree_files_not_carried") return leave("not_removed");
    throw error;
  }
}
