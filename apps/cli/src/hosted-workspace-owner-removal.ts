// How a worktree goes when the owner removes its workspace (ADR-0867): what Lervo can keep is kept
// first, and what it cannot keep refuses the removal.
import { CommandFailure, errorCode } from "./command-error-output.js";
import { KEPT_REASON_TEXT } from "./conversation-cleanup-attention.js";
import type { ConversationClosingEffects } from "./conversation-closing.js";
import type { WorktreeState } from "./conversation-worktree-state.js";
import type { HostedPlace } from "./hosted-launch-records.js";
import { type KeptChanges, NestedRepositoryChanges } from "./retired-workspace-changes.js";

/** What removing one worktree reads and changes. */
export interface OwnerRemovalEffects {
  /** Whether any process other than this one has its working directory in the worktree. */
  inUse(worktree: string): Promise<boolean>;
  /** Whether the worktree holds changes to tracked files or untracked files Git does not ignore. */
  hasChanges(worktree: string): Promise<boolean>;
  /** Keeps a copy of the worktree's changes under the workspace's ref. */
  keepChanges(root: string, worktree: string, workspaceId: string): Promise<KeptChanges>;
  /** Removes the worktree; `force` only after its changes were kept. */
  removeWorktree(root: string, worktree: string, force: boolean): Promise<void>;
  /** The conversation's work: whether it is finished, and where its records go. */
  closing: ConversationClosingEffects;
}

/** Keeps a copy of the changes the owner removes the worktree with; without one it stays. */
async function copyChanges(
  effects: OwnerRemovalEffects,
  root: string,
  { workspaceId, worktree }: { workspaceId: string; worktree: string },
): Promise<KeptChanges> {
  const kept = await effects.keepChanges(root, worktree, workspaceId).catch((error) => {
    if (error instanceof NestedRepositoryChanges)
      throw new CommandFailure(
        "workspace_nested_repository",
        "A nested repository or submodule in the workspace holds work a copy cannot keep. Commit and push it, or remove it, then retry.",
        { workspaceId, paths: error.paths.slice(0, 10) },
      );
    throw new CommandFailure(
      "workspace_changes_not_kept",
      "Lervo could not keep a copy of the workspace's changes, so its folder stays.",
      { workspaceId },
    );
  });
  // A process that started meanwhile could still be writing what the copy missed.
  if (await effects.inUse(worktree))
    throw new CommandFailure(
      "workspace_in_use",
      "A process still runs in the workspace. Stop its session, leave the directory, and retry.",
      { workspaceId },
    );
  return kept;
}

/** The refusal of a worktree with changes nobody chose to discard. */
export const hasChanges = (workspaceId: string) =>
  new CommandFailure(
    "workspace_has_changes",
    "The workspace holds uncommitted changes or new files. Commit or remove them, or remove the workspace with them, then retry.",
    { workspaceId },
  );

/** What a look at a worktree its owner removes found: nothing in it stops the removal. */
interface Removable {
  readonly changed: boolean;
  readonly state: Extract<WorktreeState, { kind: "remove" }>;
}

/** Refuses a worktree its owner may not remove as it is now, and changes nothing. */
export async function assertRemovable(
  effects: OwnerRemovalEffects,
  workspaceId: string,
  worktree: string,
  discardChanges: boolean,
): Promise<Removable> {
  const changed = await effects.hasChanges(worktree);
  if (changed && !discardChanges) throw hasChanges(workspaceId);
  const state = await effects.closing.state(worktree, changed ? "copied" : "open");
  if (state.kind === "remove") return { changed, state };
  if (state.reason === "uncommitted_changes") throw hasChanges(workspaceId);
  throw new CommandFailure(
    "workspace_holds_only_copy",
    `The workspace may hold the only copy of something Lervo cannot keep: ${KEPT_REASON_TEXT[state.reason]}. Move it out or finish it, then retry.`,
    { workspaceId, reason: state.reason, path: worktree },
  );
}

/**
 * The failure of a removal that stopped after worktrees had gone: it names them, and why it
 * stopped, because the refusal alone reads as if everything were still there (ADR-0884).
 */
export function partlyRemoved(
  workspaceId: string,
  removed: readonly string[],
  error: unknown,
): CommandFailure {
  const reason = errorCode(error);
  const why = error instanceof Error ? error.message : String(error);
  return new CommandFailure(
    "workspace_partly_removed",
    `Lervo removed ${removed.join(", ")}, and then had to stop (${reason}): ${why}`,
    {
      ...(error instanceof CommandFailure ? error.details : {}),
      workspaceId,
      reason,
      removed: [...removed],
    },
  );
}

/**
 * A worktree its owner removes, looked at as a finished conversation's is (ADR-0867): what Git
 * ignores and what only its reflog reaches is kept, and what cannot be kept refuses the removal.
 */
export async function removeForOwner(
  effects: OwnerRemovalEffects,
  root: string,
  launch: HostedPlace,
  worktree: string,
  discardChanges: boolean,
): Promise<KeptChanges | undefined> {
  const { workspaceId } = launch;
  // Looked at before the copy is made, so a refusal leaves nothing behind.
  const { changed, state } = await assertRemovable(effects, workspaceId, worktree, discardChanges);
  const copy = changed ? await copyChanges(effects, root, { workspaceId, worktree }) : undefined;
  const { carry, commits } = state;
  const remove = () => effects.removeWorktree(root, worktree, copy !== undefined);
  if (carry.length === 0 && commits.length === 0) await remove();
  else {
    const title = await effects.closing.title(launch, worktree);
    const closing = { root, title, worktree, carry, commits };
    const closed = await effects.closing.closing(launch, closing, remove);
    if (typeof closed !== "string") throw closed.refusal;
  }
  return copy;
}
